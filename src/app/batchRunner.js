'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { DEFAULTS, formatBytes, resolveModeSpec } = require('../core/spec');
const { createZip } = require('../core/zipWriter');
const { encodeWechatGif } = require('../media/gifEncoder');

function timestampStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/**
 * 批量转换调度器（最多并发 2 个 FFmpeg 任务，实时推送进度、日志与打包 ZIP）
 */
class BatchRunner extends EventEmitter {
  constructor(store) {
    super();
    this.store = store;
    this.running = false;
    this.abortController = null;
    this.logs = [];
  }

  log(message, level = 'info') {
    const entry = {
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      level,
      message,
    };
    this.logs.push(entry);
    if (this.logs.length > 300) this.logs.shift();
    this.emit('log', entry);
  }

  clearLogs() {
    this.logs = [];
    this.emit('logs_cleared');
  }

  cancel() {
    if (!this.running || !this.abortController) return false;
    this.log('正在停止批量转换...', 'warn');
    this.abortController.abort();
    return true;
  }

  async start(taskIds = null) {
    if (this.running) {
      throw new Error('已有转换任务正在运行中');
    }

    const clientTasks = this.store.toClientTasks();
    const targetList = Array.isArray(taskIds) && taskIds.length > 0
      ? clientTasks.filter((t) => taskIds.includes(t.id))
      : clientTasks;

    if (targetList.length === 0) {
      throw new Error('列表中没有可转换的素材');
    }

    this.running = true;
    this.abortController = new AbortController();
    const { signal } = this.abortController;

    const settings = this.store.settings;
    const modeSpec = resolveModeSpec(settings.mode, {
      ...settings.customMode,
      exportThumb: settings.mode === 'wechat_open' || settings.mode === 'wechat_strict'
        ? settings.exportThumb !== false
        : Boolean(settings.exportThumb),
    });

    const outRoot = settings.outputDir || path.join(this.store.projectRoot, 'output');
    fs.mkdirSync(outRoot, { recursive: true });
    const batchStamp = timestampStamp();
    const batchDir = path.join(outRoot, `WeChat_GIFs_${batchStamp}`);
    fs.mkdirSync(batchDir, { recursive: true });

    this.log(
      `开始批量转换 ${targetList.length} 项 | 规格: ${modeSpec.name} (${modeSpec.maxSide}px, ≤ ${formatBytes(modeSpec.limitBytes)}) | 预设: ${settings.preset}`,
      'info'
    );
    this.emit('batch_start', { total: targetList.length, outputDir: batchDir });

    // 重置状态
    for (const item of targetList) {
      const real = this.store.getTask(item.id);
      if (!real) continue;
      real.status = 'pending';
      real.progress = 0;
      real.statusText = '排队中...';
      real.outputPath = '';
      real.outputSize = 0;
      real.thumbPath = '';
      this.emit('task_update', {
        id: real.id,
        status: real.status,
        progress: real.progress,
        statusText: real.statusText,
      });
    }

    let cursor = 0;
    let succeeded = 0;
    let failed = 0;
    let cancelled = 0;
    const exportedItems = [];

    const worker = async () => {
      while (cursor < targetList.length) {
        if (signal.aborted) break;
        const idx = cursor++;
        const snapshot = targetList[idx];
        const task = this.store.getTask(snapshot.id);
        if (!task) continue;

        task.status = 'running';
        task.progress = 1;
        task.statusText = '准备编码...';
        this.emit('task_update', {
          id: task.id,
          status: task.status,
          progress: task.progress,
          statusText: task.statusText,
        });

        const taskWorkDir = path.join(this.store.workDir, `job_${task.id}_${Date.now()}`);
        const outputFile = path.join(batchDir, snapshot.outputName);
        const thumbName = snapshot.outputName.replace(/\.gif$/i, '_thumb.png');
        const thumbFile = modeSpec.exportThumb ? path.join(batchDir, 'thumbs', thumbName) : '';

        let res;
        try {
          res = await encodeWechatGif(
            {
              task: { ...task, outputName: snapshot.outputName },
              outputFile,
              thumbFile,
              workDir: taskWorkDir,
              mode: settings.mode,
              customMode: {
                ...settings.customMode,
                exportThumb: modeSpec.exportThumb,
              },
              preset: settings.preset,
              whiteOutline: Boolean(settings.whiteOutline),
              outlineWidth: Number(settings.outlineWidth) || 2,
            },
            {
              signal,
              onProgress: (progress, statusText) => {
                task.progress = progress;
                task.statusText = statusText;
                this.emit('task_update', {
                  id: task.id,
                  status: 'running',
                  progress,
                  statusText,
                });
              },
              onLog: (msg) => this.log(msg, 'info'),
            }
          );
        } catch (err) {
          res = { ok: false, statusText: `异常: ${err.message}` };
        } finally {
          try {
            fs.rmSync(taskWorkDir, { recursive: true, force: true });
          } catch (_) {}
        }

        if (res.cancelled) {
          task.status = 'cancelled';
          task.statusText = '已取消';
          cancelled += 1;
        } else if (res.ok) {
          task.status = 'succeeded';
          task.progress = 100;
          task.outputPath = res.outputPath;
          task.outputSize = res.size;
          task.outputMeta = res.meta;
          task.thumbPath = res.thumbPath || '';
          task.statusText = res.statusText;
          succeeded += 1;
          exportedItems.push({
            fileName: snapshot.outputName,
            path: res.outputPath,
            size: res.size,
            meta: res.meta,
            thumbName: res.thumbPath ? `thumbs/${thumbName}` : '',
            thumbPath: res.thumbPath || '',
            label: task.label,
            caption: task.caption || '',
          });
          this.log(`✅ ${snapshot.outputName} — ${res.statusText}`, 'success');
        } else {
          task.status = 'failed';
          task.statusText = res.statusText || '转换失败';
          failed += 1;
          this.log(`❌ ${snapshot.outputName} — ${task.statusText}`, 'error');
        }

        this.emit('task_update', {
          id: task.id,
          status: task.status,
          progress: task.progress,
          statusText: task.statusText,
          outputPath: task.outputPath,
          outputSize: task.outputSize,
          outputMeta: task.outputMeta,
          thumbPath: task.thumbPath,
        });
      }
    };

    const workers = Array.from(
      { length: Math.min(DEFAULTS.maxParallelJobs, targetList.length) },
      () => worker()
    );
    await Promise.all(workers);

    // 未开始的排队任务若被取消则标记取消
    if (signal.aborted) {
      for (const item of targetList) {
        const t = this.store.getTask(item.id);
        if (t && t.status === 'pending') {
          t.status = 'cancelled';
          t.statusText = '已取消';
          cancelled += 1;
          this.emit('task_update', {
            id: t.id,
            status: t.status,
            progress: 0,
            statusText: t.statusText,
          });
        }
      }
    }

    // 写入 manifest.json 并可选打包 ZIP
    let zipPath = '';
    let zipSize = 0;
    if (exportedItems.length > 0) {
      const manifest = {
        generator: 'WeChat GIF Maker',
        createdAt: new Date().toISOString(),
        mode: modeSpec.id,
        modeName: modeSpec.name,
        maxSide: modeSpec.maxSide,
        limitBytes: modeSpec.limitBytes,
        count: exportedItems.length,
        stickers: exportedItems.map((it) => ({
          file: it.fileName,
          thumb: it.thumbName || undefined,
          label: it.label,
          caption: it.caption || undefined,
          sizeBytes: it.size,
          width: it.meta.width,
          height: it.meta.height,
          fps: it.meta.fps,
          colors: it.meta.colors,
        })),
      };
      const manifestPath = path.join(batchDir, 'manifest.json');
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

      if (settings.packageZip) {
        try {
          zipPath = path.join(outRoot, `WeChat_GIFs_${batchStamp}.zip`);
          const zipEntries = [
            { name: 'manifest.json', path: manifestPath },
            ...exportedItems.map((it) => ({ name: it.fileName, path: it.path })),
            ...exportedItems
              .filter((it) => it.thumbPath && fs.existsSync(it.thumbPath))
              .map((it) => ({ name: it.thumbName, path: it.thumbPath })),
          ];
          zipSize = createZip(zipEntries, zipPath);
          this.log(`📦 已打包 ZIP: ${path.basename(zipPath)} (${formatBytes(zipSize)})`, 'success');
        } catch (err) {
          this.log(`打包 ZIP 失败: ${err.message}`, 'error');
        }
      }
    }

    this.store.save();
    this.running = false;
    this.abortController = null;

    const summary = {
      total: targetList.length,
      succeeded,
      failed,
      cancelled,
      outputDir: batchDir,
      zipPath,
      zipSize,
    };
    this.log(
      `转换结束：成功 ${succeeded}，失败 ${failed}${cancelled ? `，取消 ${cancelled}` : ''}`,
      failed > 0 ? 'warn' : 'success'
    );
    this.emit('batch_done', summary);
    return summary;
  }
}

module.exports = {
  BatchRunner,
};
