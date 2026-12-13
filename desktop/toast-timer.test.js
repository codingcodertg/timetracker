'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createToastTimer } = require('./toast-timer');

function fakeClock() {
  let t = 0; let id = 0; const timers = new Map();
  return {
    now: () => t,
    setTimeout: (fn, ms) => { timers.set(++id, { fn, at: t + ms }); return id; },
    clearTimeout: (i) => { timers.delete(i); },
    tick(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const [k, v] of timers) if (v.at <= end && (!next || v.at < next[1].at)) next = [k, v];
        if (!next) break;
        timers.delete(next[0]); t = next[1].at; next[1].fn();
      }
      t = end;
    },
  };
}

test('hides by itself after the armed time (8 s with Delete)', () => {
  const c = fakeClock(); let hidden = 0;
  const tm = createToastTimer(() => hidden++, c);
  tm.arm(8000);
  c.tick(7999); assert.strictEqual(hidden, 0);
  c.tick(1); assert.strictEqual(hidden, 1);
});

test('hover pauses, leave resumes with the time left', () => {
  const c = fakeClock(); let hidden = 0;
  const tm = createToastTimer(() => hidden++, c);
  tm.arm(8000);
  c.tick(3000); tm.pause();
  c.tick(60000); assert.strictEqual(hidden, 0);
  tm.resume();
  c.tick(4999); assert.strictEqual(hidden, 0);
  c.tick(1); assert.strictEqual(hidden, 1);
});

test('a hide while hovered (X click) does not block the next toast', () => {
  const c = fakeClock(); let hidden = 0;
  const tm = createToastTimer(() => hidden++, c);
  tm.arm(4000); tm.pause();      // mouse over the card
  tm.reset();                    // X clicked -> window hidden, no mouseleave ever comes
  tm.arm(8000);                  // next screenshot toast
  c.tick(8000); assert.strictEqual(hidden, 1);
});

test('re-arming while hovered still counts down (new toast replaces state)', () => {
  const c = fakeClock(); let hidden = 0;
  const tm = createToastTimer(() => hidden++, c);
  tm.arm(4000); tm.pause();
  tm.arm(8000);
  c.tick(8000); assert.strictEqual(hidden, 1);
});

test('resume near the end still leaves a short grace period', () => {
  const c = fakeClock(); let hidden = 0;
  const tm = createToastTimer(() => hidden++, c, );
  tm.arm(4000); c.tick(3900); tm.pause(); tm.resume();
  c.tick(1999); assert.strictEqual(hidden, 0);
  c.tick(1); assert.strictEqual(hidden, 1);
});

test('after Delete under the cursor, the next screenshot toast still auto-hides', () => {
  const c = fakeClock(); let hidden = 0;
  const tm = createToastTimer(() => hidden++, c);
  tm.arm(8000); tm.pause();      // shot toast, mouse on the Delete button
  tm.arm(10000); tm.pause();     // "Deleting..." repainted under the cursor
  tm.arm(2500); tm.pause();      // "Screenshot deleted" repainted under the cursor
  tm.resume();                   // cursor leaves (poll or mouseleave)
  c.tick(2500); assert.strictEqual(hidden, 1);
  tm.arm(4000);                  // next screenshot toast
  c.tick(4000); assert.strictEqual(hidden, 2);
});

test('toast hidden while still hovered after Delete does not block the next toast', () => {
  const c = fakeClock(); let hidden = 0;
  const tm = createToastTimer(() => hidden++, c);
  tm.arm(2500); tm.pause();      // "Screenshot deleted" with the mouse over it
  tm.reset();                    // window hidden: no mouseleave will ever arrive
  tm.arm(8000);
  c.tick(8000); assert.strictEqual(hidden, 1);
});
