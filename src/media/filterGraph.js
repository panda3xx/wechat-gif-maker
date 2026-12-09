'use strict';

const { findChineseFont } = require('./ffmpegTools');

function fmtNum(v) {
  return String(Number(v.toFixed(3)));
}

function escapeDrawtext(text) {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%')
    .replace(/\r?\n/g, ' ');
}

function escapeFontPath(fontPath) {
  return String(fontPath)
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'");
}

/**
 * 构建从源视频/图片到微信 GIF 的完整 FFmpeg filter_complex 滤镜图
 *
 * 管线顺序（严格对齐 telegram-sticker-maker 并增加微信专属能力）：
 *   1. 水平镜像 (hflip)
 *   2. 偶数对齐裁切 (crop)
 *   3. 高质量 Lanczos 缩放 (scale)
 *   4. 可选轻度时域降噪 (atadenoise，高画质/重压时有效提升 GIF 压缩率)
 *   5. 倍速播放 (setpts) + 目标帧率采样 (fps)
 *   6. 转为 RGBA 方便后续圆角/描边/透明处理
 *   7. 可选圆角/圆形抗锯齿遮罩 (alphamerge，若源自带透明则相乘保留原透明)
 *   8. 可选微信白色描边 (pad + alphaextract + dilation × N + lutrgb 白底 + overlay)
 *   9. 可选画布透明居中填充 (pad -> 240×240 微信开放平台正方形规格)
 *  10. 可选底部表情包配字 (drawtext，白字黑描边，深浅聊天背景均清晰)
 *  11. 若 outputKind === 'gif'，附加 split + palettegen + paletteuse(diff_mode=rectangle)
 */
function buildFilterGraph(spec) {
  const {
    mirror = false,
    crop = null,
    contentSize,
    canvasSize,
    fps = 0,
    speed = 1.0,
    denoise = false,
    isAnimated = true,
    roundMask = false,
    sourceAlpha = false,
    outlinePx = 0,
    outlineColor = 'white',
    caption = '',
    outputKind = 'gif', // 'gif' | 'png'
    needsAlpha = false,
    colors = 256,
    statsMode = 'diff',
    dither = 'sierra2_4a',
  } = spec;

  const chain = [];
  if (mirror) chain.push('hflip');
  if (crop) {
    chain.push(`crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}`);
  }
  chain.push(
    `scale=${contentSize.width}:${contentSize.height}:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp`
  );
  if (isAnimated && denoise) {
    chain.push('atadenoise=0a=0.02:0b=0.04:1a=0.02:1b=0.04:2a=0.02:2b=0.04:s=5');
  }
  if (isAnimated && Math.abs(speed - 1.0) > 0.005) {
    chain.push(`setpts=(PTS-STARTPTS)/${fmtNum(speed)}`);
  }
  if (isAnimated && fps > 0) {
    chain.push(`fps=${fmtNum(fps)}`);
  }
  chain.push('format=rgba');

  const graph = [];
  let cur = '[base]';
  graph.push(`[0:v]${chain.join(',')}${cur}`);

  // 圆角 / 圆形遮罩
  if (roundMask) {
    graph.push(`[1:v]format=gray,scale=${contentSize.width}:${contentSize.height}:flags=bicubic[mask]`);
    if (sourceAlpha) {
      graph.push(`${cur}split[rgb][src]`);
      graph.push('[src]alphaextract[srca]');
      graph.push('[srca][mask]blend=all_mode=multiply[malpha]');
      graph.push('[rgb][malpha]alphamerge[shaped]');
    } else {
      graph.push(`${cur}[mask]alphamerge[shaped]`);
    }
    cur = '[shaped]';
  }

  // 微信白色描边（解决透明/圆角表情在微信深色模式下看不清边缘的问题）
  if (outlinePx > 0) {
    const p = Math.max(1, Math.min(6, Math.round(outlinePx)));
    const dilations = Array(p).fill('dilation').join(',');
    const rgb = outlineColor === 'black' ? 'r=0:g=0:b=0' : 'r=255:g=255:b=255';
    graph.push(`${cur}pad=iw+${p * 2}:ih+${p * 2}:${p}:${p}:color=black@0,split[ofg][obg]`);
    graph.push(`[obg]alphaextract,${dilations}[odil]`);
    graph.push('[ofg]split[ofg_top][ofg_c]');
    graph.push(`[ofg_c]lutrgb=${rgb},format=rgba[ocolor]`);
    graph.push('[ocolor][odil]alphamerge[olayer]');
    graph.push('[olayer][ofg_top]overlay=0:0:shortest=1:format=auto[outlined]');
    cur = '[outlined]';
  }

  // 画布居中填充（微信开放平台 240×240 正方形透明底）
  const afterOutlineW = contentSize.width + (outlinePx > 0 ? outlinePx * 2 : 0);
  const afterOutlineH = contentSize.height + (outlinePx > 0 ? outlinePx * 2 : 0);
  if (canvasSize && (canvasSize.width !== afterOutlineW || canvasSize.height !== afterOutlineH)) {
    graph.push(
      `${cur}pad=${canvasSize.width}:${canvasSize.height}:(ow-iw)/2:(oh-ih)/2:color=black@0[padded]`
    );
    cur = '[padded]';
  }

  // 可选表情包配字（白字黑边）
  const trimmedCaption = String(caption || '').trim();
  if (trimmedCaption) {
    const fontPath = findChineseFont();
    const refH = (canvasSize && canvasSize.height) || afterOutlineH;
    const fontSize = Math.max(16, Math.min(42, Math.round(refH * 0.135)));
    const borderW = Math.max(2, Math.round(fontSize * 0.12));
    const fontPart = fontPath ? `fontfile='${escapeFontPath(fontPath)}':` : '';
    graph.push(
      `${cur}drawtext=${fontPart}text='${escapeDrawtext(trimmedCaption)}':fontsize=${fontSize}:fontcolor=white:borderw=${borderW}:bordercolor=black@0.9:x=(w-text_w)/2:y=h-text_h-${Math.max(6, Math.round(refH * 0.04))}[captioned]`
    );
    cur = '[captioned]';
  }

  if (outputKind === 'png') {
    graph.push(`${cur}null[out]`);
    return graph.join(';');
  }

  // GIF 调色板生成与应用（单程 split 避免二次解码，diff_mode=rectangle 大幅省体积）
  const maxColors = Math.max(16, Math.min(needsAlpha ? 255 : 256, Math.round(colors)));
  const reserveTrans = needsAlpha ? 1 : 0;
  const effectiveStats = isAnimated ? statsMode : 'single';
  const alphaArg = needsAlpha ? ':alpha_threshold=128' : '';
  const diffArg = isAnimated ? ':diff_mode=rectangle' : '';

  graph.push(`${cur}split[gs0][gs1]`);
  if (isAnimated) {
    graph.push(
      `[gs0]palettegen=max_colors=${maxColors}:stats_mode=${effectiveStats}:reserve_transparent=${reserveTrans}[pal]`
    );
    graph.push(`[gs1][pal]paletteuse=dither=${dither}${diffArg}${alphaArg}[out]`);
  } else {
    graph.push(
      `[gs0]palettegen=max_colors=${maxColors}:reserve_transparent=${reserveTrans}[pal]`
    );
    graph.push(`[gs1][pal]paletteuse=dither=${dither}${alphaArg}[out]`);
  }
  return graph.join(';');
}

module.exports = {
  buildFilterGraph,
};
