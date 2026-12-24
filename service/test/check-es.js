// SPDX-License-Identifier: GPL-3.0-or-later
//
// Language-level check of the service for Node 12.16.3 (the TV's service
// runtime):
//   - every .js under service/ parses as ES2019 (acorn, ecmaVersion 2019);
//   - the repo's own rules (tools/check-compat.js: no ?. or ??);
//   - in the service sources (main.js, cli.js, lib/), no APIs newer than
//     Node 12, and no process.exit() outside cli.js (on the TV the service
//     shares its process with others).
// acorn is tools/vendor/acorn/acorn.js (6.0.5), or ACORN=<path to acorn.js>.
//
// usage: node service/test/check-es.js        -> exit 1 on a problem
'use strict';

const fs = require('fs');
const path = require('path');

const svc = path.resolve(__dirname, '..');
const repo = path.resolve(svc, '..');
const candidates = [process.env.ACORN, path.join(repo, 'tools', 'vendor', 'acorn', 'acorn.js')].filter(Boolean);
const acornPath = candidates.filter(function (p) { return fs.existsSync(p); })[0];
if (!acornPath) { console.error('check-es: acorn not found; set ACORN=<path to acorn.js>'); process.exit(2); }
const acorn = require(acornPath);
const { checkJs } = require(path.join(repo, 'tools', 'check-compat.js'));

function walk(dir, out) {
  for (const f of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else if (/\.js$/.test(f)) out.push(p);
  }
  return out;
}

// Newer than Node 12.16.3 (or not there at all).
const NEWER = [
  [/\?\.|\?\?/, 'optional chaining / nullish coalescing'],
  [/\bPromise\.(allSettled|any)\b/, 'Promise.allSettled/any (kept out of the service; any is Node 15)'],
  [/\.replaceAll\(/, 'String.prototype.replaceAll (Node 15)'],
  [/\.at\(-?\d/, 'Array.prototype.at (Node 16.6)'],
  [/\.findLast(Index)?\(/, 'findLast (Node 18)'],
  [/\bObject\.hasOwn\(/, 'Object.hasOwn (Node 16.9)'],
  [/\bstructuredClone\b|\bAbortController\b/, 'structuredClone/AbortController (Node 15+)'],
  [/\bfs\.promises\b|require\(['"]fs\/promises['"]\)/, 'fs.promises (experimental in Node 12)'],
  [/\bfs\.rmSync\b|\bfs\.rm\(/, 'fs.rm (Node 14.14)'],
  [/require\(['"]node:/, 'node: scheme (Node 14.18/16)'],
  [/\bcrypto\.randomUUID\b/, 'crypto.randomUUID (Node 14.17)'],
  [/\bimport\s*\(|^\s*import\s|^\s*export\s/, 'ES modules (the service is CommonJS)']
];

let bad = 0;
let n = 0;
const files = walk(svc, []);
for (const file of files) {
  const rel = path.relative(repo, file);
  const src = fs.readFileSync(file, 'utf8');
  n += 1;
  try {
    acorn.parse(src, { ecmaVersion: 2019, sourceType: 'script', allowHashBang: true });
  } catch (e) {
    bad += 1;
    console.log(rel + ': not ES2019: ' + e.message);
    continue;
  }
  for (const i of checkJs(src)) { bad += 1; console.log(rel + ':' + i.line + ': ' + i.msg); }
  const isTest = file.indexOf(path.join(svc, 'test') + path.sep) === 0;
  if (isTest) continue;   // tests may probe for newer APIs (node:test, fs.rmSync) and fall back; they run on Node 12 too
  const lines = src.split('\n');
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k];
    if (/^\s*\/\//.test(line)) continue;
    const code = line.replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/\/\/.*$/, '');
    for (const pair of NEWER) if (pair[0].test(code)) { bad += 1; console.log(rel + ':' + (k + 1) + ': ' + pair[1]); }
    if (/\bprocess\.exit\(/.test(code) && path.basename(file) !== 'cli.js') { bad += 1; console.log(rel + ':' + (k + 1) + ': process.exit() outside cli.js'); }
  }
}
console.log('check-es: ' + n + ' files, ' + (bad ? bad + ' problem(s)' : 'all ES2019, no newer Node APIs') + ' (acorn ' + acorn.version + ')');
process.exitCode = bad ? 1 : 0;
