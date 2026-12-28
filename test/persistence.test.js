// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Persistence of the interface store (work package R1): settings, the technical-page switch,
// favourites, last channel and zap tab survive a restart (a second store on the same fake
// storage); the last channel is tuned after the list comes; stored channels are found again
// after a rescan changed the ids; no stored content breaks the app.
const test = require('node:test');
const assert = require('node:assert');
const { setup, fixture } = require('./state.helpers.js');
const P = require('../js/store.js');

function fakeBackend(opts) {
  const m = new Map(), o = opts || {};
  return {
    m, opts: o,
    getItem(k) { return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { if (o.failWrites) throw new Error('QuotaExceededError'); m.set(k, String(v)); },
    removeItem(k) { m.delete(k); }
  };
}

// One run of the app on the backend. `withList: false` stops before the channel list comes.
function run(backend, opts) {
  opts = opts || {};
  const storage = P.create({ backend });
  const t = setup(Object.assign({ storage, channels: false }, opts.setup || {}));
  t.kv = storage;
  if (opts.withList !== false) {
    t.engine.emit('channels', opts.list || fixture(opts.fixture));
    t.engine.emit('state', { phase: 'playing', channelId: t.s().tuned });
    t.clock.advance(0);
  }
  return t;
}

// The list after a rescan: the same channels with other ids (other PIDs), same names and multiplexes.
function rescanned(map) {
  const f = fixture();
  const rename = (id) => (map && map[id]) || id + 'x';
  return {
    channels: f.channels.map((c) => Object.assign({}, c, { id: rename(c.id) })),
    lists: Object.fromEntries(Object.entries(f.lists).map(([k, v]) => [k, v.map(rename)]))
  };
}

// Keys of the interface: close what is open, then use the menu (back in the plain picture) or the settings.
const closeAll = (t) => { for (let i = 0; i < 4 && t.s().overlay; i++) t.press('back'); };
function menu(t, key, n) {
  closeAll(t);
  t.press('back');
  const row = t.store.menuRows().findIndex((r) => r.key === key);
  for (let i = 0; i < row; i++) t.press('down');
  for (let i = 0; i < (n || 1); i++) t.press('ok');
  closeAll(t);
}
// Favourite: the last row of the channel menu.
function favourite(t, id) {
  t.store.zapTo(id);
  menu(t, 'chan', 0);
  t.press('green', 'up');
  while (t.store.chanRows()[t.store.chanIndex()].key !== 'fav') t.press('down');
  t.press('ok');
  closeAll(t);
}
// Favourites editor: the menu row "Favoriten bearbeiten" opens it; OK on the row of a channel
// sets or removes its star.
function openEditor(t) {
  closeAll(t);
  t.press('back');
  const row = t.store.menuRows().findIndex((r) => r.key === 'favedit');
  for (let i = 0; i < row; i++) t.press('down');
  t.press('ok');
  assert.strictEqual(t.s().overlay, 'favedit');
}
function star(t, id) {
  const at = t.store.listFor('edit').findIndex((c) => c.id === id);
  assert.ok(at >= 0, id);
  while (t.s().listCur !== at) t.press('down');
  t.press('ok');
}
function setting(t, key, n) {
  closeAll(t);
  t.press('blue');
  const row = t.store.setRows().findIndex((r) => r.key === key);
  for (let i = 0; i < row; i++) t.press('down');
  for (let i = 0; i < (n || 1); i++) t.press('right');
  closeAll(t);
}

const stored = (b, k) => (b.m.has(k) ? JSON.parse(b.m.get(k)).d : undefined);

test('restart: every setting of the settings page, the technical-page switch, favourites, last channel and tab survive', () => {
  const b = fakeBackend();
  const a = run(b);
  favourite(a, 'h4');                                  // channel menu, row "Favorit"
  menu(a, 'diag');                                     // menu row "Technische Infos"
  for (const key of ['separate', 'netOrder', 'radio', 'logos', 'arrowZap', 'buffer', 'gap', 'quick']) setting(a, key);
  setting(a, 'gap');                                   // a second step: 4 s
  a.store.setBox('192.168.178.1');                     // the address row
  const set = a.s().set;
  assert.deepStrictEqual(set, { box: '192.168.178.1', separate: true, netOrder: true, radio: false, logos: 1, arrowZap: false, buffer: 1, gap: 2, quick: true, diag: true });
  assert.deepStrictEqual(stored(b, 'ftv.settings'), set);
  a.engine.emit('channels', fixture({ separate: true, radio: false }));
  a.store.zapTo('s2');
  a.settle();

  // restart on the same storage; check the state before the channel list comes
  const t = run(b, { withList: false });
  assert.deepStrictEqual(t.s().set, set);
  assert.deepStrictEqual(t.s().favs, { h4: true });
  assert.strictEqual(t.s().zapTab, a.s().zapTab);
  assert.deepStrictEqual(t.engine.of('init'), [{ box: '192.168.178.1', profile: 'stable', bufferMs: 2000, minTuneGapMs: 4000, quickStart: true }]);
  assert.deepStrictEqual(t.engine.of('loadChannels'), [{ separate: true, radio: false, numbers: true }]);
  t.engine.emit('channels', fixture({ separate: true, radio: false, numbers: true }));
  assert.strictEqual(t.s().tuned, a.s().tuned);
});

test('restart: favourites, the last channel and the zap tab, each alone', () => {
  const b = fakeBackend();
  const a = run(b);
  a.store.zapTo('h3');
  a.settle();
  a.press('ok');
  a.press('red');                                       // list, favourite on h3 (cursor on tuned channel)
  a.press('down');
  a.press('red');                                       // and on h4
  assert.deepStrictEqual(a.s().favs, { h3: true, h4: true });
  a.press('right');                                     // favourites tab, cursor on the tuned h3
  a.press('ok');                                        // tune h3 from the favourites tab: zap tab = fav
  a.settle();
  assert.strictEqual(a.s().zapTab, 'fav');
  assert.deepStrictEqual(stored(b, 'ftv.favs'), [{ id: 'h3', name: 'HD Sender 3', mux: 'm/0', kind: 'hd' }, { id: 'h4', name: 'HD Sender 4', mux: 'm/1', kind: 'hd' }]);
  assert.deepStrictEqual(stored(b, 'ftv.last'), { id: 'h3', name: 'HD Sender 3', mux: 'm/0', kind: 'hd' });
  assert.strictEqual(stored(b, 'ftv.tab'), 'fav');

  const t = run(b, { withList: false });
  assert.deepStrictEqual([t.s().zapTab, t.s().favs], ['fav', { h3: true, h4: true }]);
  t.engine.emit('channels', fixture());
  assert.strictEqual(t.s().tuned, 'h3');
  assert.deepStrictEqual(t.tunes(), ['h3']);
  assert.deepStrictEqual(t.store.zapList().map((c) => c.id), ['h3', 'h4']);
});

test('restart: a single favourite chosen in the favourites tab does not become the zap tab', () => {
  const b = fakeBackend();
  const a = run(b);
  a.store.zapTo('h3');
  a.settle();
  a.press('ok', 'red', 'right', 'ok');                  // favourite h3, tuned from the favourites tab
  a.settle();
  assert.deepStrictEqual([a.s().tuned, a.s().zapTab], ['h3', 'all']);
  assert.strictEqual(stored(b, 'ftv.tab'), undefined);  // never changed, never written
  const t = run(b);
  assert.deepStrictEqual([t.s().tuned, t.s().zapTab, t.s().favs, t.store.zapList().length], ['h3', 'all', { h3: true }, 32]);
});

test('restart: a stored favourites tab with fewer than two stored favourites starts on the full list', () => {
  const ref = (n) => ({ id: 'h' + n, name: 'HD Sender ' + n, mux: 'm/' + (n % 3), kind: 'hd' });
  const start = (favs, settings) => {
    const b = fakeBackend();
    const put = (k, d) => b.m.set(k, JSON.stringify({ v: 1, d }));
    put('ftv.tab', 'fav');
    put('ftv.favs', favs);
    if (settings) put('ftv.settings', settings);
    const t = run(b, { withList: false });
    const before = t.s().zapTab;
    t.engine.emit('channels', fixture({ separate: !!(settings && settings.separate) }));
    return [before, t.s().zapTab, t.store.zapListTab()];
  };
  assert.deepStrictEqual(start([]), ['all', 'all', 'all']);
  assert.deepStrictEqual(start([ref(3)]), ['all', 'all', 'all']);                  // what 0.6 could leave behind
  assert.deepStrictEqual(start([ref(3), ref(4)]), ['fav', 'fav', 'fav']);
  assert.deepStrictEqual(start([ref(3)], { separate: true }), ['hd', 'hd', 'hd']);
  assert.deepStrictEqual(start([ref(3), ref(4)], { separate: true }), ['fav', 'fav', 'fav']);
});

test('restart: the favourites editor writes each star at once; the zap tab it gives back on closing is stored', () => {
  const b = fakeBackend();
  const a = run(b);
  openEditor(a);
  for (const id of ['h2', 'r1', 'h7']) star(a, id);
  assert.deepStrictEqual(stored(b, 'ftv.favs').map((r) => r.id), ['h2', 'r1', 'h7']);   // before it is closed
  a.press('back');
  a.press('red', 'ok');                                 // favourites tab: its first channel, zap tab = fav
  a.settle();
  assert.deepStrictEqual([a.s().tuned, stored(b, 'ftv.tab')], ['h2', 'fav']);
  const t = run(b);
  assert.deepStrictEqual([Object.keys(t.s().favs).sort(), t.s().zapTab, t.s().tuned], [['h2', 'h7', 'r1'], 'fav', 'h2']);
  // two stars go in the editor: written while it is open, the tab when it closes
  openEditor(t);
  star(t, 'h2');
  star(t, 'h7');
  assert.deepStrictEqual([stored(b, 'ftv.favs').map((r) => r.id), stored(b, 'ftv.tab')], [['r1'], 'fav']);
  t.press('back');
  assert.strictEqual(stored(b, 'ftv.tab'), 'all');
  const u = run(b);
  assert.deepStrictEqual([u.s().favs, u.s().zapTab], [{ r1: true }, 'all']);
});

test('restart: a radio channel counts as the last channel', () => {
  const b = fakeBackend();
  const a = run(b);
  a.store.zapTo('r2');
  const t = run(b);
  assert.strictEqual(t.s().tuned, 'r2');
  assert.strictEqual(stored(b, 'ftv.last').kind, 'radio');
});

test('the last channel is tuned after the list has come, not before; without a stored one the first channel', () => {
  const b = fakeBackend();
  run(b).store.zapTo('h9');
  const t = run(b, { withList: false });
  assert.deepStrictEqual(t.tunes(), []);
  assert.strictEqual(t.s().tuned, null);
  t.engine.emit('channels', fixture());
  assert.deepStrictEqual(t.tunes(), ['h9']);
  const fresh = run(fakeBackend());
  assert.deepStrictEqual(fresh.tunes(), ['h1']);
});

test('writes happen when the value changes, not before: a start without input writes the zap of the start, and the settings with the first one', () => {
  const b = fakeBackend();
  const t = run(b);
  t.settle();
  assert.deepStrictEqual([...b.m.keys()].sort(), ['ftv.last', 'ftv.settings'], 'the settings mark an installation of 1.1 or later');
  assert.strictEqual(stored(b, 'ftv.settings').buffer, 0);
  setting(t, 'buffer');
  assert.deepStrictEqual(stored(b, 'ftv.settings').buffer, 1);
});

test('rescan: the last channel is found by name and multiplex under its new id', () => {
  const b = fakeBackend();
  run(b).store.zapTo('h12');
  const t = run(b, { list: rescanned() });
  assert.strictEqual(t.s().tuned, 'h12x');
  assert.deepStrictEqual(t.tunes(), ['h12x']);
  assert.strictEqual(stored(b, 'ftv.last').id, 'h12x');
});

test('rescan: favourites follow to the new ids and are saved with them', () => {
  const b = fakeBackend();
  const a = run(b);
  favourite(a, 'h5');
  favourite(a, 'r1');
  assert.deepStrictEqual(Object.keys(a.s().favs).sort(), ['h5', 'r1']);
  const t = run(b, { list: rescanned() });
  assert.deepStrictEqual(Object.keys(t.s().favs).sort(), ['h5x', 'r1x']);
  assert.deepStrictEqual(stored(b, 'ftv.favs').map((r) => r.id).sort(), ['h5x', 'r1x']);
  assert.deepStrictEqual(t.store.listFor('fav').map((c) => c.id).sort(), ['h5x', 'r1x']);
  // and they are plain exact matches at the next start
  const u = run(b, { list: rescanned({ h5: 'h5x', r1: 'r1x' }) });
  assert.deepStrictEqual(Object.keys(u.s().favs).sort(), ['h5x', 'r1x']);
});

test('rescan: a unique name is found although the multiplex changed', () => {
  const b = fakeBackend();
  const a = run(b);
  favourite(a, 'h6');
  const list = rescanned();
  list.channels.forEach((c) => { if (c.id === 'h6x') c.mux = 'moved/9'; });
  const t = run(b, { list });
  assert.deepStrictEqual(Object.keys(t.s().favs), ['h6x']);
});

test('no match: the last channel falls back to the first; the favourite is kept in storage, not shown, and counted per start', () => {
  const b = fakeBackend();
  const a = run(b);
  favourite(a, 'h8');
  const without = (id) => { const f = fixture(); return { channels: f.channels.filter((c) => c.id !== id), lists: Object.fromEntries(Object.entries(f.lists).map(([k, v]) => [k, v.filter((x) => x !== id)])) }; };
  const t = run(b, { list: without('h8') });
  assert.strictEqual(t.s().tuned, 'h1');
  assert.deepStrictEqual(t.s().favs, {});
  assert.deepStrictEqual(t.store.listFor('fav'), []);
  assert.deepStrictEqual(stored(b, 'ftv.favs'), [{ id: 'h8', name: 'HD Sender 8', mux: 'm/2', kind: 'hd', miss: 1 }]);
  // a second list message of the same run (a setting changed) does not count again
  t.engine.emit('channels', without('h8'));
  assert.strictEqual(stored(b, 'ftv.favs')[0].miss, 1);
  // next start, channel still away
  run(b, { list: without('h8') });
  assert.strictEqual(stored(b, 'ftv.favs')[0].miss, 2);
  // it comes back
  const back = run(b);
  assert.deepStrictEqual(back.s().favs, { h8: true });
  assert.deepStrictEqual(stored(b, 'ftv.favs'), [{ id: 'h8', name: 'HD Sender 8', mux: 'm/2', kind: 'hd' }]);
});

test('no match: a favourite missing for 30 starts is dropped from storage', () => {
  const b = fakeBackend();
  const a = run(b);
  favourite(a, 'h8');
  const f = fixture();
  const list = { channels: f.channels.filter((c) => c.id !== 'h8'), lists: { all: f.lists.all.filter((x) => x !== 'h8'), hd: [], sd: [], radio: f.lists.radio } };
  for (let i = 1; i < 30; i++) run(b, { list });
  assert.strictEqual(stored(b, 'ftv.favs')[0].miss, 29);
  run(b, { list });
  assert.deepStrictEqual(stored(b, 'ftv.favs'), []);
});

test('no match: an empty list says nothing about the favourites', () => {
  const b = fakeBackend();
  const a = run(b);
  favourite(a, 'h8');
  const t = run(b, { list: { channels: [], lists: { all: [], hd: [], sd: [], radio: [] } } });
  assert.strictEqual(stored(b, 'ftv.favs')[0].miss, undefined);
  t.engine.emit('channels', fixture());
  assert.deepStrictEqual(t.s().favs, { h8: true });
});

test('hiding radio does not lose radio favourites, and does not count them as missing', () => {
  const b = fakeBackend();
  const a = run(b);
  favourite(a, 'r1');
  assert.deepStrictEqual(a.s().favs, { r1: true });
  a.engine.emit('channels', fixture({ radio: false }));        // radio hidden: the list has none
  assert.deepStrictEqual(a.s().favs, {});
  assert.strictEqual(stored(b, 'ftv.favs')[0].miss, undefined);
  a.engine.emit('channels', fixture());                        // shown again
  assert.deepStrictEqual(a.s().favs, { r1: true });
});

test('stored content that is broken or wrong never breaks the app: defaults are used', () => {
  const b = fakeBackend();
  const put = (k, d) => b.m.set(k, JSON.stringify({ v: 1, d }));
  put('ftv.settings', { box: 5, separate: 'yes', netOrder: 1, radio: null, arrowZap: 1, buffer: 3, gap: '1', profile: 7, epgStart: [], quick: 1, diag: 'true', unknown: true });
  put('ftv.favs', { h3: true });                               // the wrong shape (the old map)
  put('ftv.last', 12345);
  put('ftv.tab', 'nonsense');
  const t = run(b);
  assert.deepStrictEqual(t.s().set, { box: '', separate: false, netOrder: false, radio: true, logos: 0, arrowZap: true, buffer: 0, gap: 0, quick: false, diag: false });
  assert.deepStrictEqual(t.engine.of('init'), [{ box: '', profile: 'fast', bufferMs: 1000, minTuneGapMs: 2000, quickStart: false }]);
  assert.deepStrictEqual(t.s().favs, {});
  assert.strictEqual(t.s().tuned, 'h1');
  assert.strictEqual(t.s().zapTab, 'all');
  // text that is not JSON at all
  const c = fakeBackend();
  for (const k of ['ftv.settings', 'ftv.favs', 'ftv.last', 'ftv.tab']) c.m.set(k, '{{{ not json');
  const u = run(c);
  assert.strictEqual(u.s().tuned, 'h1');
  u.store.zapTo('h2');                                          // and it writes fine afterwards
  assert.strictEqual(stored(c, 'ftv.last').id, 'h2');
});

test('stored content that is partly valid keeps what is valid', () => {
  const b = fakeBackend();
  const put = (k, d) => b.m.set(k, JSON.stringify({ v: 1, d }));
  put('ftv.settings', { buffer: 2, gap: 5, radio: 'no', box: '192.168.0.7' });
  put('ftv.favs', [{ id: 'h2', name: 'HD Sender 2', mux: 'm/2', kind: 'hd' }, 42, { nope: 1 }, 'zz']);
  const t = run(b);
  assert.deepStrictEqual(t.s().set, { box: '192.168.0.7', separate: false, netOrder: false, radio: true, logos: 0, arrowZap: true, buffer: 2, gap: 0, quick: false, diag: false });
  assert.deepStrictEqual(Object.keys(t.s().favs).sort(), ['h2']);   // the bare id 'zz' has no name and is not in the list
});

test('a stored FRITZ!Box address that is not an IPv4 address of a home network is not used', () => {
  for (const box of ['fritz.box', 'tracker.example.net:8443', '8.8.8.8', '[::1]:9000', 'localhost:8791', '192.168.178.1:8080', '192.168.178.01', '127.0.0.1', '192.168.300.1']) {
    const b = fakeBackend();
    b.m.set('ftv.settings', JSON.stringify({ v: 1, d: { box, buffer: 1 } }));
    const t = run(b);
    assert.strictEqual(t.s().set.box, '', box);
    assert.strictEqual(t.s().set.buffer, 1, 'the rest of the settings is kept');
  }
  for (const box of ['192.168.178.1', '10.0.0.138', '172.16.4.1', '169.254.1.1']) {
    const b = fakeBackend();
    b.m.set('ftv.settings', JSON.stringify({ v: 1, d: { box } }));
    assert.strictEqual(run(b).s().set.box, box);
  }
});

test('content of a newer version is left alone: defaults are used and nothing is overwritten', () => {
  const b = fakeBackend();
  const future = (d) => JSON.stringify({ v: 2, d });
  const keys = { 'ftv.settings': future({ buffer: 2, profile: 1 }), 'ftv.favs': future([{ id: 'h3', name: 'x' }]), 'ftv.last': future({ id: 'h9' }), 'ftv.tab': future('radio') };
  for (const k of Object.keys(keys)) b.m.set(k, keys[k]);
  const t = run(b);
  assert.strictEqual(t.s().set.buffer, 0);                           // neither its buffer nor an old profile in it
  assert.deepStrictEqual(t.s().favs, {});
  assert.strictEqual(t.s().tuned, 'h1');
  favourite(t, 'h4');
  setting(t, 'buffer');
  assert.strictEqual(t.s().set.buffer, 1);                           // the interface still works ...
  for (const k of Object.keys(keys)) assert.strictEqual(b.m.get(k), keys[k], k);   // ... and the newer data is untouched
  assert.deepStrictEqual(t.kv.status().newer.sort(), Object.keys(keys).sort());
});

test('a storage that throws on write does not disturb the interface', () => {
  const b = fakeBackend({ failWrites: true });
  const t = run(b);
  assert.doesNotThrow(() => {
    favourite(t, 'h3');
    setting(t, 'separate');
  });
  assert.deepStrictEqual(t.s().favs, { h3: true });
  assert.strictEqual(t.s().set.separate, true);
  assert.strictEqual(t.kv.status().persistent, false);
  assert.strictEqual(b.m.size, 0);
  // the memory fallback keeps the favourite for the run: a second list message resolves it again
  t.engine.emit('channels', fixture({ separate: true }));
  assert.deepStrictEqual(t.s().favs, { h3: true });
});

test('quota exceeded after some writes: the interface goes on, the run keeps its values', () => {
  const b = fakeBackend();
  const t = run(b);
  t.store.zapTo('h2');
  b.opts.failWrites = true;
  t.store.zapTo('h3');
  assert.strictEqual(t.s().tuned, 'h3');
  assert.strictEqual(stored(b, 'ftv.last').id, 'h2');
  assert.strictEqual(t.kv.get('ftv.last').id, 'h3');
});

test('without any storage (memory fallback of the wrapper) the interface runs as before', () => {
  const t = run(undefined);
  t.store.zapTo('h6');
  assert.strictEqual(t.s().tuned, 'h6');
  assert.strictEqual(t.kv.status().persistent, false);
});

test('the settings written are exactly the known keys (nothing else leaks into storage)', () => {
  const b = fakeBackend();
  const t = run(b, { setup: { deps: { settings: { buffer: 1 } } } });
  setting(t, 'separate');
  assert.deepStrictEqual(Object.keys(stored(b, 'ftv.settings')).sort(), ['arrowZap', 'box', 'buffer', 'diag', 'gap', 'logos', 'netOrder', 'quick', 'radio', 'separate']);
  // settings of 0.6 in storage: its keys `profile` and `epgStart` are gone with the first write
  const old = fakeBackend();
  old.m.set('ftv.settings', JSON.stringify({ v: 1, d: { box: '', separate: false, radio: true, arrowZap: true, profile: 0, epgStart: true, diag: false, unknown: 1 } }));
  const u = run(old);
  assert.deepStrictEqual(u.s().set, { box: '', separate: false, netOrder: false, radio: true, logos: 0, arrowZap: true, buffer: 0, gap: 0, quick: false, diag: false });
  setting(u, 'radio');
  assert.deepStrictEqual(stored(old, 'ftv.settings'), { box: '', separate: false, netOrder: false, radio: false, logos: 0, arrowZap: true, buffer: 0, gap: 0, quick: false, diag: false });
});

test('settings of 0.6: the buffer profile "Stabil" becomes the 2 s buffer, "Schnell" the 1 s buffer', () => {
  const OLD = { box: '192.168.0.1', separate: false, radio: true, logos: true, arrowZap: true, epgStart: false, diag: false };
  const start = (more) => {
    const b = fakeBackend();
    b.m.set('ftv.settings', JSON.stringify({ v: 1, d: Object.assign({}, OLD, more) }));
    const t = run(b, { withList: false });
    t.b = b;
    return t;
  };
  const init = (t) => t.engine.of('init');
  const stable = start({ profile: 1 });
  assert.deepStrictEqual(stable.s().set, { box: '192.168.0.1', separate: false, netOrder: false, radio: true, logos: 1, arrowZap: true, buffer: 1, gap: 0, quick: false, diag: false });
  assert.deepStrictEqual(init(stable), [{ box: '192.168.0.1', profile: 'stable', bufferMs: 2000, minTuneGapMs: 2000, quickStart: false }]);
  // the start alone writes nothing; the next change writes the new keys, and the buffer stays
  assert.strictEqual(stored(stable.b, 'ftv.settings').profile, 1);
  setting(stable, 'gap');
  assert.deepStrictEqual(stored(stable.b, 'ftv.settings'), { box: '192.168.0.1', separate: false, netOrder: false, radio: true, logos: 1, arrowZap: true, buffer: 1, gap: 1, quick: false, diag: false });
  const again = run(stable.b, { withList: false });
  assert.deepStrictEqual([again.s().set.buffer, again.s().set.gap], [1, 1]);
  assert.deepStrictEqual(init(again), [{ box: '192.168.0.1', profile: 'stable', bufferMs: 2000, minTuneGapMs: 3000, quickStart: false }]);

  const fast = start({ profile: 0 });
  assert.strictEqual(fast.s().set.buffer, 0);
  assert.deepStrictEqual(init(fast), [{ box: '192.168.0.1', profile: 'fast', bufferMs: 1000, minTuneGapMs: 2000, quickStart: false }]);
  // a buffer stored by this version wins over a profile left behind; a profile that is neither is no buffer
  assert.strictEqual(start({ profile: 1, buffer: 0 }).s().set.buffer, 0);
  assert.strictEqual(start({ profile: 0, buffer: 2 }).s().set.buffer, 2);
  assert.strictEqual(start({ profile: 'stable' }).s().set.buffer, 0);
  assert.strictEqual(start({ profile: 2 }).s().set.buffer, 0);
});

test('a channel that ends in an error that does not pass is not the start channel; a passing error leaves it', () => {
  const b = fakeBackend();
  const t = run(b);                       // h1 plays
  t.store.zapTo('h3');
  t.engine.emit('state', { phase: 'playing', channelId: 'h3' });
  assert.strictEqual(stored(b, 'ftv.last').id, 'h3');
  // tuned, not playing yet: the new channel is the stored one (the app may end while it tunes)
  t.store.zapTo('h5');
  assert.strictEqual(stored(b, 'ftv.last').id, 'h5');
  // encrypted: back to the last channel that played
  t.engine.emit('error', { code: 'SCRAMBLED', channelId: 'h5', detail: '' });
  t.engine.emit('state', { phase: 'error', channelId: 'h5' });
  assert.strictEqual(stored(b, 'ftv.last').id, 'h3');
  // the next start tunes that one
  const again = run(b, { withList: false });
  again.engine.emit('channels', fixture());
  assert.deepStrictEqual(again.tunes(), ['h3']);
  // an unplayable format: the same
  t.store.zapTo('h6');
  t.engine.emit('error', { code: 'UNSUPPORTED_FORMAT', channelId: 'h6', detail: '' });
  assert.strictEqual(stored(b, 'ftv.last').id, 'h3');
  // errors that pass leave the tuned channel as the start channel
  for (const code of ['TUNERS_BUSY', 'NETWORK_DOWN', 'NO_DATA', 'BOX_UNREACHABLE']) {
    t.store.zapTo('h7');
    t.engine.emit('error', { code, channelId: 'h7', detail: '' });
    assert.strictEqual(stored(b, 'ftv.last').id, 'h7', code);
  }
  // an error of another channel changes nothing
  t.engine.emit('error', { code: 'SCRAMBLED', channelId: 'h2', detail: '' });
  assert.strictEqual(stored(b, 'ftv.last').id, 'h7');
  // a channel that plays after all is stored again
  t.store.zapTo('h5');
  t.engine.emit('error', { code: 'SCRAMBLED', channelId: 'h5', detail: '' });
  assert.strictEqual(stored(b, 'ftv.last').id, 'h3');
  t.engine.emit('state', { phase: 'playing', channelId: 'h5' });
  assert.strictEqual(stored(b, 'ftv.last').id, 'h5');
});

test('settings of 1.0: "Senderlogos" on stays on, as the box maker\'s logos; off and a new installation are off', () => {
  const start = (put) => {
    const b = fakeBackend();
    Object.keys(put).forEach((k) => b.m.set(k, JSON.stringify({ v: 1, d: put[k] })));
    const t = run(b);
    t.b = b;
    return t;
  };
  const last = { id: 'h2', name: 'HD Sender 2', mux: 'm/2', kind: 'hd' };
  assert.strictEqual(start({ 'ftv.settings': { logos: true } }).s().set.logos, 1);
  assert.strictEqual(start({ 'ftv.settings': { logos: false }, 'ftv.last': last }).s().set.logos, 0);
  assert.strictEqual(start({ 'ftv.settings': { logos: 2 } }).s().set.logos, 2);
  assert.strictEqual(start({ 'ftv.settings': { logos: 3 } }).s().set.logos, 0);
  // used, and no setting ever changed: logos were on as delivered
  const used = start({ 'ftv.last': last });
  assert.strictEqual(used.s().set.logos, 1);
  used.store.zapTo('h3');
  assert.strictEqual(run(used.b).s().set.logos, 1);
  // a new installation is off, and still is at its second start
  const fresh = start({});
  assert.strictEqual(fresh.s().set.logos, 0);
  fresh.store.zapTo('h3');
  fresh.settle();
  assert.ok(stored(fresh.b, 'ftv.last'));
  assert.strictEqual(run(fresh.b).s().set.logos, 0);
});
