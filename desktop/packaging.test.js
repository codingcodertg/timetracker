'use strict';
// The packaged app only has what build.files lists: a forgotten file is a crash at start.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('./package.json');

test('every local file the app uses is packaged', () => {
  const js = build.files.filter((f) => f.endsWith('.js'));
  for (const f of build.files.filter((x) => !x.includes('*'))) assert.ok(fs.existsSync(path.join(__dirname, f)), f);
  for (const f of js) {
    const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
    for (const [, r] of src.matchAll(/require\('\.\/([\w-]+)'\)/g)) assert.ok(build.files.includes(r + '.js'), f + ' -> ' + r);
    for (const [, r] of src.matchAll(/__dirname, '([\w.-]+)'/g)) assert.ok(build.files.includes(r), f + ' -> ' + r);
  }
});

test('updates are checked against our certificate, not against the trust of each PC', () => {
  // publisherName is what turns the check on; update-signature.js is what decides.
  assert.deepEqual(build.win.publisherName, ['RTG Hub (Rodriguez Floor Coverings)']);
  assert.notEqual(build.win.verifyUpdateCodeSignature, false);
  assert.match(fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8'), /verifySignature: verifyUpdateSignature/);
});

test('merging to main does not publish a release by itself', () => {
  const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8');
  assert.doesNotMatch(yml, /^\s*push:/m);
  assert.doesNotMatch(yml, /--publish always/);
});
