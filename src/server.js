'use strict';

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const crypto = require('node:crypto');

let seaModule = null;
try {
  seaModule = require('node:sea');
} catch (_) {}

function isRunningAsSea() {
  return Boolean(seaModule && typeof seaModule.isSea === 'function' && seaModule.isSea());
}

function resolveRuntimeRoot() {
  if (process.env.WGM_DATA_ROOT) {
    fs.mkdirSync(process.env.WGM_DATA_ROOT, { recursive: true });
    return process.env.WGM_DATA_ROOT;
  }
  if (!isRunningAsSea()) {
    return path.resolve(__dirname, '..');
  }
  const exeDir = path.dirname(process.execPath);
  try {
    fs.accessSync(exeDir, fs.constants.W_OK);
    return exeDir;
  } catch (_) {
    const appData = process.env.LOCALAPPDATA || os.homedir();
    const fallback = path.join(appData, 'WeChatGifMaker');
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }
}

function readEmbeddedAsset(assetKey) {
  if (!isRunningAsSea()) return null;
  try {
    const raw = seaModule.getRawAsset(assetKey);
    return Buffer.from(raw);
  } catch (_) {
    return null;
  }
}

const {
  OUTPUT_MODES,
  ENCODE_PRESETS,
  CROP_ASPECTS,
  ALL_SUPPORTED_EXTS,
  formatBytes,
} = require('./core/spec');
const { checkTools } = require('./media/ffmpegTools');
const { probeMedia } = require('./media/mediaProbe');
const {
  ensureThumbnail,
  ensurePreviewVideo,
  measureCacheDir,
  clearCacheDir,
} = require('./media/proxyCache');
const { TaskStore, sanitizeName } = require('./app/taskStore');
const { BatchRunner } = require('./app/batchRunner');

const APP_ROOT = path.resolve(__dirname, '..');
const PROJECT_ROOT = resolveRuntimeRoot();
const PUBLIC_DIR = path.join(APP_ROOT, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ico': 'image/x-icon',
  '.zip': 'application/zip',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, limitBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        req.destroy();
        reject(new Error('请求体过大'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(new Error('无效的 JSON 请求'));
      }
    });
    req.on('error', reject);
  });
}

function streamFileWithRange(req, res, filePath, contentTypeOverride) {
  if (!filePath || !fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = contentTypeOverride || MIME_TYPES[ext] || 'application/octet-stream';
  const range = req.headers.range;

  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    const start = m[1] ? parseInt(m[1], 10) : 0;
    const end = m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
    if (start >= stat.size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Type': contentType,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(filePath).pipe(res);
}

function collectMediaFilesRecursive(targetPath, out = []) {
  if (!fs.existsSync(targetPath)) return out;
  const st = fs.statSync(targetPath);
  if (st.isFile()) {
    const ext = path.extname(targetPath).slice(1).toLowerCase();
    if (ALL_SUPPORTED_EXTS.has(ext)) out.push(targetPath);
    return out;
  }
  if (st.isDirectory()) {
    for (const entry of fs.readdirSync(targetPath)) {
      collectMediaFilesRecursive(path.join(targetPath, entry), out);
    }
  }
  return out;
}

function openInFileExplorer(targetPath) {
  const dir = fs.existsSync(targetPath)
    ? fs.statSync(targetPath).isDirectory()
      ? targetPath
      : path.dirname(targetPath)
    : targetPath;
  fs.mkdirSync(dir, { recursive: true });
  if (process.platform === 'win32') {
    spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [dir], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [dir], { detached: true, stdio: 'ignore' }).unref();
  }
}

function pickFolderDialog(initialDir) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      return resolve({ ok: false, error: '当前系统请直接输入文件夹路径' });
    }
    const safeInit = String(initialDir || '').replace(/'/g, "''");
    const ps = [
      'Add-Type -AssemblyName System.Windows.Forms;',
      '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog;',
      '$dlg.Description = "选择微信 GIF 输出目录";',
      safeInit ? `if (Test-Path '${safeInit}') { $dlg.SelectedPath = '${safeInit}'; }` : '',
      'if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }',
    ].join(' ');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-STA', '-Command', ps],
      { encoding: 'utf8', timeout: 60000, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve({ ok: false, error: err.message });
        const picked = (stdout || '').trim();
        resolve({ ok: Boolean(picked), path: picked });
      }
    );
  });
}

function createAppServer(options = {}) {
  const store = new TaskStore(PROJECT_ROOT);
  const runner = new BatchRunner(store);
  const sseClients = new Set();

  const broadcast = (event, payload) => {
    const line = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(line);
      } catch (_) {
        sseClients.delete(res);
      }
    }
  };

  runner.on('log', (entry) => broadcast('log', entry));
  runner.on('logs_cleared', () => broadcast('logs_cleared', {}));
  runner.on('task_update', (payload) => broadcast('task_update', payload));
  runner.on('batch_start', (payload) => broadcast('batch_start', payload));
  runner.on('batch_done', (payload) => broadcast('batch_done', payload));

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    const pathname = reqUrl.pathname;
    const method = req.method || 'GET';

    try {
      // ---------------------- SSE 事件流 ----------------------
      if (method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(`event: hello\ndata: ${JSON.stringify({ running: runner.running })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      // ---------------------- 初始化状态 ----------------------
      if (method === 'GET' && pathname === '/api/state') {
        const cache = measureCacheDir(store.cacheDir);
        return sendJson(res, 200, {
          tools: checkTools(),
          modes: OUTPUT_MODES,
          presets: ENCODE_PRESETS,
          aspects: CROP_ASPECTS,
          settings: store.settings,
          tasks: store.toClientTasks(),
          running: runner.running,
          logs: runner.logs,
          cache: { ...cache, text: cache.files ? `${cache.files} 个文件 · ${formatBytes(cache.bytes)}` : '缓存为空' },
        });
      }

      // ---------------------- 更新设置 ----------------------
      if (method === 'PATCH' && pathname === '/api/settings') {
        const patch = await readJsonBody(req);
        const settings = store.updateSettings(patch);
        return sendJson(res, 200, { ok: true, settings });
      }

      // ---------------------- 流式上传单个文件 ----------------------
      if (method === 'POST' && pathname === '/api/upload') {
        let rawName = reqUrl.searchParams.get('filename');
        if (!rawName && req.headers['x-file-name']) {
          try {
            rawName = decodeURIComponent(String(req.headers['x-file-name']));
          } catch (_) {
            rawName = String(req.headers['x-file-name']);
          }
        }
        rawName = rawName || 'upload.mp4';
        const ext = path.extname(rawName).toLowerCase().replace(/[^a-z0-9.]/g, '') || '.mp4';
        const stem = sanitizeName(path.basename(rawName, path.extname(rawName))) || 'media';
        // 磁盘临时上传文件使用纯 ASCII 安全名，彻底规避 Windows 路径超长、Emoji/特殊字符或省略号导致的写入/ffprobe 异常
        const uniqueName = `upload_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
        const destPath = path.join(store.uploadsDir, uniqueName);
        fs.mkdirSync(store.uploadsDir, { recursive: true });

        await new Promise((resolve, reject) => {
          const ws = fs.createWriteStream(destPath);
          req.pipe(ws);
          ws.on('finish', resolve);
          ws.on('error', reject);
          req.on('error', reject);
        });

        const probed = await probeMedia(destPath);
        if (!probed.ok) {
          try {
            fs.unlinkSync(destPath);
          } catch (_) {}
          runner.log(`跳过素材 ${rawName}: ${probed.error}`, 'warn');
          return sendJson(res, 400, { ok: false, error: probed.error });
        }

        // 保留原始文件名用于显示和命名
        probed.info.fileName = path.basename(rawName);
        const task = store.createTask(destPath, probed.info, { label: stem });
        store.addTask(task);
        // 异步预热缩略图
        ensureThumbnail(destPath, store.cacheDir, probed.info).catch(() => {});
        runner.log(`已导入素材: ${rawName} (${probed.info.width}×${probed.info.height}${probed.info.isVideo ? ` · ${probed.info.duration.toFixed(1)}s` : ''})`);
        return sendJson(res, 200, { ok: true, task, tasks: store.toClientTasks() });
      }

      // ---------------------- 按本地路径导入文件/文件夹 ----------------------
      if (method === 'POST' && pathname === '/api/import-paths') {
        const body = await readJsonBody(req);
        const rawPaths = Array.isArray(body.paths) ? body.paths : [];
        const files = [];
        for (const p of rawPaths) {
          collectMediaFilesRecursive(String(p).trim().replace(/^["']|["']$/g, ''), files);
        }
        const added = [];
        const errors = [];
        for (const f of files) {
          const probed = await probeMedia(f);
          if (!probed.ok) {
            errors.push(`${path.basename(f)}: ${probed.error}`);
            continue;
          }
          const task = store.createTask(f, probed.info);
          store.addTask(task);
          ensureThumbnail(f, store.cacheDir, probed.info).catch(() => {});
          added.push(task);
        }
        return sendJson(res, 200, { ok: true, addedCount: added.length, errors, tasks: store.toClientTasks() });
      }

      // ---------------------- 任务 CRUD ----------------------
      const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname);
      if (taskMatch) {
        const taskId = decodeURIComponent(taskMatch[1]);
        if (method === 'PATCH') {
          const patch = await readJsonBody(req);
          const updated = store.updateTask(taskId, patch);
          if (!updated) return sendJson(res, 404, { ok: false, error: '任务不存在' });
          return sendJson(res, 200, { ok: true, tasks: store.toClientTasks() });
        }
        if (method === 'DELETE') {
          const ok = store.removeTask(taskId);
          return sendJson(res, ok ? 200 : 404, { ok, tasks: store.toClientTasks() });
        }
      }

      // 批量更新任务（如批量加描边、批量设倍速）
      if (method === 'POST' && pathname === '/api/tasks/batch-update') {
        const body = await readJsonBody(req);
        const ids = Array.isArray(body.ids) ? body.ids : store.tasks.map((t) => t.id);
        for (const id of ids) {
          store.updateTask(id, body.patch || {});
        }
        return sendJson(res, 200, { ok: true, tasks: store.toClientTasks() });
      }

      // 应用编辑器片段列表
      const clipsMatch = /^\/api\/tasks\/([^/]+)\/clips$/.exec(pathname);
      if (method === 'POST' && clipsMatch) {
        const taskId = decodeURIComponent(clipsMatch[1]);
        const body = await readJsonBody(req);
        const created = store.applyClipsForTask(taskId, body.clips);
        return sendJson(res, 200, { ok: true, count: created.length, tasks: store.toClientTasks() });
      }

      // 清空列表
      if (method === 'POST' && pathname === '/api/tasks/clear') {
        if (runner.running) return sendJson(res, 409, { ok: false, error: '转换进行中，请先停止' });
        store.clearTasks();
        return sendJson(res, 200, { ok: true, tasks: [] });
      }

      // ---------------------- 缩略图 / 预览视频 / 输出 GIF ----------------------
      const thumbMatch = /^\/api\/media\/([^/]+)\/thumb$/.exec(pathname);
      if (method === 'GET' && thumbMatch) {
        const task = store.getTask(decodeURIComponent(thumbMatch[1]));
        if (!task) {
          res.writeHead(404);
          return res.end('Not found');
        }
        const thumbPath = await ensureThumbnail(task.inputPath, store.cacheDir, task.info);
        if (!thumbPath) {
          res.writeHead(404);
          return res.end('Thumb failed');
        }
        return streamFileWithRange(req, res, thumbPath, 'image/png');
      }

      const previewMatch = /^\/api\/media\/([^/]+)\/preview$/.exec(pathname);
      if (method === 'GET' && previewMatch) {
        const task = store.getTask(decodeURIComponent(previewMatch[1]));
        if (!task) {
          res.writeHead(404);
          return res.end('Not found');
        }
        const previewPath = task.info.isVideo
          ? await ensurePreviewVideo(task.inputPath, store.cacheDir, task.info)
          : task.inputPath;
        return streamFileWithRange(req, res, previewPath);
      }

      const outputMatch = /^\/api\/media\/([^/]+)\/output$/.exec(pathname);
      if (method === 'GET' && outputMatch) {
        const task = store.getTask(decodeURIComponent(outputMatch[1]));
        if (!task || !task.outputPath || !fs.existsSync(task.outputPath)) {
          res.writeHead(404);
          return res.end('Output not ready');
        }
        const download = reqUrl.searchParams.get('download') === '1';
        if (download) {
          const client = store.toClientTasks().find((t) => t.id === task.id);
          const dlName = encodeURIComponent((client && client.outputName) || path.basename(task.outputPath));
          res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${dlName}`);
        }
        return streamFileWithRange(req, res, task.outputPath, 'image/gif');
      }

      // 下载最新 ZIP
      if (method === 'GET' && pathname === '/api/download-zip') {
        const file = reqUrl.searchParams.get('path') || '';
        const resolved = path.resolve(file);
        const outRoot = path.resolve(store.settings.outputDir || path.join(PROJECT_ROOT, 'output'));
        if (!resolved.startsWith(outRoot) || !fs.existsSync(resolved)) {
          res.writeHead(404);
          return res.end('ZIP not found');
        }
        res.setHeader(
          'Content-Disposition',
          `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(resolved))}`
        );
        return streamFileWithRange(req, res, resolved, 'application/zip');
      }

      // ---------------------- 转换控制 ----------------------
      if (method === 'POST' && pathname === '/api/convert/start') {
        const body = await readJsonBody(req);
        // 异步启动，立即返回，状态通过 SSE 推送
        runner.start(body.taskIds).catch((err) => {
          runner.log(`启动失败: ${err.message}`, 'error');
        });
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && pathname === '/api/convert/stop') {
        const ok = runner.cancel();
        return sendJson(res, 200, { ok });
      }

      if (method === 'POST' && pathname === '/api/logs/clear') {
        runner.clearLogs();
        return sendJson(res, 200, { ok: true });
      }

      // ---------------------- 系统集成（打开目录 / 选目录 / 清缓存） ----------------------
      if (method === 'POST' && pathname === '/api/open-output') {
        const body = await readJsonBody(req);
        const target = body.path || store.settings.outputDir || path.join(PROJECT_ROOT, 'output');
        openInFileExplorer(target);
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && pathname === '/api/pick-folder') {
        const picked = await pickFolderDialog(store.settings.outputDir);
        if (picked.ok && picked.path) {
          store.updateSettings({ outputDir: picked.path });
        }
        return sendJson(res, 200, { ...picked, settings: store.settings });
      }

      if (method === 'POST' && pathname === '/api/cache/clear') {
        clearCacheDir(store.cacheDir);
        return sendJson(res, 200, { ok: true, cache: { files: 0, bytes: 0, text: '缓存为空' } });
      }

      // ---------------------- 静态前端资源 ----------------------
      if (method === 'GET') {
        const rel = pathname === '/' ? '/index.html' : pathname;
        const safePath = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
        const assetKey = 'public/' + safePath.replace(/^[/\\]+/, '').replace(/\\/g, '/');
        const embedded = readEmbeddedAsset(assetKey);
        if (embedded) {
          const ext = path.extname(safePath).toLowerCase();
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Content-Length': embedded.length,
            'Cache-Control': 'no-cache',
          });
          res.end(embedded);
          return;
        }
        const fullPath = path.join(PUBLIC_DIR, safePath);
        if (fullPath.startsWith(PUBLIC_DIR) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
          return streamFileWithRange(req, res, fullPath);
        }
      }

      res.writeHead(404);
      res.end('Not Found');
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message || '服务器内部错误' });
    }
  });

  return { server, store, runner };
}

function startServer(
  port = Number(process.env.PORT) || 3847,
  autoOpen = process.argv.includes('--open') || (isRunningAsSea() && !process.argv.includes('--no-open'))
) {
  const { server } = createAppServer();
  const tryListen = (p) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE' && p < 3900) {
        tryListen(p + 1);
      } else {
        console.error('启动失败:', err.message);
        process.exit(1);
      }
    });
    server.listen(p, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${p}`;
      console.log('');
      console.log('======================================================');
      console.log('  WeChat GIF Maker · 微信 GIF 表情包批量制作工具');
      console.log(`  访问地址: ${url}`);
      console.log(`  数据与输出目录: ${PROJECT_ROOT}`);
      console.log('  提示: 使用网页界面期间请保持此窗口运行（最小化即可）');
      console.log('  按 Ctrl+C 停止服务');
      console.log('======================================================');
      console.log('');
      if (autoOpen) {
        if (process.platform === 'win32') {
          spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
        } else if (process.platform === 'darwin') {
          spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
        } else {
          spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
        }
      }
    });
  };
  tryListen(port);
  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = {
  createAppServer,
  startServer,
  isRunningAsSea,
};
