'use strict';

const { ENCODE_PRESETS, resolveModeSpec, formatBytes } = require('./spec');
const { fitLongSide, clamp } = require('./cropMath');

/**
 * 微信 GIF 表情包智能编码规划与自适应压缩引擎
 *
 * 借鉴 telegram-sticker-maker 的 EncodePlan 思想（纯计算、可单测）：
 * 1. 根据目标模式、时长、源尺寸、源帧率、画面运动量，提前规划最合理的初始帧率、色板数与抖动方式
 * 2. 若实际生成体积超出微信限制（如 500KB / 980KB），按“先轻降色数与换高压缩抖动 -> 再阶梯降帧率 -> 最后温和缩小内容尺寸”
 *    的画质优先阶梯自动重压，最多重试 6 次，确保尽可能保留清晰度与流畅度，同时严格压进体积红线
 * 3. 若高画质模式下首次编码体积远低于预算且当初保守降帧/降色过，可自动上调一次“填满画质”
 */

const FPS_TIERS = [24, 20, 18, 16, 15, 12, 10, 8, 6];
const COLOR_TIERS = [256, 224, 192, 160, 128, 96, 64, 48, 32];
const SCALE_FACTORS = [1.0, 0.9, 0.8, 0.72, 0.62, 0.52];
const MAX_RETRIES = 6;

const STILL_MOTION = 0.008;
const MEDIUM_MOTION = 0.018;

function nextLowerTier(tiers, current) {
  for (const t of tiers) {
    if (t < current - 0.01) return t;
  }
  return current;
}

function nextHigherTier(tiers, current, cap) {
  for (let i = tiers.length - 1; i >= 0; i--) {
    if (tiers[i] > current + 0.01) return Math.min(tiers[i], cap);
  }
  return Math.min(current, cap);
}

/**
 * 计算输出内容尺寸与画布尺寸
 * - 若 squareCanvas = true（微信开放平台 240×240），内容等比缩进 canvas 内（若 scaleFactor < 1 则留更大透明边或等比缩放），画布固定 240×240
 * - 若 squareCanvas = false（微信聊天表情），画布等于内容尺寸
 */
function computeSizes(source, modeSpec, scaleFactor = 1.0, outlinePx = 0) {
  const effectiveLong = Math.max(80, Math.round(modeSpec.maxSide * scaleFactor));
  // 如果加了描边，内容稍微留出 2*outlinePx 给描边，避免裁切掉白边
  const padForOutline = outlinePx > 0 ? outlinePx * 2 : 0;
  const innerMax = Math.max(64, effectiveLong - padForOutline);
  const content = fitLongSide(source, innerMax, 2, 16);
  const withOutline = {
    width: content.width + padForOutline,
    height: content.height + padForOutline,
  };
  const canvas = modeSpec.squareCanvas
    ? { width: modeSpec.maxSide, height: modeSpec.maxSide }
    : withOutline;
  return { content, withOutline, canvas };
}

/**
 * 估算单帧平均字节预算（GIF 在 LZW + diff_mode=rectangle 下的经验字节预算）
 * 经验值：中等复杂度 240×240 (57600px) 256色 GIF，每帧大约 0.14 ~ 0.28 bytes/pixel
 */
function bytesPerPixelPerFrame(targetBytes, duration, frame, fps) {
  const totalFrames = Math.max(1, duration * fps);
  const pixels = frame.width * frame.height * totalFrames;
  return pixels > 0 ? targetBytes / pixels : 0;
}

function chooseInitialFps(sourceFps, maxFps, duration, content, targetBytes, motion) {
  const cap = sourceFps > 0 ? Math.min(maxFps, sourceFps) : maxFps;

  // 如果原素材本身帧率已经很低，直接保留原帧率
  if (cap <= 10) return cap;

  // 经验阈值：bppf >= 0.16 通常 256色 + sierra2_4a 可以轻松压进预算
  const targetBppf = 0.16;
  let chosen = 0;
  for (const tier of FPS_TIERS) {
    if (tier > cap + 0.01) continue;
    if (bytesPerPixelPerFrame(targetBytes, duration, content, tier) >= targetBppf) {
      chosen = tier;
      break;
    }
  }
  if (chosen === 0) {
    // 预算紧张：按时长与像素量落到 12 或 10 fps 起步
    const bppf12 = bytesPerPixelPerFrame(targetBytes, duration, content, 12);
    chosen = bppf12 >= 0.09 ? 12 : 10;
    chosen = Math.min(chosen, cap);
  }

  // 运动量修正：静止画面 diff_mode=rectangle 压缩极高，可以大胆提帧率
  if (typeof motion === 'number' && duration > 2.5) {
    if (motion < STILL_MOTION) {
      chosen = Math.min(cap, Math.max(chosen, Math.min(cap, 18)));
    } else if (motion < MEDIUM_MOTION) {
      chosen = nextHigherTier(FPS_TIERS, chosen, cap);
    }
  }
  return chosen;
}

function chooseInitialColors(targetBytes, duration, content, fps, hasAlpha) {
  const maxAllowed = hasAlpha ? 255 : 256;
  const bppf = bytesPerPixelPerFrame(targetBytes, duration, content, fps);
  if (bppf >= 0.18) return maxAllowed;
  if (bppf >= 0.12) return Math.min(192, maxAllowed);
  if (bppf >= 0.08) return Math.min(128, maxAllowed);
  return Math.min(96, maxAllowed);
}

/**
 * 生成初始编码计划
 */
function createPlan(input) {
  const modeSpec = resolveModeSpec(input.mode, input.customMode);
  const preset = ENCODE_PRESETS[input.preset] || ENCODE_PRESETS.quality;
  const speed = clamp(Number(input.speed) || 1.0, 0.25, 4.0);
  const rawDuration = input.duration > 0 ? input.duration : 3.0;
  const effectiveDuration = input.isAnimated ? Math.max(0.1, rawDuration / speed) : 0;
  const outlinePx = input.whiteOutline ? (Number(input.outlineWidth) || 2) : 0;

  const sizes = computeSizes(input.source, modeSpec, 1.0, outlinePx);
  const sourceFps = input.sourceFps > 0 ? input.sourceFps * speed : modeSpec.maxFps;
  const fpsCap = Math.min(modeSpec.maxFps, sourceFps > 0 ? sourceFps : modeSpec.maxFps);

  const initialFps = input.isAnimated
    ? chooseInitialFps(
        sourceFps,
        modeSpec.maxFps,
        effectiveDuration,
        sizes.content,
        modeSpec.targetBytes,
        input.motion
      )
    : 1;

  const initialColors = input.isAnimated
    ? chooseInitialColors(
        modeSpec.targetBytes,
        effectiveDuration,
        sizes.content,
        initialFps,
        input.needsAlpha
      )
    : (input.needsAlpha ? 255 : 256);

  let motionLabel = '';
  if (typeof input.motion === 'number' && effectiveDuration > 2.5) {
    const tag =
      input.motion < STILL_MOTION
        ? '低运动'
        : input.motion < MEDIUM_MOTION
        ? '中运动'
        : '高运动';
    motionLabel = `${tag} ${input.motion.toFixed(3)}`;
  }

  return {
    modeSpec,
    preset,
    source: input.source,
    isAnimated: Boolean(input.isAnimated),
    needsAlpha: Boolean(input.needsAlpha),
    outlinePx,
    speed,
    rawDuration,
    effectiveDuration,
    sourceFps,
    fpsCap,
    initialFps,
    initialColors,
    initialDither: preset.initialDither,
    initialStatsMode: preset.statsMode,
    content: sizes.content,
    canvas: sizes.canvas,
    targetBytes: modeSpec.targetBytes,
    limitBytes: modeSpec.limitBytes,
    motionLabel,
  };
}

function createInitialState(plan) {
  return {
    fps: plan.initialFps,
    colors: plan.initialColors,
    dither: plan.initialDither,
    statsMode: plan.initialStatsMode,
    scaleIndex: 0,
    denoise: plan.preset.denoise,
    retries: 0,
    overshoots: 0,
    raised: false,
  };
}

function describeState(plan, state) {
  const sizes = computeSizes(
    plan.source,
    plan.modeSpec,
    SCALE_FACTORS[state.scaleIndex] || 1.0,
    plan.outlinePx
  );
  const parts = [];
  if (plan.isAnimated) {
    parts.push(`${plan.effectiveDuration.toFixed(1)}s`);
    parts.push(`${sizes.canvas.width}×${sizes.canvas.height}`);
    const fpsStr = Number.isInteger(state.fps) ? `${state.fps}` : state.fps.toFixed(1);
    parts.push(`${fpsStr}fps`);
  } else {
    parts.push('静态GIF');
    parts.push(`${sizes.canvas.width}×${sizes.canvas.height}`);
  }
  parts.push(`${state.colors}色`);
  if (plan.motionLabel) parts.push(plan.motionLabel);
  return parts.join(' · ');
}

/**
 * 根据一次编码后的实际文件大小，决定接受、继续重压、上调画质或失败
 */
function evaluate(plan, state, actualBytes) {
  if (actualBytes <= plan.limitBytes) {
    // 若在非快速模式下，首次编码体积远低于预算（< 55%）且当初没有跑满色数或帧率，尝试上调一次提升画质
    const underfilled = actualBytes < plan.targetBytes * 0.55;
    if (
      underfilled &&
      plan.isAnimated &&
      plan.preset.id !== 'fast' &&
      !state.raised &&
      state.overshoots === 0 &&
      state.retries < MAX_RETRIES &&
      actualBytes > 0
    ) {
      const maxColors = plan.needsAlpha ? 255 : 256;
      const canRaiseFps = state.fps < plan.fpsCap - 0.5;
      const canRaiseColors = state.colors < maxColors;
      if (canRaiseFps || canRaiseColors) {
        const oldDesc = `${Math.round(state.fps)}fps/${state.colors}色`;
        if (canRaiseFps) {
          state.fps = nextHigherTier(FPS_TIERS, state.fps, plan.fpsCap);
        }
        if (canRaiseColors) {
          state.colors = maxColors;
        }
        state.raised = true;
        state.retries += 1;
        return {
          verdict: 'retry',
          note: `体积 ${formatBytes(actualBytes)} 充裕，提升画质 ${oldDesc} → ${Math.round(state.fps)}fps/${state.colors}色...`,
        };
      }
    }
    return { verdict: 'accept', note: '' };
  }

  // 超限处理
  if (state.retries >= MAX_RETRIES) {
    return {
      verdict: 'fail',
      note: `无法将 GIF 压缩至 ${formatBytes(plan.limitBytes)} 以内（当前 ${formatBytes(actualBytes)}）`,
    };
  }

  const ratio = actualBytes / plan.limitBytes;
  const changes = [];

  // 静态 GIF 超限：只降色数、换 bayer、降缩放
  if (!plan.isAnimated) {
    if (state.dither === 'sierra2_4a') {
      state.dither = 'bayer:bayer_scale=3';
      changes.push('切换Bayer抖动');
    }
    const nextC = nextLowerTier(COLOR_TIERS, state.colors);
    if (nextC < state.colors) {
      changes.push(`${state.colors}→${nextC}色`);
      state.colors = nextC;
    } else if (state.scaleIndex + 1 < SCALE_FACTORS.length) {
      state.scaleIndex += 1;
      changes.push(`缩放${Math.round(SCALE_FACTORS[state.scaleIndex] * 100)}%`);
    }
    state.overshoots += 1;
    state.retries += 1;
    return {
      verdict: 'retry',
      note: `体积 ${formatBytes(actualBytes)} 超限，${changes.join(' + ')} 重压...`,
    };
  }

  // 动图超限：根据超限倍数精准下调，避免浪费重试次数
  // 开启降噪有助于极大提升 LZW + diff_mode=rectangle 压缩率
  if (!state.denoise) {
    state.denoise = true;
    changes.push('开启降噪');
  }

  // 抖动从 sierra2_4a -> bayer:bayer_scale=3 -> bayer:bayer_scale=5 -> none
  if (state.dither === 'sierra2_4a') {
    state.dither = ratio > 1.5 ? 'bayer:bayer_scale=5' : 'bayer:bayer_scale=3';
    changes.push('Bayer抖动');
  } else if (state.dither === 'bayer:bayer_scale=3' && (ratio > 1.35 || state.overshoots >= 2)) {
    state.dither = 'bayer:bayer_scale=5';
    changes.push('强化Bayer');
  } else if (state.dither === 'bayer:bayer_scale=5' && state.overshoots >= 3) {
    state.dither = 'none';
    changes.push('关闭抖动');
  }

  // 色数调整
  const colorSteps = ratio > 2.0 ? 2 : 1;
  let newColors = state.colors;
  for (let i = 0; i < colorSteps; i++) {
    newColors = nextLowerTier(COLOR_TIERS, newColors);
  }
  if (newColors < state.colors) {
    changes.push(`${state.colors}→${newColors}色`);
    state.colors = newColors;
  }

  // 帧率调整：中等以上超限或已经超限过一次，降低帧率
  if (ratio > 1.2 || state.overshoots >= 1) {
    const fpsSteps = ratio > 2.2 ? 2 : 1;
    let newFps = state.fps;
    for (let i = 0; i < fpsSteps; i++) {
      newFps = nextLowerTier(FPS_TIERS, newFps);
    }
    if (newFps < state.fps) {
      changes.push(`${Math.round(state.fps)}→${Math.round(newFps)}fps`);
      state.fps = newFps;
    }
  }

  // 缩放调整：严重超限 (> 1.65x) 或降帧降色已较多时缩小画面尺寸
  if (
    (ratio > 1.65 || state.overshoots >= 2 || (state.fps <= 10 && state.colors <= 96)) &&
    state.scaleIndex + 1 < SCALE_FACTORS.length
  ) {
    const step = ratio > 2.8 && state.scaleIndex + 2 < SCALE_FACTORS.length ? 2 : 1;
    state.scaleIndex += step;
    changes.push(`尺寸${Math.round(SCALE_FACTORS[state.scaleIndex] * 100)}%`);
  }

  if (changes.length === 0) {
    return {
      verdict: 'fail',
      note: `已降至最低参数仍超限（${formatBytes(actualBytes)} > ${formatBytes(plan.limitBytes)}），建议截短片段或提高倍速`,
    };
  }

  state.overshoots += 1;
  state.retries += 1;
  return {
    verdict: 'retry',
    note: `体积 ${formatBytes(actualBytes)} 超限，${changes.join(' / ')} 重压...`,
  };
}

module.exports = {
  FPS_TIERS,
  COLOR_TIERS,
  SCALE_FACTORS,
  MAX_RETRIES,
  computeSizes,
  createPlan,
  createInitialState,
  describeState,
  evaluate,
};
