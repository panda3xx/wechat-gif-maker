'use strict';

const fs = require('node:fs');
const zlib = require('node:zlib');

/**
 * 零依赖抗锯齿圆角/圆形灰度 PNG 遮罩生成器
 * 与 telegram-sticker-maker 的 FilterGraph::writeRoundMask 等价：
 *   - 使用精确的有符号距离场 (SDF) 计算每个像素边缘覆盖率，抗锯齿极其平滑
 *   - radius = 0 -> 直角全白，radius = 1 -> 圆形 / 胶囊形
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

/**
 * 生成灰度 PNG Buffer（colorType = 0, bitDepth = 8）
 */
function buildRoundMaskPng(width, height, radiusRatio) {
  const w = Math.max(2, Math.round(width));
  const h = Math.max(2, Math.round(height));
  const ratio = Math.max(0, Math.min(1, Number(radiusRatio) || 0));
  const r = (Math.min(w, h) / 2) * ratio;

  const halfW = w / 2;
  const halfH = h / 2;
  const innerW = Math.max(0, halfW - r);
  const innerH = Math.max(0, halfH - r);

  // 每行 1 字节过滤头 (0 = None) + w 字节灰度值
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) {
    const rowOff = y * (w + 1);
    raw[rowOff] = 0;
    const py = Math.abs(y + 0.5 - halfH);
    const dy = Math.max(0, py - innerH);
    for (let x = 0; x < w; x++) {
      const px = Math.abs(x + 0.5 - halfW);
      const dx = Math.max(0, px - innerW);
      // 圆角矩形 SDF：负值在内，正值在外
      const outside = Math.hypot(dx, dy);
      const inside = Math.min(Math.max(px - innerW, py - innerH), 0);
      const dist = outside + inside - r;
      // 1px 抗锯齿过渡
      let alpha = 0.5 - dist;
      if (alpha <= 0) alpha = 0;
      else if (alpha >= 1) alpha = 1;
      raw[rowOff + 1 + x] = Math.round(alpha * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = zlib.deflateSync(raw, { level: 6 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function writeRoundMask(width, height, radiusRatio, filePath) {
  const buf = buildRoundMaskPng(width, height, radiusRatio);
  fs.writeFileSync(filePath, buf);
}

module.exports = {
  buildRoundMaskPng,
  writeRoundMask,
};
