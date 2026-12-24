// SPDX-License-Identifier: GPL-3.0-or-later
//
// GET /subs.ts: the DVB subtitle packets of the playing channel, by the rules
// of /text.ts (textstream.test.js has what both have in common); the player's
// stream is the same to the byte with and without it, also on recordings; and
// the facts say which subtitle service has shown something (lib/dvbsubs.js).
'use strict';

const crypto = require('crypto');
const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const fx = require('./lib/fixtures.js');
const { setup, waitFor, methods } = require('./lib/env.js');
const { Pipeline } = require('../lib/pipeline.js');
const { StreamOut } = require('../lib/output.js');
const { shownPages } = require('../lib/dvbsubs.js');

const TS = 188;
const V = { width: 1280, height: 720, sar: '1:1', fps: 50 };
const CH = synth.channel({ video: 'h264', v: V, gop: 25, seconds: 2, teletext: true, subtitles: true, dataPid: true });
const NONE = synth.channel({ video: 'h264', v: V, gop: 25, seconds: 2, teletext: true });
const SUB = CH.pids.subtitles;
const URL_PIDS = [0, 16, 17, 18, 20, 0x100, 0x101, 0x102, 0x104, 0x105, 0x106];

function only(b, pids) {
  const out = [];
  for (let o = 0; o + TS <= b.length; o += TS) if (pids.indexOf(((b[o + 1] & 0x1f) << 8) | b[o + 2]) >= 0) out.push(b.subarray(o, o + TS));
  return Buffer.concat(out);
}
function sha() {
  const h = crypto.createHash('sha256');
  const res = fx.fakeRes([]);
  res.write = function (c) { h.update(c); res.n = (res.n || 0) + c.length; return true; };
  return { res: res, done: function () { return (res.n || 0) + ' ' + h.digest('hex'); } };
}
// One recording through the pipeline. how: 'none' (built without a subtitle stream), 'idle' (with one nobody
// reads), 'read'. -> what came out
function run(b, how, extra) {
  const av = new StreamOut({ name: 'av', startPolicy: 'mark', maxBytes: 4 * 1024 * 1024 });
  const tb = new StreamOut({ name: 'tables', startPolicy: 'all' });
  const tx = new StreamOut({ name: 'teletext', startPolicy: 'live' });
  const sx = how === 'none' ? null : new StreamOut({ name: 'subtitles', startPolicy: 'live' });
  const facts = [];
  const p = new Pipeline(Object.assign({ mode: 'av', urlPids: fx.pidsOf(b), av: av, tables: tb, teletext: tx, subtitles: sx, onFacts: function (f) { facts.push(f); } }, extra || {}));
  const a = sha(), t = sha(), x = sha(), got = [];
  av.addReader(a.res); tb.addReader(t.res); tx.addReader(x.res);
  if (how === 'read') sx.addReader(fx.fakeRes(got));
  let from = 0;
  for (let o = 0; o < b.length; o += 1316) {
    p.feed(b, o, Math.min(o + 1316, b.length));
    if (!from && p.pmt) from = o;                     // its packets count from the datagram after the PMT
    if (o % (1316 * 500) === 0) { av.flush(); tb.flush(); tx.flush(); if (sx) sx.flush(); }
  }
  [av, tb, tx, sx].forEach(function (s) { if (s) s.close('end'); });
  return { p: p, av: a.done(), tables: t.done(), teletext: x.done(), subs: Buffer.concat(got), from: from + 1316, copied: sx ? sx.info().bytesIn : 0, facts: facts };
}

function check(b, name) {
  for (const text of ['pass', 'drop']) {
    const none = run(b, 'none', { text: text });
    const idle = run(b, 'idle', { text: text });
    const read = run(b, 'read', { text: text });
    assert.ok(parseInt(none.av, 10) > 100 * TS, name);
    for (const o of [idle, read]) assert.deepEqual([o.av, o.tables, o.teletext], [none.av, none.tables, none.teletext], name + ', text ' + text);
    assert.equal(idle.copied, 0, name + ': nothing copied without a reader');
    const want = only(b.subarray(read.from), read.p.subPids);
    assert.ok(want.length > 0, name);
    assert.ok(read.subs.subarray(read.subs.length - want.length).equals(want), name + ': the source packets of the subtitle PIDs');
  }
}

test('subtitle stream: exactly the DVB subtitle packets; the AV, tables and teletext streams do not change', function () {
  check(CH.data, 'synthetic');
});

['s-zdf-hd', 's-tv5monde', 's-arte-hd', 's-rtl-television'].forEach(function (n) {
  const b = fx.fixture('streams/' + n);
  test('subtitle stream, ' + n + ': the player\'s stream is the same to the byte with and without it', function (t) {
    if (!b) { t.skip('no recording (fixtures/README.md)'); return; }
    check(b, n);
  });
});

test('subtitle stream: a new PMT without DVB subtitles ends its readers, a PID the URL does not ask for does not count', function () {
  const sx = new StreamOut({ name: 'subtitles', startPolicy: 'live' });
  const p = new Pipeline({ mode: 'av', urlPids: URL_PIDS, av: new StreamOut({ name: 'av' }), subtitles: sx });
  p.feed(CH.data, 0, CH.data.length);
  assert.deepEqual(p.subPids, [SUB]);
  const r = sx.addReader(fx.fakeRes([]));
  p._applyPmt(0x100, Object.assign({}, p.pmt, { streams: p.pmt.streams.filter(function (s) { return s.kind !== 'subtitle'; }) }));
  assert.deepEqual([p.subPids, r.ended, r.endReason], [[], true, 'no DVB subtitles in the new PMT']);
  sx.close('end');
  const q = new Pipeline({ mode: 'av', urlPids: URL_PIDS.filter(function (x) { return x !== SUB; }), av: new StreamOut({ name: 'av' }) });
  q.feed(CH.data, 0, CH.data.length);
  assert.deepEqual(q.subPids, []);
});

// ---------------------------------------------------------------- has it shown anything?

// The first TS packet of a PES with these segments, [type, page id, bytes].
function packet(segments, o) {
  o = Object.assign({ af: 0, id: 0x20, afc: 0x10, start: true }, o || {});
  const b = Buffer.alloc(TS, 0xff);
  b.set([0x47, (o.start ? 0x40 : 0) | (SUB >> 8), SUB & 0xff, o.af ? 0x30 : o.afc]);
  let at = 4;
  if (o.af) { b[4] = o.af - 1; at += o.af; }
  const body = [0, 0, 1, 0xbd, 0, 170, 0x80, 0x80, 5, 0x21, 0, 1, 0, 1, o.id, 0];
  segments.forEach(function (s) { body.push(0x0f, s[0], s[1] >> 8, s[1] & 0xff, s[2].length >> 8, s[2].length & 0xff); s[2].forEach(function (v) { body.push(v); }); });
  b.set(body.slice(0, TS - at), at);
  return b;
}
const DDS = [0x14, 1, [0, 4, 0xff, 2, 0xcf]];
const REGION = [0, 0, 0, 0, 2, 0];

test('shown: a page composition with a region counts, with its page id; an empty one, filling and damage do not', function () {
  assert.deepEqual(shownPages(packet([DDS, [0x10, 1, [65, 4].concat(REGION)]]), 0), [1]);
  assert.deepEqual(shownPages(packet([DDS, [0x10, 1, [5, 4]], [0x10, 0x302, [5, 4].concat(REGION, REGION)]], { af: 20 }), 0), [0x302]);
  assert.deepEqual(shownPages(packet([DDS, [0x10, 1, [5, 4]], [0x80, 1, []]]), 0), []);
  assert.deepEqual(shownPages(packet([[0xff, 1, []]]), 0), []);
  assert.deepEqual(shownPages(packet([[0x10, 1, [65, 4].concat(REGION)]], { id: 0x10 }), 0), [], 'teletext');
  assert.deepEqual(shownPages(packet([], { afc: 0x20 }), 0), [], 'no payload');
  assert.deepEqual(shownPages(packet([], { af: 184 }), 0), []);
  for (let seed = 1, n = 0; n < 3000; n++) {
    const b = Buffer.alloc(TS);
    for (let i = 0; i < TS; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; b[i] = seed >> 16; }
    packet([DDS]).copy(b, 0, 0, 4 + (n % 30));
    shownPages(b, 0);
  }
});

test('facts: `text` of a subtitle service turns true with its first subtitle, once, and only for a service of the PMT', function () {
  const facts = [];
  const p = new Pipeline({ mode: 'av', urlPids: URL_PIDS, av: new StreamOut({ name: 'av' }), onFacts: function (f) { facts.push(f.streams.filter(function (s) { return s.kind === 'subtitle'; })[0].subtitles); } });
  const quiet = Buffer.concat([only(CH.data, [0, 0x100, 0x101, 0x102])]);
  p.feed(quiet, 0, quiet.length);
  assert.deepEqual(facts, [[{ lang: 'deu', subtitlingType: 0x10, hardOfHearing: false, compositionPage: 1, ancillaryPage: 1, text: false }]]);
  const send = function (b) { p.feed(b, 0, TS); };
  send(packet([DDS, [0x10, 1, [5, 4]]]));
  send(packet([DDS, [0x10, 2, [65, 4].concat(REGION)]]));
  send(packet([DDS, [0x10, 1, [65, 4].concat(REGION)]], { start: false }));
  assert.equal(facts.length, 1);
  send(packet([DDS, [0x10, 1, [65, 4].concat(REGION)]]));
  send(packet([DDS, [0x10, 1, [65, 4].concat(REGION)]]));
  assert.deepEqual(facts.map(function (s) { return s[0].text; }), [false, true]);
});

// ---------------------------------------------------------------- HTTP interface

test('GET /subs.ts: the packets, the headers, the answers without a stream; ends with the session; no request to the box', async function () {
  const env = await setup({ box: { sources: { 442: { data: CH.data, bps: 4000000 }, 330: { data: NONE.data, bps: 4000000 } } } });
  const code = async function (p) { const r = await env.get(p); return r.status + ' ' + (r.json && r.json.error ? r.json.error.code : ''); };
  try {
    assert.equal(await code('/subs.ts'), '404 NO_SESSION');
    let r = await env.tune(synth.url(330, URL_PIDS));
    assert.equal(r.status, 200, r.text);
    await waitFor(function () { return env.svc.phase === 'playing'; }, 4000, 'playing');
    assert.equal(await code('/subs.ts'), '404 NO_TEXT');
    r = await env.tune(synth.url(442, URL_PIDS));
    assert.equal(r.status, 200, r.text);
    await waitFor(function () { return env.svc.phase === 'playing'; }, 4000, 'playing');
    assert.equal(await code('/subs.ts?tune=1'), '410 GONE');
    const before = (await env.get('/status')).json.tune.session.output.subtitles;
    assert.deepEqual([before.paused, before.bytesIn], [true, 0]);
    const rtsp = methods(env.box).length;
    const rd = env.reader('/subs.ts?tune=' + r.json.tuneId);
    await waitFor(function () { return rd.bytes().length > 10 * TS; }, 4000, 'subtitle packets');
    assert.deepEqual([rd.status, rd.headers['content-type'], rd.headers['x-fritizen-tune']], [200, 'video/mp2t', String(r.json.tuneId)]);
    assert.deepEqual(Object.keys(synth.pidCounts(rd.bytes())), [String(SUB)]);
    await waitFor(function () { const s = env.eventsOf('stats').slice(-1)[0]; return s && s.readers.subtitles === 1 && s.readers.teletext === 0; }, 3000, 'stats with the reader');
    assert.equal(methods(env.box).length, rtsp, 'nothing asked of the box');
    rd.close();
    await waitFor(function () { return env.svc.session.subtitles.info().paused; }, 2000, 'paused after the last reader');
    const rd2 = env.reader('/subs.ts');
    await waitFor(function () { return rd2.bytes().length > 0; }, 3000, 'second reader');
    await env.stop('done');
    await waitFor(function () { return rd2.ended; }, 2000, 'end with the session');
  } finally { await env.close(); }
});
