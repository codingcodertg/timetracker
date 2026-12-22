'use strict';
// Asks the hosted Time Tracker page whether the clock is stopped and nothing is
// waiting to be sent. The page lives in another repo (deliveries-app) and does not
// know about this, so this reads what it already leaves behind:
//   - localStorage: tt_liveSession_*, tt_resume_*, tt_estado_vivo_* (a session in
//     progress), tt_pending_rows_* and tt_offline_sessions (time not sent yet)
//   - IndexedDB tt_offline/shots (screenshots not sent yet)
//   - the screen: Cronometro.tsx (.timer-big card) and PunchPanel.tsx (clock in/out)
// It only reads. If the page changes and a sign is not recognised the answer is
// 'unknown', which never blocks anybody.
//
// probePage is serialised with toString() and run inside the page: it must not use
// anything from outside its own body.
async function probePage() {
  const DAY = 24 * 60 * 60 * 1000;
  let pending = 0, live = false, lang = null;

  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!/^tt_/.test(key)) continue;
    const raw = localStorage.getItem(key);
    if (key === 'tt_lang') { lang = raw; continue; }
    const isLive = /^tt_(liveSession|resume|estado_vivo)_/.test(key);
    const isQueue = key === 'tt_offline_sessions' || /^tt_pending_rows_/.test(key);
    if (!raw || (!isLive && !isQueue)) continue;
    let v;
    try { v = JSON.parse(raw); } catch (e) { pending++; continue; }
    if (v == null) continue;
    if (isQueue) { pending += Array.isArray(v) ? v.length : Object.keys(v).length; continue; }
    // 'at' is refreshed on every heartbeat; startMs is when the session began. Marks
    // this old are leftovers (another user, a crash), not a clock that is running.
    const stale = Number.isFinite(v.at) ? Date.now() - v.at > DAY
      : Number.isFinite(v.startMs) ? Date.now() - v.startMs > 2 * DAY : false;
    if (!stale) live = true;
  }

  // Never open a database that is not there: that would create it empty, and the
  // page could not store screenshots offline afterwards.
  const dbs = await indexedDB.databases();
  if (dbs.some((d) => d.name === 'tt_offline')) {
    pending += await new Promise((resolve, reject) => {
      const req = indexedDB.open('tt_offline');
      req.onupgradeneeded = () => req.transaction.abort();
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        if (!db.objectStoreNames.contains('shots')) { db.close(); resolve(0); return; }
        const n = db.transaction('shots', 'readonly').objectStore('shots').count();
        n.onsuccess = () => { db.close(); resolve(n.result); };
        n.onerror = () => { db.close(); reject(n.error); };
      };
    });
  }

  let running = live, stopped = false;
  const text = (el) => (el ? el.textContent.trim() : '');
  document.querySelectorAll('.timetracker-module .card').forEach((card) => {
    if (card.querySelector('.timer-big')) {
      if (card.querySelector('.btn-danger, .pill.on')) running = true;
      else if (card.querySelector('.btn-ok')) stopped = true;
      return;
    }
    const title = text(card.querySelector(':scope > .between > h2'));
    if (title === 'You are on the clock' || title === 'Está trabajando') running = true;
    const pill = text(card.querySelector(':scope > .between > .pill.wait'));
    if (pill === 'not clocked in' || pill === 'sin fichar') stopped = true;
  });
  return { clock: running ? 'running' : stopped ? 'stopped' : 'unknown', pending, lang };
}

module.exports = { probePage, PROBE_CODE: '(' + probePage.toString() + ')()' };
