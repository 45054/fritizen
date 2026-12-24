// SPDX-License-Identifier: GPL-3.0-or-later
//
// Detection, named with the engine-interface error codes: a box that does not
// answer or refuses (BOX_UNREACHABLE), all tuners busy (TUNERS_BUSY), no
// signal / no data (NO_DATA: only empty RTP packets with lock 0, no RTP at
// all, no PMT, a stall while playing), scrambled (SCRAMBLED); and the
// keyframe timeout.
'use strict';

const net = require('net');
const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const { setup, sleep, waitFor, methods } = require('./lib/env.js');

const HD = synth.channel({ video: 'h264', v: { width: 1280, height: 720, sar: '1:1', fps: 50 }, gop: 25, seconds: 2 });
const SRC = { data: HD.data, bps: 3000000 };
const URL = synth.url(442, [0, 16, 17, 18, 20, 0x100, 0x101, 0x102]);
const FAST = { noDataMs: 600, emptyMs: 500, psiTimeoutMs: 1000, keyframeTimeoutMs: 1000, stallTeardownMs: 1000, rtspTimeoutMs: 2000 };

function freePort() {
  return new Promise(function (resolve) {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', function () { const p = s.address().port; s.close(function () { resolve(p); }); });
  });
}

test('box does not answer SETUP: BOX_UNREACHABLE after the 2 s response timeout', async function () {
  const env = await setup({ box: { sources: { 442: SRC } }, svc: FAST });
  try {
    env.box.stopAnswering(['SETUP']);
    const t0 = Date.now();
    const r = await env.tune(URL);
    const ms = Date.now() - t0;
    assert.equal(r.status, 502);
    assert.equal(r.json.error.code, 'BOX_UNREACHABLE');
    assert.ok(/SETUP/.test(r.json.error.detail), r.json.error.detail);
    assert.ok(ms >= 1990 && ms < 3500, ms + ' ms');
    await waitFor(function () { return env.svc.phase === 'error'; }, 2000, 'error phase');
    assert.deepEqual(methods(env.box), ['SETUP']);
    assert.equal(env.eventsOf('error')[0].fatal, true);
  } finally { await env.close(); }
});

test('box refuses the connection: BOX_UNREACHABLE at once', async function () {
  const port = await freePort();
  const env = await setup({ noBox: true, connect: { host: '127.0.0.1', port: port }, svc: FAST });
  try {
    const r = await env.tune(URL);
    assert.equal(r.status, 502);
    assert.equal(r.json.error.code, 'BOX_UNREACHABLE');
    assert.ok(/connect/.test(r.json.error.detail), r.json.error.detail);
  } finally { await env.close(); }
});

test('all tuners busy: SETUP 503 is TUNERS_BUSY', async function () {
  const env = await setup({ box: { sources: { 442: 'busy' } }, svc: FAST });
  try {
    const r = await env.tune(URL);
    assert.equal(r.status, 502);
    assert.equal(r.json.error.code, 'TUNERS_BUSY');
    assert.deepEqual(methods(env.box), ['SETUP']);
  } finally { await env.close(); }
});

test('no signal: PLAY 200 with only empty RTP packets and lock 0 is NO_DATA, then TEARDOWN', async function () {
  const env = await setup({ box: { sources: { 442: 'empty' } }, svc: FAST });
  try {
    const r = await env.tune(URL);
    assert.equal(r.status, 200);
    await waitFor(function () { return env.svc.phase === 'error'; }, 3000, 'error phase');
    const e = env.eventsOf('error')[0];
    assert.equal(e.code, 'NO_DATA');
    assert.equal(e.fatal, true);
    assert.ok(/only empty RTP packets/.test(e.detail) && /lock 0/.test(e.detail), e.detail);
    await waitFor(function () { return env.box.log('TEARDOWN').length; }, 3000, 'TEARDOWN');
    const st = env.svc.status();
    assert.equal(st.lastTeardown.result, 200);
    assert.ok(st.state.reason.indexOf('NO_DATA') >= 0, st.state.reason);
    assert.ok(env.svc.history[0].rtp.empty > 10);
  } finally { await env.close(); }
});

test('no RTP at all after PLAY 200 is NO_DATA', async function () {
  const env = await setup({ box: { sources: { 442: 'silent' } }, svc: FAST });
  try {
    await env.tune(URL);
    await waitFor(function () { return env.eventsOf('error').length; }, 3000, 'error');
    const e = env.eventsOf('error')[0];
    assert.equal(e.code, 'NO_DATA');
    assert.ok(/no RTP packets/.test(e.detail), e.detail);
  } finally { await env.close(); }
});

test('no PMT with the requested PIDs is NO_DATA (wrong PIDs in the channel list)', async function () {
  const env = await setup({ box: { sources: { 442: SRC } }, svc: FAST });
  try {
    await env.tune(synth.url(442, [0, 16, 17, 18, 20, 0x300, 0x301]));
    await waitFor(function () { return env.eventsOf('error').length; }, 3000, 'error');
    const e = env.eventsOf('error')[0];
    assert.equal(e.code, 'NO_DATA');
    assert.ok(/no PMT/.test(e.detail), e.detail);
  } finally { await env.close(); }
});

test('a picture on a PID the list entry does not ask for is NO_DATA at once, with the PID named', async function () {
  // the broadcaster moved the video since the box's channel search: the PMT names PID 0x105, the URL asks for 0x101
  const moved = synth.channel({ video: 'h264', v: { width: 1280, height: 720, sar: '1:1', fps: 50 }, gop: 25, seconds: 2, pids: { video: 0x105 } });
  const env = await setup({ box: { sources: { 442: { data: moved.data, bps: 3000000 } } }, svc: FAST });
  try {
    const t0 = Date.now();
    await env.tune(URL);
    await waitFor(function () { return env.eventsOf('error').length; }, 3000, 'error');
    const e = env.eventsOf('error')[0];
    assert.equal(e.code, 'NO_DATA');
    assert.ok(e.fatal);
    assert.ok(/picture of this channel is on PID 261, which its entry in the channel list does not ask for/.test(e.detail), e.detail);
    assert.ok(Date.now() - t0 < 2500, 'before the keyframe timeout would have passed twice');
    assert.ok(env.svc.logRing.lines.some(function (l) { return /the PMT has video on PID 261, which the URL does not ask for/.test(typeof l === "string" ? l : l.line || JSON.stringify(l)); }));
  } finally { await env.close(); }
});

test('a sound on a PID the list entry does not ask for is logged; the picture plays', async function () {
  const moved = synth.channel({ video: 'h264', v: { width: 1280, height: 720, sar: '1:1', fps: 50 }, gop: 25, seconds: 2, audio: [{ pid: 0x109, type: 0x04, lang: 'deu', audioType: 0 }] });
  const env = await setup({ box: { sources: { 442: { data: moved.data, bps: 3000000 } } }, svc: FAST });
  try {
    await env.tune(URL);
    await waitFor(function () { return env.svc.phase === 'playing'; }, 3000, 'playing');
    assert.equal(env.eventsOf('error').length, 0);
    assert.ok(env.svc.logRing.lines.some(function (l) { return /the PMT has audio on PID 265, which the URL does not ask for/.test(typeof l === "string" ? l : l.line || JSON.stringify(l)); }));
  } finally { await env.close(); }
});

test('a stall while playing is a non-fatal NO_DATA; data that comes back resumes', async function () {
  const env = await setup({ box: { sources: { 442: SRC } }, svc: Object.assign({}, FAST, { stallTeardownMs: 5000 }) });
  try {
    await env.tune(URL);
    await waitFor(function () { return env.svc.phase === 'playing'; }, 3000, 'playing');
    env.box.stall();
    await waitFor(function () { return env.eventsOf('error').length; }, 3000, 'stall error');
    const e = env.eventsOf('error')[0];
    assert.equal(e.code, 'NO_DATA');
    assert.equal(e.fatal, false);
    env.box.resume();
    await waitFor(function () { const s = env.eventsOf('state').slice(-1)[0]; return s.reason === 'data resumed'; }, 3000, 'resumed');
    assert.equal(env.svc.phase, 'playing');
    assert.equal(env.box.log('TEARDOWN').length, 0);
  } finally { await env.close(); }
});

test('the box dies while playing: NO_DATA, TEARDOWN tried twice, the session stays in the state file', async function () {
  const env = await setup({ box: { sources: { 442: SRC } }, svc: FAST });
  try {
    await env.tune(URL);
    await waitFor(function () { return env.svc.phase === 'playing'; }, 3000, 'playing');
    env.box.stall();
    env.box.stopAnswering();
    await waitFor(function () { return env.eventsOf('error').some(function (x) { return x.fatal; }); }, 4000, 'fatal error');
    await waitFor(function () { return env.svc.phase === 'error'; }, 7000, 'error phase after TEARDOWN attempts');
    assert.equal(env.box.log('TEARDOWN').length, 2, 'once on the open connection, once on a new one');
    assert.equal(typeof env.svc.lastTeardown.result, 'string');
    assert.ok(/timeout/.test(env.svc.lastTeardown.result), env.svc.lastTeardown.result);
    assert.equal(env.svc.persist.sessions.length, 1, 'kept for the next start');
  } finally { await env.close(); }
});

test('scrambled channel: SCRAMBLED from transport_scrambling_control, then TEARDOWN', async function () {
  const scr = synth.channel({ video: 'h264', v: { width: 1280, height: 720, fps: 50 }, seconds: 1, scrambled: true, ca: true });
  const env = await setup({ box: { sources: { 442: { data: scr.data, bps: 2000000 } } }, svc: FAST });
  try {
    await env.tune(URL);
    await waitFor(function () { return env.eventsOf('error').length; }, 3000, 'error');
    const e = env.eventsOf('error')[0];
    assert.equal(e.code, 'SCRAMBLED');
    assert.equal(e.fatal, true);
    assert.ok(/CA descriptor/.test(e.detail), e.detail);
    await waitFor(function () { return env.box.log('TEARDOWN').length; }, 3000, 'TEARDOWN');
    // the box logs the TEARDOWN when it gets it; the phase follows its answer
    await waitFor(function () { return env.svc.phase === 'error'; }, 3000, 'phase error');
  } finally { await env.close(); }
});

test('no keyframe within the timeout: the stream starts at the next video PES', async function () {
  const nk = synth.channel({ video: 'h264', v: { width: 1280, height: 720, fps: 50 }, seconds: 1, noKeyframes: true });
  const env = await setup({ box: { sources: { 442: { data: nk.data, bps: 2000000 } } }, svc: FAST });
  try {
    await env.tune(URL);
    await waitFor(function () { return env.svc.phase === 'playing'; }, 3000, 'playing');
    assert.equal(env.eventsOf('state').slice(-1)[0].reason, 'timeout');
    assert.equal(env.eventsOf('error').length, 0);
  } finally { await env.close(); }
});
