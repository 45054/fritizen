// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Subtitles from teletext (docs/engine-interface.md, `subtitle`): the time stamps of the decoder,
// js/engine/subtitles.js alone, the list of the pages, the real engine against the relay service
// on a fake box, the mock engine's script, the store and the renderer js/ui/subtitles.js.
// The reader they share with the teletext screen has test/engine.teletext.test.js, the search
// for the pages in the service service/test/ttxpages.test.js. The recordings of
// fixtures/README.md are used when they are there.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
global.self = global;   // the browser scripts share one FTV namespace through `self`
const { FakeClock, FakeEngine, fixture, createStore } = require('./state.helpers.js');
const env = require('./engine.env.js');
const enc = require('./teletext.enc.js');
const synth = require('../service/test/lib/synth.js');
const { SubtitlePages } = require('../service/lib/ttxpages.js');
['js/teletext/ttx.js', 'js/teletext/draw.js', 'js/state.js', 'js/keys.js', 'js/engine/tracks.js', 'js/engine/subtitles.js', 'js/engine.mock.js', 'js/main.js',
  'js/ui/util.js', 'js/ui/marks.js', 'js/ui/osd.js', 'js/ui/chan.js', 'js/ui/teletext.js', 'js/ui/subtitles.js'].forEach((f) => require(path.join('..', f)));
const FTV = global.FTV;
const X = FTV.ttx;

const NO_WASM = fs.existsSync(env.WASM) ? false : 'wasm/channel_core.wasm missing (make core)';
const PID = 0x104;             // the teletext PID of the synthetic HD channel
const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

// The text of cells: the rows with something in them, joined by '/'; null: nothing.
function textOf(cells) {
  if (!cells) return null;
  const rows = [];
  for (let y = 0; y < 25; y++) {
    let s = '';
    for (let x = 0; x < 40; x++) s += cells.att[y * 40 + x] & (X.A.CLEAR | X.A.LOWER) ? ' ' : String.fromCharCode(cells.chr[y * 40 + x]);
    if (s.trim()) rows.push(s.trim());
  }
  return rows.join('/');
}
const box = (s, colour) => (colour || '\x07') + '\x0B\x0B' + s + '\x0A\x0A';
const SUB = { subtitle: true, erase: true, serial: true };
// One copy of a subtitle page, as decoded. o: the header's options; pts, t: its times
function copy(rows, o) {
  o = Object.assign({}, SUB, o || {});
  const dec = new X.Decoder();
  enc.page(o.no || '150', rows, o).forEach((l) => dec.pushLine(new Uint8Array(l)));
  dec.flush();
  const pg = dec.pages[o.no || '150'].last;
  pg.pts = o.pts === undefined ? null : o.pts;
  pg.t = o.t || 0;
  return pg;
}

// ---------------------------------------------------------------- the time stamps

test('decoder: a page has the time stamp of the PES its header came in, over the whole range; none is null', () => {
  for (const pts of [0, 90, 8589934591, 4294967296, 1234567890, 32768 * 3 + 5]) {
    const dec = new X.Decoder();
    dec.pushTs(new Uint8Array(enc.ts(enc.page('150', { 22: box('Hallo') }, SUB), 7, PID, pts)), PID);
    dec.flush();
    assert.ok(Math.abs(dec.pages['150'].last.pts - pts / 90) < 0.001, pts + ': ' + dec.pages['150'].last.pts);
    dec.pushTs(new Uint8Array(enc.ts(enc.page('150', {}, SUB), 7, PID)), PID);
    dec.flush();
    assert.strictEqual(dec.pages['150'].last.pts, null);
  }
});

// ---------------------------------------------------------------- js/engine/subtitles.js alone

// Its own clock; due: 1000 ms after the arrival, plus what `hold` says at the moment.
function rig(config) {
  const clock = new FakeClock();
  clock.t = 100000;
  const r = { clock, msgs: [], hold: 0 };
  r.subs = FTV.createSubtitles({ ttx: X, now: () => clock.now(), config: Object.assign({ subsMaxMs: 20000 }, config || {}), clock: () => 4711,
    due: (pts, at) => ({ at: at + 1000 + r.hold, by: 'test' }), emit: (m) => r.msgs.push(m),
    env: { setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (h) => clock.clearTimeout(h) } });
  r.page = (rows, o) => r.subs.page(copy(rows, Object.assign({ t: clock.now() }, o || {})));
  r.texts = () => { const l = r.msgs.map((m) => textOf(m.cells)); r.msgs = []; return l; };
  return r;
}

test('subtitles: each copy is shown when it is due, with its text at the moment of arrival; an empty page clears', () => {
  const r = rig();
  r.page({ 22: box('zu früh') });
  assert.strictEqual(r.clock.pending, 0, 'nothing chosen');
  r.subs.start('c1', '150');
  r.page({ 20: box('Eins'), 22: box('Zwei') });
  r.clock.advance(400);
  r.page({});
  r.clock.advance(599);
  assert.deepStrictEqual(r.msgs, []);
  r.clock.advance(1);
  assert.deepStrictEqual([r.msgs[0].channelId, r.msgs[0].page, r.msgs[0].cells.chr.length, r.msgs[0].cells.att.length], ['c1', '150', 1000, 1000]);
  assert.deepStrictEqual(r.texts(), ['Eins/Zwei']);
  r.clock.advance(399);
  assert.deepStrictEqual(r.texts(), []);
  r.clock.advance(1);
  assert.deepStrictEqual(r.texts(), [null]);
  assert.strictEqual(r.clock.pending, 0, 'nothing waits for an empty screen');
  const s = r.subs.snapshot();
  assert.deepStrictEqual([s.on, s.copies, s.shown, s.cleared, s.expired, s.maxLateMs], [true, 2, 1, 1, 0, 0]);
  assert.deepStrictEqual(s.last[0], { text: true, pts: null, at: 100000, completeMs: 0, delayMs: 1000, by: 'test', lateMs: 0, shownAt: 101000, clock: 4711 });
  JSON.stringify(s);
});

test('subtitles: the same text sent again is no message, and one straight after the other needs no clearing', () => {
  const r = rig();
  r.subs.start('c1', '150');
  r.page({}); r.page({});
  for (let i = 0; i < 5; i++) { r.page({ 22: box('Eins') }); r.clock.advance(300); }
  r.page({ 22: box('Zwei') });
  r.page({ 22: box('Zwei', '\x03') });                 // another colour is another text
  r.clock.advance(3000);
  assert.deepStrictEqual(r.texts(), ['Eins', 'Zwei', 'Zwei']);
});

test('subtitles: only boxes are shown: a page without the subtitle flag, one not to be displayed and one without a box are empty', () => {
  const r = rig();
  r.subs.start('c1', '150');
  for (const [rows, o] of [[{ 22: 'ohne' }, { subtitle: false }], [{ 22: box('nicht') }, { inhibit: true }], [{ 22: 'kein Kasten' }, {}]]) {
    r.page({ 22: box('Text') });
    r.clock.advance(1000);
    r.page(rows, o);
    r.clock.advance(1000);
    assert.deepStrictEqual(r.texts(), ['Text', null], JSON.stringify([rows, o]));
  }
  r.page({ 22: box('andere Seite') }, { no: '151' });
  assert.strictEqual(r.clock.pending, 0);
});

test('subtitles: a hold of the player while one waits puts it off', () => {
  const r = rig();
  r.subs.start('c1', '150');
  r.page({ 22: box('Eins') });
  r.clock.advance(500);
  r.hold = 700;
  r.clock.advance(1199);
  assert.deepStrictEqual(r.texts(), []);
  r.clock.advance(1);
  assert.deepStrictEqual(r.texts(), ['Eins']);
  assert.strictEqual(r.subs.snapshot().last[0].delayMs, 1700);
});

test('subtitles: one that nothing clears goes after the limit; one that is sent again stays', () => {
  const r = rig({ subsMaxMs: 5000 });
  r.subs.start('c1', '150');
  r.page({ 22: box('Eins') });
  r.clock.advance(5999);
  assert.deepStrictEqual(r.texts(), ['Eins']);
  r.clock.advance(1);
  assert.deepStrictEqual([r.texts(), r.subs.snapshot().expired], [[null], 1]);
  r.page({ 22: box('Eins') });                         // the same text once more is a new subtitle
  r.clock.advance(1000);
  assert.deepStrictEqual(r.texts(), ['Eins']);
  for (let i = 0; i < 5; i++) { r.clock.advance(4000); r.page({ 22: box('Eins') }); }
  assert.deepStrictEqual(r.texts(), []);
  r.clock.advance(5000);
  assert.deepStrictEqual(r.texts(), [null]);
});

test('subtitles: a break, another page, the end and an error leave nothing on the screen and nothing waiting', () => {
  const r = rig();
  const showing = () => { r.page({ 22: box('Eins') }); r.clock.advance(1000); r.page({ 22: box('wartet') }); r.msgs = []; };
  r.subs.start('c1', '150');
  showing(); r.subs.clear();
  assert.deepStrictEqual([r.texts(), r.clock.pending, r.subs.snapshot().on], [[null], 0, true]);
  showing(); r.subs.start('c1', '777');
  assert.deepStrictEqual([r.texts(), r.clock.pending, r.subs.snapshot().page], [[null], 0, '777']);
  r.subs.start('c1', '150');
  showing(); r.subs.stop('off');
  assert.deepStrictEqual([r.texts(), r.clock.pending, r.subs.snapshot().on, r.subs.snapshot().ended], [[null], 0, false, 'off']);
  r.subs.stop('off');
  r.subs.start('c1', '150');
  r.msgs = [];
  r.subs.stop('not readable', 'http 404');
  assert.deepStrictEqual(r.msgs, [{ channelId: 'c1', page: '150', cells: null, error: 'http 404' }]);
});

// ---------------------------------------------------------------- the list of the pages

test('tracks: the pages of the PMT with their language, then those seen in the stream; the list only grows', () => {
  const add = FTV.engineTracks.addSubtitles, list = [];
  const s = { pid: 104, pages: [{ page: 100, type: 'initial page', lang: 'ger' }, { page: 150, type: 'subtitle page', lang: 'ger' },
    { page: 151, type: 'subtitle page for hearing impaired', lang: 'fre' }, { page: 892, type: 'subtitle page', lang: 'Non' }] };
  assert.strictEqual(add(list, s), true);
  assert.deepStrictEqual(list.map((x) => [x.page, x.lang, x.label]),
    [['150', 'deu', 'Deutsch · Teletext 150'], ['151', 'fra', 'Französisch · Teletext 151'], ['892', '', 'Teletext 892']]);
  assert.deepStrictEqual(list[0], { kind: 'teletext', lang: 'deu', langName: 'Deutsch', label: 'Deutsch · Teletext 150', page: '150', text: false, pid: 104 });
  assert.strictEqual(add(list, s), false);
  const seen = (page, nat, text) => ({ page, nat, text });
  s.subtitlePages = [seen(150, 1, false), seen(777, 1, false), seen(888, 4, true)];
  assert.strictEqual(add(list, s), true);
  // the German character set is no proof of German, the French one is one of French
  assert.deepStrictEqual(list.map((x) => [x.page, x.lang, x.label, x.text]).slice(3), [['777', '', 'Teletext 777', false], ['888', 'fra', 'Französisch · Teletext 888', true]]);
  assert.strictEqual(add(list, s), false);
  // the first text of a page is news, on its place and with its language, as a new object
  const old = list.slice();
  s.subtitlePages[0].text = true;
  assert.strictEqual(add(list, s), true);
  assert.deepStrictEqual(list.map((x) => [x.page, x.text]), [['150', true], ['151', false], ['892', false], ['777', false], ['888', true]]);
  assert.deepStrictEqual([old[0].text, list[0].lang, list[1] === old[1]], [false, 'deu', true]);
  s.subtitlePages[0].text = false;
  assert.strictEqual(add(list, s), false, 'never taken back');
  assert.strictEqual(add(list, null), false);
});

// ---------------------------------------------------------------- the real engine

// A channel of 16 s with a subtitle page: empty, then every second a text for 600 ms, each PES
// with the time stamp of the picture it belongs to, sent `lead` ms before it (as the pictures).
const SECONDS = 16;
function world() {
  const src = synth.channel({ video: 'h264', v: { width: 1280, height: 720, interlaced: false, fps: 50, aspect: '16:9' }, seconds: SECONDS, teletext: true,
    audio: [{ pid: 0x102, type: 0x04, lang: 'deu', audioType: 0 }] });
  const parts = [];
  let frame = -1, sent = 0;
  for (let o = 0; o < src.data.length; o += 188) {
    const p = src.data.subarray(o, o + 188), pid = ((p[1] & 0x1f) << 8) | p[2];
    if (pid === 0x101 && (p[1] & 0x40)) frame += 1;
    if (pid !== PID) parts.push(p);
    const n = Math.floor(frame / 10);                         // steps of 200 ms: text at 2.0 s, cleared at 2.6 s ...
    if (n < sent) continue;
    sent = n + 1;
    if (n < 10 || (n % 5 !== 0 && n % 5 !== 3)) continue;
    parts.push(enc.ts(enc.page('150', n % 5 ? {} : { 22: box('Satz ' + n / 5) }, SUB).concat([enc.header('1FF', { serial: true })]), 7, PID, 90000 + n * 18000));
  }
  const channels = env.synthChannels();
  channels[0].source = { data: Buffer.concat(parts), bps: src.bps };
  return env.startWorld({ channels });
}

test('real engine: the page is found in the stream, read only when chosen, and its texts come with their pictures; what ends it', { skip: NO_WASM, timeout: 90000 }, async () => {
  const w = await world();
  const e = env.startEngine(w);
  const reading = () => !!(w.svc.session && w.svc.session.teletext && w.svc.session.teletext.readers.length);
  const subs = () => e.engine.real.snapshot().subtitles;
  const found = () => e.wait((m) => m.type === 'tracks' && m.payload.subs.length === 1, 10000, 'the subtitle page');
  const shown = () => e.wait((m) => m.type === 'subtitle' && m.payload.cells, 10000, 'a subtitle');
  try {
    await e.boot();
    const id = e.channel('Test HD').id;
    e.engine.send('tune', { channelId: id });
    await e.playing('Test HD');
    const tr = (await found()).payload;
    assert.deepStrictEqual(tr.subs, [{ kind: 'teletext', lang: '', langName: '', label: 'Teletext 150', page: '150', text: true, pid: PID }]);
    assert.deepStrictEqual(e.of('tracks').map((m) => [m.subs.length, m.update === true]), [[0, false], [1, true]]);
    assert.deepStrictEqual([reading(), e.of('subtitle'), subs()], [false, [], null], 'nothing is read before it is chosen');

    e.engine.send('selectSubs', { index: 0 });
    assert.strictEqual(e.engine.real.snapshot().selectSubs.result, 'on');
    await e.wait((m) => m.type === 'subtitle' && !m.payload.cells && e.of('subtitle').length >= 4, 10000, 'two subtitles, appearing and going');
    assert.ok(reading());
    assert.deepStrictEqual(e.of('teletext'), [], 'not a word about the teletext screen');
    const texts = e.of('subtitle').map((m) => textOf(m.cells));
    assert.match(texts[0], /^Satz \d+$/);
    assert.deepStrictEqual([texts[1], texts[3]], [null, null]);
    assert.strictEqual(Number(texts[2].slice(5)), Number(texts[0].slice(5)) + 1);
    // by the time stamps: the distance to the keyframe the player began with
    const s = subs(), start = e.engine.real.snapshot();
    const last = s.last.filter((x) => x.by === 'pts');
    assert.ok(last.length >= 3, JSON.stringify(s.last));
    for (const x of last) assert.ok(x.lateMs >= 0 && x.lateMs < 150, JSON.stringify(x));
    for (let i = 1; i < last.length; i++) assert.ok(Math.abs((last[i].shownAt - last[i - 1].shownAt) - (last[i].pts - last[i - 1].pts)) < 150, 'the rhythm of the stream');
    JSON.stringify(start);

    // the teletext screen beside it: one reader
    e.engine.send('teletext', { on: true, page: '150' });
    await e.wait((m) => m.type === 'teletext' && m.payload.state === 'on', 5000, 'the screen');
    assert.strictEqual(w.svc.session.teletext.readers.length, 1);
    e.engine.send('teletext', { on: false });
    await env.sleep(200);
    assert.ok(reading(), 'the subtitles read on');

    // off
    await shown();
    e.engine.send('selectSubs', { index: null });
    await env.waitFor(() => !reading(), 3000, 'the reader leaves');
    assert.strictEqual(subs().on, false);
    assert.strictEqual(textOf(e.last('subtitle').cells), null);

    // a channel change, a hide and a stop end it; the next tune begins without
    const ends = { zap: () => e.engine.send('tune', { channelId: e.channel('Test SD').id }), hide: () => e.doc.setHidden(true), stop: () => e.engine.send('stop', {}) };
    for (const how of Object.keys(ends)) {
      e.setMark();
      e.engine.send('tune', { channelId: id });
      await e.playing('Test HD');
      await found();
      e.engine.send('selectSubs', { index: 0 });
      await shown();
      ends[how]();
      assert.deepStrictEqual([subs().on, subs().waiting], [false, 0], how);
      await env.waitFor(() => !reading(), 3000, how + ': the reader leaves');
      e.setMark();
      if (how === 'hide') { e.doc.setHidden(false); await e.playing('Test HD'); await env.sleep(300); assert.strictEqual(reading(), false); }
      assert.strictEqual(e.since().filter((m) => m.type === 'subtitle' && m.payload.cells).length, 0, how);
    }
    assert.strictEqual(e.of('handler-error').length, 0);
  } finally { e.engine.real.close(); await w.close(); }
});

// ---------------------------------------------------------------- the mock engine

function mock() {
  const clock = new FakeClock(), msgs = [];
  const engine = FTV.createMockEngine({ now: () => clock.now(), random: () => 0.5, onError: (e) => { throw e; }, setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (h) => clock.clearTimeout(h) });
  engine.on('subtitle', (m) => msgs.push(m));
  const r = { clock, engine, msgs, tracks: [] };
  engine.on('tracks', (m) => r.tracks.push(m));
  r.play = (num) => { engine.send('tune', { channelId: engine.mock.channels().find((c) => c.num === num).id }); clock.advance(2000); };
  return r;
}

test('mock: the page appears, changes and is cleared, over and over, until it is no longer chosen', () => {
  const r = mock();
  r.play(1);
  assert.deepStrictEqual(r.tracks[0].subs, [{ kind: 'teletext', lang: 'deu', langName: 'Deutsch', label: 'Deutsch · Teletext 150', page: '150', text: true }]);
  r.engine.send('selectSubs', { index: 0 });
  r.clock.advance(12600);
  const texts = r.msgs.map((m) => textOf(m.cells));
  assert.deepStrictEqual(texts, [null, 'Guten Abend, meine Damen und Herren.', 'Ist die Brücke schon offen?/Ich möchte zum Bahnhof.', null, 'Seit heute früh, ja.', '* Musik *', null]);
  r.engine.send('selectSubs', { index: null });
  r.clock.advance(5000);
  assert.deepStrictEqual([textOf(r.msgs[r.msgs.length - 1].cells), r.msgs.length], [null, 8]);
  r.engine.send('selectSubs', { index: 0 });
  r.play(3);
  const n = r.msgs.length;
  r.clock.advance(10000);
  assert.strictEqual(r.msgs.length, n, 'over with the channel');
});

test('mock: ZDF HD names no page; it turns up a moment after the picture and has text later, both as an update of the same tracks', () => {
  const r = mock();
  r.play(2);
  r.clock.advance(4000);
  assert.deepStrictEqual(r.tracks.map((m) => [m.subs.map((s) => [s.label, s.text]), m.update]),
    [[[], undefined], [[['Teletext 777', false]], true], [[['Teletext 777', true]], true]]);
  assert.deepStrictEqual(Object.assign({}, r.tracks[1], { subs: [], update: undefined }), Object.assign({ update: undefined }, r.tracks[0]));
});

test('mock: arte HD has empty pages and a French one with text; an empty page shows nothing', () => {
  const r = mock();
  r.play(r.engine.mock.channels().find((c) => c.name === 'arte HD').num);
  r.clock.advance(4000);
  assert.deepStrictEqual(r.tracks[r.tracks.length - 1].subs.map((s) => [s.page, s.lang, s.text]), [['150', '', false], ['151', '', false], ['888', 'fra', true]]);
  const shown = (index) => { r.msgs.length = 0; r.engine.send('selectSubs', { index }); r.clock.advance(12600); return r.msgs.filter((m) => m.cells).length; };
  assert.deepStrictEqual([shown(0) > 0, shown(2) > 0], [false, true]);
});

// ---------------------------------------------------------------- store and renderer

function fakeDoc() {
  const els = {};
  const make = (id) => {
    const kids = {};
    const el = { id, children: [], style: { setProperty() {} }, classes: new Set(), width: 0, height: 0, textContent: '',
      classList: { toggle(c, on) { if (on) el.classes.add(c); else el.classes.delete(c); } }, querySelector: (sel) => kids[sel] || (kids[sel] = make(id + ' ' + sel)) };
    return el;
  };
  HTML.replace(/\sid="([^"]+)"/g, (m, id) => { els[id] = make(id); return m; });
  for (let i = 0; i < 4; i++) els['ib-chips'].children.push(make('ib-chip-' + i));
  for (let i = 0; i < 5; i++) els['ib-marks'].children.push(make('ib-mark-' + i));
  const context = () => {
    const g = { calls: [], measureText: () => ({ width: 18 }) };
    ['save', 'restore', 'beginPath', 'rect', 'clip', 'clearRect', 'fillRect', 'strokeRect', 'fillText', 'setTransform', 'scale', 'translate', 'transform'].forEach((n) => { g[n] = (...a) => { g.calls.push([n].concat(a)); }; });
    return g;
  };
  const g = context(), other = context();
  els['subs-page'].getContext = () => g;
  els['ttx-page'].getContext = () => other;
  return { els, g, getElementById: (id) => els[id] || null };
}

const TRACKS = { channelId: 'h1', video: null, audio: [], teletext: true, scrambled: false,
  subs: [{ kind: 'teletext', lang: 'deu', langName: 'Deutsch', label: 'Deutsch · Teletext 150', page: '150' }] };
function ui() {
  const clock = new FakeClock(), engine = new FakeEngine(), doc = fakeDoc();
  const timing = { now: () => clock.now(), setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id) };
  engine.teletext = () => ({ channelId: 'h1', state: 'wait', store: new X.Decoder() });
  const store = FTV.createStore(Object.assign({ engine, settings: {} }, timing));
  FTV.app = null;
  const app = FTV.boot({ doc, engine, store, attachKeys: false, platform: false });
  engine.emit('channels', fixture());
  engine.emit('state', { phase: 'playing', channelId: 'h1' });
  engine.emit('tracks', TRACKS);
  clock.advance(8000);
  engine.clear();
  const t = { clock, engine, store, doc, canvas: doc.els['subs-page'], root: doc.els['ov-subs'], g: doc.g,
    s: () => store.getState(), press: (...k) => k.forEach((x) => store.press(x)),
    on: () => doc.els['ov-subs'].classes.has('is-on'),
    // the row "Untertitel" of the channel menu: the next value
    choose() { t.press('right', 'right', 'down', 'right'); assert.strictEqual(t.s().chanRow, 'subs'); t.press('back'); },
    say(rows, o) {
      const pg = rows ? copy(rows, o) : null, c = pg ? X.layout(pg, X.newCells(), null) : null;
      engine.emit('subtitle', Object.assign({ channelId: 'h1', page: '150', cells: c ? { chr: c.chr, att: c.att } : null }, o || {}));
    },
    done() { app.destroy(); } };
  return t;
}

test('store: a subtitle of the chosen page is drawn, cropped to its rows; an empty one frees the canvas', () => {
  const t = ui();
  t.say({ 22: box('nicht gewählt') });
  assert.deepStrictEqual([t.s().subtitle, t.on()], [null, false]);
  t.choose();
  assert.deepStrictEqual(t.engine.of('selectSubs'), [{ index: 0 }]);
  t.say({ 20: '\x0D' + box('Eins'), 22: '\x0D' + box('Zwei') });
  assert.strictEqual(t.on(), true);
  assert.deepStrictEqual(FTV.ui.subsRows(t.s().subtitle), [20, 23]);
  assert.deepStrictEqual([t.canvas.width, t.canvas.height, t.root.style.transform], [1200, 4 * 36 + 12, 'translate(360px, 804px)']);
  const letters = t.g.calls.filter((c) => c[0] === 'fillText');
  assert.strictEqual(letters.map((c) => c[1]).join(''), 'EinsZwei');
  const n = t.g.calls.length;
  t.store.press('d9');                                   // a digit does not draw it again, nor hide it
  assert.deepStrictEqual([t.on(), t.g.calls.length], [true, n]);
  t.say(null);
  assert.deepStrictEqual([t.on(), t.canvas.width, t.canvas.height], [false, 0, 0]);
  t.done();
});

test('store: the infobar and every overlay take the subtitle away while they are open', () => {
  const t = ui();
  t.choose();
  t.say({ 22: box('Eins') });
  const opens = { ok: 'osd', list: 'list', guide: 'epg', right: 'menu', yellow: 'chan' };
  Object.keys(opens).forEach((key) => {
    assert.strictEqual(t.on(), true, 'before ' + key);
    t.press(key);
    assert.ok(t.s().osd || t.s().overlay, key + ' opens something');
    assert.deepStrictEqual([t.on(), t.store.subtitle(), t.canvas.width], [false, null, 0], key);
    for (let i = 0; i < 4 && (t.s().osd || t.s().overlay); i++) t.press('back');
  });
  assert.strictEqual(t.on(), true, 'and back again');
  t.press('yellow', 'up', 'ok');                          // the teletext screen or another row: still an overlay
  assert.strictEqual(t.on(), false);
  t.done();
});

test('store: it goes with the choice, the channel, the picture and the app; a longer list keeps the choice', () => {
  const ends = {
    zap: (t) => t.store.zapTo('h5'),
    paused: (t) => t.engine.emit('state', { phase: 'paused', channelId: 'h1' }),
    error: (t) => { t.engine.emit('error', { code: 'NO_DATA', detail: '', channelId: 'h1' }); t.engine.emit('state', { phase: 'error', channelId: 'h1' }); },
    hide: (t) => t.store.setVisible(false),
    off: (t) => { t.press('yellow'); while (t.s().chanRow !== 'subs') t.press('down'); t.press('right'); t.press('back'); },
    tracks: (t) => t.engine.emit('tracks', TRACKS)
  };
  Object.keys(ends).forEach((how) => {
    const t = ui();
    t.choose();
    t.say({ 22: box('Eins') });
    assert.strictEqual(t.on(), true, how);
    ends[how](t);
    assert.strictEqual(t.on(), false, how);
    assert.strictEqual(t.s().subtitle, null, how);
    t.done();
  });
  const t = ui();
  t.choose();
  t.say({ 22: box('Eins') });
  t.engine.emit('tracks', Object.assign({}, TRACKS, { update: true, subs: TRACKS.subs.concat([{ kind: 'teletext', lang: '', langName: '', label: 'Teletext 777', page: '777' }]) }));
  assert.deepStrictEqual([t.s().opts.subs, t.on(), t.s().tracks.subs.length], [1, true, 2]);
  t.say({ 22: box('andere') }, { page: '777' });
  t.say({ 22: box('andere') }, { channelId: 'h2' });
  assert.strictEqual(textOf(t.s().subtitle), 'Eins', 'messages of a choice before');
  t.done();
});

test('store: subtitles that cannot be read are switched off, with a word', () => {
  const t = ui();
  t.choose();
  t.say({ 22: box('Eins') });
  t.say(null, { error: 'http 404' });
  assert.deepStrictEqual([t.s().opts.subs, t.on(), t.s().toast], [0, false, 'Die Untertitel kommen gerade nicht an']);
  t.done();
});

const LISTS = {
  pmt: [{ kind: 'teletext', lang: 'deu', langName: 'Deutsch', label: 'Deutsch · Teletext 150', page: '150' }, { kind: 'teletext', lang: 'fra', langName: 'Französisch', label: 'Französisch · Teletext 151', page: '151' }],
  audio: [{ codec: 'mp2', lang: 'deu', label: 'Deutsch', pid: 102 }, { codec: 'mp2', lang: 'deu', label: 'Deutsch 2', pid: 103 }]
};
const tracks = (o) => Object.assign({}, TRACKS, { audio: LISTS.audio, subs: LISTS.pmt }, o || {});
// A channel on which page 151 and the second audio track were chosen.
function chosen() {
  const t = ui();
  t.engine.emit('tracks', tracks());
  t.press('yellow', 'right', 'right', 'down', 'down', 'right', 'back');
  assert.deepStrictEqual([t.s().opts.subs, t.s().opts.audio], [2, 1]);
  t.picked = () => [t.s().opts.subs, t.s().opts.audio, t.engine.of('selectSubs').map((m) => m.index), t.engine.of('selectAudio').map((m) => m.index)];
  t.fail = () => { t.engine.emit('error', { code: 'NO_DATA', detail: '', channelId: 'h1' }); t.engine.emit('state', { phase: 'error', channelId: 'h1' }); };
  t.engine.clear();
  return t;
}

test('store: the same channel tuned again keeps the subtitles and the audio track, whoever tunes it', () => {
  const again = {
    'the countdown of the message': (t) => { t.fail(); t.clock.advance(createStore.RETRY_STEPS[0] * 1000); assert.strictEqual(t.engine.of('tune').length, 1); },
    'its button': (t) => { t.fail(); t.press('ok'); assert.strictEqual(t.engine.of('tune').length, 1); },
    'the return of the app': (t) => { t.store.setVisible(false); t.store.setVisible(true); assert.strictEqual(t.engine.of('tune').length, 1); },
    'the engine by itself (service, network, the end of a sweep)': (t) => t.engine.emit('state', { phase: 'tuning', channelId: 'h1' })
  };
  Object.keys(again).forEach((how) => {
    const t = chosen();
    again[how](t);
    t.engine.emit('tracks', tracks());
    t.engine.emit('state', { phase: 'playing', channelId: 'h1' });
    assert.deepStrictEqual(t.picked(), [2, 1, [1], [1]], how);
    t.done();
  });
});

test('store: they are found again by page and PID, a page also in a later list; what is gone is as after a first tune', () => {
  let t = chosen();
  t.store.setVisible(false); t.store.setVisible(true);
  t.engine.emit('tracks', tracks({ subs: [], audio: LISTS.audio.slice().reverse() }));
  assert.deepStrictEqual(t.picked(), [0, 0, [], []], 'the PID chosen is the first track now');
  t.engine.emit('tracks', tracks({ update: true, subs: [LISTS.pmt[1]] }));
  assert.deepStrictEqual(t.picked(), [1, 0, [0], []]);
  t.engine.emit('tracks', tracks({ update: true, subs: [LISTS.pmt[1], LISTS.pmt[0]] }));
  assert.deepStrictEqual(t.picked(), [1, 0, [0], []], 'once');
  t.done();
  t = chosen();
  t.store.setVisible(false); t.store.setVisible(true);
  t.engine.emit('tracks', tracks({ subs: LISTS.pmt.slice(0, 1), audio: LISTS.audio.slice(0, 1) }));
  assert.deepStrictEqual(t.picked(), [0, 0, [], []]);
  t.done();
});

test('store: another channel begins without them, also on the way back; "Aus" and subtitles that failed stay off', () => {
  const ends = {
    zap: (t) => { t.store.zapTo('h5'); t.store.zapTo('h1'); },
    off: (t) => { t.press('yellow', 'right', 'down', 'down', 'right', 'back'); t.engine.clear(); t.store.setVisible(false); t.store.setVisible(true); },
    failed: (t) => { t.say(null, { page: '151', error: 'http 404' }); t.press('green', 'right', 'back'); t.engine.clear(); t.store.setVisible(false); t.store.setVisible(true); }
  };
  Object.keys(ends).forEach((how) => {
    const t = chosen();
    ends[how](t);
    t.engine.emit('tracks', tracks());
    t.engine.emit('tracks', tracks({ update: true }));
    assert.deepStrictEqual(t.picked(), [0, 0, [], []], how);
    t.done();
  });
});

// ---------------------------------------------------------------- recordings

const STREAMS = path.join(__dirname, '..', 'fixtures', 'streams');
// [recording, subtitle pages in it, a page with texts, copies with text at least]
const RECORDED = [
  ['s-daserste-text-1', ['150', '799'], '150', 3],
  ['s-zdf-hd', ['777'], '777', 3],
  ['s-arte-hd', ['150', '151', '152', '888'], null, 0],
  ['s-cnn', ['888'], '888', 20]
];
for (const [name, pages, no, min] of RECORDED) {
  const file = path.join(STREAMS, name + '.ts');
  test('a recording, ' + name + ': the service\'s search and the decoder find the same pages; its subtitles are boxes with a time stamp', {
    skip: fs.existsSync(file) ? false : 'no recording (fixtures/README.md)' }, () => {
    const b = fs.readFileSync(file), byPid = {};
    for (let o = 0; o + 188 <= b.length; o += 188) {
      const pid = ((b[o + 1] & 0x1f) << 8) | b[o + 2];
      if (b[o] !== 0x47 || pid === 0x1fff) continue;
      if (byPid[pid] === undefined) byPid[pid] = false;
      if ((b[o + 1] & 0x40) && !b[o + 4] && !b[o + 5] && b[o + 6] === 1 && b[o + 7] === 0xbd && b[o + 12] === 36 && b[o + 49] >= 0x10 && b[o + 49] <= 0x1f) byPid[pid] = true;
    }
    const pid = Number(Object.keys(byPid).filter((p) => byPid[p])[0]);
    assert.ok(pid > 0, 'no teletext');
    const found = new SubtitlePages(16), seen = {}, texts = [], filled = {};
    const dec = new X.Decoder();
    dec.onpage = (pg) => {
      if (!pg.subtitle || !/^[1-8]\d\d$/.test(pg.no)) return;
      seen[pg.no] = true;
      const s = textOf(X.layout(pg, X.newCells(), null));
      if (s) filled[pg.no] = true;
      if (pg.no !== no) return;
      if (s) { assert.ok(pg.pts > 0); texts.push(s); }
    };
    for (let o = 0; o + 188 <= b.length; o += 188) if ((((b[o + 1] & 0x1f) << 8) | b[o + 2]) === pid) found.push(b, o);
    dec.pushTs(new Uint8Array(b), pid);
    dec.flush();
    assert.deepStrictEqual(found.list.map((p) => String(p.no)).sort(), pages);
    assert.deepStrictEqual(found.list.filter((p) => p.text).map((p) => String(p.no)).sort(), Object.keys(filled).sort(), 'the pages with text');
    if (name === 's-arte-hd') assert.deepStrictEqual(found.list.filter((p) => p.nat === 4).map((p) => p.no), [888], 'the French set');
    assert.deepStrictEqual(Object.keys(seen).sort(), pages);
    assert.ok(texts.length >= min, texts.length + ' copies with text');
  });
}
