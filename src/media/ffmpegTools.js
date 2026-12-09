'use strict';

const { spawn, execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

let cachedFfmpeg = null;
let cachedFfprobe = null;

function findExecutable(name) {
  const envKey = name.toUpperCase() + '_PATH';
  if (process.env[envKey] && fs.existsSync(process.env[envKey])) {
    return process.env[envKey];
  }
  const exeName = process.platform === 'win32' ? `${name}.exe` : name;
  // 优先查找可执行文件同目录及 bin/ 子目录（便携版打包内置 ffmpeg.exe）
  const execDir = path.dirname(process.execPath);
  const cwdDir = process.cwd();
  const localCandidates = [
    path.join(execDir, exeName),
    path.join(execDir, 'bin', exeName),
    path.join(cwdDir, exeName),
    path.join(cwdDir, 'bin', exeName),
  ];
  for (const candidate of localCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const out = execFileSync(cmd, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && fs.existsSync(first)) return first;
  } catch (_) {
    // fallback below
  }
  return name;
}

function getFfmpegPath() {
  if (!cachedFfmpeg) cachedFfmpeg = findExecutable('ffmpeg');
  return cachedFfmpeg;
}

function getFfprobePath() {
  if (!cachedFfprobe) cachedFfprobe = findExecutable('ffprobe');
  return cachedFfprobe;
}

function checkTools() {
  const result = { ffmpeg: false, ffprobe: false, ffmpegVersion: '' };
  try {
    const out = execFileSync(getFfmpegPath(), ['-version'], { encoding: 'utf8', timeout: 5000 });
    result.ffmpeg = true;
    result.ffmpegVersion = (out.split(/\r?\n/)[0] || '').trim();
  } catch (_) {
    result.ffmpeg = false;
  }
  try {
    execFileSync(getFfprobePath(), ['-version'], { encoding: 'utf8', timeout: 5000 });
    result.ffprobe = true;
  } catch (_) {
    result.ffprobe = false;
  }
  return result;
}

/**
 * 运行外部命令（支持超时、取消信号、实时进度解析）
 */
function runProcess(exe, args, options = {}) {
  const {
    cwd,
    timeoutMs = 120000,
    signal,
    captureStdout = true,
    onStdoutLine,
  } = options;

  return new Promise((resolve) => {
    if (signal && signal.aborted) {
      return resolve({ ok: false, cancelled: true, code: -1, stdout: Buffer.alloc(0), stderr: '已取消' });
    }

    const child = spawn(exe, args, {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let pendingLine = '';
    let settled = false;
    let cancelled = false;
    let timedOut = false;

    const finish = (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      const stderrText = Buffer.concat(stderrChunks).toString('utf8');
      const stdoutBuf = Buffer.concat(stdoutChunks);
      if (cancelled) {
        return resolve({ ok: false, cancelled: true, code: -1, stdout: stdoutBuf, stderr: '已取消' });
      }
      if (timedOut) {
        return resolve({ ok: false, cancelled: false, code: -1, stdout: stdoutBuf, stderr: '执行超时' });
      }
      resolve({
        ok: code === 0,
        cancelled: false,
        code,
        stdout: stdoutBuf,
        stderr: stderrText,
      });
    };

    const onAbort = () => {
      cancelled = true;
      try {
        child.kill('SIGKILL');
      } catch (_) {}
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const timer = timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          try {
            child.kill('SIGKILL');
          } catch (_) {}
        }, timeoutMs)
      : null;

    child.stdout.on('data', (chunk) => {
      if (captureStdout) stdoutChunks.push(chunk);
      if (onStdoutLine) {
        pendingLine += chunk.toString('utf8');
        let nl;
        while ((nl = pendingLine.indexOf('\n')) >= 0) {
          const line = pendingLine.slice(0, nl).trim();
          pendingLine = pendingLine.slice(nl + 1);
          if (line) onStdoutLine(line);
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrChunks.push(chunk);
    });

    child.on('error', (err) => {
      stderrChunks.push(Buffer.from(err.message));
      finish(-1);
    });

    child.on('close', (code) => {
      finish(code ?? -1);
    });
  });
}

/**
 * 运行 FFmpeg 并解析 `-progress pipe:1` 进度回调
 */
async function runFfmpeg(args, options = {}) {
  const {
    cwd,
    duration = 0,
    fromPercent = 0,
    toPercent = 100,
    onProgress,
    signal,
    captureStdout = false,
    timeoutMs = 180000,
  } = options;

  const fullArgs = ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error'];
  if (!captureStdout) {
    fullArgs.push('-progress', 'pipe:1', '-nostats');
  }
  fullArgs.push(...args);

  let lastPercent = fromPercent;
  if (onProgress) onProgress(fromPercent);

  const res = await runProcess(getFfmpegPath(), fullArgs, {
    cwd,
    signal,
    timeoutMs,
    captureStdout,
    onStdoutLine: captureStdout
      ? undefined
      : (line) => {
          if (duration > 0 && line.startsWith('out_time_us=')) {
            const t = Number(line.slice(12)) / 1e6;
            if (Number.isFinite(t)) {
              const frac = Math.max(0, Math.min(1, t / duration));
              const pct = Math.round(fromPercent + frac * (toPercent - fromPercent));
              if (pct !== lastPercent) {
                lastPercent = pct;
                if (onProgress) onProgress(pct);
              }
            }
          }
        },
  });

  if (res.ok && onProgress) onProgress(toPercent);
  const errLines = (res.stderr || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  res.errorSummary = res.ok
    ? ''
    : errLines.length > 0
    ? errLines[errLines.length - 1]
    : `ffmpeg 退出码 ${res.code}`;
  return res;
}

/**
 * 查找系统可用的中文字体路径（供可选配字 drawtext 使用）
 */
function findChineseFont() {
  const candidates =
    process.platform === 'win32'
      ? [
          'C:/Windows/Fonts/msyhbd.ttc',
          'C:/Windows/Fonts/msyh.ttc',
          'C:/Windows/Fonts/simhei.ttf',
          'C:/Windows/Fonts/simsun.ttc',
        ]
      : process.platform === 'darwin'
      ? [
          '/System/Library/Fonts/PingFang.ttc',
          '/System/Library/Fonts/STHeiti Medium.ttc',
          '/System/Library/Fonts/Hiragino Sans GB.ttc',
        ]
      : [
          '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
          '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
          '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
        ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return '';
}

module.exports = {
  getFfmpegPath,
  getFfprobePath,
  checkTools,
  runProcess,
  runFfmpeg,
  findChineseFont,
};
