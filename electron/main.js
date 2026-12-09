'use strict';

const { app, BrowserWindow, Menu, dialog, shell, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

// 在加载服务端模块前配置运行时数据目录与内置 FFmpeg 路径
function configureEnvironment() {
  const isPackaged = app.isPackaged;
  if (isPackaged) {
    // 优先使用 resources/bin 内置的 ffmpeg.exe / ffprobe.exe
    const resBin = path.join(process.resourcesPath, 'bin');
    const ff = path.join(resBin, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    const fp = path.join(resBin, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
    if (fs.existsSync(ff)) process.env.FFMPEG_PATH = ff;
    if (fs.existsSync(fp)) process.env.FFPROBE_PATH = fp;

    // macOS .app 包内部只读，统一存到 ~/Library/Application Support；
    // Windows 便携模式下将 data/ 和 output/ 放在 exe 同目录（若不可写则回退到 AppData）
    if (process.platform === 'darwin') {
      process.env.WGM_DATA_ROOT = app.getPath('userData');
    } else {
      const exeDir = path.dirname(app.getPath('exe'));
      let runtimeRoot = exeDir;
      try {
        fs.accessSync(exeDir, fs.constants.W_OK);
      } catch (_) {
        runtimeRoot = app.getPath('userData');
      }
      process.env.WGM_DATA_ROOT = runtimeRoot;
    }
  }
}

let mainWindow = null;
let httpServer = null;
let activeRunner = null;

async function startLocalBackend() {
  const { createAppServer } = require('../src/server');
  const { server, runner } = createAppServer();
  activeRunner = runner;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  httpServer = server;
  return server.address().port;
}

function createMainWindow(port) {
  const iconPath = path.join(__dirname, '..', 'build', 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 660,
    title: 'WeChat GIF Maker · 微信 GIF 表情包制作工具',
    backgroundColor: '#0f131a',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  if (process.platform === 'darwin') {
    // macOS 需要保留标准应用与编辑菜单，否则 Cmd+C / Cmd+V / Cmd+Q 快捷键不生效
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: app.name,
          submenu: [
            { role: 'about', label: '关于 WeChat GIF Maker' },
            { type: 'separator' },
            { role: 'hide', label: '隐藏' },
            { role: 'hideOthers', label: '隐藏其他' },
            { role: 'unhide', label: '全部显示' },
            { type: 'separator' },
            { role: 'quit', label: '退出 WeChat GIF Maker' },
          ],
        },
        {
          label: '编辑',
          submenu: [
            { role: 'undo', label: '撤销' },
            { role: 'redo', label: '重做' },
            { type: 'separator' },
            { role: 'cut', label: '剪切' },
            { role: 'copy', label: '复制' },
            { role: 'paste', label: '粘贴' },
            { role: 'selectAll', label: '全选' },
          ],
        },
        {
          label: '窗口',
          submenu: [
            { role: 'minimize', label: '最小化' },
            { role: 'zoom', label: '缩放' },
            { role: 'close', label: '关闭窗口' },
          ],
        },
      ])
    );
  } else {
    // Windows / Linux 移除默认菜单栏，保持纯净桌面工具外观
    Menu.setApplicationMenu(null);
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  // 拦截外链并用系统默认浏览器打开，不在应用内跳走
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}/`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers() {
  ipcMain.handle('dialog:pick-files', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择视频、动图或图片素材',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '支持的媒体文件',
          extensions: [
            'mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'm4v', 'wmv', 'ts', 'ogv', '3gp',
            'gif', 'apng', 'webp', 'png', 'jpg', 'jpeg', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'avif',
          ],
        },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('dialog:pick-folder', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择包含素材的文件夹',
      properties: ['openDirectory'],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('dialog:pick-output-dir', async (_ev, defaultPath) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择微信 GIF 输出目录',
      defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled || !res.filePaths.length ? '' : res.filePaths[0];
  });

  ipcMain.handle('shell:open-path', async (_ev, targetPath) => {
    if (!targetPath) return false;
    fs.mkdirSync(targetPath, { recursive: true });
    await shell.openPath(targetPath);
    return true;
  });
}

// 单实例锁：重复双击图标时聚焦已有窗口
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    configureEnvironment();
    registerIpcHandlers();
    try {
      const port = await startLocalBackend();
      createMainWindow(port);
    } catch (err) {
      dialog.showErrorBox('启动失败', String(err.stack || err.message || err));
      app.quit();
    }
  });

  app.on('before-quit', () => {
    if (activeRunner && activeRunner.running) {
      activeRunner.cancel();
    }
    if (httpServer) {
      try {
        if (typeof httpServer.closeAllConnections === 'function') {
          httpServer.closeAllConnections();
        }
        httpServer.close();
      } catch (_) {}
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (!mainWindow && httpServer) {
      createMainWindow(httpServer.address().port);
    }
  });
}
