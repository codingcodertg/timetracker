'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createIdleMonitor } = require('./idle-monitor');

function clock(start = 1_000_000) { let t = start; return { now: () => t, adv: (s) => { t += s * 1000; }, set: (v) => { t = v; } }; }
const MIN = 60;

test('no event while input keeps coming', () => {
  const c = clock(); const m = createIdleMonitor({ now: c.now, idleLimitMin: 5 });
  for (let i = 0; i < 100; i++) { c.adv(5); assert.deepEqual(m.sample(3), []); }
  assert.equal(m.idleSeconds(), 0);
});

test('idle-start at 5 min, backdated to last input, emitted once', () => {
  const c = clock(); const m = createIdleMonitor({ now: c.now, idleLimitMin: 5 });
  const lastInput = c.now();
  c.adv(4 * MIN + 55); assert.deepEqual(m.sample(4 * MIN + 55), []);
  c.adv(5); const ev = m.sample(5 * MIN);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].type, 'idle-start');
  assert.equal(ev[0].at, lastInput);
  c.adv(5); assert.deepEqual(m.sample(5 * MIN + 5), []);
  assert.equal(m.idleSeconds(), 5 * MIN + 5);
});

test('resume on input: idle-end with the whole stretch, counted once', () => {
  const c = clock(); const m = createIdleMonitor({ now: c.now, idleLimitMin: 5 });
  const t0 = c.now();
  c.adv(10 * MIN); m.sample(10 * MIN);
  c.adv(5); const ev = m.sample(2); // input 2 s ago
  assert.equal(ev.length, 1);
  assert.equal(ev[0].type, 'idle-end');
  assert.equal(ev[0].idleSeconds, 10 * MIN + 3);
  assert.equal(ev[0].at, t0 + (10 * MIN + 3) * 1000);
  c.adv(60); assert.deepEqual(m.sample(1), []);
  assert.equal(m.idleSeconds(), 10 * MIN + 3);
});

test('auto-stop at 30 min, only once', () => {
  const c = clock(); const m = createIdleMonitor({ now: c.now, idleLimitMin: 5 });
  c.adv(5 * MIN); m.sample(5 * MIN);
  c.adv(24 * MIN); assert.deepEqual(m.sample(29 * MIN), []);
  c.adv(MIN); const ev = m.sample(30 * MIN);
  assert.deepEqual(ev.map((e) => e.type), ['idle-autostop']);
  assert.equal(ev[0].idleSeconds, 30 * MIN);
  c.adv(10 * MIN); assert.deepEqual(m.sample(40 * MIN), []);
});

test('overnight forgotten session: 3.2 h idle all counted, auto-stop fires', () => {
  const c = clock(); const m = createIdleMonitor({ now: c.now, idleLimitMin: 5 });
  const types = [];
  for (let s = 5; s <= 3.2 * 3600; s += 5) { c.adv(5); types.push(...m.sample(s).map((e) => e.type)); }
  assert.deepEqual(types, ['idle-start', 'idle-autostop']);
  assert.ok(m.idleSeconds() >= 3.2 * 3600 - 5);
});

test('custom thresholds from settings; 0 falls back to defaults', () => {
  const c = clock(); const m = createIdleMonitor({ now: c.now, idleLimitMin: 2, autoStopMin: 10 });
  c.adv(2 * MIN); assert.equal(m.sample(2 * MIN)[0].type, 'idle-start');
  c.adv(8 * MIN); assert.equal(m.sample(10 * MIN)[0].type, 'idle-autostop');
  m.configure({ idleLimitMin: 0, autoStopMin: 0 });
  assert.equal(m.state().idleLimitSec, 1800); // owner 2026-12-13: no 5-min stage by default
  assert.equal(m.state().autoStopSec, 1800);
});

test('screen motion (meeting/video) keeps it from going idle', () => {
  const c = clock(); const m = createIdleMonitor({ now: c.now, idleLimitMin: 5 });
  for (let i = 0; i < 120; i++) { c.adv(5); m.motion(c.now()); assert.deepEqual(m.sample((i + 1) * 5), []); }
  // motion stops -> idle after 5 more minutes, backdated to the last motion
  const lastMotion = c.now();
  c.adv(5 * MIN); const ev = m.sample(600 + 5 * MIN);
  assert.equal(ev[0].type, 'idle-start');
  assert.equal(ev[0].at, lastMotion);
});

test('lock opens a stretch at the lock instant; input after unlock closes it', () => {
  const c = clock(); const m = createIdleMonitor({ now: c.now, idleLimitMin: 5 });
  c.adv(30); const lockAt = c.now();
  const ev = m.lock(lockAt);
  assert.equal(ev[0].type, 'idle-start'); assert.equal(ev[0].reason, 'lock');
  c.adv(2 * MIN); assert.deepEqual(m.sample(2 * MIN), []); // still idle, no input
  c.adv(5); const end = m.sample(1);
  assert.equal(end[0].type, 'idle-end');
  assert.equal(end[0].idleSeconds, 2 * MIN + 4);
});

test('lock during an input-idle stretch does not restart or double count it', () => {
  const c = clock(); const m = createIdleMonitor({ now: c.now, idleLimitMin: 5 });
  const t0 = c.now();
  c.adv(6 * MIN); m.sample(6 * MIN);
  assert.deepEqual(m.lock(c.now()), []);
  c.adv(4 * MIN); const end = m.sample(0);
  assert.equal(end[0].idleSeconds, 10 * MIN);
  assert.equal(m.idleSeconds(), 10 * MIN);
  assert.equal(end[0].at - t0, 10 * MIN * 1000);
});

test('clock going backwards never yields negative idle', () => {
  const c = clock(); const m = createIdleMonitor({ now: c.now, idleLimitMin: 5 });
  c.adv(6 * MIN); m.sample(6 * MIN);
  c.set(c.now() - 3600 * 1000); assert.deepEqual(m.sample(6 * MIN + 5), []);
  assert.ok(m.idleSeconds() >= 0);
  c.adv(5); const ev = m.sample(0);
  assert.equal(ev[0].type, 'idle-end');
  assert.ok(ev[0].idleSeconds >= 0);
});

test('reset clears everything for a new session', () => {
  const c = clock(); const m = createIdleMonitor({ now: c.now, idleLimitMin: 5 });
  c.adv(6 * MIN); m.sample(6 * MIN);
  m.reset();
  assert.equal(m.idleSeconds(), 0);
  assert.equal(m.state().idle, false);
});

test('default (owner 2026-12-13): nothing before 30 min; at 30 min idle-start backdated + idle-autostop together', () => {
  const c = clock(); const m = createIdleMonitor({ now: c.now });
  c.adv(29 * MIN); assert.deepEqual(m.sample(29 * MIN), []);
  const t0 = 1_000_000;
  c.adv(1 * MIN);
  const ev = m.sample(30 * MIN);
  assert.equal(ev[0].type, 'idle-start'); assert.equal(ev[0].at, t0);
  assert.equal(ev[1].type, 'idle-autostop'); assert.equal(ev[1].idleSince, t0);
});
