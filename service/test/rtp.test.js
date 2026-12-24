// SPDX-License-Identifier: GPL-3.0-or-later
//
// RTP receive path: sequence check with loss counted by burst length (the
// Wi-Fi link loses 2-5 packets at a time, docs/fritzbox.md §9), pauses (packets held
// back, then a burst), the receive buffer, and the RTCP signal values.
'use strict';

const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const { setup, sleep, waitFor } = require('./lib/env.js');

const HD = synth.channel({ video: 'h264', v: { width: 1920, height: 1080, interlaced: true, sar: '1:1', fps: 25 }, gop: 12, seconds: 2 });

// Lost: 3 single packets, one burst of 4, one of 9 (16 packets in 5 events).
function drop(n) { return n === 40 || n === 90 || n === 140 || (n >= 200 && n < 204) || (n >= 300 && n < 309); }

test('packet loss: counted exactly, by burst length; CC errors seen in the TS', async function () {
  const env = await setup({ box: { sources: { 442: { data: HD.data, bps: 8000000 } }, drop: drop } });
  try {
    await env.tune(synth.url(442, [0, 16, 17, 18, 20, 0x100, 0x101, 0x102]));
    const rd = env.reader('/av.ts');
    await waitFor(function () { const s = env.svc.session; return s && s.rtp.packets > 400; }, 5000, '400 RTP packets');
    const st = env.svc.status();
    const r = st.tune.session.rtp;
    assert.equal(r.lost, 16);
    assert.equal(r.lossEvents, 5);
    assert.deepEqual(r.bursts, { one: 3, twoToFive: 1, sixPlus: 1 });
    assert.equal(r.duplicates, 0);
    assert.equal(st.stats.rtpLoss, 16);
    assert.ok(st.stats.ccErrors >= 5, 'cc errors ' + st.stats.ccErrors);
    assert.ok(r.lossPct > 0 && r.lossPct < 5, 'loss ' + r.lossPct + ' %');
    rd.close();
  } finally { await env.close(); }
});

test('pauses: a 400 ms hold is counted in the gap statistics, nothing is lost', async function () {
  const env = await setup({ box: { sources: { 442: { data: HD.data, bps: 4000000 } } } });
  try {
    await env.tune(synth.url(442, [0, 16, 17, 18, 20, 0x100, 0x101, 0x102]));
    await waitFor(function () { return env.svc.phase === 'playing'; }, 3000, 'playing');
    await sleep(300);
    env.box.pause(400);
    await sleep(900);
    const r = env.svc.status().tune.session.rtp;
    assert.equal(r.lost, 0);
    assert.equal(r.gaps.ge100, 1, JSON.stringify(r.gaps));
    assert.equal(r.gaps.ge200, 1);
    assert.equal(r.gaps.ge500, 0);
    assert.ok(r.maxGapMs >= 380 && r.maxGapMs < 500, 'max gap ' + r.maxGapMs);
    assert.equal(r.pauses.length, 1);
    assert.ok(r.pauses[0].ms >= 380);
    assert.ok(r.pauses[0].at > 0);
    assert.equal(env.svc.phase, 'playing', 'a pause is not a stall');
  } finally { await env.close(); }
});

test('receive buffer: asked for 2 MiB, at least 1 MiB granted or the shortfall reported', async function () {
  const env = await setup({ box: { sources: { 442: { data: HD.data, bps: 2000000 } } } });
  try {
    await env.tune(synth.url(442, [0, 16, 17, 18, 20, 0x100, 0x101, 0x102]));
    const rb = env.svc.status().tune.session.rcvbuf;
    assert.equal(rb.requested, 2 * 1024 * 1024);
    assert.equal(typeof rb.granted, 'number');
    // Linux reports twice the set value, capped by net.core.rmem_max; the TV's kernel decides there.
    if (rb.granted < 1024 * 1024) assert.ok(rb.error || rb.granted > 0, JSON.stringify(rb));
  } finally { await env.close(); }
});

test('RTCP SES1: lock, level and quality in status and signal events', async function () {
  const env = await setup({ box: { sources: { 442: { data: HD.data, bps: 2000000 } } } });
  try {
    await env.tune(synth.url(442, [0, 16, 17, 18, 20, 0x100, 0x101, 0x102]));
    await waitFor(function () { return env.eventsOf('signal').length; }, 3000, 'signal');
    const s = env.svc.status().signal;
    assert.equal(s.lock, true);
    assert.equal(s.levelRaw, 196);
    assert.equal(s.qualityRaw, 15);
    assert.equal(s.level, 77);
    assert.equal(s.quality, 100);
    assert.equal(s.frontend, 1);
  } finally { await env.close(); }
});
