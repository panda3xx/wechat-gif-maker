(() => {
  'use strict';

  const state = {
    modes: {},
    presets: {},
    settings: {},
    tasks: [],
    running: false,
    lastZipPath: '',
    lastOutputDir: '',
  };

  // ------------------------- DOM 引用 -------------------------
  const $ = (id) => document.getElementById(id);
  const els = {
    ffmpegBadge: $('ffmpegBadge'),
    taskCountBadge: $('taskCountBadge'),
    themeToggleBtn: $('themeToggleBtn'),
    addFilesBtn: $('addFilesBtn'),
    addFolderBtn: $('addFolderBtn'),
    importPathBtn: $('importPathBtn'),
    emptyAddBtn: $('emptyAddBtn'),
    clearListBtn: $('clearListBtn'),
    fileInput: $('fileInput'),
    folderInput: $('folderInput'),
    dropTarget: $('dropTarget'),
    dragOverlay: $('dragOverlay'),
    emptyState: $('emptyState'),
    tableWrap: $('tableWrap'),
    taskTbody: $('taskTbody'),
    logToggle: $('logToggle'),
    logBody: $('logBody'),
    logChevron: $('logChevron'),
    clearLogBtn: $('clearLogBtn'),
    statusSummary: $('statusSummary'),
    modeGrid: $('modeGrid'),
    modeDesc: $('modeDesc'),
    customModeBox: $('customModeBox'),
    customMaxSide: $('customMaxSide'),
    customLimitKB: $('customLimitKB'),
    customMaxFps: $('customMaxFps'),
    customSquareCanvas: $('customSquareCanvas'),
    presetSelect: $('presetSelect'),
    whiteOutlineCheck: $('whiteOutlineCheck'),
    outlineWidthRow: $('outlineWidthRow'),
    outlineWidthSelect: $('outlineWidthSelect'),
    exportThumbCheck: $('exportThumbCheck'),
    outputDirInput: $('outputDirInput'),
    browseOutputBtn: $('browseOutputBtn'),
    packageZipCheck: $('packageZipCheck'),
    cacheText: $('cacheText'),
    clearCacheBtn: $('clearCacheBtn'),
    startConvertBtn: $('startConvertBtn'),
    stopConvertBtn: $('stopConvertBtn'),
    openOutputBtn: $('openOutputBtn'),
    downloadZipBtn: $('downloadZipBtn'),
    toast: $('toast'),

    // 编辑器
    editorModal: $('editorModal'),
    editorTitle: $('editorTitle'),
    editorMeta: $('editorMeta'),
    editorCloseBtn: $('editorCloseBtn'),
    editorCancelBtn: $('editorCancelBtn'),
    editorSaveBtn: $('editorSaveBtn'),
    editorVideo: $('editorVideo'),
    editorImage: $('editorImage'),
    mediaWrap: $('mediaWrap'),
    cropLayer: $('cropLayer'),
    cropBox: $('cropBox'),
    cropCaptionPreview: $('cropCaptionPreview'),
    timelineSection: $('timelineSection'),
    timelineReadout: $('timelineReadout'),
    timelineClipInfo: $('timelineClipInfo'),
    timelineTrack: $('timelineTrack'),
    timelineRange: $('timelineRange'),
    timelinePlayhead: $('timelinePlayhead'),
    playPauseBtn: $('playPauseBtn'),
    markInBtn: $('markInBtn'),
    markOutBtn: $('markOutBtn'),
    clipSpeedSelect: $('clipSpeedSelect'),
    cropEnabledCheck: $('cropEnabledCheck'),
    cropAspectSelect: $('cropAspectSelect'),
    cropRadiusSlider: $('cropRadiusSlider'),
    radiusValueText: $('radiusValueText'),
    clipMirrorCheck: $('clipMirrorCheck'),
    clipCaptionInput: $('clipCaptionInput'),
    clipCards: $('clipCards'),
    clipCountLabel: $('clipCountLabel'),
    addClipBtn: $('addClipBtn'),

    // 微信预览
    wechatModal: $('wechatModal'),
    wechatPreviewTitle: $('wechatPreviewTitle'),
    wechatPreviewMeta: $('wechatPreviewMeta'),
    wechatPreviewImg: $('wechatPreviewImg'),
    wxChatCanvas: $('wxChatCanvas'),
    wxBgToggleBtn: $('wxBgToggleBtn'),
    wxCheckList: $('wxCheckList'),
    wechatDownloadBtn: $('wechatDownloadBtn'),
    wechatCloseBtn: $('wechatCloseBtn'),

    // 本地路径导入
    importModal: $('importModal'),
    importPathsText: $('importPathsText'),
    importCloseBtn: $('importCloseBtn'),
    importCancelBtn: $('importCancelBtn'),
    importConfirmBtn: $('importConfirmBtn'),
  };

  let toastTimer = null;
  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2600);
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '-';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatTime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const m = Math.floor(s / 60);
    const rem = s - m * 60;
    return `${String(m).padStart(2, '0')}:${rem.toFixed(3).padStart(6, '0')}`;
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
    return data;
  }

  // ------------------------- 主题 -------------------------
  function applyTheme(theme) {
    const t = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', t);
    els.themeToggleBtn.textContent = t === 'light' ? '☀️' : '🌙';
  }

  els.themeToggleBtn.addEventListener('click', async () => {
    const next = state.settings.theme === 'light' ? 'dark' : 'light';
    state.settings.theme = next;
    applyTheme(next);
    await saveSettings({ theme: next });
  });

  // ------------------------- 日志 -------------------------
  function appendLog(entry) {
    const div = document.createElement('div');
    div.className = `log-line log-${entry.level || 'info'}`;
    div.innerHTML = `<span class="log-time">[${entry.time}]</span>${escapeHtml(entry.message)}`;
    els.logBody.appendChild(div);
    els.logBody.scrollTop = els.logBody.scrollHeight;
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  els.logToggle.addEventListener('click', (e) => {
    if (e.target === els.clearLogBtn) return;
    const collapsed = els.logBody.classList.toggle('hidden');
    els.logChevron.textContent = collapsed ? '▲' : '▼';
  });

  els.clearLogBtn.addEventListener('click', async () => {
    await api('/api/logs/clear', { method: 'POST' });
    els.logBody.innerHTML = '';
  });

  // ------------------------- 设置渲染与保存 -------------------------
  const MODE_META = [
    { id: 'wechat_chat', title: '💬 聊天表情', sub: '300px · ≤ 980KB' },
    { id: 'wechat_open', title: '🏪 开放平台', sub: '240×240 · ≤ 500KB' },
    { id: 'wechat_safe', title: '⚡ 小巧稳妥', sub: '240px · ≤ 480KB' },
    { id: 'wechat_hd', title: '✨ 高清大表情', sub: '400px · ≤ 980KB' },
    { id: 'wechat_strict', title: '🪶 极轻单品', sub: '240×240 · ≤ 100KB' },
    { id: 'custom', title: '⚙️ 自定义', sub: '自由设尺寸/体积' },
  ];

  function renderModes() {
    els.modeGrid.innerHTML = '';
    for (const m of MODE_META) {
      const btn = document.createElement('button');
      btn.className = `mode-btn ${state.settings.mode === m.id ? 'active' : ''}`;
      btn.innerHTML = `<span class="mode-btn-title">${m.title}</span><span class="mode-btn-sub">${m.sub}</span>`;
      btn.addEventListener('click', async () => {
        const patch = { mode: m.id };
        if (m.id === 'wechat_open' || m.id === 'wechat_strict') {
          patch.exportThumb = true;
        }
        await saveSettings(patch);
        renderSettings();
      });
      els.modeGrid.appendChild(btn);
    }
    const curMode = state.modes[state.settings.mode];
    els.modeDesc.textContent = curMode ? curMode.description : '';
    els.customModeBox.classList.toggle('hidden', state.settings.mode !== 'custom');
  }

  function renderSettings() {
    renderModes();
    const s = state.settings;
    els.presetSelect.value = s.preset || 'quality';
    els.whiteOutlineCheck.checked = Boolean(s.whiteOutline);
    els.outlineWidthRow.classList.toggle('hidden', !s.whiteOutline);
    els.outlineWidthSelect.value = String(s.outlineWidth || 2);
    els.exportThumbCheck.checked = Boolean(s.exportThumb);
    els.outputDirInput.value = s.outputDir || '';
    els.packageZipCheck.checked = s.packageZip !== false;

    const cm = s.customMode || {};
    els.customMaxSide.value = cm.maxSide || 300;
    els.customLimitKB.value = cm.limitKB || 980;
    els.customMaxFps.value = cm.maxFps || 20;
    els.customSquareCanvas.checked = Boolean(cm.squareCanvas);
    applyTheme(s.theme);
  }

  async function saveSettings(patch) {
    const res = await api('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    state.settings = res.settings;
  }

  els.presetSelect.addEventListener('change', () => saveSettings({ preset: els.presetSelect.value }));
  els.whiteOutlineCheck.addEventListener('change', () => {
    const on = els.whiteOutlineCheck.checked;
    els.outlineWidthRow.classList.toggle('hidden', !on);
    saveSettings({ whiteOutline: on });
  });
  els.outlineWidthSelect.addEventListener('change', () =>
    saveSettings({ outlineWidth: Number(els.outlineWidthSelect.value) })
  );
  els.exportThumbCheck.addEventListener('change', () =>
    saveSettings({ exportThumb: els.exportThumbCheck.checked })
  );
  els.packageZipCheck.addEventListener('change', () =>
    saveSettings({ packageZip: els.packageZipCheck.checked })
  );
  els.outputDirInput.addEventListener('change', () =>
    saveSettings({ outputDir: els.outputDirInput.value.trim() })
  );

  const saveCustomMode = () =>
    saveSettings({
      customMode: {
        maxSide: Number(els.customMaxSide.value) || 300,
        limitKB: Number(els.customLimitKB.value) || 980,
        maxFps: Number(els.customMaxFps.value) || 20,
        squareCanvas: els.customSquareCanvas.checked,
      },
    });
  [els.customMaxSide, els.customLimitKB, els.customMaxFps, els.customSquareCanvas].forEach((el) =>
    el.addEventListener('change', saveCustomMode)
  );

  els.browseOutputBtn.addEventListener('click', async () => {
    try {
      if (window.desktopApi && window.desktopApi.isDesktop) {
        const picked = await window.desktopApi.pickOutputDir(state.settings.outputDir);
        if (picked) {
          await saveSettings({ outputDir: picked });
          renderSettings();
        }
        return;
      }
      const res = await api('/api/pick-folder', { method: 'POST' });
      if (res.ok && res.settings) {
        state.settings = res.settings;
        renderSettings();
      } else if (res.error) {
        showToast(res.error);
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  els.clearCacheBtn.addEventListener('click', async () => {
    const res = await api('/api/cache/clear', { method: 'POST' });
    els.cacheText.textContent = res.cache.text;
    showToast('预览缓存已清理');
  });

  // ------------------------- 任务列表渲染 -------------------------
  function updateSummaryText() {
    const total = state.tasks.length;
    const ok = state.tasks.filter((t) => t.status === 'succeeded').length;
    const fail = state.tasks.filter((t) => t.status === 'failed').length;
    els.taskCountBadge.textContent = `已添加 ${total} 项`;
    els.statusSummary.textContent = state.running
      ? `转换中... (${ok}/${total} 已完成)`
      : total === 0
      ? '就绪'
      : `就绪 · 共 ${total} 项（${ok} 完成，${fail} 失败）`;
    els.startConvertBtn.disabled = state.running || total === 0;
    els.stopConvertBtn.disabled = !state.running;
  }

  function renderTaskList() {
    const hasItems = state.tasks.length > 0;
    els.emptyState.classList.toggle('hidden', hasItems);
    els.tableWrap.classList.toggle('hidden', !hasItems);
    els.taskTbody.innerHTML = '';

    for (const task of state.tasks) {
      const tr = document.createElement('tr');
      tr.dataset.taskId = task.id;
      const isDone = task.status === 'succeeded' && task.outputPath;
      const thumbUrl = isDone
        ? `/api/media/${encodeURIComponent(task.id)}/output?t=${task.outputSize}`
        : `/api/media/${encodeURIComponent(task.id)}/thumb`;

      const durText = task.info.isVideo
        ? `${(
            (task.endTime ?? task.info.duration) - (task.startTime ?? 0)
          ).toFixed(1)}s`
        : '静图';

      const specStr = task.info.isVideo
        ? `${task.info.width}×${task.info.height} | ${task.info.duration.toFixed(1)}s | ${task.info.fps || '-'}fps`
        : `${task.info.width}×${task.info.height} | 静态图`;

      const tagsHtml = (task.editTags || [])
        .map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`)
        .join('');

      tr.innerHTML = `
        <td>
          <div class="thumb-box" data-action="${isDone ? 'preview' : 'edit'}" title="${isDone ? '点击在微信气泡中预览 GIF' : '点击剪辑与裁切'}">
            <img src="${thumbUrl}" loading="lazy" alt="" />
            ${isDone ? '<span class="thumb-gif-dot">GIF</span>' : ''}
            <span class="thumb-badge">${durText}</span>
          </div>
        </td>
        <td>
          <div class="file-name">${escapeHtml(task.info.fileName)}</div>
          ${tagsHtml ? `<div class="edit-tags">${tagsHtml}</div>` : ''}
        </td>
        <td class="spec-cell">${escapeHtml(specStr)}</td>
        <td>
          <div class="target-name" data-action="rename" title="双击修改名称">${escapeHtml(task.outputName)}</div>
        </td>
        <td>
          <div class="progress-wrap">
            <div class="progress-bar"><div class="progress-fill" style="width:${task.progress || 0}%"></div></div>
            <div class="status-text status-${task.status}">${escapeHtml(task.statusText || '等待转换')}</div>
          </div>
        </td>
        <td class="size-cell ${isDone ? 'size-ok' : ''}">${isDone ? formatBytes(task.outputSize) : '-'}</td>
        <td>
          <div class="row-actions">
            <button class="row-btn" data-action="edit" title="截取片段 / 裁切 / 圆角 / 配字">✂️</button>
            <button class="row-btn row-btn-wx" data-action="preview" ${isDone ? '' : 'disabled'} title="微信气泡预览与下载">💬</button>
            <button class="row-btn row-btn-del" data-action="delete" ${state.running ? 'disabled' : ''} title="移除">🗑️</button>
          </div>
        </td>
      `;

      tr.querySelectorAll('[data-action="edit"]').forEach((el) =>
        el.addEventListener('click', () => openEditor(task.id))
      );
      tr.querySelectorAll('[data-action="preview"]').forEach((el) =>
        el.addEventListener('click', () => openWechatPreview(task.id))
      );
      tr.querySelector('[data-action="delete"]').addEventListener('click', async () => {
        const res = await api(`/api/tasks/${encodeURIComponent(task.id)}`, { method: 'DELETE' });
        state.tasks = res.tasks;
        renderTaskList();
      });
      tr.querySelector('[data-action="rename"]').addEventListener('dblclick', async () => {
        const next = prompt('修改表情名称（将自动编号并加上 .gif 后缀）：', task.label);
        if (next === null) return;
        const res = await api(`/api/tasks/${encodeURIComponent(task.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label: next }),
        });
        state.tasks = res.tasks;
        renderTaskList();
      });

      els.taskTbody.appendChild(tr);
    }

    updateSummaryText();
  }

  function updateSingleTaskRow(patch) {
    const task = state.tasks.find((t) => t.id === patch.id);
    if (!task) return;
    Object.assign(task, patch);
    const tr = els.taskTbody.querySelector(`tr[data-task-id="${patch.id}"]`);
    if (!tr) return;

    const fill = tr.querySelector('.progress-fill');
    const statusEl = tr.querySelector('.status-text');
    const sizeEl = tr.querySelector('.size-cell');
    if (fill) fill.style.width = `${task.progress || 0}%`;
    if (statusEl) {
      statusEl.className = `status-text status-${task.status}`;
      statusEl.textContent = task.statusText || '';
    }
    if (task.status === 'succeeded' && task.outputPath) {
      if (sizeEl) {
        sizeEl.textContent = formatBytes(task.outputSize);
        sizeEl.classList.add('size-ok');
      }
      // 刷新缩略图为真实动态 GIF 并激活预览按钮
      renderTaskList();
    } else {
      updateSummaryText();
    }
  }

  // ------------------------- 文件上传与拖拽 -------------------------
  async function uploadFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    showToast(`正在导入 ${files.length} 个文件...`);
    let ok = 0;
    let fail = 0;
    const reasons = [];
    for (const file of files) {
      try {
        const url = `/api/upload?filename=${encodeURIComponent(file.name)}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file,
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          state.tasks = data.tasks;
          ok += 1;
          renderTaskList();
        } else {
          fail += 1;
          const reason = data.error || `HTTP ${res.status}`;
          reasons.push(`${file.name}: ${reason}`);
          appendLog({
            time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
            level: 'error',
            message: `导入失败 [${file.name}]: ${reason}`,
          });
        }
      } catch (err) {
        fail += 1;
        const msg =
          err && /fetch|network|refused/i.test(String(err.message || err))
            ? '无法连接本地服务（请确认 start.bat 终端窗口未关闭）'
            : String((err && err.message) || err);
        reasons.push(msg);
        appendLog({
          time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
          level: 'error',
          message: `导入失败 [${file.name}]: ${msg}`,
        });
      }
    }
    if (fail > 0) {
      // 自动展开日志方便查看详细跳过原因
      els.logBody.classList.remove('hidden');
      els.logChevron.textContent = '▼';
      const firstReason = reasons[0] || '';
      showToast(`导入完成：成功 ${ok}，跳过 ${fail}（${firstReason}）`);
    } else {
      showToast(`已导入 ${ok} 个素材`);
    }
  }

  async function readDroppedEntries(items) {
    const files = [];
    const walkEntry = (entry) =>
      new Promise((resolve) => {
        if (!entry) return resolve();
        if (entry.isFile) {
          entry.file(
            (f) => {
              files.push(f);
              resolve();
            },
            () => resolve()
          );
        } else if (entry.isDirectory) {
          const reader = entry.createReader();
          const readBatch = () => {
            reader.readEntries(
              async (entries) => {
                if (!entries || entries.length === 0) return resolve();
                for (const child of entries) await walkEntry(child);
                readBatch();
              },
              () => resolve()
            );
          };
          readBatch();
        } else {
          resolve();
        }
      });

    const entries = [];
    for (const item of items) {
      if (typeof item.webkitGetAsEntry === 'function') {
        const e = item.webkitGetAsEntry();
        if (e) entries.push(e);
      }
    }
    for (const entry of entries) await walkEntry(entry);
    return files;
  }

  async function importLocalPaths(paths) {
    const clean = (paths || []).map((p) => String(p || '').trim()).filter(Boolean);
    if (clean.length === 0) return;
    showToast(`正在导入 ${clean.length} 项本地路径...`);
    try {
      const res = await api('/api/import-paths', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: clean }),
      });
      state.tasks = res.tasks;
      renderTaskList();
      if (res.errors && res.errors.length > 0) {
        res.errors.forEach((msg) =>
          appendLog({
            time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
            level: 'warn',
            message: `跳过: ${msg}`,
          })
        );
        showToast(`导入完成：成功 ${res.addedCount}，跳过 ${res.errors.length}`);
      } else {
        showToast(`已导入 ${res.addedCount} 个素材`);
      }
    } catch (err) {
      showToast(`导入失败: ${err.message}`);
    }
  }

  const pickFilesDesktopOrWeb = async () => {
    if (window.desktopApi && window.desktopApi.isDesktop) {
      const paths = await window.desktopApi.pickFiles();
      if (paths && paths.length > 0) await importLocalPaths(paths);
      return;
    }
    els.fileInput.click();
  };

  els.addFilesBtn.addEventListener('click', pickFilesDesktopOrWeb);
  els.emptyAddBtn.addEventListener('click', pickFilesDesktopOrWeb);
  els.addFolderBtn.addEventListener('click', async () => {
    if (window.desktopApi && window.desktopApi.isDesktop) {
      const paths = await window.desktopApi.pickFolder();
      if (paths && paths.length > 0) await importLocalPaths(paths);
      return;
    }
    els.folderInput.click();
  });

  els.fileInput.addEventListener('change', () => {
    uploadFiles(els.fileInput.files);
    els.fileInput.value = '';
  });
  els.folderInput.addEventListener('change', () => {
    uploadFiles(els.folderInput.files);
    els.folderInput.value = '';
  });

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth += 1;
    els.dragOverlay.classList.remove('hidden');
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.dragOverlay.classList.add('hidden');
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    els.dragOverlay.classList.add('hidden');
    // 桌面客户端模式：直接读取本地磁盘路径，零拷贝秒导入（支持直接拖整个文件夹！）
    if (window.desktopApi && window.desktopApi.isDesktop && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const localPaths = Array.from(e.dataTransfer.files)
        .map((f) => window.desktopApi.getPathForFile(f))
        .filter(Boolean);
      if (localPaths.length > 0) {
        return importLocalPaths(localPaths);
      }
    }
    if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      const files = await readDroppedEntries(e.dataTransfer.items);
      if (files.length > 0) return uploadFiles(files);
    }
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      uploadFiles(e.dataTransfer.files);
    }
  });

  // 本地路径导入弹窗
  els.importPathBtn.addEventListener('click', () => {
    els.importPathsText.value = '';
    els.importModal.classList.remove('hidden');
    els.importPathsText.focus();
  });
  const closeImport = () => els.importModal.classList.add('hidden');
  els.importCloseBtn.addEventListener('click', closeImport);
  els.importCancelBtn.addEventListener('click', closeImport);
  els.importConfirmBtn.addEventListener('click', async () => {
    const lines = els.importPathsText.value
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length === 0) return closeImport();
    try {
      const res = await api('/api/import-paths', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: lines }),
      });
      state.tasks = res.tasks;
      renderTaskList();
      closeImport();
      showToast(`已导入 ${res.addedCount} 个本地素材`);
    } catch (err) {
      showToast(err.message);
    }
  });

  els.clearListBtn.addEventListener('click', async () => {
    if (state.tasks.length === 0) return;
    try {
      const res = await api('/api/tasks/clear', { method: 'POST' });
      state.tasks = res.tasks;
      els.downloadZipBtn.classList.add('hidden');
      renderTaskList();
    } catch (err) {
      showToast(err.message);
    }
  });

  // ------------------------- 批量转换控制 -------------------------
  els.startConvertBtn.addEventListener('click', async () => {
    try {
      els.downloadZipBtn.classList.add('hidden');
      await api('/api/convert/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
    } catch (err) {
      showToast(err.message);
    }
  });

  els.stopConvertBtn.addEventListener('click', async () => {
    await api('/api/convert/stop', { method: 'POST' });
  });

  els.openOutputBtn.addEventListener('click', async () => {
    const target = state.lastOutputDir || state.settings.outputDir;
    if (window.desktopApi && window.desktopApi.isDesktop && target) {
      await window.desktopApi.openPath(target);
      return;
    }
    await api('/api/open-output', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: target }),
    });
  });

  // ------------------------- 剪辑与裁切编辑器 -------------------------
  const editor = {
    open: false,
    taskId: '',
    task: null,
    isVideo: false,
    duration: 0,
    clips: [],
    activeIdx: 0,
    aspect: 'square',
    dragState: null,
    tlDrag: null,
  };

  function getActiveClip() {
    return editor.clips[editor.activeIdx] || null;
  }

  function aspectToRatio(aspect) {
    if (aspect === 'square') return 1;
    if (aspect === 'landscape16x9') return 16 / 9;
    if (aspect === 'classic4x3') return 4 / 3;
    if (aspect === 'portrait9x16') return 9 / 16;
    if (aspect === 'original' && editor.task) {
      return editor.task.info.width / Math.max(1, editor.task.info.height);
    }
    return null;
  }

  function makeCenteredCrop(aspect) {
    const fw = editor.task.info.width;
    const fh = editor.task.info.height;
    const ratio = aspectToRatio(aspect);
    if (!ratio) return { x: 0, y: 0, width: fw, height: fh };
    let w = fw;
    let h = w / ratio;
    if (h > fh) {
      h = fh;
      w = h * ratio;
    }
    return {
      x: Math.floor((fw - w) / 2),
      y: Math.floor((fh - h) / 2),
      width: Math.max(16, Math.floor(w)),
      height: Math.max(16, Math.floor(h)),
    };
  }

  function openEditor(taskId) {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) return;
    editor.open = true;
    editor.taskId = taskId;
    editor.task = task;
    editor.isVideo = Boolean(task.info.isVideo);
    editor.duration = Math.max(0.1, Number(task.info.duration) || 3.0);

    editor.clips = [
      {
        taskId: task.id,
        label: task.label,
        startTime: editor.isVideo ? Number(task.startTime || 0) : 0,
        endTime: editor.isVideo
          ? Number(task.endTime ?? Math.min(editor.duration, editor.duration))
          : 0,
        crop: task.crop ? { ...task.crop } : null,
        cropRadius: Number(task.cropRadius) || 0,
        mirror: Boolean(task.mirror),
        speed: Number(task.speed) || 1.0,
        caption: task.caption || '',
      },
    ];
    editor.activeIdx = 0;
    editor.aspect = task.crop ? 'free' : 'square';

    els.editorTitle.textContent = task.info.fileName;
    els.editorMeta.textContent = editor.isVideo
      ? `${task.info.width}×${task.info.height} · ${editor.duration.toFixed(2)}s · ${task.info.fps || '-'}fps`
      : `${task.info.width}×${task.info.height} · 静态图`;

    els.timelineSection.classList.toggle('hidden', !editor.isVideo);
    els.addClipBtn.classList.toggle('hidden', !editor.isVideo);

    const previewUrl = `/api/media/${encodeURIComponent(task.id)}/preview`;
    if (editor.isVideo) {
      els.editorImage.classList.add('hidden');
      els.editorVideo.classList.remove('hidden');
      els.editorVideo.src = previewUrl;
      els.editorVideo.load();
      els.editorVideo.onloadedmetadata = () => {
        if (els.editorVideo.duration && Number.isFinite(els.editorVideo.duration)) {
          editor.duration = els.editorVideo.duration;
          if (editor.clips[0].endTime <= 0 || editor.clips[0].endTime > editor.duration) {
            editor.clips[0].endTime = editor.duration;
          }
        }
        els.editorVideo.currentTime = editor.clips[0].startTime;
        syncEditorUI();
      };
    } else {
      els.editorVideo.pause();
      els.editorVideo.removeAttribute('src');
      els.editorVideo.classList.add('hidden');
      els.editorImage.classList.remove('hidden');
      els.editorImage.src = previewUrl;
      els.editorImage.onload = () => syncEditorUI();
    }

    els.editorModal.classList.remove('hidden');
    syncEditorUI();
  }

  function closeEditor() {
    editor.open = false;
    els.editorVideo.pause();
    els.editorModal.classList.add('hidden');
  }

  function syncEditorUI() {
    const clip = getActiveClip();
    if (!clip) return;

    // 镜像预览
    const mediaEl = editor.isVideo ? els.editorVideo : els.editorImage;
    mediaEl.classList.toggle('media-mirrored', Boolean(clip.mirror));
    els.clipMirrorCheck.checked = Boolean(clip.mirror);

    // 速度
    els.clipSpeedSelect.value = String(clip.speed || 1);
    if (editor.isVideo) {
      els.editorVideo.playbackRate = clip.speed || 1;
    }

    // 圆角
    const pct = Math.round((clip.cropRadius || 0) * 100);
    els.cropRadiusSlider.value = String(pct);
    els.radiusValueText.textContent = pct === 0 ? '直角' : pct >= 100 ? '圆形' : `${pct}%`;

    // 配字
    els.clipCaptionInput.value = clip.caption || '';
    els.cropCaptionPreview.textContent = clip.caption || '';

    // 裁切框
    const cropOn = Boolean(clip.crop);
    els.cropEnabledCheck.checked = cropOn;
    els.cropAspectSelect.disabled = !cropOn;
    els.cropAspectSelect.value = editor.aspect;
    els.cropLayer.classList.toggle('hidden', !cropOn);
    if (cropOn) {
      renderCropBox();
    }

    // 时间轴
    if (editor.isVideo) {
      renderTimeline();
    }

    renderClipCards();
  }

  function renderCropBox() {
    const clip = getActiveClip();
    if (!clip || !clip.crop || !editor.task) return;
    const fw = editor.task.info.width;
    const fh = editor.task.info.height;
    const c = clip.crop;
    // 注意：若开启镜像，FFmpeg 先 hflip 再 crop，但视觉框直接在镜像后的视频上操作坐标即可保持直观
    els.cropBox.style.left = `${(c.x / fw) * 100}%`;
    els.cropBox.style.top = `${(c.y / fh) * 100}%`;
    els.cropBox.style.width = `${(c.width / fw) * 100}%`;
    els.cropBox.style.height = `${(c.height / fh) * 100}%`;
    const rPct = Math.round((clip.cropRadius || 0) * 50);
    els.cropBox.style.borderRadius = `${rPct}%`;
  }

  function renderTimeline() {
    const clip = getActiveClip();
    if (!clip || !editor.isVideo) return;
    const dur = Math.max(0.1, editor.duration);
    const sPct = (clip.startTime / dur) * 100;
    const ePct = (clip.endTime / dur) * 100;
    els.timelineRange.style.left = `${sPct}%`;
    els.timelineRange.style.width = `${Math.max(0.5, ePct - sPct)}%`;

    const cur = els.editorVideo.currentTime || 0;
    els.timelinePlayhead.style.left = `${(cur / dur) * 100}%`;
    els.timelineReadout.textContent = formatTime(cur);
    const len = Math.max(0, clip.endTime - clip.startTime);
    const outLen = len / (clip.speed || 1);
    els.timelineClipInfo.textContent = `片段 ${formatTime(clip.startTime)} - ${formatTime(clip.endTime)}（原 ${len.toFixed(2)}s${clip.speed !== 1 ? ` → 输出 ${outLen.toFixed(2)}s` : ''}）`;
    els.playPauseBtn.textContent = els.editorVideo.paused ? '▶ 播放' : '⏸ 暂停';
  }

  function renderClipCards() {
    els.clipCountLabel.textContent = `共 ${editor.clips.length} 个片段`;
    els.clipCards.innerHTML = '';
    editor.clips.forEach((c, idx) => {
      const card = document.createElement('div');
      card.className = `clip-card ${idx === editor.activeIdx ? 'active' : ''}`;
      const len = editor.isVideo ? Math.max(0, c.endTime - c.startTime).toFixed(2) + 's' : '静图';
      card.innerHTML = `
        <div class="clip-card-top">
          <div>
            <span class="clip-index">${idx + 1}</span>
            <strong>${escapeHtml(c.label)}</strong>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <span class="muted-text">${len}</span>
            ${editor.clips.length > 1 ? `<button class="btn-xs" data-rm="${idx}">✕</button>` : ''}
          </div>
        </div>
        <div class="muted-text" style="font-size:11px;">
          ${c.crop ? `裁切 ${c.crop.width}×${c.crop.height}` : '全画面'}
          ${c.cropRadius > 0 ? ` · 圆角 ${Math.round(c.cropRadius * 100)}%` : ''}
          ${c.mirror ? ' · 镜像' : ''}
          ${c.speed !== 1 ? ` · ${c.speed}x` : ''}
          ${c.caption ? ` · 「${escapeHtml(c.caption)}」` : ''}
        </div>
        ${
          editor.isVideo
            ? `<div class="clip-time-inputs">
                <input type="number" step="0.1" min="0" max="${editor.duration.toFixed(2)}" value="${c.startTime.toFixed(2)}" data-start="${idx}" />
                <span class="muted-text">-</span>
                <input type="number" step="0.1" min="0" max="${editor.duration.toFixed(2)}" value="${c.endTime.toFixed(2)}" data-end="${idx}" />
              </div>`
            : ''
        }
      `;
      card.addEventListener('click', (e) => {
        if (e.target.tagName === 'INPUT' || e.target.dataset.rm !== undefined) return;
        editor.activeIdx = idx;
        if (editor.isVideo) {
          els.editorVideo.currentTime = c.startTime;
        }
        syncEditorUI();
      });
      const rmBtn = card.querySelector('[data-rm]');
      if (rmBtn) {
        rmBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          editor.clips.splice(idx, 1);
          editor.activeIdx = Math.min(editor.activeIdx, editor.clips.length - 1);
          syncEditorUI();
        });
      }
      const startInp = card.querySelector('[data-start]');
      const endInp = card.querySelector('[data-end]');
      if (startInp && endInp) {
        startInp.addEventListener('change', () => {
          const v = Math.max(0, Math.min(c.endTime - 0.1, Number(startInp.value) || 0));
          c.startTime = v;
          if (idx === editor.activeIdx) els.editorVideo.currentTime = v;
          syncEditorUI();
        });
        endInp.addEventListener('change', () => {
          const v = Math.max(c.startTime + 0.1, Math.min(editor.duration, Number(endInp.value) || editor.duration));
          c.endTime = v;
          syncEditorUI();
        });
      }
      els.clipCards.appendChild(card);
    });
  }

  // 视频循环播放当前片段
  els.editorVideo.addEventListener('timeupdate', () => {
    if (!editor.open || !editor.isVideo) return;
    const clip = getActiveClip();
    if (clip && !els.editorVideo.paused && els.editorVideo.currentTime >= clip.endTime) {
      els.editorVideo.currentTime = clip.startTime;
    }
    renderTimeline();
  });
  els.editorVideo.addEventListener('play', renderTimeline);
  els.editorVideo.addEventListener('pause', renderTimeline);

  els.playPauseBtn.addEventListener('click', () => {
    if (!editor.isVideo) return;
    const clip = getActiveClip();
    if (els.editorVideo.paused) {
      if (clip && (els.editorVideo.currentTime < clip.startTime || els.editorVideo.currentTime >= clip.endTime - 0.05)) {
        els.editorVideo.currentTime = clip.startTime;
      }
      els.editorVideo.play().catch(() => {});
    } else {
      els.editorVideo.pause();
    }
  });

  document.querySelectorAll('[data-seek]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!editor.isVideo) return;
      const delta = Number(btn.dataset.seek);
      els.editorVideo.currentTime = Math.max(0, Math.min(editor.duration, els.editorVideo.currentTime + delta));
      renderTimeline();
    });
  });

  els.markInBtn.addEventListener('click', () => {
    const clip = getActiveClip();
    if (!clip || !editor.isVideo) return;
    const t = els.editorVideo.currentTime;
    clip.startTime = Math.max(0, Math.min(t, clip.endTime - 0.1));
    syncEditorUI();
  });

  els.markOutBtn.addEventListener('click', () => {
    const clip = getActiveClip();
    if (!clip || !editor.isVideo) return;
    const t = els.editorVideo.currentTime;
    clip.endTime = Math.min(editor.duration, Math.max(t, clip.startTime + 0.1));
    syncEditorUI();
  });

  // 时间轴拖动
  els.timelineTrack.addEventListener('pointerdown', (e) => {
    if (!editor.isVideo) return;
    const clip = getActiveClip();
    if (!clip) return;
    const rect = els.timelineTrack.getBoundingClientRect();
    const role = e.target.dataset.tl || 'seek';
    editor.tlDrag = { role, rect };
    const updateFromX = (clientX) => {
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const t = frac * editor.duration;
      if (role === 'start') {
        clip.startTime = Math.min(t, clip.endTime - 0.1);
        els.editorVideo.currentTime = clip.startTime;
      } else if (role === 'end') {
        clip.endTime = Math.max(t, clip.startTime + 0.1);
        els.editorVideo.currentTime = clip.endTime;
      } else {
        els.editorVideo.currentTime = t;
      }
      syncEditorUI();
    };
    updateFromX(e.clientX);
    const onMove = (ev) => updateFromX(ev.clientX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      editor.tlDrag = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  // 裁切框交互（移动 + 8 方向缩放 + 比例锁定）
  els.cropBox.addEventListener('pointerdown', (e) => {
    const clip = getActiveClip();
    if (!clip || !clip.crop) return;
    e.preventDefault();
    e.stopPropagation();
    const handle = e.target.dataset.handle || 'move';
    const layerRect = els.cropLayer.getBoundingClientRect();
    const fw = editor.task.info.width;
    const fh = editor.task.info.height;
    const startCrop = { ...clip.crop };
    const startX = e.clientX;
    const startY = e.clientY;
    const ratio = aspectToRatio(editor.aspect);

    const onMove = (ev) => {
      const dx = ((ev.clientX - startX) / layerRect.width) * fw;
      const dy = ((ev.clientY - startY) / layerRect.height) * fh;
      const minS = 24;

      if (handle === 'move') {
        clip.crop.x = Math.round(Math.max(0, Math.min(fw - startCrop.width, startCrop.x + dx)));
        clip.crop.y = Math.round(Math.max(0, Math.min(fh - startCrop.height, startCrop.y + dy)));
      } else {
        let left = startCrop.x;
        let top = startCrop.y;
        let right = startCrop.x + startCrop.width;
        let bottom = startCrop.y + startCrop.height;

        if (handle.includes('w')) left = Math.max(0, Math.min(right - minS, startCrop.x + dx));
        if (handle.includes('e')) right = Math.min(fw, Math.max(left + minS, right + dx));
        if (handle.includes('n')) top = Math.max(0, Math.min(bottom - minS, startCrop.y + dy));
        if (handle.includes('s')) bottom = Math.min(fh, Math.max(top + minS, bottom + dy));

        let w = right - left;
        let h = bottom - top;
        if (ratio) {
          if (handle === 'n' || handle === 's') {
            w = h * ratio;
            const cx = startCrop.x + startCrop.width / 2;
            left = Math.max(0, Math.min(fw - w, cx - w / 2));
            if (w > fw) {
              w = fw;
              h = w / ratio;
              left = 0;
            }
          } else {
            h = w / ratio;
            if (handle.includes('n')) top = bottom - h;
            if (top < 0) {
              top = 0;
              h = bottom;
              w = h * ratio;
              if (handle.includes('w')) left = right - w;
            } else if (top + h > fh) {
              h = fh - top;
              w = h * ratio;
              if (handle.includes('w')) left = right - w;
            }
          }
        }
        clip.crop = {
          x: Math.round(Math.max(0, left)),
          y: Math.round(Math.max(0, top)),
          width: Math.round(Math.max(minS, Math.min(fw - left, w))),
          height: Math.round(Math.max(minS, Math.min(fh - top, h))),
        };
      }
      renderCropBox();
      renderClipCards();
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  // 编辑器参数控件绑定
  els.cropEnabledCheck.addEventListener('change', () => {
    const clip = getActiveClip();
    if (!clip) return;
    clip.crop = els.cropEnabledCheck.checked ? makeCenteredCrop(editor.aspect) : null;
    syncEditorUI();
  });

  els.cropAspectSelect.addEventListener('change', () => {
    editor.aspect = els.cropAspectSelect.value;
    const clip = getActiveClip();
    if (clip && clip.crop) {
      clip.crop = makeCenteredCrop(editor.aspect);
      syncEditorUI();
    }
  });

  els.cropRadiusSlider.addEventListener('input', () => {
    const clip = getActiveClip();
    if (!clip) return;
    clip.cropRadius = Number(els.cropRadiusSlider.value) / 100;
    syncEditorUI();
  });

  els.clipMirrorCheck.addEventListener('change', () => {
    const clip = getActiveClip();
    if (!clip) return;
    clip.mirror = els.clipMirrorCheck.checked;
    syncEditorUI();
  });

  els.clipSpeedSelect.addEventListener('change', () => {
    const clip = getActiveClip();
    if (!clip) return;
    clip.speed = Number(els.clipSpeedSelect.value) || 1;
    syncEditorUI();
  });

  els.clipCaptionInput.addEventListener('input', () => {
    const clip = getActiveClip();
    if (!clip) return;
    clip.caption = els.clipCaptionInput.value;
    els.cropCaptionPreview.textContent = clip.caption;
    renderClipCards();
  });

  els.addClipBtn.addEventListener('click', () => {
    if (!editor.isVideo) return;
    const prev = getActiveClip();
    const start = Math.min(editor.duration - 0.2, prev ? prev.endTime : 0);
    const end = Math.min(editor.duration, start + 2.5);
    const newStart = end - start < 0.2 ? 0 : start;
    const newEnd = end - start < 0.2 ? Math.min(editor.duration, 2.5) : end;
    editor.clips.push({
      label: `${editor.task.label}_${editor.clips.length + 1}`,
      startTime: newStart,
      endTime: newEnd,
      crop: prev && prev.crop ? { ...prev.crop } : null,
      cropRadius: prev ? prev.cropRadius : 0,
      mirror: prev ? prev.mirror : false,
      speed: prev ? prev.speed : 1,
      caption: '',
    });
    editor.activeIdx = editor.clips.length - 1;
    els.editorVideo.currentTime = newStart;
    syncEditorUI();
  });

  els.editorCloseBtn.addEventListener('click', closeEditor);
  els.editorCancelBtn.addEventListener('click', closeEditor);

  els.editorSaveBtn.addEventListener('click', async () => {
    try {
      const res = await api(`/api/tasks/${encodeURIComponent(editor.taskId)}/clips`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clips: editor.clips }),
      });
      state.tasks = res.tasks;
      closeEditor();
      renderTaskList();
      showToast(`已保存 ${res.count} 个片段设置`);
    } catch (err) {
      showToast(err.message);
    }
  });

  // 快捷键（空格播放/暂停，[ / ] 打起止点，Esc 关闭弹窗）
  window.addEventListener('keydown', (e) => {
    if (!editor.open) return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    if (e.key === 'Escape') {
      closeEditor();
    } else if (e.key === ' ' && editor.isVideo) {
      e.preventDefault();
      els.playPauseBtn.click();
    } else if (e.key === '[' && editor.isVideo) {
      e.preventDefault();
      els.markInBtn.click();
    } else if (e.key === ']' && editor.isVideo) {
      e.preventDefault();
      els.markOutBtn.click();
    }
  });

  // ------------------------- 微信聊天气泡预览 -------------------------
  function openWechatPreview(taskId) {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task || !task.outputPath) return;
    const url = `/api/media/${encodeURIComponent(task.id)}/output?t=${Date.now()}`;
    const dlUrl = `/api/media/${encodeURIComponent(task.id)}/output?download=1`;
    els.wechatPreviewTitle.textContent = task.outputName;
    els.wechatPreviewMeta.textContent = task.outputMeta
      ? `${task.outputMeta.width}×${task.outputMeta.height} · ${formatBytes(task.outputSize)}`
      : formatBytes(task.outputSize);
    els.wechatPreviewImg.src = url;
    els.wechatDownloadBtn.href = dlUrl;
    els.wechatDownloadBtn.download = task.outputName;

    const checks = [
      '✅ GIF 循环播放 (loop=0)',
      task.outputSize <= 1024 * 1024
        ? `✅ 体积 ${formatBytes(task.outputSize)} (< 1MB 自动播放)`
        : `⚠️ 体积 ${formatBytes(task.outputSize)}`,
    ];
    if (task.outputMeta) {
      checks.push(`✅ 尺寸 ${task.outputMeta.width}×${task.outputMeta.height}`);
      if (task.outputMeta.fps) checks.push(`✅ 帧率 ${task.outputMeta.fps} fps`);
      if (task.outputMeta.colors) checks.push(`✅ 调色板 ${task.outputMeta.colors} 色`);
      if (
        task.outputMeta.width === 240 &&
        task.outputMeta.height === 240 &&
        task.outputSize <= 500 * 1024
      ) {
        checks.push('🏆 符合微信表情开放平台投稿主图规格');
      }
    }
    els.wxCheckList.innerHTML = checks.map((c) => `<span class="wx-check-item">${c}</span>`).join('');
    els.wechatModal.classList.remove('hidden');
  }

  els.wxBgToggleBtn.addEventListener('click', () => {
    const isLight = els.wxChatCanvas.classList.contains('wx-light');
    els.wxChatCanvas.classList.toggle('wx-light', !isLight);
    els.wxChatCanvas.classList.toggle('wx-dark', isLight);
  });
  els.wechatCloseBtn.addEventListener('click', () => els.wechatModal.classList.add('hidden'));

  // ------------------------- SSE 实时事件流 -------------------------
  function connectSSE() {
    const es = new EventSource('/api/events');
    es.addEventListener('hello', () => {
      if (els.ffmpegBadge.dataset.disconnected === '1') {
        els.ffmpegBadge.dataset.disconnected = '0';
        els.ffmpegBadge.textContent = 'FFmpeg 就绪 ✓';
        els.ffmpegBadge.className = 'pill pill-ok';
      }
    });
    es.onerror = () => {
      els.ffmpegBadge.dataset.disconnected = '1';
      els.ffmpegBadge.textContent = '本地服务已断开（请保持 start.bat 运行）';
      els.ffmpegBadge.className = 'pill pill-err';
    };
    es.addEventListener('log', (ev) => appendLog(JSON.parse(ev.data)));
    es.addEventListener('logs_cleared', () => {
      els.logBody.innerHTML = '';
    });
    es.addEventListener('task_update', (ev) => updateSingleTaskRow(JSON.parse(ev.data)));
    es.addEventListener('batch_start', (ev) => {
      const data = JSON.parse(ev.data);
      state.running = true;
      state.lastOutputDir = data.outputDir;
      updateSummaryText();
    });
    es.addEventListener('batch_done', async (ev) => {
      const data = JSON.parse(ev.data);
      state.running = false;
      state.lastOutputDir = data.outputDir || state.lastOutputDir;
      state.lastZipPath = data.zipPath || '';
      if (data.zipPath) {
        els.downloadZipBtn.href = `/api/download-zip?path=${encodeURIComponent(data.zipPath)}`;
        els.downloadZipBtn.classList.remove('hidden');
      }
      const fresh = await api('/api/state');
      state.tasks = fresh.tasks;
      els.cacheText.textContent = fresh.cache.text;
      renderTaskList();
      showToast(`转换完成：成功 ${data.succeeded}，失败 ${data.failed}`);
    });
  }

  // ------------------------- 启动初始化 -------------------------
  async function init() {
    const data = await api('/api/state');
    state.modes = data.modes;
    state.presets = data.presets;
    state.settings = data.settings;
    state.tasks = data.tasks;
    state.running = data.running;

    if (data.tools.ffmpeg && data.tools.ffprobe) {
      els.ffmpegBadge.textContent = 'FFmpeg 就绪 ✓';
      els.ffmpegBadge.className = 'pill pill-ok';
    } else {
      els.ffmpegBadge.textContent = '未检测到 FFmpeg';
      els.ffmpegBadge.className = 'pill pill-err';
    }

    els.presetSelect.innerHTML = Object.values(data.presets)
      .map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`)
      .join('');

    els.cacheText.textContent = data.cache.text;
    (data.logs || []).forEach(appendLog);
    renderSettings();
    renderTaskList();
    connectSSE();
  }

  init().catch((err) => showToast(`初始化失败: ${err.message}`));
})();
