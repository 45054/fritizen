// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// js/platform.js with fake `tizen` / `webapis` objects (work package U6).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
global.self = global;   // the browser scripts share one FTV namespace through `self`
const { FakeClock, FakeEngine, fixture } = require('./state.helpers.js');
['js/state.js', 'js/keys.js', 'js/platform.js', 'js/main.js'].forEach((f) => require(path.join('..', f)));
const FTV = global.FTV;
const platform = FTV.platform;

// A TV that reports `names` as supported keys.
function fakeTizen(names, opts) {
  opts = opts || {};
  const t = {
    registered: [], exited: 0,
    tvinputdevice: {
      getSupportedKeys: () => names.map((n, i) => ({ name: n, code: 400 + i })),
      registerKey: (n) => {
        if (opts.failKey === n) throw new Error('boom');
        t.registered.push(n);
      }
    },
    application: { getCurrentApplication: () => ({ exit: () => { t.exited++; if (opts.exitThrows) throw new Error('no exit'); } }) }
  };
  return t;
}

function fakeWebapis(opts) {
  opts = opts || {};
  const w = {
    calls: [],
    appcommon: {
      AppCommonScreenSaverState: { SCREEN_SAVER_OFF: 0, SCREEN_SAVER_ON: 1 },
      setScreenSaver: (state, ok, err) => {
        if (opts.throws) throw new Error('nope');
        w.calls.push(state);
        if (opts.fail) err({ code: 7 }); else ok();
      }
    }
  };
  return w;
}

function fakeDoc() {
  const d = { hidden: false, listeners: {} };
  d.addEventListener = (type, fn) => { (d.listeners[type] = d.listeners[type] || []).push(fn); };
  d.removeEventListener = (type, fn) => { d.listeners[type] = (d.listeners[type] || []).filter((f) => f !== fn); };
  d.fire = (type) => (d.listeners[type] || []).slice().forEach((f) => f({ type }));
  return d;
}

function fakeStore() {
  const s = { phase: 'idle', visible: [], ticks: 0, subs: [] };
  return {
    state: s,
    getState: () => s,
    subscribe(fn) { s.subs.push(fn); return () => { s.subs = s.subs.filter((f) => f !== fn); }; },
    setVisible(v) { s.visible.push(v); },
    tick() { s.ticks++; },
    setPhase(p) { s.phase = p; s.subs.slice().forEach((f) => f(s, null)); }
  };
}

test.beforeEach(() => { platform._reset(); delete global.tizen; delete global.webapis; });

test('registers exactly the wanted keys that the TV supports and reports the missing ones', () => {
  const supported = ['ChannelUp', 'ChannelDown', 'ColorF0Red', 'Info', 'Teletext', 'Tools', '0', '1'];
  global.tizen = fakeTizen(supported);
  const r = platform.init();
  const expected = FTV.keys.TIZEN_KEYS.filter((k) => supported.includes(k));
  assert.deepStrictEqual(r.registered, expected);
  assert.deepStrictEqual(global.tizen.registered, expected);
  assert.deepStrictEqual(r.missing, FTV.keys.TIZEN_KEYS.filter((k) => !supported.includes(k)));
  assert.ok(global.tizen.registered.includes('Teletext'), 'Teletext switches the technical page');
  assert.ok(!global.tizen.registered.includes('Tools'), 'keys we do not use are not registered');
  assert.deepStrictEqual(r.supported, supported);
  assert.strictEqual(r.codes.ChannelUp, 400);
  assert.deepStrictEqual(r.failed, []);
  assert.strictEqual(r.available, true);
  // a second init does not register again
  platform.init();
  assert.strictEqual(global.tizen.registered.length, expected.length);
});

test('the TV from the platform report supports all wanted keys', () => {
  const fs = require('node:fs');
  const report = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'spike', 'results', 'tv-platform-report.json'), 'utf8'));
  const names = report.keys.map((s) => s.split('=')[0]);
  global.tizen = fakeTizen(names);
  const r = platform.registerKeys();
  assert.deepStrictEqual(r.missing, []);
  assert.deepStrictEqual(r.registered, FTV.keys.TIZEN_KEYS);
});

test('a key that cannot be registered is reported as failed, the others are still registered', () => {
  global.tizen = fakeTizen(['ChannelUp', 'Info'], { failKey: 'ChannelUp' });
  const r = platform.registerKeys();
  assert.deepStrictEqual(r.registered, ['Info']);
  assert.strictEqual(r.failed.length, 1);
  assert.match(r.failed[0], /^ChannelUp/);
});

test('getSupportedKeys throwing is reported, not thrown', () => {
  global.tizen = { tvinputdevice: { getSupportedKeys: () => { throw new Error('SecurityError'); }, registerKey() {} } };
  const r = platform.registerKeys();
  assert.match(r.error, /SecurityError/);
  assert.deepStrictEqual(r.registered, []);
  assert.deepStrictEqual(r.missing, FTV.keys.TIZEN_KEYS);
});

test('without Tizen nothing throws and everything is a no-op', () => {
  const r = platform.init();
  assert.strictEqual(r.available, false);
  assert.deepStrictEqual(r.registered, []);
  assert.strictEqual(platform.getExitApp(), undefined);
  assert.strictEqual(platform.exit().ok, false);
  assert.strictEqual(platform.setScreenSaverOff(true).acted, false);
  const store = fakeStore();
  const doc = fakeDoc();
  const detach = platform.attach(store, doc);
  store.setPhase('playing');
  detach();
  const rep = platform.report();
  assert.strictEqual(rep.tizen, 'undefined');
  assert.strictEqual(rep.screensaver.available, false);
  assert.strictEqual(rep.exit.available, false);
  assert.doesNotThrow(() => JSON.stringify(rep));
});

test('exit calls the application exit; a failing exit is recorded', () => {
  global.tizen = fakeTizen([]);
  const exitApp = platform.getExitApp();
  assert.strictEqual(typeof exitApp, 'function');
  assert.strictEqual(exitApp(), true);   // the store waits for the app to end
  assert.strictEqual(global.tizen.exited, 1);
  assert.deepStrictEqual(platform.report().exit, { available: true, calls: 1, ok: true, error: null });

  global.tizen = fakeTizen([], { exitThrows: true });
  const origError = console.error;
  console.error = () => {};
  try {
    assert.strictEqual(platform.exit().ok, false);
    assert.strictEqual(platform.getExitApp()(), false);   // the store then shows its exited screen
  } finally { console.error = origError; }
  assert.match(platform.report().exit.error, /no exit/);
});

test('visibilitychange calls setVisible, and tick after the return', () => {
  const store = fakeStore();
  const doc = fakeDoc();
  platform.attach(store, doc);
  doc.hidden = true; doc.fire('visibilitychange');
  assert.deepStrictEqual(store.state.visible, [false]);
  assert.strictEqual(store.state.ticks, 0);
  doc.hidden = false; doc.fire('visibilitychange');
  assert.deepStrictEqual(store.state.visible, [false, true]);
  assert.strictEqual(store.state.ticks, 1);
});

test('detach removes the listener and gives the screensaver back', () => {
  global.webapis = fakeWebapis();
  const store = fakeStore();
  const doc = fakeDoc();
  const detach = platform.attach(store, doc);
  store.setPhase('playing');
  assert.deepStrictEqual(global.webapis.calls, [0]);
  detach();
  assert.deepStrictEqual(global.webapis.calls, [0, 1]);
  doc.hidden = true; doc.fire('visibilitychange');
  assert.deepStrictEqual(store.state.visible, []);
  assert.strictEqual(store.state.subs.length, 0);
});

test('screensaver: off while playing in the foreground, restored otherwise, only on change', () => {
  global.webapis = fakeWebapis();
  const store = fakeStore();
  const doc = fakeDoc();
  platform.attach(store, doc);
  assert.deepStrictEqual(global.webapis.calls, [], 'idle at the start: nothing to restore');
  store.setPhase('tuning');
  store.setPhase('waitPsi');
  store.setPhase('playing');
  assert.deepStrictEqual(global.webapis.calls, [0], 'one OFF for the whole tuning/playing run');
  doc.hidden = true; doc.fire('visibilitychange');
  assert.deepStrictEqual(global.webapis.calls, [0, 1], 'hidden: ON again');
  doc.hidden = false; store.setPhase('playing'); doc.fire('visibilitychange');
  assert.deepStrictEqual(global.webapis.calls, [0, 1, 0], 'back and playing: OFF');
  store.setPhase('error');
  assert.deepStrictEqual(global.webapis.calls, [0, 1, 0, 1]);
  store.setPhase('off');
  assert.deepStrictEqual(global.webapis.calls, [0, 1, 0, 1], 'nothing left to restore');
  const rep = platform.report().screensaver;
  assert.strictEqual(rep.available, true);
  assert.strictEqual(rep.calls.length, 4);
  assert.ok(rep.calls.every((c) => c.result === 'ok'));
});

test('screensaver: callbacks and exceptions of the API are recorded and never thrown', () => {
  global.webapis = fakeWebapis({ fail: true });
  assert.strictEqual(platform.setScreenSaverOff(true).acted, true);
  assert.match(platform.report().screensaver.calls[0].result, /code 7/);
  platform._reset();
  global.webapis = fakeWebapis({ throws: true });
  const r = platform.setScreenSaverOff(true);
  assert.strictEqual(r.acted, false);
  assert.match(r.error, /nope/);
  assert.strictEqual(platform.report().screensaver.state, null, 'a failed call is retried on the next change');
});

// ---- connection to the store through FTV.boot ----

function bootWith(doc, opts) {
  const clock = new FakeClock();
  const engine = new FakeEngine();
  FTV.app = null;
  const app = FTV.boot(Object.assign({
    doc, engine, attachKeys: false, storeDeps: { now: () => clock.now(), setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id) }
  }, opts || {}));
  engine.emit('channels', fixture());
  clock.advance(0);
  return { app, engine, clock };
}

test('boot on a TV: confirming the exit dialog ends the app and restores the screensaver', () => {
  global.tizen = fakeTizen(['ChannelUp']);
  global.webapis = fakeWebapis();
  const doc = Object.assign(fakeDoc(), { getElementById: () => null });
  const t = bootWith(doc);
  assert.deepStrictEqual(global.tizen.registered, ['ChannelUp'], 'keys registered at boot');
  t.engine.emit('state', { phase: 'playing', channelId: t.app.store.getState().tuned });
  assert.deepStrictEqual(global.webapis.calls, [0]);
  const store = t.app.store;
  t.clock.advance(20000);   // the infobar goes away; Back opens the menu, its last entry the exit dialog
  store.press('back');
  assert.strictEqual(store.getState().overlay, 'menu');
  store.press('up');
  store.press('ok');
  assert.strictEqual(store.getState().overlay, 'exit');
  store.press('left');      // from "Abbrechen" to "Beenden" (the selection wraps)
  store.press('ok');
  assert.strictEqual(global.tizen.exited, 1);
  assert.strictEqual(store.getState().exited, false, 'no "exited" screen when the app really ends');
  assert.deepStrictEqual(global.webapis.calls, [0, 1]);
  t.app.destroy();
});

test('boot on a TV: the Exit key asks first; confirming ends the app', () => {
  global.tizen = fakeTizen([]);
  const t = bootWith(Object.assign(fakeDoc(), { getElementById: () => null }));
  t.app.store.press('exit');
  assert.strictEqual(t.app.store.getState().overlay, 'exit');
  assert.strictEqual(global.tizen.exited, 0);
  t.app.store.press('right');
  t.app.store.press('ok');
  assert.strictEqual(global.tizen.exited, 1);
  t.app.destroy();
});

test('boot in a desktop browser: exitApp stays undefined and the exited screen appears', () => {
  const doc = Object.assign(fakeDoc(), { getElementById: () => null });
  const t = bootWith(doc);
  const store = t.app.store;
  store.press('exit');
  store.press('right');
  store.press('ok');
  assert.strictEqual(store.getState().exited, true);
  t.app.destroy();
});

test('boot passes visibility to the store: hidden stops the engine, shown tunes again', () => {
  const doc = Object.assign(fakeDoc(), { getElementById: () => null });
  const t = bootWith(doc);
  const store = t.app.store;
  t.engine.emit('state', { phase: 'playing', channelId: store.getState().tuned });
  t.engine.clear();
  doc.hidden = true; doc.fire('visibilitychange');
  assert.strictEqual(t.engine.of('stop').length, 1);
  assert.strictEqual(store.getState().phase, 'idle');
  doc.hidden = false; doc.fire('visibilitychange');
  assert.strictEqual(t.engine.of('tune').length, 1);
  t.app.destroy();
});

test('boot with platform: false does not touch tizen or the document', () => {
  global.tizen = fakeTizen(['ChannelUp']);
  const doc = Object.assign(fakeDoc(), { getElementById: () => null });
  const t = bootWith(doc, { platform: false });
  assert.deepStrictEqual(global.tizen.registered, []);
  assert.strictEqual((doc.listeners.visibilitychange || []).length, 0);
  t.app.destroy();
});

// ---- system load for the technical information page (U8) ----

// A TV whose systeminfo answers CPU readings from `loads` in turn (fractions 0..1).
function fakeSysinfo(loads, opts) {
  opts = opts || {};
  const si = { cpuCalls: 0, memCalls: 0, pending: [] };
  si.getAvailableMemory = () => { si.memCalls++; if (opts.memThrows) throw new Error('mem'); return opts.mem === undefined ? 412345678 : opts.mem; };
  si.getPropertyValue = (name, ok, err) => {
    assert.strictEqual(name, 'CPU');
    const load = loads[Math.min(si.cpuCalls, loads.length - 1)];
    si.cpuCalls++;
    if (opts.silent) return;                       // the callback never comes
    if (opts.fail) return err({ name: 'UnknownError' });
    ok({ load });
  };
  return { systeminfo: si };
}

test('readSystem: processor load in percent and free memory in MB; nulls without tizen.systeminfo', () => {
  let r = null;
  assert.strictEqual(platform.readSystem((v) => { r = v; }), false);
  assert.deepStrictEqual(r, { cpuPct: null, freeMemMB: null }, 'desktop browser');

  global.tizen = fakeSysinfo([0.174]);
  assert.strictEqual(platform.readSystem((v) => { r = v; }), true);
  assert.deepStrictEqual(r, { cpuPct: 17, freeMemMB: 412 });
  assert.strictEqual(platform.report().systeminfo, true);

  global.tizen = fakeSysinfo([0.5], { fail: true, memThrows: true });
  platform.readSystem((v) => { r = v; });
  assert.deepStrictEqual(r, { cpuPct: null, freeMemMB: null });
});

test('readSystem: a CPU callback that never comes ends after 2 s with what is known', () => {
  global.tizen = fakeSysinfo([0.3], { silent: true });
  const clock = new FakeClock();
  const got = [];
  platform.readSystem((v) => got.push(v), { setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id) });
  clock.advance(1999);
  assert.deepStrictEqual(got, []);
  clock.advance(1);
  assert.deepStrictEqual(got, [{ cpuPct: null, freeMemMB: 412 }]);
  clock.advance(10000);
  assert.strictEqual(got.length, 1, 'once only');
});

test('watchSystem: now, then every 3 s, not while the app is hidden, until stopped', () => {
  const tz = fakeSysinfo([0.1, 0.2, 0.3, 0.4, 0.5]);
  global.tizen = tz;
  const clock = new FakeClock();
  const doc = { hidden: false };
  const deps = { setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id), doc };
  const got = [];
  const stop = platform.watchSystem((v) => got.push(v.cpuPct), deps);
  assert.deepStrictEqual(got, [10]);
  clock.advance(2999);
  assert.deepStrictEqual(got, [10]);
  clock.advance(1);
  assert.deepStrictEqual(got, [10, 20]);
  doc.hidden = true;
  clock.advance(9000);
  assert.deepStrictEqual(got, [10, 20], 'nothing asked while hidden');
  assert.strictEqual(tz.systeminfo.cpuCalls, 2);
  doc.hidden = false;
  clock.advance(3000);
  assert.deepStrictEqual(got, [10, 20, 30]);
  stop();
  clock.advance(30000);
  assert.deepStrictEqual(got, [10, 20, 30]);
  assert.strictEqual(tz.systeminfo.cpuCalls, 3, 'no read after stop');
  assert.strictEqual(platform.SYSTEM_EVERY_MS, 3000);
});

test('watchSystem without tizen.systeminfo: one empty reading, no timer', () => {
  const clock = new FakeClock();
  const got = [];
  const stop = platform.watchSystem((v) => got.push(v), { setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id) });
  assert.deepStrictEqual(got, [{ cpuPct: null, freeMemMB: null }]);
  clock.advance(60000);
  assert.strictEqual(got.length, 1);
  stop();
});
