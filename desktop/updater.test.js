'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createUpdater, MANUAL_DOWNLOAD_URL } = require('./updater');
const { CLEAN_MS } = require('./update-policy');

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

// The whole flow with a fake Electron and a fake clock.
function setup(over = {}) {
  let t = 1_800_000_000_000, n = 0;
  const timers = new Map();
  const w = {
    page: { clock: 'stopped', pending: 0, lang: 'es' }, online: true, tracking: false,
    writes: { count: 0, insertFailed: false }, attempts: null, canSave: true,
    screen: null, spawned: [], quits: 0, checks: 0, opened: [], spawnError: null, ...over,
  };
  const au = new EventEmitter();
  au.checkForUpdates = async () => { w.checks++; if (w.checkFails) throw new Error('net::ERR'); };
  w.au = au;
  w.up = createUpdater({
    autoUpdater: au, currentVersion: '0.0.52', writes: w.writes,
    gate: { show: (s) => { w.screen = s; }, hide: () => { w.screen = null; } },
    now: () => t,
    setTimeout: (fn, ms) => { timers.set(++n, { fn, at: t + ms }); return n; },
    clearTimeout: (id) => timers.delete(id),
    readAttempts: () => w.attempts,
    writeAttempts: (a) => { if (!w.canSave) return false; w.attempts = a; return true; },
    isOnline: () => w.online, isTracking: () => w.tracking,
    probePage: () => (typeof w.page === 'function' ? w.page() : w.page),
    locale: () => 'en-US',
    quit: () => { w.quits++; },
    openExternal: (u) => w.opened.push(u),
    spawn: (file, args) => {
      if (w.spawnError) throw new Error(w.spawnError);
      const c = new EventEmitter(); c.unref = () => {}; c.kill = () => { w.killed = (w.killed || 0) + 1; };
      w.child = c; w.spawned.push([file, args]); return c;
    },
  });
  w.wait = async (ms) => {
    const end = t + ms;
    for (;;) {
      await flush();
      const next = [...timers].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]); t = Math.max(t, next[1].at); next[1].fn();
    }
    t = end; await flush();
  };
  w.download = async (version = '0.0.53') => { au.emit('update-downloaded', { version, downloadedFile: 'C:/cache/' + version + '.exe' }); await flush(); };
  w.toBlock = async () => { w.up.start(); await w.download(); await w.wait(CLEAN_MS + 6000); assert.equal(w.screen?.mode, 'block'); };
  return w;
}

test('stopped and sent: notice first, required screen after a quiet minute, then installs and closes', async () => {
  const w = setup();
  w.up.start();
  assert.equal(w.au.autoInstallOnAppQuit, false);
  await w.download();
  assert.equal(w.screen.mode, 'notice');
  await w.wait(CLEAN_MS - 10000);
  assert.equal(w.screen.mode, 'notice');
  await w.wait(16000);
  assert.deepEqual([w.screen.mode, w.screen.version, w.screen.lang], ['block', '0.0.53', 'es']);
  await w.up.install();
  assert.deepEqual(w.spawned, [['C:/cache/0.0.53.exe', ['--updated', '/S', '--force-run']]]);
  assert.equal(w.attempts.inProgress, true); // on disk before closing
  assert.equal(w.quits, 0);
  await w.wait(3000);
  assert.equal(w.quits, 1);
});

test('clock running for hours: only the notice, and install does nothing', async () => {
  const w = setup({ tracking: true });
  w.up.start(); await w.download();
  for (let i = 0; i < 8; i++) { await w.wait(3600000); assert.deepEqual([w.screen.mode, w.screen.reason], ['notice', 'clock']); }
  await w.up.install(); // e.g. the hosted page's own button
  assert.equal(w.spawned.length, 0);
  assert.equal(w.quits, 0);
});

test('a clock that starts takes the required screen down at once', async () => {
  const w = setup(); await w.toBlock();
  w.tracking = true; w.up.trackingChanged();
  assert.equal(w.screen.mode, 'notice');
  await w.up.install();
  assert.equal(w.spawned.length, 0);
});

test('a clock that starts between the last check and the click, or while the page answers, is respected', async () => {
  const w = setup(); await w.toBlock();
  w.page = { clock: 'running', pending: 0 };
  await w.up.install();
  assert.equal(w.spawned.length, 0);
  const x = setup(); await x.toBlock();
  x.page = async () => { x.tracking = true; return { clock: 'stopped', pending: 0 }; };
  await x.up.install();
  assert.equal(x.spawned.length, 0);
});

test('stopping starts the quiet minute again; unsent data and uploads keep it waiting', async () => {
  const w = setup({ tracking: true });
  w.up.start(); await w.download(); await w.wait(600000);
  w.tracking = false; w.writes.count = 1; w.up.trackingChanged();
  await w.wait(120000);
  assert.deepEqual([w.screen.mode, w.screen.reason], ['notice', 'sending']);
  w.writes.count = 0; w.page = { clock: 'stopped', pending: 2 };
  await w.wait(120000);
  assert.equal(w.screen.mode, 'notice');
  w.page = { clock: 'stopped', pending: 0 }; w.writes.insertFailed = true;
  await w.wait(120000);
  assert.equal(w.screen.mode, 'notice');
  w.writes.insertFailed = false;
  await w.wait(40000);
  assert.equal(w.screen.mode, 'notice');
  await w.wait(40000);
  assert.equal(w.screen.mode, 'block');
});

test('page that never answers, throws or is not recognised never blocks', async () => {
  for (const page of [() => new Promise(() => {}), () => { throw new Error('gone'); }, null, { clock: 'unknown', pending: 0 }]) {
    const w = setup({ page }); w.up.start(); await w.download(); await w.wait(600000);
    assert.equal(w.screen.mode, 'notice');
    await Promise.all([w.up.install(), w.wait(20000)]);
    assert.equal(w.spawned.length, 0);
  }
});

test('offline: nothing is shown and nothing is installed; it comes back with the network', async () => {
  const w = setup(); await w.toBlock();
  w.online = false; await w.wait(6000);
  assert.equal(w.screen, null);
  await w.up.install();
  assert.equal(w.spawned.length, 0);
  w.online = true; await w.wait(CLEAN_MS + 12000);
  assert.equal(w.screen.mode, 'block');
});

test('failed check, failed download or refused signature: nothing is shown', async () => {
  const w = setup({ checkFails: true });
  w.up.start(); w.au.emit('error', new Error('not signed by the application owner')); await w.wait(600000);
  assert.equal(w.screen, null);
});

for (const [name, fail] of [
  ['throws', (w) => { w.spawnError = 'spawn UNKNOWN'; }],
  ['reports an error', (w) => { w.later = () => w.child.emit('error', new Error('spawn EACCES')); }],
  ['dies at once', (w) => { w.later = () => w.child.emit('exit', 1); }],
]) test('Windows blocks the installer (' + name + '): the app stays open, no loop, manual download', async () => {
  const w = setup(); await w.toBlock(); fail(w);
  await w.up.install(); w.later?.(); await w.wait(600000);
  assert.equal(w.quits, 0);
  assert.equal(w.screen.mode, 'manual');
  await w.up.install();
  assert.ok(w.spawned.length <= 1);
  w.up.downloadManually();
  assert.deepEqual(w.opened, [MANUAL_DOWNLOAD_URL]);
  await w.up.dismiss(); await w.wait(600000);
  assert.equal(w.screen, null);
  await w.download('0.0.54'); await w.wait(CLEAN_MS + 6000);
  assert.deepEqual([w.screen.mode, w.screen.version], ['block', '0.0.54']);
});

test('installer that fails after closing: two attempts across restarts, then never blocks again', async () => {
  let attempts = null;
  for (const want of ['block', 'block', 'manual', 'manual']) {
    const w = setup({ attempts });
    w.up.start(); await w.download(); await w.wait(CLEAN_MS + 6000);
    assert.equal(w.screen.mode, want);
    await w.up.install(); await w.wait(3000);
    attempts = w.attempts;
  }
});

test('if the attempt cannot be saved it does not install (it could loop)', async () => {
  const w = setup(); await w.toBlock(); w.canSave = false;
  await w.up.install(); await w.wait(6000);
  assert.equal(w.spawned.length, 0);
  assert.equal(w.screen.mode, 'manual');
});

test('two clicks launch one installer', async () => {
  const w = setup(); await w.toBlock();
  await Promise.all([w.up.install(), w.up.install()]);
  assert.equal(w.spawned.length, 1);
});

test('if the app does not close, the person gets it back', async () => {
  const w = setup(); await w.toBlock();
  await w.up.install(); await w.wait(30000);
  assert.equal(w.quits, 1);
  assert.equal(w.killed, 1); // no installer left waiting behind an open app
  assert.equal(w.screen.mode, 'manual');
});

test('a clock that starts after the click: the installer is stopped, nothing closes, no failure counted', async () => {
  const w = setup(); await w.toBlock();
  await w.up.install();
  w.tracking = true; w.up.trackingChanged();
  await w.wait(60000);
  assert.deepEqual([w.quits, w.killed, w.screen.mode, w.screen.reason], [0, 1, 'notice', 'clock']);
  assert.equal(w.attempts.inProgress, false);
  w.tracking = false; w.up.trackingChanged(); await w.wait(CLEAN_MS + 12000);
  assert.equal(w.screen.mode, 'block');
});

test('a withdrawn release stops being required', async () => {
  const w = setup(); await w.toBlock();
  w.au.emit('update-not-available', {}); await flush();
  assert.equal(w.screen, null);
});

test('checks at start, every few hours, and after waking up; not offline', async () => {
  const w = setup();
  w.up.start(); await flush();
  assert.equal(w.checks, 1);
  await w.wait(24 * 3600000);
  assert.ok(w.checks >= 6 && w.checks <= 7, String(w.checks));
  const x = setup();
  x.up.start(); await x.wait(20 * 60000);
  x.up.resumed(); await x.wait(125000);
  assert.equal(x.checks, 2);
  x.up.resumed(); await x.wait(125000); // just checked
  assert.equal(x.checks, 2);
  x.online = false; await x.wait(24 * 3600000);
  assert.equal(x.checks, 2);
});
