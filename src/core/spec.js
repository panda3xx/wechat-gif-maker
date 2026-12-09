'use strict';

/**
 * 微信 GIF 表情包输出规格与常量定义
 * 参考 telegram-sticker-maker 的 Spec.h 设计，针对微信生态全面适配：
 *   1. 微信聊天表情 (wechat_chat)  : 长边 300px，≤ 980KB（严格 < 1MB，聊天自动播放 & 可直接添加自定义表情）
 *   2. 微信开放平台 (wechat_open)  : 240×240 正方形透明画布，≤ 500KB（微信表情开放平台官方投稿主图规格，可选导出配套缩略图）
 *   3. 小巧稳妥模式 (wechat_safe)  : 长边 240px，≤ 480KB（极速发送，全端兼容，绝不转静图）
 *   4. 高清大表情   (wechat_hd)    : 长边 400px，≤ 980KB（在 1MB 自动播放红线内尽可能清晰）
 *   5. 开放平台极严 (wechat_strict): 240×240 正方形透明画布，≤ 100KB（极严单品/轻量需求）
 *   6. 自定义规格   (custom)       : 用户自定义最大边长、体积上限与是否强制正方形
 */

const OUTPUT_MODES = {
  wechat_chat: {
    id: 'wechat_chat',
    name: '微信聊天表情',
    shortName: '聊天表情 (300px / <1MB)',
    description: '长边 300px，严格压在 980KB 内，微信聊天自动播放且可直接添加到自定义表情',
    maxSide: 300,
    squareCanvas: false,
    limitBytes: 980 * 1024,
    targetBytes: 920 * 1024,
    maxFps: 20,
    exportThumb: false,
  },
  wechat_open: {
    id: 'wechat_open',
    name: '微信表情开放平台',
    shortName: '开放平台 (240×240 / 500KB)',
    description: '严格符合微信表情开放平台投稿主图规范：240×240 正方形透明画布、≤ 500KB、循环播放',
    maxSide: 240,
    squareCanvas: true,
    limitBytes: 500 * 1024,
    targetBytes: 470 * 1024,
    maxFps: 18,
    exportThumb: true,
  },
  wechat_safe: {
    id: 'wechat_safe',
    name: '小巧稳妥模式',
    shortName: '小巧稳妥 (240px / 480KB)',
    description: '长边 240px，≤ 480KB，加载极快、手机电脑端全兼容',
    maxSide: 240,
    squareCanvas: false,
    limitBytes: 480 * 1024,
    targetBytes: 450 * 1024,
    maxFps: 18,
    exportThumb: false,
  },
  wechat_hd: {
    id: 'wechat_hd',
    name: '高清大表情',
    shortName: '高清大表情 (400px / <1MB)',
    description: '长边 400px，≤ 980KB，适合 1~3 秒短视频片段，兼顾清晰度与自动播放',
    maxSide: 400,
    squareCanvas: false,
    limitBytes: 980 * 1024,
    targetBytes: 920 * 1024,
    maxFps: 20,
    exportThumb: false,
  },
  wechat_strict: {
    id: 'wechat_strict',
    name: '极轻单品 (100KB)',
    shortName: '极轻单品 (240×240 / 100KB)',
    description: '240×240 正方形画布，极限压至 100KB 以内',
    maxSide: 240,
    squareCanvas: true,
    limitBytes: 100 * 1024,
    targetBytes: 94 * 1024,
    maxFps: 12,
    exportThumb: true,
  },
  custom: {
    id: 'custom',
    name: '自定义规格',
    shortName: '自定义',
    description: '自由指定最大边长、体积上限与画布模式',
    maxSide: 300,
    squareCanvas: false,
    limitBytes: 980 * 1024,
    targetBytes: 920 * 1024,
    maxFps: 24,
    exportThumb: false,
  },
};

const ENCODE_PRESETS = {
  quality: {
    id: 'quality',
    name: '高画质（精细抖动 + 轻度降噪）',
    shortName: '✨ 高画质',
    denoise: true,
    initialDither: 'sierra2_4a',
    statsMode: 'diff',
  },
  anime: {
    id: 'anime',
    name: '动漫 / 插画（锐利边缘 + Bayer抖动）',
    shortName: '🎨 动漫/插画',
    denoise: true,
    initialDither: 'bayer:bayer_scale=3',
    statsMode: 'diff',
  },
  fast: {
    id: 'fast',
    name: '快速导出（极速单轮，无降噪）',
    shortName: '⚡ 快速导出',
    denoise: false,
    initialDither: 'bayer:bayer_scale=4',
    statsMode: 'diff',
  },
};

const CROP_ASPECTS = {
  square: { id: 'square', label: '1:1（正方形）', ratio: 1.0 },
  free: { id: 'free', label: '自由比例', ratio: null },
  original: { id: 'original', label: '原始比例', ratio: 'original' },
  landscape16x9: { id: 'landscape16x9', label: '16:9（横屏）', ratio: 16 / 9 },
  classic4x3: { id: 'classic4x3', label: '4:3（经典）', ratio: 4 / 3 },
  portrait9x16: { id: 'portrait9x16', label: '9:16（竖屏）', ratio: 9 / 16 },
};

const SUPPORTED_VIDEO_EXTS = new Set([
  'mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'm4v', 'wmv', 'ts', 'ogv', '3gp',
]);

const SUPPORTED_ANIM_EXTS = new Set(['gif', 'apng', 'webp']);

const SUPPORTED_IMAGE_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'avif',
]);

const ALL_SUPPORTED_EXTS = new Set([
  ...SUPPORTED_VIDEO_EXTS,
  ...SUPPORTED_ANIM_EXTS,
  ...SUPPORTED_IMAGE_EXTS,
]);

const DEFAULTS = {
  maxParallelJobs: 2,
  defaultDuration: 3.0,
  minCropSize: 16,
  whiteOutlinePx: 2,
  thumbOpenLimitBytes: 60 * 1024, // 微信开放平台单品缩略图 240x240 PNG <= 60KB
  thumbAlbumLimitBytes: 50 * 1024, // 微信开放平台专辑缩略图 120x120 PNG <= 50KB
};

function resolveModeSpec(modeId, customOptions = {}) {
  const base = OUTPUT_MODES[modeId] || OUTPUT_MODES.wechat_chat;
  if (base.id !== 'custom') {
    return {
      ...base,
      exportThumb:
        typeof customOptions.exportThumb === 'boolean'
          ? customOptions.exportThumb
          : base.exportThumb,
    };
  }
  const maxSide = Math.max(80, Math.min(512, Math.round(Number(customOptions.maxSide) || 300)));
  const limitKB = Math.max(50, Math.min(5120, Math.round(Number(customOptions.limitKB) || 980)));
  const limitBytes = limitKB * 1024;
  const maxFps = Math.max(5, Math.min(30, Number(customOptions.maxFps) || 20));
  return {
    ...base,
    maxSide,
    squareCanvas: Boolean(customOptions.squareCanvas),
    limitBytes,
    targetBytes: Math.round(limitBytes * 0.94),
    maxFps,
    exportThumb: Boolean(customOptions.exportThumb),
  };
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function normalizeFrameRate(fps) {
  if (!Number.isFinite(fps) || fps <= 0) return 0;
  if (Math.abs(fps - 29.97) < 0.08) return 30;
  if (Math.abs(fps - 23.976) < 0.08) return 24;
  if (Math.abs(fps - 59.94) < 0.12) return 60;
  return Math.round(fps * 100) / 100;
}

module.exports = {
  OUTPUT_MODES,
  ENCODE_PRESETS,
  CROP_ASPECTS,
  SUPPORTED_VIDEO_EXTS,
  SUPPORTED_ANIM_EXTS,
  SUPPORTED_IMAGE_EXTS,
  ALL_SUPPORTED_EXTS,
  DEFAULTS,
  resolveModeSpec,
  formatBytes,
  normalizeFrameRate,
};
