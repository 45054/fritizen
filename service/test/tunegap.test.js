// SPDX-License-Identifier: GPL-3.0-or-later
//
// Box safety (docs/fritzbox.md, the rules a client must keep): a channel change is TEARDOWN + SETUP + PLAY; at
// least 1.5 s lie between two tunes; tunes asked for earlier are coalesced and
// the last one wins; a stop replaces a waiting tune. Re-tuning by PLAY on the
// open session exists only behind retuneByPlay (off by default; tested here
// against the fake box only).
'use strict';

const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const { setup, sleep, waitFor, methods } = require('./lib/env.js');

const A = synth.channel({ video: 'h264', v: { width: 1280, height: 720, sar: '1:1', fps: 50 }, gop: 25, seconds: 1 });
const B = synth.channel({ video: 'mpeg2', v: { width: 720, height: 576, interlaced: true, aspect: '16:9', fps: 25 }, gop: 12, seconds: 1,
  pids: { pmt: 0x200, video: 0x201 }, audio: [{ pid: 0x202, type: 0x04, lang: 'deu' }] });
const SOURCES = { default: { data: A.data, bps: 2000000 }, 314: { data: B.data, bps: 2000000 } };
const PIDS_A = [0, 16, 17, 18, 20, 0x100, 0x101, 0x102];
const PIDS_B = [0, 16, 17, 18, 20, 0x200, 0x201, 0x202];

function setupTimes(box) { return box.log().filter(function (r) { return r.method === 'SETUP' || r.method === 'PLAY'; }); }

test('1.5 s between tunes; tunes that come earlier are coalesced, the last one wins', async function () {
  const env = await setup({ box: { sources: SOURCES } });
  try {
    const a = await env.tune(synth.url(442, PIDS_A));
    assert.equal(a.status, 200);
    const tB = env.tune(synth.url(330, PIDS_A));
    await sleep(40);
    const tC = env.tune(synth.url(338, PIDS_A));
    await sleep(40);
    const tD = env.tune(synth.url(314, PIDS_B));
    const res = await Promise.all([tB, tC, tD]);
    assert.equal(res[0].status, 409);
    assert.equal(res[0].json.error.code, 'SUPERSEDED');
    assert.equal(res[1].status, 409);
    assert.equal(res[2].status, 200, res[2].text);
    assert.equal(res[2].json.tuneId, 4);
    assert.ok(res[2].json.timing.gapWaitMs > 1000, JSON.stringify(res[2].json.timing));
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'TEARDOWN', 'SETUP', 'PLAY']);
    const sp = setupTimes(env.box);
    assert.ok(/freq=314/.test(sp[2].uri), 'the last tune went to the box');
    const gap = sp[2].t - sp[1].t;
    assert.ok(gap >= 1490, 'PLAY of A to SETUP of D: ' + gap + ' ms');
    await waitFor(function () { return env.svc.facts && env.svc.facts.video; }, 3000, 'facts of D');
    assert.equal(env.svc.facts.video.codec, 'mpeg2video');
    assert.equal(env.svc.facts.tuneId, 4);
  } finally { await env.close(); }
});

test('a burst of ten tunes in 300 ms reaches the box as one channel change', async function () {
  const env = await setup({ box: { sources: SOURCES } });
  try {
    await env.tune(synth.url(442, PIDS_A));
    const all = [];
    for (let i = 0; i < 10; i++) { all.push(env.tune(synth.url(300 + i * 8, PIDS_A))); await sleep(30); }
    const res = await Promise.all(all);
    assert.equal(res.filter(function (r) { return r.status === 409; }).length, 9);
    assert.equal(res[9].status, 200);
    assert.equal(env.box.log('SETUP').length, 2);
    assert.equal(env.box.log('TEARDOWN').length, 1);
  } finally { await env.close(); }
});

test('a stop replaces a tune that waits for its slot; nothing more goes to the box', async function () {
  const env = await setup({ box: { sources: SOURCES } });
  try {
    await env.tune(synth.url(442, PIDS_A));
    const tB = env.tune(synth.url(314, PIDS_B));
    await sleep(100);
    const st = await env.stop('user left');
    const b = await tB;
    assert.equal(b.status, 409);
    assert.equal(st.status, 200);
    await sleep(1700);
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'TEARDOWN']);
    assert.equal(env.svc.phase, 'idle');
  } finally { await env.close(); }
});

test('the gap also holds after a stop: stop then tune waits for 1.5 s since the last tune', async function () {
  const env = await setup({ box: { sources: SOURCES } });
  try {
    await env.tune(synth.url(442, PIDS_A));
    await env.stop();
    const t0 = Date.now();
    const r = await env.tune(synth.url(314, PIDS_B));
    assert.equal(r.status, 200);
    const sp = setupTimes(env.box);
    assert.ok(sp[2].t - sp[1].t >= 1490, (sp[2].t - sp[1].t) + ' ms');
    assert.ok(Date.now() - t0 >= 1300);
  } finally { await env.close(); }
});

test('minTuneGapMs below 1500 is raised to 1500', async function () {
  const env = await setup({ box: { sources: SOURCES }, svc: { minTuneGapMs: 200 } });
  try { assert.equal(env.svc.opt.minTuneGapMs, 1500); } finally { await env.close(); }
});

test('re-tune by PLAY is off by default and on only behind retuneByPlay (fake box)', async function () {
  const env = await setup({ box: { sources: SOURCES }, svc: { retuneByPlay: true } });
  try {
    await env.tune(synth.url(442, PIDS_A));
    const rd = env.reader('/av.ts?tune=1');
    await waitFor(function () { return rd.bytes().length > 50000; }, 3000, 'A bytes');
    const b = await env.tune(synth.url(314, PIDS_B));
    assert.equal(b.status, 200, b.text);
    assert.equal(b.json.timing.method, 'PLAY on the open session');
    assert.equal(b.json.sessionId, '500');
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'PLAY']);
    assert.ok(/^rtsp:\/\/192\.168\.178\.1:554\/stream=1\?.*freq=314/.test(env.box.log('PLAY')[1].uri), env.box.log('PLAY')[1].uri);
    await rd.done;
    assert.equal(rd.ended, true, 'the reader of the old channel is ended');
    const rd2 = env.reader('/av.ts?tune=2');
    await waitFor(function () { return rd2.bytes().length > 20000; }, 3000, 'B bytes');
    const out = rd2.bytes();
    assert.equal(out[1] & 0x1f, 0);
    assert.equal(((out[189] & 0x1f) << 8) | out[190], 0x200);
    const pc = synth.pidCounts(out);
    assert.equal(pc[0x101], undefined, 'no packets of the old channel');
    await waitFor(function () { return env.svc.facts && env.svc.facts.tuneId === 2; }, 3000, 'facts of B');
    assert.equal(env.svc.facts.video.codec, 'mpeg2video');
    const st = await env.stop();
    assert.equal(st.json.teardown.result, 200);
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'PLAY', 'TEARDOWN']);
  } finally { await env.close(); }
});
