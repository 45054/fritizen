// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// The store (js/state.js) driven by the mock engine (js/engine.mock.js) on one fake clock.
// Each half has its own unit tests against a stand-in; these tests check that the two agree
// on the engine contract (docs/engine-interface.md).
const test = require('node:test');
const assert = require('node:assert');
const createStore = require('../js/state.js');
const createMockEngine = require('../js/engine.mock.js');
const { FakeClock } = require('./state.helpers.js');

function setup(settings) {
  const clock = new FakeClock();
  const timing = {
    now: () => clock.now(),
    setTimeout: (f, ms) => clock.setTimeout(f, ms),
    clearTimeout: (id) => clock.clearTimeout(id)
  };
  const errors = [];
  const mock = createMockEngine(Object.assign({ random: () => 0.5, onError: (e) => errors.push(e) }, timing));
  // the mock engine, with a record of what the store sends
  const sent = [];
  const engine = {
    send: (type, payload) => { sent.push({ type, payload }); return mock.send(type, payload); },
    on: mock.on, off: mock.off, mock: mock.mock, teletext: mock.teletext
  };
  const phases = [];
  engine.on('state', (m) => phases.push(m.phase));
  const store = createStore(Object.assign({ engine, settings: settings || {} }, timing));
  store.start();
  const api = { clock, engine, store, phases, errors, sent, raw: mock };
  api.of = (type) => sent.filter((m) => m.type === type).map((m) => m.payload);
  api.s = () => store.getState();
  api.press = (...keys) => keys.forEach((k) => store.press(k));
  api.cur = () => api.s().channels[api.s().tuned];
  // start, load the list, play the first channel
  api.boot = () => { clock.advance(3000); assert.strictEqual(api.s().phase, 'playing'); phases.length = 0; };
  api.done = () => { assert.deepStrictEqual(errors, []); store.destroy(); engine.mock.reset(); };
  return api;
}

test('integration: start loads the list and plays channel 1 through all tune phases', () => {
  const t = setup();
  assert.strictEqual(t.s().phase, 'idle');
  t.clock.advance(149);
  assert.strictEqual(Object.keys(t.s().channels).length, 0);
  t.clock.advance(1);
  // 29 TV channels + 8 radio channels, no SD duplicates without separate lists
  assert.strictEqual(Object.keys(t.s().channels).length, 37);
  assert.strictEqual(t.s().lists.all.length, 29);
  assert.strictEqual(t.s().lists.radio.length, 8);
  assert.strictEqual(t.cur().num, 1);
  assert.strictEqual(t.s().phase, 'tuning');
  assert.strictEqual(t.s().tracks, null);
  t.clock.advance(3000);
  assert.deepStrictEqual(t.phases, ['tuning', 'waitPsi', 'waitKeyframe', 'playing']);
  const s = t.s();
  assert.strictEqual(s.phase, 'playing');
  assert.strictEqual(s.error, null);
  assert.strictEqual(s.tracks.channelId, s.tuned);
  assert.strictEqual(s.tracks.video.codec, 'h264');
  assert.ok(s.zap.ms >= 880 && s.zap.ms <= 1260, 'zap time from firstFrame: ' + s.zap.ms);
  assert.strictEqual(s.zap.same, false);
  assert.strictEqual(s.epg[s.tuned].status, 'full');
  assert.strictEqual(s.epg[s.tuned].events.length, 6);
  assert.strictEqual(store_programmes(t).length, 6);
  assert.ok(s.stats && s.stats.kbps > 0);
  assert.ok(s.signal && s.signal.lock === true);
  t.done();
});

function store_programmes(t) { return t.store.programmes(t.cur(), 6); }

test('integration: channel up on the same multiplex reports sameMux', () => {
  const t = setup();
  t.boot();
  // channel 1 is on multiplex A; channel 4 is the next one on A, channel 2 is on B
  t.press('d4');
  t.clock.advance(1500);          // digit window
  assert.strictEqual(t.cur().num, 4);
  t.clock.advance(2000);
  assert.strictEqual(t.s().phase, 'playing');
  assert.strictEqual(t.s().zap.same, true);
  assert.ok(t.s().zap.ms >= 480 && t.s().zap.ms <= 860);
  t.done();
});

test('integration: an encrypted channel shows SCRAMBLED, Back closes it, CH+ plays again', () => {
  const t = setup();
  t.boot();
  t.press('d2', 'd8');
  t.clock.advance(1500);
  assert.strictEqual(t.cur().num, 28);
  t.clock.advance(2000);
  const s = t.s();
  assert.strictEqual(s.phase, 'error');
  assert.strictEqual(s.error.code, 'SCRAMBLED');
  assert.strictEqual(s.tracks.scrambled, true);
  assert.deepStrictEqual(t.phases, ['tuning', 'waitPsi', 'error']);
  t.press('back');
  assert.strictEqual(t.s().error, null);
  assert.strictEqual(t.s().phase, 'error');
  t.press('chdown');
  t.clock.advance(3000);
  assert.strictEqual(t.cur().num, 27);
  assert.strictEqual(t.s().phase, 'playing');
  assert.strictEqual(t.s().error, null);
  t.done();
});

// The menu entry "Programmdaten laden" starts a sweep.
const startSweep = (t) => {
  t.press('back');
  for (let i = t.store.menuRows().findIndex((r) => r.key === 'sweep'); i > 0; i--) t.press('down');
  t.press('ok');
};

test('integration: a sweep of the engine shows progress at once and resumes playback', () => {
  const t = setup();
  t.boot();
  t.clock.advance(20000);                      // infobar and toasts gone
  const tuned = t.s().tuned;
  t.press('guide', 'yellow');                  // the yellow key of the guide started it up to 0.6
  t.clock.advance(1000);
  assert.deepStrictEqual([t.s().overlay, t.s().sweep, t.s().phase], ['epg', null, 'playing']);
  assert.deepStrictEqual(t.of('sweep'), []);
  t.press('back');
  startSweep(t);
  assert.deepStrictEqual([t.s().overlay, t.s().sweep], [null, null]);       // nothing synchronous
  t.clock.advance(0);
  assert.strictEqual(t.s().phase, 'paused');
  const first = t.s().sweep;
  assert.ok(first, 'banner data present right after the start');
  assert.strictEqual(first.index, 0);
  assert.ok(first.total >= 2);
  const seen = [0];
  for (let i = 0; i < first.total + 2 && t.s().sweep; i++) {
    t.clock.advance(900);
    if (t.s().sweep) seen.push(t.s().sweep.index);
  }
  assert.deepStrictEqual(seen, Array.from({ length: first.total }, (_, i) => i));
  assert.strictEqual(t.s().sweep, null);
  assert.strictEqual(t.s().toast, 'Programmdaten geladen');
  t.clock.advance(2000);
  assert.strictEqual(t.s().tuned, tuned);
  assert.strictEqual(t.s().phase, 'playing');
  // every unencrypted channel now has the full programme list
  const s = t.s();
  Object.keys(s.channels).forEach((id) => {
    const c = s.channels[id];
    assert.strictEqual(s.epg[id] ? s.epg[id].status : 'none', c.enc ? 'none' : 'full', c.name);
  });
  // a second sweep has nothing to do and does not interrupt playback
  t.clock.advance(5000);
  startSweep(t);
  t.clock.advance(0);
  assert.strictEqual(t.s().phase, 'playing');
  assert.strictEqual(t.s().sweep, null);
  assert.strictEqual(t.s().toast, 'Programmdaten sind aktuell');
  assert.deepStrictEqual(t.of('sweep'), [{ action: 'start' }, { action: 'start' }]);
  t.done();
});

test('integration: a channel key during a sweep aborts it and tunes', () => {
  const t = setup();
  t.boot();
  startSweep(t);
  t.press('guide');                            // the guide may be open while it runs
  t.clock.advance(1000);
  assert.ok(t.s().sweep);
  assert.strictEqual(t.engine.mock.snapshot().sweeping, true);
  t.press('back');                             // close the guide
  assert.ok(t.s().sweep, 'Back in the guide closes the guide, not the sweep');
  t.press('chup');
  assert.strictEqual(t.s().sweep, null);
  assert.strictEqual(t.engine.mock.snapshot().sweeping, false);
  t.clock.advance(3000);
  assert.strictEqual(t.cur().num, 2);
  assert.strictEqual(t.s().phase, 'playing');
  assert.strictEqual(t.s().sweep, null);
  assert.deepStrictEqual(t.of('sweep'), [{ action: 'start' }]);
  t.done();
});

test('integration: Back during a sweep ends it and the channel plays again', () => {
  const t = setup();
  t.boot();
  t.clock.advance(20000);
  const tuned = t.s().tuned;
  startSweep(t);
  t.clock.advance(1000);
  assert.deepStrictEqual([t.s().phase, !!t.s().sweep], ['paused', true]);
  t.press('back');
  assert.deepStrictEqual([t.s().overlay, t.s().sweep, t.s().toast], [null, null, 'Laden abgebrochen – was gelesen ist, bleibt']);
  assert.strictEqual(t.engine.mock.snapshot().sweeping, false);
  t.clock.advance(3000);
  assert.deepStrictEqual([t.s().tuned, t.s().phase], [tuned, 'playing']);
  assert.deepStrictEqual(t.of('sweep'), [{ action: 'start' }, { action: 'stop' }]);
  t.done();
});

test('integration: OK in the guide on a later programme tunes that channel', () => {
  const t = setup();
  t.boot();
  t.clock.advance(20000);
  t.press('guide', 'down');
  const channel = t.store.epgList()[t.s().epgCur];
  assert.ok(t.store.programmes(channel, 6).length > 1, 'the mock has programmes for ' + channel.name);
  t.press('right', 'ok');
  assert.deepStrictEqual([t.s().overlay, t.s().tuned, t.s().toast], [null, channel.id, '']);
  t.clock.advance(3000);
  assert.strictEqual(t.s().phase, 'playing');
  assert.strictEqual(t.cur().num, 2);
  t.done();
});

test('integration: scenario busy shows the retry dialog and OK tunes again', () => {
  const t = setup();
  t.boot();
  t.engine.mock.scenario('busy');
  t.clock.advance(0);
  assert.strictEqual(t.s().error.code, 'TUNERS_BUSY');
  assert.deepStrictEqual(t.s().error.buttons, ['retry', 'exit']);
  assert.strictEqual(t.s().phase, 'error');
  t.press('ok');
  assert.strictEqual(t.s().error, null);
  t.clock.advance(3000);
  assert.strictEqual(t.s().phase, 'playing');
  t.done();
});

test('integration: the box goes away and comes back: the app tries by itself until the channel plays, nothing pressed', () => {
  const t = setup();
  t.boot();
  const tuned = t.s().tuned;
  t.engine.mock.scenario('gone');
  t.clock.advance(0);
  assert.deepStrictEqual([t.s().error.code, t.s().retryIn], ['BOX_UNREACHABLE', 10]);
  t.clock.advance(10000 + 3000);                 // the first attempt fails
  assert.deepStrictEqual([t.s().error.code, t.s().retryIn], ['BOX_UNREACHABLE', 20]);
  t.engine.mock.scenario('gone');
  t.clock.advance(20000 + 3000);
  assert.deepStrictEqual([t.s().phase, t.s().tuned, t.s().error], ['playing', tuned, null]);
  t.engine.mock.scenario('nodata');
  t.clock.advance(0);
  assert.strictEqual(t.s().retryIn, 10);
  t.done();
});

test('integration: scenario net recovers by itself and clears the dialog', () => {
  const t = setup();
  t.boot();
  const tuned = t.s().tuned;
  t.engine.mock.scenario('net');
  t.clock.advance(0);
  assert.strictEqual(t.s().error.code, 'NETWORK_DOWN');
  assert.strictEqual(t.s().phase, 'error');
  t.clock.advance(3499);
  assert.strictEqual(t.s().error.code, 'NETWORK_DOWN');
  t.clock.advance(1);
  t.clock.advance(0);
  assert.strictEqual(t.s().error, null);
  assert.strictEqual(t.s().toast, 'Verbindung wiederhergestellt');
  t.clock.advance(3000);
  assert.strictEqual(t.s().phase, 'playing');
  assert.strictEqual(t.s().tuned, tuned);
  t.done();
});

test('integration: scenario list shows the dialog while the channel keeps playing', () => {
  const t = setup();
  t.boot();
  t.engine.mock.scenario('list');
  t.clock.advance(0);
  assert.strictEqual(t.s().error.code, 'NO_CHANNEL_LIST');
  assert.strictEqual(t.s().phase, 'playing');
  t.press('back');
  assert.strictEqual(t.s().error, null);
  assert.strictEqual(t.s().phase, 'playing');
  t.done();
});

test('integration: scenario loss raises the packet-loss toast once', () => {
  const t = setup();
  t.boot();
  t.clock.advance(20000);
  assert.strictEqual(t.s().toast, '');
  t.engine.mock.scenario('loss');
  t.clock.advance(1100);
  assert.strictEqual(t.s().toast, 'Datenverluste im Netz erkannt – ein größerer Puffer in den Einstellungen kann helfen');
  assert.ok(t.s().loss >= 20);
  t.clock.advance(10000);
  assert.strictEqual(t.s().toast, '');
  t.done();
  // with the largest buffer there is nothing left to suggest
  const u = setup({ buffer: 2 });
  u.boot();
  u.clock.advance(20000);
  u.engine.mock.scenario('loss');
  u.clock.advance(1100);
  assert.strictEqual(u.s().toast, 'Datenverluste im Netz erkannt');
  u.done();
});

test('integration: the settings "Puffer" and "Umschaltpause" reach the engine with init', () => {
  const t = setup();
  assert.deepStrictEqual(t.of('init'), [{ box: '', profile: 'fast', bufferMs: 1000, minTuneGapMs: 2000, quickStart: false }]);
  t.boot();
  t.clock.advance(1100);                       // a stats message
  assert.deepStrictEqual([t.engine.mock.snapshot().profile, t.s().stats.bufferMs], ['fast', 1000]);
  const change = (key) => {
    t.press('blue');
    for (let i = 0; i < t.store.setRows().findIndex((r) => r.key === key); i++) t.press('down');
    t.press('right', 'back');
    t.clock.advance(1100);
  };
  change('buffer');
  assert.deepStrictEqual(t.of('init').pop(), { box: '', profile: 'stable', bufferMs: 2000, minTuneGapMs: 2000, quickStart: false });
  assert.deepStrictEqual([t.engine.mock.snapshot().profile, t.s().stats.bufferMs], ['stable', 2000]);
  change('buffer');
  assert.deepStrictEqual(t.of('init').pop(), { box: '', profile: 'stable', bufferMs: 3000, minTuneGapMs: 2000, quickStart: false });
  assert.strictEqual(t.s().stats.bufferMs, 3000);
  change('gap');
  assert.deepStrictEqual(t.of('init').pop(), { box: '', profile: 'stable', bufferMs: 3000, minTuneGapMs: 3000, quickStart: false });
  assert.strictEqual(t.of('init').length, 4);
  // none of it interrupts the channel
  assert.strictEqual(t.s().phase, 'playing');
  assert.deepStrictEqual(t.phases, []);
  t.done();
  // a stored choice is there from the first init on
  const u = setup({ buffer: 2, gap: 2 });
  assert.deepStrictEqual(u.of('init'), [{ box: '', profile: 'stable', bufferMs: 3000, minTuneGapMs: 4000, quickStart: false }]);
  u.boot();
  u.clock.advance(1100);
  assert.strictEqual(u.s().stats.bufferMs, 3000);
  u.done();
});

test('integration: switching to separate lists reloads and keeps the channel', () => {
  const t = setup();
  t.boot();
  const tuned = t.s().tuned;
  t.press('blue');
  const rows = t.store.setRows();
  const row = rows.findIndex((r) => r.key === 'separate');
  assert.ok(row >= 0, 'settings has a row for separate lists');
  for (let i = 0; i < row; i++) t.press('down');
  t.press('ok');
  assert.strictEqual(t.s().set.separate, true);
  t.clock.advance(150);
  const s = t.s();
  assert.strictEqual(s.lists.all.length, 0);
  assert.strictEqual(s.lists.hd.length, 19);
  assert.strictEqual(s.lists.sd.length, 13);
  assert.deepStrictEqual(t.store.tabs(), ['hd', 'sd', 'fav', 'radio']);
  assert.strictEqual(s.tuned, tuned);
  assert.strictEqual(s.zapTab, 'hd');
  t.clock.advance(3000);
  assert.strictEqual(t.s().phase, 'playing');
  assert.strictEqual(t.s().error, null);
  t.done();
});

test('integration: audio and subtitle choices reach the engine', () => {
  const t = setup();
  t.boot();
  t.press('green');                            // channel menu, audio row
  t.press('right');
  assert.strictEqual(t.engine.mock.snapshot().audio, 1);
  t.press('up');
  t.press('right');
  assert.strictEqual(t.engine.mock.snapshot().subs, 0);
  t.press('left');
  assert.strictEqual(t.engine.mock.snapshot().subs, null);
  t.done();
});
