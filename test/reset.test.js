// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// The reset to the delivery state (js/reset.js, settings row "Zurücksetzen").
//
// The first part starts the whole app (every script of index.html but the renderers, the real
// engine, the real relay service on a fake box) over a localStorage and an IndexedDB that note
// every name used, uses it, resets it, and compares with a first start. It fails when the app
// starts to keep something the reset does not remove. The guard over the source text, for what
// such a run does not come by: test/reset.guard.test.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const env = require('./engine.env.js');
const { createIdb } = require('./fake-idb.js');
const { setup } = require('./state.helpers.js');
const P = require('../js/store.js');
const createReset = require('../js/reset.js');
const createStore = require('../js/state.js');
const FAKE = require('../dev/fake-tv.js');

const noWasm = fs.existsSync(env.WASM) ? false : 'wasm/channel_core.wasm is not built';

function createStorage() {
  const m = new Map();
  const s = {
    m, written: new Set(), refuse: null,
    get length() { return m.size; },
    key: (i) => Array.from(m.keys())[i],
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { s.written.add(k); m.set(k, String(v)); },
    removeItem: (k) => { if (s.refuse === k) throw new Error('refused'); m.delete(k); }
  };
  return s;
}

const SCRIPTS = Array.from(fs.readFileSync(path.join(env.ROOT, 'index.html'), 'utf8').matchAll(/<script src="(js\/[^"]+)">/g)).map((x) => x[1])
  .filter((f) => f !== 'js/engine.mock.js' && (f === 'js/ui/util.js' || !/^js\/ui\//.test(f)));

// One page load of the app on `disk` = { local, session, idb }.
function openPage(world, disk) {
  const doc = Object.assign(env.fakeDoc(), { readyState: 'loading', getElementById: () => ({}) });
  const page = { alive: true, reloads: 0, msgs: [] };
  const timers = new Set();
  const outer = {
    setTimeout: (fn, ms) => { const h = setTimeout(() => { timers.delete(h); if (page.alive) fn(); }, ms); timers.add(h); return h; },
    clearTimeout: (h) => { timers.delete(h); clearTimeout(h); }
  };
  const aborts = new Set();
  const win = Object.assign({
    console: { log() {}, info() {}, warn() {}, error: (...a) => page.msgs.push(a.map(String).join(' ')) },
    document: doc, location: { search: '', reload: () => { page.reloads += 1; } },
    localStorage: disk.local, sessionStorage: disk.session, indexedDB: disk.idb,
    fetch: (u, o) => {
      const c = new AbortController();
      aborts.add(c);
      if (o && o.signal) o.signal.addEventListener('abort', () => c.abort());
      return fetch(u, Object.assign({}, o, { signal: c.signal }));
    },
    AbortController, TextDecoder, TextEncoder, URL, URLSearchParams, WebAssembly, ArrayBuffer, Uint8Array, DataView, Promise, Error, Date,
    crypto: globalThis.crypto, performance: globalThis.performance,
    addEventListener() {}, removeEventListener() {},
    tizen: world.tizen(),
    FTV_ENGINE_CONFIG: { serviceBase: world.serviceBase, listBase: world.lists.base, wasmUrl: world.lists.base + 'wasm/channel_core.wasm', earlyStart: false, pingMs: 500, tablesReadMs: 300, keepEveryMs: 0 },
    FTV_LOGOS: true
  }, outer);
  win.self = win;
  FAKE.install(win, { avplay: { prepareBytes: 8192, runDelayMs: 100 } });
  vm.createContext(win);
  for (const f of SCRIPTS) {
    vm.runInContext(fs.readFileSync(path.join(env.ROOT, f), 'utf8'), win, { filename: f });
    if (f === 'js/logos.js') {
      // no canvas and no internet here: the server "has no logo", which the loader keeps in its
      // own store in IndexedDB as it keeps a picture
      const real = win.FTV.createLogoLoader;
      win.FTV.createLogoLoader = Object.assign((o) => real(Object.assign(o, {
        fetchFile: () => Promise.resolve({ status: 404, bytes: null }), raster: () => Promise.reject(new Error('no canvas')), toUrl: () => 'blob:x',
        warmDelayMs: 0, warmGapMs: 0
      })), real, { supported: () => true });
    }
  }
  page.FTV = win.FTV;
  page.app = win.FTV.boot({ doc, raf: false });
  page.store = page.app.store;
  page.s = () => page.store.getState();
  page.wait = (pred, what, ms) => env.waitFor(() => pred(page.s()), ms || 20000, what);
  page.playing = () => page.wait((s) => s.phase === 'playing', 'playing');
  page.press = (...k) => k.forEach((x) => { page.store.press(x); page.store.keyUp(x); });
  page.toRow = (key) => { page.press('blue'); while (page.store.setRows()[page.s().setRow].key !== key) page.press('down'); };
  // the page is gone, as at a reload or the end of the app: no timer, no request, no connection
  page.unload = () => {
    page.alive = false;
    timers.forEach(clearTimeout);
    try { win.webapis.avplay.close(); } catch (e) { /* not open */ }
    aborts.forEach((c) => c.abort());
    disk.idb.closeAll();
  };
  return page;
}

// What the viewer and the box see of a start.
const look = (page) => {
  const s = page.s();
  const snap = page.app.engine.real.snapshot();
  return JSON.parse(JSON.stringify({
    set: s.set, favs: s.favs, zapTab: s.zapTab, listTab: s.listTab, tuned: s.channels[s.tuned].name, order: s.order, prev: s.prev,
    overlay: s.overlay, reset: s.reset, error: s.error, box: snap.box, kept: snap.kept.loaded && snap.kept.loaded.bytes,
    channels: Object.keys(s.channels).length
  }));
};

async function withApp(fn) {
  const world = await env.startWorld({ svc: { key: 'claim', minTuneGapMs: 1500 }, listServer: { staticRoot: env.ROOT } });
  const disk = { local: createStorage(), session: createStorage(), idb: createIdb() };
  const pages = [];
  const open = () => { const p = openPage(world, disk); pages.push(p); return p; };
  try { await fn({ world, disk, open }); } finally {
    for (const p of pages.filter((x) => x.alive)) { p.app.engine.real.close(); await env.sleep(100); p.unload(); }
    await world.close();
  }
}

// Everything the app keeps, once: settings, favourites, last channel, list, key, programme data, logos.
async function use(page, disk) {
  await page.playing();
  page.press('right', 'right', 'up', 'ok', 'back');                          // a favourite
  page.toRow('buffer'); page.press('right', 'back');
  page.toRow('netOrder'); page.press('right', 'back');
  page.toRow('logos'); page.press('right', 'back');
  page.toRow('diag'); page.press('ok', 'back');
  await page.wait((s) => s.order !== null, 'the list by numbers');
  const sd = page.store.listFor('all').find((c) => c.name === 'Test SD');
  page.store.zapTo(sd.id);
  await page.wait((s) => s.phase === 'playing' && s.tuned === sd.id, 'the second channel');
  page.press('right', 'right', 'up', 'ok', 'back');                          // a second one, so the list can be zapped
  page.press('ok', 'right', 'ok');                                           // chosen in the favourites
  assert.strictEqual(page.s().zapTab, 'fav');
  await env.waitFor(() => disk.idb.records(P.KEPT.databases.epg) && disk.idb.records(P.KEPT.databases.logos), 15000, 'kept data');
}

test('reset: the whole app keeps nothing afterwards and starts like the first time', { skip: noWasm }, () => withApp(async ({ world, disk, open }) => {
  const first = open();
  await first.playing();
  const fresh = look(first);
  assert.deepStrictEqual([fresh.set.box, fresh.favs, fresh.kept], ['', {}, 0]);
  await use(first, disk);
  // the run came by everything on the list, and by nothing that is not on it
  for (const k of P.KEPT.keys) if (k !== 'ftv.probe') assert.ok(disk.local.m.has(k), k + ' was not used in this run');
  assert.deepStrictEqual(Array.from(disk.local.written).filter((k) => !P.KEPT.keys.includes(k)), [], 'localStorage keys missing in FTV.store.KEPT (js/store.js)');
  assert.deepStrictEqual(Array.from(disk.idb.opened).sort(), Object.values(P.KEPT.databases).sort(), 'databases missing in FTV.store.KEPT (js/store.js)');
  // what a measurement package installed under the same id left, and a newer version of the app
  disk.local.setItem('ftv.q1.state', '{}');
  disk.local.setItem('q1.ftv.favs', '{}');
  disk.local.setItem('ftv.settings', '{"v":99,"d":{}}');
  disk.local.setItem('someone.else', '1');

  const key = disk.local.getItem(P.KEPT.relayKey);
  first.toRow('reset');
  first.press('ok', 'right', 'ok');
  assert.strictEqual(first.s().reset.phase, 'run');
  first.press('back', 'ok', 'up');                                           // keys do nothing now
  first.store.setVisible(false);
  first.store.setVisible(true);
  await env.waitFor(() => first.reloads === 1, 15000, 'the reload');
  assert.deepStrictEqual(Array.from(disk.local.m.keys()), ['someone.else'], 'localStorage');
  assert.strictEqual(disk.session.m.size, 0, 'sessionStorage');
  assert.deepStrictEqual(Array.from(disk.idb.dbs.keys()), [], 'IndexedDB');
  // the box: every session ended before the page goes, none begun by the reset
  assert.strictEqual(world.box.openSessions().length, 0);
  assert.strictEqual(world.methods().filter((m) => m !== 'OPTIONS').pop(), 'TEARDOWN');
  const svc = world.svc;
  assert.deepStrictEqual([svc.key, svc.current, svc.facts, svc.lastError, svc.history.length, svc.box.host, svc.phase], [null, null, null, null, 0, env.BOX, 'idle']);
  // nothing the old page still has under way puts anything back
  await env.sleep(700);
  assert.deepStrictEqual([disk.local.m.size, disk.idb.dbs.size, svc.key], [1, 0, null]);
  first.unload();

  const second = open();
  await second.playing();
  assert.deepStrictEqual(look(second), fresh);
  assert.notStrictEqual(disk.local.getItem(P.KEPT.relayKey), key, 'a new key, taken by the service that went on running');
  assert.deepStrictEqual(first.msgs.concat(second.msgs), []);
  // a tune after the reset goes the normal way: the gap between two tunes holds across it
  const setups = world.box.log().filter((r) => r.method === 'SETUP').map((r) => r.at || r.t);
  const gap = setups[setups.length - 1] - setups[setups.length - 2];
  assert.ok(gap >= 1490, 'gap ' + gap);
}));

test('reset: right after a tune the next page\'s tune still waits for the gap', { skip: noWasm }, () => withApp(async ({ world, open }) => {
  const a = open();
  await a.playing();
  a.store.zapTo(a.store.listFor('all').find((c) => c.name === 'Test SD').id);
  await env.waitFor(() => world.methods().filter((m) => m === 'SETUP').length === 2, 8000, 'the second SETUP');
  a.toRow('reset');
  a.press('ok', 'right', 'ok');
  await env.waitFor(() => a.reloads === 1, 15000, 'the reload');
  a.unload();
  const b = open();
  await b.playing();
  const setups = world.box.log().filter((r) => r.method === 'SETUP').map((r) => r.at || r.t);
  assert.strictEqual(setups.length, 3);
  assert.ok(setups[2] - setups[1] >= 1490, 'gap ' + (setups[2] - setups[1]));
  assert.strictEqual(world.methods().filter((m) => m === 'PLAY').length, 3, 'one PLAY per SETUP');
}));

test('reset: a database that cannot be removed is named, the app starts again and can be used', { skip: noWasm }, () => withApp(async ({ disk, open }) => {
  const a = open();
  await use(a, disk);
  disk.idb.fail = { deleteDatabase: true, clear: true };
  a.toRow('reset');
  a.press('ok', 'right', 'ok');
  await a.wait((s) => s.reset && s.reset.phase === 'failed', 'the message');
  assert.deepStrictEqual(Array.from(a.s().reset.failed), ['epg', 'logos']);
  assert.match(a.store.resetView().text, /^Noch vorhanden: Programmdaten, Senderlogos\. Alles andere ist gelöscht\./);
  assert.strictEqual(a.reloads, 0, 'the message is read first');
  assert.strictEqual(disk.local.m.size, 0, 'the rest is gone');
  a.press('ok');
  assert.strictEqual(a.reloads, 1);
  a.unload();
  disk.idb.fail = {};
  const b = open();
  await b.playing();
  assert.deepStrictEqual(Object.keys(b.s().favs), []);
  // and once more, now with success
  b.toRow('reset');
  b.press('ok', 'right', 'ok');
  await env.waitFor(() => b.reloads === 1, 15000, 'the reload');
  assert.strictEqual(disk.idb.dbs.size, 0);
}));

test('reset: a service that does not confirm keeps its key valid, so the app still plays', { skip: noWasm }, () => withApp(async ({ world, disk, open }) => {
  const a = open();
  await a.playing();
  const key = disk.local.getItem(P.KEPT.relayKey);
  world.svc.reset = (cb) => cb({ ok: false, status: 500, error: { code: 'INTERNAL', detail: 'test' } });
  a.toRow('reset');
  a.press('ok', 'right', 'ok');
  await a.wait((s) => s.reset && s.reset.phase === 'failed', 'the message');
  assert.deepStrictEqual(Array.from(a.s().reset.failed), ['service']);
  assert.deepStrictEqual(Array.from(disk.local.m), [[P.KEPT.relayKey, key]]);
  assert.strictEqual(world.box.openSessions().length, 0, 'the stream ended all the same');
  a.press('ok');
  a.unload();
  await open().playing();
}));

test('reset: without a running service there is nothing to forget there', { skip: noWasm }, () => withApp(async ({ world, disk, open }) => {
  const a = open();
  await a.playing();
  world.tizen = () => ({});
  await world.killService();
  a.toRow('reset');
  a.press('ok', 'right', 'ok');
  await env.waitFor(() => a.reloads === 1, 20000, 'the reload');
  assert.strictEqual(disk.local.m.size, 0);
}));

// ---------------------------------------------------------------- js/reset.js by itself

function kit(over) {
  const local = createStorage(), idb = createIdb();
  P.KEPT.keys.forEach((k) => local.setItem(k, 'x'));
  const order = [];
  const deps = Object.assign({
    win: { localStorage: local, indexedDB: idb },
    storage: { close: () => order.push('storage') },
    engine: { reset: () => { order.push('engine'); return Promise.resolve({ keep: true, service: true }); } },
    logos: { stop: () => order.push('logos stop'), wipe: () => { order.push('logos wipe'); return Promise.resolve(true); } },
    limits: { engine: 60, wipe: 60, drop: 60, dropEmpty: 60 }
  }, over || {});
  return { local, idb, order, reset: createReset(deps) };
}

test('reset.js: the order, and one run however often it is asked', async () => {
  const k = kit();
  const p = k.reset();
  assert.strictEqual(k.reset(), p);
  assert.deepStrictEqual(await p, { failed: [] });
  assert.deepStrictEqual(k.order, ['storage', 'logos stop', 'engine', 'logos wipe']);
  assert.strictEqual(k.local.m.size, 0);
});

test('reset.js: a step that hangs, throws or rejects is named and does not stop the others', async () => {
  const never = () => new Promise(() => {});
  let k = kit({ engine: { reset: never } });
  assert.deepStrictEqual(await k.reset(), { failed: ['service'] });
  assert.deepStrictEqual(Array.from(k.local.m.keys()), [P.KEPT.relayKey]);
  k = kit({ engine: { reset() { throw new Error('no'); } } });
  assert.deepStrictEqual(await k.reset(), { failed: ['service'] });
  k = kit({ logos: { stop() {}, wipe: () => Promise.reject(new Error('no')) } });
  assert.deepStrictEqual(await k.reset(), { failed: [] }, 'deleted all the same');
  k = kit({ logos: { stop() {}, wipe: never } });
  k.idb.fail.deleteDatabase = true;
  assert.deepStrictEqual(await k.reset(), { failed: ['logos'] }, 'emptied is enough for the programme data');
  k = kit();
  k.local.refuse = 'ftv.favs';
  assert.deepStrictEqual(await k.reset(), { failed: ['settings'] });
  assert.deepStrictEqual(Array.from(k.local.m.keys()), ['ftv.favs']);
  // a page without storage has nothing to remove
  k = kit({ win: { get localStorage() { throw new Error('SecurityError'); }, get indexedDB() { throw new Error('SecurityError'); } } });
  assert.deepStrictEqual(await k.reset(), { failed: [] });
});

test('reset.js: a connection that stays open: the emptied store counts, the database goes with the page', async () => {
  const k = kit();
  const open = k.idb.open(P.KEPT.databases.epg, 1);
  await new Promise((r) => { open.onsuccess = r; });
  assert.deepStrictEqual(await k.reset(), { failed: [] });
  assert.ok(k.idb.dbs.has(P.KEPT.databases.epg));
  k.idb.closeAll();
  assert.ok(!k.idb.dbs.has(P.KEPT.databases.epg));
});

test('kept programme data and logos: what is stored at the same moment as the wipe does not come back', async () => {
  const idb = createIdb();
  const keep = require('../js/engine/keep.js')({ indexedDB: idb });
  const cache = require('../js/logos.js').idbCache({ indexedDB: idb });
  await keep.save(new ArrayBuffer(4), {});
  await cache.put({ k: 'a' });
  assert.deepStrictEqual([idb.records(P.KEPT.databases.epg), idb.records(P.KEPT.databases.logos)], [1, 1]);
  const all = [keep.save(new ArrayBuffer(4), {}), cache.put({ k: 'b' }), keep.wipe(), cache.wipe(), keep.save(new ArrayBuffer(8), {}), cache.put({ k: 'c' })];
  assert.deepStrictEqual((await Promise.all(all)).slice(2), [true, true, false, null]);
  assert.deepStrictEqual([idb.records(P.KEPT.databases.epg), idb.records(P.KEPT.databases.logos)], [0, 0]);
  assert.deepStrictEqual([await keep.load(), await cache.get('a')], [undefined, null]);
});

test('store wrapper: nothing is written after close()', () => {
  const b = createStorage();
  const kv = P.create({ backend: b });
  assert.strictEqual(kv.set('ftv.tab', 'all'), true);
  kv.close();
  b.m.clear();
  assert.strictEqual(kv.set('ftv.tab', 'fav'), false);
  assert.strictEqual(b.m.size, 0);
});

// ---------------------------------------------------------------- the question and the store

function asked(deps) {
  const calls = { reset: 0, reload: 0 };
  let answer;
  const t = setup({ deps: Object.assign({
    reset: () => { calls.reset++; return new Promise((r) => { answer = r; }); },
    reload: () => { calls.reload++; return true; }
  }, deps) });
  t.press('blue', 'up', 'up', 'ok');
  t.engine.clear();
  return Object.assign(t, { calls, answer: async (v) => { answer(v); await new Promise(setImmediate); } });
}

test('question: "Abbrechen" is chosen first; it and Back lead to the row, nothing is done', () => {
  const t = asked();
  for (const leave of [['ok'], ['back'], ['right', 'left', 'ok'], ['right', 'back']]) {
    assert.deepStrictEqual([t.s().overlay, t.s().resetSel, t.store.screen()], ['reset', 0, 'reset']);
    const v = t.store.resetView();
    assert.deepStrictEqual(v.buttons, ['Abbrechen', 'Zurücksetzen']);
    ['Einstellungen', 'FRITZ!Box-Adresse', 'Favoriten', 'Programmdaten', 'Senderlogos', 'bleibt installiert', 'an der FRITZ!Box ändert sich nichts'].forEach((w) => assert.ok(v.text.includes(w), w));
    t.press(...leave);
    assert.strictEqual(t.s().overlay, 'settings');
    assert.strictEqual(t.store.setRows()[t.s().setRow].key, 'reset');
    t.press('ok');
  }
  assert.deepStrictEqual(t.calls, { reset: 0, reload: 0 });
});

test('store: while the reset runs nothing changes and nothing is stored', async () => {
  const t = asked();
  const writes = [];
  t.storage.set = (k) => writes.push(k);
  t.press('right', 'ok');
  assert.deepStrictEqual([t.calls.reset, t.s().phase, t.s().overlay], [1, 'off', 'reset']);
  assert.strictEqual(t.clock.pending, 0, 'no timer of the interface runs on');
  const before = t.s();
  createStore.BASE_KEYS.concat('exit', 'blue', 'diag', 'chup', 'd1').forEach((k) => t.press(k));
  t.engine.emit('channels', t.fixture());
  t.engine.emit('state', { phase: 'playing', channelId: 'h1' });
  t.engine.emit('error', { code: 'NO_DATA', detail: '', channelId: 'h1' });
  t.engine.emit('box', { address: '10.1.2.3', name: 'x', was: '' });
  t.store.setLogos({ a: { u: 'x', s: '', p: false } });
  t.store.zapTo('h2');
  t.store.setBox('');
  t.store.setVisible(false);
  t.store.setVisible(true);
  t.store.tick();
  assert.strictEqual(t.s(), before);
  assert.deepStrictEqual([writes, t.engine.sent], [[], []]);
  await t.answer({ failed: [] });
  assert.strictEqual(t.calls.reload, 1);
  // the page is still here: the viewer is told, OK tries once more
  t.clock.advance(createStore.TIMINGS.RELOAD_WAIT);
  assert.strictEqual(t.s().reset.phase, 'stay');
  t.press('back');
  t.press('ok');
  assert.strictEqual(t.calls.reload, 2);
});

test('store: a failed reset says what is left, OK starts the app again; a reset that rejects names everything', async () => {
  const t = asked();
  t.press('right', 'ok');
  await t.answer({ failed: ['logos'] });
  assert.match(t.store.resetView().text, /^Noch vorhanden: Senderlogos\. /);
  assert.deepStrictEqual(t.store.resetView().buttons, ['Neu starten']);
  assert.strictEqual(t.calls.reload, 0);
  t.press('ok');
  assert.strictEqual(t.calls.reload, 1);

  const u = asked({ reset: () => Promise.reject(new Error('no')), reload: () => false });
  u.press('right', 'ok');
  await new Promise(setImmediate);
  assert.deepStrictEqual(u.s().reset.failed, ['settings', 'epg', 'logos', 'service']);
  u.press('ok');
  assert.strictEqual(u.s().reset.phase, 'stay', 'a reload that fails is said at once');
});
