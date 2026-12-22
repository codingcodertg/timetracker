'use strict';
// Mandatory auto-update: checks, downloads, decides (update-policy.js) and installs.
// Everything from Electron comes in as a parameter so the whole flow is tested
// without opening anything (updater.test.js).
const policy = require('./update-policy');

const EVALUATE_MS = 5000;
const PROBE_TIMEOUT_MS = 4000;
const INSTALLER_GRACE_MS = 2500; // the installer must survive this long before we close
const QUIT_TIMEOUT_MS = 20000;
// Serves the current installer to a signed-in user (deliveries-app /api/download/[app]).
const MANUAL_DOWNLOAD_URL = 'https://rtg-hub.vercel.app/api/download/timetracker';

function createUpdater(d) {
  const { autoUpdater, currentVersion, gate, writes } = d;
  const now = d.now || Date.now;
  const setT = d.setTimeout || setTimeout;
  const clearT = d.clearTimeout || clearTimeout;
  const log = d.log || (() => {});

  let ready = null;          // { version, file } downloaded and checked
  let cleanSince = null;
  let installing = false;
  let heldVersion = null;    // failed in this run: do not insist until the next start
  let dismissed = null;      // manual notice closed by the person
  let lang = null;
  let lastCheckMs = 0;
  let checkTimer = null, evalTimer = null;
  let evaluating = null;

  // --- checks ---
  function check(why) {
    if (installing || !d.isOnline()) return Promise.resolve();
    lastCheckMs = now();
    log('check (' + why + ')');
    return Promise.resolve().then(() => autoUpdater.checkForUpdates()).catch((e) => log('check failed: ' + (e && e.message)));
  }
  function schedule() {
    clearT(checkTimer);
    checkTimer = setT(() => { check('periodic'); schedule(); }, policy.nextCheckDelay());
  }

  function start() {
    const r = policy.attemptsAtStartup(d.readAttempts(), currentVersion);
    d.writeAttempts(r.attempts);
    log('start' + (r.failed ? '; installing ' + r.attempts.version + ' did not work (' + r.attempts.failures + ')' : ''));

    autoUpdater.autoDownload = true;
    // Never on quit: the installer would still be replacing files when the person opens
    // the app again, possibly to start the clock.
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.verifyUpdateCodeSignature = d.verifySignature;
    autoUpdater.logger = { info: (m) => log('updater: ' + m), warn: (m) => log('updater warn: ' + m), error: (m) => log('updater error: ' + m), debug() {} };
    autoUpdater.on('error', (e) => log('error: ' + ((e && e.message) || e)));
    autoUpdater.on('update-available', (i) => log('downloading ' + i.version));
    autoUpdater.on('update-not-available', () => {
      // The release was withdrawn: stop asking for it.
      if (ready && !installing) { ready = null; evaluate(); }
    });
    autoUpdater.on('update-downloaded', (i) => {
      log('downloaded ' + i.version);
      ready = { version: i.version, file: i.downloadedFile };
      evaluate();
    });
    check('start');
    schedule();
  }

  // --- decision ---
  function readPage() {
    let timer;
    const timeout = new Promise((resolve) => { timer = setT(() => resolve(null), PROBE_TIMEOUT_MS); });
    return Promise.race([Promise.resolve().then(() => d.probePage()).catch(() => null), timeout])
      .then((p) => { clearT(timer); if (p && p.lang) lang = p.lang; return p; });
  }
  const isGivenUp = () => !!ready && (heldVersion === ready.version || policy.gaveUp(d.readAttempts(), ready.version));

  async function decideNow() {
    const probe = ready && !d.isTracking() && !isGivenUp() ? await readPage() : null;
    // Read everything else AFTER waiting for the page: a clock may have started meanwhile.
    const r = policy.decide({
      now: now(), readyVersion: ready && ready.version, gaveUp: isGivenUp(), online: d.isOnline(),
      tracking: d.isTracking(), probe, writesInFlight: writes.count, insertFailed: writes.insertFailed, cleanSince,
    });
    cleanSince = r.cleanSince;
    return r;
  }

  function paint(r) {
    const version = ready && ready.version;
    if (r.mode === 'none' || (r.mode === 'manual' && dismissed === version)) { gate.hide(); return; }
    gate.show({ mode: r.mode, reason: r.reason, version, installing, lang: /^es/i.test(lang || d.locale()) ? 'es' : 'en' });
  }

  function evaluate() {
    if (installing) return Promise.resolve();
    if (evaluating) return evaluating;
    clearT(evalTimer);
    evaluating = decideNow()
      .then((r) => { if (!installing) paint(r); })
      .catch((e) => { log('evaluate: ' + e.message); cleanSince = null; gate.hide(); })
      .then(() => {
        evaluating = null;
        if (ready && !installing) evalTimer = setT(evaluate, EVALUATE_MS);
      });
    return evaluating;
  }

  // --- install ---
  // Do not leave an installer waiting behind an app that stays open. It has not
  // touched anything yet: replacing files comes after the app is closed.
  function stopInstaller(child) { try { child.kill(); } catch (e) { log('could not stop the installer: ' + e.message); } }

  function installFailed(version, why, final) {
    installing = false;
    heldVersion = version;
    d.writeAttempts(policy.registerFailure(d.readAttempts(), version, final));
    log('install ' + version + ' failed: ' + why);
    return evaluate();
  }

  async function install() {
    if (installing || !ready) return;
    if (evaluating) await evaluating;
    // Ask again now, not five seconds ago.
    const r = await decideNow();
    if (installing) return;
    if (r.mode !== 'block') { paint(r); return; }
    installing = true;
    clearT(evalTimer);
    const { version, file } = ready;
    // Without the marker on disk a failing installer could loop: do not try.
    const before = d.readAttempts();
    if (!d.writeAttempts(policy.registerAttempt(before, version))) return installFailed(version, 'could not save the attempt', false);
    paint(r);
    log('installing ' + version);
    // Same arguments as electron-updater's quitAndInstall(true, true), but launched here
    // so that the app only closes once the installer is really running. If Windows
    // refuses to run it (Smart App Control), nothing closes.
    let settled = false;
    const fail = (why, final) => { if (settled) return undefined; settled = true; return installFailed(version, why, final); };
    let child;
    try { child = d.spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' }); }
    catch (e) { return fail(e.message, true); }
    child.on('error', (e) => fail(e.message, true));
    child.on('exit', (code) => fail('the installer ended at once (' + code + ')', false));
    child.unref();
    setT(() => {
      if (settled) return;
      settled = true;
      if (d.isTracking()) {
        // A clock started in these two seconds: the update waits, and it is not a failure.
        stopInstaller(child);
        installing = false; cleanSince = null;
        d.writeAttempts(before);
        log('a clock started: ' + version + ' waits');
        evaluate();
        return;
      }
      log('closing to install ' + version);
      d.quit();
      setT(() => {
        if (!installing) return;
        stopInstaller(child);
        installFailed(version, 'the app did not close', false);
      }, QUIT_TIMEOUT_MS);
    }, INSTALLER_GRACE_MS);
  }

  return {
    start,
    check,
    evaluate,
    install,
    /** tt:start / tt:stop. A clock that starts takes the screen down at once. */
    trackingChanged() {
      cleanSince = null;
      if (ready && !installing && d.isTracking()) paint({ mode: isGivenUp() ? 'manual' : 'notice', reason: 'clock' });
    },
    resumed() {
      cleanSince = null;
      if (now() - lastCheckMs < policy.RESUME_MIN_GAP_MS) return;
      setT(() => check('resume'), policy.resumeCheckDelay());
    },
    downloadManually() { d.openExternal(MANUAL_DOWNLOAD_URL); },
    dismiss() { dismissed = ready && ready.version; return evaluate(); },
  };
}

module.exports = { createUpdater, MANUAL_DOWNLOAD_URL };
