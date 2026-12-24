// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Test helpers for the store: fake clock/timers, fake engine, channel fixture.
const createStore = require('../js/state.js');

class FakeClock {
  constructor() { this.t = new Date(2026, 0, 1, 12, 0, 0).getTime(); this.seq = 0; this.timers = new Map(); }
  now() { return this.t; }
  setTimeout(fn, ms) { const id = ++this.seq; this.timers.set(id, { at: this.t + ms, fn }); return id; }
  clearTimeout(id) { this.timers.delete(id); }
  get pending() { return this.timers.size; }
  advance(ms) {
    const end = this.t + ms;
    for (;;) {
      let best = null, bestId = 0;
      for (const [id, tm] of this.timers) {
        if (tm.at <= end && (best === null || tm.at < best.at || (tm.at === best.at && id < bestId))) { best = tm; bestId = id; }
      }
      if (!best) break;
      this.timers.delete(bestId);
      this.t = Math.max(this.t, best.at);
      best.fn();
    }
    this.t = end;
  }
}

class FakeEngine {
  constructor() { this.sent = []; this.h = {}; }
  send(type, payload) { this.sent.push({ type, payload }); }
  on(type, fn) { (this.h[type] = this.h[type] || []).push(fn); }
  off(type, fn) { this.h[type] = (this.h[type] || []).filter((f) => f !== fn); }
  emit(type, payload) { (this.h[type] || []).slice().forEach((f) => f(payload)); }
  count(type) { return (this.h[type] || []).length; }
  of(type) { return this.sent.filter((m) => m.type === type).map((m) => m.payload); }
  clear() { this.sent.length = 0; }
}

function ch(id, num, name, kind, extra) {
  return Object.assign({ id, num, name, short: name.slice(0, 7), kind, mux: 'm/' + (num % 3), enc: false, logo: [] }, extra || {});
}

// Non-separate fixture: h1..h30 (nums 1..30, hd), s1,s2 (nums 31,32, sd), r1,r2 (201,202, radio).
function fixture(opts) {
  opts = opts || {};
  const hd = [], sd = [], radio = [];
  for (let i = 1; i <= 30; i++) hd.push(ch('h' + i, i, 'HD Sender ' + i, 'hd', i === 29 ? { enc: true } : {}));
  if (opts.separate) {
    sd.push(ch('s1', 101, 'SD Eins', 'sd'), ch('s2', 102, 'SD Zwei', 'sd'));
  } else {
    sd.push(ch('s1', 31, 'SD Eins', 'sd'), ch('s2', 32, 'SD Zwei', 'sd'));
  }
  radio.push(ch('r1', 201, 'Radio Eins', 'radio'), ch('r2', 202, 'Radio Zwei', 'radio'));
  const channels = hd.concat(sd, opts.radio === false ? [] : radio);
  const ids = (l) => l.map((c) => c.id);
  const rad = opts.radio === false ? [] : ids(radio);
  const lists = opts.separate
    ? { all: [], hd: ids(hd), sd: ids(sd), radio: rad }
    : { all: ids(hd.concat(sd)), hd: [], sd: [], radio: rad };
  return { channels, lists };
}

function setup(opts) {
  opts = opts || {};
  const clock = new FakeClock();
  const engine = new FakeEngine();
  const storage = opts.storage || (function () { const m = {}; return { get: (k) => (k in m ? m[k] : null), set: (k, v) => { m[k] = v; }, m }; })();
  const calls = { exit: 0 };
  const deps = Object.assign({
    engine, now: () => clock.now(), setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id), storage
  }, opts.deps || {});
  if (opts.exitApp) deps.exitApp = () => { calls.exit++; };
  const store = createStore(deps);
  store.start();
  const api = { store, clock, engine, storage, calls, fixture };
  if (opts.channels !== false) {
    engine.emit('channels', fixture(opts.fixture));
    engine.emit('state', { phase: 'playing', channelId: store.getState().tuned });
    clock.advance(0);
    engine.clear();
  }
  api.press = (...keys) => keys.forEach((k) => store.press(k));
  api.s = () => store.getState();
  api.tunes = () => engine.of('tune').map((p) => p.channelId);
  // let the infobar and toast go away
  api.settle = () => { clock.advance(20000); };
  return api;
}

module.exports = { FakeClock, FakeEngine, fixture, setup, createStore };
