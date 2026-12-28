// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Work package U9: every function is reachable with the six base keys of the Samsung Smart
// Remote (▲ ▼ ◄ ► OK Zurück) from the plain TV picture. tools/reach.js walks the real store
// breadth first with those keys only and watches for each function's effect.
const test = require('node:test');
const assert = require('node:assert');
const createStore = require('../js/state.js');
const reach = require('../tools/reach.js');

test('U9: the walk uses the six base keys and nothing else', () => {
  assert.deepStrictEqual(createStore.BASE_KEYS, ['up', 'down', 'left', 'right', 'ok', 'back']);
  assert.deepStrictEqual(reach.ORDER.slice().sort(), createStore.BASE_KEYS.slice().sort());
  createStore.BASE_KEYS.forEach((k) => assert.strictEqual(createStore.KEYS[k].where, 'base', k));
});

test('U9: every function of the audit is reached with the base keys alone', () => {
  const r = reach.run();
  assert.deepStrictEqual(r.missing, [], 'not reachable with ▲ ▼ ◄ ► OK Zurück: ' + r.missing.join(', '));
  // a few paths that the overview names, so a change to the menu order is noticed here too
  const p = (id) => reach.pathText(r.found[id].path);
  assert.strictEqual(p('menu.open'), 'Zurück');
  assert.strictEqual(p('list.open'), 'OK');
  assert.strictEqual(p('tv.details'), '2× ►');
  assert.strictEqual(p('chan.open'), '2× ►');
  assert.strictEqual(p('ttx.open'), '2× ►, OK');
  assert.strictEqual(p('exit.quit'), 'Zurück, ▲, OK, ►, OK');
  assert.strictEqual(p('favedit.open'), 'Zurück, 5× ▼, OK');
  assert.strictEqual(p('fav.toggle'), '2× ►, ▲, OK');
  assert.strictEqual(p('epg.tab'), 'Zurück, OK, ◄');
  assert.strictEqual(p('epg.prog'), 'Zurück, OK, ►, ▼');
  assert.strictEqual(p('epg.back'), 'Zurück, OK, ►, Zurück');
  assert.strictEqual(p('set.buffer'), 'Zurück, 4× ▲, OK, 6× ▲, OK');
  assert.strictEqual(p('set.gap'), 'Zurück, 4× ▲, OK, 5× ▲, OK');
  assert.strictEqual(p('set.quick'), 'Zurück, 4× ▲, OK, 4× ▲, OK');
  assert.strictEqual(p('reset.ask'), 'Zurück, 4× ▲, OK, 2× ▲, OK');
  assert.strictEqual(p('reset.run'), 'Zurück, 4× ▲, OK, 2× ▲, OK, ►, OK');
  assert.strictEqual(p('about.open'), 'Zurück, 4× ▲, OK, ▲, OK');
  assert.strictEqual(p('about.close'), 'Zurück, 4× ▲, OK, ▲, 2× OK');
  // "Programmdaten laden" and its end with Back
  assert.strictEqual(p('epg.load'), 'Zurück, 3× ▼, OK');
  assert.strictEqual(p('epg.loadstop'), 'Zurück, 3× ▼, OK, Zurück');
});

test('U9: every row of the key table serves a function the walk proves reachable', () => {
  const ids = new Set(reach.FUNCTIONS.map((f) => f.id));
  assert.strictEqual(ids.size, reach.FUNCTIONS.length, 'function ids are unique');
  const rows = [];
  Object.keys(createStore.KEYMAP).forEach((scr) => createStore.KEYMAP[scr].forEach((row) => rows.push([scr, row])));
  for (const [scr, row] of rows) {
    if (row.act === null && !row.fn) continue;          // a documented fact (held Back), no function
    assert.ok(ids.has(row.fn), scr + '/' + row.keys.join(',') + ': unknown function ' + row.fn);
  }
  // so a shortcut-only function (a row whose keys are all outside the base set) cannot slip in:
  // its `fn` must be one the base-key walk reaches (previous test)
  const shortcutOnly = rows.filter(([, row]) => row.fn && row.keys.every((k) => createStore.KEYS[k].where !== 'base'));
  assert.ok(shortcutOnly.length > 10, 'the table has shortcut rows');
  // The settings rows share one row of the key table (◄ ► OK change the value), so each of them
  // needs a function of its own in the walk's list: a new setting cannot go unproved.
  const own = { addr: 'set.addr', diag: 'diag.toggle', about: 'about.open', reset: 'reset.ask' };
  const keys = createStore.selectors.setRows(reach.boot().store.getState()).map((r) => r.key);
  assert.deepStrictEqual(keys, ['addr', 'separate', 'netOrder', 'radio', 'logos', 'arrowZap', 'buffer', 'gap', 'quick', 'diag', 'reset', 'about']);
  keys.forEach((k) => assert.ok(ids.has(own[k] || 'set.' + k), 'settings row ' + k + ' has no function in tools/reach.js'));
  // what the app no longer has is not on the list either
  ['epg.remind', 'epg.refresh', 'set.profile', 'set.epgStart'].forEach((id) => assert.ok(!ids.has(id), id));
});

test('U9: the walk notices a function that only a shortcut reaches', () => {
  // Without the menu entry "Programmübersicht" the guide is left only on the CH rocker's press
  // (no base key): the walk must report it missing.
  const MENU = createStore.MENU;
  const i = MENU.findIndex((m) => m.key === 'epg');
  const [removed] = MENU.splice(i, 1);
  try {
    const want = reach.FUNCTIONS.filter((f) => f.id === 'epg.open' || f.id === 'list.open');
    const r = reach.run({ functions: want, maxDepth: 10 });
    assert.deepStrictEqual(r.missing, ['epg.open']);
  } finally {
    MENU.splice(i, 0, removed);
  }
  assert.ok(reach.run({ functions: reach.FUNCTIONS.filter((f) => f.id === 'epg.open') }).missing.length === 0);
});

test('U9: the walk does not count the way that only an empty favourites list offers', () => {
  // OK in the empty favourites list opens the favourites editor (three keys: OK, ►, OK), but only
  // until the first star is set. The editor must be reachable without that: with its menu entry
  // gone the walk reports it missing.
  const editor = reach.FUNCTIONS.filter((f) => f.id === 'favedit.open');
  const env = reach.boot();
  ['ok', 'right', 'ok'].forEach(env.press);
  assert.strictEqual(env.store.getState().overlay, 'favedit', 'the one-time way exists');
  const MENU = createStore.MENU;
  const i = MENU.findIndex((m) => m.key === 'favedit');
  const [removed] = MENU.splice(i, 1);
  try {
    assert.deepStrictEqual(reach.run({ functions: editor, maxDepth: 6 }).missing, ['favedit.open']);
  } finally {
    MENU.splice(i, 0, removed);
  }
  assert.deepStrictEqual(reach.run({ functions: editor }).found['favedit.open'].path, ['back', 'down', 'down', 'down', 'down', 'down', 'ok']);
});
