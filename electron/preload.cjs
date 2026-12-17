const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('glassDeskElectron', {
  platform: process.platform,
  getPrimaryScreenSourceId: () => ipcRenderer.invoke('glassdesk:get-primary-screen-source'),
  getControlStatus: () => ipcRenderer.invoke('glassdesk:get-control-status'),
  injectInput: (event) => ipcRenderer.invoke('glassdesk:inject-input', event),
  saveFileToDownloads: (fileName, buffer) => ipcRenderer.invoke('glassdesk:save-file', fileName, buffer),
});
