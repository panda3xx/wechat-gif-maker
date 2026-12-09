'use strict';

/**
 * 零依赖单文件打包与 Windows EXE 构建脚本（基于 Node.js 原生 --build-sea）
 *
 * 用法:
 *   node scripts/build-exe.js                 # 构建 WeChatGifMaker.exe + 便携版 ZIP（自动打包本机 ffmpeg/ffprobe）
 *   node scripts/build-exe.js --no-ffmpeg     # 仅构建独立 WeChatGifMaker.exe（不含 ffmpeg）
 *   node scripts/build-exe.js --ffmpeg-dir=X  # 指定 ffmpeg.exe / ffprobe.exe 所在目录
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { getFfmpegPath, getFfprobePath } = require('../src/media/ffmpegTools');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function toPosix(p) {
  return p.split(path.sep).join('/');
}

/**
 * 收集入口及所有本地相对依赖模块，打包成单个 CommonJS bundle.cjs
 */
function bundleCommonJs(entryAbsPath) {
  const visited = new Map(); // relPosixId -> { code, absPath }

  const resolveLocal = (fromDir, reqPath) => {
    const base = path.resolve(fromDir, reqPath);
    const candidates = [base, `${base}.js`, path.join(base, 'index.js')];
    for (const c of candidates) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    }
    throw new Error(`找不到本地模块: ${reqPath} (自 ${fromDir})`);
  };

  const walk = (absPath) => {
    const id = toPosix(path.relative(ROOT, absPath));
    if (visited.has(id)) return id;

    let code = fs.readFileSync(absPath, 'utf8');
    // 移除 shebang
    code = code.replace(/^#![^\r\n]*\r?\n/, '');
    visited.set(id, { code, absPath });

    // 查找所有 require('./...') / require('../...')
    const reqRe = /\brequire\s*\(\s*(['"])(\.[^'"]+)\1\s*\)/g;
    let m;
    while ((m = reqRe.exec(code)) !== null) {
      const targetAbs = resolveLocal(path.dirname(absPath), m[2]);
      walk(targetAbs);
    }
    return id;
  };

  const entryId = walk(entryAbsPath);
  const parts = [];
  parts.push(`'use strict';\n`);
  parts.push(`// Auto-generated single-file bundle for WeChat GIF Maker v${PKG.version}\n`);
  parts.push(`const __nativeRequire = require;\n`);
  parts.push(`const __path = __nativeRequire('node:path');\n`);
  parts.push(`const __modules = Object.create(null);\n`);
  parts.push(`const __cache = Object.create(null);\n`);

  for (const [id, { code }] of visited.entries()) {
    parts.push(`\n__modules[${JSON.stringify(id)}] = function(require, module, exports, __filename, __dirname) {\n`);
    parts.push(code);
    parts.push(`\n};\n`);
  }

  parts.push(`
function __resolveId(fromId, req) {
  const joined = __path.posix.normalize(__path.posix.join(__path.posix.dirname(fromId), req));
  if (__modules[joined]) return joined;
  if (__modules[joined + '.js']) return joined + '.js';
  if (__modules[joined + '/index.js']) return joined + '/index.js';
  throw new Error('Bundled module not found: ' + req + ' from ' + fromId);
}

function __load(id) {
  if (__cache[id]) return __cache[id].exports;
  const mod = { exports: {} };
  __cache[id] = mod;
  const localRequire = (req) => {
    if (req.startsWith('./') || req.startsWith('../')) {
      return __load(__resolveId(id, req));
    }
    return __nativeRequire(req);
  };
  localRequire.main = id === ${JSON.stringify(entryId)} ? mod : null;
  __modules[id](localRequire, mod, mod.exports, id, __path.posix.dirname(id));
  return mod.exports;
}

__load(${JSON.stringify(entryId)});
`);

  return parts.join('');
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(1024 * 1024);
  try {
    let bytes;
    while ((bytes = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytes === buf.length ? buf : buf.subarray(0, bytes));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function main() {
  const args = process.argv.slice(2);
  const skipFfmpeg = args.includes('--no-ffmpeg');
  const ffmpegDirArg = args.find((a) => a.startsWith('--ffmpeg-dir='));
  const customFfmpegDir = ffmpegDirArg ? ffmpegDirArg.slice('--ffmpeg-dir='.length) : '';

  fs.mkdirSync(DIST, { recursive: true });

  // 1. 生成单文件 JS bundle
  console.log('1/4 正在打包单文件脚本 (dist/bundle.cjs)...');
  const bundleCode = bundleCommonJs(path.join(ROOT, 'src', 'entry.js'));
  const bundlePath = path.join(DIST, 'bundle.cjs');
  fs.writeFileSync(bundlePath, bundleCode, 'utf8');

  // 2. 生成 Node SEA 配置（内嵌 public 前端静态资源）
  const isWin = process.platform === 'win32';
  const exeName = isWin ? 'WeChatGifMaker.exe' : 'WeChatGifMaker';
  const exePath = path.join(DIST, exeName);
  const seaConfig = {
    main: bundlePath,
    output: exePath,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: true,
    assets: {
      'public/index.html': path.join(ROOT, 'public', 'index.html'),
      'public/styles.css': path.join(ROOT, 'public', 'styles.css'),
      'public/app.js': path.join(ROOT, 'public', 'app.js'),
    },
  };
  const seaConfigPath = path.join(DIST, 'sea-config.json');
  fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2), 'utf8');

  // 3. 调用 Node 原生 --build-sea 构建可执行文件
  console.log(`2/4 正在使用 Node ${process.version} 原生 SEA 构建 ${exeName}...`);
  if (fs.existsSync(exePath)) fs.unlinkSync(exePath);
  execFileSync(process.execPath, [`--build-sea=${seaConfigPath}`], { stdio: 'inherit' });
  if (!fs.existsSync(exePath)) {
    throw new Error(`未生成可执行文件: ${exePath}`);
  }
  const exeSize = fs.statSync(exePath).size;
  console.log(`    已生成 ${exeName} (${formatMB(exeSize)})`);

  // 清理中间构建文件
  fs.rmSync(bundlePath, { force: true });
  fs.rmSync(seaConfigPath, { force: true });

  const checksumFiles = [exePath];

  // 4. 构建便携版发布目录与 ZIP（可选附带 ffmpeg + ffprobe）
  if (!skipFfmpeg && isWin) {
    const ffmpegBin = customFfmpegDir
      ? path.join(customFfmpegDir, 'ffmpeg.exe')
      : getFfmpegPath();
    const ffprobeBin = customFfmpegDir
      ? path.join(customFfmpegDir, 'ffprobe.exe')
      : getFfprobePath();

    if (fs.existsSync(ffmpegBin) && fs.existsSync(ffprobeBin)) {
      console.log('3/4 正在组装便携版目录（内置 ffmpeg.exe + ffprobe.exe）...');
      const stageName = `WeChatGifMaker-v${PKG.version}-win64`;
      const stageDir = path.join(DIST, stageName);
      fs.rmSync(stageDir, { recursive: true, force: true });
      fs.mkdirSync(stageDir, { recursive: true });

      fs.copyFileSync(exePath, path.join(stageDir, exeName));
      fs.copyFileSync(ffmpegBin, path.join(stageDir, 'ffmpeg.exe'));
      fs.copyFileSync(ffprobeBin, path.join(stageDir, 'ffprobe.exe'));
      for (const doc of ['README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.txt']) {
        const srcDoc = path.join(ROOT, doc);
        if (fs.existsSync(srcDoc)) {
          fs.copyFileSync(srcDoc, path.join(stageDir, doc));
        }
      }

      const zipPath = path.join(DIST, `${stageName}-portable.zip`);
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
      console.log(`4/4 正在压缩便携版发布包 (${path.basename(zipPath)})...`);
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Compress-Archive -Path '${stageDir}\\*' -DestinationPath '${zipPath}' -CompressionLevel Optimal -Force`,
        ],
        { stdio: 'inherit', windowsHide: true }
      );
      const zipSize = fs.statSync(zipPath).size;
      console.log(`    已生成便携版压缩包: ${zipPath} (${formatMB(zipSize)})`);
      checksumFiles.push(zipPath);
    } else {
      console.log('3/4 未找到本地 ffmpeg.exe / ffprobe.exe，跳过便携版 ZIP 打包（仅输出独立 EXE）。');
    }
  } else {
    console.log('3/4 已跳过内置 FFmpeg 打包（--no-ffmpeg）。');
  }

  // 生成 SHA256SUMS.txt
  const lines = checksumFiles.map((f) => `${sha256File(f)}  ${path.basename(f)}`);
  const sumPath = path.join(DIST, 'SHA256SUMS.txt');
  fs.writeFileSync(sumPath, lines.join('\n') + '\n', 'utf8');
  console.log(`\n✅ 构建完成！SHA-256 校验文件已写入: ${sumPath}`);
  lines.forEach((l) => console.log('  ' + l));
}

main();
