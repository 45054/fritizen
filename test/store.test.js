// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// js/store.js: the storage wrapper (feature detection, memory fallback, versioned JSON, guards,
// write errors) and the pure rules for stored settings and channel references (re-mapping).
const test = require('node:test');
const assert = require('node:assert');
const S = require('../js/store.js');

// A localStorage-like object over a plain map. opts: { failWrites, failReads, quotaChars }.
function fakeBackend(opts) {
  opts = opts || {};
  const m = new Map();
  return {
    m, opts,
    getItem(k) { if (opts.failReads) throw new Error('read denied'); return m.has(k) ? m.get(k) : null; },
    setItem(k, v) {
      if (opts.failWrites) throw new Error('QuotaExceededError');
      if (opts.quotaChars !== undefined && v.length > opts.quotaChars) throw new Error('QuotaExceededError');
      m.set(k, String(v));
    },
    removeItem(k) { m.delete(k); }
  };
}

test('store: a value written by one wrapper is read by a second one on the same backend (restart)', () => {
  const b = fakeBackend();
  const a = S.create({ backend: b });
  assert.strictEqual(a.status().persistent, true);
  assert.strictEqual(a.set('ftv.settings', { profile: 1, box: '192.168.178.1' }), true);
  const again = S.create({ backend: b });
  assert.deepStrictEqual(again.get('ftv.settings'), { profile: 1, box: '192.168.178.1' });
  assert.strictEqual(again.get('ftv.nothing'), null);
});

test('store: values are JSON in a version envelope, and the probe key is not left behind', () => {
  const b = fakeBackend();
  const kv = S.create({ backend: b });
  kv.set('ftv.tab', 'fav');
  assert.strictEqual(b.m.get('ftv.tab'), '{"v":1,"d":"fav"}');
  assert.deepStrictEqual([...b.m.keys()], ['ftv.tab']);
});

test('store: an unchanged value is not written again', () => {
  const b = fakeBackend();
  let writes = 0;
  const orig = b.setItem;
  const kv = S.create({ backend: b });
  b.setItem = (k, v) => { writes++; return orig.call(b, k, v); };
  kv.set('ftv.tab', 'all'); kv.set('ftv.tab', 'all'); kv.set('ftv.tab', 'fav');
  assert.strictEqual(writes, 2);
});

test('store: broken content reads as null and is replaced by the next write', () => {
  const b = fakeBackend();
  const errors = [];
  const kv = S.create({ backend: b, onError: (msg, key) => errors.push(key) });
  for (const bad of ['{not json', '', 'null', '42', '"text"', '[]', '{"v":"1","d":1}', '{"v":0,"d":1}', '{"v":1.5,"d":1}', '{"v":1}', '{"d":1}']) {
    b.m.set('ftv.x', bad);
    assert.strictEqual(kv.get('ftv.x'), null, 'content: ' + bad);
  }
  assert.ok(errors.length >= 10);
  assert.strictEqual(kv.set('ftv.x', { ok: true }), true);
  assert.deepStrictEqual(S.create({ backend: b }).get('ftv.x'), { ok: true });
});

test('store: oversized content is ignored on read and refused on write', () => {
  const b = fakeBackend();
  const kv = S.create({ backend: b, maxChars: 200 });
  b.m.set('ftv.big', JSON.stringify({ v: 1, d: 'x'.repeat(500) }));
  assert.strictEqual(kv.get('ftv.big'), null);
  assert.strictEqual(kv.set('ftv.big', 'y'.repeat(500)), false);
  assert.strictEqual(b.m.get('ftv.big').length > 500, true, 'the old content is not touched by a refused write');
  assert.strictEqual(kv.set('ftv.big', 'small'), true);
  assert.strictEqual(kv.get('ftv.big'), 'small');
  assert.ok(S.create({ backend: fakeBackend() }).status().errors === 0);
});

test('store: content of a newer version is left alone: reads give null, writes are refused', () => {
  const b = fakeBackend();
  const future = '{"v":2,"d":{"profile":1,"extra":true}}';
  b.m.set('ftv.settings', future);
  const kv = S.create({ backend: b });
  assert.strictEqual(kv.set('ftv.settings', { profile: 0 }), false);   // write before any read
  assert.strictEqual(kv.get('ftv.settings'), null);
  assert.deepStrictEqual(kv.status().newer, ['ftv.settings']);
  kv.remove('ftv.settings');
  assert.strictEqual(b.m.get('ftv.settings'), future);
  assert.strictEqual(kv.set('ftv.favs', []), true);                    // other keys are fine
});

test('store: a storage that throws on write does not throw; the value stays for this run', () => {
  const b = fakeBackend();
  const kv = S.create({ backend: b });
  assert.strictEqual(kv.set('ftv.tab', 'all'), true);
  b.opts.failWrites = true;
  let r;
  assert.doesNotThrow(() => { r = kv.set('ftv.tab', 'radio'); });
  assert.strictEqual(r, false);
  assert.strictEqual(kv.get('ftv.tab'), 'radio');                       // memory
  assert.deepStrictEqual(kv.status().unsaved, ['ftv.tab']);
  assert.match(kv.status().lastError, /write failed/);
  assert.strictEqual(b.m.get('ftv.tab'), '{"v":1,"d":"all"}');       // the backend still has the old one
  b.opts.failWrites = false;
  assert.strictEqual(kv.set('ftv.tab', 'radio'), true);                 // the next write goes through
  assert.deepStrictEqual(kv.status().unsaved, []);
  assert.strictEqual(S.create({ backend: b }).get('ftv.tab'), 'radio');
});

test('store: a quota error on a long value does not stop shorter ones; a throwing onError is harmless', () => {
  const b = fakeBackend({ quotaChars: 60 });
  const kv = S.create({ backend: b, onError: () => { throw new Error('logger broke'); } });
  assert.doesNotThrow(() => kv.set('ftv.favs', [{ id: 'a'.repeat(100) }]));
  assert.strictEqual(kv.set('ftv.tab', 'hd'), true);
});

test('store: values that cannot be serialised do not throw', () => {
  const kv = S.create({ backend: fakeBackend() });
  const loop = {}; loop.self = loop;
  assert.strictEqual(kv.set('ftv.a', loop), false);
  assert.strictEqual(kv.set('ftv.b', undefined), false);
  assert.strictEqual(kv.get('ftv.a'), null);
});

test('store: a read that throws gives null', () => {
  const b = fakeBackend();
  const kv = S.create({ backend: b });
  kv.set('ftv.tab', 'hd');
  b.opts.failReads = true;
  assert.doesNotThrow(() => assert.strictEqual(kv.get('ftv.tab'), null));
});

test('store: memory fallback without a backend, or with one that does not store', () => {
  const none = S.create({});
  assert.strictEqual(none.status().persistent, false);
  assert.strictEqual(none.set('ftv.tab', 'sd'), false);                 // not persisted ...
  assert.strictEqual(none.get('ftv.tab'), 'sd');                        // ... but kept for this run
  none.set('ftv.tab', 'fav');
  assert.strictEqual(none.get('ftv.tab'), 'fav');
  assert.strictEqual(S.create({}).get('ftv.tab'), null);                // and gone with the next one
  // setItem throws from the start (storage disabled)
  const off = S.create({ backend: fakeBackend({ failWrites: true }) });
  assert.strictEqual(off.status().persistent, false);
  off.set('ftv.last', { id: 'x' });
  assert.deepStrictEqual(off.get('ftv.last'), { id: 'x' });
  // a backend that accepts writes but returns nothing
  const lossy = S.create({ backend: { getItem: () => null, setItem() {}, removeItem() {} } });
  assert.strictEqual(lossy.status().persistent, false);
  // not a storage at all
  assert.strictEqual(S.create({ backend: { getItem: 1 } }).status().persistent, false);
});

test('store: defaultBackend survives a window whose localStorage property throws', () => {
  const win = {}; Object.defineProperty(win, 'localStorage', { get() { throw new Error('SecurityError'); } });
  assert.strictEqual(S.defaultBackend(win), null);
  assert.strictEqual(S.defaultBackend({}), null);
  assert.strictEqual(S.defaultBackend(null), null);
  const b = fakeBackend();
  assert.strictEqual(S.defaultBackend({ localStorage: b }), b);
});

test('settings: only values that fit the schema are taken, the rest leaves the default', () => {
  const schema = { box: { type: 'string', max: 10 }, radio: { type: 'boolean' }, profile: { type: 'choice', values: [0, 1] } };
  assert.deepStrictEqual(S.sanitizeSettings({ box: 'fritz.box', radio: false, profile: 1, other: 7 }, schema), { box: 'fritz.box', radio: false, profile: 1 });
  assert.deepStrictEqual(S.sanitizeSettings({ box: 'x'.repeat(11), radio: 'no', profile: 2 }, schema), {});
  assert.deepStrictEqual(S.sanitizeSettings({ profile: '1' }, schema), {});
  for (const bad of [null, undefined, 5, 'x', [], [1]]) assert.deepStrictEqual(S.sanitizeSettings(bad, schema), {});
});

test('references: wrong shapes are ignored, bad entries dropped, duplicates merged', () => {
  for (const bad of [null, undefined, {}, { h3: true }, 'h3', 7]) assert.strictEqual(S.cleanRefs(bad), null);
  const refs = S.cleanRefs([
    { id: 'a', name: 'A', mux: '1/x', kind: 'hd' }, { id: 'a', name: 'dup' }, 'b', { name: 'no id' }, null, 7, { id: '' },
    { id: 'c', name: 5, mux: [], kind: 'tv', miss: -1, sep: 'yes' }, { id: 'd', miss: 3, sep: true }
  ]);
  assert.deepStrictEqual(refs, [
    { id: 'a', name: 'A', mux: '1/x', kind: 'hd' }, { id: 'b', name: '', mux: '', kind: '' },
    { id: 'c', name: '', mux: '', kind: '' }, { id: 'd', name: '', mux: '', kind: '', sep: true, miss: 3 }
  ]);
  assert.deepStrictEqual(S.cleanRef('h7'), { id: 'h7', name: '', mux: '', kind: '' });
  assert.strictEqual(S.cleanRef({ id: 'x'.repeat(501) }), null);
});

// ---- re-mapping ---------------------------------------------------------------------------------
const ch = (id, name, mux, kind) => ({ id, name, mux, kind: kind || 'hd', num: 1 });
const ref = (id, name, mux, kind, extra) => Object.assign({ id, name, mux, kind: kind || 'hd' }, extra || {});

test('re-mapping: channels named like properties of every object are channels like any other', () => {
  const names = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'];
  const list = names.map((n, i) => ch('id' + i, n, '100/x'));
  const r = S.resolveRefs(names.map((n) => ref('gone-' + n, n, '100/x')), list);
  assert.deepStrictEqual(r.matched.map((x) => x.channel.name), names);
  const byId = S.resolveRefs([ref('__proto__', 'x', '1/x'), ref('constructor', 'y', '1/x')], [ch('__proto__', 'x', '1/x'), ch('constructor', 'y', '1/x')]);
  assert.deepStrictEqual(byId.matched.map((x) => [x.channel.id, x.how]), [['__proto__', 'id'], ['constructor', 'id']]);
  assert.deepStrictEqual(S.cleanRefs([{ id: '__proto__', name: 'a' }, { id: 'constructor', name: 'b' }, { id: '__proto__', name: 'c' }]).map((x) => x.id), ['__proto__', 'constructor']);
});

test('re-mapping: a stored id that is in the list is the channel', () => {
  const r = S.resolveRefs([ref('a=1', 'Eins', '100/x')], [ch('a=1', 'Eins', '100/x'), ch('b=1', 'Zwei', '100/x')]);
  assert.deepStrictEqual(r.matched.map((x) => [x.channel.id, x.how]), [['a=1', 'id']]);
  assert.strictEqual(r.changed, false);
});

test('re-mapping: new ids after a rescan are found by name and multiplex; the reference follows', () => {
  const stored = [ref('old1', 'ZDF HD', '450/dvbc/256qam/6900'), ref('old2', 'arte HD', '330/dvbc/256qam/6900')];
  const list = [ch('n1', 'ZDF HD', '450/dvbc/256qam/6900'), ch('n2', 'arte HD', '330/dvbc/256qam/6900'), ch('n3', 'ZDF HD', '338/dvbc/256qam/6900')];
  const r = S.resolveRefs(stored, list);
  assert.deepStrictEqual(r.matched.map((x) => [x.channel.id, x.how]), [['n1', 'name+mux'], ['n2', 'name+mux']]);   // n3 has the name but another multiplex
  assert.deepStrictEqual(r.refs.map((x) => x.id), ['n1', 'n2']);
  assert.strictEqual(r.changed, true);
});

test('re-mapping: the same name and multiplex twice is told apart by kind; still twice is no match', () => {
  const list = [ch('h', 'Das Erste', '1/x', 'hd'), ch('s', 'Das Erste', '1/x', 'sd')];
  assert.strictEqual(S.resolveRefs([ref('old', 'Das Erste', '1/x', 'sd')], list).matched[0].channel.id, 's');
  const same = [ch('h1', 'Eins', '1/x', 'hd'), ch('h2', 'Eins', '1/x', 'hd')];
  const r = S.resolveRefs([ref('old', 'Eins', '1/x', 'hd')], same);
  assert.deepStrictEqual(r.matched, []);
  assert.strictEqual(r.refs.length, 1);                                  // kept
});

test('re-mapping: a name alone is enough when exactly one channel has it (the channel changed multiplex)', () => {
  const r = S.resolveRefs([ref('old', 'RBB Brandenburg HD', '450/x')], [ch('n', 'rbb  Brandenburg HD', '538/x'), ch('o', 'Anderer', '450/x')]);
  assert.deepStrictEqual(r.matched.map((x) => [x.channel.id, x.how]), [['n', 'name']]);   // case and blanks do not matter
  const two = S.resolveRefs([ref('old', 'Eins', '450/x')], [ch('a', 'Eins', '1/x'), ch('b', 'Eins', '2/x')]);
  assert.deepStrictEqual(two.matched, []);                                // two with that name, none in the old multiplex
});

test('re-mapping: a channel serves one reference only; an exact id is never taken away', () => {
  const list = [ch('a', 'Eins', '1/x'), ch('b', 'Zwei', '1/x')];
  const r = S.resolveRefs([ref('a', 'Eins', '1/x'), ref('gone', 'Eins', '1/x')], list);
  assert.deepStrictEqual(r.matched.map((x) => x.channel.id), ['a']);
  assert.strictEqual(r.refs.length, 2);
  // the stale reference is first in the stored list but the id match still wins
  const r2 = S.resolveRefs([ref('gone', 'Eins', '1/x'), ref('a', 'Eins', '1/x')], list);
  assert.deepStrictEqual(r2.matched.map((x) => [x.ref.id, x.how]), [['a', 'id']]);
});

test('re-mapping: no match keeps the reference (not shown), counts a missing start, drops at 30', () => {
  const list = [ch('a', 'Eins', '1/x')];
  let refs = [ref('gone', 'Verschwunden', '9/x'), ref('a', 'Eins', '1/x')];
  const first = S.resolveRefs(refs, list, { count: true, radio: true });
  assert.deepStrictEqual(first.matched.map((x) => x.channel.id), ['a']);
  assert.deepStrictEqual(first.refs[0], ref('gone', 'Verschwunden', '9/x', 'hd', { miss: 1 }));
  refs = first.refs;
  for (let i = 2; i < S.MAX_MISSING_STARTS; i++) refs = S.resolveRefs(refs, list, { count: true, radio: true }).refs;
  assert.strictEqual(refs[0].miss, 29);
  const last = S.resolveRefs(refs, list, { count: true, radio: true });
  assert.deepStrictEqual(last.dropped.map((x) => x.id), ['gone']);
  assert.deepStrictEqual(last.refs.map((x) => x.id), ['a']);
  const nocount = S.resolveRefs(refs, list, { count: false });          // later lists of the same run
  assert.strictEqual(nocount.refs[0].miss, 29);
});

test('re-mapping: a channel that comes back is found and its miss count is gone', () => {
  const r = S.resolveRefs([ref('x', 'Eins', '1/x', 'hd', { miss: 12 })], [ch('x', 'Eins', '1/x')], { count: true });
  assert.deepStrictEqual(r.refs, [ref('x', 'Eins', '1/x')]);
});

test('re-mapping: lists that were not asked for are not counted (radio off, separate variants in the plain list)', () => {
  const list = [ch('a', 'Eins', '1/x')];
  const refs = [ref('r', 'Radio', '2/x', 'radio'), ref('s', 'Eins SD', '1/x', 'sd', { sep: true }), ref('g', 'Weg', '3/x')];
  const r = S.resolveRefs(refs, list, { count: true, radio: false, separate: false });
  assert.deepStrictEqual(r.refs.map((x) => x.miss), [undefined, undefined, 1]);
  const sepOn = S.resolveRefs(refs, list, { count: true, radio: true, separate: true });
  assert.deepStrictEqual(sepOn.refs.map((x) => x.miss), [1, 1, 1]);
});

test('re-mapping: an empty name never matches by name', () => {
  assert.deepStrictEqual(S.resolveRefs([ref('x', '', '1/x')], [ch('y', '', '1/x')]).matched, []);
});
