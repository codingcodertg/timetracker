'use strict';
// When may the desktop app force an update? Pure logic (no Electron), tested with
// `node --test`. Payroll depends on the hours this app records, so every doubt
// resolves to "do not block": an update can always wait, lost time cannot be redone.

// Everything must have been stopped AND sent for this long before the app blocks.
// The page tells us the clock stopped before its last write goes out, and that
// write is retried a few times (then queued) — this covers the gaps in between.
const CLEAN_MS = 60 * 1000;
const MAX_FAILURES = 2;

const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;
const CHECK_JITTER_MS = 30 * 60 * 1000;
const RESUME_MIN_GAP_MS = 15 * 60 * 1000;

/** Next periodic check: 4 h +/- 30 min, so the whole company does not ask at once. */
function nextCheckDelay(random = Math.random) {
  return Math.round(CHECK_EVERY_MS + (random() * 2 - 1) * CHECK_JITTER_MS);
}
/** After waking up: 30-120 s, once the network has had time to come back. */
function resumeCheckDelay(random = Math.random) {
  return Math.round(30 * 1000 + random() * 90 * 1000);
}

function olderThan(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x < y;
  }
  return false;
}

/**
 * Why the app is not safe to restart, or null when it is.
 * s.tracking        main process: a session is open (tt:start without tt:stop; covers breaks)
 * s.probe           page-probe.js result, or null if the page did not answer
 * s.writesInFlight  uploads the page has started and not finished
 * s.insertFailed    creating a session row failed: the page may be counting time that
 *                   exists only in its memory
 */
function busyReason(s) {
  if (s.tracking) return 'clock';
  const p = s.probe;
  if (p && p.clock === 'running') return 'clock';
  if (!p || p.clock !== 'stopped') return 'unknown';
  if (p.pending !== 0) return 'sending'; // also when it is not a number
  if (s.writesInFlight !== 0 || s.insertFailed) return 'sending';
  return null;
}

/**
 * @returns {{ mode: 'none'|'notice'|'block'|'manual', reason: string|null, cleanSince: number|null }}
 * none: show nothing; notice: small fixed notice; block: the required-update screen;
 * manual: this version could not be installed here — work goes on, offer the download.
 */
function decide(s) {
  if (!s.readyVersion) return { mode: 'none', reason: null, cleanSince: null };
  if (s.gaveUp) return { mode: 'manual', reason: null, cleanSince: null };
  if (!s.online) return { mode: 'none', reason: 'offline', cleanSince: null };
  const busy = busyReason(s);
  if (busy) return { mode: 'notice', reason: busy, cleanSince: null };
  // A clock set back would otherwise leave cleanSince in the future.
  const cleanSince = s.cleanSince != null && s.cleanSince <= s.now ? s.cleanSince : s.now;
  if (s.now - cleanSince < CLEAN_MS) return { mode: 'notice', reason: 'sending', cleanSince };
  return { mode: 'block', reason: null, cleanSince };
}

// --- install attempts (restart-loop guard), same idea as iFloor's intentos-actualizacion.js ---
// The attempt is written to disk BEFORE closing. If the next start still runs an
// older version, that attempt failed. After MAX_FAILURES the version is given up.
const noAttempt = () => ({ version: null, failures: 0, inProgress: false });

function normalize(a) {
  if (!a || typeof a !== 'object' || typeof a.version !== 'string') return noAttempt();
  return {
    version: a.version,
    failures: Number.isFinite(a.failures) && a.failures > 0 ? a.failures : 0,
    inProgress: a.inProgress === true,
  };
}
function attemptsAtStartup(stored, currentVersion) {
  const a = normalize(stored);
  if (!a.version || !olderThan(currentVersion, a.version)) return { attempts: noAttempt(), failed: false };
  if (!a.inProgress) return { attempts: a, failed: false };
  return { attempts: { ...a, failures: a.failures + 1, inProgress: false }, failed: true };
}
function gaveUp(stored, version) {
  const a = normalize(stored);
  return a.version === version && a.failures >= MAX_FAILURES;
}
function registerAttempt(stored, version) {
  const a = normalize(stored);
  return { version, failures: a.version === version ? a.failures : 0, inProgress: true };
}
/** The installer did not start or died at once. final: Windows refused to run it, retrying is useless. */
function registerFailure(stored, version, final) {
  const a = normalize(stored);
  const failures = (a.version === version ? a.failures : 0) + 1;
  return { version, failures: final ? Math.max(failures, MAX_FAILURES) : failures, inProgress: false };
}

module.exports = {
  CLEAN_MS, MAX_FAILURES, RESUME_MIN_GAP_MS, nextCheckDelay, resumeCheckDelay, olderThan,
  busyReason, decide, attemptsAtStartup, gaveUp, registerAttempt, registerFailure,
};
