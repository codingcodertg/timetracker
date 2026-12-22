'use strict';
// GitHub Actions only (upgrade.ps1): an update feed that offers FILE as VERSION.
const fs = require('node:fs'), http = require('node:http'), { createHash } = require('node:crypto');
const file = fs.readFileSync(process.env.FEED_FILE), version = process.env.FEED_VERSION;
const sha = createHash('sha512').update(file).digest('base64');
const yml = 'version: ' + version + '\nfiles:\n  - url: x.exe\n    sha512: ' + sha + '\n    size: ' + file.length + '\npath: x.exe\nsha512: ' + sha + '\n';
http.createServer((q, r) => {
  if (q.url.startsWith('/latest.yml')) return r.end(yml);
  if (q.url.startsWith('/x.exe') && !q.url.includes('blockmap')) { r.setHeader('content-length', file.length); return r.end(file); }
  r.statusCode = 404; r.end();
}).listen(8123, '127.0.0.1');
