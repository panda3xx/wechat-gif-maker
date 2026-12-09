'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { runFfmpeg } = require('./ffmpegTools');

/**
 * 缩略图与浏览器可播放代理缓存（对应 telegram-sticker-maker 的 ProxyCache + ThumbnailService）
 * - 为每个导入素材生成快速 PNG 缩略图
 * - 当在剪辑弹窗中打开 MKV / AVI / MOV / FLV / GIF / APNG 等浏览器不原生支持拖动的时间轴素材时，
 *   自动用 FFmpeg 生成轻量级 H.264 MP4（关键帧密集，拖动顺滑）
 */

function fileKey(filePath) {
  const stat = fs.statSync(filePath);
  return crypto
    .createHash('sha1')
    .update(`${path.resolve(filePath)}|${stat.mtimeMs}|${stat.size}`)
    .digest('hex')
    .slice(0, 16);
}

const inFlightThumbs = new Map();
const inFlightProxies = new Map();

async function ensureThumbnail(filePath, cacheDir, info) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const key = fileKey(filePath);
  const outPath = path.join(cacheDir, `thumb_${key}.png`);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
    return outPath;
  }
  if (inFlightThumbs.has(outPath)) return inFlightThumbs.get(outPath);

  const promise = (async () => {
    const seekTime = info && info.isVideo && info.duration > 1.0 ? Math.min(0.5, info.duration * 0.2) : 0;
    const args = [];
    if (seekTime > 0) args.push('-ss', seekTime.toFixed(3));
    if (info && info.hasAlpha && info.videoCodec === 'vp9') {
      args.push('-c:v', 'libvpx-vp9');
    } else if (info && info.hasAlpha && info.videoCodec === 'vp8') {
      args.push('-c:v', 'libvpx');
    }
    args.push(
      '-i', filePath,
      '-frames:v', '1',
      '-vf', "scale='min(160,iw)':'min(160,ih)':force_original_aspect_ratio=decrease",
      '-f', 'image2',
      outPath
    );
    const run = await runFfmpeg(args, { timeoutMs: 25000 });
    inFlightThumbs.delete(outPath);
    if (!run.ok || !fs.existsSync(outPath)) return '';
    return outPath;
  })();

  inFlightThumbs.set(outPath, promise);
  return promise;
}

function browserCanPlayDirectly(filePath, info) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  if (!info || !info.isVideo) return false;
  if (ext === 'mp4' && (info.videoCodec === 'h264' || info.videoCodec === 'av1')) return true;
  if (ext === 'webm' && (info.videoCodec === 'vp8' || info.videoCodec === 'vp9')) return true;
  return false;
}

async function ensurePreviewVideo(filePath, cacheDir, info) {
  if (!info || !info.isVideo) return filePath;
  if (browserCanPlayDirectly(filePath, info)) return filePath;

  fs.mkdirSync(cacheDir, { recursive: true });
  const key = fileKey(filePath);
  const outPath = path.join(cacheDir, `proxy_${key}.mp4`);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
    return outPath;
  }
  if (inFlightProxies.has(outPath)) return inFlightProxies.get(outPath);

  const promise = (async () => {
    const tempPath = `${outPath}.part.mp4`;
    const args = [];
    if (info.hasAlpha && info.videoCodec === 'vp9') {
      args.push('-c:v', 'libvpx-vp9');
    }
    args.push(
      '-i', filePath,
      '-map', '0:v:0',
      '-map', '0:a:0?',
      '-vf', "scale=-2:'min(540,ih)':flags=bicubic,format=yuv420p",
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '22',
      '-g', '12',
      '-bf', '0',
      '-c:a', 'aac',
      '-b:a', '96k',
      '-movflags', '+faststart',
      tempPath
    );
    const run = await runFfmpeg(args, { timeoutMs: 120000 });
    inFlightProxies.delete(outPath);
    if (run.ok && fs.existsSync(tempPath)) {
      try {
        if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
        fs.renameSync(tempPath, outPath);
        return outPath;
      } catch (_) {}
    }
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch (_) {}
    return filePath;
  })();

  inFlightProxies.set(outPath, promise);
  return promise;
}

function measureCacheDir(cacheDir) {
  if (!fs.existsSync(cacheDir)) return { files: 0, bytes: 0 };
  let files = 0;
  let bytes = 0;
  for (const name of fs.readdirSync(cacheDir)) {
    const full = path.join(cacheDir, name);
    try {
      const st = fs.statSync(full);
      if (st.isFile()) {
        files += 1;
        bytes += st.size;
      }
    } catch (_) {}
  }
  return { files, bytes };
}

function clearCacheDir(cacheDir) {
  if (!fs.existsSync(cacheDir)) return;
  for (const name of fs.readdirSync(cacheDir)) {
    const full = path.join(cacheDir, name);
    try {
      fs.rmSync(full, { recursive: true, force: true });
    } catch (_) {}
  }
}

module.exports = {
  ensureThumbnail,
  ensurePreviewVideo,
  measureCacheDir,
  clearCacheDir,
};
