'use strict';
// Auto-hide timer for the floating toast. Pure logic (no Electron) so it can be
// tested with `node --test`.
//
// - arm(ms): (re)start the countdown for a freshly painted toast.
// - pause(): mouse entered the card — stop counting, remember what is left.
// - resume(): mouse left — continue with what was left (at least minResumeMs).
// - reset(): the toast was hidden — forget any hover state, so a stale
//   "hovered" flag can never block the next toast's timer.
function createToastTimer(onHide, opts = {}) {
  const setT = opts.setTimeout || setTimeout;
  const clearT = opts.clearTimeout || clearTimeout;
  const now = opts.now || Date.now;
  const minResumeMs = opts.minResumeMs ?? 2000;
  let timer = null;
  let deadline = 0;
  let remaining = 0;
  let paused = false;

  function stop() { if (timer) clearT(timer); timer = null; }
  function start(ms) {
    stop();
    remaining = ms;
    deadline = now() + ms;
    timer = setT(() => { timer = null; paused = false; onHide(); }, ms);
  }
  return {
    arm(ms) { paused = false; start(ms); },
    pause() {
      if (paused) return;
      paused = true;
      if (timer) remaining = Math.max(0, deadline - now());
      stop();
    },
    resume() {
      if (!paused) return;
      paused = false;
      start(Math.max(remaining, minResumeMs));
    },
    reset() { paused = false; stop(); },
    get paused() { return paused; },
    get pending() { return timer !== null; },
  };
}

module.exports = { createToastTimer };
