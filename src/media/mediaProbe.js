'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  SUPPORTED_VIDEO_EXTS,
  SUPPORTED_ANIM_EXTS,
  SUPPORTED_IMAGE_EXTS,
  normalizeFrameRate,
} = require('../core/spec');
const { getFfprobePath, runProcess } = require('./ffmpegTools');

function parseRational(text) {
  if (!text) return 0;
  const s = String(text);
  const parts = s.split('/');
  if (parts.length === 2) {
    const den = Number(parts[1]);
    return den > 0 ? Number(parts[0]) / den : 0;
  }
  return Number(s) || 0;
}

function pixelFormatHasAlpha(pixFmt) {
  const f = String(pixFmt || '').toLowerCase();
  return (
    f.startsWith('yuva') ||
    f.startsWith('gbrap') ||
    f.startsWith('ya') ||
    f.includes('rgba') ||
    f.includes('bgra') ||
    f.includes('argb') ||
    f.includes('abgr') ||
    f === 'pal8'
  );
}

function tagsSayAlpha(tags) {
  if (!tags || typeof tags !== 'object') return false;
  for (const [k, v] of Object.entries(tags)) {
    if (k.toLowerCase() === 'alpha_mode' && String(v).trim() === '1') return true;
  }
  return false;
}

function rotationOf(stream, frames) {
  const findRot = (list) => {
    if (!Array.isArray(list)) return null;
    for (const item of list) {
      if (item && typeof item.rotation !== 'undefined') {
        return Math.round(Number(item.rotation) || 0);
      }
    }
    return null;
  };
  const r1 = findRot(stream.side_data_list);
  if (r1 !== null) return r1;
  if (Array.isArray(frames)) {
    for (const f of frames) {
      if (f && f.media_type === 'video' && f.stream_index === stream.index) {
        const r2 = findRot(f.side_data_list);
        if (r2 !== null) return r2;
      }
    }
  }
  return 0;
}

/**
 * 简单扫描 GIF 文件头判断是否有透明色标志以及真实帧数/时长
 */
function inspectGifHeader(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 14) return null;
    const sig = buf.slice(0, 6).toString('ascii');
    if (sig !== 'GIF87a' && sig !== 'GIF89a') return null;

    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    const packed = buf[10];
    let pos = 13;
    if (packed & 0x80) {
      const gctSize = 3 * (1 << ((packed & 0x07) + 1));
      pos += gctSize;
    }

    let frames = 0;
    let totalDelayMs = 0;
    let hasAlpha = false;

    while (pos < buf.length) {
      const b = buf[pos++];
      if (b === 0x3b) break; // trailer
      if (b === 0x21) {
        // Extension
        if (pos >= buf.length) break;
        const label = buf[pos++];
        if (label === 0xf9 && pos + 5 <= buf.length) {
          // Graphic Control Extension
          const blockSize = buf[pos++];
          const gcePacked = buf[pos];
          if (gcePacked & 0x01) hasAlpha = true;
          const delayCs = buf.readUInt16LE(pos + 1);
          // GIF 标准中 0 或 1cs 通常按 100ms 处理
          totalDelayMs += (delayCs <= 1 ? 10 : delayCs) * 10;
          pos += blockSize;
          if (pos < buf.length && buf[pos] === 0) pos++;
        } else {
          // Skip sub-blocks
          while (pos < buf.length) {
            const len = buf[pos++];
            if (len === 0) break;
            pos += len;
          }
        }
      } else if (b === 0x2c) {
        // Image Descriptor
        frames += 1;
        if (pos + 9 > buf.length) break;
        const imgPacked = buf[pos + 8];
        pos += 9;
        if (imgPacked & 0x80) {
          pos += 3 * (1 << ((imgPacked & 0x07) + 1));
        }
        pos += 1; // LZW min code size
        while (pos < buf.length) {
          const len = buf[pos++];
          if (len === 0) break;
          pos += len;
        }
      } else {
        break;
      }
    }

    const animated = frames > 1;
    const duration = totalDelayMs > 0 ? totalDelayMs / 1000 : 0;
    const fps = animated && duration > 0 ? frames / duration : 0;
    return { width, height, frames, animated, duration, fps, hasAlpha };
  } catch (_) {
    return null;
  }
}

/**
 * 简单扫描 PNG 文件头判断是否有透明通道及是否为 APNG
 */
function inspectPngHeader(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 33) return null;
    if (buf[0] !== 137 || buf[1] !== 80 || buf[2] !== 78 || buf[3] !== 71) return null;
    const colorType = buf[25];
    let hasAlpha = colorType === 4 || colorType === 6;
    let animated = false;
    let pos = 8;
    while (pos + 8 <= buf.length) {
      const len = buf.readUInt32BE(pos);
      const type = buf.slice(pos + 4, pos + 8).toString('ascii');
      if (type === 'tRNS') hasAlpha = true;
      if (type === 'acTL') animated = true;
      if (type === 'IEND') break;
      pos += 12 + len;
    }
    return { hasAlpha, animated };
  } catch (_) {
    return null;
  }
}

function classifyByExt(filePath) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  if (SUPPORTED_VIDEO_EXTS.has(ext)) return 'video';
  if (SUPPORTED_ANIM_EXTS.has(ext)) return 'anim_or_image';
  if (SUPPORTED_IMAGE_EXTS.has(ext)) return 'image';
  return 'unsupported';
}

/**
 * 探测媒体文件元数据（宽、高、时长、帧率、是否动图、透明通道、旋转摆正）
 */
async function probeMedia(filePath) {
  if (!fs.existsSync(filePath)) {
    return { ok: false, error: '文件不存在' };
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    return { ok: false, error: '不是有效文件' };
  }

  const ext = path.extname(filePath).slice(1).toLowerCase();
  const roughKind = classifyByExt(filePath);
  if (roughKind === 'unsupported') {
    return { ok: false, error: `不支持的格式: .${ext}` };
  }

  const run = await runProcess(
    getFfprobePath(),
    [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      '-show_frames',
      '-read_intervals', '%+#1',
      filePath,
    ],
    { timeoutMs: 30000 }
  );

  if (!run.ok) {
    return { ok: false, error: `ffprobe 探测失败: ${run.stderr.trim() || `退出码 ${run.code}`}` };
  }

  let doc;
  try {
    doc = JSON.parse(run.stdout.toString('utf8'));
  } catch (err) {
    return { ok: false, error: '无法解析 ffprobe JSON 输出' };
  }

  const streams = Array.isArray(doc.streams) ? doc.streams : [];
  const video = streams.find(
    (s) =>
      s.codec_type === 'video' &&
      !(roughKind === 'video' && s.disposition && s.disposition.attached_pic === 1)
  );
  if (!video) {
    return { ok: false, error: '未找到视频或图像流' };
  }

  const format = doc.format || {};
  let width = Number(video.width) || 0;
  let height = Number(video.height) || 0;
  const rotation = ((rotationOf(video, doc.frames) % 360) + 360) % 360;
  if (rotation === 90 || rotation === 270) {
    [width, height] = [height, width];
  }

  let hasAlpha = pixelFormatHasAlpha(video.pix_fmt) || tagsSayAlpha(video.tags);
  let isAnimated = roughKind === 'video';
  let isAnimatedImage = false;
  let duration = Math.max(0, Number(format.duration) || Number(video.duration) || 0);
  let fps = parseRational(video.avg_frame_rate);
  if (!(fps > 0 && fps <= 240)) fps = parseRational(video.r_frame_rate);
  const nbFrames = Number(video.nb_frames) || 0;
  if (!(fps > 0 && fps <= 240) && nbFrames > 0 && duration > 0) {
    fps = nbFrames / duration;
  }

  if (ext === 'gif') {
    const gifInfo = inspectGifHeader(filePath);
    if (gifInfo) {
      hasAlpha = gifInfo.hasAlpha;
      isAnimated = gifInfo.animated;
      isAnimatedImage = gifInfo.animated;
      if (gifInfo.animated && gifInfo.duration > 0) {
        duration = gifInfo.duration;
        fps = gifInfo.fps;
      }
    } else {
      isAnimated = nbFrames > 1 || duration > 0.05;
      isAnimatedImage = isAnimated;
    }
  } else if (ext === 'png' || ext === 'apng') {
    const pngInfo = inspectPngHeader(filePath);
    if (pngInfo) {
      hasAlpha = pngInfo.hasAlpha;
      if (pngInfo.animated) {
        isAnimated = true;
        isAnimatedImage = true;
      }
    }
  } else if (ext === 'webp') {
    if (nbFrames > 1 || duration > 0.05) {
      isAnimated = true;
      isAnimatedImage = true;
    }
  }

  if (width <= 0 || height <= 0) {
    return { ok: false, error: '无法读取画面尺寸' };
  }

  return {
    ok: true,
    info: {
      fileName: path.basename(filePath),
      fileSize: stat.size,
      width,
      height,
      duration: isAnimated ? duration : 0,
      fps: isAnimated ? normalizeFrameRate(fps) : 0,
      hasAlpha,
      isVideo: isAnimated,
      isAnimatedImage,
      videoCodec: String(video.codec_name || ''),
      container: String(format.format_name || ext),
    },
  };
}

module.exports = {
  probeMedia,
  inspectGifHeader,
  inspectPngHeader,
};
