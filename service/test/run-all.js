// SPDX-License-Identifier: GPL-3.0-or-later
//
// Runs every service/test/*.test.js in its own process, one after the other,
// with the harness's own runner (no node:test needed). For Node 12.16.3, the
// TV's service runtime (service/test/node12.sh); works on any newer Node too.
//
// usage: node service/test/run-all.js [name-filter]
'use strict';

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');

const filter = process.argv[2] || '';
const files = fs.readdirSync(__dirname).filter(function (f) { return /\.test\.js$/.test(f) && f.indexOf(filter) >= 0; }).sort();
const env = Object.assign({}, process.env, { SERVICE_TEST_MINI: '1' });
let failed = 0;
const t0 = Date.now();
console.log('# node ' + process.version + ', ' + files.length + ' test files');
for (const f of files) {
  const r = childProcess.spawnSync(process.execPath, [path.join(__dirname, f)], { stdio: 'inherit', env: env, timeout: 300000 });
  if (r.status !== 0) { failed += 1; console.log('# FAILED: ' + f + ' (exit ' + r.status + (r.signal ? ', ' + r.signal : '') + ')'); }
}
console.log('# ' + (files.length - failed) + ' of ' + files.length + ' test files passed in ' + Math.round((Date.now() - t0) / 1000) + ' s on node ' + process.version);
process.exitCode = failed ? 1 : 0;
