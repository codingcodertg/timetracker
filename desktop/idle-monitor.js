'use strict';
// Idle detection for the desktop tracker — pure logic, no Electron, so it can be
// unit-tested (idle-monitor.test.js). main.js feeds it powerMonitor.getSystemIdleTime()
// every few seconds plus lock/sleep events and on-screen motion, and forwards the
// events it returns to the page on the 'tt:power' channel.
//
// Rules:
//  - No keyboard/mouse input (and no on-screen motion: meetings/video count as
//    working) for idleLimitSec (default 5 min) -> 'idle-start', backdated to the
//    last input. The whole idle stretch is idle time, not just what's past the limit.
//  - Still idle after autoStopSec (default 30 min) -> 'idle-autostop' (once): the
//    page should pause/stop the session so a forgotten timer doesn't accrue hours.
//  - Input again -> 'idle-end' with the idle seconds of that stretch.
//  - Lock/sleep start an idle stretch at the lock instant (if one isn't open yet);
//    unlock/resume does NOT end it by itself — real input does — but a lock that
//    overlaps a synthetic idle stretch never double counts.
//  - A wall clock that goes backwards never produces negative idle.

// Owner decision (2026-12-13): no 5-minute idle deduction. The only rule is the 30-minute
// total-inactivity stop, so by default the idle stretch is only reported once it reaches
// 30 min (backdated to the last input) and 'idle-autostop' follows on the same sample.
// The hub decides who gets it: remote workers listed in AUTOPARO_EMPLOYEE_UIDS
// (deliveries-app src/lib/timetracker/inactividad.ts; for now only the owner). For
// everyone else the hub starts the session without idle limits and ignores these events.
const DEFAULT_IDLE_LIMIT_SEC = 30 * 60;
const DEFAULT_AUTOSTOP_SEC = 30 * 60;

function createIdleMonitor(opts = {}) {
  const now = opts.now || (() => Date.now());
  let idleLimitSec = DEFAULT_IDLE_LIMIT_SEC;
  let autoStopSec = DEFAULT_AUTOSTOP_SEC;
  let idle = false;          // inside an idle stretch?
  let idleSinceMs = 0;       // when that stretch began (last input / lock instant)
  let reason = null;         // 'input' | 'lock'
  let autoStopSent = false;
  let closedIdleSec = 0;     // idle seconds of finished stretches this session
  let lastMotionMs = 0;      // last on-screen motion (counts as activity)
  let lastSampleMs = null;

  function configure(c = {}) {
    const lim = Number(c.idleLimitMin);
    const stop = Number(c.autoStopMin);
    // 0 / missing / invalid -> defaults (the hub setting is "0 = off" for the old
    // in-page limit; idle is still measured here so paid hours stay honest).
    idleLimitSec = Number.isFinite(lim) && lim > 0 ? Math.round(lim * 60) : DEFAULT_IDLE_LIMIT_SEC;
    autoStopSec = Number.isFinite(stop) && stop > 0 ? Math.round(stop * 60) : DEFAULT_AUTOSTOP_SEC;
    if (autoStopSec < idleLimitSec) autoStopSec = idleLimitSec;
  }

  function reset() {
    idle = false; idleSinceMs = 0; reason = null; autoStopSent = false;
    closedIdleSec = 0; lastMotionMs = 0; lastSampleMs = null;
  }

  function openStretch(atMs, why) {
    idle = true; idleSinceMs = atMs; reason = why; autoStopSent = false;
    return { type: 'idle-start', at: atMs, reason: why };
  }

  function closeStretch(atMs) {
    const sec = Math.max(0, Math.round((atMs - idleSinceMs) / 1000));
    closedIdleSec += sec;
    const ev = { type: 'idle-end', at: atMs, idleSeconds: sec, reason };
    idle = false; idleSinceMs = 0; reason = null; autoStopSent = false;
    return ev;
  }

  function maybeAutoStop(t, events) {
    if (idle && !autoStopSent && (t - idleSinceMs) / 1000 >= autoStopSec) {
      autoStopSent = true;
      events.push({ type: 'idle-autostop', at: t, idleSince: idleSinceMs, idleSeconds: Math.round((t - idleSinceMs) / 1000) });
    }
  }

  /** systemIdleSec = powerMonitor.getSystemIdleTime(). Returns the events to forward. */
  function sample(systemIdleSec) {
    const t = now();
    const events = [];
    if (lastSampleMs !== null && t < lastSampleMs) {
      // clock went backwards: don't count anything across the jump
      lastSampleMs = t;
      if (idle && idleSinceMs > t) idleSinceMs = t;
      return events;
    }
    lastSampleMs = t;
    let s = Math.max(0, Number(systemIdleSec) || 0);
    // on-screen motion (meeting, video) counts as activity
    if (lastMotionMs) s = Math.min(s, Math.max(0, (t - lastMotionMs) / 1000));
    const lastInputMs = t - s * 1000;

    if (!idle) {
      if (s >= idleLimitSec) events.push(openStretch(lastInputMs, 'input'));
    } else if (lastInputMs > idleSinceMs + 1000 && s < idleLimitSec) {
      // there was input after the stretch began -> back to work
      events.push(closeStretch(Math.max(idleSinceMs, lastInputMs)));
    }
    maybeAutoStop(t, events);
    return events;
  }

  /** Screen lock or system sleep. */
  function lock(atMs) {
    const at = Number.isFinite(atMs) ? atMs : now();
    if (idle) return []; // already idle (input stopped earlier): keep the earlier start
    return [openStretch(at, 'lock')];
  }

  /** On-screen motion seen (tt:context movement above threshold). */
  function motion(atMs) {
    const at = Number.isFinite(atMs) ? atMs : now();
    if (at > lastMotionMs) lastMotionMs = at;
  }

  /** Idle seconds of this session so far, including an open stretch. */
  function idleSeconds() {
    const open = idle ? Math.max(0, Math.round((now() - idleSinceMs) / 1000)) : 0;
    return closedIdleSec + open;
  }

  function state() {
    return { idle, idleSinceMs: idle ? idleSinceMs : null, reason, idleSeconds: idleSeconds(), idleLimitSec, autoStopSec };
  }

  configure(opts);
  return { configure, reset, sample, lock, motion, idleSeconds, state };
}

module.exports = { createIdleMonitor, DEFAULT_IDLE_LIMIT_SEC, DEFAULT_AUTOSTOP_SEC };
