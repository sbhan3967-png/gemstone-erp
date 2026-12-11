// Secure preload: no Node.js access is exposed to the renderer.
// The renderer (the ERP web app) runs with contextIsolation on and
// nodeIntegration off. Only narrow, reviewed APIs are exposed here:
// app version, the electron-updater flow used by System -> Update,
// printing, the signup approval email, and gemstone-erp:// approval links.
// No tokens, passwords or credentials are exposed or hardcoded here.
const { contextBridge, ipcRenderer } = require('electron');

const updaterBridge = {
  isElectron: true,
  platform: process.platform,
  getVersion: () => ipcRenderer.invoke('gemstone:get-version'),
  checkForUpdates: () => ipcRenderer.invoke('gemstone:check-updates'),
  downloadUpdate: () => ipcRenderer.invoke('gemstone:download-update'),
  downloadAndInstall: () => ipcRenderer.invoke('gemstone:download-update'),
  startDownload: () => ipcRenderer.invoke('gemstone:download-update'),
  restartToInstall: () => ipcRenderer.invoke('gemstone:restart-install'),
  installUpdate: () => ipcRenderer.invoke('gemstone:restart-install'),
  quitAndInstall: () => ipcRenderer.invoke('gemstone:restart-install'),
  restartApp: () => ipcRenderer.invoke('gemstone:restart-install'),
  onUpdateStatus: (callback) => {
    ipcRenderer.on('gemstone:update-status', (_event, status) => callback(status));
  },
  onApprovalLink: (callback) => {
    ipcRenderer.on('gemstone:approval-link', (_event, data) => callback(data));
  },
  sendSignupApprovalEmail: (payload) =>
    ipcRenderer.invoke('gemstone:send-signup-email', payload),
  printDocument: () => ipcRenderer.invoke('gemstone:print-document'),
};

contextBridge.exposeInMainWorld('gemstoneDesktop', updaterBridge);
contextBridge.exposeInMainWorld('gemstoneUpdater', updaterBridge);

// Backwards-compatible minimal bridge used by older renderer builds.
contextBridge.exposeInMainWorld('gemstoneERP', {
  platform: process.platform,
  version: '1.0.13',
});
