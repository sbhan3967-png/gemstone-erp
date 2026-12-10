// Secure preload: no Node.js access is exposed to the renderer.
// The renderer (the ERP web app) runs with contextIsolation on and
// nodeIntegration off. Add only narrow, reviewed APIs here if needed.
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('gemstoneERP', {
  platform: process.platform,
  version: '1.0.0',
});
