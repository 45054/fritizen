// SPDX-License-Identifier: GPL-3.0-or-later
//
// The tune option fill: bytes without content that a reader of /av.ts gets
// ahead of the first picture (lib/fill.js). Over the HTTP interface (values,
// the answer, status, stats, reuse) and through the pipeline: the stream around
// the filling is the unfilled one byte for byte, its counters run on.
'use strict';

const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const fx = require('./lib/fixtures.js');
const { setup, waitFor, methods } = require('./lib/env.js');
const { Pipeline } = require('../lib/pipeline.js');
const { StreamOut } = require('../lib/output.js');
const { FILL_MODES, fillBytes, fillPes } = require('../lib/fill.js');

const TS = 188;
const MIB = 1024 * 1024;
const H264 = synth.channel({ video: 'h264', v: { width: 1280, height: 720, sar: '1:1', fps: 50 }, gop: 25, seconds: 2 });
const MPEG2 = synth.channel({ video: 'mpeg2', v: { width: 720, height: 576, fps: 25 }, gop: 12, seconds: 2 });
const RADIO = synth.channel({ video: null, seconds: 2, audio: [{ pid: 0x102, type: 0x04, lang: 'deu', audioType: 0 }] });
const URL_PIDS = [0, 16, 17, 18, 20, 0x100, 0x101, 0x102];

function pidOf(b, o) { return ((b[o + 1] & 0x1f) << 8) | b[o + 2]; }
function packets(b) { const out = []; for (let o = 0; o + TS <= b.length; o += TS) out.push(b.subarray(o, o + TS)); return out; }

// The stream through a pipeline; a reader from the start and one from half way.
function play(b, mode) {
  const av = new StreamOut({ name: 'av', startPolicy: 'mark', maxBytes: 64 * MIB, fill: fillBytes(mode) });
  const p = new Pipeline({ mode: 'av', urlPids: fx.pidsOf(b), av: av, tables: new StreamOut({ name: 'tables', startPolicy: 'all' }), psi: 'pat', keepHead: mode !== 'off' });
  const first = [];
  const late = [];
  const half = Math.floor(b.length / 2 / 1316) * 1316;
  av.addReader(fx.fakeRes(first));
  for (let o = 0; o < b.length; o += 1316) {
    p.feed(b, o, Math.min(o + 1316, b.length));
    if (o === half) { av.flush(); av.addReader(fx.fakeRes(late)); }
  }
  av.flush();
  const filled = av.filled;
  av.close('end');
  return { filled: filled, first: Buffer.concat(first), late: Buffer.concat(late) };
}

// Counter jumps over all PIDs but the null packets'.
function ccJumps(b) {
  const last = {};
  let n = 0;
  for (const p of packets(b)) {
    const pid = pidOf(p, 0);
    if (pid === 0x1fff || !(p[3] & 0x10)) continue;
    const cc = p[3] & 0x0f;
    if (last[pid] !== undefined && cc !== ((last[pid] + 1) & 0x0f)) n += 1;
    last[pid] = cc;
  }
  return n;
}

// The elementary stream on pid (PES headers off) and the header of its first PES.
function esOf(b, pid) {
  const out = [];
  let head = null;
  for (const p of packets(b)) {
    if (pidOf(p, 0) !== pid || !(p[3] & 0x10)) continue;
    let o = p[3] & 0x20 ? 5 + p[4] : 4;
    if (p[1] & 0x40) { const e = o + 9 + p[o + 8]; if (!head) head = Buffer.from(p.subarray(o, e)); o = e; }
    out.push(p.subarray(o));
  }
  return { head: head, es: Buffer.concat(out) };
}

test('fill: the values', function () {
  assert.deepEqual(FILL_MODES.map(fillBytes), [0, 2 * MIB]);
  assert.equal(fillPes(Buffer.alloc(TS, 0xff), 2 * MIB), null, 'not the start of a PES: nothing');
});

test('fill es2: zeros between the first PES header and its first start code; everything else unchanged, counters run on', function () {
  for (const ch of [H264, MPEG2]) {
    const off = play(ch.data, 'off');
    const r = play(ch.data, 'es2');
    assert.ok(r.filled >= 2 * MIB && r.filled % TS === 0);
    for (const k of ['first', 'late']) {
      assert.equal(r[k].length, off[k].length + r.filled, k);
      assert.equal(ccJumps(r[k]), ccJumps(off[k]), k + ': counters');
      const a = esOf(off[k], 0x101);
      const b = esOf(r[k], 0x101);
      const n = b.es.length - a.es.length;
      assert.ok(n >= 2 * MIB, k + ': ' + n + ' bytes in the video stream');
      assert.ok(b.es.subarray(0, n).equals(Buffer.alloc(n)), 'zeros first');
      assert.ok(b.es.subarray(n).equals(a.es), 'then the stream');
      assert.deepEqual([b.head[4], b.head[5]], [0, 0], 'PES length open');
      assert.ok(b.head.subarray(6).equals(a.head.subarray(6)), 'time stamps kept');
      const other = function (x) { return Buffer.concat(packets(x).filter(function (p) { return pidOf(p, 0) !== 0x101; })); };
      assert.ok(other(r[k]).equals(other(off[k])), 'the other PIDs');
    }
  }
});

test('fill es2: a radio channel gets none', function () {
  const r = play(RADIO.data, 'es2');
  assert.equal(r.filled, 0);
  assert.ok(r.first.equals(play(RADIO.data, 'off').first));
});

test('fill over HTTP: values, answer, status, stats, reuse; the default is off', async function () {
  const env = await setup({ box: { sources: { 442: { data: H264.data, bps: 4000000 } } } });
  try {
    const url = synth.url(442, URL_PIDS);
    for (const bad of [{ fill: 'es1' }, { fill: 'OFF' }, { fill: 2 }, { fill: true }]) {
      const r = await env.tune(url, bad);
      assert.equal(r.status, 400, JSON.stringify(bad) + ' ' + r.text);
      assert.equal(r.json.error.code, 'BAD_REQUEST');
    }
    assert.deepEqual(methods(env.box), []);
    const r = await env.tune(url);
    assert.equal(r.json.fill, 'off');
    const st = await env.get('/status');
    assert.deepEqual([st.json.config.fill, st.json.tune.fill], ['off', 'off']);
    assert.equal((await env.tune(url, { fill: 'es2', reuse: 'only' })).status, 409, 'another fill is another tune');
    const f = await env.tune(url, { fill: 'es2' });
    assert.equal(f.status, 200, f.text);
    assert.equal(f.json.fill, 'es2');
    assert.notEqual(f.json.tuneId, r.json.tuneId);
    const rd = env.reader('/av.ts?tune=' + f.json.tuneId);
    await waitFor(function () { return rd.bytes().length > 2 * MIB + 100000 && env.eventsOf('stats').some(function (s) { return s.tuneId === f.json.tuneId && s.filled >= 2 * MIB; }); }, 4000, 'filling, stream and stats');
    const same = await env.tune(url, { fill: 'es2', reuse: 'only' });
    assert.deepEqual([same.status, same.json.reused, same.json.fill], [200, true, 'es2']);
    assert.equal((await env.get('/status')).json.stats.filled, env.svc.session.av.filled);
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'TEARDOWN', 'SETUP', 'PLAY'], 'the box sees nothing of it');
    rd.close();
    await env.stop('done');
  } finally { await env.close(); }
});
