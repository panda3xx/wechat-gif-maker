'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { formatBytes, DEFAULTS } = require('../core/spec');
const { evenAligned } = require('../core/cropMath');
const {
  SCALE_FACTORS,
  computeSizes,
  createPlan,
  createInitialState,
  describeState,
  evaluate,
} = require('../core/gifPlan');
const { writeRoundMask } = require('../core/pngMask');
const { runFfmpeg } = require('./ffmpegTools');
const { buildFilterGraph } = require('./filterGraph');

const FAST_SEEK_THRESHOLD = 10.0;
const FAST_SEEK_LEAD = 4.0;
const MOTION_SAMPLES = 14;
const MOTION_SIDE = 64;

function secText(v) {
  return Number(v).toFixed(3);
}

/**
 * 探测视频片段的画面运动量（0.0 ~ 1.0），用于精准规划初始帧率
 */
async function measureMotion(task, start, duration, workDir, signal) {
  const sampleRate = MOTION_SAMPLES / Math.max(duration, 0.1);
  const args = [];
  if (start > 0) args.push('-ss', secText(start));
  if (task.info.hasAlpha && task.info.videoCodec === 'vp9') {
    args.push('-c:v', 'libvpx-vp9');
  } else if (task.info.hasAlpha && task.info.videoCodec === 'vp8') {
    args.push('-c:v', 'libvpx');
  }
  args.push(
    '-i', task.inputPath,
    '-t', secText(duration),
    '-vf', `fps=${sampleRate.toFixed(4)},scale=${MOTION_SIDE}:${MOTION_SIDE}:flags=area,format=gray`,
    '-frames:v', String(MOTION_SAMPLES),
    '-an', '-f', 'rawvideo', '-'
  );

  const run = await runFfmpeg(args, {
    cwd: workDir,
    signal,
    captureStdout: true,
    timeoutMs: 30000,
  });

  const frameBytes = MOTION_SIDE * MOTION_SIDE;
  const frames = Math.floor(run.stdout.length / frameBytes);
  if (!run.ok || frames < 2) return undefined;

  let total = 0;
  for (let f = 1; f < frames; f++) {
    const offA = (f - 1) * frameBytes;
    const offB = f * frameBytes;
    let diff = 0;
    for (let i = 0; i < frameBytes; i++) {
      diff += Math.abs(run.stdout[offA + i] - run.stdout[offB + i]);
    }
    total += diff / frameBytes / 255.0;
  }
  return total / (frames - 1);
}

function buildInputArgs(task, start, maskPath) {
  const args = [];
  if (task.info.isVideo && start > FAST_SEEK_THRESHOLD) {
    args.push('-ss', secText(start - FAST_SEEK_LEAD));
  }
  if (task.info.hasAlpha && task.info.videoCodec === 'vp9') {
    args.push('-c:v', 'libvpx-vp9');
  } else if (task.info.hasAlpha && task.info.videoCodec === 'vp8') {
    args.push('-c:v', 'libvpx');
  }
  args.push('-i', task.inputPath);
  if (maskPath) {
    args.push('-i', maskPath);
  }
  return args;
}

/**
 * 将单个任务（视频片段 / 动图 / 静态图）转换为符合微信规格的 GIF 表情包
 *
 * @param {object} request
 *   - task: StickerTask 对象
 *   - outputFile: 输出 .gif 完整路径
 *   - thumbFile: 可选，微信开放平台 240×240 PNG 缩略图输出路径
 *   - workDir: 临时工作目录
 *   - mode: 'wechat_chat' | 'wechat_open' | 'wechat_safe' | 'wechat_hd' | 'wechat_strict' | 'custom'
 *   - customMode: 自定义规格参数
 *   - preset: 'quality' | 'anime' | 'fast'
 *   - whiteOutline: boolean（全局白色描边开关，可被 task.whiteOutline 覆盖）
 *   - outlineWidth: number（描边像素宽度，默认 2）
 * @param {object} hooks
 *   - signal: AbortSignal
 *   - onProgress: (percent, statusText) => void
 *   - onLog: (msg) => void
 */
async function encodeWechatGif(request, hooks = {}) {
  const { task, outputFile, thumbFile, workDir, mode, customMode, preset } = request;
  const { signal, onProgress, onLog } = hooks;
  const report = (pct, text) => {
    if (onProgress) onProgress(Math.max(0, Math.min(100, Math.round(pct))), text);
  };
  const log = (msg) => {
    if (onLog) onLog(msg);
  };

  if (!fs.existsSync(task.inputPath)) {
    return { ok: false, statusText: '源文件不存在' };
  }

  fs.mkdirSync(workDir, { recursive: true });

  const frameSize = { width: task.info.width, height: task.info.height };
  const cropRect = task.crop ? evenAligned(task.crop, frameSize) : null;
  const sourceSize = cropRect
    ? { width: cropRect.width, height: cropRect.height }
    : frameSize;

  const isAnimated = Boolean(task.info.isVideo);
  const start = isAnimated ? Math.max(0, Number(task.startTime) || 0) : 0;
  const rawEnd =
    isAnimated && task.endTime != null && task.endTime > start
      ? Number(task.endTime)
      : task.info.duration > 0
      ? task.info.duration
      : DEFAULTS.defaultDuration;
  const rawDuration = isAnimated ? Math.max(0.1, rawEnd - start) : 0;

  const whiteOutline =
    typeof task.whiteOutline === 'boolean'
      ? task.whiteOutline
      : Boolean(request.whiteOutline);
  const outlineWidth = Number(task.outlineWidth || request.outlineWidth || DEFAULTS.whiteOutlinePx);
  const cropRadius = Number(task.cropRadius) || 0;
  const speed = Number(task.speed) || 1.0;

  // 判断输出是否需要保留 GIF 透明通道
  const provisionalPlan = createPlan({
    source: sourceSize,
    sourceFps: task.info.fps || 0,
    duration: rawDuration,
    speed,
    isAnimated,
    mode,
    customMode,
    preset,
    needsAlpha: true,
    whiteOutline,
    outlineWidth,
  });

  const needsAlpha =
    Boolean(task.info.hasAlpha) ||
    cropRadius > 0 ||
    provisionalPlan.modeSpec.squareCanvas ||
    (whiteOutline && (Boolean(task.info.hasAlpha) || cropRadius > 0));

  let motion;
  if (isAnimated && rawDuration / speed > 2.5) {
    report(4, '分析画面运动量...');
    motion = await measureMotion(task, start, rawDuration, workDir, signal);
    if (signal && signal.aborted) {
      return { ok: false, cancelled: true, statusText: '已取消' };
    }
  }

  const plan = createPlan({
    source: sourceSize,
    sourceFps: task.info.fps || 0,
    duration: rawDuration,
    speed,
    isAnimated,
    mode,
    customMode,
    preset,
    needsAlpha,
    motion,
    whiteOutline,
    outlineWidth,
  });

  const state = createInitialState(plan);
  const initialSummary = describeState(plan, state);
  report(8, `编码规划: ${initialSummary}`);
  log(`[${task.outputName || task.info.fileName}] 初始规划: ${initialSummary}（上限 ${formatBytes(plan.limitBytes)}）`);

  let bestFile = '';
  let bestSize = 0;
  let bestMeta = null;
  let note = '';

  for (let attempt = 0; ; attempt++) {
    if (signal && signal.aborted) {
      return { ok: false, cancelled: true, statusText: '已取消' };
    }

    const scaleFactor = SCALE_FACTORS[state.scaleIndex] || 1.0;
    const sizes = computeSizes(plan.source, plan.modeSpec, scaleFactor, plan.outlinePx);

    // 若需要圆角/圆形遮罩，按当前内容尺寸生成抗锯齿 PNG 遮罩
    let maskPath = '';
    if (cropRadius > 0) {
      maskPath = path.join(workDir, `mask_${sizes.content.width}x${sizes.content.height}.png`);
      if (!fs.existsSync(maskPath)) {
        writeRoundMask(sizes.content.width, sizes.content.height, cropRadius, maskPath);
      }
    }

    const attemptFile = path.join(workDir, `attempt_${attempt}.gif`);
    const fg = buildFilterGraph({
      mirror: Boolean(task.mirror),
      crop: cropRect,
      contentSize: sizes.content,
      canvasSize: sizes.canvas,
      fps: state.fps,
      speed: plan.speed,
      denoise: state.denoise,
      isAnimated,
      roundMask: Boolean(maskPath),
      sourceAlpha: Boolean(task.info.hasAlpha),
      outlinePx: plan.outlinePx,
      outlineColor: task.outlineColor || 'white',
      caption: task.caption || '',
      outputKind: 'gif',
      needsAlpha,
      colors: state.colors,
      statsMode: state.statsMode,
      dither: state.dither,
    });

    const args = buildInputArgs(task, start, maskPath);
    args.push('-filter_complex', fg, '-map', '[out]');

    if (isAnimated) {
      const outputSeek = start > FAST_SEEK_THRESHOLD ? FAST_SEEK_LEAD : start;
      if (outputSeek > 0) args.push('-ss', secText(outputSeek));
      args.push('-t', secText(rawDuration));
    } else {
      args.push('-frames:v', '1');
    }

    args.push(
      '-an', '-sn', '-dn',
      '-map_metadata', '-1',
      '-loop', '0',
      '-f', 'gif',
      attemptFile
    );

    const lo = attempt === 0 ? 12 : 52;
    const hi = 92;
    const stepLabel = note
      ? `${note}`
      : `生成微信 GIF (${describeState(plan, state)})...`;

    const run = await runFfmpeg(args, {
      cwd: workDir,
      duration: plan.effectiveDuration,
      fromPercent: lo,
      toPercent: hi,
      signal,
      onProgress: (p) => report(p, stepLabel),
    });

    if (run.cancelled || (signal && signal.aborted)) {
      return { ok: false, cancelled: true, statusText: '已取消' };
    }
    if (!run.ok) {
      return { ok: false, statusText: `编码失败: ${run.errorSummary}` };
    }
    if (!fs.existsSync(attemptFile)) {
      return { ok: false, statusText: '编码失败: 未生成输出文件' };
    }

    const size = fs.statSync(attemptFile).size;
    if (size <= 0) {
      return { ok: false, statusText: '编码失败: 输出 GIF 为空' };
    }

    log(
      `[${task.outputName || task.info.fileName}] 第 ${attempt + 1} 次尝试: ${formatBytes(size)} (${describeState(plan, state)}, dither=${state.dither})`
    );

    if (size <= plan.limitBytes) {
      bestFile = attemptFile;
      bestSize = size;
      bestMeta = {
        width: sizes.canvas.width,
        height: sizes.canvas.height,
        fps: isAnimated ? state.fps : 0,
        colors: state.colors,
        duration: plan.effectiveDuration,
        dither: state.dither,
        summary: describeState(plan, state),
      };
    } else if (state.raised && bestFile) {
      // 上调画质后超限，直接退回上一次合格的结果
      log(`[${task.outputName || task.info.fileName}] 上调画质后超限，回退至最优合格版本 (${formatBytes(bestSize)})`);
      break;
    }

    const decision = evaluate(plan, state, size);
    if (decision.verdict === 'accept') break;
    if (decision.verdict === 'fail') {
      if (bestFile) break;
      return { ok: false, statusText: decision.note };
    }
    note = decision.note;
    report(52, note);
  }

  if (!bestFile) {
    return {
      ok: false,
      statusText: `无法将体积压缩至 ${formatBytes(plan.limitBytes)} 以内`,
    };
  }

  report(94, '写入最终 GIF...');
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  fs.copyFileSync(bestFile, outputFile);

  // 可选导出微信表情开放平台配套 240×240 PNG 缩略图
  let exportedThumbPath = '';
  let exportedThumbSize = 0;
  if (thumbFile && plan.modeSpec.exportThumb) {
    report(96, '生成微信开放平台 PNG 缩略图...');
    const thumbRes = await exportWechatThumbPng(
      task,
      start,
      rawDuration,
      cropRect,
      plan,
      workDir,
      thumbFile,
      signal
    );
    if (thumbRes.ok) {
      exportedThumbPath = thumbFile;
      exportedThumbSize = thumbRes.size;
    }
  }

  const finalSize = fs.statSync(outputFile).size;
  const statusText = `转换完成，${formatBytes(finalSize)} | ${bestMeta.summary}`;
  report(100, statusText);

  return {
    ok: true,
    outputPath: outputFile,
    size: finalSize,
    meta: bestMeta,
    thumbPath: exportedThumbPath,
    thumbSize: exportedThumbSize,
    statusText,
  };
}

/**
 * 导出微信表情开放平台配套静态 PNG 缩略图（240×240，取片段中点帧）
 */
async function exportWechatThumbPng(task, start, rawDuration, cropRect, plan, workDir, thumbFile, signal) {
  const sizes = computeSizes(plan.source, plan.modeSpec, 1.0, plan.outlinePx);
  const cropRadius = Number(task.cropRadius) || 0;
  let maskPath = '';
  if (cropRadius > 0) {
    maskPath = path.join(workDir, `mask_${sizes.content.width}x${sizes.content.height}.png`);
    if (!fs.existsSync(maskPath)) {
      writeRoundMask(sizes.content.width, sizes.content.height, cropRadius, maskPath);
    }
  }

  const fg = buildFilterGraph({
    mirror: Boolean(task.mirror),
    crop: cropRect,
    contentSize: sizes.content,
    canvasSize: sizes.canvas,
    isAnimated: false,
    roundMask: Boolean(maskPath),
    sourceAlpha: Boolean(task.info.hasAlpha),
    outlinePx: plan.outlinePx,
    outlineColor: task.outlineColor || 'white',
    caption: task.caption || '',
    outputKind: 'png',
    needsAlpha: true,
  });

  const midTime = task.info.isVideo ? start + rawDuration * 0.35 : 0;
  const args = buildInputArgs(task, midTime, maskPath);
  args.push('-filter_complex', fg, '-map', '[out]');
  if (task.info.isVideo) {
    const outSeek = midTime > FAST_SEEK_THRESHOLD ? FAST_SEEK_LEAD : midTime;
    if (outSeek > 0) args.push('-ss', secText(outSeek));
  }
  args.push(
    '-frames:v', '1',
    '-map_metadata', '-1',
    '-compression_level', '9',
    '-c:v', 'png',
    '-f', 'image2',
    thumbFile
  );

  const run = await runFfmpeg(args, { cwd: workDir, signal, timeoutMs: 30000 });
  if (!run.ok || !fs.existsSync(thumbFile)) {
    return { ok: false };
  }
  return { ok: true, size: fs.statSync(thumbFile).size };
}

module.exports = {
  encodeWechatGif,
};
