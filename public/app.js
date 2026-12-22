(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const tauri = window.__TAURI__;
  const invoke = tauri && tauri.core ? tauri.core.invoke : null;
  const listen = tauri && tauri.event ? tauri.event.listen : null;

  let mediaPort = 0;
  let settings = null;
  let tasks = [];
  let isRunning = false;

  // 剪辑弹窗状态
  let editingTask = null;
  let cropRectNorm = null; // { x, y, w, h } in 0..1 relative to media box, or null = full
  let lockedRatio = null; // null | 'free' | number (w/h)
  let previewTask = null;

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  function formatBytes(b) {
    if (!b) return '0 B';
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  }

  function esc(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fileUrl(p, bust = false) {
    if (!p || !mediaPort) return '';
    const q = `http://127.0.0.1:${mediaPort}/file?path=${encodeURIComponent(p)}`;
    return bust ? `${q}&t=${Date.now()}` : q;
  }

  async function cmd(name, args = {}) {
    if (!invoke) throw new Error('请在桌面端运行');
    try {
      return await invoke(name, args);
    } catch (e) {
      throw new Error(typeof e === 'string' ? e : e.message || String(e));
    }
  }

  // ------------------------- 主题与配置 -------------------------
  function applyTheme(t) {
    const theme = t === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', theme);
    $('themeLightBtn').classList.toggle('active', theme === 'light');
    $('themeDarkBtn').classList.toggle('active', theme === 'dark');
  }

  function syncSettingsUI() {
    if (!settings) return;
    applyTheme(settings.theme);
    $('modeSelect').value = settings.mode;
    $('presetSelect').value = settings.preset;
    $('whiteOutlineChk').checked = Boolean(settings.whiteOutline);
    $('outlineWidthSel').value = String(settings.outlineWidth || 2);
    $('outlineWidthSel').disabled = !settings.whiteOutline;
    $('exportThumbChk').checked = Boolean(settings.exportThumb);
    $('outputDirDisplay').textContent = settings.outputDir;
    $('outputDirDisplay').title = settings.outputDir;

    $('customModeBox').classList.toggle('hidden', settings.mode !== 'custom');
    $('exportThumbRow').classList.toggle(
      'hidden',
      settings.mode !== 'wechat_open' && settings.mode !== 'custom'
    );

    if (settings.customMode) {
      $('customMaxSide').value = settings.customMode.maxSide;
      $('customLimitKb').value = settings.customMode.limitKb;
      $('customMaxFps').value = settings.customMode.maxFps;
      $('customSquare').checked = Boolean(settings.customMode.squareCanvas);
    }
  }

  async function saveSettingsPatch(patch) {
    try {
      settings = await cmd('update_settings', { patch });
      syncSettingsUI();
    } catch (e) {
      showToast(e.message);
    }
  }

  function readCustomMode() {
    return {
      maxSide: Number($('customMaxSide').value) || 300,
      limitKb: Number($('customLimitKb').value) || 980,
      maxFps: Number($('customMaxFps').value) || 20,
      squareCanvas: $('customSquare').checked,
      exportThumb: $('exportThumbChk').checked,
    };
  }

  $('themeLightBtn').addEventListener('click', () => saveSettingsPatch({ theme: 'light' }));
  $('themeDarkBtn').addEventListener('click', () => saveSettingsPatch({ theme: 'dark' }));
  $('modeSelect').addEventListener('change', (e) => saveSettingsPatch({ mode: e.target.value }));
  $('presetSelect').addEventListener('change', (e) => saveSettingsPatch({ preset: e.target.value }));
  $('whiteOutlineChk').addEventListener('change', (e) =>
    saveSettingsPatch({ whiteOutline: e.target.checked })
  );
  $('outlineWidthSel').addEventListener('change', (e) =>
    saveSettingsPatch({ outlineWidth: Number(e.target.value) })
  );
  $('exportThumbChk').addEventListener('change', (e) =>
    saveSettingsPatch({ exportThumb: e.target.checked, customMode: readCustomMode() })
  );
  for (const id of ['customMaxSide', 'customLimitKb', 'customMaxFps', 'customSquare']) {
    $(id).addEventListener('change', () => saveSettingsPatch({ customMode: readCustomMode() }));
  }

  $('pickOutDirBtn').addEventListener('click', async () => {
    try {
      const picked = await cmd('pick_output_dir', { defaultPath: settings ? settings.outputDir : null });
      if (picked) await saveSettingsPatch({ outputDir: picked });
    } catch (_) {}
  });
  $('openOutDirBtn').addEventListener('click', () => cmd('open_path', { path: null }).catch(() => {}));

  // ------------------------- 任务列表渲染 -------------------------
  function updateToolbarState() {
    const doneCount = tasks.filter((t) => t.status === 'done').length;
    $('summaryPill').textContent =
      tasks.length === 0 ? '0 项' : `${doneCount} / ${tasks.length} 完成`;
    $('startBatchBtn').disabled = tasks.length === 0 || isRunning;
    $('startBatchBtn').classList.toggle('hidden', isRunning);
    $('cancelBatchBtn').classList.toggle('hidden', !isRunning);
    $('exportZipBtn').disabled = doneCount === 0 || isRunning;
    $('clearTasksBtn').disabled = tasks.length === 0 || isRunning;

    const empty = tasks.length === 0;
    $('emptyDropZone').classList.toggle('hidden', !empty);
    $('taskList').classList.toggle('hidden', empty);
  }

  function renderTaskBadges(t) {
    const tags = [];
    if (t.info.isAnimated && t.endTime != null && (t.startTime > 0.05 || t.endTime < t.info.duration - 0.1)) {
      tags.push(`${t.startTime.toFixed(1)}s–${t.endTime.toFixed(1)}s`);
    }
    if (t.crop) tags.push('裁切');
    if (t.cropRadius > 0) tags.push(t.cropRadius >= 0.48 ? '圆形' : `圆角 ${Math.round(t.cropRadius * 100)}%`);
    if (t.mirror) tags.push('镜像');
    if (t.speed && Math.abs(t.speed - 1.0) > 0.01) tags.push(`${t.speed}x`);
    if (t.caption && t.caption.trim()) tags.push('配字');
    return tags.map((x) => `<span class="tag-pill">${esc(x)}</span>`).join('');
  }

  function renderTasks() {
    updateToolbarState();
    const list = $('taskList');
    list.innerHTML = '';

    for (const t of tasks) {
      const card = document.createElement('div');
      card.className = 'task-card';
      card.dataset.id = t.id;

      const thumbSrc =
        t.status === 'done' && t.outputPath
          ? fileUrl(t.outputPath, true)
          : t.thumbPath
          ? fileUrl(t.thumbPath)
          : '';
      const durTxt = t.info.isAnimated ? ` · ${t.info.duration.toFixed(1)}s` : ' · 静图';
      const statusCls = t.status === 'done' ? 'done' : t.status === 'error' ? 'err' : '';
      const statusLabel =
        t.statusText ||
        (t.status === 'pending' ? '待转换' : t.status === 'running' ? '转换中...' : '');

      card.innerHTML = `
        <div class="task-thumb" data-act="thumb" title="${t.status === 'done' ? '点击微信预览' : '点击剪辑'}">
          ${thumbSrc ? `<img src="${thumbSrc}" alt="" loading="lazy" />` : ''}
        </div>
        <div class="task-info">
          <div class="task-title-row">
            <span class="task-name" title="${esc(t.outputName)}">${esc(t.outputName)}.gif</span>
            ${renderTaskBadges(t)}
          </div>
          <div class="task-meta">${t.info.width}×${t.info.height}${durTxt} · ${formatBytes(t.info.fileSize)}</div>
          <div class="progress-track">
            <div class="progress-fill ${t.status === 'error' ? 'err' : ''}" style="width:${t.progress || 0}%"></div>
          </div>
          <div class="task-status ${statusCls}">${esc(statusLabel)}</div>
        </div>
        <div class="task-actions">
          <button class="btn btn-glass btn-sm" data-act="edit" type="button" ${isRunning ? 'disabled' : ''}>剪辑</button>
          ${
            t.info.isAnimated
              ? `<button class="btn btn-glass btn-sm" data-act="dup" type="button" ${isRunning ? 'disabled' : ''}>拆段</button>`
              : ''
          }
          ${
            t.status === 'done'
              ? `<button class="btn btn-wechat btn-sm" data-act="preview" type="button">预览</button>`
              : ''
          }
          <button class="btn btn-subtle btn-sm" data-act="del" type="button" ${isRunning ? 'disabled' : ''}>删除</button>
        </div>
      `;

      card.querySelector('[data-act="thumb"]').addEventListener('click', () => {
        if (t.status === 'done' && t.outputPath) openPreview(t);
        else if (!isRunning) openEditor(t);
      });
      card.querySelector('[data-act="edit"]').addEventListener('click', () => openEditor(t));
      const dupBtn = card.querySelector('[data-act="dup"]');
      if (dupBtn) {
        dupBtn.addEventListener('click', async () => {
          try {
            tasks = await cmd('duplicate_task', { id: t.id });
            renderTasks();
            showToast('已复制新片段');
          } catch (e) {
            showToast(e.message);
          }
        });
      }
      const prevBtn = card.querySelector('[data-act="preview"]');
      if (prevBtn) prevBtn.addEventListener('click', () => openPreview(t));
      card.querySelector('[data-act="del"]').addEventListener('click', async () => {
        try {
          tasks = await cmd('remove_task', { id: t.id });
          renderTasks();
        } catch (e) {
          showToast(e.message);
        }
      });

      list.appendChild(card);
    }
  }

  function applyTaskProgress(ev) {
    const t = tasks.find((x) => x.id === ev.taskId);
    if (!t) return;
    t.status = ev.status;
    t.progress = ev.progress;
    t.statusText = ev.statusText;
    if (ev.outputPath) t.outputPath = ev.outputPath;
    if (ev.outputSize) t.outputSize = ev.outputSize;
    if (ev.outputWidth) t.outputWidth = ev.outputWidth;
    if (ev.outputHeight) t.outputHeight = ev.outputHeight;
    if (ev.outputSummary) t.outputSummary = ev.outputSummary;
    if (ev.exportedThumbPath) t.exportedThumbPath = ev.exportedThumbPath;

    const card = document.querySelector(`.task-card[data-id="${CSS.escape(t.id)}"]`);
    if (ev.status === 'done' || ev.status === 'error' || ev.status === 'cancelled') {
      renderTasks();
      return;
    }
    if (card) {
      const fill = card.querySelector('.progress-fill');
      const st = card.querySelector('.task-status');
      if (fill) fill.style.width = `${ev.progress}%`;
      if (st) st.textContent = ev.statusText;
    }
  }

  // ------------------------- 导入、批量转换、ZIP -------------------------
  async function handleImport(res) {
    tasks = res.tasks || tasks;
    renderTasks();
    if (res.added > 0) {
      showToast(res.skipped > 0 ? `导入 ${res.added} 项（跳过 ${res.skipped}）` : `已导入 ${res.added} 项`);
    } else if (res.skipped > 0) {
      showToast('未发现支持的媒体文件');
    }
  }

  async function doPickFiles() {
    try {
      const res = await cmd('pick_files');
      handleImport(res);
    } catch (e) {
      showToast(e.message);
    }
  }

  $('addFilesBtn').addEventListener('click', doPickFiles);
  $('emptyDropZone').addEventListener('click', doPickFiles);
  $('addFolderBtn').addEventListener('click', async () => {
    try {
      const res = await cmd('pick_folder');
      handleImport(res);
    } catch (e) {
      showToast(e.message);
    }
  });
  $('clearTasksBtn').addEventListener('click', async () => {
    await cmd('clear_tasks');
    tasks = [];
    renderTasks();
  });

  $('startBatchBtn').addEventListener('click', async () => {
    try {
      isRunning = true;
      updateToolbarState();
      await cmd('start_batch', { forceAll: false });
      renderTasks();
    } catch (e) {
      isRunning = false;
      updateToolbarState();
      showToast(e.message);
    }
  });

  $('cancelBatchBtn').addEventListener('click', async () => {
    await cmd('cancel_batch');
    showToast('正在停止...');
  });

  $('exportZipBtn').addEventListener('click', async () => {
    const btn = $('exportZipBtn');
    btn.disabled = true;
    btn.textContent = '打包中...';
    try {
      const res = await cmd('export_zip');
      showToast(`已打包 ${res.count} 个 GIF (${formatBytes(res.size)})`);
      await cmd('open_path', { path: res.dir });
    } catch (e) {
      showToast(e.message);
    } finally {
      btn.textContent = '打包 ZIP';
      updateToolbarState();
    }
  });

  // ------------------------- 剪辑与可视化裁切弹窗 -------------------------
  const editVideo = $('editVideo');
  const editImage = $('editImage');
  const cropOverlay = $('cropOverlay');
  const cropBox = $('cropBox');
  const cropStage = $('cropStage');

  function getMediaDisplayBox() {
    const stageRect = cropStage.getBoundingClientRect();
    const mediaEl = !editVideo.classList.contains('hidden') ? editVideo : editImage;
    const mRect = mediaEl.getBoundingClientRect();
    return {
      left: mRect.left - stageRect.left,
      top: mRect.top - stageRect.top,
      width: mRect.width,
      height: mRect.height,
    };
  }

  function renderCropBox() {
    if (!editingTask || !cropRectNorm) {
      cropOverlay.classList.add('hidden');
      return;
    }
    const mb = getMediaDisplayBox();
    if (mb.width < 10 || mb.height < 10) return;
    cropOverlay.classList.remove('hidden');
    cropBox.style.left = `${mb.left + cropRectNorm.x * mb.width}px`;
    cropBox.style.top = `${mb.top + cropRectNorm.y * mb.height}px`;
    cropBox.style.width = `${cropRectNorm.w * mb.width}px`;
    cropBox.style.height = `${cropRectNorm.h * mb.height}px`;
  }

  function setAspectMode(mode) {
    document.querySelectorAll('.aspect-bar .chip-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.aspect === mode);
    });
    if (!editingTask) return;
    if (mode === 'full') {
      cropRectNorm = null;
      lockedRatio = null;
      renderCropBox();
      return;
    }
    if (mode === 'free') {
      lockedRatio = null;
      if (!cropRectNorm) cropRectNorm = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
      renderCropBox();
      return;
    }
    const map = { '1:1': 1, '4:3': 4 / 3, '16:9': 16 / 9, '9:16': 9 / 16 };
    const targetRatio = map[mode] || 1;
    lockedRatio = targetRatio;
    const srcRatio = editingTask.info.width / Math.max(1, editingTask.info.height);
    let w = 0.85;
    let h = (w * srcRatio) / targetRatio;
    if (h > 0.85) {
      h = 0.85;
      w = (h * targetRatio) / srcRatio;
    }
    cropRectNorm = { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
    renderCropBox();
  }

  document.querySelectorAll('.aspect-bar .chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => setAspectMode(btn.dataset.aspect));
  });

  // 鼠标拖拽移动与缩放裁切框
  let dragOp = null;
  cropBox.addEventListener('mousedown', (e) => {
    if (!cropRectNorm) return;
    e.preventDefault();
    const dir = e.target.dataset.dir || 'move';
    dragOp = {
      dir,
      startX: e.clientX,
      startY: e.clientY,
      init: { ...cropRectNorm },
      mb: getMediaDisplayBox(),
    };
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragOp || !cropRectNorm || !editingTask) return;
    const dx = (e.clientX - dragOp.startX) / Math.max(1, dragOp.mb.width);
    const dy = (e.clientY - dragOp.startY) / Math.max(1, dragOp.mb.height);
    const i = dragOp.init;
    const minN = 0.12;

    if (dragOp.dir === 'move') {
      cropRectNorm.x = Math.max(0, Math.min(1 - i.w, i.x + dx));
      cropRectNorm.y = Math.max(0, Math.min(1 - i.h, i.y + dy));
      renderCropBox();
      return;
    }

    let x = i.x, y = i.y, w = i.w, h = i.h;
    if (dragOp.dir.includes('e')) w = Math.max(minN, Math.min(1 - x, i.w + dx));
    if (dragOp.dir.includes('s')) h = Math.max(minN, Math.min(1 - y, i.h + dy));
    if (dragOp.dir.includes('w')) {
      const nx = Math.max(0, Math.min(i.x + i.w - minN, i.x + dx));
      w = i.x + i.w - nx;
      x = nx;
    }
    if (dragOp.dir.includes('n')) {
      const ny = Math.max(0, Math.min(i.y + i.h - minN, i.y + dy));
      h = i.y + i.h - ny;
      y = ny;
    }

    if (lockedRatio) {
      const srcRatio = editingTask.info.width / Math.max(1, editingTask.info.height);
      h = (w * srcRatio) / lockedRatio;
      if (y + h > 1) {
        h = 1 - y;
        w = (h * lockedRatio) / srcRatio;
      }
    }
    cropRectNorm = { x, y, w: Math.min(1 - x, w), h: Math.min(1 - y, h) };
    renderCropBox();
  });

  window.addEventListener('mouseup', () => {
    dragOp = null;
  });

  function syncTrimReadout() {
    const s = Number($('startRange').value) || 0;
    const e = Number($('endRange').value) || 0;
    $('startNum').value = s.toFixed(1);
    $('endNum').value = e.toFixed(1);
    $('trimReadout').textContent = `${s.toFixed(1)}s - ${e.toFixed(1)}s（${Math.max(0.1, e - s).toFixed(1)}s）`;
  }

  function openEditor(task) {
    editingTask = task;
    $('editTitle').textContent = `剪辑 · ${task.info.fileName}`;
    $('editName').value = task.outputName;
    $('editRadius').value = Math.round((task.cropRadius || 0) * 100);
    $('editRadiusVal').textContent = `${Math.round((task.cropRadius || 0) * 100)}%`;
    $('editSpeed').value = String(task.speed || 1);
    $('editMirror').checked = Boolean(task.mirror);
    $('editCaption').value = task.caption || '';
    $('editOutline').value =
      task.whiteOutline === true ? 'on' : task.whiteOutline === false ? 'off' : 'inherit';

    if (task.crop) {
      cropRectNorm = {
        x: task.crop.x / Math.max(1, task.info.width),
        y: task.crop.y / Math.max(1, task.info.height),
        w: task.crop.width / Math.max(1, task.info.width),
        h: task.crop.height / Math.max(1, task.info.height),
      };
      lockedRatio = null;
      document.querySelectorAll('.aspect-bar .chip-btn').forEach((b) =>
        b.classList.toggle('active', b.dataset.aspect === 'free')
      );
    } else {
      cropRectNorm = null;
      lockedRatio = null;
      document.querySelectorAll('.aspect-bar .chip-btn').forEach((b) =>
        b.classList.toggle('active', b.dataset.aspect === 'full')
      );
    }

    const src = fileUrl(task.inputPath);
    const isPlayableVideo =
      task.info.isAnimated && /\.(mp4|webm|mov|m4v|ogv)$/i.test(task.inputPath);

    $('playToggleBtn').textContent = '播放';
    editVideo.onloadedmetadata = null;
    editVideo.onerror = null;
    editImage.onload = null;
    editImage.onerror = null;

    if (task.info.isAnimated) {
      $('trimControls').classList.remove('hidden');
      $('editSpeedWrap').classList.remove('hidden');

      const dur = Math.max(0.2, task.info.duration || 3);
      $('startRange').max = dur;
      $('endRange').max = dur;
      $('startRange').value = Math.min(dur, Math.max(0, task.startTime || 0));
      $('endRange').value = task.endTime != null ? Math.min(dur, Math.max(0.1, task.endTime)) : dur;
      syncTrimReadout();
    } else {
      $('trimControls').classList.add('hidden');
      $('editSpeedWrap').classList.add('hidden');
    }

    const setVideoButtonsVisible = (visible) => {
      $('playToggleBtn').classList.toggle('hidden', !visible);
      $('setStartBtn').classList.toggle('hidden', !visible);
      $('setEndBtn').classList.toggle('hidden', !visible);
    };

    const showImageFallback = (imgSrc) => {
      editVideo.pause();
      editVideo.src = '';
      editVideo.classList.add('hidden');
      setVideoButtonsVisible(false);
      editImage.classList.remove('hidden');
      editImage.onload = () => renderCropBox();
      editImage.onerror = () => {
        if (task.thumbPath && imgSrc !== fileUrl(task.thumbPath)) {
          editImage.src = fileUrl(task.thumbPath);
        }
      };
      editImage.src = imgSrc;
    };

    if (isPlayableVideo) {
      editImage.classList.add('hidden');
      editVideo.classList.remove('hidden');
      setVideoButtonsVisible(true);
      editVideo.src = src;
      editVideo.onloadedmetadata = () => {
        editVideo.currentTime = Number($('startRange').value) || 0;
        renderCropBox();
      };
      editVideo.onerror = () => {
        if (task.thumbPath) {
          showImageFallback(fileUrl(task.thumbPath));
        }
      };
    } else if (task.info.isAnimated) {
      // 动图（GIF / WebP / APNG）或浏览器无法原生播放的容器（MKV / AVI / FLV 等）
      const isBrowserImg = /\.(gif|webp|apng|png)$/i.test(task.inputPath);
      showImageFallback(isBrowserImg || !task.thumbPath ? src : fileUrl(task.thumbPath));
    } else {
      showImageFallback(src);
    }

    $('editModal').classList.remove('hidden');
    setTimeout(renderCropBox, 80);
  }

  function closeEditor() {
    editVideo.pause();
    editVideo.src = '';
    editingTask = null;
    $('editModal').classList.add('hidden');
  }

  editVideo.addEventListener('timeupdate', () => {
    if (!editingTask) return;
    const s = Number($('startRange').value) || 0;
    const e = Number($('endRange').value) || editingTask.info.duration;
    if (editVideo.currentTime >= e) {
      editVideo.currentTime = s;
    }
  });

  $('playToggleBtn').addEventListener('click', () => {
    if (editVideo.paused) {
      editVideo.play().catch(() => {});
      $('playToggleBtn').textContent = '暂停';
    } else {
      editVideo.pause();
      $('playToggleBtn').textContent = '播放';
    }
  });
  $('setStartBtn').addEventListener('click', () => {
    const cur = editVideo.currentTime;
    const end = Number($('endRange').value);
    $('startRange').value = Math.min(cur, Math.max(0, end - 0.1));
    syncTrimReadout();
  });
  $('setEndBtn').addEventListener('click', () => {
    const cur = editVideo.currentTime;
    const start = Number($('startRange').value);
    $('endRange').value = Math.max(cur, start + 0.1);
    syncTrimReadout();
  });

  $('startRange').addEventListener('input', () => {
    if (Number($('startRange').value) >= Number($('endRange').value) - 0.1) {
      $('startRange').value = Math.max(0, Number($('endRange').value) - 0.1);
    }
    if (!editVideo.classList.contains('hidden')) {
      editVideo.currentTime = Number($('startRange').value);
    }
    syncTrimReadout();
  });
  $('endRange').addEventListener('input', () => {
    if (Number($('endRange').value) <= Number($('startRange').value) + 0.1) {
      $('endRange').value = Number($('startRange').value) + 0.1;
    }
    syncTrimReadout();
  });
  $('startNum').addEventListener('change', () => {
    const max = Number($('startRange').max) || 10;
    const end = Number($('endRange').value) || max;
    const val = Math.max(0, Math.min(end - 0.1, Number($('startNum').value) || 0));
    $('startRange').value = val;
    if (!editVideo.classList.contains('hidden')) {
      editVideo.currentTime = val;
    }
    syncTrimReadout();
  });
  $('endNum').addEventListener('change', () => {
    const max = Number($('endRange').max) || 10;
    const start = Number($('startRange').value) || 0;
    const val = Math.min(max, Math.max(start + 0.1, Number($('endNum').value) || max));
    $('endRange').value = val;
    syncTrimReadout();
  });

  $('editRadius').addEventListener('input', () => {
    $('editRadiusVal').textContent = `${$('editRadius').value}%`;
  });

  $('resetEditBtn').addEventListener('click', () => {
    if (!editingTask) return;
    setAspectMode('full');
    $('editRadius').value = 0;
    $('editRadiusVal').textContent = '0%';
    $('editSpeed').value = '1';
    $('editMirror').checked = false;
    $('editOutline').value = 'inherit';
    $('editCaption').value = '';
    if (editingTask.info.isAnimated) {
      $('startRange').value = 0;
      $('endRange').value = Math.max(0.2, editingTask.info.duration || 3);
      syncTrimReadout();
    }
  });

  $('saveEditBtn').addEventListener('click', async () => {
    if (!editingTask) return;
    let crop = null;
    if (cropRectNorm) {
      crop = {
        x: Math.round(cropRectNorm.x * editingTask.info.width),
        y: Math.round(cropRectNorm.y * editingTask.info.height),
        width: Math.max(16, Math.round(cropRectNorm.w * editingTask.info.width)),
        height: Math.max(16, Math.round(cropRectNorm.h * editingTask.info.height)),
      };
    }
    const olVal = $('editOutline').value;
    const patch = {
      outputName: $('editName').value.trim() || editingTask.outputName,
      startTime: editingTask.info.isAnimated ? Number($('startRange').value) || 0 : 0,
      endTime: editingTask.info.isAnimated ? Number($('endRange').value) || editingTask.info.duration : null,
      crop,
      cropRadius: (Number($('editRadius').value) || 0) / 100,
      mirror: $('editMirror').checked,
      speed: Number($('editSpeed').value) || 1,
      whiteOutline: olVal === 'on' ? true : olVal === 'off' ? false : null,
      caption: $('editCaption').value.trim(),
    };
    try {
      const updated = await cmd('update_task', { id: editingTask.id, patch });
      const idx = tasks.findIndex((t) => t.id === updated.id);
      if (idx >= 0) tasks[idx] = updated;
      closeEditor();
      renderTasks();
      showToast('剪辑设置已保存');
    } catch (e) {
      showToast(e.message);
    }
  });

  $('closeEditBtn').addEventListener('click', closeEditor);
  $('cancelEditBtn').addEventListener('click', closeEditor);
  $('editBackdrop').addEventListener('click', closeEditor);

  window.addEventListener('keydown', (e) => {
    if (!editingTask || document.activeElement.tagName === 'INPUT') return;
    if (e.code === 'Space' && editingTask.info.isAnimated) {
      e.preventDefault();
      $('playToggleBtn').click();
    } else if (e.key === '[' && editingTask.info.isAnimated) {
      $('setStartBtn').click();
    } else if (e.key === ']' && editingTask.info.isAnimated) {
      $('setEndBtn').click();
    } else if (e.key === 'Escape') {
      closeEditor();
    }
  });

  // ------------------------- 微信聊天气泡预览 -------------------------
  function openPreview(task) {
    previewTask = task;
    $('previewTitle').textContent = `${task.outputName}.gif`;
    $('previewGifImg').src = fileUrl(task.outputPath, true);
    $('previewMeta').textContent = `${task.outputWidth}×${task.outputHeight} · ${formatBytes(task.outputSize)} · ${task.outputSummary}`;
    const okAuto = task.outputSize <= 1024 * 1024;
    $('previewSpecBadge').textContent = okAuto ? '符合微信自动播放 (< 1MB)' : '超过 1MB';
    $('previewModal').classList.remove('hidden');
  }

  function closePreview() {
    previewTask = null;
    $('previewModal').classList.add('hidden');
  }

  $('wxLightBtn').addEventListener('click', () => {
    $('wxChatCanvas').className = 'wx-chat wx-light';
    $('wxLightBtn').classList.add('active');
    $('wxDarkBtn').classList.remove('active');
  });
  $('wxDarkBtn').addEventListener('click', () => {
    $('wxChatCanvas').className = 'wx-chat wx-dark';
    $('wxDarkBtn').classList.add('active');
    $('wxLightBtn').classList.remove('active');
  });
  $('previewOpenDirBtn').addEventListener('click', () => cmd('open_path', { path: null }).catch(() => {}));
  $('closePreviewBtn').addEventListener('click', closePreview);
  $('previewOkBtn').addEventListener('click', closePreview);
  $('previewBackdrop').addEventListener('click', closePreview);

  // ------------------------- 初始化与 Tauri 事件 -------------------------
  async function init() {
    const state = await cmd('get_state');
    settings = state.settings;
    tasks = state.tasks || [];
    mediaPort = state.mediaPort || 0;
    isRunning = Boolean(state.isRunning);
    syncSettingsUI();
    renderTasks();

    if (listen) {
      await listen('task-progress', (ev) => applyTaskProgress(ev.payload));
      await listen('batch-finished', async () => {
        isRunning = false;
        const fresh = await cmd('get_state');
        tasks = fresh.tasks || tasks;
        renderTasks();
        showToast('批量转换完成');
      });
      await listen('tauri://drag-enter', () => $('dragOverlay').classList.remove('hidden'));
      await listen('tauri://drag-leave', () => $('dragOverlay').classList.add('hidden'));
      await listen('tauri://drag-drop', async (ev) => {
        $('dragOverlay').classList.add('hidden');
        const paths = ev.payload && ev.payload.paths ? ev.payload.paths : [];
        if (paths.length > 0 && !isRunning) {
          try {
            const res = await cmd('import_paths', { paths });
            handleImport(res);
          } catch (e) {
            showToast(e.message);
          }
        }
      });
    }
  }

  init().catch((e) => showToast(e.message));
})();
