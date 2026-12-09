'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { shapeLabel } = require('../core/cropMath');

/**
 * 任务列表与设置持久化存储（对应 telegram-sticker-maker 的 SessionStore + AppSettings）
 */

function sanitizeName(name) {
  return String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

function defaultSettings(projectRoot) {
  return {
    mode: 'wechat_chat',
    preset: 'quality',
    whiteOutline: false,
    outlineWidth: 2,
    exportThumb: false,
    packageZip: true,
    outputDir: path.join(projectRoot, 'output'),
    customMode: {
      maxSide: 300,
      limitKB: 980,
      maxFps: 20,
      squareCanvas: false,
      exportThumb: false,
    },
    theme: 'dark',
  };
}

class TaskStore {
  constructor(projectRoot) {
    this.projectRoot = projectRoot;
    this.dataDir = path.join(projectRoot, 'data');
    this.uploadsDir = path.join(this.dataDir, 'uploads');
    this.cacheDir = path.join(this.dataDir, 'cache');
    this.workDir = path.join(this.dataDir, 'work');
    this.sessionFile = path.join(this.dataDir, 'session.json');

    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.uploadsDir, { recursive: true });
    fs.mkdirSync(this.cacheDir, { recursive: true });
    fs.mkdirSync(this.workDir, { recursive: true });

    this.settings = defaultSettings(projectRoot);
    this.tasks = [];
    this.load();
  }

  load() {
    if (!fs.existsSync(this.sessionFile)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.sessionFile, 'utf8'));
      if (raw.settings && typeof raw.settings === 'object') {
        this.settings = {
          ...this.settings,
          ...raw.settings,
          customMode: {
            ...this.settings.customMode,
            ...(raw.settings.customMode || {}),
          },
        };
      }
      if (Array.isArray(raw.tasks)) {
        // 仅保留源文件仍然存在的任务，重置运行中状态
        this.tasks = raw.tasks
          .filter((t) => t && t.inputPath && fs.existsSync(t.inputPath))
          .map((t) => ({
            ...t,
            status: t.status === 'running' ? 'pending' : (t.status || 'pending'),
            progress: t.status === 'succeeded' ? 100 : 0,
          }));
      }
    } catch (_) {
      // 忽略损坏的会话文件
    }
  }

  save() {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const payload = {
        version: 1,
        savedAt: new Date().toISOString(),
        settings: this.settings,
        tasks: this.tasks,
      };
      const tmp = `${this.sessionFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, this.sessionFile);
    } catch (_) {}
  }

  updateSettings(patch) {
    if (!patch || typeof patch !== 'object') return this.settings;
    this.settings = {
      ...this.settings,
      ...patch,
      customMode: {
        ...this.settings.customMode,
        ...(patch.customMode || {}),
      },
    };
    this.save();
    return this.settings;
  }

  createTask(inputPath, info, overrides = {}) {
    const id = crypto.randomUUID().slice(0, 12);
    const baseName = sanitizeName(path.basename(inputPath, path.extname(inputPath))) || 'sticker';
    const task = {
      id,
      inputPath,
      info,
      label: overrides.label != null ? sanitizeName(overrides.label) : baseName,
      caption: overrides.caption || '',
      startTime: overrides.startTime ?? null,
      endTime: overrides.endTime ?? null,
      crop: overrides.crop ?? null,
      cropRadius: Number(overrides.cropRadius) || 0,
      mirror: Boolean(overrides.mirror),
      speed: Number(overrides.speed) || 1.0,
      whiteOutline: typeof overrides.whiteOutline === 'boolean' ? overrides.whiteOutline : null,
      outlineWidth: overrides.outlineWidth ?? null,
      clipGroupId: overrides.clipGroupId || '',
      status: 'pending',
      statusText: '等待转换',
      progress: 0,
      outputPath: '',
      outputSize: 0,
      outputMeta: null,
      thumbPath: '',
    };
    return task;
  }

  addTask(task) {
    this.tasks.push(task);
    this.save();
    return task;
  }

  getTask(id) {
    return this.tasks.find((t) => t.id === id) || null;
  }

  updateTask(id, patch) {
    const task = this.getTask(id);
    if (!task) return null;
    const editableKeys = [
      'label',
      'caption',
      'startTime',
      'endTime',
      'crop',
      'cropRadius',
      'mirror',
      'speed',
      'whiteOutline',
      'outlineWidth',
    ];
    let dirty = false;
    for (const k of editableKeys) {
      if (Object.prototype.hasOwnProperty.call(patch, k)) {
        task[k] = k === 'label' ? sanitizeName(patch[k]) : patch[k];
        dirty = true;
      }
    }
    if (dirty && task.status !== 'running') {
      task.status = 'pending';
      task.statusText = '等待转换';
      task.progress = 0;
    }
    this.save();
    return task;
  }

  /**
   * 从同一个源视频替换或新增多个截取片段（与 telegram-sticker-maker 编辑器确认逻辑一致）
   */
  applyClipsForTask(sourceTaskId, clips) {
    const idx = this.tasks.findIndex((t) => t.id === sourceTaskId);
    if (idx < 0 || !Array.isArray(clips) || clips.length === 0) return [];
    const base = this.tasks[idx];
    const groupId = base.clipGroupId || crypto.randomUUID().slice(0, 8);
    const created = clips.map((c, i) => {
      const existing = c.taskId ? this.getTask(c.taskId) : null;
      const t = this.createTask(base.inputPath, base.info, {
        label: c.label || (clips.length > 1 ? `${base.label}_${i + 1}` : base.label),
        caption: c.caption ?? '',
        startTime: c.startTime ?? null,
        endTime: c.endTime ?? null,
        crop: c.crop ?? null,
        cropRadius: c.cropRadius ?? 0,
        mirror: Boolean(c.mirror),
        speed: Number(c.speed) || 1.0,
        whiteOutline: typeof c.whiteOutline === 'boolean' ? c.whiteOutline : base.whiteOutline,
        outlineWidth: c.outlineWidth ?? base.outlineWidth,
        clipGroupId: clips.length > 1 ? groupId : '',
      });
      if (existing && i === 0) t.id = existing.id;
      return t;
    });

    // 若原任务本身属于 clipGroup，仅替换该任务位置（支持从同一视频拆出多段）
    this.tasks.splice(idx, 1, ...created);
    this.save();
    return created;
  }

  removeTask(id) {
    const idx = this.tasks.findIndex((t) => t.id === id);
    if (idx < 0) return false;
    this.tasks.splice(idx, 1);
    this.save();
    return true;
  }

  clearTasks() {
    this.tasks = [];
    this.save();
  }

  /**
   * 返回带有计算好目标文件名和标签的客户端视图
   */
  toClientTasks() {
    const usedNames = new Map();
    return this.tasks.map((t, index) => {
      const num = String(index + 1).padStart(3, '0');
      const stem = sanitizeName(t.label) || 'sticker';
      let base = `${num}_${stem}`;
      const count = usedNames.get(base) || 0;
      usedNames.set(base, count + 1);
      if (count > 0) base = `${base}_${count + 1}`;
      const outputName = `${base}.gif`;

      const tags = [];
      if (t.info.isVideo && (t.startTime != null || t.endTime != null)) {
        const s = Number(t.startTime || 0).toFixed(2);
        const e = Number(t.endTime ?? t.info.duration ?? 0).toFixed(2);
        tags.push(`${s}s-${e}s`);
      }
      if (t.crop) tags.push(`${t.crop.width}×${t.crop.height}`);
      if (t.cropRadius > 0) tags.push(shapeLabel(t.cropRadius));
      if (t.mirror) tags.push('镜像');
      if (t.speed && Math.abs(t.speed - 1) > 0.01) tags.push(`${t.speed}x`);
      if (t.caption) tags.push(`字:${t.caption.slice(0, 6)}`);

      return {
        ...t,
        outputName,
        editTags: tags,
      };
    });
  }
}

module.exports = {
  TaskStore,
  sanitizeName,
};
