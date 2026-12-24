// SPDX-License-Identifier: GPL-3.0-or-later
//
// GET /text.ts: the teletext packets of the playing channel, as the box sends
// them, for the page's decoder. Copied only while somebody reads, from the
// moment the reader connects; ends with the session; clear answers when there
// is nothing to read; /av.ts, /tables.ts and the clean-up rules stay as they are.
'use strict';

const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const fx = require('./lib/fixtures.js');
const { setup, waitFor, sleep, request, methods } = require('./lib/env.js');
const { Pipeline } = require('../lib/pipeline.js');
const { StreamOut } = require('../lib/output.js');

const TS = 188;
const V = { width: 1280, height: 720, sar: '1:1', fps: 50 };
const CH = synth.channel({ video: 'h264', v: V, gop: 25, seconds: 2, teletext: true, subtitles: true, vbiTeletext: true, dataPid: true });
const NONE = synth.channel({ video: 'h264', v: V, gop: 25, seconds: 2, subtitles: true });
const TTX = [CH.pids.teletext, CH.pids.vbiTeletext];     // 0x104, 0x107
const URL_PIDS = [0, 16, 17, 18, 20, 0x100, 0x101, 0x102, 0x104, 0x105, 0x106, 0x107];

function only(b, pids) {
  const out = [];
  for (let o = 0; o + TS <= b.length; o += TS) if (pids.indexOf(((b[o + 1] & 0x1f) << 8) | b[o + 2]) >= 0) out.push(b.subarray(o, o + TS));
  return Buffer.concat(out);
}
function live() { return new StreamOut({ name: 'teletext', startPolicy: 'live' }); }
function outputs(b, text, extra) {
  const av = new StreamOut({ name: 'av', startPolicy: 'mark', maxBytes: 64 * 1024 * 1024 });
  const tb = new StreamOut({ name: 'tables', startPolicy: 'all' });
  const p = new Pipeline(Object.assign({ mode: 'av', urlPids: fx.pidsOf(b), av: av, tables: tb, teletext: text }, extra || {}));
  return { p: p, av: av, tb: tb };
}
function feed(p, b, from, to) { for (let o = from; o < to; o += 1316) p.feed(b, o, Math.min(o + 1316, to)); }

// ---------------------------------------------------------------- the pipeline

test('teletext stream: exactly the teletext packets, byte for byte, also with text drop; the AV and tables streams do not change', function () {
  const b = CH.data;
  for (const extra of [{}, { text: 'drop' }]) {
    const res = [];
    for (const read of [false, true]) {
      const text = live();
      const o = outputs(b, text, extra);
      const av = [], tables = [], got = [];
      o.av.addReader(fx.fakeRes(av));
      o.tb.addReader(fx.fakeRes(tables));
      // the PMT first: before it nothing is known to be teletext
      feed(o.p, b, 0, 1316 * 4);
      if (read) text.addReader(fx.fakeRes(got));
      feed(o.p, b, 1316 * 4, b.length);
      o.av.close('end'); o.tb.close('end'); text.close('end');
      res.push({ av: Buffer.concat(av), tables: Buffer.concat(tables), text: Buffer.concat(got), info: text.info() });
    }
    assert.ok(res[0].av.equals(res[1].av), 'AV stream');
    assert.ok(res[0].tables.equals(res[1].tables), 'tables stream');
    assert.equal(res[0].info.bytesIn, 0, 'nothing copied without a reader');
    assert.ok(res[1].text.length > 50 * TS);
    assert.ok(res[1].text.equals(only(b.subarray(1316 * 4), TTX)), 'the source packets of the teletext PIDs');
  }
});

test('teletext stream: a reader starts at the moment it connects; paused and empty before the first and after the last', function () {
  const b = CH.data;
  const text = live();
  const o = outputs(b, text);
  const third = Math.floor(b.length / 1316 / 3) * 1316;
  assert.equal(text.info().paused, true);
  feed(o.p, b, 0, third);
  assert.deepEqual([text.info().bytesIn, text.info().retained], [0, 0]);
  const one = [], two = [];
  const r1 = text.addReader(fx.fakeRes(one));
  assert.equal(text.info().paused, false);
  feed(o.p, b, third, 2 * third);
  const r2 = text.addReader(fx.fakeRes(two));       // with data not yet flushed: not for this one
  feed(o.p, b, 2 * third, b.length);
  text.flush();
  assert.ok(Buffer.concat(one).equals(only(b.subarray(third), TTX)));
  assert.ok(Buffer.concat(two).equals(only(b.subarray(2 * third), TTX)));
  text.endReader(r1, 'test');
  assert.equal(text.info().paused, false);
  text.endReader(r2, 'test');
  assert.deepEqual([text.info().paused, text.info().retained], [true, 0]);
  const n = text.info().bytesIn;
  feed(o.p, b, 0, third);
  assert.equal(text.info().bytesIn, n, 'nothing copied after the last reader');
  text.close('end');
});

test('teletext stream: what the readers have is not kept, and a reader that does not read is dropped', function () {
  const text = new StreamOut({ name: 'teletext', startPolicy: 'live', maxBacklog: 1000000 });
  const res = fx.fakeRes([]);
  res.socket = { writableLength: 0 };
  const r = text.addReader(res);
  const pkts = Buffer.alloc(TS * 1000, 0x47);
  for (let i = 0; i < 20; i++) { text.write(pkts, 0, pkts.length); text.flush(); }
  assert.ok(text.info().retained <= 512 * 1024, 'retained ' + text.info().retained);
  assert.equal(r.ended, false);
  res.socket.writableLength = 1000001;
  text.write(pkts, 0, pkts.length);
  text.flush();
  assert.equal(r.ended, true);
  assert.ok(/too slow/.test(r.endReason), r.endReason);
  assert.equal(text.info().paused, true);
  text.close('end');
});

test('teletext stream: a new PMT moves it to the new PID, and ends its readers when it has no teletext', function () {
  const text = live();
  const o = outputs(CH.data, text, { urlPids: URL_PIDS.concat([0x124]) });
  feed(o.p, CH.data, 0, CH.data.length);
  assert.deepEqual(o.p.ttxPids, TTX);
  const got = [];
  const r = text.addReader(fx.fakeRes(got));
  const st = o.p.pmt.streams.map(function (s) { return Object.assign({}, s, s.pid === 0x104 ? { pid: 0x124 } : {}); });
  o.p._applyPmt(0x100, Object.assign({}, o.p.pmt, { streams: st }));
  assert.deepEqual(o.p.ttxPids, [0x124, 0x107]);
  assert.equal(r.ended, false);
  const moved = only(CH.data, [0x104]);
  for (let i = 0; i < moved.length; i += TS) moved[i + 2] = 0x24;
  o.p.feed(moved, 0, TS * 7);
  text.flush();
  assert.ok(Buffer.concat(got).equals(moved.subarray(0, TS * 7)));
  o.p._applyPmt(0x100, Object.assign({}, o.p.pmt, { streams: st.filter(function (s) { return s.kind !== 'teletext'; }) }));
  assert.equal(r.ended, true);
  assert.equal(r.endReason, 'no teletext in the new PMT');
  text.close('end');
});

test('teletext stream: a teletext PID the URL does not ask for does not count', function () {
  const o = outputs(CH.data, live(), { urlPids: URL_PIDS.filter(function (p) { return p !== 0x104; }) });
  feed(o.p, CH.data, 0, CH.data.length);
  assert.deepEqual(o.p.ttxPids, [0x107]);
});

// ---------------------------------------------------------------- HTTP interface

test('GET /text.ts: the packets, the headers, status and stats; ends with the session; no request to the box', async function () {
  const env = await setup({ box: { sources: { 442: { data: CH.data, bps: 4000000 } } } });
  try {
    const r = await env.tune(synth.url(442, URL_PIDS));
    assert.equal(r.status, 200, r.text);
    await waitFor(function () { return env.svc.phase === 'playing'; }, 4000, 'playing');
    const rtsp = methods(env.box).length;
    const before = (await env.get('/status')).json.tune.session.output.teletext;
    assert.deepEqual([before.paused, before.bytesIn, before.readers.length], [true, 0, 0]);
    const av = env.reader('/av.ts?tune=' + r.json.tuneId);
    const head = await request(env.port, 'HEAD', '/text.ts');
    assert.equal(head.status, 200);
    const rd = env.reader('/text.ts?tune=' + r.json.tuneId);
    await waitFor(function () { return rd.bytes().length > 40 * TS; }, 4000, 'teletext packets');
    assert.equal(rd.status, 200);
    assert.equal(rd.headers['content-type'], 'video/mp2t');
    assert.equal(rd.headers['x-fritizen-tune'], String(r.json.tuneId));
    await waitFor(function () { const s = env.eventsOf('stats').slice(-1)[0]; return s && s.readers.teletext === 1; }, 3000, 'stats with the reader');
    const pc = synth.pidCounts(rd.bytes());
    assert.deepEqual(Object.keys(pc).map(Number).sort(), TTX);
    // the player's stream carries the teletext as before
    await waitFor(function () { return synth.pidCounts(av.bytes())[0x104] > 5; }, 3000, 'teletext in /av.ts');
    assert.equal(methods(env.box).length, rtsp, 'nothing asked of the box');
    // the reader leaves: paused again
    rd.close();
    await waitFor(function () { return env.svc.session.teletext.info().paused; }, 2000, 'paused after the last reader');
    // the session ends: the next reader too
    const rd2 = env.reader('/text.ts');
    await waitFor(function () { return rd2.bytes().length > 0; }, 3000, 'second reader');
    await env.stop('done');
    await waitFor(function () { return rd2.ended; }, 2000, 'end with the session');
    av.close();
  } finally { await env.close(); }
});

test('GET /text.ts: the answers when there is nothing to read, and the limits', async function () {
  const env = await setup({ box: { sources: { 442: { data: CH.data, bps: 4000000 }, 330: { data: NONE.data, bps: 4000000 },
    338: { data: only(CH.data, [0, 0x101, 0x102, 0x104]), bps: 4000000 } } } });
  const code = async function (p) { const r = await env.get(p); return r.status + ' ' + (r.json && r.json.error ? r.json.error.code : ''); };
  try {
    assert.equal(await code('/text.ts'), '404 NO_SESSION');
    assert.equal((await request(env.port, 'POST', '/text.ts', {})).status, 405);
    // no PMT yet
    let r = await env.tune(synth.url(338, URL_PIDS));
    assert.equal(r.status, 200, r.text);
    assert.equal(await code('/text.ts'), '409 NOT_YET');
    // a channel without teletext
    r = await env.tune(synth.url(330, [0, 16, 17, 18, 20, 0x100, 0x101, 0x102, 0x106]));
    assert.equal(r.status, 200, r.text);
    await waitFor(function () { return env.svc.phase === 'playing'; }, 4000, 'playing');
    assert.equal(await code('/text.ts'), '404 NO_TEXT');
    // one with teletext
    r = await env.tune(synth.url(442, URL_PIDS));
    await waitFor(function () { return env.svc.phase === 'playing'; }, 4000, 'playing');
    assert.equal(await code('/text.ts?tune=1'), '410 GONE');
    const rds = [0, 1, 2, 3].map(function () { return env.reader('/text.ts'); });
    await waitFor(function () { return rds.every(function (x) { return x.status === 200; }); }, 3000, 'four readers');
    assert.equal(await code('/text.ts'), '429 TOO_MANY_READERS');
    // a channel change ends them
    r = await env.tune(synth.url(442, URL_PIDS), { mode: 'tables' });
    assert.equal(r.status, 200, r.text);
    await waitFor(function () { return rds.every(function (x) { return x.ended; }); }, 2000, 'ended by the channel change');
    assert.equal(await code('/text.ts'), '404 NO_SESSION');
  } finally { await env.close(); }
});

test('GET /text.ts: its reader does not keep a session whose player has left', async function () {
  const env = await setup({ box: { sources: { 442: { data: CH.data, bps: 4000000 } } }, svc: { readerGoneMs: 400 } });
  try {
    const r = await env.tune(synth.url(442, URL_PIDS));
    assert.equal(r.status, 200, r.text);
    const av = env.reader('/av.ts');
    await waitFor(function () { return av.bytes().length > 0; }, 4000, 'AV bytes');
    const rd = env.reader('/text.ts');
    await waitFor(function () { return rd.bytes().length > 0; }, 3000, 'teletext bytes');
    av.close();
    await waitFor(function () { return env.svc.phase === 'idle'; }, 3000, 'reader gone');
    assert.ok(/reader gone/.test(env.eventsOf('state').slice(-1)[0].reason));
    await waitFor(function () { return rd.ended; }, 2000, 'the teletext reader ends too');
    await sleep(20);
  } finally { await env.close(); }
});
