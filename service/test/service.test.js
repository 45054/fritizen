// SPDX-License-Identifier: GPL-3.0-or-later
//
// The service against the fake box over its HTTP interface: tune, serve,
// stop with TEARDOWN; keep-alive by OPTIONS with the Session header and never
// GET_PARAMETER; the event stream; stream facts; the late reader; the tables
// stream and the tables-only tune; reuse of an open tune; stale tune ids;
// the Origin check.
'use strict';

const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const { setup, sleep, waitFor, methods, events, request } = require('./lib/env.js');

const HD = synth.channel({ video: 'h264', v: { width: 1280, height: 720, interlaced: false, sar: '1:1', fps: 50, afd: 8 }, gop: 25, seconds: 2, teletext: true, dataPid: true, otherService: true });
const SRC = { data: HD.data, bps: 4000000 };

function pidAt(b, i) { return ((b[i * 188 + 1] & 0x1f) << 8) | b[i * 188 + 2]; }

test('tune, serve, stop: SETUP + PLAY, a stream that starts at PAT, PMT and the keyframe, TEARDOWN 200', async function () {
  const env = await setup({ box: { sources: { 442: SRC } } });
  try {
    const r = await env.tune(synth.url(442));
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.tuneId, 1);
    assert.equal(r.json.sessionId, '500');
    assert.equal(r.json.streamId, '1');
    assert.equal(r.json.timing.method, 'TEARDOWN + SETUP + PLAY');
    const setupReq = env.box.log('SETUP')[0];
    assert.equal(setupReq.uri, synth.url(442));
    const cp = /^RTP\/AVP;unicast;client_port=(\d+)-(\d+)$/.exec(setupReq.transport);
    assert.ok(cp, setupReq.transport);
    assert.equal(+cp[1] % 2, 0, 'RTP port even');
    assert.equal(+cp[2], +cp[1] + 1);
    assert.equal(env.box.log('PLAY')[0].uri, 'rtsp://192.168.178.1:554/stream=1');
    assert.equal(env.box.log('PLAY')[0].session, '500');
    const rd = env.reader('/av.ts?tune=1');
    await waitFor(function () { return rd.bytes().length > 200000; }, 5000, 'AV bytes');
    assert.equal(rd.status, 200);
    assert.equal(rd.headers['content-type'], 'video/mp2t');
    assert.equal(rd.headers['x-fritizen-tune'], '1');
    const b = rd.bytes();
    assert.equal(b.length % 188, 0);
    assert.deepEqual([pidAt(b, 0), pidAt(b, 1), pidAt(b, 2)], [0, 0x100, 0x101]);
    assert.ok(b[2 * 188 + 1] & 0x40, 'keyframe PES start');
    const pc = synth.pidCounts(b);
    for (const p of [16, 17, 18, 20, 0x105, 0x200, 0x201]) assert.equal(pc[p], undefined, 'PID ' + p);
    assert.equal(env.svc.phase, 'playing');
    const f = await env.get('/facts');
    assert.equal(f.json.tuneId, 1);
    const v = f.json.facts.video;
    assert.deepEqual([v.codec, v.width, v.height, v.interlaced, v.fps, v.aspect, v.afd], ['h264', 1280, 720, false, 50, '16:9', 8]);
    assert.deepEqual(v.dar, [16, 9]);
    assert.equal(f.json.facts.mux, '442/dvbc/256qam/6900');
    const st = await env.stop('test');
    assert.equal(st.status, 200);
    assert.equal(st.json.teardown.result, 200);
    await rd.done;
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'TEARDOWN']);
    assert.equal(env.box.log('TEARDOWN')[0].session, '500');
    assert.equal(env.box.log('TEARDOWN')[0].uri, 'rtsp://192.168.178.1:554/stream=1');
    assert.equal(env.box.openSessions().length, 0);
    assert.equal(env.svc.persist.sessions.length, 0, 'session file emptied');
    assert.equal(env.svc.phase, 'idle');
  } finally { await env.close(); }
});

test('keep-alive is OPTIONS with the Session header; GET_PARAMETER is never sent', async function () {
  const env = await setup({ box: { sources: { 442: SRC } }, svc: { keepaliveMs: 1000 } });
  try {
    const r = await env.tune(synth.url(442));
    assert.equal(r.status, 200);
    await sleep(2600);
    const opts = env.box.log('OPTIONS');
    assert.ok(opts.length >= 2, opts.length + ' OPTIONS');
    for (const o of opts) { assert.equal(o.session, '500'); assert.equal(o.uri, 'rtsp://192.168.178.1:554/'); }
    assert.equal(env.svc.status().tune.session.keepalive.ok, opts.length);
    await env.stop();
    assert.equal(env.box.log('GET_PARAMETER').length, 0);
    assert.ok(env.box.log().every(function (x) { return x.ua === 'Fritizen-relay/1.0'; }));
  } finally { await env.close(); }
});

test('a session the box forgot (keep-alive 454) ends with NO_DATA', async function () {
  const env = await setup({ box: { sources: { 442: SRC } }, svc: { keepaliveMs: 1000 } });
  try {
    await env.tune(synth.url(442));
    env.box.forgetSessions();
    await waitFor(function () { return env.svc.phase === 'error'; }, 4000, 'error phase');
    const e = env.eventsOf('error')[0];
    assert.equal(e.code, 'NO_DATA');
    assert.equal(e.fatal, true);
    assert.ok(/454/.test(e.detail), e.detail);
  } finally { await env.close(); }
});

test('event stream: NDJSON hello, state sequence, facts, stats, signal, ticks', async function () {
  const env = await setup({ box: { sources: { 442: SRC } }, svc: { tickMs: 300 } });
  const ev = events(env.port);
  try {
    await waitFor(function () { return ev.events.length >= 1; }, 2000, 'hello');
    assert.equal(ev.status, 200);
    assert.ok(/^application\/x-ndjson/.test(ev.headers['content-type']));
    const hello = ev.events[0];
    assert.equal(hello.type, 'hello');
    assert.equal(hello.service, 'fritizen-relay');
    assert.equal(hello.state.phase, 'idle');
    assert.equal(hello.box, '192.168.178.1');
    await env.tune(synth.url(442));
    await waitFor(function () { return ev.of('signal').length >= 1 && ev.of('stats').length >= 2; }, 4000, 'stats and signal');
    await waitFor(function () { return ev.of('tick').length >= 1; }, 2000, 'tick');
    const phases = ev.of('state').map(function (x) { return x.phase; });
    assert.deepEqual(phases, ['tuning', 'waitPsi', 'waitKeyframe', 'playing']);
    const playing = ev.of('state')[3];
    assert.equal(playing.tuneId, 1);
    assert.equal(playing.reason, 'idr');
    assert.equal(typeof playing.timing.start, 'number');
    const facts = ev.of('facts')[0];
    assert.equal(facts.video.width, 1280);
    const stats = ev.of('stats').slice(-1)[0];
    assert.ok(stats.kbps > 1000, 'kbps ' + stats.kbps);
    assert.equal(stats.rtpLoss, 0);
    assert.equal(stats.ccErrors, 0);
    const sig = ev.of('signal')[0];
    assert.equal(sig.lock, true);
    assert.equal(sig.level, 77);
    assert.equal(sig.quality, 100);
    let seq = 0;
    for (const e of ev.events) { if (e.type === 'tick' || e.type === 'hello') continue; assert.ok(e.seq > seq, 'seq rises'); seq = e.seq; }
    await env.stop('done');
    await waitFor(function () { return ev.of('state').slice(-1)[0].phase === 'idle'; }, 3000, 'idle');
    assert.equal(ev.of('state').slice(-1)[0].reason, 'page: done');
  } finally { ev.close(); await env.close(); }
});

test('the same URL while it plays is reused; a stale tune id gets 410; no session 404; HEAD', async function () {
  const env = await setup({ box: { sources: { 442: SRC } } });
  try {
    const n = await env.get('/av.ts');
    assert.equal(n.status, 404);
    assert.equal(n.json.error.code, 'NO_SESSION');
    const r = await env.tune(synth.url(442));
    await waitFor(function () { return env.svc.phase === 'playing'; }, 3000, 'playing');
    const again = await env.tune(synth.url(442).replace('rtsp://192.168.178.1:554/', 'rtsp://192.168.178.1/'));
    assert.equal(again.status, 200);
    assert.equal(again.json.reused, true);
    assert.equal(again.json.tuneId, r.json.tuneId);
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY']);
    const old = await env.get('/av.ts?tune=7');
    assert.equal(old.status, 410);
    assert.equal(old.json.error.code, 'GONE');
    const head = await request(env.port, 'HEAD', '/av.ts?tune=1');
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-type'], 'video/mp2t');
    const ping = await env.get('/ping');
    assert.equal(ping.json.ok, true);
    assert.equal(ping.json.phase, 'playing');
    assert.equal(ping.json.tuneId, 1);
    const st = await env.get('/status');
    assert.equal(st.json.tune.session.sessionId, '500');
    assert.equal(st.json.config.minTuneGapMs, 1500);
    assert.equal(st.json.config.retuneByPlay, false);
    const nf = await env.get('/nope');
    assert.equal(nf.status, 404);
    assert.equal(nf.json.error.code, 'NOT_FOUND');
  } finally { await env.close(); }
});

test('Origin: file:// pages and requests without Origin are served, web origins get 403', async function () {
  const env = await setup({ box: { sources: { 442: SRC } } });
  try {
    assert.equal((await env.get('/ping', { Origin: 'null' })).status, 200);
    assert.equal((await env.get('/ping', { Origin: 'file://' })).status, 200);
    const bad = await env.get('/ping', { Origin: 'http://example.org' });
    assert.equal(bad.status, 403);
    assert.equal(bad.json.error.code, 'FORBIDDEN_ORIGIN');
    const t = await request(env.port, 'POST', '/tune', { url: synth.url(442) }, { Origin: 'https://evil.example' });
    assert.equal(t.status, 403);
    assert.equal(env.box.log().length, 0);
    const pre = await request(env.port, 'OPTIONS', '/tune', undefined, { Origin: 'null', 'Access-Control-Request-Method': 'POST' });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers['access-control-allow-origin'], 'null');
  } finally { await env.close(); }
});

test('a late reader starts at the latest keyframe with PAT and PMT, not at the start of the ring', async function () {
  const env = await setup({ box: { sources: { 442: { data: HD.data, bps: 2000000 } } } });
  try {
    const r = await env.tune(synth.url(442));
    const first = env.reader('/av.ts?tune=' + r.json.tuneId);
    await sleep(2200);
    const late = env.reader('/av.ts?tune=' + r.json.tuneId);
    await waitFor(function () { return late.bytes().length > 0; }, 2000, 'late bytes');
    await sleep(30);
    const b = late.bytes();
    assert.deepEqual([pidAt(b, 0), pidAt(b, 1), pidAt(b, 2)], [0, 0x100, 0x101]);
    assert.ok(b[2 * 188 + 1] & 0x40);
    // One GOP is 25 frames = 0.5 s here (about 125 kB at 2 Mbit/s); the ring holds more than 500 kB.
    const gop = 0.5 * 2000000 / 8;
    assert.ok(b.length < gop * 1.6, 'late reader got ' + b.length + ' bytes at once');
    assert.ok(first.bytes().length > 400000, 'first reader ' + first.bytes().length);
    const info = env.svc.status().tune.session.output.av;
    assert.equal(info.readers.length, 2);
  } finally { await env.close(); }
});

test('tables stream: only PIDs 0, 16, 17, 18, 20 (beside an AV tune)', async function () {
  const env = await setup({ box: { sources: { 442: SRC } } });
  try {
    await env.tune(synth.url(442));
    const tb = env.reader('/tables.ts');
    await sleep(800);
    const pc = synth.pidCounts(tb.bytes());
    assert.deepEqual(Object.keys(pc).map(Number).sort(function (a, b) { return a - b; }), [0, 16, 17, 18, 20]);
  } finally { await env.close(); }
});

test('tables-only tune: SETUP with pids=0,16,17,18,20, playing at the PAT, no AV stream', async function () {
  const env = await setup({ box: { sources: { 442: SRC } } });
  try {
    const r = await env.tune(synth.url(442), { mode: 'tables' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.mode, 'tables');
    assert.ok(/&pids=0,16,17,18,20$/.test(env.box.log('SETUP')[0].uri), env.box.log('SETUP')[0].uri);
    await waitFor(function () { return env.svc.phase === 'playing'; }, 3000, 'playing');
    assert.equal(env.eventsOf('state').slice(-1)[0].reason, 'pat');
    const av = await env.get('/av.ts');
    assert.equal(av.status, 404);
    const tb = env.reader('/tables.ts?tune=' + r.json.tuneId);
    await sleep(600);
    assert.ok(tb.bytes().length > 0);
    const st = await env.stop();
    assert.equal(st.json.teardown.result, 200);
  } finally { await env.close(); }
});

test('MPEG-2 SD channel: facts with 16:9 display aspect from the sequence header', async function () {
  const sd = synth.channel({ video: 'mpeg2', v: { width: 720, height: 576, interlaced: true, aspect: '16:9', fps: 25, afd: 8 }, gop: 12, seconds: 2,
    audio: [{ pid: 0x102, type: 0x04, lang: 'deu', audioType: 1 }, { pid: 0x103, type: 0x06, lang: 'deu', audioType: 1 }] });
  const env = await setup({ box: { sources: { 330: { data: sd.data, bps: 3000000 } } } });
  try {
    await env.tune(synth.url(330, [0, 16, 17, 18, 20, 0x100, 0x101, 0x102, 0x103]));
    await waitFor(function () { return env.svc.facts; }, 3000, 'facts');
    const v = env.svc.facts.video;
    assert.deepEqual([v.codec, v.width, v.height, v.interlaced, v.fps, v.aspect, v.afd], ['mpeg2video', 720, 576, true, 25, '16:9', 8]);
    assert.deepEqual(v.sar, [64, 45]);
    assert.equal(env.svc.facts.streams[1].audioType, 'clean effects');
  } finally { await env.close(); }
});
