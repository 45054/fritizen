// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { setup, fixture, createStore } = require('./state.helpers.js');
const ttx = require('../js/teletext/ttx.js');
const { btt, ait } = require('./teletext.enc.js');

// What `init` carries besides the box address with the settings as delivered: the 1 s buffer
// ("Puffer") and the 2 s tune gap ("Umschaltpause").
const INIT_DEFAULT = { profile: 'fast', bufferMs: 1000, minTuneGapMs: 2000, quickStart: false };
const initFor = (box) => Object.assign({ box }, INIT_DEFAULT);

// The menu (Back in the plain picture): go to the row `key` and press OK. The rows that switch
// something (technical page) leave the menu open.
const menuRow = (key) => createStore.MENU.findIndex((m) => m.key === key);
function menuOk(t, key) {
  assert.strictEqual(t.s().overlay, null);
  t.press('back');
  assert.strictEqual(t.s().overlay, 'menu');
  for (let i = 0; i < menuRow(key); i++) t.press('down');
  t.press('ok');
}
// The favourite row of the channel menu, its last one: OK. The menu stays open.
function favOk(t) {
  menuOk(t, 'chan');
  t.press('up', 'ok');
}

const TRACKS = {
  channelId: 'h1', video: { codec: 'h264', width: 1920, height: 1080, interlaced: false },
  audio: [{ codec: 'mp2', lang: 'deu', label: 'Deutsch · MP2' }, { codec: 'ac3', lang: 'deu', label: 'Deutsch · AC3' }],
  subs: [{ kind: 'dvb', lang: 'deu', label: 'DVB · Deutsch' }, { kind: 'teletext', lang: 'deu', label: 'Videotext 150' }],
  teletext: true, scrambled: false
};
// The fake engine with a teletext reader: `t.ttx` is what engine.teletext() answers; the store
// in it is the real decoder, empty.
function teletext(t) {
  t.ttx = { channelId: 'h1', state: 'wait', store: new ttx.Decoder() };
  t.engine.teletext = () => t.ttx;
  t.engine.emit('tracks', TRACKS);
}
function openTtx(t) {
  t.settle();
  t.press('right', 'right', 'ok');
  assert.strictEqual(t.s().overlay, 'ttx');
}

// ---- start, engine messages ---------------------------------------------------------------

test('start sends init and loadChannels, then tunes the first channel', () => {
  const t = setup({ channels: false });
  assert.deepStrictEqual(t.engine.sent, [
    { type: 'init', payload: { box: '', profile: 'fast', bufferMs: 1000, minTuneGapMs: 2000, quickStart: false } },
    { type: 'loadChannels', payload: { separate: false, radio: true } }
  ]);
  assert.strictEqual(t.s().tuned, null);
  t.engine.emit('channels', fixture());
  assert.strictEqual(t.s().tuned, 'h1');
  assert.strictEqual(t.s().cur, 'h1');
  assert.strictEqual(t.s().phase, 'tuning');
  assert.strictEqual(t.s().osd, true);
  assert.deepStrictEqual(t.engine.of('tune'), [{ channelId: 'h1' }]);
});

test('start tunes the last channel from storage when it exists', () => {
  const storage = { m: { 'ftv.last': 'h7' }, get(k) { return k in this.m ? this.m[k] : null; }, set(k, v) { this.m[k] = v; } };
  const t = setup({ channels: false, storage });
  t.engine.emit('channels', fixture());
  assert.strictEqual(t.s().tuned, 'h7');
  const t2 = setup({ channels: false, storage: { m: { 'ftv.last': 'gone' }, get(k) { return this.m[k] || null; }, set() {} } });
  t2.engine.emit('channels', fixture());
  assert.strictEqual(t2.s().tuned, 'h1');
});

test('tuning remembers the last channel in storage', () => {
  const t = setup();
  t.press('chup');
  assert.deepStrictEqual(t.storage.m['ftv.last'], { id: 'h2', name: 'HD Sender 2', mux: 'm/2', kind: 'hd' });
});

test('settings and favourites are restored from storage', () => {
  const storage = { m: { 'ftv.settings': { separate: true, buffer: 2, gap: 1 }, 'ftv.favs': [{ id: 'h3', name: 'HD Sender 3', mux: 'm/0', kind: 'hd' }] }, get(k) { return k in this.m ? this.m[k] : null; }, set(k, v) { this.m[k] = v; } };
  const t = setup({ channels: false, storage });
  assert.strictEqual(t.s().set.separate, true);
  assert.strictEqual(t.s().set.radio, true);
  assert.deepStrictEqual(t.s().favs, { h3: true });
  assert.strictEqual(t.s().zapTab, 'hd');
  assert.deepStrictEqual([t.s().set.buffer, t.s().set.gap], [2, 1]);
  assert.deepStrictEqual(t.engine.of('init'), [{ box: '', profile: 'stable', bufferMs: 3000, minTuneGapMs: 3000, quickStart: false }]);
  assert.deepStrictEqual(t.engine.of('loadChannels'), [{ separate: true, radio: true }]);
});

test('settings as delivered: the known keys only, 1 s buffer and 2 s tune gap; the version is 1.0', () => {
  const t = setup({ channels: false });
  assert.deepStrictEqual(t.s().set, { box: '', separate: false, netOrder: false, radio: true, logos: 0, arrowZap: true, buffer: 0, gap: 0, quick: false, diag: false });
  assert.strictEqual(createStore.VERSION, 'Fritizen 1.1.1');
});

test('state message drives phase; stale channel ids are ignored', () => {
  const t = setup();
  t.engine.emit('state', { phase: 'waitPsi', channelId: 'h1' });
  assert.strictEqual(t.s().phase, 'waitPsi');
  t.engine.emit('state', { phase: 'playing', channelId: 'h9' });
  assert.strictEqual(t.s().phase, 'waitPsi');
  t.engine.emit('state', { phase: 'paused', channelId: null });
  assert.strictEqual(t.s().phase, 'paused');
});

test('firstFrame fills zap, tracks, epg, signal and stats are stored, rtpLoss becomes loss', () => {
  const t = setup();
  t.engine.emit('firstFrame', { channelId: 'h1', zapMs: 640, sameMux: true, method: 'PLAY' });
  assert.deepStrictEqual(t.s().zap, { ms: 640, same: true, method: 'PLAY' });
  t.engine.emit('firstFrame', { channelId: 'h2', zapMs: 1, sameMux: false, method: 'x' });
  assert.strictEqual(t.s().zap.ms, 640);
  const tr = { channelId: 'h1', video: null, audio: [], subs: [], teletext: false, scrambled: false };
  t.engine.emit('tracks', tr);
  assert.strictEqual(t.s().tracks, tr);
  t.engine.emit('signal', { lock: true, level: 80, quality: 90 });
  assert.strictEqual(t.s().signal.level, 80);
  t.engine.emit('stats', { kbps: 4000, rtpLoss: 3, ccErrors: 0 });
  assert.strictEqual(t.s().loss, 3);
  assert.strictEqual(t.s().stats.kbps, 4000);
  t.engine.emit('epg', { channelId: 'h1', status: 'pf', events: [{ start: 1, end: 2, title: 'a', desc: '' }] });
  assert.strictEqual(t.s().epg.h1.status, 'pf');
  t.press('chup');
  assert.strictEqual(t.s().tracks, null);
  assert.strictEqual(t.s().loss, 0);
  // a tune starts without zap figures: a channel that never shows a picture keeps "–"
  assert.deepStrictEqual(t.s().zap, { ms: 0, same: false, method: '–' });
  t.engine.emit('error', { code: 'SCRAMBLED', detail: 'd', channelId: 'h2' });
  t.engine.emit('state', { phase: 'error', channelId: 'h2' });
  assert.deepStrictEqual(t.s().zap, { ms: 0, same: false, method: '–' });
});

test('packet loss hint is shown once per tune; it suggests a larger buffer unless the largest is set', () => {
  const HINT = 'Datenverluste im Netz erkannt – ein größerer Puffer in den Einstellungen kann helfen';
  const t = setup();
  t.engine.emit('stats', { kbps: 1, rtpLoss: 19, ccErrors: 0 });   // below the threshold
  assert.strictEqual(t.s().toast, '');
  t.engine.emit('stats', { kbps: 1, rtpLoss: 37, ccErrors: 0 });
  assert.strictEqual(t.s().toast, HINT);
  t.clock.advance(2600);
  assert.strictEqual(t.s().toast, '');
  t.engine.emit('stats', { kbps: 1, rtpLoss: 40, ccErrors: 0 });
  assert.strictEqual(t.s().toast, '');
  t.press('chup');                                                  // a new tune: once again
  t.engine.emit('stats', { kbps: 1, rtpLoss: 20, ccErrors: 0 });
  assert.strictEqual(t.s().toast, HINT);
  // the text by the setting "Puffer": 1 s and 2 s can still grow, 3 s cannot
  const text = (buffer) => {
    const u = setup({ deps: { settings: { buffer } } });
    u.engine.emit('stats', { kbps: 1, rtpLoss: 37, ccErrors: 0 });
    return u.s().toast;
  };
  assert.deepStrictEqual([text(0), text(1), text(2)], [HINT, HINT, 'Datenverluste im Netz erkannt']);
});

test('channels reload keeps the tuned channel; unknown tuned channel retunes the first', () => {
  const t = setup();
  t.press('chup');
  t.engine.clear();
  t.engine.emit('channels', fixture({ radio: false }));
  assert.strictEqual(t.s().tuned, 'h2');
  assert.deepStrictEqual(t.engine.of('tune'), []);
  assert.strictEqual(t.s().lists.radio.length, 0);
  const f = fixture();
  f.channels = f.channels.filter((c) => c.id !== 'h2');
  f.lists.all = f.lists.all.filter((i) => i !== 'h2');
  t.engine.emit('channels', f);
  assert.strictEqual(t.s().tuned, 'h1');
});

test('minute timer refreshes now', () => {
  const t = setup();
  const before = t.s().now;
  t.clock.advance(60020);
  assert.ok(t.s().now > before);
  assert.strictEqual(t.s().now % 60000, 20);
  assert.ok(t.clock.now() - t.s().now < 60000);   // refreshed at the minute boundary
  t.clock.advance(1);
  t.store.tick();
  assert.strictEqual(t.s().now, t.clock.now());
});

test('tick() from the shell re-arms the minute timer (timers held back while hidden)', () => {
  const t = setup();
  t.clock.advance(30000);                      // 12:00:30
  const gap = 320000;                          // suspended until 12:05:50, timers held back
  for (const tm of t.clock.timers.values()) tm.at += gap;
  t.clock.t += gap;
  const pending = t.clock.pending;
  t.store.tick();
  assert.strictEqual(t.s().now, t.clock.now());
  assert.strictEqual(t.clock.pending, pending);   // replaced, not doubled
  t.clock.advance(10100);                      // 12:06:00.1
  assert.strictEqual(new Date(t.s().now).getMinutes(), 6);
  assert.strictEqual(t.s().now % 60000, 20);
});

// ---- store plumbing -----------------------------------------------------------------------

test('state object is replaced on change, kept otherwise; subscribers are notified once per action', () => {
  const t = setup();
  t.settle();
  const seen = [];
  const unsub = t.store.subscribe((s, prev) => seen.push([s, prev]));
  const a = t.s();
  t.press('chup');
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0][1], a);
  assert.strictEqual(seen[0][0], t.s());
  assert.notStrictEqual(t.s(), a);
  const b = t.s();
  t.store.press('d9', false);
  t.store.press('back');            // clears digits
  seen.length = 0;
  t.press('right');                 // osd on
  t.press('nokey');                 // a key without a function changes nothing
  assert.strictEqual(seen.length, 1);
  unsub();
  t.press('info');
  assert.strictEqual(seen.length, 1);
  assert.notStrictEqual(b, t.s());
});

test('destroy clears timers and engine subscriptions', () => {
  const t = setup();
  t.press('chup');
  assert.ok(t.clock.pending > 0);
  t.store.destroy();
  assert.strictEqual(t.clock.pending, 0);
  assert.strictEqual(t.engine.count('state'), 0);
  assert.strictEqual(t.engine.count('channels'), 0);
  const s = t.s();
  t.store.press('chup');
  assert.strictEqual(t.s(), s);
});

// ---- full screen key table (as in the mockup) ------------------------------------------------

test('full screen: CH and arrows zap (wrapping), OK opens the list', () => {
  const t = setup();
  t.settle();
  t.press('chup');
  assert.strictEqual(t.s().tuned, 'h2');
  t.settle();
  t.press('chdown');
  assert.strictEqual(t.s().tuned, 'h1');
  t.settle();
  t.press('chdown');                // wraps to the last channel of the "all" list
  assert.strictEqual(t.s().tuned, 's2');
  t.settle();
  t.press('up');
  assert.strictEqual(t.s().tuned, 'h1');
  t.settle();
  t.press('down');
  assert.strictEqual(t.s().tuned, 's2');
  t.settle();
  t.press('ok');
  assert.strictEqual(t.s().overlay, 'list');
  assert.strictEqual(t.s().osd, false);
});

test('full screen: arrows browse the infobar when arrowZap is off, OK tunes the preview', () => {
  const t = setup({ deps: { settings: { arrowZap: false } } });
  t.settle();
  t.press('up');
  assert.strictEqual(t.s().browse, 'h2');
  assert.strictEqual(t.s().tuned, 'h1');
  assert.deepStrictEqual(t.tunes(), []);
  t.press('up');
  assert.strictEqual(t.s().browse, 'h3');
  t.press('down'); t.press('down');
  assert.strictEqual(t.s().browse, null);       // back at the tuned channel
  t.press('down');
  assert.strictEqual(t.s().browse, 's2');
  t.press('ok');
  assert.strictEqual(t.s().tuned, 's2');
  assert.strictEqual(t.s().browse, null);
  assert.deepStrictEqual(t.tunes(), ['s2']);
});

test('full screen: left = last channel, right = infobar, prech = last channel', () => {
  const t = setup();
  t.settle();
  t.press('left');
  assert.strictEqual(t.s().toast, 'Kein vorheriger Sender');
  t.press('chup');
  t.settle();
  t.press('chup');
  assert.strictEqual(t.s().tuned, 'h3');
  t.settle();
  t.press('left');
  assert.strictEqual(t.s().tuned, 'h2');
  t.settle();
  t.press('prech');
  assert.strictEqual(t.s().tuned, 'h3');
  t.settle();
  assert.strictEqual(t.s().osd, false);
  t.press('right');
  assert.strictEqual(t.s().osd, true);
});

// A programme of the tuned channel, so that the infobar has details to show.
function withProgramme(t, id) {
  const now = t.clock.now();
  t.engine.emit('epg', { channelId: id || 'h1', status: 'pf', events: [
    { start: now - 600000, end: now + 600000, title: 'Jetzt', desc: 'Beschreibung' },
    { start: now + 600000, end: now + 1800000, title: 'Danach', desc: '' }] });
}

test('full screen: info and right show the infobar, then the channel menu', () => {
  for (const key of ['info', 'right']) {
    const t = setup();
    withProgramme(t);
    t.settle();
    assert.strictEqual(t.s().osd, false);
    t.press(key);
    assert.deepStrictEqual([t.s().osd, t.s().overlay], [true, null], key);
    t.press(key);
    assert.deepStrictEqual([t.s().osd, t.s().overlay, t.store.screen()], [false, 'chan', 'chan'], key);
    t.settle();                                  // no time takes it away
    assert.strictEqual(t.s().overlay, 'chan', key);
    t.press('back');
    assert.deepStrictEqual([t.s().osd, t.s().overlay], [false, null], key);
  }
  // the infobar of a channel change counts as well, and programme data is not needed
  const u = setup();
  u.settle();
  u.press('chup');
  assert.strictEqual(u.s().osd, true);
  u.press('right');
  assert.deepStrictEqual([u.s().overlay, u.s().cur, u.tunes()], ['chan', 'h2', ['h2']]);
});

test('browsing: right shows the description of the previewed programme, then hides the infobar; no channel menu', () => {
  const t = setup({ deps: { settings: { arrowZap: false } } });
  withProgramme(t, 'h2');
  t.settle();
  t.press('up');
  assert.deepStrictEqual([t.s().browse, t.s().osd, t.s().osdExt], ['h2', true, false]);
  t.press('right');
  assert.deepStrictEqual([t.s().browse, t.s().osdExt, t.s().overlay], ['h2', true, null]);
  t.press('right');
  assert.deepStrictEqual([t.s().browse, t.s().osd, t.s().osdExt, t.s().overlay], [null, false, false, null]);
  // without programme data there is no description: the first press hides it
  t.press('up', 'up');
  assert.strictEqual(t.s().browse, 'h3');
  t.press('right');
  assert.deepStrictEqual([t.s().browse, t.s().osd, t.s().overlay], [null, false, null]);
});

test('full screen: guide, list, red, green, yellow, blue open the overlays', () => {
  const t = setup();
  const open = (key) => { t.settle(); t.press(key); const o = t.s(); t.press('back'); return o; };
  assert.strictEqual(open('guide').overlay, 'epg');
  assert.strictEqual(open('list').overlay, 'list');
  const red = open('red');
  assert.deepStrictEqual([red.overlay, red.listTab], ['list', 'fav']);
  const green = open('green');
  assert.deepStrictEqual([green.overlay, green.chanRow], ['chan', 'audio']);
  const yellow = open('yellow');
  assert.deepStrictEqual([yellow.overlay, yellow.chanRow], ['chan', 'subs']);
  const blue = open('blue');
  assert.deepStrictEqual([blue.overlay, blue.setRow], ['settings', 0]);
});

test('channel menu: a row the channel lacks is said and the first row taken; rows that come later leave the focus', () => {
  // tracks known, one sound track and no subtitles: green and yellow say so
  const one = Object.assign({}, TRACKS, { audio: [TRACKS.audio[0]], subs: [], teletext: false });
  const t = setup();
  t.settle();
  t.engine.emit('tracks', one);
  t.press('green');
  assert.deepStrictEqual([t.s().overlay, t.s().chanRow, t.s().toast], ['chan', 'format', 'Dieser Sender hat nur eine Tonspur']);
  t.press('back');
  t.press('yellow');
  assert.deepStrictEqual([t.s().overlay, t.s().chanRow, t.s().toast], ['chan', 'format', 'Dieser Sender hat keine Untertitel']);
  // opened before the tracks are known: the focus stays on the row it was on
  const u = setup();
  u.settle();
  u.press('right', 'right');
  assert.deepStrictEqual([u.s().overlay, u.s().chanRow], ['chan', 'format']);
  u.engine.emit('tracks', TRACKS);
  assert.deepStrictEqual(createStore.selectors.chanRows(u.s()).map((r) => r.key), ['ttx', 'subs', 'audio', 'format', 'fav']);
  assert.strictEqual(u.s().chanRow, 'format');
});

test('full screen: back cancels digits, ends a preview, otherwise opens the menu', () => {
  const t = setup({ deps: { settings: { arrowZap: false } } });
  t.settle();
  t.press('d4');
  assert.strictEqual(t.s().digits, '4');
  t.press('back');
  assert.strictEqual(t.s().digits, '');
  assert.strictEqual(t.s().overlay, null);
  t.clock.advance(5000);
  assert.deepStrictEqual(t.tunes(), []);        // the digit timer was cancelled
  t.press('up');
  assert.strictEqual(t.s().browse, 'h2');
  t.press('back');
  assert.deepStrictEqual([t.s().osd, t.s().browse, t.s().overlay], [false, null, null]);
  t.press('right');
  assert.strictEqual(t.s().osd, true);
  t.press('back');                               // with the infobar shown, too
  assert.deepStrictEqual([t.s().overlay, t.s().menuRow, t.s().osd], ['menu', 0, false]);
  t.press('back');
  assert.strictEqual(t.s().overlay, null);
  t.press('back');
  assert.strictEqual(t.s().overlay, 'menu');
});

test('every overlay closes with back; list and guide also with their own key', () => {
  const t = setup();
  for (const k of ['list', 'guide', 'red', 'green', 'yellow', 'blue']) {
    t.settle(); t.press(k); assert.ok(t.s().overlay, k); t.press('back'); assert.strictEqual(t.s().overlay, null, k);
  }
  t.press('list'); t.press('list'); assert.strictEqual(t.s().overlay, null);
  t.press('guide'); t.press('guide'); assert.strictEqual(t.s().overlay, null);
  t.press('blue'); t.press('blue'); assert.strictEqual(t.s().overlay, null);
});

test('blue opens settings from list and guide too', () => {
  const t = setup();
  t.press('list'); t.press('blue');
  assert.strictEqual(t.s().overlay, 'settings');
  t.press('back'); t.press('guide'); t.press('blue');
  assert.strictEqual(t.s().overlay, 'settings');
});

// ---- timings ------------------------------------------------------------------------------

test('infobar hides after 4 s, browse preview after 6 s, extended info after 8 s', () => {
  const t = setup({ deps: { settings: { arrowZap: false } } });
  t.clock.advance(3999);
  assert.strictEqual(t.s().osd, true);
  t.clock.advance(1);
  assert.strictEqual(t.s().osd, false);
  t.press('up');
  t.clock.advance(5999);
  assert.deepStrictEqual([t.s().osd, t.s().browse], [true, 'h2']);
  t.clock.advance(1);
  assert.deepStrictEqual([t.s().osd, t.s().browse], [false, null]);
  withProgramme(t, 'h2');
  t.press('up', 'info');                         // the description of the previewed programme
  t.clock.advance(7999);
  assert.deepStrictEqual([t.s().osd, t.s().osdExt], [true, true]);
  t.clock.advance(1);
  assert.deepStrictEqual([t.s().osd, t.s().osdExt], [false, false]);
});

test('digits 1,2 then 1.5 s tune channel 12', () => {
  const t = setup();
  t.settle();
  t.press('d1', 'd2');
  assert.strictEqual(t.s().digits, '12');
  assert.strictEqual(t.s().osd, false);
  t.clock.advance(1499);
  assert.strictEqual(t.s().digits, '12');
  assert.deepStrictEqual(t.tunes(), []);
  t.clock.advance(1);
  assert.strictEqual(t.s().digits, '');
  assert.deepStrictEqual(t.tunes(), ['h12']);
  assert.strictEqual(t.s().tuned, 'h12');
});

test('the third digit commits after 0.4 s; OK commits at once; a fourth digit rolls over', () => {
  const t = setup();
  t.settle();
  t.press('d0', 'd1', 'd2');
  t.clock.advance(399);
  assert.deepStrictEqual(t.tunes(), []);
  t.clock.advance(1);
  assert.deepStrictEqual(t.tunes(), ['h12']);
  t.settle();
  t.press('d2', 'd0');
  t.press('ok');
  assert.deepStrictEqual(t.tunes(), ['h12', 'h20']);
  t.press('d1', 'd2', 'd3', 'd4');
  assert.strictEqual(t.s().digits, '234');
});

test('unknown channel number gives the toast; toast vanishes after 2.6 s', () => {
  const t = setup();
  t.settle();
  t.press('d9', 'd9', 'd9');
  t.clock.advance(400);
  assert.strictEqual(t.s().toast, 'Kein Sender mit Nummer 999');
  assert.strictEqual(t.s().tuned, 'h1');
  t.clock.advance(2599);
  assert.strictEqual(t.s().toast, 'Kein Sender mit Nummer 999');
  t.clock.advance(1);
  assert.strictEqual(t.s().toast, '');
});

test('radio and hidden channels are reachable by number only when visible', () => {
  const t = setup({ deps: { settings: { radio: false } }, fixture: { radio: false } });
  t.settle();
  t.press('d2', 'd0', 'd1');
  t.clock.advance(400);
  assert.strictEqual(t.s().toast, 'Kein Sender mit Nummer 201');
  const u = setup();
  u.settle();
  u.press('d2', 'd0', 'd1');
  u.clock.advance(400);
  assert.strictEqual(u.s().tuned, 'r1');
});

test('digits are cleared when the list opens (no stray commit)', () => {
  const t = setup();
  t.settle();
  t.press('d1');
  t.press('list');
  t.clock.advance(5000);
  assert.strictEqual(t.s().toast, '');
  assert.strictEqual(t.s().digits, '');
});

test('single press tunes at once; rapid steps tune only once more, to the last channel', () => {
  const t = setup();
  t.settle();
  t.press('chup');
  assert.deepStrictEqual(t.tunes(), ['h2']);
  t.clock.advance(100);
  t.press('chup');
  t.clock.advance(100);
  t.press('chup');
  t.clock.advance(100);
  t.press('chup');
  assert.strictEqual(t.s().cur, 'h5');
  assert.strictEqual(t.s().tuned, 'h2');
  assert.deepStrictEqual(t.tunes(), ['h2']);
  t.clock.advance(299);
  assert.deepStrictEqual(t.tunes(), ['h2']);
  t.clock.advance(1);
  assert.deepStrictEqual(t.tunes(), ['h2', 'h5']);
  assert.strictEqual(t.s().tuned, 'h5');
});

test('steps more than 350 ms apart each tune at once', () => {
  const t = setup();
  t.settle();
  t.press('chup');
  t.clock.advance(351);
  t.press('chup');
  assert.deepStrictEqual(t.tunes(), ['h2', 'h3']);
});

test('held channel key only moves the infobar and tunes on release', () => {
  const t = setup();
  t.settle();
  t.press('chup');
  t.store.press('chup', true);
  t.store.press('chup', true);
  t.store.press('chup', true);
  assert.strictEqual(t.s().cur, 'h5');
  assert.deepStrictEqual(t.tunes(), ['h2']);
  t.clock.advance(2000);
  assert.deepStrictEqual(t.tunes(), ['h2']);
  t.store.keyUp('chup');
  assert.deepStrictEqual(t.tunes(), ['h2', 'h5']);
  t.store.keyUp('chup');
  assert.deepStrictEqual(t.tunes(), ['h2', 'h5']);
});

test('a step right after a key release is debounced', () => {
  const t = setup();
  t.settle();
  t.press('chup');
  t.store.press('chup', true);
  t.store.keyUp('chup');
  t.clock.advance(100);
  t.press('chup');
  assert.deepStrictEqual(t.tunes(), ['h2', 'h3']);
  t.clock.advance(300);
  assert.deepStrictEqual(t.tunes(), ['h2', 'h3', 'h4']);
});

// ---- channel list -------------------------------------------------------------------------

test('list opens on the tuned channel of the zap tab', () => {
  const t = setup();
  t.press('chup'); t.press('chup');
  t.settle();
  t.press('ok');
  assert.deepStrictEqual([t.s().overlay, t.s().listTab, t.s().listCur], ['list', 'all', 2]);
});

test('list: up/down wrap, CH pages by 11 and clamps', () => {
  const t = setup();
  t.settle();
  t.press('ok');
  t.press('up');
  assert.strictEqual(t.s().listCur, 31);
  t.press('down');
  assert.strictEqual(t.s().listCur, 0);
  t.press('chdown');
  assert.strictEqual(t.s().listCur, 11);
  t.press('chdown', 'chdown');
  assert.strictEqual(t.s().listCur, 31);
  t.press('chup');
  assert.strictEqual(t.s().listCur, 20);
  t.press('chup', 'chup');
  assert.strictEqual(t.s().listCur, 0);
});

test('list: left/right switch tabs and keep the tuned channel selected when present', () => {
  const t = setup();
  t.store.press('red');             // favourites tab
  t.press('back');
  t.settle();
  t.store.zapTo('h5');
  t.settle();
  // make h5 and h2 favourites via the list
  t.press('ok');
  t.press('red');
  assert.deepStrictEqual(t.s().favs, { h5: true });
  t.press('up', 'up', 'up');        // h5 (4) -> h2 (1)... wraps nowhere, 4-3
  assert.strictEqual(t.s().listCur, 1);
  t.press('red');
  assert.deepStrictEqual(t.s().favs, { h5: true, h2: true });
  t.press('right');
  assert.deepStrictEqual([t.s().listTab, t.s().listCur], ['fav', 1]);   // fav list [h2, h5], h5 tuned
  t.press('right');
  assert.deepStrictEqual([t.s().listTab, t.s().listCur], ['radio', 0]); // tuned not in radio
  t.press('right');
  assert.deepStrictEqual([t.s().listTab, t.s().listCur], ['all', 4]);
  t.press('left');
  assert.strictEqual(t.s().listTab, 'radio');
});

test('list: red toggles favourites and persists; removal in the favourites tab moves the cursor', () => {
  const t = setup();
  t.settle();
  t.press('ok', 'down');
  t.press('red');
  assert.strictEqual(t.s().toast, 'Favorit hinzugefügt: HD Sender 2');
  assert.deepStrictEqual(t.storage.m['ftv.favs'], [{ id: 'h2', name: 'HD Sender 2', mux: 'm/2', kind: 'hd' }]);
  t.press('down', 'red', 'down', 'red');       // h3, h4
  t.press('right');                            // fav tab [h2,h3,h4]
  assert.strictEqual(t.s().listTab, 'fav');
  assert.strictEqual(t.s().listCur, 0);
  t.press('down', 'down');                     // h4, last
  t.press('red');
  assert.strictEqual(t.s().toast, 'Favorit entfernt: HD Sender 4');
  assert.strictEqual(t.s().listCur, 1);        // min(2, n-2 = 1)
  assert.deepStrictEqual(Object.keys(t.s().favs).sort(), ['h2', 'h3']);
  t.press('up');                               // h2
  t.press('red');
  assert.strictEqual(t.s().listCur, 0);
  t.press('red');                              // remove h3, the last one
  assert.strictEqual(t.s().listCur, 0);
  assert.deepStrictEqual(t.s().favs, {});
  assert.deepStrictEqual(t.store.listFor('fav'), []);
});

test('list: the empty favourites tab ignores red and the cursor keys; OK opens the favourites editor', () => {
  const t = setup({ fixture: { radio: false } });
  t.store.zapTo('h4');
  t.settle();
  t.engine.clear();
  t.press('red');
  assert.deepStrictEqual([t.s().overlay, t.s().listTab], ['list', 'fav']);
  const before = t.s();
  t.press('red', 'up', 'down', 'chup', 'chdown', 'd1');
  assert.strictEqual(t.s(), before);
  t.press('ok');
  assert.deepStrictEqual([t.s().overlay, t.s().listTab, t.s().listCur], ['favedit', 'edit', 3]);   // on the tuned channel
  assert.strictEqual(t.s().favs, before.favs);
  assert.deepStrictEqual(t.tunes(), []);
  // another empty list (no radio channels on the box) has nothing to offer: OK does nothing
  t.press('back', 'red', 'right');
  assert.deepStrictEqual([t.s().overlay, t.s().listTab, t.store.listFor('radio')], ['list', 'radio', []]);
  const empty = t.s();
  t.press('ok');
  assert.strictEqual(t.s(), empty);
});

test('list: digit jump with 1.2 s window', () => {
  const t = setup();
  t.settle();
  t.press('ok');
  t.press('d2');
  assert.strictEqual(t.s().listCur, 1);
  t.press('d0');
  assert.strictEqual(t.s().listCur, 19);
  t.clock.advance(1199);
  t.press('d5');                               // "205" -> no match, cursor stays
  assert.strictEqual(t.s().listCur, 19);
  t.clock.advance(1200);
  t.press('d3');                               // new sequence: "3" -> h3
  assert.strictEqual(t.s().listCur, 2);
  t.clock.advance(1200);
  t.press('d3', 'd1');                         // "31" -> s1
  assert.strictEqual(t.s().listCur, 30);
});

test('list: OK tunes, closes and sets the zap tab', () => {
  const t = setup();
  t.settle();
  t.press('ok', 'right', 'right');             // radio tab
  assert.strictEqual(t.s().listTab, 'radio');
  t.press('down');
  t.press('ok');
  assert.deepStrictEqual([t.s().overlay, t.s().zapTab, t.s().tuned], [null, 'radio', 'r2']);
  assert.deepStrictEqual(t.tunes(), ['r2']);
  t.settle();
  t.press('chup');                             // zaps inside the radio list, wrapping
  assert.strictEqual(t.s().tuned, 'r1');
  t.settle();
  t.press('chup');
  assert.strictEqual(t.s().tuned, 'r2');
});

test('list: guide opens the guide, list key closes', () => {
  const t = setup();
  t.press('ok'); t.press('guide');
  assert.strictEqual(t.s().overlay, 'epg');
  t.press('back'); t.press('ok'); t.press('list');
  assert.strictEqual(t.s().overlay, null);
});

// ---- zap list -------------------------------------------------------------------------------

// Favourites h2 and h3 through the list, then h2 chosen in the favourites tab: the favourites
// are the zap list.
function withFavZap(opts) {
  const t = setup(opts);
  t.settle();
  t.press('ok', 'down', 'red', 'down', 'red', 'right', 'ok');
  assert.deepStrictEqual([t.s().overlay, t.s().zapTab, t.s().tuned, Object.keys(t.s().favs).sort()], [null, 'fav', 'h2', ['h2', 'h3']]);
  assert.strictEqual(t.storage.m['ftv.tab'], 'fav');
  t.settle();
  t.engine.clear();
  return t;
}

test('list: OK in a list of one channel tunes it but does not make that list the zap list', () => {
  const t = setup();
  t.settle();
  t.press('ok', 'down', 'red', 'right', 'ok');   // favourite h2, tune it from the favourites tab
  assert.deepStrictEqual([t.s().overlay, t.s().zapTab, t.s().tuned], [null, 'all', 'h2']);
  assert.strictEqual(t.storage.m['ftv.tab'], undefined);          // the zap tab never changed
  t.settle();
  t.press('chup');                               // goes on through all channels
  assert.strictEqual(t.s().tuned, 'h3');
  // a zap list chosen before stays what it was
  const u = setup();
  u.settle();
  u.press('ok', 'down', 'red', 'right', 'right', 'ok');           // favourite h2; r1 from the radio tab
  assert.deepStrictEqual([u.s().zapTab, u.s().tuned], ['radio', 'r1']);
  u.settle();
  u.press('red', 'ok');                          // the favourites tab with its one channel
  assert.deepStrictEqual([u.s().overlay, u.s().zapTab, u.s().tuned], [null, 'radio', 'h2']);
  // with two channels the favourites become the zap list: ▲ ▼ and the guide go through them
  const v = withFavZap();
  assert.deepStrictEqual([v.store.zapListTab(), v.store.zapList().map((c) => c.id)], ['fav', ['h2', 'h3']]);
  v.press('guide');                              // the guide opens on that list
  assert.deepStrictEqual([v.s().epgTab, v.store.epgList().map((c) => c.id)], ['fav', ['h2', 'h3']]);
  v.press('back');
  v.press('chup');
  assert.strictEqual(v.s().tuned, 'h3');
  v.settle();
  v.press('chup');                               // wraps inside the favourites
  assert.strictEqual(v.s().tuned, 'h2');
});

test('zap list: a zap tab that holds a single channel gives way to the first tab for ▲ ▼, browsing and the guide', () => {
  // two stored favourites keep the stored tab, but one of them is not on the box any more
  const refs = [{ id: 'h2', name: 'HD Sender 2', mux: 'm/2', kind: 'hd' }, { id: 'gone', name: 'Weg', mux: 'm/9', kind: 'hd' }];
  const stored = () => ({ m: { 'ftv.tab': 'fav', 'ftv.favs': refs, 'ftv.last': 'h2' }, get(k) { return k in this.m ? this.m[k] : null; }, set(k, v) { this.m[k] = v; } });
  const t = setup({ storage: stored() });
  assert.deepStrictEqual([t.s().zapTab, t.s().favs, t.s().tuned], ['fav', { h2: true }, 'h2']);
  assert.strictEqual(t.store.zapListTab(), 'all');
  assert.deepStrictEqual(t.store.zapList(), t.store.listFor('all'));
  assert.strictEqual(t.store.zapList().length, 32);
  t.settle();
  t.press('chup');                               // not locked in on h2
  assert.deepStrictEqual([t.s().tuned, t.s().toast], ['h3', '']);
  t.settle();
  t.press('guide');
  assert.deepStrictEqual([t.s().overlay, t.s().epgTab, t.s().epgCur], ['epg', 'all', 2]);   // h3 among all channels
  assert.deepStrictEqual(t.store.epgList(), t.store.listFor('all'));
  t.press('back');
  assert.strictEqual(t.s().zapTab, 'fav');       // the choice itself is kept ...
  // ... and counts again once the list holds two channels
  const back = fixture();
  back.channels.push(Object.assign({}, back.channels[0], { id: 'new', num: 40, name: 'Weg', mux: 'm/9' }));
  back.lists.all.push('new');
  t.engine.emit('channels', back);
  assert.deepStrictEqual([t.store.zapListTab(), t.store.zapList().map((c) => c.id)], ['fav', ['h2', 'new']]);
  // browsing (▲ ▼ set to "Durchblättern") goes through all channels as well
  const u = setup({ storage: stored(), deps: { settings: { arrowZap: false } } });
  u.settle();
  u.press('up');
  assert.deepStrictEqual([u.s().browse, u.s().tuned, u.s().toast], ['h3', 'h2', '']);
  // the selector: an empty, a one-channel and a two-channel zap tab
  const sel = createStore.selectors;
  const state = (favs) => Object.assign({}, t.s(), { zapTab: 'fav', favs });
  assert.deepStrictEqual([{}, { h5: true }, { h5: true, h7: true }].map((f) => sel.zapListTab(state(f))), ['all', 'all', 'fav']);
  assert.deepStrictEqual(sel.zapList(state({ h5: true, h7: true })).map((c) => c.id), ['h5', 'h7']);
  // the guide has a list of its own
  assert.deepStrictEqual(sel.epgList(Object.assign(state({ h5: true, h7: true }), { epgTab: 'radio' })).map((c) => c.id), ['r1', 'r2']);
});

test('zap list: removing a favourite so that fewer than two remain gives zapping back to the full list for good', () => {
  // the red key in the list
  const t = withFavZap();
  t.press('ok');                                 // the list opens on the favourites tab, cursor on h2
  assert.deepStrictEqual([t.s().listTab, t.s().listCur], ['fav', 0]);
  t.press('red');
  assert.deepStrictEqual([t.s().favs, t.s().zapTab, t.s().toast], [{ h3: true }, 'all', 'Favorit entfernt: HD Sender 2']);
  assert.strictEqual(t.storage.m['ftv.tab'], 'all');
  t.press('back');
  t.settle();
  t.press('chup');
  assert.strictEqual(t.s().tuned, 'h3');
  t.settle();
  favOk(t);                              // h3 is a favourite: removed, none left
  assert.deepStrictEqual([t.s().favs, t.s().zapTab], [{}, 'all']);
  t.press('ok', 'back');                         // new favourites later do not narrow zapping
  t.store.zapTo('h9');
  t.settle();
  favOk(t);
  assert.deepStrictEqual([Object.keys(t.s().favs).sort(), t.s().zapTab, t.store.zapList().length], [['h3', 'h9'], 'all', 32]);
  // the channel menu
  const u = withFavZap();
  favOk(u);                              // the tuned channel h2
  assert.deepStrictEqual([u.s().favs, u.s().zapTab, u.s().toast], [{ h3: true }, 'all', 'Favorit entfernt: HD Sender 2']);
  assert.strictEqual(u.storage.m['ftv.tab'], 'all');
  // two favourites left: the favourites stay the zap list
  const v = withFavZap();
  v.press('ok', 'right', 'right', 'down', 'down', 'red');   // round to "Alle Sender" (cursor on h2): h4 as the third
  assert.deepStrictEqual([v.s().listTab, Object.keys(v.s().favs).sort()], ['all', ['h2', 'h3', 'h4']]);
  v.press('right', 'red');                       // favourites tab, cursor on the tuned h2: removed
  assert.deepStrictEqual([Object.keys(v.s().favs).sort(), v.s().zapTab], [['h3', 'h4'], 'fav']);
  // adding a favourite never changes the zap tab
  const w = setup();
  w.settle();
  favOk(w);
  w.press('back');
  w.store.zapTo('h2');
  w.settle();
  favOk(w);
  assert.deepStrictEqual([Object.keys(w.s().favs).sort(), w.s().zapTab], [['h1', 'h2'], 'all']);
});

test('zap list: with HD and SD separate the full list is HD or SD by the tuned channel', () => {
  for (const [id, tab] of [['h2', 'hd'], ['s1', 'sd']]) {
    const t = setup({ deps: { settings: { separate: true } }, fixture: { separate: true } });
    assert.strictEqual(t.s().zapTab, 'hd');
    for (const fav of ['h5', id]) { t.store.zapTo(fav); t.settle(); favOk(t); t.press('back'); }
    t.settle();
    t.press('red', 'ok');                        // the favourites tab opens on the tuned channel
    assert.deepStrictEqual([t.s().zapTab, t.s().tuned], ['fav', id]);
    t.settle();
    favOk(t);
    assert.deepStrictEqual([t.s().favs, t.s().zapTab], [{ h5: true }, tab], id);
    assert.strictEqual(t.storage.m['ftv.tab'], tab);
  }
});

test('a box with a single channel: ▲ ▼ and CH show the infobar, without a tune and without a toast', () => {
  const one = () => ({ channels: [fixture().channels[0]], lists: { all: ['h1'], hd: [], sd: [], radio: [] } });
  const boot = (settings) => {
    const t = setup({ channels: false, deps: { settings } });
    t.engine.emit('channels', one());
    t.engine.emit('state', { phase: 'playing', channelId: 'h1' });
    t.settle();
    t.engine.clear();
    return t;
  };
  const t = boot({});
  for (const key of ['chup', 'chdown', 'up', 'down']) {
    assert.strictEqual(t.s().osd, false, key);
    t.press(key);
    assert.deepStrictEqual([t.s().osd, t.s().osdExt, t.s().cur, t.s().toast], [true, false, 'h1', ''], key);
    t.clock.advance(createStore.TIMINGS.OSD - 1);
    assert.strictEqual(t.s().osd, true, key);
    t.clock.advance(1);
  }
  assert.deepStrictEqual(t.tunes(), []);
  const u = boot({ arrowZap: false });           // browsing
  u.press('up');
  assert.deepStrictEqual([u.s().osd, u.s().browse, u.s().toast], [true, null, '']);
  assert.deepStrictEqual(u.tunes(), []);
  // the longer toast time of the removed hint is gone with it
  assert.deepStrictEqual(Object.keys(createStore.TIMINGS).filter((k) => /^TOAST/.test(k)), ['TOAST']);
});

// ---- favourites editor ------------------------------------------------------------------------

test('favourites editor: the menu row opens it on the tuned channel; it lists every channel once, radio included', () => {
  const t = setup();
  t.store.zapTo('r1');
  t.settle();
  t.engine.clear();
  menuOk(t, 'favedit');
  assert.deepStrictEqual([t.s().overlay, t.s().listTab, t.s().listCur, t.s().osd], ['favedit', 'edit', 32, false]);
  assert.strictEqual(t.store.screen(), 'favedit');
  const ids = t.store.listFor('edit').map((c) => c.id);
  assert.deepStrictEqual(ids, t.store.visible().map((c) => c.id));
  assert.deepStrictEqual([ids.length, new Set(ids).size, ids.slice(-4)], [34, 34, ['s1', 's2', 'r1', 'r2']]);
  assert.deepStrictEqual(t.engine.sent, []);
  // HD and SD separate: both lists and the radio channels; radio hidden: without them
  const sep = setup({ deps: { settings: { separate: true } }, fixture: { separate: true } });
  assert.deepStrictEqual(sep.store.listFor('edit').map((c) => c.id), sep.store.listFor('hd').concat(sep.store.listFor('sd'), sep.store.listFor('radio')).map((c) => c.id));
  assert.strictEqual(sep.store.listFor('edit').length, 34);
  const noRadio = setup({ deps: { settings: { radio: false } } });
  assert.strictEqual(noRadio.store.listFor('edit').length, 32);
  // before a channel plays it opens on the first row
  const empty = setup({ channels: false });
  menuOk(empty, 'favedit');
  assert.deepStrictEqual([empty.s().overlay, empty.s().listTab, empty.s().listCur, empty.store.listFor('edit')], ['favedit', 'edit', 0, []]);
  empty.press('ok', 'red', 'up', 'down', 'chup', 'chdown', 'd1');   // nothing to mark
  assert.deepStrictEqual([empty.s().overlay, empty.s().favs, empty.s().listCur], ['favedit', {}, 0]);
});

test('favourites editor: ▲ ▼ wrap, CH pages by 11 and clamps, digits jump; the other keys of the list do nothing', () => {
  const t = setup();
  t.settle();
  menuOk(t, 'favedit');
  assert.strictEqual(t.s().listCur, 0);
  t.press('up');
  assert.strictEqual(t.s().listCur, 33);
  t.press('down');
  assert.strictEqual(t.s().listCur, 0);
  t.press('chdown');
  assert.strictEqual(t.s().listCur, 11);
  t.press('chdown', 'chdown');
  assert.strictEqual(t.s().listCur, 33);
  t.press('chdown');
  assert.strictEqual(t.s().listCur, 33);
  t.press('chup');
  assert.strictEqual(t.s().listCur, 22);
  t.press('chup', 'chup', 'chup');
  assert.strictEqual(t.s().listCur, 0);
  t.press('d2');
  assert.strictEqual(t.s().listCur, 1);
  t.press('d0');
  assert.strictEqual(t.s().listCur, 19);
  t.press('d1');                               // "201": the first radio channel
  assert.strictEqual(t.s().listCur, 32);
  t.clock.advance(createStore.TIMINGS.LIST_DIGITS);
  t.press('d3');                               // a new number
  assert.strictEqual(t.s().listCur, 2);
  // no tabs, no guide, no settings from here: the keys of the channel list that are not the editor's
  const before = t.s();
  t.press('left', 'right', 'guide', 'list', 'blue', 'green', 'yellow', 'info', 'prech');
  assert.strictEqual(t.s(), before);
  assert.deepStrictEqual(t.tunes(), []);
  // the key table of the screen
  const keys = (act) => [].concat(...createStore.KEYMAP.favedit.filter((r) => r.act === act).map((r) => r.keys)).sort();
  assert.deepStrictEqual(keys('listFav'), ['ok', 'red']);
  assert.deepStrictEqual(keys('listMove'), ['down', 'up']);
  assert.deepStrictEqual(keys('listPage'), ['chdown', 'chup']);
  assert.deepStrictEqual(keys('listDigit'), ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8', 'd9']);
  assert.deepStrictEqual(keys('close'), ['back']);
  assert.strictEqual(createStore.KEYMAP.favedit.length, 6);
});

test('favourites editor: OK and red set and remove the star, without a toast and without tuning; Back closes', () => {
  const t = setup();
  t.settle();
  t.engine.clear();
  menuOk(t, 'favedit');
  const row = () => [t.s().overlay, t.s().listTab, t.s().listCur, t.s().toast];
  t.press('down', 'ok');                       // h2
  assert.deepStrictEqual(t.s().favs, { h2: true });
  assert.deepStrictEqual(row(), ['favedit', 'edit', 1, '']);
  assert.deepStrictEqual(t.storage.m['ftv.favs'], [{ id: 'h2', name: 'HD Sender 2', mux: 'm/2', kind: 'hd' }]);
  t.press('down', 'red');                      // h3, with the red key
  assert.deepStrictEqual(t.s().favs, { h2: true, h3: true });
  assert.deepStrictEqual(row(), ['favedit', 'edit', 2, '']);
  t.press('up', 'red');                        // h2 off again: the cursor stays on its row
  assert.deepStrictEqual(t.s().favs, { h3: true });
  assert.deepStrictEqual(row(), ['favedit', 'edit', 1, '']);
  t.press('up', 'ok');                         // the tuned channel is a row like any other
  assert.deepStrictEqual(t.s().favs, { h1: true, h3: true });
  t.press('down', 'down', 'ok');               // h3 off
  assert.deepStrictEqual(t.s().favs, { h1: true });
  assert.deepStrictEqual(row(), ['favedit', 'edit', 2, '']);
  assert.deepStrictEqual(t.storage.m['ftv.favs'].map((r) => r.id), ['h1']);
  t.press('back');
  assert.deepStrictEqual([t.s().overlay, t.s().tuned, t.s().zapTab, t.s().toast], [null, 'h1', 'all', '']);
  assert.deepStrictEqual(t.engine.sent, []);
  assert.deepStrictEqual(t.store.listFor('fav').map((c) => c.id), ['h1']);
});

test('favourites editor: a removal leaves the zap list alone while it is open; leaving it with fewer than two favourites gives zapping back to the full list', () => {
  // however the editor is left: Back, an engine error, the exit dialog
  const ways = {
    back: (t) => { t.press('back'); return null; },
    error: (t) => { t.engine.emit('error', { code: 'NO_DATA', detail: '', channelId: 'h2' }); return null; },
    exit: (t) => { t.press('exit'); return 'exit'; }
  };
  for (const way of Object.keys(ways)) {
    const t = withFavZap();
    menuOk(t, 'favedit');
    assert.strictEqual(t.s().listCur, 1);        // on the tuned h2
    t.press('ok');                               // the star of h2 goes: one favourite left
    assert.deepStrictEqual([t.s().favs, t.s().zapTab, t.storage.m['ftv.tab']], [{ h3: true }, 'fav', 'fav'], way);
    const overlay = ways[way](t);
    assert.deepStrictEqual([t.s().overlay, t.s().zapTab, t.storage.m['ftv.tab']], [overlay, 'all', 'all'], way);
    assert.strictEqual(!!t.s().error, way === 'error');
    assert.deepStrictEqual(t.tunes(), []);
  }
  // two favourites when it closes (others than before): the favourites stay the zap list
  const t = withFavZap();
  menuOk(t, 'favedit');
  t.press('ok', 'down', 'ok');                   // h2 and h3 off
  assert.deepStrictEqual([t.s().favs, t.s().zapTab], [{}, 'fav']);
  t.press('down', 'ok', 'down', 'ok');           // h4 and h5 on
  t.press('back');
  assert.deepStrictEqual([t.s().overlay, t.s().zapTab, t.store.zapList().map((c) => c.id)], [null, 'fav', ['h4', 'h5']]);
  // with another zap list nothing changes at all
  const u = setup();
  u.settle();
  menuOk(u, 'favedit');
  u.press('ok', 'ok', 'back');
  assert.deepStrictEqual([u.s().favs, u.s().zapTab, u.storage.m['ftv.tab']], [{}, 'all', undefined]);
  // HD and SD separate: the full list of the tuned channel's kind
  const v = setup({ deps: { settings: { separate: true } }, fixture: { separate: true } });
  for (const fav of ['h5', 's1']) { v.store.zapTo(fav); v.settle(); favOk(v); v.press('back'); }
  v.press('red', 'ok');                          // s1 from the favourites tab
  assert.deepStrictEqual([v.s().zapTab, v.s().tuned], ['fav', 's1']);
  v.settle();
  menuOk(v, 'favedit');
  v.press('ok');                                 // the cursor is on the tuned s1
  assert.deepStrictEqual([v.s().favs, v.s().zapTab], [{ h5: true }, 'fav']);
  v.press('back');
  assert.deepStrictEqual([v.s().zapTab, v.storage.m['ftv.tab']], ['sd', 'sd']);
});

test('favourites editor: an engine error closes it; a channel list message keeps it and clamps the cursor', () => {
  const t = setup();
  t.settle();
  menuOk(t, 'favedit');
  t.press('up');
  assert.strictEqual(t.s().listCur, 33);         // r2, the last row
  t.engine.emit('channels', fixture({ radio: false }));
  assert.deepStrictEqual([t.s().overlay, t.s().listTab, t.s().listCur], ['favedit', 'edit', 31]);
  assert.strictEqual(t.store.listFor('edit').length, 32);
  t.engine.emit('error', { code: 'NO_DATA', detail: '', channelId: 'h1' });
  assert.deepStrictEqual([t.s().overlay, t.s().error.code, t.store.screen()], [null, 'NO_DATA', 'error']);
  // an error of another channel is not for the screen: the editor stays
  const u = setup();
  u.settle();
  menuOk(u, 'favedit');
  u.engine.emit('error', { code: 'NO_DATA', detail: '', channelId: 'h9' });
  assert.deepStrictEqual([u.s().overlay, u.s().error], ['favedit', null]);
});

// ---- main menu ----------------------------------------------------------------------------------

test('menu: eleven rows in three groups; the technical page shows its switch', () => {
  assert.deepStrictEqual(createStore.MENU.map((m) => m.key), ['epg', 'list', 'pick', 'sweep', 'favlist', 'favedit', 'chan', 'settings', 'diag', 'help', 'exit']);
  const t = setup();
  t.settle();
  assert.deepStrictEqual(t.store.menuRows(), [
    { key: 'epg', icon: 'epg', label: 'Programmübersicht', value: '', group: false },
    { key: 'list', icon: 'list', label: 'Senderliste', value: '', group: false },
    { key: 'pick', icon: 'pick', label: 'Sender nach Nummer', value: '', group: false },
    { key: 'sweep', icon: 'sweep', label: 'Programmdaten laden', value: '', group: false },
    { key: 'favlist', icon: 'favlist', label: 'Favoriten', value: '', group: true },
    { key: 'favedit', icon: 'favedit', label: 'Favoriten bearbeiten', value: '', group: false },
    { key: 'chan', icon: 'chan', label: 'Teletext, Untertitel, Ton', value: '', group: true },
    { key: 'settings', icon: 'settings', label: 'Einstellungen', value: '', group: false },
    { key: 'diag', icon: 'diag', label: 'Technische Infos', value: 'Aus', group: false },
    { key: 'help', icon: 'help', label: 'Tastenhilfe', value: '', group: false },
    { key: 'exit', icon: 'exit', label: 'Beenden', value: '', group: false }
  ]);
  menuOk(t, 'diag');
  assert.deepStrictEqual([t.s().overlay, t.s().set.diag, t.store.menuRows()[menuRow('diag')].value], ['menu', true, 'An']);
  // the rows wrap
  t.press('back', 'back', 'up');
  assert.deepStrictEqual([t.s().overlay, t.s().menuRow], ['menu', 10]);
  t.press('down');
  assert.strictEqual(t.s().menuRow, 0);
  // without a channel there is no channel menu: a toast says that nothing plays
  const u = setup({ channels: false });
  menuOk(u, 'chan');
  assert.deepStrictEqual([u.s().overlay, u.s().toast], ['menu', 'Es läuft kein Sender']);
});

test('menu: every row opens its screen', () => {
  const expected = {
    epg: 'epg', list: 'list', pick: 'pick', sweep: null, favlist: 'list', favedit: 'favedit', chan: 'chan',
    settings: 'settings', diag: 'menu', help: 'help', exit: 'exit'
  };
  assert.deepStrictEqual(Object.keys(expected), createStore.MENU.map((m) => m.key));
  for (const key of Object.keys(expected)) {
    const t = setup();
    t.settle();
    menuOk(t, key);
    assert.strictEqual(t.s().overlay, expected[key], key);
    if (key === 'favlist') assert.strictEqual(t.s().listTab, 'fav');
    if (key === 'list') assert.strictEqual(t.s().listTab, 'all');
    assert.deepStrictEqual(t.tunes(), [], key);
  }
});

// ---- guide ----------------------------------------------------------------------------------

function withEpg(t, id) {
  const n = t.clock.now(), m = 60000;
  t.engine.emit('epg', {
    channelId: id, status: 'full', events: [
      { start: n - 120 * m, end: n - 60 * m, title: 'Vorbei', desc: 'x' },
      { start: n - 30 * m, end: n + 30 * m, title: 'Jetzt', desc: 'a' },
      { start: n + 30 * m, end: n + 60 * m, title: 'Danach', desc: 'b' },
      { start: n + 60 * m, end: n + 120 * m, title: 'Später', desc: 'c' }
    ]
  });
}

test('guide: opens on the tuned channel; channel cursor wraps and pages by 11', () => {
  const t = setup();
  t.press('chup', 'chup');
  t.settle();
  t.press('guide');
  assert.deepStrictEqual([t.s().overlay, t.s().epgCur, t.s().epgProg], ['epg', 2, 0]);
  t.press('up', 'up', 'up');
  assert.strictEqual(t.s().epgCur, 31);
  t.press('down');
  assert.strictEqual(t.s().epgCur, 0);
  t.press('chdown');
  assert.strictEqual(t.s().epgCur, 11);
  t.press('chdown', 'chdown', 'chdown', 'chdown');
  assert.strictEqual(t.s().epgCur, 31);
  t.press('chup');
  assert.strictEqual(t.s().epgCur, 20);
  t.press('chup', 'chup', 'chup', 'chup');
  assert.strictEqual(t.s().epgCur, 0);
});

test('guide: ◄ changes the list as in the channel list and passes over a list without channels', () => {
  const t = setup();
  t.settle();
  t.press('guide', 'down');
  assert.deepStrictEqual([t.s().epgTab, t.s().epgCur], ['all', 1]);
  t.press('left');                             // no favourites yet: on to the radio stations
  assert.deepStrictEqual([t.s().epgTab, t.s().epgCur, t.store.epgList().map((c) => c.id)], ['radio', 0, ['r1', 'r2']]);
  t.press('left');
  assert.deepStrictEqual([t.s().epgTab, t.s().epgCur], ['all', 0]);   // back on the channel that plays
  // with favourites the order is that of the channel list, backwards
  const v = withFavZap();                      // h2 and h3, h2 plays
  v.press('guide');
  assert.deepStrictEqual([v.s().epgTab, v.s().epgCur], ['fav', 0]);
  v.press('left');
  assert.deepStrictEqual([v.s().epgTab, v.s().epgCur], ['all', 1]);
  v.press('left');
  assert.strictEqual(v.s().epgTab, 'radio');
  v.press('left');
  assert.strictEqual(v.s().epgTab, 'fav');
  // nothing else to show: ◄ changes nothing
  const w = setup({ deps: { settings: { radio: false } }, fixture: { radio: false } });
  w.settle();
  w.press('guide');
  const before = w.s();
  w.press('left');
  assert.strictEqual(w.s(), before);
});

test('guide: opens on the list ▲ ▼ go through; on the first list with the playing channel when that is not in it', () => {
  const t = setup();
  t.settle();
  t.press('ok', 'right', 'right', 'down', 'ok');   // r2 from the radio list
  assert.deepStrictEqual([t.s().tuned, t.s().zapTab], ['r2', 'radio']);
  t.settle();
  t.press('guide');
  assert.deepStrictEqual([t.s().epgTab, t.s().epgCur], ['radio', 1]);
  t.press('back');
  // a station chosen by number while ▲ ▼ go through all channels
  const u = setup();
  u.settle();
  u.store.zapTo('r1');
  u.settle();
  assert.strictEqual(u.s().zapTab, 'all');
  u.press('guide');
  assert.deepStrictEqual([u.s().epgTab, u.s().epgCur], ['radio', 0]);
});

test('guide: OK makes the guide\'s list the zap list, as the channel list does', () => {
  const t = setup();
  t.settle();
  t.press('guide', 'left', 'down', 'ok');      // r2 in the radio list
  assert.deepStrictEqual([t.s().overlay, t.s().tuned, t.s().zapTab, t.storage.m['ftv.tab']], [null, 'r2', 'radio', 'radio']);
  t.settle();
  t.press('chup');                             // ▲ ▼ go on through the radio stations
  assert.strictEqual(t.s().tuned, 'r1');
  t.settle();
  t.press('guide', 'left', 'down', 'down', 'ok');
  assert.deepStrictEqual([t.s().tuned, t.s().zapTab], ['h3', 'all']);
});

test('guide: programme cursor stays within the known programmes and resets on channel change', () => {
  const t = setup();
  withEpg(t, 'h1');
  t.settle();
  t.press('guide');
  assert.strictEqual(t.store.screen(), 'epg');
  t.press('right');                            // into the programmes of h1
  assert.deepStrictEqual([t.store.screen(), t.s().epgPane, t.s().epgProg], ['epgprog', true, 0]);
  t.press('up');
  assert.strictEqual(t.s().epgProg, 0);
  t.press('down', 'down', 'down', 'down', 'down');
  assert.deepStrictEqual([t.s().epgProg, t.s().epgCur], [2, 0]);   // 3 upcoming programmes (the past one is dropped); the channel stays
  t.press('up');
  assert.strictEqual(t.s().epgProg, 1);
  t.press('left');                             // back to the channels: the first programme again
  assert.deepStrictEqual([t.store.screen(), t.s().epgPane, t.s().epgProg], ['epg', false, 0]);
  t.press('right', 'down', 'back');            // Back does the same and leaves the guide open
  assert.deepStrictEqual([t.s().overlay, t.s().epgPane, t.s().epgProg], ['epg', false, 0]);
  t.press('down');
  assert.deepStrictEqual([t.s().epgCur, t.s().epgProg], [1, 0]);
  const before = t.s();
  t.press('right');                            // h2 has no data: there is nothing to go into
  assert.strictEqual(t.s(), before);
  // the guide opens on its channels every time
  t.press('up', 'right', 'guide');
  assert.deepStrictEqual([t.s().overlay, t.s().epgPane], [null, true]);
  t.press('guide');
  assert.deepStrictEqual([t.s().overlay, t.s().epgPane], ['epg', false]);
});

test('guide: OK closes the guide and tunes the channel under the cursor, whichever programme is marked; no reminder', () => {
  for (let prog = 0; prog < 3; prog++) {
    const reminders = [];
    const t = setup({ deps: { setReminder: (c, p) => reminders.push([c.id, p.title]) } });
    withEpg(t, 'h1');
    withEpg(t, 'h3');
    t.settle();
    t.press('guide', 'down', 'down');            // h3
    if (prog) t.press('right');
    for (let i = 1; i < prog; i++) t.press('down');
    assert.deepStrictEqual([t.s().epgCur, t.s().epgProg], [2, prog ? prog - 1 : 0]);
    t.press('ok');
    assert.deepStrictEqual([t.s().overlay, t.s().tuned, t.s().toast], [null, 'h3', ''], 'programme ' + prog);
    assert.deepStrictEqual(t.tunes(), ['h3']);
    assert.deepStrictEqual(reminders, []);
  }
});

test('guide: OK on a channel without data tunes it; scrambled channels have no programmes', () => {
  const t = setup();
  t.settle();
  t.press('guide', 'down', 'ok');
  assert.deepStrictEqual(t.tunes(), ['h2']);
  withEpg(t, 'h29');
  assert.deepStrictEqual(t.store.programmes('h29', 6), []);
});

test('guide: yellow has no function (until 0.6 it started the sweep); blue opens settings', () => {
  const t = setup();
  t.press('guide');
  const before = t.s();
  t.press('yellow');
  assert.strictEqual(t.s(), before);
  assert.deepStrictEqual(t.engine.sent, []);
  t.press('blue');
  assert.strictEqual(t.s().overlay, 'settings');
});

// The screens the keys act on, each opened from the plain picture.
const SCREEN_OPENERS = {
  tv: () => {},
  menu: (t) => t.press('back'),
  list: (t) => t.press('list'),
  favedit: (t) => menuOk(t, 'favedit'),
  epg: (t) => t.press('guide'),
  epgprog: (t) => { withEpg(t, 'h1'); t.press('guide', 'right'); },
  pick: (t) => menuOk(t, 'pick'),
  chan: (t) => t.press('green'),
  ttx: (t) => { teletext(t); openTtx(t); },
  ttxtoc: (t) => {
    teletext(t);
    btt({ 100: 4, 101: 6 }).concat(ait({ 100: 'Start', 101: 'Nachrichten' })).forEach((l) => t.ttx.store.pushLine(new Uint8Array(l)));
    openTtx(t);
    t.press('right', 'right', 'right', 'right', 'ok');
  },
  ttxnum: (t) => { teletext(t); openTtx(t); t.press('d1'); },
  settings: (t) => t.press('blue'),
  addr: (t) => t.press('blue', 'ok'),
  error: (t) => t.engine.emit('error', { code: 'NO_DATA', detail: '', channelId: 'h1' }),
  exit: (t) => t.press('exit'),
  reset: (t) => t.press('blue', 'up', 'up', 'ok'),
  about: (t) => t.press('blue', 'up', 'ok'),
  help: (t) => menuOk(t, 'help')
};

test('sweep: only the menu row "Programmdaten laden" makes the store send `sweep`; no key does', () => {
  assert.deepStrictEqual(Object.keys(SCREEN_OPENERS).concat('all').sort(), Object.keys(createStore.KEYMAP).sort());
  for (const screen of Object.keys(SCREEN_OPENERS)) {
    for (const key of Object.keys(createStore.KEYS)) {
      const t = setup();
      t.settle();
      SCREEN_OPENERS[screen](t);
      assert.strictEqual(t.store.screen(), screen);
      t.press(key);
      t.clock.advance(5000);
      assert.deepStrictEqual(t.engine.of('sweep'), [], screen + ' / ' + key);
    }
  }
  for (const m of createStore.MENU) {
    const t = setup();
    t.settle();
    menuOk(t, m.key);
    assert.deepStrictEqual(t.engine.of('sweep'), m.key === 'sweep' ? [{ action: 'start' }] : [], m.key);
  }
  Object.keys(createStore.KEYMAP).forEach((screen) => createStore.KEYMAP[screen].forEach((row) => assert.notStrictEqual(row.act, 'startSweep', screen)));
});

test('sweep: the menu row closes the menu and asks the engine once; Back ends a running sweep', () => {
  const t = setup();
  t.settle();
  menuOk(t, 'sweep');
  assert.deepStrictEqual([t.s().overlay, t.s().sweep, t.engine.of('sweep')], [null, null, [{ action: 'start' }]]);
  // the engine answers: paused, the first multiplex
  t.engine.emit('state', { phase: 'paused', channelId: 'h1' });
  t.engine.emit('sweepProgress', { index: 0, total: 3, mux: '330/dvbc/256qam/6900', reason: 'missing', done: false });
  assert.deepStrictEqual([t.s().phase, t.s().sweep.total], ['paused', 3]);
  // Back: the engine is told to stop, the banner goes, a toast says so; no menu
  t.press('back');
  assert.deepStrictEqual([t.s().overlay, t.s().sweep, t.s().toast], [null, null, 'Laden abgebrochen – was gelesen ist, bleibt']);
  assert.deepStrictEqual(t.engine.of('sweep'), [{ action: 'start' }, { action: 'stop' }]);
  // Back again is the menu as ever
  t.press('back');
  assert.strictEqual(t.s().overlay, 'menu');
  // a number entry or the browse preview is ended first, the sweep by the next Back
  const u = setup();
  u.settle();
  u.engine.emit('sweepProgress', { index: 1, total: 3, mux: 'x', reason: 'missing', done: false });
  u.press('d1');
  assert.strictEqual(u.s().digits, '1');
  u.press('back');
  assert.deepStrictEqual([u.s().digits, !!u.s().sweep, u.engine.of('sweep')], ['', true, []]);
  u.press('back');
  assert.deepStrictEqual([u.s().sweep, u.engine.of('sweep')], [null, [{ action: 'stop' }]]);
});

test('sweep: the progress messages of the engine are shown; the last one shows a toast', () => {
  const t = setup();
  t.engine.emit('sweepProgress', { index: 0, total: 3, mux: '330/dvbc/256qam/6900', reason: 'missing', done: false });
  assert.deepStrictEqual(t.s().sweep, { index: 0, total: 3, mux: '330/dvbc/256qam/6900', reason: 'missing' });
  t.engine.emit('sweepProgress', { index: 2, total: 3, mux: '338/dvbc/256qam/6900', reason: 'refresh', done: false });
  assert.deepStrictEqual(t.s().sweep, { index: 2, total: 3, mux: '338/dvbc/256qam/6900', reason: 'refresh' });
  t.engine.emit('sweepProgress', { index: 3, total: 3, mux: '', reason: 'refresh', done: true });
  assert.strictEqual(t.s().sweep, null);
  assert.strictEqual(t.s().toast, 'Programmdaten geladen');
  assert.deepStrictEqual(t.engine.sent, []);
  // the engine ended it with multiplexes left
  t.engine.emit('sweepProgress', { index: 0, total: 3, mux: 'x', reason: 'missing', done: false });
  t.engine.emit('sweepProgress', { index: 1, total: 3, mux: 'x', reason: 'missing', done: true });
  assert.deepStrictEqual([t.s().sweep, t.s().toast], [null, 'Programmdaten nur zum Teil geladen']);
});

test('sweep: nothing to do (done with total 0) shows the up-to-date toast; tuning cancels a sweep', () => {
  const t = setup();
  t.engine.emit('sweepProgress', { index: 0, total: 0, mux: '', reason: 'refresh', done: true });
  assert.strictEqual(t.s().toast, 'Programmdaten sind aktuell');
  t.engine.emit('sweepProgress', { index: 0, total: 2, mux: 'x', reason: 'missing', done: false });
  assert.ok(t.s().sweep);
  t.press('chup');
  assert.strictEqual(t.s().sweep, null);
});

// ---- channel menu and settings ------------------------------------------------------------------

const rowKeys = (t) => t.store.chanRows().map((r) => r.key);
const focused = (t) => t.store.chanRows()[t.store.chanIndex()].key;

test('channel menu: only the rows the channel has a use for; without tracks format and favourite', () => {
  const t = setup();
  assert.deepStrictEqual(rowKeys(t), ['format', 'fav']);
  t.engine.emit('tracks', TRACKS);
  assert.deepStrictEqual(t.store.chanRows(), [
    { key: 'ttx', label: 'Teletext', values: null, at: 0, opts: null },
    // the language names a page only while it is the only one with it
    { key: 'subs', label: 'Untertitel', values: ['Aus', 'DVB · Deutsch', 'Videotext 150'], at: 0, opts: [0, 1, 2] },
    { key: 'audio', label: 'Audiospur', values: ['Deutsch · MP2', 'Deutsch · AC3'], at: 0, opts: null },
    { key: 'format', label: 'Bildformat', values: ['Automatisch', '16:9', 'Zoom'], at: 0, opts: null },
    { key: 'fav', label: 'Favorit', values: ['Nein', 'Ja'], at: 0, opts: null }
  ]);
  // one sound track is no choice; no subtitles and no teletext: no rows
  t.engine.emit('tracks', Object.assign({}, TRACKS, { audio: TRACKS.audio.slice(0, 1), subs: [], teletext: false }));
  assert.deepStrictEqual(rowKeys(t), ['format', 'fav']);
  // languages in the order of the tracks; an unknown one has the track's own name
  t.engine.emit('tracks', Object.assign({}, TRACKS, { subs: [{ kind: 'dvb', lang: 'fra', label: 'DVB · fra' },
    { kind: 'dvb', lang: 'xyz', label: 'DVB · xyz' }, { kind: 'teletext', lang: 'fra', langName: 'Französisch', label: 'Videotext 888' }, { kind: 'teletext', lang: 'deu', langName: 'Deutsch', label: 'Videotext 150' }] }));
  assert.deepStrictEqual([t.store.chanRows()[1].values, t.store.chanRows()[1].opts], [['Aus', 'DVB · fra', 'DVB · xyz', 'Videotext 888', 'Deutsch'], [0, 1, 2, 3, 4]]);
  // the tracks of another channel say nothing about this one
  t.press('chup');
  assert.deepStrictEqual(rowKeys(t), ['format', 'fav']);
  // radio has no picture
  t.store.zapTo('r1');
  assert.deepStrictEqual(rowKeys(t), ['fav']);
  // without a channel nothing
  assert.deepStrictEqual(setup({ channels: false }).store.chanRows(), []);
});

test('channel menu: subtitle pages that have carried text come first, the others say so; none is left out', () => {
  const t = setup();
  const page = (no, lang, text) => ({ kind: 'teletext', lang, langName: lang ? 'Französisch' : '', label: (lang ? 'Französisch · ' : '') + 'Teletext ' + no, page: no, text });
  const arte = (french, german) => t.engine.emit('tracks', Object.assign({}, TRACKS, { update: true, subs: [page('150', '', german), page('151', '', false), page('888', 'fra', french)] }));
  const row = () => { const r = t.store.chanRows().find((x) => x.key === 'subs'); return [r.values, r.opts, r.at]; };
  arte(false, false);
  assert.deepStrictEqual(row(), [['Aus', 'Teletext 150 · noch kein Text', 'Teletext 151 · noch kein Text', 'Französisch · noch kein Text'], [0, 1, 2, 3], 0]);
  arte(true, false);
  assert.deepStrictEqual(row(), [['Aus', 'Französisch', 'Teletext 150 · noch kein Text', 'Teletext 151 · noch kein Text'], [0, 3, 1, 2], 0]);
  // the choice is a page, not a place in the list: it stays when another page gets text
  t.settle();
  t.press('yellow', 'right', 'right');
  assert.deepStrictEqual([row()[2], t.s().opts.subs, t.engine.of('selectSubs').pop()], [2, 1, { index: 0 }], 'an empty page can be chosen');
  arte(true, true);
  assert.deepStrictEqual(row(), [['Aus', 'Teletext 150', 'Französisch', 'Teletext 151 · noch kein Text'], [0, 1, 3, 2], 1]);
  assert.strictEqual(t.s().opts.subs, 1);
});

test('channel menu: no teletext row while the engine reads none', () => {
  const t = setup();
  t.engine.emit('tracks', TRACKS);
  for (const phase of ['paused', 'error', 'off', 'idle']) {
    t.engine.emit('state', { phase, channelId: 'h1' });
    assert.ok(!rowKeys(t).includes('ttx'), phase);
  }
  t.engine.emit('state', { phase: 'playing', channelId: 'h1' });
  assert.ok(rowKeys(t).includes('ttx'));
});

test('channel menu: rows wrap, values change with left and right, messages are sent', () => {
  const t = setup();
  t.engine.emit('tracks', TRACKS);
  t.settle();
  t.press('right', 'right');
  assert.deepStrictEqual([t.s().overlay, focused(t)], ['chan', 'ttx']);
  t.press('left', 'right');                      // the teletext row has no value
  assert.strictEqual(focused(t), 'ttx');
  t.press('up');
  assert.strictEqual(focused(t), 'fav');
  t.press('down', 'down');
  assert.strictEqual(focused(t), 'subs');
  t.press('right');
  assert.strictEqual(t.s().opts.subs, 1);
  t.press('right', 'right');
  assert.strictEqual(t.s().opts.subs, 0);
  assert.deepStrictEqual(t.engine.of('selectSubs'), [{ index: 0 }, { index: 1 }, { index: null }]);
  t.press('down', 'right', 'right', 'left');
  assert.deepStrictEqual([focused(t), t.s().opts.audio], ['audio', 1]);
  assert.deepStrictEqual(t.engine.of('selectAudio'), [{ index: 1 }, { index: 0 }, { index: 1 }]);
  t.press('down', 'right');
  assert.deepStrictEqual([focused(t), t.s().opts.format], ['format', 1]);
  t.press('left', 'left');
  assert.strictEqual(t.s().opts.format, 2);
  t.press('down', 'right');
  assert.deepStrictEqual([focused(t), t.s().favs, t.s().toast], ['fav', { h1: true }, 'Favorit hinzugefügt: HD Sender 1']);
  t.press('ok');
  assert.deepStrictEqual([t.s().overlay, t.s().favs], ['chan', {}]);
  assert.deepStrictEqual(t.engine.sent.map((m) => m.type).filter((x) => !/^select/.test(x)), []);
});

test('channel menu: OK closes on a value row; back and info close; green and yellow go to their row', () => {
  const t = setup();
  t.engine.emit('tracks', TRACKS);
  for (const k of ['ok', 'back', 'info']) {
    t.settle(); t.press('green'); assert.strictEqual(focused(t), 'audio'); t.press(k); assert.strictEqual(t.s().overlay, null, k);
  }
  t.press('yellow');
  assert.strictEqual(focused(t), 'subs');
  t.press('green');
  assert.deepStrictEqual([t.s().overlay, focused(t)], ['chan', 'audio']);
  t.press('yellow');
  assert.strictEqual(focused(t), 'subs');
  // a row the channel does not have: the first one is in focus, and the key does nothing
  t.engine.emit('tracks', Object.assign({}, TRACKS, { audio: [], subs: [], teletext: false }));
  assert.strictEqual(focused(t), 'format');
  t.press('down', 'green');
  assert.strictEqual(focused(t), 'fav');
});

test('channel menu: the focus stays on its row when the tracks arrive', () => {
  const t = setup();
  t.settle();
  t.press('right', 'right', 'down');
  assert.strictEqual(focused(t), 'fav');
  t.engine.emit('tracks', TRACKS);
  assert.strictEqual(focused(t), 'fav');
  // opened with green before the sound tracks are known: there as soon as they are
  t.press('back', 'chup', 'green');
  assert.strictEqual(focused(t), 'format');
  t.engine.emit('state', { phase: 'playing', channelId: 'h2' });
  t.engine.emit('tracks', Object.assign({}, TRACKS, { channelId: 'h2' }));
  assert.strictEqual(focused(t), 'audio');
});

test('channel menu: any other key closes it and does what it does in the TV picture', () => {
  const t = setup();
  t.settle();
  const from = (key) => { t.settle(); t.press('green'); assert.strictEqual(t.s().overlay, 'chan'); t.press(key); };
  from('chup');
  assert.deepStrictEqual([t.s().overlay, t.s().cur, t.s().osd], [null, 'h2', true]);
  from('d5');
  assert.deepStrictEqual([t.s().overlay, t.s().digits], [null, '5']);
  t.press('back');
  from('guide');
  assert.strictEqual(t.s().overlay, 'epg');
  t.press('back');
  from('red');
  assert.deepStrictEqual([t.s().overlay, t.s().listTab], ['list', 'fav']);
  t.press('back');
  from('blue');
  assert.strictEqual(t.s().overlay, 'settings');
  t.press('back');
  from('diag');
  assert.deepStrictEqual([t.s().overlay, t.s().set.diag], [null, true]);
});

test('channel menu: a channel change, an error and a list without the channel close it', () => {
  const t = setup();
  t.press('green');
  t.store.zapTo('h7');
  assert.strictEqual(t.s().overlay, null);
  t.engine.emit('state', { phase: 'playing', channelId: 'h7' });
  t.press('green');
  t.engine.emit('error', { code: 'NO_DATA', detail: '', channelId: 'h7' });
  assert.deepStrictEqual([t.s().overlay, t.s().error.code], [null, 'NO_DATA']);
  const u = setup();
  u.store.zapTo('r1');
  u.press('green');
  assert.strictEqual(u.s().overlay, 'chan');
  u.engine.emit('channels', fixture({ radio: false }));
  assert.notStrictEqual(u.s().overlay, 'chan');
});

test('options: a new tune resets audio and subtitle choice', () => {
  const t = setup();
  t.engine.emit('tracks', TRACKS);
  t.press('green', 'right', 'back');
  assert.strictEqual(t.s().opts.audio, 1);
  t.press('chup');
  assert.strictEqual(t.s().opts.audio, 0);
});

test('settings: rows wrap, values cycle with left/right/OK', () => {
  const t = setup();
  t.press('blue');
  t.press('up');
  assert.strictEqual(t.s().setRow, 11);
  t.press('down');
  assert.strictEqual(t.s().setRow, 0);
  const rows = t.store.setRows();
  assert.deepStrictEqual(rows.map((r) => r.key), ['addr', 'separate', 'netOrder', 'radio', 'logos', 'arrowZap', 'buffer', 'gap', 'quick', 'diag', 'reset', 'about']);
  assert.deepStrictEqual(rows.slice(6, 9).map((r) => [r.label, r.values]), [
    ['Puffer', ['1 Sekunde', '2 Sekunden', '3 Sekunden']],
    ['Umschaltpause', ['2 Sekunden', '3 Sekunden', '4 Sekunden']],
    ['Schneller umschalten (experimentell)', ['An', 'Aus']]
  ]);
  t.press('down', 'down', 'down', 'down', 'down');     // arrowZap
  assert.strictEqual(t.store.setIdx('arrowZap'), 0);
  t.press('right');
  assert.strictEqual(t.s().set.arrowZap, false);
  assert.strictEqual(t.store.setIdx('arrowZap'), 1);
  t.press('left');
  assert.strictEqual(t.s().set.arrowZap, true);
  t.press('ok');
  assert.strictEqual(t.s().set.arrowZap, false);
  t.press('down', 'down', 'down', 'down', 'ok');       // past buffer, gap and quick to diag (off by default)
  assert.strictEqual(t.store.setRows()[t.s().setRow].key, 'diag');
  assert.strictEqual(t.s().set.diag, true);
  assert.deepStrictEqual(t.engine.sent.filter((m) => m.type === 'loadChannels' || m.type === 'init'), []);
  assert.deepStrictEqual(t.storage.m['ftv.settings'], { box: '', separate: false, netOrder: false, radio: true, logos: 0, arrowZap: false, buffer: 0, gap: 0, quick: false, diag: true });
});

test('settings: the last row opens the page "Über Fritizen"; OK or Back lead back to it', () => {
  const t = setup();
  t.press('blue', 'up');
  const row = t.store.setRows()[t.s().setRow];
  assert.deepStrictEqual([row.key, row.label, row.values], ['about', 'Über Fritizen', [createStore.VERSION.replace('Fritizen', 'Version')]]);
  assert.strictEqual(t.store.setIdx('about'), 0);
  for (const open of ['ok', 'left', 'right']) {
    for (const close of ['ok', 'back']) {
      t.press(open);
      assert.strictEqual(t.s().overlay, 'about');
      assert.strictEqual(t.store.screen(), 'about');
      t.press('up', 'down', 'left', 'right');  // nothing to move on the page
      assert.strictEqual(t.s().overlay, 'about');
      t.press(close);
      assert.strictEqual(t.s().overlay, 'settings');
      assert.strictEqual(t.s().setRow, 11, 'back on the row it was opened from');
    }
  }
  assert.strictEqual(t.storage.m['ftv.settings'].arrowZap, true);
  assert.deepStrictEqual(t.storage.m['ftv.settings'], t.s().set, 'no setting was changed');
  assert.deepStrictEqual(t.engine.sent.filter((m) => m.type === 'loadChannels' || m.type === 'init'), []);
  // an error closes the page, as it closes the key help
  t.press('ok');
  t.engine.emit('error', { code: 'NO_DATA', detail: '', channelId: 'h1' });
  assert.strictEqual(t.s().overlay, null);
  assert.strictEqual(t.store.screen(), 'error');
});

test('settings: "Schneller umschalten" is off by default, goes to the engine with init and is stored', () => {
  const t = setup();
  t.engine.clear();
  t.press('blue', 'down', 'down', 'down', 'down', 'down', 'down', 'down', 'down');
  assert.strictEqual(t.store.setRows()[t.s().setRow].key, 'quick');
  assert.deepStrictEqual([t.s().set.quick, t.store.setIdx('quick')], [false, 1]);
  t.press('right');
  assert.deepStrictEqual([t.s().set.quick, t.store.setIdx('quick'), t.storage.m['ftv.settings'].quick], [true, 0, true]);
  t.press('ok');
  assert.strictEqual(t.s().set.quick, false);
  assert.deepStrictEqual(t.engine.of('init').map((p) => p.quickStart), [true, false]);
  assert.deepStrictEqual(t.engine.of('tune'), [], 'the running channel goes on');
});

test('settings: buffer and tune gap cycle through three values and send init with them', () => {
  const t = setup();
  t.store.setBox('192.168.0.1');
  t.engine.clear();
  const row = () => t.store.setRows()[t.s().setRow].key;
  const last = () => { const all = t.engine.of('init'); return [all.length, all[all.length - 1]]; };
  const init = (profile, bufferMs, minTuneGapMs) => ({ box: '192.168.0.1', profile, bufferMs, minTuneGapMs, quickStart: false });
  t.press('blue', 'down', 'down', 'down', 'down', 'down', 'down');
  assert.deepStrictEqual([row(), t.store.setIdx('buffer')], ['buffer', 0]);
  t.press('right');
  assert.deepStrictEqual([t.s().set.buffer, t.store.setIdx('buffer')], [1, 1]);
  assert.deepStrictEqual(last(), [1, init('stable', 2000, 2000)]);
  t.press('ok');
  assert.strictEqual(t.s().set.buffer, 2);
  assert.deepStrictEqual(last(), [2, init('stable', 3000, 2000)]);
  t.press('right');                            // wraps
  assert.strictEqual(t.s().set.buffer, 0);
  assert.deepStrictEqual(last(), [3, init('fast', 1000, 2000)]);
  t.press('left');
  assert.strictEqual(t.s().set.buffer, 2);
  assert.deepStrictEqual(last(), [4, init('stable', 3000, 2000)]);
  t.press('down');
  assert.deepStrictEqual([row(), t.store.setIdx('gap')], ['gap', 0]);
  t.press('right');
  assert.deepStrictEqual([t.s().set.gap, t.store.setIdx('gap')], [1, 1]);
  assert.deepStrictEqual(last(), [5, init('stable', 3000, 3000)]);
  t.press('ok');
  assert.strictEqual(t.s().set.gap, 2);
  assert.deepStrictEqual(last(), [6, init('stable', 3000, 4000)]);
  t.press('right');                            // wraps
  assert.strictEqual(t.s().set.gap, 0);
  assert.deepStrictEqual(last(), [7, init('stable', 3000, 2000)]);
  t.press('left', 'up', 'right');              // gap 4 s; buffer back to 1 s: the profile follows the buffer only
  assert.deepStrictEqual([t.s().set.buffer, t.s().set.gap], [0, 2]);
  assert.deepStrictEqual(last(), [9, init('fast', 1000, 4000)]);
  assert.deepStrictEqual([t.storage.m['ftv.settings'].buffer, t.storage.m['ftv.settings'].gap], [0, 2]);
  // neither reloads the channel list nor tunes
  assert.deepStrictEqual(t.engine.sent.filter((m) => m.type !== 'init'), []);
});

test('settings: separate and radio send loadChannels; separate toasts', () => {
  const t = setup();
  t.press('blue', 'down', 'right');
  assert.strictEqual(t.s().set.separate, true);
  assert.deepStrictEqual(t.engine.of('loadChannels'), [{ separate: true, radio: true }]);
  assert.strictEqual(t.s().toast, 'Senderliste wird neu geladen: HD und SD getrennt');
  t.press('left');
  assert.strictEqual(t.s().toast, 'Senderliste wird neu geladen');
  t.press('down', 'down', 'right');
  assert.strictEqual(t.s().set.radio, false);
  assert.deepStrictEqual(t.engine.of('loadChannels').pop(), { separate: false, radio: false });
});

// the fixture's list in another order: the last channel first, numbers from 500
function reordered(order) {
  const m = fixture();
  m.lists.all.reverse();
  m.channels.forEach((c) => { c.num = 500 + (m.lists.all.concat(m.lists.radio)).indexOf(c.id); });
  m.order = order;
  return m;
}
const orderRow = (t) => t.store.setRows().find((r) => r.key === 'netOrder');

test('settings: "Reihenfolge" loads the list by the operator\'s numbers; the channel and the favourites stay', () => {
  const t = setup();
  t.press('blue', 'down', 'down');
  assert.strictEqual(t.store.setRows()[t.s().setRow].key, 'netOrder');
  assert.match(orderRow(t).desc, /Nummern des Kabelanbieters/);
  t.press('right');
  assert.strictEqual(t.s().set.netOrder, true);
  assert.strictEqual(t.storage.m['ftv.settings'].netOrder, true);
  assert.deepStrictEqual(t.engine.sent, [{ type: 'loadChannels', payload: { separate: false, radio: true, numbers: true } }]);
  assert.strictEqual(t.s().toast, 'Senderliste wird neu geladen');
  t.engine.emit('channels', reordered({ applied: true, numbers: 500, unread: 0 }));
  assert.deepStrictEqual([t.s().tuned, t.store.listFor('all')[0].id], ['h1', 's2']);
  assert.deepStrictEqual(t.engine.of('tune'), [], 'nothing is tuned again');
  assert.match(orderRow(t).desc, /stehen am Ende/);
  t.press('left');
  assert.deepStrictEqual(t.engine.of('loadChannels').pop(), { separate: false, radio: true });
  t.engine.emit('channels', fixture());
  assert.strictEqual(t.s().order, null);
});

test('settings: "Reihenfolge" says why the numbers are not used yet', () => {
  const t = setup({ deps: { settings: { netOrder: true } } });
  t.engine.emit('channels', reordered({ applied: false, numbers: 0, unread: 0 }));
  assert.match(orderRow(t).desc, /^Gilt noch nicht: Die Nummern kommen/);
  t.engine.emit('channels', reordered({ applied: false, numbers: 500, unread: 20 }));
  assert.match(orderRow(t).desc, /^Gilt noch nicht: .*„Programmdaten laden“/);
});

test('"Reihenfolge": the list and the guide keep their cursor on its channel when the order changes', () => {
  for (const [open, cur, list] of [['ok', 'listCur', (t) => t.store.listFor('all')], ['guide', 'epgCur', (t) => t.store.epgList()]]) {
    const t = setup({ deps: { settings: { netOrder: true } } });
    t.settle();
    t.press(open, 'down', 'down', 'down');
    const id = list(t)[t.s()[cur]].id;
    t.engine.emit('channels', reordered({ applied: true, numbers: 500, unread: 0 }));
    assert.strictEqual(list(t)[t.s()[cur]].id, id, open);
  }
});

test('"Reihenfolge": a finished load of programme data loads the list again if the numbers were waited for, never while something is open', () => {
  const run = (order, before) => {
    const t = setup({ deps: { settings: { netOrder: !!order } } });
    t.engine.emit('channels', order ? reordered(order) : fixture());
    t.settle();
    t.engine.clear();
    t.engine.emit('sweepProgress', { index: 0, total: 2, mux: 'm/1', reason: 'missing', done: false });
    if (before) before(t);
    t.engine.emit('sweepProgress', { index: 2, total: 2, mux: 'm/1', reason: 'missing', done: true });
    return t.engine.of('loadChannels').length;
  };
  const waiting = { applied: false, numbers: 500, unread: 20 };
  assert.strictEqual(run(waiting), 1);
  assert.strictEqual(run(waiting, (t) => { t.press('guide'); assert.strictEqual(t.s().overlay, 'epg'); }), 0);
  assert.strictEqual(run({ applied: true, numbers: 500, unread: 0 }), 0);
  assert.strictEqual(run(null), 0);
});

const loadEnds = (t, index, total) => t.engine.emit('sweepProgress', { index, total, mux: 'm/1', reason: 'missing', done: true });
const waitsForNumbers = () => {
  const t = setup({ deps: { settings: { netOrder: true } } });
  t.engine.emit('channels', reordered({ applied: false, numbers: 500, unread: 20 }));
  t.settle();
  t.engine.clear();
  return t;
};
const byNumber = () => reordered({ applied: true, numbers: 500, unread: 0 });
const first = (t) => t.store.listFor('all')[0].id;

test('"Reihenfolge": a load of programme data that ended early does not load the list again', () => {
  const t = waitsForNumbers();
  loadEnds(t, 1, 5);
  assert.deepStrictEqual(t.engine.sent, []);
  loadEnds(t, 0, 0);                           // nothing was due: that is complete
  assert.strictEqual(t.engine.of('loadChannels').length, 1);
});

test('"Reihenfolge": the list that comes after a load waits while a list is open or a number is typed', () => {
  // the channel list opened in between, left with Back
  let t = waitsForNumbers();
  const before = first(t);
  t.engine.emit('channels', fixture());        // the box's order: h1 first
  t.engine.emit('channels', Object.assign(fixture(), { order: { applied: false, numbers: 500, unread: 20 } }));
  loadEnds(t, 2, 2);
  t.press('ok', 'down', 'down');
  assert.strictEqual(t.s().overlay, 'list');
  const cur = t.s().listCur;
  t.engine.emit('channels', byNumber());
  assert.deepStrictEqual([first(t), t.s().listCur, t.s().order.applied], ['h1', cur, false]);
  t.press('back');
  assert.deepStrictEqual([t.s().overlay, first(t), t.s().order.applied], [null, before, true]);

  // a number typed in between means the channel it was typed for
  t = waitsForNumbers();
  t.engine.emit('channels', Object.assign(fixture(), { order: { applied: false, numbers: 500, unread: 20 } }));
  loadEnds(t, 2, 2);
  t.press('d3', 'd2');
  t.engine.emit('channels', byNumber());
  t.press('ok');
  assert.deepStrictEqual([t.s().tuned, t.s().digits, t.s().order.applied], ['s2', '', true]);

  // the app hidden with the list open: nobody looks at it
  t = waitsForNumbers();
  loadEnds(t, 2, 2);
  t.press('ok');
  t.engine.emit('channels', byNumber());
  assert.strictEqual(t.s().order.applied, false);
  t.store.setVisible(false);
  assert.strictEqual(t.s().order.applied, true);
});

test('"Reihenfolge": a newer list takes the place of one that waits', () => {
  const t = waitsForNumbers();
  loadEnds(t, 2, 2);
  t.press('blue', 'down', 'down');
  t.engine.emit('channels', byNumber());
  assert.strictEqual(t.s().order.applied, false);
  t.press('left');                             // back to the box's order while the other list waits
  t.engine.emit('channels', fixture());
  assert.deepStrictEqual([first(t), t.s().order], ['h1', null], 'the list the user asked for is not held back');
  t.press('back');
  assert.deepStrictEqual([first(t), t.s().order], ['h1', null]);
  // the setting changed before the answer: that one is dropped by the engine, the next is the user's
  const u = waitsForNumbers();
  loadEnds(u, 2, 2);
  u.press('blue', 'down', 'right');
  u.engine.emit('channels', Object.assign(fixture({ separate: true }), { order: { applied: true, numbers: 500, unread: 0 } }));
  assert.strictEqual(u.s().order.applied, true);
});

test('settings: "Reihenfolge" promises nothing more when a complete load left too many channels unread', () => {
  const t = waitsForNumbers();
  loadEnds(t, 2, 2);
  t.engine.emit('channels', reordered({ applied: false, numbers: 500, unread: 20 }));
  const text = orderRow(t).desc;
  assert.match(text, /^Gilt nicht: .*Es bleibt bei der Reihenfolge der FRITZ!Box/);
  // no longer than the longest description before it: the page has room for that
  assert.ok(text.length < 170, text.length + ' characters');
  // another list later: "Programmdaten laden" may help again
  t.engine.emit('channels', reordered({ applied: false, numbers: 500, unread: 20 }));
  assert.match(orderRow(t).desc, /^Gilt noch nicht: .*„Programmdaten laden“/);
});

test('settings: zap tab is corrected when the tab set changes', () => {
  const t = setup();
  t.press('blue', 'down', 'right');            // separate on, tuned h1 (hd)
  assert.strictEqual(t.s().zapTab, 'hd');
  assert.deepStrictEqual(t.store.tabs(), ['hd', 'sd', 'fav', 'radio']);
  t.engine.emit('channels', fixture({ separate: true }));
  assert.strictEqual(t.s().tuned, 'h1');
  t.press('left');                             // separate off again
  assert.strictEqual(t.s().zapTab, 'all');
  t.engine.emit('channels', fixture());
  t.press('back');
  t.store.zapTo('s1');                         // an SD channel
  t.press('blue', 'down', 'right');
  assert.strictEqual(t.s().zapTab, 'sd');
  t.press('left');
  assert.strictEqual(t.s().zapTab, 'all');
});

test('settings: hiding radio while the zap tab is radio falls back to the first tab', () => {
  const t = setup();
  t.settle();
  t.press('ok', 'right', 'right', 'ok');       // radio tab, tune r1
  assert.strictEqual(t.s().zapTab, 'radio');
  t.press('blue', 'down', 'down', 'down', 'right');    // radio off
  assert.strictEqual(t.s().set.radio, false);
  assert.strictEqual(t.s().zapTab, 'all');
});

test('settings: setBox sends init; a changed address reloads the list', () => {
  const t = setup();
  t.store.setBox('  192.168.178.1 ');
  assert.strictEqual(t.s().set.box, '192.168.178.1');
  assert.deepStrictEqual(t.engine.of('init'), [initFor('192.168.178.1')]);
  assert.strictEqual(t.store.setRows()[0].values[0], '192.168.178.1');
  // a changed address reloads the list even though one is loaded; the same address does not
  assert.strictEqual(t.engine.of('loadChannels').length, 1);
  t.store.setBox('192.168.178.1');
  assert.strictEqual(t.engine.of('loadChannels').length, 1);
  assert.strictEqual(t.engine.of('init').length, 2);
});

test('box found by the engine: the setting follows and is stored, a toast names it; nothing is sent to the engine', () => {
  const t = setup();
  t.settle();
  t.engine.clear();
  t.engine.emit('error', { code: 'BOX_UNREACHABLE', detail: 'd', channelId: null });
  assert.ok(t.s().error);
  t.engine.emit('box', { address: '192.168.0.7', name: 'FRITZ!Box 6690 Cable', was: '192.168.178.1' });
  assert.strictEqual(t.s().set.box, '192.168.0.7');
  assert.strictEqual(t.s().toast, 'FRITZ!Box 6690 Cable gefunden unter 192.168.0.7');
  assert.strictEqual(t.s().error, null, 'an error box of the old address goes');
  assert.strictEqual(t.store.setRows()[0].values[0], '192.168.0.7');
  const stored = Object.keys(t.storage.m).map((k) => t.storage.m[k]).filter((v) => v && typeof v === 'object' && 'box' in v);
  assert.deepStrictEqual(stored.map((v) => v.box), ['192.168.0.7']);
  // the engine has switched by itself and loads that box's list
  assert.deepStrictEqual([t.engine.of('init'), t.engine.of('loadChannels')], [[], []]);
  // a later settings change names the found address to the engine
  t.store.setBox('192.168.0.7');
  assert.deepStrictEqual(t.engine.of('init'), [initFor('192.168.0.7')]);
  assert.strictEqual(t.engine.of('loadChannels').length, 0, 'the same address: no reload');
});

test('box found by the engine: the factory address is stored as "not set"; no name: "FRITZ!Box"; no address: ignored', () => {
  const t = setup();
  t.store.setBox('192.168.0.7');
  t.engine.emit('box', { address: '192.168.178.1', name: '', was: '192.168.0.7' });
  assert.strictEqual(t.s().set.box, '');
  assert.strictEqual(t.s().toast, 'FRITZ!Box gefunden unter 192.168.178.1');
  assert.strictEqual(t.store.setRows()[0].values[0], '192.168.178.1');
  t.engine.emit('box', { address: '', name: 'x' });
  t.engine.emit('box', {});
  assert.strictEqual(t.s().set.box, '');
  // only an IPv4 address of a home network is taken and kept
  const stored = JSON.stringify(t.storage.m['ftv.settings']);
  for (const address of ['tracker.example.net:8443', '8.8.8.8', '192.168.178.20:8080', 'fritz.box', '[::1]', '192.168.178.020']) {
    t.engine.emit('box', { address, name: 'FRITZ!Box' });
    assert.strictEqual(t.s().set.box, '', address);
  }
  assert.strictEqual(JSON.stringify(t.storage.m['ftv.settings']), stored);
});

test('address entry: opens from its row with the address in use; digits and positions wrap', () => {
  const t = setup();
  t.press('blue', 'ok');
  assert.deepStrictEqual([t.s().overlay, t.s().addr], ['addr', { digits: '192168178001', pos: 0 }]);
  assert.deepStrictEqual(t.store.addrCheck(), { ok: true, text: '192.168.178.1' });
  t.press('down');                                   // 1 -> 0
  assert.strictEqual(t.s().addr.digits, '092168178001');
  t.press('down');                                   // 0 -> 9 (wraps)
  assert.strictEqual(t.s().addr.digits, '992168178001');
  t.press('up', 'up');
  assert.strictEqual(t.s().addr.digits, '192168178001');
  t.press('left');                                   // from the first to the last digit
  assert.strictEqual(t.s().addr.pos, 11);
  t.press('right');
  assert.strictEqual(t.s().addr.pos, 0);
  // ◄ ► on the row open the entry as OK does; a stored text that is no IPv4 address starts
  // from the factory address
  t.press('back', 'right');
  assert.strictEqual(t.s().overlay, 'addr');
  const u = setup();
  u.store.setBox('fritz.box');
  u.press('blue', 'left');
  assert.strictEqual(u.s().addr.digits, '192168178001');
});

test('address entry: OK takes a home network address, reloads the list and returns to the settings', () => {
  const t = setup();
  t.press('blue', 'ok');
  // 192.168.178.1 -> 192.168.0.1: the three digits of the third part, typed on the pad
  for (let i = 0; i < 6; i++) t.press('right');
  t.press('d0', 'd0', 'd0');
  assert.deepStrictEqual(t.s().addr, { digits: '192168000001', pos: 9 });
  const lists = t.engine.of('loadChannels').length;
  t.press('ok');
  assert.deepStrictEqual([t.s().overlay, t.s().addr, t.s().setRow], ['settings', null, 0]);
  assert.strictEqual(t.s().set.box, '192.168.0.1');
  assert.strictEqual(t.s().toast, 'FRITZ!Box-Adresse 192.168.0.1 – Senderliste wird neu geladen');
  assert.deepStrictEqual(t.engine.of('init').pop(), initFor('192.168.0.1'));
  assert.strictEqual(t.engine.of('loadChannels').length, lists + 1);
  assert.strictEqual(t.store.setRows()[0].values[0], '192.168.0.1');
  // the same address again: said so, no new list
  t.press('ok', 'ok');
  assert.strictEqual(t.s().toast, 'FRITZ!Box-Adresse unverändert: 192.168.0.1');
  assert.strictEqual(t.engine.of('loadChannels').length, lists + 1);
  // back to the factory address: stored as "not set"
  t.press('ok');
  for (let i = 0; i < 6; i++) t.press('right');
  t.press('d1', 'd7', 'd8', 'ok');
  assert.strictEqual(t.s().set.box, '');
  assert.strictEqual(t.store.setRows()[0].values[0], '192.168.178.1');
  assert.deepStrictEqual(t.engine.of('init').pop(), initFor(''));
});

test('address entry: a part above 255 or an address outside a home network is refused; back cancels', () => {
  const t = setup();
  t.press('blue', 'ok');
  t.press('d3');                                     // 392.…
  assert.strictEqual(t.store.addrCheck().ok, false);
  t.press('ok');
  assert.strictEqual(t.s().overlay, 'addr');
  assert.strictEqual(t.s().toast, 'Kein Teil der Adresse darf größer als 255 sein (hier: 392)');
  t.press('left', 'd0', 'd0', 'd8');                 // 008.168.178.1
  t.press('ok');
  assert.strictEqual(t.s().overlay, 'addr');
  assert.strictEqual(t.s().toast, 'Keine Heimnetz-Adresse (10.x, 172.16–31.x, 192.168.x, 169.254.x)');
  const inits = t.engine.of('init').length;
  t.press('back');
  assert.deepStrictEqual([t.s().overlay, t.s().addr, t.s().set.box], ['settings', null, '']);
  assert.strictEqual(t.engine.of('init').length, inits);
  // the ranges
  const check = (digits) => createStore.selectors.addrCheck({ addr: { digits, pos: 0 } });
  assert.deepStrictEqual(check('010000000138'), { ok: true, text: '10.0.0.138' });
  assert.deepStrictEqual(check('172016000001'), { ok: true, text: '172.16.0.1' });
  assert.deepStrictEqual(check('172031255254'), { ok: true, text: '172.31.255.254' });
  assert.deepStrictEqual(check('169254001001'), { ok: true, text: '169.254.1.1' });
  for (const d of ['172015000001', '172032000001', '192169000001', '127000000001', '008008008008', '000000000000']) assert.strictEqual(check(d).ok, false, d);
});

test('settings: back and blue close', () => {
  const t = setup();
  t.press('blue', 'back');
  assert.strictEqual(t.s().overlay, null);
  t.press('blue', 'blue');
  assert.strictEqual(t.s().overlay, null);
});

// ---- exit -----------------------------------------------------------------------------------

// Plain picture -> menu -> its last entry "Beenden" -> the exit dialog.
const TO_EXIT = ['back', 'up', 'ok'];

test('exit dialog: left/right toggle, OK on cancel closes, back closes', () => {
  const t = setup();
  t.settle();
  t.press(...TO_EXIT);
  assert.deepStrictEqual([t.s().overlay, t.s().exitSel], ['exit', 0]);
  t.press('left');
  assert.strictEqual(t.s().exitSel, 1);
  t.press('right');
  assert.strictEqual(t.s().exitSel, 0);
  t.press('ok');
  assert.strictEqual(t.s().overlay, null);
  t.press(...TO_EXIT);
  assert.strictEqual(t.s().overlay, 'exit');
  t.press('back');
  assert.strictEqual(t.s().overlay, null);
});

test('exit dialog: confirming shows the exited screen (no exitApp), any key restarts', () => {
  const t = setup();
  t.settle();
  t.press(...TO_EXIT, 'left', 'ok');
  assert.strictEqual(t.s().exited, true);
  assert.strictEqual(t.s().overlay, null);
  assert.deepStrictEqual(t.engine.of('stop'), [{}]);
  assert.strictEqual(t.clock.pending, 0);
  t.engine.clear();
  t.press('ok');
  assert.strictEqual(t.s().exited, false);
  assert.deepStrictEqual(t.engine.of('tune'), [{ channelId: 'h1' }]);
});

test('exit dialog: with deps.exitApp the app is exited instead; the exit key asks first, from anywhere', () => {
  const t = setup({ exitApp: true });
  t.settle();
  t.press(...TO_EXIT, 'left', 'ok');
  assert.strictEqual(t.calls.exit, 1);
  assert.strictEqual(t.s().exited, false);
  assert.deepStrictEqual(t.engine.of('stop'), [{}]);
  const u = setup({ exitApp: true });
  const picker = ['back'].concat(Array(menuRow('pick')).fill('down'), 'ok');
  const editor = ['back'].concat(Array(menuRow('favedit')).fill('down'), 'ok');
  for (const open of [['list'], ['guide'], ['blue'], ['green'], ['back'], picker, editor, ['d1']]) {
    u.settle();
    u.press(...open);
    if (open === picker || open === editor) assert.strictEqual(u.s().overlay, open === picker ? 'pick' : 'favedit');
    u.press('exit');
    assert.deepStrictEqual([u.s().overlay, u.s().exitSel, u.s().digits], ['exit', 0, ''], open.join(','));
    assert.strictEqual(u.calls.exit, 0);
    u.press('exit');                               // a second Exit keeps asking
    assert.strictEqual(u.s().overlay, 'exit');
    u.press('back');
  }
  assert.deepStrictEqual(u.engine.of('stop'), []);
  u.press('exit', 'right', 'ok');
  assert.strictEqual(u.calls.exit, 1);
  const v = setup();
  v.press('exit', 'left', 'ok');
  assert.strictEqual(v.s().exited, true);
});

test('exit: when exitApp fails or the app stays visible, the exited screen appears; keys restart', () => {
  const throws = setup({ deps: { exitApp: () => { throw new Error('no'); } } });
  throws.press('exit', 'left', 'ok');
  assert.strictEqual(throws.s().exited, true);
  assert.strictEqual(throws.s().phase, 'off');
  throws.engine.clear();
  throws.press('ok');
  assert.strictEqual(throws.s().exited, false);
  assert.deepStrictEqual(throws.tunes(), ['h1']);
  const fails = setup({ deps: { exitApp: () => false } });
  fails.press('exit', 'left', 'ok');
  assert.strictEqual(fails.s().exited, true);
  // exitApp returns but nothing happens: after EXIT_WAIT the exited screen, any key restarts;
  // the engine's answer to `stop` changes the phase meanwhile
  const stays = setup({ exitApp: true });
  stays.press('exit', 'left', 'ok');
  stays.engine.emit('state', { phase: 'idle', channelId: null });
  assert.strictEqual(stays.s().exited, false);
  stays.clock.advance(createStore.TIMINGS.EXIT_WAIT - 1);
  assert.strictEqual(stays.s().exited, false);
  stays.clock.advance(1);
  assert.strictEqual(stays.s().exited, true);
  // a key while waiting restarts at once and drops the fallback
  const early = setup({ exitApp: true });
  early.press('exit', 'left', 'ok');
  early.engine.emit('state', { phase: 'idle', channelId: null });
  early.engine.clear();
  early.press('chup');
  assert.strictEqual(early.s().phase, 'tuning');
  assert.deepStrictEqual(early.tunes(), ['h1']);
  early.clock.advance(createStore.TIMINGS.EXIT_WAIT);
  assert.strictEqual(early.s().exited, false);
  // the app went to the background as asked: no exited screen; coming back re-tunes
  const hidden = setup({ exitApp: true });
  hidden.press('exit', 'left', 'ok');
  hidden.store.setVisible(false);
  hidden.clock.advance(createStore.TIMINGS.EXIT_WAIT);
  assert.strictEqual(hidden.s().exited, false);
  hidden.engine.clear();
  hidden.store.setVisible(true);
  assert.deepStrictEqual(hidden.tunes(), ['h1']);
});

// ---- errors ---------------------------------------------------------------------------------

test('error codes map to German texts and buttons; the countdown runs only where a new attempt can help', () => {
  const expected = {
    TUNERS_BUSY: ['retry', 'exit'], NO_DATA: ['retry', 'exit'], BOX_UNREACHABLE: ['retry', 'settings', 'exit'],
    NO_CHANNEL_LIST: ['settings'], DVBC_UNAVAILABLE: ['settings'],
    SCRAMBLED: [], NETWORK_DOWN: [], UNSUPPORTED_FORMAT: [], UNKNOWN_CHANNEL: [], SOMETHING_NEW: []
  };
  Object.keys(expected).forEach((code) => {
    const t = setup();
    t.engine.emit('error', { code, detail: 'd', channelId: 'h1' });
    const e = t.s().error;
    assert.strictEqual(e.code, code);
    assert.deepStrictEqual(e.buttons, expected[code], code);
    assert.strictEqual(t.s().retryIn, expected[code][0] === 'retry' ? 10 : 0, code);
    assert.strictEqual(t.s().errSel, 0, code);
    assert.ok(e.title && e.text && e.hint, code);
    assert.strictEqual(t.s().phase, 'playing');   // phase follows the state message, not the error
  });
  const t = setup();
  t.engine.emit('error', { code: 'TUNERS_BUSY', detail: '503', channelId: 'h1' });
  assert.strictEqual(t.s().error.title, 'Alle Empfänger der FRITZ!Box belegt');
  assert.strictEqual(t.s().error.hint, '▲ ▼: anderer Sender · Zurück: schließen, ohne neuen Versuch');
  t.engine.emit('error', { code: 'UNKNOWN_CHANNEL', detail: '', channelId: 'h1' });
  assert.strictEqual(t.s().error.title, 'Sender nicht gefunden');
  assert.strictEqual(t.s().error.text, 'Dieser Sender steht nicht mehr in der Senderliste der FRITZ!Box. Die Liste wurde möglicherweise geändert.');
  assert.strictEqual(t.s().error.hint, '▲ ▼ oder ◄: anderer Sender · Zurück: Meldung schließen');
});

test('error followed by state error: phase becomes error; closing the dialog leaves a black screen, zapping recovers', () => {
  const t = setup();
  t.engine.emit('error', { code: 'UNKNOWN_CHANNEL', detail: '', channelId: 'h1' });
  assert.strictEqual(t.s().phase, 'playing');
  t.engine.emit('state', { phase: 'error', channelId: 'h1' });
  assert.strictEqual(t.s().phase, 'error');
  t.press('back');
  assert.strictEqual(t.s().error, null);
  assert.strictEqual(t.s().phase, 'error');
  t.press('chup');
  assert.deepStrictEqual(t.engine.of('tune'), [{ channelId: 'h2' }]);
  assert.strictEqual(t.s().phase, 'tuning');
});

test('list error while a channel keeps playing: phase stays playing, closing the dialog changes nothing else', () => {
  const t = setup();
  t.engine.emit('error', { code: 'NO_CHANNEL_LIST', detail: '', channelId: null });
  assert.strictEqual(t.s().error.code, 'NO_CHANNEL_LIST');
  assert.strictEqual(t.s().phase, 'playing');
  assert.strictEqual(t.s().tuned, 'h1');
  t.press('back');
  assert.strictEqual(t.s().error, null);
  assert.strictEqual(t.s().phase, 'playing');
  assert.deepStrictEqual(t.engine.of('tune'), []);
});

test('error: OK with retry re-sends tune, back closes, errors of other channels are ignored', () => {
  const t = setup();
  t.engine.emit('error', { code: 'TUNERS_BUSY', detail: '', channelId: 'h9' });
  assert.strictEqual(t.s().error, null);
  t.engine.emit('error', { code: 'TUNERS_BUSY', detail: '', channelId: 'h1' });
  t.engine.clear();
  t.press('ok');
  assert.deepStrictEqual(t.engine.of('tune'), [{ channelId: 'h1' }]);
  assert.strictEqual(t.s().error, null);
  assert.strictEqual(t.s().phase, 'tuning');
  t.engine.emit('error', { code: 'SCRAMBLED', detail: '', channelId: 'h1' });
  t.press('back');
  assert.strictEqual(t.s().error, null);
  t.engine.emit('error', { code: 'SCRAMBLED', detail: '', channelId: 'h1' });
  t.press('ok');
  assert.strictEqual(t.s().error, null);
});

test('error: OK with settings opens settings; before the channels are loaded', () => {
  const t = setup({ channels: false });
  t.engine.emit('error', { code: 'NO_CHANNEL_LIST', detail: '', channelId: null });
  assert.deepStrictEqual(t.s().error.buttons, ['settings']);
  t.press('ok');
  assert.deepStrictEqual([t.s().error, t.s().overlay], [null, 'settings']);
  t.store.setBox('192.168.178.1');
  assert.deepStrictEqual(t.engine.of('loadChannels').length, 2);   // retried because no channels are loaded
});

test('no channel list: after its message was closed, OK asks for the list again', () => {
  const t = setup({ channels: false });
  t.engine.emit('error', { code: 'NO_CHANNEL_LIST', detail: '', channelId: null });
  t.press('back');
  assert.deepStrictEqual([t.s().error, t.s().overlay], [null, null]);
  const lists = t.engine.of('loadChannels').length;
  t.press('ok');
  assert.deepStrictEqual([t.engine.of('loadChannels').length, t.s().overlay, t.s().toast], [lists + 1, null, 'Senderliste wird neu geladen']);
});

test('error: closes list/guide/options but keeps settings and exit dialog; channel keys still work', () => {
  const t = setup();
  t.press('list');
  t.engine.emit('error', { code: 'NO_DATA', detail: '', channelId: 'h1' });
  assert.strictEqual(t.s().overlay, null);
  t.press('chup');
  assert.strictEqual(t.s().error, null);
  assert.strictEqual(t.s().tuned, 'h2');
  t.press('blue');
  t.engine.emit('error', { code: 'BOX_UNREACHABLE', detail: '', channelId: null });
  assert.strictEqual(t.s().overlay, 'settings');
  t.press('back');
  t.press('right', 'ok');
  assert.strictEqual(t.s().overlay, 'settings');
});

test('error: NETWORK_DOWN is cleared by tuning, waitPsi, waitKeyframe or playing', () => {
  ['tuning', 'waitPsi', 'waitKeyframe', 'playing'].forEach((phase) => {
    const u = setup();
    u.engine.emit('error', { code: 'NETWORK_DOWN', detail: '', channelId: null });
    u.engine.emit('state', { phase, channelId: 'h1' });
    assert.strictEqual(u.s().error, null, phase);
  });
  const w = setup();
  w.engine.emit('error', { code: 'NETWORK_DOWN', detail: '', channelId: null });
  w.engine.emit('state', { phase: 'error', channelId: null });
  assert.strictEqual(w.s().error.code, 'NETWORK_DOWN');
});

test('error: NETWORK_DOWN is cleared by a tuning or playing state', () => {
  const t = setup();
  t.engine.emit('error', { code: 'NETWORK_DOWN', detail: '', channelId: null });
  assert.strictEqual(t.s().error.code, 'NETWORK_DOWN');
  t.engine.emit('state', { phase: 'tuning', channelId: 'h1' });
  assert.strictEqual(t.s().error, null);
  assert.strictEqual(t.s().toast, 'Verbindung wiederhergestellt');
  t.engine.emit('error', { code: 'SCRAMBLED', detail: '', channelId: 'h1' });
  t.engine.emit('state', { phase: 'playing', channelId: 'h1' });
  assert.strictEqual(t.s().error.code, 'SCRAMBLED');
});

test('error: an entry the box lists without a name ("Service 11000") says so when it brings no data', () => {
  // a channel with a name: the message is about the reception
  const a = setup();
  a.engine.emit('error', { code: 'NO_DATA', detail: 'd', channelId: 'h1' });
  assert.strictEqual(a.s().error.title, 'Kein Empfang');
  // the same error for an entry named "Service" and a number: its own message, same code
  const t = setup({ channels: false });
  const f = fixture();
  f.channels[0].name = 'Service 11000';
  t.engine.emit('channels', f);
  assert.strictEqual(t.s().tuned, 'h1');
  t.engine.emit('error', { code: 'NO_DATA', detail: 'd', channelId: 'h1' });
  assert.deepStrictEqual([t.s().error.code, t.s().error.title, t.s().error.detail], ['NO_DATA', 'Kein Programm unter diesem Eintrag', 'd']);
  assert.match(t.s().error.text, /ohne Sendernamen/);
  assert.doesNotMatch(t.s().error.text, /WLAN|prüfen/);
  // another error of that entry keeps its own text
  t.engine.emit('error', { code: 'TUNERS_BUSY', detail: '', channelId: 'h1' });
  assert.strictEqual(t.s().error.title, 'Alle Empfänger der FRITZ!Box belegt');
  // names that only begin like it are channels like any other
  for (const name of ['Service Plus', 'Service 123456', 'Service', 'TV Service 5']) {
    const u = setup({ channels: false });
    const g = fixture();
    g.channels[0].name = name;
    u.engine.emit('channels', g);
    u.engine.emit('error', { code: 'NO_DATA', detail: '', channelId: 'h1' });
    assert.strictEqual(u.s().error.title, 'Kein Empfang', name);
  }
});

// ---- "Neu versuchen": the countdown in the message ----------------------------------------------

// The channel fails the way the engine says it: `error`, then `state error`.
function fail(t, code, id) {
  t.engine.emit('error', { code, detail: 'd', channelId: id === undefined ? t.s().tuned : id });
  if (id !== null) t.engine.emit('state', { phase: 'error', channelId: t.s().tuned });
}
const playing = (t) => t.engine.emit('state', { phase: 'playing', channelId: t.s().tuned });
// A store with a quiet screen; `timers()` = pending timers beyond those of a quiet screen (the
// minute timer).
function quiet(opts) {
  const t = setup(opts);
  t.settle();
  const base = t.clock.pending;
  assert.strictEqual(base, 1);
  t.timers = () => t.clock.pending - base;
  return t;
}

test('retry: the countdown ends in a tune of the same channel; each failure waits longer, at most 60 s, without end', () => {
  const t = quiet();
  const waits = [];
  fail(t, 'NO_DATA');
  for (let i = 0; i < 6; i++) {
    const n = t.s().retryIn;
    waits.push(n);
    t.clock.advance(n * 1000 - 1);
    assert.deepStrictEqual([t.tunes(), t.s().retryIn], [[], 1]);
    t.clock.advance(1);
    assert.deepStrictEqual(t.tunes(), ['h1']);
    assert.deepStrictEqual([t.s().error, t.s().retryIn, t.s().phase, t.s().osd], [null, 0, 'tuning', true]);
    t.clock.advance(10000);                      // the attempt takes a while: no second one meanwhile
    assert.deepStrictEqual(t.tunes(), ['h1']);
    assert.strictEqual(t.timers(), 0);
    t.engine.clear();
    fail(t, 'NO_DATA');
  }
  assert.deepStrictEqual(waits, [10, 20, 40, 60, 60, 60]);
  assert.ok(createStore.RETRY_STEPS.every((s) => s * 1000 > 2000), 'never within the box\'s 2 s');
  // the channel plays: afresh
  t.clock.advance(60000);
  playing(t);
  fail(t, 'NO_DATA');
  assert.strictEqual(t.s().retryIn, 10);
});

test('retry: it counts once a second, one timer, one change of the state each', () => {
  const t = quiet();
  fail(t, 'TUNERS_BUSY');
  const seen = [];
  t.store.subscribe((s, p) => seen.push([s.retryIn, Object.keys(s).filter((k) => s[k] !== p[k]).join()]));
  t.clock.advance(3000);
  assert.deepStrictEqual(seen, [[9, 'retryIn'], [8, 'retryIn'], [7, 'retryIn']]);
  assert.strictEqual(t.timers(), 1);
});

test('retry: OK on "Neu versuchen" tries at once and counts as an attempt', () => {
  const t = quiet();
  fail(t, 'NO_DATA');
  t.clock.advance(3000);
  t.press('ok');
  assert.deepStrictEqual(t.tunes(), ['h1']);
  assert.strictEqual(t.s().error, null);
  t.clock.advance(9000);
  assert.deepStrictEqual(t.tunes(), ['h1'], 'the old countdown is gone');
  fail(t, 'NO_DATA');
  assert.strictEqual(t.s().retryIn, 20);
});

test('retry: ◄ ► choose without wrapping, "App beenden" ends the app without asking', () => {
  const t = quiet({ exitApp: true });
  fail(t, 'NO_DATA');
  t.press('left');
  assert.strictEqual(t.s().errSel, 0);
  t.press('right', 'right');
  assert.strictEqual(t.s().errSel, 1);
  assert.deepStrictEqual([t.tunes(), t.s().osd], [[], false], 'not the picture\'s ◄ ►');
  t.press('ok');
  assert.strictEqual(t.calls.exit, 1);
  assert.deepStrictEqual(t.engine.of('stop'), [{}]);
  assert.deepStrictEqual([t.s().overlay, t.s().error, t.s().retryIn, t.s().phase], [null, null, 0, 'off']);
  t.clock.advance(120000);
  assert.deepStrictEqual(t.tunes(), []);
  // the engine still says something: no countdown on an app that ends
  const u = quiet({ exitApp: true });
  fail(u, 'NO_DATA');
  u.press('right', 'ok');
  fail(u, 'NO_DATA');
  assert.strictEqual(u.s().retryIn, 0);
  u.clock.advance(120000);
  assert.deepStrictEqual(u.tunes(), []);
  // a new message begins at "Neu versuchen"
  const v = quiet();
  fail(v, 'NO_DATA');
  v.press('right');
  v.clock.advance(10000);
  fail(v, 'NO_DATA');
  assert.strictEqual(v.s().errSel, 0);
});

test('retry: a message without a choice leaves ◄ ► to the picture', () => {
  const t = quiet();
  t.press('up');
  playing(t);
  t.settle();
  t.engine.clear();
  fail(t, 'SCRAMBLED');
  t.press('right');
  assert.strictEqual(t.s().osd, true);
  t.press('left');
  assert.deepStrictEqual(t.tunes(), ['h1']);
});

test('retry: Zurück closes the message for good; the next error counts afresh', () => {
  const t = quiet();
  fail(t, 'NO_DATA');
  t.clock.advance(10000);
  fail(t, 'NO_DATA');
  t.settle();                                    // the infobar of the attempt; 20 s: tried again
  fail(t, 'NO_DATA');
  t.engine.clear();
  t.press('back');
  assert.deepStrictEqual([t.s().error, t.s().retryIn], [null, 0]);
  t.settle();
  assert.strictEqual(t.timers(), 0);
  t.clock.advance(600000);
  assert.deepStrictEqual(t.tunes(), []);
  t.store.zapTo('h1');
  fail(t, 'NO_DATA');
  assert.strictEqual(t.s().retryIn, 10);
});

test('retry: another channel ends the countdown, and its own error starts at the first step', () => {
  const t = quiet();
  fail(t, 'NO_DATA');
  t.clock.advance(10000);
  fail(t, 'NO_DATA');
  t.engine.clear();
  t.press('up');
  assert.deepStrictEqual([t.tunes(), t.s().error, t.s().retryIn], [['h2'], null, 0]);
  t.clock.advance(30000);
  assert.deepStrictEqual(t.tunes(), ['h2']);
  fail(t, 'NO_DATA');
  assert.strictEqual(t.s().retryIn, 10);
});

test('retry: the countdown waits while a channel is being chosen (number, preview, held zap key)', () => {
  // a number: OK takes it instead of the button
  const t = quiet();
  fail(t, 'NO_DATA');
  t.clock.advance(9500);
  t.press('d5');
  t.clock.advance(1000);
  assert.deepStrictEqual(t.tunes(), []);
  t.press('ok');
  assert.deepStrictEqual(t.tunes(), ['h5']);
  t.clock.advance(20000);
  assert.deepStrictEqual(t.tunes(), ['h5']);
  // a number that is no channel: it goes on
  const n = quiet();
  fail(n, 'NO_DATA');
  n.clock.advance(9500);
  n.press('d9', 'd9', 'd9');
  n.clock.advance(400);
  assert.deepStrictEqual([n.tunes(), n.s().retryIn], [[], 1]);
  n.clock.advance(1000);
  assert.deepStrictEqual(n.tunes(), ['h1']);
  // a held zap key: only the channel it ends on
  const h = quiet();
  fail(h, 'NO_DATA');
  h.clock.advance(9500);
  h.store.press('up', true);
  h.store.press('up', true);
  h.clock.advance(3000);
  assert.deepStrictEqual(h.tunes(), []);
  h.store.keyUp('up');
  assert.deepStrictEqual(h.tunes(), ['h3']);
  // a preview (setting "Durchblättern"): OK takes it; ◄ ► end it, then OK is the button
  const b = quiet({ deps: { settings: { arrowZap: false } } });
  fail(b, 'NO_DATA');
  b.clock.advance(9500);
  b.press('up');
  b.clock.advance(3000);
  assert.deepStrictEqual([b.tunes(), b.s().browse], [[], 'h2']);
  b.press('left');
  assert.deepStrictEqual([b.s().browse, b.s().osd, b.s().errSel], [null, false, 0]);
  b.press('ok');
  assert.deepStrictEqual(b.tunes(), ['h1']);
});

test('retry: an overlay over the message stops the countdown; closed, the message counts again from the same step', () => {
  for (const [open, shut] of [['list', 'back'], ['guide', 'back'], ['blue', 'back'], ['exit', 'back'], ['green', 'back']]) {
    const t = quiet();
    fail(t, 'NO_DATA');
    t.clock.advance(10000);
    fail(t, 'NO_DATA');
    t.settle();                                  // tried again after 20 s
    fail(t, 'NO_DATA');
    t.engine.clear();
    t.clock.advance(5000);
    assert.strictEqual(t.s().retryIn, 35);
    t.press(open);
    assert.deepStrictEqual([t.s().retryIn, t.timers()], [0, 0], open);
    t.clock.advance(300000);
    assert.deepStrictEqual(t.tunes(), [], open);
    t.press(shut);
    assert.deepStrictEqual([t.s().error.code, t.s().retryIn], ['NO_DATA', 40], open);
  }
  // an error that comes while the settings are open waits for them
  const u = quiet();
  u.press('blue');
  fail(u, 'NO_DATA');
  assert.deepStrictEqual([u.s().overlay, u.s().retryIn], ['settings', 0]);
  u.press('back');
  assert.strictEqual(u.s().retryIn, 10);
});

test('retry: hidden, nothing is tried; the return tunes the channel as always, the steps start afresh', () => {
  const t = quiet();
  fail(t, 'NO_DATA');
  t.clock.advance(10000);
  fail(t, 'NO_DATA');
  t.settle();
  t.engine.clear();
  fail(t, 'NO_DATA');
  t.store.setVisible(false);
  assert.strictEqual(t.s().retryIn, 0);
  t.clock.advance(3600000);
  assert.deepStrictEqual([t.tunes(), t.timers()], [[], 0]);
  t.store.setVisible(true);
  assert.deepStrictEqual([t.tunes(), t.s().error], [['h1'], null]);
  t.clock.advance(60000);
  assert.deepStrictEqual(t.tunes(), ['h1']);
  fail(t, 'NO_DATA');
  assert.strictEqual(t.s().retryIn, 10);
  // an error that arrives while hidden does not count either
  const u = quiet();
  u.store.setVisible(false);
  fail(u, 'NO_DATA');
  assert.deepStrictEqual([u.s().retryIn, u.timers()], [0, 0]);
});

test('retry: destroy leaves no timer; a channel that comes back by itself ends the message', () => {
  const t = quiet();
  fail(t, 'NO_DATA');
  playing(t);
  assert.deepStrictEqual([t.s().error, t.s().retryIn, t.timers()], [null, 0, 0]);
  fail(t, 'NO_DATA');
  t.store.destroy();
  assert.strictEqual(t.clock.pending, 0);
});

test('retry: NETWORK_DOWN in place of NO_DATA ends the countdown: the engine goes on by itself', () => {
  const t = quiet();
  fail(t, 'NO_DATA');
  t.clock.advance(4000);
  fail(t, 'NETWORK_DOWN');
  assert.deepStrictEqual([t.s().error.code, t.s().retryIn, t.timers()], ['NETWORK_DOWN', 0, 0]);
  t.clock.advance(120000);
  assert.deepStrictEqual(t.tunes(), []);
});

test('retry: BOX_UNREACHABLE of a tune: three buttons; the settings leave the message standing', () => {
  const t = quiet({ exitApp: true });
  fail(t, 'BOX_UNREACHABLE');
  t.press('right', 'ok');
  assert.deepStrictEqual([t.s().overlay, t.s().setRow, t.s().error.code, t.s().retryIn], ['settings', 0, 'BOX_UNREACHABLE', 0]);
  t.press('back');
  assert.deepStrictEqual([t.store.screen(), t.s().retryIn], ['error', 10]);
  t.clock.advance(10000);
  assert.deepStrictEqual([t.tunes(), t.engine.of('loadChannels')], [['h1'], []]);
  fail(t, 'BOX_UNREACHABLE');
  t.press('right', 'right', 'right', 'ok');
  assert.strictEqual(t.calls.exit, 1);
});

test('retry: no channel list because the box is not there: the list is asked for again until it comes', () => {
  const t = setup({ channels: false });
  t.engine.clear();
  fail(t, 'BOX_UNREACHABLE', null);
  t.clock.advance(10000);
  assert.deepStrictEqual(t.engine.of('loadChannels'), [{ separate: false, radio: true }]);
  assert.deepStrictEqual([t.s().error, t.s().toast, t.tunes()], [null, 'Senderliste wird neu geladen', []]);
  fail(t, 'BOX_UNREACHABLE', null);
  assert.strictEqual(t.s().retryIn, 20);
  t.store.setVisible(false);
  assert.strictEqual(t.s().retryIn, 0);
  t.store.setVisible(true);
  assert.strictEqual(t.s().retryIn, 20, 'no channel to tune: the message goes on');
  t.clock.advance(20000);
  assert.strictEqual(t.engine.of('loadChannels').length, 2);
  t.engine.emit('channels', fixture());
  assert.deepStrictEqual(t.tunes(), ['h1']);
  fail(t, 'BOX_UNREACHABLE');
  assert.strictEqual(t.s().retryIn, 10, 'the list came: afresh');
});

test('retry: "App beenden" without a list, and the app does not end: a key asks for the list again', () => {
  const t = setup({ channels: false });
  fail(t, 'BOX_UNREACHABLE', null);
  t.press('right', 'right', 'ok');
  assert.strictEqual(t.s().exited, true);
  t.engine.clear();
  t.press('ok');
  assert.deepStrictEqual([t.s().exited, t.engine.of('loadChannels').length], [false, 1]);
});

test('retry: the list fails while a channel plays: only the list is asked for again, and its arrival ends the message', () => {
  const t = quiet();
  fail(t, 'BOX_UNREACHABLE', null);
  t.clock.advance(10000);
  assert.deepStrictEqual([t.engine.of('loadChannels').length, t.tunes(), t.s().phase], [1, [], 'playing']);
  fail(t, 'BOX_UNREACHABLE', null);
  t.engine.emit('channels', fixture());
  assert.deepStrictEqual([t.s().error, t.s().retryIn, t.tunes()], [null, 0, []]);
  // with the channel gone too, both
  fail(t, 'NO_DATA');
  fail(t, 'BOX_UNREACHABLE', null);
  t.engine.clear();
  t.press('ok');
  assert.deepStrictEqual([t.engine.of('loadChannels').length, t.tunes()], [1, ['h1']]);
});

test('retry: an entry without a name that brings no data is not tried again', () => {
  const t = setup({ channels: false });
  const f = fixture();
  f.channels[0].name = 'Service 11000';
  t.engine.emit('channels', f);
  t.settle();
  fail(t, 'NO_DATA');
  assert.deepStrictEqual([t.s().error.buttons, t.s().retryIn], [[], 0]);
});

// ---- visibility -------------------------------------------------------------------------------

test('setVisible(false) sends stop; setVisible(true) re-tunes the last channel and shows the infobar', () => {
  const t = setup();
  t.press('chup');
  t.settle();
  t.engine.clear();
  t.store.setVisible(false);
  assert.deepStrictEqual(t.engine.of('stop'), [{}]);
  assert.strictEqual(t.s().phase, 'idle');
  t.store.setVisible(false);
  assert.strictEqual(t.engine.of('stop').length, 1);
  t.store.setVisible(true);
  assert.deepStrictEqual(t.engine.of('tune'), [{ channelId: 'h2' }]);
  assert.strictEqual(t.s().osd, true);
  assert.strictEqual(t.s().phase, 'tuning');
  assert.strictEqual(t.s().prev, 'h1');
});

test('hiding cancels a deferred tune and a running digit entry', () => {
  const t = setup();
  t.settle();
  t.press('chup');
  t.clock.advance(50);
  t.press('chup');                              // deferred tune pending
  t.press('d1');
  t.engine.clear();
  t.store.setVisible(false);
  t.clock.advance(5000);
  assert.deepStrictEqual(t.engine.of('tune'), []);
  assert.strictEqual(t.s().digits, '');
});

test('hidden before the first channel list: the return tunes the start channel, once', () => {
  const t = setup({ channels: false });
  t.store.setVisible(false);
  t.engine.emit('channels', fixture());
  assert.deepStrictEqual(t.tunes(), []);
  t.store.setVisible(true);
  assert.deepStrictEqual(t.tunes(), ['h1']);
  assert.strictEqual(t.s().osd, true);
  t.engine.emit('channels', fixture());
  t.settle();
  assert.deepStrictEqual(t.tunes(), ['h1']);
});

test('the tuned channel drops out of a list that arrives while hidden: the return tunes the channel shown', () => {
  const t = setup();
  t.settle();
  t.store.setVisible(false);
  const f = fixture();
  f.channels = f.channels.filter((c) => c.id !== 'h1');
  Object.keys(f.lists).forEach((k) => { f.lists[k] = f.lists[k].filter((id) => id !== 'h1'); });
  t.engine.emit('channels', f);
  t.engine.clear();
  t.store.setVisible(true);
  assert.deepStrictEqual(t.tunes(), ['h2']);
  assert.strictEqual(t.s().tuned, 'h2');
});

test('exit before the first channel list, the app not ended: the return tunes the start channel', () => {
  const t = setup({ channels: false, exitApp: true });
  t.press('exit', 'left', 'ok');
  t.store.setVisible(false);
  t.engine.emit('channels', fixture());
  t.engine.clear();
  t.store.setVisible(true);
  assert.deepStrictEqual(t.tunes(), ['h1']);
});

test('Zurück in an error message ends a number entry or a preview first, then closes the message', () => {
  const t = setup({ deps: { settings: { arrowZap: false } } });
  t.settle();
  t.engine.emit('error', { code: 'NO_DATA', detail: '', channelId: 'h1' });
  t.engine.clear();
  t.press('d5', 'back');
  assert.strictEqual(t.s().digits, '');
  assert.ok(t.s().error);
  t.clock.advance(3000);
  assert.deepStrictEqual(t.tunes(), []);
  t.press('up', 'back');
  assert.strictEqual(t.s().browse, null);
  assert.ok(t.s().error);
  t.press('back');
  assert.strictEqual(t.s().error, null);
  assert.strictEqual(t.s().overlay, null);
  assert.deepStrictEqual(t.tunes(), []);
});
