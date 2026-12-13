'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Bridge exposed to the shared React UI. The app checks
// IS_DESKTOP = !!(window.ttDesktop && window.ttDesktop.isDesktop).
contextBridge.exposeInMainWorld('ttDesktop', {
  isDesktop: true,

  // begin a tracking session: start screenshots + reset/begin global metering
  start: (opts) => ipcRenderer.invoke('tt:start', opts),

  // end the session: stop screenshots + global metering
  stop: () => ipcRenderer.invoke('tt:stop'),

  // register a callback fired each time a screenshot is captured.
  // cb receives { sessionId, dataUrl }. Returns an unsubscribe function.
  onShot: (cb) => {
    const listener = (_evt, data) => cb(data);
    ipcRenderer.on('tt:shot', listener);
    return () => ipcRenderer.removeListener('tt:shot', listener);
  },

  // per-session counters { keystrokes, clicks, moves, idleSeconds, idle, idleSinceMs }
  getActivity: () => ipcRenderer.invoke('tt:getActivity'),

  // smart-idle context: { app, title, movement } — movement is 0..1 fraction of
  // the screen that changed since the last probe
  getContext: () => ipcRenderer.invoke('tt:context'),

  // fired on OS power and idle events; cb(reason, at, detail). reason is
  // 'lock-screen' | 'suspend' | 'resume' | 'unlock-screen' (at = when it happened)
  // or 'idle-start' | 'idle-end' | 'idle-autostop' (at = backdated to the last
  // input; detail = { idleSeconds, idleSince, reason }). Returns an unsubscribe function.
  onPower: (cb) => {
    const listener = (_evt, reason, at, detail) => cb(reason, at, detail);
    ipcRenderer.on('tt:power', listener);
    return () => ipcRenderer.removeListener('tt:power', listener);
  },

  // the installed app version (from package.json), for the UI version label
  getVersion: () => ipcRenderer.invoke('tt:getVersion'),

  // ask "are you still working?" in a centered native dialog; resolves true to
  // keep the away time, false to discard it
  askStillWorking: (seconds) => ipcRenderer.invoke('tt:askIdle', seconds),

  // tell the main process the upload outcome so the floating toast can update
  // its text ('saved' | 'queued' | 'error' | 'deleted' | 'delete-error'); with
  // 'saved', info = { id } of the row so the toast can offer Delete
  notifyShotStatus: (status, info) => ipcRenderer.invoke('tt:shotStatus', status, info),

  // the toast's Delete button was pressed; cb receives the screenshot row id
  // the page sent with 'saved'. Returns an unsubscribe function.
  onShotDelete: (cb) => {
    const listener = (_evt, id) => cb(id);
    ipcRenderer.on('tt:shotDelete', listener);
    return () => ipcRenderer.removeListener('tt:shotDelete', listener);
  },

  // --- auto-update ---
  // subscribe to update progress; cb receives { state, version?, percent?, message? }
  onUpdate: (cb) => {
    const listener = (_evt, u) => cb(u);
    ipcRenderer.on('tt:update', listener);
    return () => ipcRenderer.removeListener('tt:update', listener);
  },
  getUpdateState: () => ipcRenderer.invoke('tt:getUpdateState'),
  checkForUpdates: () => ipcRenderer.invoke('tt:checkUpdate'),
  installUpdate: () => ipcRenderer.invoke('tt:installUpdate'),
});
