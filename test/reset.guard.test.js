// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// The guard over the source text for the reset to the delivery state: whoever makes the app keep
// something new has to put its name into FTV.store.KEPT (js/store.js), which the reset walks, or
// (relay service) into one of the lists below and into Service._forget. What a real run of the
// app keeps and what the reset leaves of it: test/reset.test.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { KEPT, KEYS } = require('../js/store.js');

const ROOT = path.join(__dirname, '..');
const files = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(dir + '/' + e.name) : /\.js$/.test(e.name) ? [dir + '/' + e.name] : []));
// without comments: whole-line ones and those after code
const code = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
const PAGE = files('js').filter((f) => f !== 'js/engine.mock.js');

// Where the page may touch a store of the browser or the TV. An empty list: nowhere.
const STORES = {
  localStorage: ['js/engine/svc.js', 'js/reset.js', 'js/store.js'],
  indexedDB: ['js/engine/keep.js', 'js/logos.js', 'js/reset.js'],
  sessionStorage: [], '\\.cookie\\b': [], '\\bcaches\\b': [], serviceWorker: [], openDatabase: [], 'navigator\\.storage': [],
  'tizen\\.(filesystem|preference|keymanager)': [], 'webapis\\.(filesystem|preference)': [], showSaveFilePicker: []
};

function storesUsed(sources) {
  const out = [];
  Object.keys(STORES).forEach((what) => Object.keys(sources).forEach((f) => {
    if (new RegExp(what).test(sources[f]) && !STORES[what].includes(f)) out.push(f + ': ' + what);
  }));
  return out;
}
// names that look like a key or a database of the app, but are not on the list
function namesUnknown(sources) {
  const known = KEPT.keys.concat(Object.values(KEPT.databases), 'fritizen-relay' /* the service's name in /ping */);
  const out = [];
  Object.keys(sources).forEach((f) => {
    for (const m of sources[f].matchAll(/(['"`])((?:ftv\.|fritizen-)[^'"`]*)\1/g)) if (!known.includes(m[2]) && !KEPT.prefixes.includes(m[2])) out.push(f + ': ' + m[2]);
  });
  return out;
}
const page = () => Object.fromEntries(PAGE.map((f) => [f, code(f)]));

test('guard: the page keeps things only where the reset looks', () => {
  const src = page();
  src['index.html'] = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.deepStrictEqual(storesUsed(src), [], 'a store the reset does not know: see js/reset.js and docs/architecture.md, "What is stored"');
  assert.deepStrictEqual(namesUnknown(src), [], 'a name that is not in FTV.store.KEPT (js/store.js)');
  // the guard itself notices both
  assert.deepStrictEqual(storesUsed({ 'js/x.js': 'root.sessionStorage.a = 1' }), ['js/x.js: sessionStorage']);
  assert.deepStrictEqual(namesUnknown({ 'js/x.js': "set('ftv.ranking', 1); open(\"fritizen-new\")" }), ['js/x.js: ftv.ranking', 'js/x.js: fritizen-new']);
});

test('guard: the interface stores under the names of the list only', () => {
  const bad = [];
  PAGE.forEach((f) => { for (const m of code(f).matchAll(/\bstorage\.(?:get|set|remove)\(\s*([^,)]+)/g)) if (!/^K_(SETTINGS|FAVS|LAST|TAB)$/.test(m[1].trim())) bad.push(f + ': ' + m[0]); });
  assert.deepStrictEqual(bad, []);
  Object.values(KEYS).forEach((k) => assert.ok(KEPT.keys.includes(k), k));
  KEPT.keys.forEach((k) => assert.ok(KEPT.prefixes.some((p) => k.startsWith(p)), k + ' has none of the prefixes the reset removes'));
  assert.ok(KEPT.keys.includes(KEPT.relayKey));
});

test('guard: what the measurement packages keep under the app\'s id begins like the app\'s keys', () => {
  const bad = [];
  files('dev').forEach((f) => {
    for (const m of code(f).matchAll(/\b(?:STATE_KEY|ALIVE_KEY|STORE_KEY|APP_PREFIX|storeKey)\s*[=:]\s*'([^']+)'/g)) if (!KEPT.prefixes.some((p) => m[1].startsWith(p))) bad.push(f + ': ' + m[1]);
  });
  assert.deepStrictEqual(bad, []);
});

// The relay service: each field of its object is wiring (made at start, says nothing of what was
// watched), forgotten by Service._forget, or kept for the box's sake.
const SERVICE = {
  wiring: ['opt', 'version', 'persist', 'startedAt', 'servers', 'listenResults', 'ready', 'shuttingDown', 'eventSeq', 'internalErrors', 'checkTimer', 'statsTimer', 'slowTimer',
    'gapTimer', 'busy', 'lastPageAt', 'refusedAt', 'refusedNow', 'connectTo'],
  // nothing of these is left once the stop and the change of the box address in Service.reset are through
  ended: ['session', 'want', 'boxChange', 'finding', 'box'],
  forgotten: ['current', 'facts', 'radioText', 'lastError', 'lastTeardown', 'lastFind', 'stale', 'history', 'phase', 'phaseReason', 'phaseSince', 'logRing', 'refusedTotal', 'key', 'eventClients'],
  kept: ['lastTuneAt', 'tuneSeq']
};

test('guard: every field of the relay service is accounted for, and it writes one file', () => {
  const src = code('service/lib/service.js');
  const ctor = /\n  constructor\(opts\) \{([\s\S]*?)\n  \}\n/.exec(src)[1];
  const fields = Array.from(new Set(Array.from(ctor.matchAll(/\bthis\.(\w+) = /g)).map((m) => m[1])));
  const listed = Object.values(SERVICE).flat();
  assert.deepStrictEqual(fields.filter((f) => !listed.includes(f)), [], 'a new field of the service: is it forgotten by the reset (Service._forget)?');
  assert.deepStrictEqual(listed.filter((f) => !fields.includes(f)), [], 'a field that is no more');
  const forget = /\n  _forget\(\) \{([\s\S]*?)\n  \}\n/.exec(src)[1];
  SERVICE.forgotten.forEach((f) => assert.ok(forget.includes('this.' + f), '_forget leaves ' + f));
  SERVICE.kept.forEach((f) => assert.ok(!forget.includes('this.' + f), '_forget must leave ' + f));
  const writers = files('service/lib').concat('service/main.js').filter((f) => /\b(writeFile|writeSync|appendFile|createWriteStream|openSync|mkdir)/.test(code(f)));
  assert.deepStrictEqual(writers, ['service/lib/statefile.js']);
});
