'use strict';
const { contextBridge, ipcRenderer } = require('electron');
// Bridge for the update notice / required-update screen (update-gate.html).
contextBridge.exposeInMainWorld('ttGate', {
  onState: (cb) => { ipcRenderer.on('tt:gate', (_evt, s) => cb(s)); },
  install: () => ipcRenderer.send('tt:gateInstall'),
  download: () => ipcRenderer.send('tt:gateDownload'),
  dismiss: () => ipcRenderer.send('tt:gateDismiss'),
});
