// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// DVB subtitles from their stream to the screen (docs/engine-interface.md, `subtitle`): the list
// in `tracks`, js/engine/subtitles.js with pictures, the reader js/engine/dvbsubs.js, the real
// engine against the relay service on a fake box, the mock engine, the store and the renderer
// js/ui/subtitles.js. The decoder has test/dvbsub.test.js, the stream of the service
// service/test/subsstream.test.js, what teletext subtitles share test/subtitles.test.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
global.self = global;   // the browser scripts share one FTV namespace through `self`
const { FakeClock, FakeEngine, fixture } = require('./state.helpers.js');
const env = require('./engine.env.js');
const E = require('./dvbsub.enc.js');
const synth = require('../service/test/lib/synth.js');
['js/teletext/ttx.js', 'js/teletext/draw.js', 'js/dvbsub/dvbsub.js', 'js/state.js', 'js/keys.js', 'js/engine/tracks.js', 'js/engine/subtitles.js', 'js/engine/dvbsubs.js', 'js/engine.mock.js', 'js/main.js',
  'js/ui/util.js', 'js/ui/marks.js', 'js/ui/osd.js', 'js/ui/chan.js', 'js/ui/teletext.js', 'js/ui/subtitles.js'].forEach((f) => require(path.join('..', f)));
const FTV = global.FTV;
const T = FTV.engineTracks;

const NO_WASM = fs.existsSync(env.WASM) ? false : 'wasm/channel_core.wasm missing (make core)';
const PID = 0x106;             // the subtitle PID of the synthetic channel
const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

// Decoded pictures of display sets
function decode(segments, pts) {
  let pic = null;
  const d = new FTV.dvbsub.Decoder({ page: 1, ancillary: 1 });
  d.onpicture = (p) => { pic = p; };
  d.pushPes(E.pes(segments, pts));
  return pic;
}
// What a message shows: the width of its first region, null: nothing
const seen = (m) => (m.picture ? m.picture.regions[0].w : null);

// ---------------------------------------------------------------- the list

test('tracks: the DVB subtitles of the PMT, with language and kind; the list only grows and an entry gets its first text', () => {
  const sub = (lang, type, comp, text) => ({ lang, subtitlingType: type, compositionPage: comp, ancillaryPage: comp, text: !!text });
  const streams = [{ pid: 101, kind: 'video' }, { pid: 106, kind: 'subtitle', subtitles: [sub('deu', 0x10, 1), sub('deu', 0x20, 2), sub('fre', 0x14, 3, true)] },
    { pid: 107, kind: 'subtitle', subtitles: [sub('ger', 0x13, 1), sub('mul', 0x10, 1), sub('', 0x24, 1), sub('deu', 0x16, 4), sub('deu', 0x26, 5), sub('deu', 0x01, 6)] }, { pid: 108, kind: 'subtitle' }];
  const list = [];
  assert.strictEqual(T.addDvbSubtitles(list, streams), true);
  assert.deepStrictEqual(list[0], { kind: 'dvb', lang: 'deu', langName: 'Deutsch', label: 'Deutsch', page: '106:1:1', text: false, pid: 106, composition: 1, ancillary: 1 });
  assert.deepStrictEqual(list.map((x) => [x.page, x.lang, x.label, x.text]).slice(1), [['106:2:2', 'deu', 'Deutsch · für Hörgeschädigte', false], ['106:3:3', 'fra', 'Französisch', true],
    ['107:1:1', 'deu', 'Deutsch 2', false]]);
  assert.strictEqual(T.addDvbSubtitles(list, streams), false);
  const old = list[0];
  streams[1].subtitles[0].text = true;
  assert.strictEqual(T.addDvbSubtitles(list, streams), true);
  assert.deepStrictEqual([list[0].text, old.text, list.length], [true, false, 4]);
  // no language: a word instead (each stream here has a page of its own)
  const none = [];
  T.addDvbSubtitles(none, [{ pid: 1, kind: 'subtitle', subtitles: [sub('mul', 0x10, 1)] }, { pid: 2, kind: 'subtitle', subtitles: [sub('', 0x24, 1)] }]);
  assert.deepStrictEqual(none.map((x) => [x.lang, x.label]), [['', 'Untertitel'], ['', 'Untertitel · für Hörgeschädigte']]);
  assert.strictEqual(T.addDvbSubtitles([], null), false);
});

test('tracks: DVB subtitles that the PMT moves to another PID keep their place and name; those it no longer names go', () => {
  const sub = (lang, type, comp, text) => ({ lang, subtitlingType: type, compositionPage: comp, ancillaryPage: comp, text: !!text });
  const st = (pid, ...subtitles) => ({ pid, kind: 'subtitle', subtitles });
  const list = [], show = () => list.map((x) => [x.page, x.pid, x.label, x.text]);
  T.addDvbSubtitles(list, [st(106, sub('deu', 0x10, 1, true)), st(107, sub('deu', 0x20, 1)), st(108, sub('deu', 0x10, 2))]);
  T.addSubtitles(list, { pid: 104, pages: [{ page: 150, type: 'subtitle page', lang: 'ger' }] });
  const old = list.slice();
  assert.strictEqual(T.addDvbSubtitles(list, null), false, 'no streams known: nothing is gone');
  assert.strictEqual(T.addDvbSubtitles(list, [st(116, sub('fra', 0x10, 1)), st(117, sub('deu', 0x20, 1)), st(118, sub('deu', 0x10, 1)), st(108, sub('deu', 0x10, 2))]), true);
  assert.deepStrictEqual(show(), [['118:1:1', 118, 'Deutsch', true], ['117:1:1', 117, 'Deutsch · für Hörgeschädigte', false], ['108:2:2', 108, 'Deutsch 2', false],
    ['150', 104, 'Deutsch · Teletext 150', false], ['116:1:1', 116, 'Französisch', false]]);
  assert.deepStrictEqual([old[0].page, list.map((x) => T.indexOfSubs(old, x)), old.map((x) => T.indexOfSubs(list, x))], ['106:1:1', [0, 1, 2, 3, -1], [0, 1, 2, 3]]);
  assert.strictEqual(T.addDvbSubtitles(list, [st(108, sub('deu', 0x10, 2)), st(109, sub('deu', 0x10, 3)), st(110, sub('deu', 0x10, 4))]), true);
  assert.deepStrictEqual(show().map((x) => [x[0], x[2]]), [['108:2:2', 'Deutsch 2'], ['150', 'Deutsch · Teletext 150'], ['109:3:3', 'Deutsch'], ['110:4:4', 'Deutsch 3']]);
  assert.deepStrictEqual(old.map((x) => T.indexOfSubs(list, x)), [-1, -1, 0, 1], 'another page of the same name is another one');
});

test('tracks: where the picture is on the stage, for each picture format', () => {
  assert.deepStrictEqual(T.pictureArea(0, [16, 9], true), [0, 0, 1920, 1080]);
  assert.deepStrictEqual(T.pictureArea(0, [4, 3], true), [240, 0, 1440, 1080]);
  assert.deepStrictEqual(T.pictureArea(1, [4, 3], true), [0, 0, 1920, 1080], 'stretched');
  assert.deepStrictEqual([T.pictureArea(2, [4, 3], true), T.pictureArea(2, [4, 3], false)], [[0, 0, 1920, 1080], [240, 0, 1440, 1080]], 'zoomed, where it can be');
  assert.deepStrictEqual(T.pictureArea(0, null, true), [0, 0, 1920, 1080]);
});

// ---------------------------------------------------------------- js/engine/subtitles.js with pictures

// due: `lead` + 1000 ms after the arrival
function rig(config) {
  const clock = new FakeClock();
  clock.t = 100000;
  const r = { clock, msgs: [], area: [0, 0, 1920, 1080] };
  r.subs = FTV.createSubtitles({ ttx: FTV.ttx, dvbsub: FTV.dvbsub, now: () => clock.now(), config: Object.assign({ subsMaxMs: 20000, subsDvbLeadMs: 500 }, config || {}), area: () => r.area,
    due: (pts, at, lead) => ({ at: at + 1000 + lead, by: 'test' }), emit: (m) => r.msgs.push(m),
    env: { setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (h) => clock.clearTimeout(h) } });
  r.pic = (w, o) => { const p = decode(w ? E.plain(w, 20, 100, 600, o) : E.empty('acquisition', o), 90000); p.t = clock.now(); r.subs.picture(p); };
  r.said = () => { const l = r.msgs.map(seen); r.msgs = []; return l; };
  return r;
}

test('subtitles: a picture is a message at its time, with the area of the TV picture; an empty one clears', () => {
  const r = rig();
  r.pic(50);
  assert.strictEqual(r.clock.pending, 0, 'nothing chosen');
  r.subs.start('c1', '106:1:1', true);
  r.area = [240, 0, 1440, 1080];
  r.pic(50);
  r.clock.advance(1499);
  assert.deepStrictEqual(r.msgs, []);
  r.clock.advance(1);
  const m = r.msgs[0];
  assert.deepStrictEqual([m.channelId, m.page, m.cells, m.picture.width, m.picture.height, m.picture.area, m.picture.regions.length], ['c1', '106:1:1', null, 1280, 720, [240, 0, 1440, 1080], 1]);
  assert.deepStrictEqual([m.picture.regions[0].x, m.picture.regions[0].y, m.picture.regions[0].w, m.picture.regions[0].h], [100, 600, 50, 20]);
  r.pic(0);
  r.clock.advance(1500);
  assert.deepStrictEqual(r.msgs[1], { channelId: 'c1', page: '106:1:1', cells: null, picture: null });
  assert.strictEqual(r.clock.pending, 0);
  assert.deepStrictEqual([r.subs.snapshot().shown, r.subs.snapshot().cleared, r.subs.snapshot().expired], [1, 1, 0]);
});

test('subtitles: the page time-out takes a picture away that nothing follows, and starts anew when it is sent again', () => {
  const r = rig();
  r.subs.start('c1', '106:1:1', true);
  r.pic(50, { timeout: 5 });
  r.clock.advance(1500 + 4999);
  assert.deepStrictEqual(r.said(), [50]);
  r.clock.advance(1);
  assert.deepStrictEqual([r.said(), r.subs.snapshot().expired], [[null], 1]);
  r.pic(60, { timeout: 5 });
  r.clock.advance(1500);
  for (let i = 0; i < 6; i++) { r.clock.advance(3000); r.pic(60, { timeout: 5 }); }
  assert.deepStrictEqual(r.said(), [60], 'the same again is no message');
  r.clock.advance(1500 + 4999);
  assert.deepStrictEqual(r.said(), []);
  r.clock.advance(1);
  assert.deepStrictEqual(r.said(), [null]);
  // no time-out (0): the limit of all subtitles
  r.pic(70, { timeout: 0 });
  r.clock.advance(1500 + 19999);
  assert.deepStrictEqual(r.said(), [70]);
  r.clock.advance(1);
  assert.deepStrictEqual(r.said(), [null]);
});

test('subtitles: one that expires while the next one waits does not hide the clearing of that one', () => {
  const r = rig();
  r.subs.start('c1', '106:1:1', true);
  r.pic(50, { timeout: 5 });
  r.clock.advance(6000);
  r.pic(60, { timeout: 65 });                          // due at 7500, the first one goes at 6500
  r.clock.advance(1000);
  assert.deepStrictEqual([r.said(), r.subs.snapshot().expired], [[50, null], 1]);
  r.clock.advance(1000);
  r.pic(0);
  r.clock.advance(1500);
  assert.deepStrictEqual(r.said(), [60, null]);
});

test('subtitles: a picture sent again while the first copy waits stands for its time from the last copy on', () => {
  const r = rig();
  r.subs.start('c1', '106:1:1', true);
  r.pic(50, { timeout: 5 });
  r.clock.advance(700);
  r.pic(50, { timeout: 5 });
  r.clock.advance(700);
  r.pic(50, { timeout: 5 });                           // due at 2900
  r.clock.advance(2900 + 5000 - 1400 - 1);
  assert.deepStrictEqual(r.said(), [50]);
  r.clock.advance(1);
  assert.deepStrictEqual(r.said(), [null]);
});

test('subtitles: after a loss the newest picture stands for the limit of all subtitles, waiting or shown; without one for its page time-out', () => {
  const r = rig();
  const goes = (ms, why) => { r.clock.advance(ms - 1); assert.deepStrictEqual(r.said(), [], why); r.clock.advance(1); assert.deepStrictEqual(r.said(), [null], why); };
  const show = () => { r.pic(50, { timeout: 65 }); r.clock.advance(1500); assert.deepStrictEqual(r.said(), [50]); };
  r.subs.lost();
  r.subs.start('c1', '106:1:1', true);
  r.subs.lost();
  show(); goes(65000, 'nothing lost');
  show(); r.clock.advance(3000); r.subs.lost(); r.clock.advance(500); r.subs.lost(); goes(16500, 'lost while it is shown');
  show(); r.clock.advance(30000); r.subs.lost(); goes(1, 'shown for longer already');
  r.pic(50, { timeout: 65 }); r.subs.lost(); r.clock.advance(1500); assert.deepStrictEqual(r.said(), [50]); goes(20000, 'lost while it waits');
  r.pic(50, { timeout: 65 }); r.clock.advance(700); r.pic(50, { timeout: 65 }); r.subs.lost(); r.clock.advance(800); assert.deepStrictEqual(r.said(), [50]); goes(20700, 'and was sent again');
  // sent again after the loss: it is meant to stand
  show(); r.subs.lost(); r.pic(50, { timeout: 65 }); goes(66500, 'sent again');
  r.pic(50, { timeout: 5 }); r.subs.lost(); r.clock.advance(1500); r.said(); r.subs.lost(); goes(5000, 'a shorter time-out stays');
});

test('subtitles: another picture format moves the one on the screen, and is no message without one', () => {
  const r = rig();
  r.subs.start('c1', '106:1:1', true);
  r.area = [240, 0, 1440, 1080];
  r.subs.place();
  assert.deepStrictEqual(r.msgs, []);
  r.pic(50, { timeout: 5 });
  r.clock.advance(3000);
  r.subs.place();
  assert.strictEqual(r.msgs.length, 1, 'where it is');
  r.area = [0, 0, 1920, 1080];
  r.subs.place();
  assert.deepStrictEqual([r.msgs.length, r.msgs[1].picture.area, r.msgs[1].picture.regions === r.msgs[0].picture.regions], [2, [0, 0, 1920, 1080], true]);
  r.msgs = [];
  r.clock.advance(3500);
  assert.deepStrictEqual([r.said(), r.subs.snapshot().shown], [[null], 1], 'its time goes on');
  r.area = [240, 0, 1440, 1080];
  r.subs.place();
  assert.deepStrictEqual(r.msgs, []);
});

test('subtitles: what waits is limited in number and in memory; the oldest go', () => {
  const r = rig();
  r.subs.start('c1', '106:1:1', true);
  for (let i = 0; i < 80; i++) r.pic(10 + i);
  assert.strictEqual(r.subs.snapshot().waiting, 50);
  r.subs.clear();
  assert.deepStrictEqual([r.subs.snapshot().waiting, r.clock.pending], [0, 0]);
  for (let i = 0; i < 20; i++) { const p = decode([E.display(1280, 720), E.page('acquisition', [[0, 0, 0]]), E.region(0, 1000 + i, 700, { depth: 8, fill: 0x77 }), E.end()], 90000); p.t = r.clock.now(); r.subs.picture(p); }
  assert.strictEqual(r.subs.snapshot().waiting, 5, '4 MB');
  r.clock.advance(1500);
  assert.deepStrictEqual(r.said(), [1015, 1016, 1017, 1018, 1019]);
});

test('subtitles: a rough time is put right as soon as the exact one is known', () => {
  const r = rig();
  let exact = false;
  const clock = r.clock, msgs = [];
  const subs = FTV.createSubtitles({ ttx: FTV.ttx, dvbsub: FTV.dvbsub, now: () => clock.now(), config: { subsMaxMs: 20000, subsDvbLeadMs: 3500 }, emit: (m) => msgs.push([seen(m), clock.now()]),
    due: (pts, at, lead) => (exact ? { at: at + 2000, by: 'pts' } : { at: at + 1000 + lead, by: 'buffer' }),
    env: { setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (h) => clock.clearTimeout(h) } });
  subs.start('c1', '106:1:1', true);
  const p = decode(E.plain(50, 20, 0, 0), 90000);
  p.t = clock.now();
  subs.picture(p);
  clock.advance(700);
  exact = true;
  clock.advance(5000);
  assert.deepStrictEqual(msgs[0], [50, 102000]);
});

test('subtitles: teletext and DVB do not mix; the end and an error leave nothing', () => {
  const r = rig();
  r.subs.start('c1', '150');
  r.pic(50);
  assert.strictEqual(r.clock.pending, 0, 'a picture for a teletext page');
  r.subs.start('c1', '106:1:1', true);
  r.subs.page({ no: '150', subtitle: true });
  assert.strictEqual(r.clock.pending, 0);
  r.pic(50); r.clock.advance(1500); r.pic(60);
  r.msgs = [];
  r.subs.stop('not readable', 'http 404');
  assert.deepStrictEqual([r.msgs, r.clock.pending], [[{ channelId: 'c1', page: '106:1:1', cells: null, picture: null }, { channelId: 'c1', page: '106:1:1', cells: null, picture: null, error: 'http 404' }], 0]);
});

// ---------------------------------------------------------------- the reader

function reader() {
  const clock = new FakeClock(), r = { clock, streams: [], pics: [], breaks: 0, ends: [], lost: 0 };
  r.dvb = FTV.createDvbSubs({ dvbsub: FTV.dvbsub, now: () => clock.now(), config: { teletextRetries: 2, teletextRetryMs: 1000 }, url: (p) => 'http://x' + p,
    env: { setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (h) => clock.clearTimeout(h) },
    net: { openStream: (o) => { const s = { url: o.url, data: o.onData, end: o.onEnd, aborted: false, abort() { s.aborted = true; } }; r.streams.push(s); return s; } },
    onPicture: (p) => r.pics.push(p), onLost: () => { r.lost += 1; }, onBreak: () => { r.breaks += 1; }, onEnd: (why, error) => r.ends.push([why, error]) });
  return r;
}
const TRACK = { kind: 'dvb', page: '262:1:1', pid: PID, composition: 1, ancillary: 1 };
const TUNE = { tuneId: 7, channelId: 'c1', ended: false };

test('reader: the stream cut anywhere gives the pictures; another tune, no tune and the end', () => {
  const r = reader();
  assert.deepStrictEqual([r.dvb.start(null, TRACK), r.dvb.start({ tuneId: null }, TRACK), r.dvb.start({ tuneId: 1, ended: true }, TRACK), r.dvb.snapshot()], [false, false, false, null]);
  assert.strictEqual(r.dvb.start(TUNE, TRACK), true);
  assert.strictEqual(r.streams[0].url, 'http://x/subs.ts?tune=7');
  const b = new Uint8Array(Buffer.concat([E.ts(E.pes(E.plain(30, 4, 0, 0), 90000), PID), E.ts(E.pes(E.empty(), 180000), PID)]));
  r.clock.t = 5000;
  for (let o = 0; o < b.length; o += 77) r.streams[0].data(b.subarray(o, o + 77));
  assert.deepStrictEqual(r.pics.map((p) => [p.regions.length, p.t]), [[1, 5000], [0, 5000]]);
  const s = r.dvb.snapshot();
  assert.deepStrictEqual([s.reading, s.bytes, s.opens, s.pid, s.stats.sets, s.ended], [true, b.length, 1, PID, 2, null]);
  JSON.stringify(s);
  E.ts(E.pes(E.empty(), 270000), PID);                 // a packet that does not arrive
  assert.strictEqual(r.lost, 0);
  r.streams[0].data(new Uint8Array(E.idle(PID)));
  assert.deepStrictEqual([r.lost, r.pics.length], [1, 2]);
  r.dvb.stop('off');
  r.streams[0].data(b);
  assert.deepStrictEqual([r.streams[0].aborted, r.pics.length, r.dvb.snapshot().reading, r.dvb.snapshot().ended], [true, 2, false, 'off']);
});

test('reader: a stream that breaks off is opened again, a few times in a row, then it is over', () => {
  const r = reader();
  r.dvb.start(TUNE, TRACK);
  r.streams[0].end('closed');
  assert.deepStrictEqual([r.breaks, r.streams.length], [1, 1]);
  r.clock.advance(1000);
  assert.strictEqual(r.streams.length, 2);
  // what comes then has to stand for itself
  r.streams[1].data(new Uint8Array(E.ts(E.pes([E.page('normal', [[0, 0, 0]]), E.end()], 90000), PID)));
  assert.strictEqual(r.pics.length, 0);
  r.streams[1].end('recycle');
  assert.deepStrictEqual([r.streams.length, r.breaks], [3, 1], 'the end by design');
  for (let i = 0; i < 2; i++) { r.streams[r.streams.length - 1].end('http 404'); r.clock.advance(1000); }
  assert.deepStrictEqual(r.ends, []);
  r.streams[r.streams.length - 1].end('http 404');
  assert.deepStrictEqual([r.ends, r.clock.pending, r.dvb.snapshot().ended], [[['not readable', 'http 404']], 0, 'not readable']);
});

// ---------------------------------------------------------------- the real engine

// A channel of 16 s whose subtitle PID has, from the third second on, a picture every second for
// 600 ms, each a little wider than the one before, 2 s ahead of its time (as the broadcasters do);
// and a teletext subtitle page, always empty.
const SECONDS = 16;
function world() {
  const src = synth.channel({ video: 'h264', v: { width: 1280, height: 720, interlaced: false, fps: 50, aspect: '16:9' }, seconds: SECONDS, teletext: true, subtitles: true,
    audio: [{ pid: 0x102, type: 0x04, lang: 'deu', audioType: 0 }] });
  const parts = [];
  let frame = -1, sent = -1;
  for (let o = 0; o < src.data.length; o += 188) {
    const p = src.data.subarray(o, o + 188), pid = ((p[1] & 0x1f) << 8) | p[2];
    if (pid === 0x101 && (p[1] & 0x40)) frame += 1;
    if (pid !== PID) parts.push(p);
    const n = Math.floor(frame / 10);                         // steps of 200 ms
    if (n <= sent) continue;
    sent = n;
    const due = n + 10;
    if (due < 15 || (due % 5 !== 0 && due % 5 !== 3)) continue;
    parts.push(E.ts(E.pes(due % 5 ? E.empty() : E.plain(100 + due / 5, 20, 100, 600), 90000 + due * 18000), PID));
  }
  const channels = env.synthChannels();
  channels[0].source = { data: Buffer.concat(parts), bps: src.bps };
  channels[0].pids = channels[0].pids.concat([PID]);
  return env.startWorld({ channels });
}

test('real engine: the subtitles of the PMT, read only when chosen, come with their pictures; what ends it', { skip: NO_WASM, timeout: 90000 }, async () => {
  const w = await world();
  const e = env.startEngine(w);
  const readers = () => { const s = w.svc.session; return s && s.subtitles ? s.subtitles.readers.length : 0; };
  const snap = () => e.engine.real.snapshot();
  const shown = () => e.wait((m) => m.type === 'subtitle' && m.payload.picture, 10000, 'a subtitle');
  const text = () => e.wait((m) => m.type === 'tracks' && m.payload.subs[0] && m.payload.subs[0].text, 10000, 'the first text');
  try {
    await e.boot();
    const id = e.channel('Test HD').id;
    e.engine.send('tune', { channelId: id });
    await e.playing('Test HD');
    await text();
    const first = e.of('tracks')[0], last = e.last('tracks');
    assert.deepStrictEqual([first.subs[0].label, first.subs[0].page, first.subs[0].kind, first.update], ['Deutsch', '262:1:1', 'dvb', undefined], 'named with the first list');
    assert.strictEqual(last.update, true);
    assert.deepStrictEqual([readers(), e.of('subtitle'), snap().dvbSubtitles], [0, [], null], 'nothing is read before it is chosen');

    e.engine.send('selectSubs', { index: 0 });
    assert.strictEqual(snap().selectSubs.result, 'on');
    await e.wait((m) => m.type === 'subtitle' && !m.payload.picture && e.of('subtitle').length >= 4, 12000, 'two subtitles, appearing and going');
    assert.strictEqual(readers(), 1);
    assert.strictEqual(w.svc.session.teletext.readers.length, 0, 'no teletext for it');
    const l = e.of('subtitle').map(seen);
    assert.ok(l[0] > 100);
    assert.deepStrictEqual([l[1], l[2], l[3]], [null, l[0] + 1, null]);
    assert.deepStrictEqual(e.of('subtitle')[0].picture.area, [0, 0, 1920, 1080]);
    const s = snap().subtitles, by = s.last.filter((x) => x.by === 'pts');
    assert.ok(by.length >= 3, JSON.stringify(s.last));
    for (const x of by) assert.ok(x.lateMs >= 0 && x.lateMs < 150, JSON.stringify(x));
    for (let i = 1; i < by.length; i++) assert.ok(Math.abs((by[i].shownAt - by[i - 1].shownAt) - (by[i].pts - by[i - 1].pts)) < 150, 'the rhythm of the stream');
    assert.deepStrictEqual([snap().dvbSubtitles.reading, snap().dvbSubtitles.stats.dropped, snap().dvbSubtitles.errors], [true, 0, []]);

    // off
    await shown();
    e.engine.send('selectSubs', { index: null });
    await env.waitFor(() => !readers(), 3000, 'the reader leaves');
    assert.deepStrictEqual([snap().subtitles.on, seen(e.last('subtitle'))], [false, null]);

    // a channel change, a hide and a stop end it; the next tune begins without
    const ends = { zap: () => e.engine.send('tune', { channelId: e.channel('Test SD').id }), hide: () => e.doc.setHidden(true), stop: () => e.engine.send('stop', {}) };
    for (const how of Object.keys(ends)) {
      e.setMark();
      e.engine.send('tune', { channelId: id });
      await e.playing('Test HD');
      await e.wait((m) => m.type === 'tracks' && m.payload.subs.length, 10000, 'the list');
      e.engine.send('selectSubs', { index: 0 });
      await shown();
      ends[how]();
      assert.deepStrictEqual([snap().subtitles.on, snap().subtitles.waiting, snap().dvbSubtitles.reading], [false, 0, false], how);
      await env.waitFor(() => !readers(), 3000, how + ': the reader leaves');
      e.setMark();
      if (how === 'hide') { e.doc.setHidden(false); await e.playing('Test HD'); await env.sleep(300); assert.strictEqual(readers(), 0); }
      assert.strictEqual(e.since().filter((m) => m.type === 'subtitle' && m.payload.picture).length, 0, how);
    }
    assert.strictEqual(e.of('handler-error').length, 0);
  } finally { e.engine.real.close(); await w.close(); }
});

// The real engine with a stand-in player, service and worker: what a new PMT and another picture
// format do to the subtitles that are on. -> { engine, msgs, streams, say(type, event), facts(streams) }
async function standin(run) {
  const names = ['createServiceClient', 'createAvPlayer', 'net'], kept = names.map((n) => FTV[n]), none = () => {}, r = { msgs: [], streams: [], clock: 1e6 };
  const createEngine = require('../js/engine.js');
  FTV.net = Object.assign({}, require('../js/engine/net.js'), { openStream: (o) => { const s = { data: o.onData, open: true, abort() { s.open = false; } }; r.streams.push(s); return s; } });
  FTV.createServiceClient = (d) => { r.event = d.onEvent; return { isReady: () => true, start: none, stop: none, close: none, wake: none, box: () => '192.168.178.1', url: (p) => p, restarts: () => 0,
    snapshot: () => null, tune: () => Promise.resolve({ ok: true, status: 200, json: { ok: true, tuneId: 1, phase: 'playing' } }) }; };
  FTV.createAvPlayer = () => ({ ensureObject: none, isOpen: () => false, setDisplay: () => null, stop: () => ({}), display: none, generation: () => 1, currentTime: () => 0,
    snapshot: () => ({ gen: 1, buffer: { appliedMs: 1000 }, nHolds: 0, holdMs: 0 }), start: (url, o, cb) => { r.player = cb; return 1; } });
  function Worker() { this.terminate = none; }
  Worker.prototype.postMessage = function (m) {
    const c = { id: 'c1', num: 1, name: 'Eins', short: 'Eins', kind: 'tv', mux: 'm', url: 'rtsp://192.168.178.1:554/?freq=330' };
    const result = m.type === 'plan' ? { steps: [] } : m.type === 'build' ? { channels: [c], lists: { all: ['c1'] }, muxes: 1 } : {};
    setTimeout(() => this.onmessage({ data: { type: 'reply', id: m.id, ok: true, result } }), 0);
  };
  const settle = () => env.sleep(5);
  let e = null;
  try {
    e = r.engine = createEngine({ avplay: {}, Worker, wasm: new ArrayBuffer(8), tizen: null, doc: null, network: null, navigator: null, win: null, keep: null, raf: null,
      now: () => r.clock, mono: () => r.clock });
    ['subtitle', 'tracks'].forEach((type) => e.on(type, (m) => r.msgs.push(Object.assign({ type }, m))));
    await new Promise((ok) => { e.on('channels', ok); e.send('loadChannels', {}); });
    e.send('tune', { channelId: 'c1' });
    await settle();
    r.facts = (...subs) => { r.event({ type: 'facts', tuneId: 1, video: { dar: [4, 3] }, streams: subs.map(([pid, page]) => ({ pid, kind: 'subtitle', subtitles: [{ lang: 'deu', subtitlingType: 16, compositionPage: page, ancillaryPage: page }] })) }); return settle(); };
    // a picture w wide on `pid` in the stream opened last, and its time come
    r.show = async (pid, w) => {
      r.streams[r.streams.length - 1].data(new Uint8Array(E.ts(E.pes(E.plain(w, 20, 0, 0, { timeout: 65 }), null), pid)));
      r.clock += 10000;
      await env.sleep(550);
    };
    r.take = () => { const l = r.msgs; r.msgs = []; return l; };
    r.player('prepared', { prepareMs: 0, tracks: [] });
    await r.facts([PID, 1], [PID + 1, 2]);
    r.player('running', { playAt: r.clock, runAt: r.clock, runMono: r.clock, runClock: 0, by: 'getCurrentTime', prepareMs: 0 });
    await run(r, settle);
  } finally { if (e) e.real.close(); names.forEach((n, i) => { FTV[n] = kept[i]; }); }
}

test('engine: a new PMT that moves the chosen DVB subtitles is followed; without them they end with the message', async () => {
  await standin(async (r) => {
    r.engine.send('selectSubs', { index: 0 });
    await r.show(PID, 50);
    assert.deepStrictEqual(r.take().filter((m) => m.type === 'subtitle').map(seen), [50]);
    await r.facts([PID, 1], [PID + 1, 2]);
    assert.deepStrictEqual([r.take(), r.streams.length], [[], 1], 'the same PMT again');
    await r.facts([PID + 1, 2], [PID + 5, 1]);
    const l = r.take();
    assert.deepStrictEqual(l.map((m) => [m.type, m.page, m.update, m.subs && m.subs.map((s) => s.page)]), [['subtitle', '262:1:1', undefined, undefined], ['tracks', undefined, true, ['267:1:1', '263:2:2']]]);
    assert.strictEqual(seen(l[0]), null, 'cleared under its old name');
    assert.deepStrictEqual([r.streams.map((s) => s.open), r.engine.real.snapshot().selectSubs.result], [[false, true], 'on']);
    await r.show(PID, 60);
    assert.deepStrictEqual(r.take(), [], 'the old PID');
    await r.show(PID + 5, 70);
    assert.deepStrictEqual(r.take().map((m) => [m.page, seen(m)]), [['267:1:1', 70]]);
    await r.facts([PID + 1, 2]);
    const end = r.take();
    assert.deepStrictEqual(end.map((m) => [m.type, m.page, !!m.error]), [['subtitle', '267:1:1', false], ['subtitle', '267:1:1', true], ['tracks', undefined, false]]);
    assert.deepStrictEqual([end[2].subs.map((s) => s.page), r.streams.some((s) => s.open), r.engine.real.snapshot().subtitles.on], [['263:2:2'], false, false]);
  });
});

test('engine: another picture format moves the DVB subtitle on the screen', async () => {
  await standin(async (r, settle) => {
    r.engine.send('selectSubs', { index: 0 });
    await r.show(PID, 50);
    assert.deepStrictEqual(r.take().filter((m) => m.type === 'subtitle').map((m) => m.picture.area), [[240, 0, 1440, 1080]]);
    r.engine.send('setFormat', { format: 1 });
    await settle();
    assert.deepStrictEqual(r.take().map((m) => [seen(m), m.picture.area]), [[50, [0, 0, 1920, 1080]]]);
    r.engine.send('setFormat', { format: 1 });
    await settle();
    assert.deepStrictEqual(r.take(), []);
  });
});

// ---------------------------------------------------------------- the mock engine

function mock() {
  const clock = new FakeClock(), msgs = [], tracks = [];
  const engine = FTV.createMockEngine({ now: () => clock.now(), random: () => 0.5, onError: (e) => { throw e; }, setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (h) => clock.clearTimeout(h) });
  engine.on('subtitle', (m) => msgs.push(m));
  engine.on('tracks', (m) => tracks.push(m));
  engine.send('tune', { channelId: engine.mock.channels().find((c) => c.name === 'KiKA HD').id });
  clock.advance(2000);
  return { clock, engine, msgs, tracks };
}

test('mock: KiKA HD has DVB subtitles before its teletext page; they come, change and go over and over, and one stream stays empty', () => {
  const r = mock();
  const subs = r.tracks[r.tracks.length - 1].subs;
  assert.deepStrictEqual(subs.map((s) => [s.kind, s.label, s.text]), [['dvb', 'Deutsch', true], ['dvb', 'Deutsch · für Hörgeschädigte', false], ['teletext', 'Deutsch · Teletext 150', true]]);
  r.engine.send('selectSubs', { index: 0 });
  r.clock.advance(10000);
  assert.deepStrictEqual(r.msgs.map((m) => (m.picture ? m.picture.regions.length : null)), [null, 2, 1, null, 1, null]);
  assert.ok(r.msgs.every((m) => m.cells === null && m.page === subs[0].page));
  for (const g of r.msgs[1].picture.regions) assert.ok(g.x > 0 && g.x + g.w < 1280 && g.y + g.h < 720 && g.pix.some((c) => c === 1));
  r.msgs.length = 0;
  r.engine.send('selectSubs', { index: 1 });
  r.clock.advance(10000);
  assert.deepStrictEqual(r.msgs.filter((m) => m.picture), []);
  r.msgs.length = 0;
  r.engine.send('selectSubs', { index: 2 });
  r.clock.advance(10000);
  assert.ok(r.msgs.some((m) => m.cells));
});

// ---------------------------------------------------------------- store and renderer

function ui(subs) {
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
  const puts = [];
  els['subs-page'].getContext = () => ({ putImageData: (img, x, y) => puts.push([img, x, y]) });
  els['ttx-page'].getContext = () => ({ measureText: () => ({ width: 18 }) });
  global.ImageData = function (data, w, h) { assert.strictEqual(data.length, w * h * 4); this.data = data.slice(); this.width = w; this.height = h; };
  const clock = new FakeClock(), engine = new FakeEngine();
  const store = FTV.createStore({ engine, settings: {}, now: () => clock.now(), setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id) });
  FTV.app = null;
  const app = FTV.boot({ doc: { getElementById: (id) => els[id] || null }, engine, store, attachKeys: false, platform: false });
  engine.emit('channels', fixture());
  engine.emit('state', { phase: 'playing', channelId: 'h1' });
  engine.emit('tracks', { channelId: 'h1', video: null, audio: [], teletext: true, scrambled: false, subs });
  clock.advance(8000);
  engine.clear();
  return { engine, store, puts, canvas: els['subs-page'], root: els['ov-subs'], s: () => store.getState(), press: (...k) => k.forEach((x) => store.press(x)),
    on: () => els['ov-subs'].classes.has('is-on'),
    say: (picture, o) => engine.emit('subtitle', Object.assign({ channelId: 'h1', page: '106:1:1', cells: null, picture }, o || {})),
    done() { app.destroy(); delete global.ImageData; } };
}
const dvb = (label, page, text) => ({ kind: 'dvb', lang: 'deu', langName: 'Deutsch', label, page, text });

test('store: the row "Untertitel" names DVB subtitles by language and kind, and says which had no text yet', () => {
  const t = ui([dvb('Deutsch', '106:1:1', true), dvb('Deutsch · für Hörgeschädigte', '107:1:1', false), { kind: 'teletext', lang: 'deu', langName: 'Deutsch', label: 'Deutsch · Teletext 150', page: '150', text: true }]);
  t.press('right', 'right', 'down');
  const row = FTV.selectors.chanRows(t.s()).find((r) => r.key === 'subs');
  assert.deepStrictEqual(row.values, ['Aus', 'Deutsch', 'Deutsch · Teletext 150', 'Deutsch · für Hörgeschädigte · noch kein Text']);
  t.press('right');
  assert.deepStrictEqual(t.engine.of('selectSubs'), [{ index: 0 }]);
  t.press('right', 'right');
  assert.deepStrictEqual(t.engine.of('selectSubs').map((m) => m.index), [0, 2, 1]);
  t.done();
  // a language that only one teletext page has: DVB subtitles keep their kind
  const u = ui([dvb('Deutsch · für Hörgeschädigte', '106:1:1', true)]);
  u.press('right', 'right', 'down');
  assert.deepStrictEqual(FTV.selectors.chanRows(u.s()).find((r) => r.key === 'subs').values, ['Aus', 'Deutsch · für Hörgeschädigte']);
  u.done();
});

test('store: the choice follows DVB subtitles that moved to another PID, and stays on its own when others go', () => {
  const at = (page, label, composition) => Object.assign(dvb(label, page, true), { composition, ancillary: composition });
  const t = ui([at('106:1:1', 'Deutsch', 1), at('107:2:2', 'Deutsch 2', 2)]);
  const list = (subs, more) => t.engine.emit('tracks', Object.assign({ channelId: 'h1', video: null, audio: [], teletext: true, scrambled: false, subs }, more));
  t.press('right', 'right', 'down', 'right', 'right', 'back');
  assert.deepStrictEqual([t.s().opts.subs, t.engine.of('selectSubs')], [2, [{ index: 0 }, { index: 1 }]]);
  t.engine.clear();
  list([at('106:1:1', 'Deutsch', 1), at('117:2:2', 'Deutsch 2', 2)], { update: true });
  t.say({ width: 1280, height: 720, area: null, regions: [] }, { page: '117:2:2' });
  assert.deepStrictEqual([t.s().opts.subs, !!t.s().subtitle], [2, true], 'moved');
  list([at('117:2:2', 'Deutsch 2', 2)], { update: true });
  assert.deepStrictEqual([t.s().opts.subs, t.engine.of('selectSubs')], [1, []], 'the one before it is gone; the engine goes on by itself');
  list([at('106:1:1', 'Deutsch', 1), at('117:2:2', 'Deutsch 2', 2)]);
  assert.deepStrictEqual([t.s().opts.subs, t.engine.of('selectSubs')], [2, [{ index: 1 }]], 'the channel tuned again: the new page is remembered');
  t.say(null, { page: '117:2:2', error: 'gone' });
  list([at('106:1:1', 'Deutsch', 1)], { update: true });
  assert.deepStrictEqual([t.s().opts.subs, t.s().toast], [0, 'Die Untertitel kommen gerade nicht an']);
  t.done();
});

test('renderer: the regions are put on a canvas of their own resolution, which is scaled to where the TV picture is', () => {
  const t = ui([dvb('Deutsch', '106:1:1', true)]);
  t.press('right', 'right', 'down', 'right', 'back');
  const pic = decode([E.display(1280, 720), E.page('acquisition', [[0, 200, 600], [1, 300, 650]]), E.region(0, 100, 20, { depth: 4, fill: 1 }), E.region(1, 50, 30, { depth: 4, fill: 2 }), E.end()], 90000);
  t.say({ width: 1280, height: 720, area: [0, 0, 1920, 1080], regions: pic.regions });
  assert.deepStrictEqual([t.on(), t.canvas.width, t.canvas.height, t.root.style.transform], [true, 150, 80, 'translate(300px, 900px) scale(1.5, 1.5)']);
  assert.deepStrictEqual(t.puts.map(([img, x, y]) => [img.width, img.height, x, y, Array.from(img.data.slice(0, 4))]), [[100, 20, 0, 0, [255, 0, 0, 255]], [50, 30, 100, 50, [0, 255, 0, 255]]]);
  t.say({ width: 720, height: 576, area: [240, 0, 1440, 1080], regions: pic.regions.slice(0, 1) });
  assert.deepStrictEqual([t.canvas.width, t.canvas.height, t.root.style.transform], [100, 20, 'translate(640px, 1125px) scale(2, 1.875)']);
  // an overlay hides it, and it comes back; a digit does not draw it again
  const n = t.puts.length;
  t.press('d9');
  assert.deepStrictEqual([t.on(), t.puts.length], [true, n]);
  t.press('list');
  assert.deepStrictEqual([t.on(), t.canvas.width], [false, 0]);
  t.press('back');
  if (!t.on()) t.press('back');
  assert.deepStrictEqual([t.on(), t.canvas.width], [true, 100]);
  t.say(null);
  assert.deepStrictEqual([t.on(), t.s().subtitle, t.canvas.width, t.canvas.height], [false, null, 0, 0]);
  t.say(null, { error: 'http 404' });
  assert.deepStrictEqual([t.s().opts.subs, t.s().toast], [0, 'Die Untertitel kommen gerade nicht an']);
  t.done();
});
