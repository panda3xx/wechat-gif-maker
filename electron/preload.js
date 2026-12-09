'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('desktopApi', {
  isDesktop: true,
  pickFiles: () => ipcRenderer.invoke('dialog:pick-files'),
  pickFolder: () => ipcRenderer.invoke('dialog:pick-folder'),
  pickOutputDir: (defaultPath) => ipcRenderer.invoke('dialog:pick-output-dir', defaultPath),
  openPath: (targetPath) => ipcRenderer.invoke('shell:open-path', targetPath),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch (_) {
      return '';
    }
  },
});
