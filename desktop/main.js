'use strict';
const { app, BrowserWindow, WebContentsView, ipcMain, desktopCapturer, screen, powerMonitor, dialog, Menu, net, session, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { createToastTimer } = require('./toast-timer');
const { createUpdater } = require('./updater');
const { createGate } = require('./update-gate');
const { createWriteWatch } = require('./write-watch');
const { PROBE_CODE } = require('./page-probe');
const { verifyUpdateSignature } = require('./update-signature');

// One copy at a time. The installer needs every "Time Tracker.exe" closed (its script
// ends up closing them itself), and the update rules only see the clock of this copy.
const isFirstInstance = app.requestSingleInstanceLock();
if (!isFirstInstance) app.exit(0);
app.on('second-instance', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

// Abrir al iniciar Windows: se activa UNA sola vez (primer arranque de la app
// empaquetada) y se anota en userData. Si después el usuario lo apaga en
// Configuración → Aplicaciones → Inicio, no lo volvemos a encender.
const ARRANQUE = () => path.join(app.getPath('userData'), 'arranque.json');
function abrirAlIniciarLaPrimeraVez() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  try { if (JSON.parse(fs.readFileSync(ARRANQUE(), 'utf8')).decidido) return; } catch { /* primera vez */ }
  try {
    app.setLoginItemSettings({ openAtLogin: true });
    fs.writeFileSync(ARRANQUE(), JSON.stringify({ decidido: true, cuando: new Date().toISOString() }));
  } catch { /* sin permiso o sin carpeta: se intenta otra vez al siguiente arranque */ }
}

// No File/Edit/View/Window/Help — this is a single-purpose kiosk-style
// client, not a browser; Chromium's default menu bar has nothing useful in
// it here and just looks like unfinished chrome (D-080).
Menu.setApplicationMenu(null);

// uiohook-napi provides SYSTEM-WIDE keyboard/mouse events (works even when our
// window is unfocused — the whole point of the desktop app). Load defensively:
// if the native binary is unavailable the app still runs, just without global
// metering.
let uIOhook = null;
try {
  ({ uIOhook } = require('uiohook-napi'));
} catch (e) {
  console.error('uiohook-napi unavailable — global input metering disabled:', e.message);
}

// Auto-update (packaged builds only). Requires a configured `publish` target in
// package.json and a matching release; no-ops in dev and if the module/binary
// is missing.
let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch (e) {
  console.error('electron-updater unavailable — auto-update disabled:', e.message);
}

// Active-window title (for the smart-idle work-app label). get-windows is the
// maintained successor to active-win; loaded defensively.
let activeWindow = null;
try {
  activeWindow = require('get-windows').activeWindow;
} catch (e) {
  console.error('get-windows unavailable — active-window label disabled:', e.message);
}

let mainWindow = null;
let allowClose = false; // set true once the user confirms quitting while tracking

// activity counters (system-wide, accumulated for the current session)
const activity = { keystrokes: 0, clicks: 0, moves: 0 };
let lastMoveSec = 0;
let hookRunning = false;
let shotTimer = null;    // fires the single screenshot for the current window
let lastShotMs = 0;      // time of the last capture (to enforce the minimum gap)
const WINDOW_MS = 10 * 60 * 1000; // fixed 10-minute windows → exactly 6 shots/hour
const MIN_GAP_MS = 5 * 60 * 1000; // screenshots are never closer than 5 minutes apart
let currentSessionId = null;

// Idle detection (idle-monitor.js): sampled from powerMonitor.getSystemIdleTime()
// while a session runs. Events go to the page on 'tt:power' ('idle-start',
// 'idle-end', 'idle-autostop') with the instant they really happened; per-session
// idle seconds are also returned by tt:getActivity.
const { createIdleMonitor } = require('./idle-monitor');
const idleMon = createIdleMonitor();
const IDLE_SAMPLE_MS = 5000;
let idleTimer = null;

function sendPower(evt, at, extra) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('tt:power', evt, at, extra || null);
}
function forwardIdleEvents(events) {
  for (const e of events) sendPower(e.type, e.at, e);
}
function startIdleSampling() {
  clearInterval(idleTimer);
  idleTimer = setInterval(() => {
    let s = 0;
    try { s = powerMonitor.getSystemIdleTime(); } catch (e) { return; }
    forwardIdleEvents(idleMon.sample(s));
  }, IDLE_SAMPLE_MS);
}
function stopIdleSampling() { clearInterval(idleTimer); idleTimer = null; }

// Counters are PER SESSION ROW. The page starts a new row (continuation after
// sleep, overlap, etc.) by calling tt:start with a new sessionId without tt:stop in
// between; before, startHook() returned early because the hook was already running,
// so keystrokes/clicks carried over row to row (2084, 2379, 2388...).
function resetActivity() {
  activity.keystrokes = 0;
  activity.clicks = 0;
  activity.moves = 0;
  idleMon.reset();
}

// per-screenshot segment activity: count distinct seconds with input in the
// current 10-min segment, to show an Upwork-style activity bar on each shot.
let segStartMs = 0;
let segActiveSeconds = 0;
let lastActiveSec = 0;
let segmentMs = 10 * 60 * 1000;

function markActive() {
  const s = Math.floor(Date.now() / 1000);
  if (s !== lastActiveSec) { lastActiveSec = s; segActiveSeconds++; }
}

function startHook() {
  if (!uIOhook || hookRunning) return;
  try {
    uIOhook.start();
    hookRunning = true;
  } catch (e) {
    console.error('Failed to start uiohook:', e.message);
  }
}

function stopHook() {
  if (!uIOhook || !hookRunning) return;
  try { uIOhook.stop(); } catch (e) { /* ignore */ }
  hookRunning = false;
}

if (uIOhook) {
  uIOhook.on('keydown', () => { activity.keystrokes++; markActive(); });
  uIOhook.on('mousedown', () => { activity.clicks++; markActive(); });
  // mouse movement + scroll count as activity too (throttled to once/second so
  // a moving mouse doesn't inflate the raw counters)
  uIOhook.on('mousemove', () => {
    const s = Math.floor(Date.now() / 1000);
    if (s !== lastMoveSec) { lastMoveSec = s; activity.moves++; }
    markActive();
  });
  uIOhook.on('wheel', () => { activity.moves++; markActive(); });
}

async function captureAndSend() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // activity % for this segment = distinct active seconds / seconds elapsed
  const elapsedS = Math.max(1, Math.round((Date.now() - segStartMs) / 1000));
  const activityPercent = Math.max(0, Math.min(100, Math.round((segActiveSeconds / elapsedS) * 100)));
  // Upwork-style: no keyboard/mouse activity this segment → no screenshot. Send a
  // blank marker so the diary shows an empty slot (and no image is captured/stored).
  if (segActiveSeconds === 0) {
    mainWindow.webContents.send('tt:shot', { sessionId: currentSessionId, blank: true, activityPercent: 0 });
    return;
  }
  try {
    const display = screen.getPrimaryDisplay();
    const { width, height } = display.size;
    const scale = display.scaleFactor || 1;
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) },
    });
    if (!sources.length) return;
    const dataUrl = sources[0].thumbnail.toDataURL();
    // Show the floating on-top toast immediately (works even if the main window
    // is minimized/hidden). The renderer later reports upload status to update it.
    const timeText = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    showShotToast(dataUrl, timeText);
    // The renderer owns the authenticated Supabase client, so it does the upload.
    mainWindow.webContents.send('tt:shot', { sessionId: currentSessionId, dataUrl, activityPercent });
  } catch (e) {
    console.error('Screenshot capture failed:', e.message);
  }
}

// Upwork-style cadence, clock-aligned: the hour is divided into fixed 10-min
// windows (:00–:09, :10–:19, … :50–:59). Exactly ONE screenshot per window, at a
// random moment inside it (so it can't be predicted/gamed), and NEVER less than
// 5 minutes after the previous shot. Six screenshots per hour.
function scheduleNextShot() {
  // activity for the upcoming shot is measured from now until it fires
  segStartMs = Date.now();
  segActiveSeconds = 0;
  lastActiveSec = 0;
  const now = Date.now();
  const d = new Date(now);
  const hourStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), 0, 0, 0).getTime();
  // the window that contains the earliest time we're allowed to shoot
  const base = Math.max(now, lastShotMs + MIN_GAP_MS);
  const k = Math.floor((base - hourStart) / WINDOW_MS);
  let winStart = hourStart + k * WINDOW_MS;
  let winEnd = winStart + WINDOW_MS;
  let earliest = Math.max(winStart, now, lastShotMs + MIN_GAP_MS);
  if (earliest >= winEnd) { // no room left in this window → roll to the next one
    winStart = winEnd; winEnd = winStart + WINDOW_MS;
    earliest = Math.max(winStart, now, lastShotMs + MIN_GAP_MS);
  }
  const shotAt = earliest + Math.random() * (winEnd - earliest);
  shotTimer = setTimeout(async () => {
    await captureAndSend();
    lastShotMs = Date.now();
    if (currentSessionId) scheduleNextShot();
  }, Math.max(0, shotAt - now));
}

ipcMain.handle('tt:start', (_evt, opts) => {
  // cadence is fixed at 6/hour (10-min windows) — the interval setting no longer
  // changes it, so the rule can't be misconfigured.
  const nextId = opts?.sessionId || null;
  // Same row again (page reload / adopting the live session) keeps its counts;
  // a different row (or none known) starts from zero.
  if (!nextId || nextId !== currentSessionId) resetActivity();
  currentSessionId = nextId;
  idleMon.configure({ idleLimitMin: opts?.idleLimitMin, autoStopMin: opts?.autoStopMin });
  startHook();
  startIdleSampling();
  clearTimeout(shotTimer); shotTimer = null;
  lastShotMs = 0; // allow the first shot to happen within the current window
  scheduleNextShot();
  updater?.trackingChanged();
  // Confirm to the user that the clock started — a floating on-top toast (same
  // style as the screenshot notice) that shows even if the window is minimized.
  const timeText = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  showInfoToast('Time tracking started', timeText, '▶️');
  return { ok: true };
});

ipcMain.handle('tt:stop', () => {
  clearTimeout(shotTimer); shotTimer = null;
  currentSessionId = null;
  stopIdleSampling();
  resetActivity();
  stopHook();
  updater?.trackingChanged();
  return { ok: true };
});

ipcMain.handle('tt:getActivity', () => {
  const st = idleMon.state();
  return { ...activity, idleSeconds: st.idleSeconds, idle: st.idle, idleSinceMs: st.idleSinceMs };
});

ipcMain.handle('tt:getVersion', () => app.getVersion());

// The "are you still working?" idle prompt was removed — the tracker no longer
// interrupts the user or discards time. (The tt:askIdle handler that showed a
// centered native dialog is intentionally gone.)

// --- smart-idle context: is the screen actually changing, and in what app? ---
// We keep the last low-res frame and diff against it to measure on-screen motion
// (meeting video, a video, scrolling, text appearing). This can't be faked by
// just parking an app in the foreground.
let lastFrame = null;
async function screenMovement() {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 160, height: 100 } });
  if (!sources.length) return 0;
  const buf = sources[0].thumbnail.toBitmap(); // raw BGRA pixels
  let movement = 0;
  if (lastFrame && lastFrame.length === buf.length) {
    let changed = 0, count = 0;
    for (let i = 0; i < buf.length; i += 16) { // sample every 4th pixel (4 bytes each)
      const d = Math.abs(buf[i] - lastFrame[i]) + Math.abs(buf[i + 1] - lastFrame[i + 1]) + Math.abs(buf[i + 2] - lastFrame[i + 2]);
      if (d > 30) changed++;
      count++;
    }
    movement = count ? changed / count : 0;
  }
  lastFrame = buf;
  return movement;
}

ipcMain.handle('tt:context', async () => {
  let app = '', title = '';
  try {
    if (activeWindow) { const w = await activeWindow(); if (w) { app = (w.owner && w.owner.name) || ''; title = w.title || ''; } }
  } catch (e) { /* ignore */ }
  let movement = 0;
  try { movement = await screenMovement(); } catch (e) { /* ignore */ }
  if (movement >= 0.005) idleMon.motion(Date.now()); // meeting/video = working
  return { app, title, movement };
});

// ---------------------------------------------------------------------
// Floating "screenshot captured" toast — a separate always-on-top, frameless,
// non-focusable window pinned to the bottom-right of the screen, so the user
// sees each capture even when the main app is minimized or hidden (Upwork-style).
// ---------------------------------------------------------------------
// Toast strings: English, or Spanish when Windows is in Spanish.
const ES = () => { try { return /^es/i.test(app.getLocale()); } catch { return false; } };
const TT = (en, es) => (ES() ? es : en);

// X (top-right) closes the toast before its timer; Delete (only once the page
// confirmed the upload and sent the row id) asks the page to delete that shot.
// Hovering the card pauses the timer so the buttons can be reached.
const TOAST_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;background:transparent;overflow:hidden;
    font-family:'Segoe UI',system-ui,-apple-system,sans-serif;-webkit-user-select:none;cursor:default}
  .card{position:relative;display:flex;gap:10px;align-items:center;margin:8px;padding:10px 30px 10px 10px;border-radius:12px;
    background:#171e2e;border:1px solid #2a3556;box-shadow:0 10px 30px rgba(0,0,0,.55);color:#e7ecf7}
  img{width:96px;height:60px;object-fit:cover;border-radius:8px;background:#000;flex:0 0 auto}
  .t{font-size:13.5px;font-weight:700}
  .s{font-size:12px;color:#93a0bd;margin-top:2px}
  .x{position:absolute;top:4px;right:4px;width:22px;height:22px;border:0;border-radius:6px;background:transparent;
    color:#93a0bd;font-size:15px;line-height:22px;padding:0;cursor:pointer}
  .x:hover{background:#2a3556;color:#fff}
  .del{margin-top:6px;border:1px solid #7a2d3a;background:#3a1720;color:#ffb4c0;border-radius:6px;
    font:600 11.5px 'Segoe UI',system-ui,sans-serif;padding:3px 10px;cursor:pointer}
  .del:hover{background:#5a1f2c;color:#fff}
  .del[disabled]{opacity:.6;cursor:default}
</style></head><body>
  <div class="card" id="card"><img id="img" alt=""/><div><div class="t" id="t"></div><div class="s" id="s"></div>
    <button class="del" id="del" style="display:none"></button></div>
    <button class="x" id="x" title="Close" aria-label="Close">✕</button></div>
  <script>
    var api=window.ttToast||{close:function(){},del:function(){},hover:function(){}};
    document.getElementById('x').onclick=function(){api.close();};
    document.getElementById('del').onclick=function(){this.disabled=true;api.del();};
    var card=document.getElementById('card');
    card.onmouseenter=function(){api.hover(true);};
    card.onmouseleave=function(){api.hover(false);};
    window.__setToast=function(o){
    var img=document.getElementById('img');
    if(o.dataUrl){img.src=o.dataUrl;img.style.display='';}else{img.removeAttribute('src');img.style.display='none';}
    document.getElementById('t').textContent=(o.icon||'')+' '+(o.title||'');
    document.getElementById('s').textContent=o.timeText||'';
    var d=document.getElementById('del');
    d.textContent=o.delLabel||'Delete'; d.disabled=!!o.delBusy;
    d.style.display=o.canDelete?'':'none';
    document.getElementById('x').title=o.closeLabel||'Close';};
  </script>
</body></html>`;

let toastWin = null;
let lastToast = null; // { dataUrl, timeText } — so a later status update reuses the same image
let lastShotId = null; // the row the page saved for the shot on screen (Delete targets it)
// Auto-hide countdown (see toast-timer.js). Hover pauses it; leaving resumes it.
const toastTimer = createToastTimer(() => hideToast());
let toastHoverPoll = null;

function ensureToastWin() {
  if (toastWin && !toastWin.isDestroyed()) return toastWin;
  toastWin = new BrowserWindow({
    width: 340, height: 118, show: false, frame: false, transparent: true,
    resizable: false, movable: false, minimizable: false, maximizable: false,
    skipTaskbar: true, focusable: false, alwaysOnTop: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, preload: path.join(__dirname, 'toast-preload.js') },
  });
  toastWin.setAlwaysOnTop(true, 'screen-saver'); // above normal + fullscreen apps
  try { toastWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch (e) { /* platform */ }
  toastWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(TOAST_HTML));
  toastWin.on('closed', () => { toastWin = null; });
  return toastWin;
}

function stopToastHoverPoll() { clearInterval(toastHoverPoll); toastHoverPoll = null; }

function hideToast() {
  toastTimer.reset(); // forget hover: a hidden window never sends mouseleave
  stopToastHoverPoll();
  if (toastWin && !toastWin.isDestroyed()) toastWin.hide();
}

function armToastTimer(ms) {
  stopToastHoverPoll();
  toastTimer.arm(ms); // a new paint always counts down; hover pauses it again
  // Repainted under a cursor that's already there: no new mouseenter will come.
  if (cursorOverToast()) pauseToastWhileHovered();
}

function pauseToastWhileHovered() {
  toastTimer.pause();
  // The frameless, non-focusable window doesn't always get mouseleave (e.g.
  // fast exits, or the window hidden under the cursor), which used to pause the
  // timer forever. Double-check with the real cursor and resume once it's off.
  stopToastHoverPoll();
  toastHoverPoll = setInterval(() => {
    if (!cursorOverToast()) { stopToastHoverPoll(); toastTimer.resume(); }
  }, 400);
}

function cursorOverToast() {
  if (!toastWin || toastWin.isDestroyed() || !toastWin.isVisible()) return false;
  const p = screen.getCursorScreenPoint();
  const b = toastWin.getBounds();
  return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
}

function paintToast(o, hideMs) {
  const win = ensureToastWin();
  const payload = JSON.stringify({ closeLabel: TT('Close', 'Cerrar'), delLabel: TT('Delete', 'Borrar'), ...o });
  const run = () => { win.webContents.executeJavaScript('window.__setToast(' + payload + ')').catch(() => {}); };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', run); else run();
  const { workArea } = screen.getPrimaryDisplay();
  const [w, h] = win.getSize();
  win.setPosition(workArea.x + workArea.width - w - 16, workArea.y + workArea.height - h - 16);
  win.showInactive(); // show WITHOUT stealing focus from the user's current app
  armToastTimer(hideMs);
}

function showShotToast(dataUrl, timeText, status) {
  if (dataUrl) { lastToast = { dataUrl, timeText }; lastShotId = null; }
  const t = lastToast || { dataUrl: '', timeText };
  if (status === 'deleted' || status === 'delete-error') {
    const ok = status === 'deleted';
    if (ok) { lastShotId = null; lastToast = { dataUrl: '', timeText: t.timeText }; }
    paintToast({
      dataUrl: ok ? '' : t.dataUrl, timeText: t.timeText,
      title: ok ? TT('Screenshot deleted', 'Captura borrada') : TT('Could not delete the screenshot', 'No se pudo borrar la captura'),
      icon: ok ? '🗑' : '⚠', canDelete: !ok && !!lastShotId,
    }, ok ? 2500 : 6000);
    return;
  }
  const title = status === 'queued' ? TT('Saved offline — will upload', 'Guardada sin conexión — se subirá')
    : status === 'error' ? TT('Screenshot failed to upload', 'La captura no se pudo subir')
    : TT('Screenshot captured', 'Captura tomada');
  const icon = status === 'error' ? '⚠' : status === 'queued' ? '💾' : '📸';
  const canDelete = status === 'saved' && !!lastShotId;
  // With a Delete button the toast stays a bit longer (8 s) so it can be reached;
// without it, 4 s. Either way it hides by itself (hover only pauses it).
  paintToast({ dataUrl: t.dataUrl, timeText: t.timeText, title, icon, canDelete }, canDelete ? 8000 : 4000);
}

// Renderer reports the upload outcome so the toast text can update. With
// 'saved' it also sends { id } — the row Delete would remove (older pages don't,
// and then no Delete button is shown).
ipcMain.handle('tt:shotStatus', (_evt, status, info) => {
  if (status === 'saved' && info && typeof info.id === 'string') lastShotId = info.id;
  showShotToast(null, lastToast?.timeText, status);
  return true;
});

// Buttons on the toast window (toast-preload.js).
ipcMain.on('tt:toastClose', (evt) => {
  if (!toastWin || evt.sender !== toastWin.webContents) return;
  hideToast();
});
ipcMain.on('tt:toastDelete', (evt) => {
  if (!toastWin || evt.sender !== toastWin.webContents) return;
  if (!lastShotId || !mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('tt:shotDelete', lastShotId);
  // Keep it up while the page answers ('deleted' / 'delete-error').
  paintToast({ dataUrl: lastToast?.dataUrl || '', timeText: lastToast?.timeText || '',
    title: TT('Deleting…', 'Borrando…'), icon: '🗑', canDelete: true, delBusy: true }, 10000);
});
ipcMain.on('tt:toastHover', (evt, on) => {
  if (!toastWin || evt.sender !== toastWin.webContents) return;
  if (on) pauseToastWhileHovered();
  else {
    stopToastHoverPoll();
    toastTimer.resume();
  }
});

// Generic text-only floating toast (no image) — reuses the same on-top window as
// the screenshot toast so notices are visible even when the app is minimized.
function showInfoToast(title, subtitle, icon) {
  paintToast({ dataUrl: '', timeText: subtitle || '', title: title || '', icon: icon || '', canDelete: false }, 5000);
}

// ---------------------------------------------------------------------
// Mandatory auto-update (updater.js; the rules are in update-policy.js). The hosted
// page has its own update banner with an install button that knows nothing about the
// clock: it is told 'idle' so it draws nothing, and tt:installUpdate goes through the
// same rules as our own button.
// ---------------------------------------------------------------------
let updater = null; // stays null in dev and if electron-updater is missing
const writes = createWriteWatch();
const gate = createGate({ WebContentsView, getWindow: () => mainWindow });

const ATTEMPTS = () => path.join(app.getPath('userData'), 'update-attempts.json');
function readAttempts() { try { return JSON.parse(fs.readFileSync(ATTEMPTS(), 'utf8')); } catch { return null; } }
function writeAttempts(a) { try { fs.writeFileSync(ATTEMPTS(), JSON.stringify(a)); return true; } catch { return false; } }
function logUpdate(text) {
  try {
    const f = path.join(app.getPath('userData'), 'update.log');
    if (fs.existsSync(f) && fs.statSync(f).size > 200000) fs.unlinkSync(f);
    fs.appendFileSync(f, new Date().toISOString() + ' v' + app.getVersion() + ' ' + text + '\n');
  } catch { /* the log never breaks the app */ }
}

function setupAutoUpdate() {
  // Only where time, punches and screenshots go: the page also posts reports that do not matter here.
  const urls = ['https://*.supabase.co/rest/v1/*', 'https://*.supabase.co/storage/v1/*',
    ...['deliveries-app-seven.vercel.app', 'rtg-hub.vercel.app', 'ifloor.work'].map((h) => 'https://' + h + '/timetracker*')];
  const wr = session.defaultSession.webRequest;
  wr.onBeforeRequest({ urls }, (d, done) => { writes.started(d); done({}); });
  wr.onCompleted({ urls }, (d) => writes.completed(d));
  wr.onErrorOccurred({ urls }, (d) => writes.failed(d));

  updater = createUpdater({
    autoUpdater, gate, writes, readAttempts, writeAttempts, spawn,
    currentVersion: app.getVersion(),
    verifySignature: verifyUpdateSignature,
    isOnline: () => net.isOnline(),
    isTracking: () => !!currentSessionId,
    probePage: () => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoadingMainFrame()) return null;
      return mainWindow.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: PROBE_CODE }]);
    },
    locale: () => app.getLocale(),
    quit: () => app.quit(),
    openExternal: (url) => { shell.openExternal(url).catch(() => {}); },
    log: logUpdate,
  });
  ipcMain.on('tt:gateInstall', (e) => { if (gate.owns(e.sender)) updater.install(); });
  ipcMain.on('tt:gateDownload', (e) => { if (gate.owns(e.sender)) updater.downloadManually(); });
  ipcMain.on('tt:gateDismiss', (e) => { if (gate.owns(e.sender)) updater.dismiss(); });
  updater.start();
}
ipcMain.handle('tt:getUpdateState', () => ({ state: 'idle' }));
ipcMain.handle('tt:checkUpdate', () => { updater?.check('page'); return true; });
ipcMain.handle('tt:installUpdate', () => { updater?.install(); return true; });

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 860,
    title: 'Time Tracker v' + app.getVersion(),
    // Matches the app's own dark theme (--tt-bg in timetracker.css). Paints
    // immediately on window creation, before the page has loaded or laid
    // out — without this Electron's own default (white) shows through
    // during load and in any margin the page doesn't cover, which reads as
    // a jarring void around the (correctly dark, once D-080 landed) content.
    backgroundColor: '#0f1420',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // keep the tracking tick (time + activity metering) running at full rate
      // when the window is minimized/hidden — otherwise Chromium throttles it and
      // time is counted inaccurately while the user works in other apps.
      backgroundThrottling: false,
    },
  });

  // Keep our version in the OS window title / taskbar — don't let the loaded
  // page's <title> overwrite it.
  mainWindow.on('page-title-updated', (e) => {
    e.preventDefault();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle('Time Tracker v' + app.getVersion());
  });

  mainWindow.webContents.on('did-navigate', () => { writes.pageLoaded(); updater?.trackingChanged(); });

  const devUrl = process.env.TT_DEV_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    // Packaged: load the live hosted route instead of a locally-bundled web/
    // build (D-074) — same pattern the deliveries driver APK already uses
    // (Capacitor's server.url), so a deploy reaches every installed desktop
    // client immediately with no reinstall. The page detects window.ttDesktop
    // (injected by preload.js below) and turns on desktop-only behavior
    // (system-wide activity metering, screenshot capture) at runtime.
    mainWindow.loadURL('https://deliveries-app-seven.vercel.app/timetracker');
  }

  // Warn on exit while the clock is running: pressing X shows a message that
  // tracking is still active before letting the app quit.
  mainWindow.on('close', (e) => {
    if (allowClose || !currentSessionId) return;
    e.preventDefault();
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['Keep tracking', 'Stop & quit'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'The clock is still running',
      message: 'The clock is still running.',
      detail: "Your timer is still active. If you quit now it stops tracking. Your tracked time is saved.",
    });
    if (choice === 1) { allowClose = true; if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close(); }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    // don't let the toast window keep the app alive after the main window closes
    if (toastWin && !toastWin.isDestroyed()) toastWin.destroy();
  });
}

app.whenReady().then(() => {
  if (!isFirstInstance) return;
  abrirAlIniciarLaPrimeraVez();
  createWindow();
  // check for updates on launch and every few hours (packaged app only, not the dev server)
  if (autoUpdater && !process.env.TT_DEV_URL && app.isPackaged) {
    setupAutoUpdate();
  }
  // Power events → renderer. On lock/sleep the renderer stops the timer (no
  // point counting while away). On resume/unlock it reconnects to Supabase so
  // the app recovers from the dead socket/stale token without a restart.
  ['lock-screen', 'suspend', 'resume', 'unlock-screen'].forEach((evt) => {
    powerMonitor.on(evt, () => {
      const at = Date.now();
      sendPower(evt, at);
      if (evt === 'resume') updater?.resumed();
      // lock/sleep opens an idle stretch at the lock instant (only while tracking)
      if (idleTimer && (evt === 'lock-screen' || evt === 'suspend')) forwardIdleEvents(idleMon.lock(at));
    });
  });
});

app.on('window-all-closed', () => {
  stopHook();
  clearTimeout(shotTimer);
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
