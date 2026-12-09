'use strict';

/**
 * 零依赖生成 WeChat GIF Maker 的 256x256 PNG 与 Windows .ico 应用图标
 * （绿色渐变圆角底 + 简洁白色微信表情笑脸 & GIF 动效星芒）
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function mix(a, b, t) {
  return a + (b - a) * clamp(t, 0, 1);
}

function renderIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const half = size / 2;
  const rCorner = size * 0.22;
  const pad = size * 0.06;
  const boxHalf = half - pad;
  const inner = boxHalf - rCorner;

  for (let y = 0; y < size; y++) {
    const rowOff = y * (size * 4 + 1);
    raw[rowOff] = 0;
    for (let x = 0; x < size; x++) {
      const px = x + 0.5 - half;
      const py = y + 0.5 - half;

      // 外层圆角方形 SDF
      const ax = Math.abs(px);
      const ay = Math.abs(py);
      const dx = Math.max(0, ax - inner);
      const dy = Math.max(0, ay - inner);
      const dist = Math.hypot(dx, dy) + Math.min(Math.max(ax - inner, ay - inner), 0) - rCorner;
      const bgAlpha = clamp(0.5 - dist, 0, 1);

      if (bgAlpha <= 0) continue;

      // 左上 #07c160 -> 右下 #0ea5e9 渐变
      const t = clamp(((x + y) / (size * 2)), 0, 1);
      let r = mix(7, 14, t);
      let g = mix(193, 165, t);
      let b = mix(96, 233, t);

      // 中心白色圆润聊天表情气泡（圆 + 左下小尾巴）
      const cx = 0;
      const cy = -size * 0.02;
      const faceR = size * 0.30;
      const dFace = Math.hypot(px - cx, py - cy) - faceR;
      // 小三角气泡尖角（右下）
      const tailCx = size * 0.20;
      const tailCy = size * 0.21;
      const dTail = Math.hypot(px - tailCx, py - tailCy) - size * 0.09;
      const dBubble = Math.min(dFace, dTail);
      const bubbleAlpha = clamp(0.5 - dBubble, 0, 1);

      // 气泡内表情眼睛 & 微笑弧线
      let fgMask = bubbleAlpha;
      if (bubbleAlpha > 0) {
        const eyeY = cy - size * 0.05;
        const eyeX = size * 0.105;
        const eyeR = size * 0.036;
        const dLeftEye = Math.hypot(px + eyeX, py - eyeY) - eyeR;
        const dRightEye = Math.hypot(px - eyeX, py - eyeY) - eyeR;

        // 微笑圆弧
        const mouthCy = cy + size * 0.025;
        const mouthR = size * 0.12;
        const dMouthRing = Math.abs(Math.hypot(px, py - mouthCy) - mouthR) - size * 0.024;
        const inSmileArc = py > mouthCy + size * 0.015 && Math.abs(px) < size * 0.135;
        const dMouth = inSmileArc ? dMouthRing : 99;

        const featureAlpha = clamp(0.5 - Math.min(dLeftEye, dRightEye, dMouth), 0, 1);
        fgMask = bubbleAlpha * (1 - featureAlpha);
      }

      // 右上角闪亮星芒
      const sx = px - size * 0.27;
      const sy = py + size * 0.27;
      const star = Math.pow(Math.abs(sx), 0.55) + Math.pow(Math.abs(sy), 0.55) - Math.pow(size * 0.10, 0.55);
      const starAlpha = clamp(0.5 - star * 2.2, 0, 1);

      const whiteMix = clamp(Math.max(fgMask, starAlpha * 0.95), 0, 1);
      r = mix(r, 255, whiteMix);
      g = mix(g, 255, whiteMix);
      b = mix(b, 255, whiteMix);

      const off = rowOff + 1 + x * 4;
      raw[off] = Math.round(r);
      raw[off + 1] = Math.round(g);
      raw[off + 2] = Math.round(b);
      raw[off + 3] = Math.round(bgAlpha * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIcoFromPngs(pngEntries) {
  const count = pngEntries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;
  for (const { size, data } of pngEntries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += data.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.data)]);
}

const buildDir = path.resolve(__dirname, '..', 'build');
fs.mkdirSync(buildDir, { recursive: true });

const sizes = [16, 32, 48, 64, 128, 256];
const pngEntries = sizes.map((size) => ({ size, data: renderIconPng(size) }));
const png256 = pngEntries[pngEntries.length - 1].data;

fs.writeFileSync(path.join(buildDir, 'icon.png'), png256);
fs.writeFileSync(path.join(buildDir, 'icon.ico'), buildIcoFromPngs(pngEntries));
console.log('✅ 已生成应用图标: build/icon.png & build/icon.ico');
