'use strict';
// Follows the page's uploads (anything that is not a read), fed by Electron's
// webRequest. Pure logic, tested with `node --test`.
function createWriteWatch() {
  const inFlight = new Set();
  let insertFailed = false;
  const isWrite = (d) => !/^(GET|HEAD|OPTIONS)$/i.test(d.method || '');
  // Creating a session row. While it fails, the page keeps counting in memory and
  // retries; only a later success (or a page load) proves nothing is left there.
  const isSessionInsert = (d) => /^POST$/i.test(d.method || '') && /\/rest\/v1\/sessions(\?|$)/.test(d.url || '');
  function end(d, ok) {
    if (!isWrite(d)) return;
    inFlight.delete(d.id);
    if (isSessionInsert(d)) insertFailed = !ok;
  }
  return {
    started(d) { if (isWrite(d)) inFlight.add(d.id); },
    completed(d) { end(d, d.statusCode >= 200 && d.statusCode < 300); },
    failed(d) { end(d, false); },
    /** The page was loaded again: whatever it held in memory is gone. */
    pageLoaded() { insertFailed = false; },
    get count() { return inFlight.size; },
    get insertFailed() { return insertFailed; },
  };
}
module.exports = { createWriteWatch };
