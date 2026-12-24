// SPDX-License-Identifier: GPL-3.0-or-later
//
// Radio text (lib/radiotext.js, lib/aacdata.js): the walk over AAC frames, UECP
// frames whole and damaged, the text with its character set, RadioText Plus,
// and the way through the pipeline to the radiotext event. The recordings of
// radio channels (fixtures/) are read when they are there.
'use strict';

const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const radio = require('./lib/radio.js');
const fx = require('./lib/fixtures.js');
const { setup, waitFor, events } = require('./lib/env.js');
const { readData, mayHaveData } = require('../lib/aacdata.js');
const { RadioText, Uecp, Messages, rdsText } = require('../lib/radiotext.js');
const { Pipeline } = require('../lib/pipeline.js');
const { StreamOut } = require('../lib/output.js');
const { Service } = require('../lib/service.js');

const SONG = 'Die Ärzte: Schrei nach Liebe';
const SONG_TAGS = [[4, 0, 9], [1, 11, 17]];               // artist, title
const PIDS = [0, 16, 17, 18, 20, radio.PMT_PID, radio.AUDIO_PID];

// The messages of a list of UECP messages (arrays), one after the other.
function told(list) {
  const m = new Messages();
  const u = new Uecp(function (x) { m.message(x); });
  list.forEach(function (x, i) { u.push(radio.uecp(x, i + 1)); });
  assert.equal(u.bad, 0);
  return m;
}

function frames(u) {
  const got = [];
  const c = new Uecp(function (m) { got.push(Buffer.from(m).toString('hex')); });
  c.push(u);
  return { got: got, bad: c.bad, good: c.good };
}

// ---------------------------------------------------------------- AAC

test('AAC walk: frames of an encoder, mono and stereo, all codebooks, end at their end marker', function () {
  for (const f of radio.FRAMES) {
    assert.deepEqual(readData(f.data, 0, f.data.length, f.rate), []);
    assert.throws(function () { readData(f.data, 0, f.data.length - 2, f.rate); });
  }
  assert.throws(function () { readData(radio.FRAMES[0].data, 0, 23, 24000); }, /no scale factor bands/);
});

test('AAC walk: a data stream element is found behind any frame, at any bit, with a fill element behind it or not', function () {
  for (const f of radio.FRAMES) {
    for (const n of [1, 2, 12, 64]) {
      const d = Buffer.alloc(n);
      for (let i = 0; i < n; i++) d[i] = (i * 37 + 5) & 0xff;
      for (const o of [{}, { tag: 9 }, { fill: 0 }, { fill: 3 }, { fill: 15 }, { fill: 100 }]) {
        const x = Buffer.concat([Buffer.alloc(7, 0xff), radio.withData(f.data, d, o)]);       // as behind an ADTS header
        assert.equal(mayHaveData(x, 7, x.length), true);
        assert.deepEqual(readData(x, 7, x.length, f.rate).map(function (e) { return e.toString('hex'); }), [d.toString('hex')]);
      }
    }
  }
});

test('AAC frames of garbage, cut short or changed anywhere: nothing thrown, nothing shown', function () {
  const r = new RadioText('aac_latm', 0x40);
  let seed = 7;
  const rnd = function (n) { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  const good = radio.withData(radio.FRAMES[1].data, Buffer.from([1, 2, 3]));
  for (let k = 0; k < 3000; k++) {
    const b = Buffer.from(good.subarray(0, k % 3 ? good.length : 1 + rnd(good.length)));
    if (k % 3 === 1) for (let i = 0; i < 4; i++) b[rnd(b.length - 8)] = rnd(256);
    if (k % 3 === 2) for (let i = 0; i < b.length; i++) b[i] = rnd(256);
    r.aac(b, 0, b.length, 48000);
  }
  r.aac(Buffer.alloc(0), 0, 0, 48000);
  r.aac(Buffer.alloc(20), 0, 20, 48000);
  const i = r.info();
  assert.equal(i.errors, 0);
  assert.equal(i.frames, 3002);
  assert.ok(i.unread > 100, 'unreadable frames: ' + i.unread);
  assert.equal(r.current().text, '');
});

// ---------------------------------------------------------------- UECP

test('UECP: a frame of a broadcast; stuffed bytes; pieces of any size', function () {
  // the marks of title and artist as a station sends them
  const sent = Buffer.from('fe000088' + '0a' + '46084bd7020880140' + '9ab', 'hex');
  const u = radio.uecp([0x46, 8, 0x4b, 0xd7, 2, 8, 0x80, 0x14, 9, 0xab], 0x88);
  assert.deepEqual(u.subarray(0, sent.length), sent);
  // every byte that has to be stuffed, in the message and as sequence number
  const m = [0x25, 0xfd, 0xfe, 0xff, 0xfc, 0x00, 0xfd];
  const s = radio.uecp(m, 0xfe);
  assert.equal(s.indexOf(0xff), s.length - 1);
  assert.equal(s.lastIndexOf(0xfe), 0);
  assert.deepEqual(frames(s).got, [Buffer.from(m).toString('hex')]);
  const got = [];
  const c = new Uecp(function (x) { got.push(x.length); });
  for (const x of Buffer.concat([Buffer.from([1, 2, 0xff]), s, Buffer.from([9]), s])) c.push([x]);
  assert.deepEqual([got, c.good, c.bad], [[7, 7], 2, 0]);
});

test('UECP: wrong CRC, length or stuffing, cut frames and endless ones are dropped; the next frame counts', function () {
  const ok = radio.uecp(radio.rt('gut'), 9);
  const okHex = Buffer.from(radio.rt('gut')).toString('hex');
  const one = radio.uecp(radio.rt('anders'), 2);
  for (let i = 1; i < one.length - 1; i++) {              // one byte changed, wherever
    const b = Buffer.from(one);
    b[i] ^= 0x01;
    const f = frames(Buffer.concat([b, ok]));
    assert.deepEqual([f.got, f.bad], [[okHex], 1], 'byte ' + i);
  }
  for (let i = 1; i < one.length; i++) {                  // cut off, wherever
    const f = frames(Buffer.concat([one.subarray(0, i), ok]));
    assert.deepEqual([f.got, f.bad], [[okHex], 1], 'cut at ' + i);
  }
  assert.deepEqual(frames(Buffer.concat([Buffer.from([0xfe, 0xff, 0xfe, 1, 0xfd, 0xff, 0xfe, 1, 0xfd, 7]), ok])), { got: [okHex], bad: 3, good: 1 });
  const endless = Buffer.alloc(100000, 0x20);
  endless[0] = 0xfe;
  assert.deepEqual(frames(Buffer.concat([endless, ok])), { got: [okHex], bad: 1, good: 1 });
});

// ---------------------------------------------------------------- text and marks

test('character set: umlauts, accents and signs; line break, end of text and padding', function () {
  assert.equal(rdsText(Buffer.from([0xd1, 0xd7, 0xd9, 0x91, 0x97, 0x99, 0x8d])), 'ÄÖÜäöüß');
  assert.equal(rdsText(Buffer.from([0x82, 0x83, 0x92, 0x81, 0x9b, 0x9a, 0xe1, 0xf1, 0xe7, 0xf7, 0xa9, 0xaa, 0xbf, 0xbb])), 'éèêàçñÅåØø€£§°');
  assert.equal(rdsText(Buffer.from([0x24, 0x5e, 0x60, 0x7e, 0x22, 0x26, 0x40])), '¤―‖¯"&@');
  assert.equal(rdsText(Buffer.from([0xff, 0x7f, 0x01, 0x00])), '');
  let all = '';
  for (let c = 0x80; c < 0xff; c++) all += rdsText(Buffer.from([c]));
  assert.equal(all.length, 127);
  assert.equal(new Set(all).size, 127);
  assert.equal(told([radio.rt('Eins\nzwei   drei    \rRest')]).now.text, 'Eins zwei drei');
});

test('radio text: replaced, repeated, emptied; several messages in one frame', function () {
  const m = told([radio.ps('NDR 2').concat([0x07, 0, 0, 10], radio.rt('Grüße aus Köln'))]);
  assert.deepEqual([m.station, m.now, m.changes], ['NDR 2', { text: 'Grüße aus Köln', title: '', artist: '' }, 1]);
  m.message(Buffer.from(radio.rt('Grüße aus Köln', 0)));
  assert.deepEqual([m.texts, m.changes], [2, 1]);
  m.message(Buffer.from(radio.ps('Anderer', 5)));
  assert.equal(m.station, 'NDR 2');
  const other = radio.rt('Anderes Programm');
  other[2] = 5;                                          // the programme service number, as for the name
  m.message(Buffer.from(other));
  assert.deepEqual([m.now.text, m.texts], ['Grüße aus Köln', 2]);
  m.message(Buffer.from(radio.rt('Das Wetter')));
  assert.equal(m.now.text, 'Das Wetter');
  m.message(Buffer.from(radio.rt('', 0x41)));             // adds nothing
  assert.equal(m.now.text, 'Das Wetter');
  m.message(Buffer.from([0x0a, 0, 0, 0]));
  assert.equal(m.now.text, '');
  m.message(Buffer.from(radio.rt('wieder da')));
  m.message(Buffer.from(radio.rt('      ')));
  assert.equal(m.now.text, '');
  // lengths that lie, unknown elements
  m.message(Buffer.from([0x0a, 0, 0, 200, 1, 0x41]));
  m.message(Buffer.from([0x0a, 0]));
  m.message(Buffer.from([0xee, 1, 2].concat(radio.rt('nach Unbekanntem'))));
  assert.equal(m.now.text, '');
});

test('RadioText Plus: title and artist of the running item, by character, for the text before the marks only', function () {
  const m = told([radio.rt(SONG), radio.rtplus(SONG_TAGS, true)]);
  assert.deepEqual(m.now, { text: SONG, title: 'Schrei nach Liebe', artist: 'Die Ärzte' });
  // sent again: text, marks withdrawn, marks
  const n = m.changes;
  m.message(Buffer.from(radio.rt(SONG)));
  assert.equal(m.changes, n);
  m.message(Buffer.from(radio.rtplus(SONG_TAGS, true, true)));
  assert.deepEqual(m.now, { text: SONG, title: '', artist: '' });
  m.message(Buffer.from(radio.rtplus(SONG_TAGS, true)));
  assert.equal(m.now.title, 'Schrei nach Liebe');
  // another text: the old marks do not cut it to pieces
  m.message(Buffer.from(radio.rt('Nachrichten um zwölf')));
  assert.deepEqual(m.now, { text: 'Nachrichten um zwölf', title: '', artist: '' });
  // item not running, other content types, places behind the text's end, no text at all
  m.message(Buffer.from(radio.rtplus([[1, 0, 5], [4, 6, 5]], false)));
  m.message(Buffer.from(radio.rtplus([[46, 0, 5], [31, 6, 5]], true)));
  m.message(Buffer.from(radio.rtplus([[1, 60, 64], [4, 63, 32]], true)));
  assert.deepEqual(m.now, { text: 'Nachrichten um zwölf', title: '', artist: '' });
  assert.deepEqual(told([radio.rtplus(SONG_TAGS, true), radio.rt(SONG)]).now, { text: SONG, title: '', artist: '' });
});

test('RadioText Plus: a part longer than the second mark can reach is whole all the same', function () {
  const artist = 'Die Fürstlichen';
  const title = 'Wenn du morgen früh über die Brücke gehst';          // 41 characters; the second mark ends at 32
  const said = function (text, tags) { const n = told([radio.rt(text), radio.rtplus(tags, true)]).now; return [n.title, n.artist]; };
  const at = artist.length + 2;
  assert.deepEqual(said(artist + ': ' + title, [[4, 0, artist.length], [1, at, 32]]), [title, artist]);
  // padded to 64, and something else behind it
  assert.deepEqual(said((artist + ': ' + title).padEnd(64), [[4, 0, artist.length], [1, at, 32]]), [title, artist]);
  assert.deepEqual(said(artist + ': ' + title + ' - WDR 4', [[4, 0, artist.length], [1, at, 32]]), [title, artist]);
  // the other part behind it
  assert.deepEqual(said(title + ' - ' + artist, [[4, title.length + 3, artist.length], [1, 0, 32]]), [title, artist]);
  assert.deepEqual(said(title + ' von ' + artist, [[4, title.length + 5, artist.length], [1, 0, 32]]), [title, artist]);
  // one of just that length, a shorter one, and the first mark stay as they are
  const just = 'Zweiunddreissig Zeichen am Stück';
  assert.equal(just.length, 32);
  assert.deepEqual(said('Wer: ' + just + ' - live', [[4, 0, 3], [1, 5, 32]]), [just, 'Wer']);
  assert.deepEqual(said('Wer: ' + title, [[4, 0, 3], [1, 5, 14]]), ['Wenn du morgen', 'Wer']);
  assert.deepEqual(said(title + ' - Wer', [[1, 0, 32], [4, title.length + 3, 3]]), [title.slice(0, 32).trim(), 'Wer']);
});

test('radio text: 64 characters, and 128 in the long form, come whole', function () {
  for (const n of [64, 128]) {
    const text = 'Straße der Lieder und Übermut '.repeat(5).slice(0, n - 1) + '!';
    assert.equal(told([radio.rt(text)]).now.text, text);
  }
});

// ---------------------------------------------------------------- the pipeline

function play(b, opts, observe) {
  const chunks = [];
  const av = new StreamOut({ name: 'av', startPolicy: 'mark', maxBytes: 64 * 1024 * 1024 });
  const p = new Pipeline(Object.assign({ mode: 'av', urlPids: fx.pidsOf(b), av: av, latm: 'adts' }, opts || {}));
  av.addReader(fx.fakeRes(chunks));
  for (let o = 0; o < b.length; o += 1316) {
    p.feed(b, o, Math.min(o + 1316, b.length));
    if (observe) observe(p, o);
  }
  av.close('end');
  return { p: p, out: Buffer.concat(chunks) };
}

const TEXTS = [[10, radio.ps('B 3')], [14, radio.rt(SONG)], [30, radio.rtplus(SONG_TAGS, true)]];

for (const codec of ['aac', 'mp2']) {
  test('pipeline, ' + codec + ': text, title and artist; the stream the player gets is the same with and without', function () {
    const ch = radio.channel({ codec: codec, texts: TEXTS });
    const r = play(ch.data);
    const c = r.p.radioText();
    assert.deepEqual([c.text, c.title, c.artist, c.station], [SONG, 'Schrei nach Liebe', 'Die Ärzte', 'B 3']);
    const i = r.p.radioInfo();
    assert.deepEqual([i.uecp, i.uecpBad, i.errors, i.unread], [3, 0, 0, 0]);
    assert.ok(i.withData >= 8 && i.frames > 60, JSON.stringify(i));
    assert.equal(r.p.facts().streams[0].rds, true);
    // the same bytes with a reader that fails at every frame, and with none
    const broken = play(ch.data, {}, function (p) { if (p.radio) p.radio.uecp.push = function () { throw new Error('broken'); }; });
    assert.ok(broken.p.radioInfo().errors > 0);
    assert.ok(broken.out.equals(r.out), 'AV stream with a failing reader');
    const none = play(ch.data, {}, function (p) { if (p.radio) p._radioStream(null); });
    assert.equal(none.p.radioText(), null);
    assert.ok(none.out.equals(r.out), 'AV stream without a reader');
  });
}

test('pipeline: no reader on a TV channel, without the descriptor, with other ancillary data, and with latm pass', function () {
  for (const o of [{ video: true }, { video: true, codec: 'mp2' }, { ancillary: null }, { ancillary: 0x20 }]) {
    const r = play(radio.channel(Object.assign({ texts: TEXTS }, o)).data);
    assert.equal(r.p.pmt.streams.length, o.video ? 2 : 1);
    assert.equal(r.p.radio, null, JSON.stringify(o));
    assert.equal(r.p.radioInfo(), null);
    for (const k of Object.keys(r.p.latm)) assert.equal(r.p.latm[k].conv.tap, null);
  }
  assert.equal(play(radio.channel({ texts: TEXTS }).data, { latm: 'pass' }).p.radio, null);
});

test('pipeline: lost packets cost the message they hit, not the next one', function () {
  for (const codec of ['aac', 'mp2']) {
    const b = radio.channel({ codec: codec, seconds: 3, texts: [[20, radio.rt('verloren gegangen')], [60, radio.rt('angekommen')]] }).data;
    const keep = [];
    const at = [];
    for (let o = 0; o < b.length; o += 188) if ((((b[o + 1] & 0x1f) << 8) | b[o + 2]) === radio.AUDIO_PID) at.push(o);
    const gone = at.slice(Math.floor(at.length * 0.12), Math.floor(at.length * 0.2));     // from before the first text into it
    for (let o = 0; o < b.length; o += 188) if (gone.indexOf(o) < 0) keep.push(b.subarray(o, o + 188));
    const seen = [];
    const r = play(Buffer.concat(keep), {}, function (p) { const t = p.radio ? p.radio.current().text : ''; if (t && seen.indexOf(t) < 0) seen.push(t); });
    assert.ok(r.p.ccErrors > 0);
    assert.deepEqual(seen, ['angekommen'], codec);
  }
});

test('pipeline: a Layer II packet marked as damaged is not read', function () {
  const b = radio.channel({ codec: 'mp2', seconds: 3, texts: [[20, radio.rt('beschädigt')], [60, radio.rt('angekommen')]] }).data;
  const at = [];
  for (let o = 0; o < b.length; o += 188) if ((((b[o + 1] & 0x1f) << 8) | b[o + 2]) === radio.AUDIO_PID) at.push(o);
  at.slice(Math.floor(at.length * 0.12), Math.floor(at.length * 0.2)).forEach(function (o) { b[o + 1] |= 0x80; });
  const seen = [];
  const r = play(b, {}, function (p) { const t = p.radio ? p.radio.current().text : ''; if (t && seen.indexOf(t) < 0) seen.push(t); });
  assert.equal(r.p.ccErrors, 0);
  assert.deepEqual(seen, ['angekommen']);
});

test('radiotext event: a clock of the TV that is set holds no text back and lets none out early', function () {
  const real = Date.now;
  const settle = function (step, waitMs) {
    const r = new RadioText('mp2', 0x40);
    const out = [];
    const self = { radioText: null, _emit: function (type, o) { out.push(o.text); } };
    r._data(Buffer.from(radio.uecp(radio.rt('Neu'), 1)));
    r.changedAt -= waitMs;
    Date.now = function () { return real() + step; };
    try { Service.prototype._radioText.call(self, { tune: { id: 1 }, pipeline: { radioText: function () { return Object.assign(r.current(), { changedAt: r.changedAt }); } } }); } finally { Date.now = real; }
    return out;
  };
  [0, -3600e3, 3600e3].forEach(function (step) {
    assert.deepEqual(settle(step, 400), ['Neu'], 'set by ' + step);
    assert.deepEqual(settle(step, 0), [], 'set by ' + step + ', just changed');
  });
});

test('pipeline: a new PMT keeps the reader of the same stream and drops it when RDS is gone', function () {
  const r = play(radio.channel({ texts: TEXTS }).data);
  const was = r.p.radio;
  r.p._applyPmt(radio.PMT_PID, Object.assign({}, r.p.pmt));
  assert.equal(r.p.radio, was);
  assert.equal(r.p.latm[radio.AUDIO_PID].conv.tap, was);
  r.p._applyPmt(radio.PMT_PID, Object.assign({}, r.p.pmt, { streams: r.p.pmt.streams.map(function (s) { return Object.assign({}, s, { ancillary: 0 }); }) }));
  assert.equal(r.p.radio, null);
  assert.equal(r.p.latm[radio.AUDIO_PID].conv.tap, null);
});

// ---------------------------------------------------------------- the service

test('radiotext event: once per change, in hello and /status, gone with the session', async function () {
  const ch = radio.channel({ seconds: 4, texts: TEXTS.concat([[120, radio.rt('Nachrichten')]]) });
  const env = await setup({ box: { sources: { 346: { data: ch.data, bps: ch.bps }, 354: { data: radio.channel({ ancillary: null }).data, bps: ch.bps } } } });
  try {
    const r = await env.tune(synth.url(346, PIDS), { latm: 'adts' });
    assert.equal(r.status, 200, r.text);
    const texts = function () { return env.eventsOf('radiotext'); };
    await waitFor(function () { return texts().some(function (e) { return e.title; }); }, 5000, 'title and artist');
    const e = texts().filter(function (x) { return x.title; })[0];
    assert.deepEqual([e.tuneId, e.text, e.title, e.artist, e.station], [r.json.tuneId, SONG, 'Schrei nach Liebe', 'Die Ärzte', 'B 3']);
    const st = (await env.get('/status')).json;
    assert.equal(st.radioText.text, texts().slice(-1)[0].text);
    assert.ok(st.stats.radio.uecp >= 2);
    const ev = events(env.port);
    await waitFor(function () { return ev.events.length > 0; }, 2000, 'hello');
    assert.equal(ev.events[0].radioText.tuneId, r.json.tuneId);
    ev.close();
    await waitFor(function () { return texts().some(function (x) { return x.text === 'Nachrichten' && !x.title; }); }, 5000, 'the next text');
    const key = texts().map(function (x) { return x.text + '|' + x.title; });
    key.forEach(function (k, i) { if (i) assert.notEqual(k, key[i - 1], 'an event without a change'); });
    // a channel without RDS: no event, nothing left of the one before
    const n = texts().length;
    const r2 = await env.tune(synth.url(354, PIDS), { latm: 'adts' });
    assert.equal(r2.status, 200, r2.text);
    await waitFor(function () { return env.eventsOf('stats').filter(function (x) { return x.tuneId === r2.json.tuneId; }).length > 2; }, 4000, 'stats');
    assert.equal(texts().filter(function (x) { return x.tuneId === r2.json.tuneId; }).length, 0);
    assert.ok(texts().length <= n + 1);
    const st2 = (await env.get('/status')).json;
    assert.deepEqual([st2.radioText, st2.stats.radio], [null, null]);
  } finally { await env.close(); }
});

// ---------------------------------------------------------------- the recordings

const RECORDINGS = [
  { name: 'radio-aaclatm-bayern1', codec: 'aac_latm', uecp: 5, seen: ['E-Mail: studio@bayern1.de||'] },
  { name: 'streams/s-bayern-3', codec: 'aac_latm', uecp: 5, seen: ['Tones And I: Dance Monkey||', 'Tones And I: Dance Monkey|Dance Monkey|Tones And I'] },
  { name: 'streams/s-radioeins', codec: 'aac_latm', uecp: 2, seen: ['radioeins vom rbb||', 'Die Sendung mit Bernadette La Hengst||'] },
  { name: 'streams/s-ndr-2-nds', codec: 'aac_latm', uecp: 61, station: 'NDR 2', seen: ['NDR 2 - ndr.de/ndr2||'] },
  { name: 'streams/s-dlf', codec: 'mp2', uecp: 1, seen: ['"Last christmas" und sonst?... - Eine Kulturgeschichte des Weih||'] }
];
RECORDINGS.forEach(function (f) {
  test('fixture ' + f.name + ': its texts, every UECP frame good, every AAC frame readable', function (t) {
    const b = fx.fixture(f.name);
    if (!b) { t.skip('fixture ' + f.name + '.ts not present (FIXTURES_DIR)'); return; }
    const seen = [];
    let read = 0;
    let missed = 0;
    const r = play(b, {}, function (p) {
      if (!p.radio) return;
      const c = p.radio.current();
      const k = c.text + '|' + c.title + '|' + c.artist;
      if (c.text && seen[seen.length - 1] !== k) seen.push(k);
      if (p.radio.checked || f.codec === 'mp2') return;
      p.radio.checked = true;
      const aac = p.radio.aac;
      p.radio.aac = function (x, s, e, rate) {            // every frame, also those the look at the end rules out
        if (readData(x, s, e, rate).length && !mayHaveData(x, s, e)) missed += 1;
        read += 1;
        aac.call(this, x, s, e, rate);
      };
    });
    const i = r.p.radioInfo();
    assert.deepEqual(seen, f.seen);
    assert.deepEqual([i.codec, i.uecp, i.uecpBad, i.unread, i.errors, missed], [f.codec, f.uecp, 0, 0, 0, 0]);
    assert.equal(r.p.radio.current().station, f.station || '');
    if (f.codec !== 'mp2') assert.ok(read > 900, 'frames read: ' + read);
  });
});
