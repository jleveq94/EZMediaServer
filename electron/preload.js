// Small bridge so the page can use a few desktop-only features.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ezNative', {
  isApp: true,
  platform: process.platform,
  getDisplays: () => ipcRenderer.invoke('ez:displays'),
  getFolders: () => ipcRenderer.invoke('ez:folders'),
  openFolder: (which) => ipcRenderer.invoke('ez:openFolder', which),
  onCheckForUpdates: (cb) => ipcRenderer.on('ez:checkForUpdates', () => cb()),
  onMenu: (cb) => ipcRenderer.on('ez:menu', (e, cmd) => cb(cmd)),
});
