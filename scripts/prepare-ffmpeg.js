'use strict';

/**
 * 构建前准备内置 FFmpeg / FFprobe 到 vendor/bin（供 electron-builder 打包进 resources/bin）
 * 可通过环境变量 FFMPEG_BIN_DIR 或参数 --ffmpeg-dir=xxx 指定目录，否则自动探测本机 ffmpeg/ffprobe。
 */

const fs = require('node:fs');
const path = require('node:path');
const { getFfmpegPath, getFfprobePath } = require('../src/media/ffmpegTools');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'vendor', 'bin');

const argDir = process.argv.slice(2).find((a) => a.startsWith('--ffmpeg-dir='));
const customDir = argDir ? argDir.slice('--ffmpeg-dir='.length) : (process.env.FFMPEG_BIN_DIR || '');
const isWin = process.platform === 'win32';
const ffName = isWin ? 'ffmpeg.exe' : 'ffmpeg';
const fpName = isWin ? 'ffprobe.exe' : 'ffprobe';

const ffSrc = customDir ? path.join(customDir, ffName) : getFfmpegPath();
const fpSrc = customDir ? path.join(customDir, fpName) : getFfprobePath();

fs.mkdirSync(OUT_DIR, { recursive: true });

if (fs.existsSync(ffSrc) && fs.existsSync(fpSrc)) {
  const ffDest = path.join(OUT_DIR, ffName);
  const fpDest = path.join(OUT_DIR, fpName);
  fs.copyFileSync(ffSrc, ffDest);
  fs.copyFileSync(fpSrc, fpDest);
  if (!isWin) {
    fs.chmodSync(ffDest, 0o755);
    fs.chmodSync(fpDest, 0o755);
  }
  const mb = (p) => (fs.statSync(p).size / (1024 * 1024)).toFixed(1) + ' MB';
  console.log(`✅ 已准备内置 FFmpeg: ${ffSrc} (${mb(ffSrc)}) & ${fpName} (${mb(fpSrc)})`);
} else {
  console.warn('⚠️ 未找到本地 ffmpeg / ffprobe，将构建不含内置 FFmpeg 的包（运行时自动使用系统 PATH 中的 FFmpeg）。');
}
