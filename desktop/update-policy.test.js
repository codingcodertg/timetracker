'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('./update-policy');

const T0 = 1_800_000_000_000;
// Everything stopped, sent and quiet for long enough: the only situation that blocks.
const ok = (over = {}) => ({
  now: T0, readyVersion: '0.0.53', gaveUp: false, online: true, tracking: false,
  probe: { clock: 'stopped', pending: 0 }, writesInFlight: 0, insertFailed: false,
  cleanSince: T0 - p.CLEAN_MS, ...over,
});
const mode = (over) => { const r = p.decide(ok(over)); return r.mode + (r.reason ? ':' + r.reason : ''); };

test('blocks only when stopped, sent and quiet for a minute', () => assert.equal(mode(), 'block'));

const safe = [
  ['nothing downloaded', { readyVersion: null }, 'none'],
  ['clock running (tt:start), also on break or lunch', { tracking: true }, 'notice:clock'],
  ['clock running according to the page', { probe: { clock: 'running', pending: 0 } }, 'notice:clock'],
  ['page did not answer', { probe: null }, 'notice:unknown'],
  ['page not recognised', { probe: { clock: 'unknown', pending: 0 } }, 'notice:unknown'],
  ['page answered garbage', { probe: {} }, 'notice:unknown'],
  ['unsent time or screenshots', { probe: { clock: 'stopped', pending: 1 } }, 'notice:sending'],
  ['pending count missing', { probe: { clock: 'stopped' } }, 'notice:sending'],
  ['upload in flight', { writesInFlight: 1 }, 'notice:sending'],
  ['session row could not be created', { insertFailed: true }, 'notice:sending'],
  ['only just stopped', { cleanSince: null }, 'notice:sending'],
  ['quiet for 59 s', { cleanSince: T0 - p.CLEAN_MS + 1000 }, 'notice:sending'],
  ['system clock moved back', { cleanSince: T0 + 5000 }, 'notice:sending'],
  ['offline', { online: false }, 'none:offline'],
  ['offline with the clock running', { online: false, tracking: true }, 'none:offline'],
  ['the installer already failed here', { gaveUp: true }, 'manual'],
  ['given up and offline', { gaveUp: true, online: false }, 'manual'],
];
for (const [name, over, want] of safe) test('does not block: ' + name, () => assert.equal(mode(over), want));

test('any doubt restarts the quiet minute', () => {
  for (const over of [{ tracking: true }, { probe: null }, { online: false }, { writesInFlight: 2 }]) {
    assert.equal(p.decide(ok(over)).cleanSince, null);
  }
  assert.equal(p.decide(ok({ cleanSince: null })).cleanSince, T0);
});

test('attempts: two failed restarts and the version is given up; a newer one is offered again', () => {
  let a = p.registerAttempt(null, '0.0.53');
  assert.equal(p.gaveUp(a, '0.0.53'), false);
  let r = p.attemptsAtStartup(a, '0.0.52');
  assert.equal(r.failed, true);
  assert.equal(p.gaveUp(r.attempts, '0.0.53'), false);
  // starting again without a new attempt does not count twice
  assert.deepEqual(p.attemptsAtStartup(r.attempts, '0.0.52'), { attempts: r.attempts, failed: false });
  r = p.attemptsAtStartup(p.registerAttempt(r.attempts, '0.0.53'), '0.0.52');
  assert.equal(p.gaveUp(r.attempts, '0.0.53'), true);
  assert.equal(p.gaveUp(r.attempts, '0.0.54'), false);
  assert.equal(p.registerAttempt(r.attempts, '0.0.54').failures, 0);
});

test('attempts: a successful update clears the counter', () => {
  const r = p.attemptsAtStartup(p.registerAttempt(null, '0.0.53'), '0.0.53');
  assert.deepEqual(r, { attempts: { version: null, failures: 0, inProgress: false }, failed: false });
});

test('attempts: Windows refusing the installer gives up at once; broken files are ignored', () => {
  assert.equal(p.gaveUp(p.registerFailure(null, '0.0.53', true), '0.0.53'), true);
  assert.equal(p.gaveUp(p.registerFailure(null, '0.0.53', false), '0.0.53'), false);
  for (const bad of [null, 'x', 3, {}, { version: 5 }]) assert.equal(p.attemptsAtStartup(bad, '0.0.52').failed, false);
});

test('checks: every 3.5-4.5 h, and 30-120 s after waking up', () => {
  const h = 3600000;
  assert.equal(p.nextCheckDelay(() => 0), 3.5 * h);
  assert.equal(p.nextCheckDelay(() => 1), 4.5 * h);
  assert.equal(p.resumeCheckDelay(() => 0), 30000);
  assert.equal(p.resumeCheckDelay(() => 1), 120000);
});

test('versions compare by number', () => {
  assert.equal(p.olderThan('0.0.9', '0.0.10'), true);
  assert.equal(p.olderThan('0.0.52', '0.0.52'), false);
  assert.equal(p.olderThan('0.1.0', '0.0.99'), false);
});
