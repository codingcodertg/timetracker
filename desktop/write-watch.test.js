'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createWriteWatch } = require('./write-watch');
const URL_S = 'https://x.supabase.co/rest/v1/sessions?select=*';

test('counts uploads until they end, ignores reads', () => {
  const w = createWriteWatch();
  w.started({ id: 1, method: 'GET', url: URL_S });
  w.started({ id: 2, method: 'PATCH', url: URL_S });
  w.started({ id: 3, method: 'POST', url: 'https://x.supabase.co/storage/v1/object/screenshots/a.jpg' });
  assert.equal(w.count, 2);
  w.completed({ id: 2, method: 'PATCH', url: URL_S, statusCode: 204 });
  w.failed({ id: 3, method: 'POST', url: 'https://x.supabase.co/storage/v1/object/screenshots/a.jpg' });
  assert.equal(w.count, 0);
  assert.equal(w.insertFailed, false);
});

test('a session row that could not be created stays pending until one is, or the page loads', () => {
  const w = createWriteWatch();
  const post = { method: 'POST', url: URL_S };
  w.started({ id: 1, ...post }); w.failed({ id: 1, ...post });
  assert.equal(w.insertFailed, true);
  w.started({ id: 2, method: 'PATCH', url: URL_S }); w.completed({ id: 2, method: 'PATCH', url: URL_S, statusCode: 204 });
  assert.equal(w.insertFailed, true);
  w.completed({ id: 3, ...post, statusCode: 201 });
  assert.equal(w.insertFailed, false);
  w.completed({ id: 4, ...post, statusCode: 401 });
  assert.equal(w.insertFailed, true);
  w.pageLoaded();
  assert.equal(w.insertFailed, false);
});
