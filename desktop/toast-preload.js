'use strict';
// Bridge for the floating toast window only: its X, Delete and hover.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ttToast', {
  close: () => ipcRenderer.send('tt:toastClose'),
  del: () => ipcRenderer.send('tt:toastDelete'),
  hover: (on) => ipcRenderer.send('tt:toastHover', !!on),
});
