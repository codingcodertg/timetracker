'use strict';
// Runs in GitHub Actions (npm run test:electron): it opens a real window. Checks the
// parts that only exist inside Electron: reading the page (page-probe.js) and drawing
// the update screen on top of it (update-gate.js) without touching the page.
const assert = require('node:assert/strict');
const http = require('node:http');
const { app, BrowserWindow, WebContentsView, ipcMain } = require('electron');
const { PROBE_CODE } = require('../page-probe');
const { createGate } = require('../update-gate');

const TIMER = (cls, extra = '') => '<div class="card"><div class="between"><h2>Track</h2></div><div class="timer-big">0:00</div>' + extra + '<button class="' + cls + '">x</button></div>';
const PUNCH = (h2, pill) => '<div class="card"><div class="between"><h2>' + h2 + '</h2>' + pill + '</div></div>';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  const server = http.createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end('<div class="timetracker-module" id="m"></div>'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const win = new BrowserWindow({ width: 1000, height: 700, webPreferences: { contextIsolation: true } });
  await win.loadURL('http://127.0.0.1:' + server.address().port + '/');
  const page = (code) => win.webContents.executeJavaScript(code);
  const probe = () => win.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: PROBE_CODE }]);
  const screen = (html) => page('document.getElementById("m").innerHTML=' + JSON.stringify(html) + ';0');
  const clock = async (html) => { await screen(html); return (await probe()).clock; };

  // clock
  assert.deepEqual(await probe(), { clock: 'unknown', pending: 0, lang: null });
  assert.equal(await clock(TIMER('btn-ok')), 'stopped');
  assert.equal(await clock(TIMER('btn-danger')), 'running');
  assert.equal(await clock(TIMER('', '<span class="pill on">via web</span>')), 'running');
  assert.equal(await clock(PUNCH('Registrar entrada', '<span class="pill wait">sin fichar</span>')), 'stopped');
  assert.equal(await clock(PUNCH('Está trabajando', '<span class="pill wait">almorzando</span>')), 'running');
  assert.equal(await clock(PUNCH('Otra cosa', '')), 'unknown');

  // what is stored
  const store = async (k, v) => { await page('localStorage.clear();localStorage.setItem(' + JSON.stringify(k) + ',' + JSON.stringify(typeof v === 'string' ? v : JSON.stringify(v)) + ');0'); return probe(); };
  await screen(TIMER('btn-ok'));
  assert.equal((await store('tt_liveSession_u', { id: 'a', startMs: Date.now() })).clock, 'running');
  assert.equal((await store('tt_estado_vivo_u', { sessionId: 'a', at: Date.now() })).clock, 'running');
  assert.equal((await store('tt_resume_u', { sessionId: 'a', at: Date.now() - 3 * 86400000 })).clock, 'stopped');
  assert.equal((await store('tt_offline_sessions', { a: { endMs: 1 } })).pending, 1);
  assert.equal((await store('tt_offline_sessions', {})).pending, 0);
  assert.equal((await store('tt_pending_rows_u', [{}, {}])).pending, 2);
  assert.equal((await store('tt_pending_rows_u', '{broken')).pending, 1);
  assert.equal((await store('tt_lang', 'es')).lang, 'es');

  // screenshots: the probe must not create the database, and must count what is in it
  assert.deepEqual(await page('indexedDB.databases().then(d => d.length)'), 0);
  const open = 'new Promise((ok, no) => { const r = indexedDB.open("tt_offline", 1); r.onupgradeneeded = () => r.result.createObjectStore("shots", { keyPath: "id", autoIncrement: true }); r.onsuccess = () => ok(r.result); r.onerror = no; })';
  await page(open + '.then(db => new Promise(ok => { const t = db.transaction("shots", "readwrite"); t.objectStore("shots").add({ x: 1 }); t.oncomplete = () => ok(1); }))');
  assert.equal((await probe()).pending, 1);

  // the screen on top
  const gate = createGate({ WebContentsView, getWindow: () => win });
  let clicked = 0;
  ipcMain.on('tt:gateInstall', (e) => { if (gate.owns(e.sender)) clicked++; });
  await page('window.kept = 42; 0');
  gate.show({ mode: 'notice', reason: 'clock', version: '9.9.9', installing: false, lang: 'en' });
  await sleep(1500);
  const view = win.contentView.children.find((v) => v.webContents && v.webContents !== win.webContents);
  const gatePage = (code) => view.webContents.executeJavaScript(code);
  assert.match(await gatePage('document.getElementById("noticeText").textContent'), /stop the clock/);
  assert.equal(view.getBounds().height, 52);
  gate.show({ mode: 'block', reason: null, version: '9.9.9', installing: false, lang: 'es' });
  await sleep(500);
  assert.equal(await gatePage('document.getElementById("block").hidden'), false);
  const c = win.getContentBounds(), b = view.getBounds();
  assert.deepEqual([b.width, b.height], [c.width, c.height]);
  await gatePage('document.getElementById("install").click()');
  await sleep(300);
  assert.equal(clicked, 1);
  assert.equal(await gatePage('document.visibilityState'), 'visible');
  gate.hide();
  await sleep(500);
  assert.equal(await gatePage('document.visibilityState'), 'hidden'); // nothing left over the page
  assert.equal(await page('window.kept'), 42); // the page was never reloaded
  win.destroy();
  server.close();
}

app.on('window-all-closed', () => {});
app.whenReady().then(run).then(() => { console.log('electron smoke: ok'); app.exit(0); }, (e) => { console.error(e); app.exit(1); });
setTimeout(() => { console.error('electron smoke: timeout'); app.exit(1); }, 60000);
