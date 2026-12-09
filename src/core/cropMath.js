'use strict';

const { DEFAULTS } = require('./spec');

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function floorEven(v) {
  const i = Math.floor(v);
  return i - (i & 1);
}

/**
 * 将裁切框对齐到偶数像素（避免色度子采样报错或黑边），并限制在源画面范围内
 */
function evenAligned(rect, frame) {
  const maxW = Math.max(2, floorEven(frame.width));
  const maxH = Math.max(2, floorEven(frame.height));
  const minW = Math.min(DEFAULTS.minCropSize, maxW);
  const minH = Math.min(DEFAULTS.minCropSize, maxH);
  const w = clamp(floorEven(rect.width), minW, maxW);
  const h = clamp(floorEven(rect.height), minH, maxH);
  const x = clamp(floorEven(rect.x), 0, Math.max(0, floorEven(frame.width - w)));
  const y = clamp(floorEven(rect.y), 0, Math.max(0, floorEven(frame.height - h)));
  return { x, y, width: w, height: h };
}

/**
 * 水平镜像后的裁切框坐标
 */
function mirrored(rect, frame) {
  return evenAligned(
    {
      x: frame.width - rect.x - rect.width,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    },
    frame
  );
}

/**
 * 在画面内居中取指定比例的最大裁切区域
 */
function centeredMax(frame, aspectRatio) {
  if (!aspectRatio || aspectRatio <= 0) {
    return evenAligned({ x: 0, y: 0, width: frame.width, height: frame.height }, frame);
  }
  let w = frame.width;
  let h = w / aspectRatio;
  if (h > frame.height) {
    h = frame.height;
    w = h * aspectRatio;
  }
  return evenAligned(
    {
      x: (frame.width - w) / 2,
      y: (frame.height - h) / 2,
      width: w,
      height: h,
    },
    frame
  );
}

/**
 * 将源尺寸等比缩放到长边 <= maxSide（保证偶数尺寸）
 */
function fitLongSide(source, maxSide, multiple = 2, minSide = 16) {
  if (!source || source.width <= 0 || source.height <= 0) {
    return { width: maxSide, height: maxSide };
  }
  const landscape = source.width >= source.height;
  const ratio = landscape ? source.height / source.width : source.width / source.height;
  const roundTo = (val, m) => Math.round(val / m) * m;
  const longSide = Math.max(minSide, roundTo(maxSide, multiple));
  const shortSide = clamp(roundTo(longSide * ratio, multiple), Math.min(minSide, longSide), longSide);
  return landscape
    ? { width: longSide, height: shortSide }
    : { width: shortSide, height: longSide };
}

function shapeLabel(radius) {
  const r = Number(radius) || 0;
  if (r <= 0.001) return '直角';
  if (r >= 0.999) return '圆形';
  return `圆角 ${Math.round(r * 100)}%`;
}

module.exports = {
  clamp,
  floorEven,
  evenAligned,
  mirrored,
  centeredMax,
  fitLongSide,
  shapeLabel,
};
