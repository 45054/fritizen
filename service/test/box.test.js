// SPDX-License-Identifier: GPL-3.0-or-later
//
// The box address set at run time (POST /box): an IPv4 literal in a private
// range. A change ends everything of the old box first (a waiting tune is
// superseded, the open session gets its TEARDOWN at the old address), then
// tears down the sessions kept for the new address, and only then answers.
// Tunes are checked against the address in use; tunes that come during a
// change wait for it; the 1.5 s between tunes hold across the change; the
// address is not persisted. Every address reaches the fake box through the
// connect option, so the request lines tell the addresses apart.
'use strict';

const path = require('path');
const fs = require('fs');
const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const { FakeBox } = require('./lib/fakebox.js');
const { RtspConn } = require('../lib/rtsp.js');
const { setup, sleep, waitFor, methods, events, request, tmpDir } = require('./lib/env.js');

const HD = synth.channel({ video: 'h264', v: { width: 1280, height: 720, sar: '1:1', fps: 50 }, gop: 25, seconds: 1 });
const SRC = { data: HD.data, bps: 2000000 };
const PIDS = [0, 16, 17, 18, 20, 0x100, 0x101, 0x102];
const OLD = '192.168.178.1';
const NEW = '192.168.0.1';

function setBox(env, box) { return request(env.port, 'POST', '/box', { box: box }); }

function changeLines(env) { return env.svc.logRing.lines.filter(function (l) { return /box address changed: /.test(l); }); }

// A direct service call (no HTTP) as a promise, for requests that must come in a known order.
function call(fn) { return new Promise(function (resolve) { fn(resolve); }); }

test('POST /box: a bad body is BAD_REQUEST, an address that is not a private IPv4 literal BAD_BOX; nothing changes', async function () {
  const env = await setup({ box: { sources: { default: SRC } } });
  try {
    for (const body of [{}, { box: 42 }, { box: null }, { box: ['192.168.0.1'] }, 'nope', '[1]']) {
      const r = await request(env.port, 'POST', '/box', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.error.code, 'BAD_REQUEST', JSON.stringify(body));
    }
    const bad = {
      'fritz.box': /is not an IPv4 literal/,
      '192.168.0.01': /is not an IPv4 literal/,
      'fe80::1': /is not an IPv4 literal/,
      '::ffff:192.168.0.1': /is not an IPv4 literal/,
      '192.168.0.1:554': /is not an IPv4 literal/,
      '': /is not an IPv4 literal/,
      '127.0.0.1': /is not in a private range/,
      '0.0.0.0': /is not in a private range/,
      '8.8.8.8': /is not in a private range/,
      '172.32.0.1': /is not in a private range/
    };
    for (const k of Object.keys(bad)) {
      const r = await setBox(env, k);
      assert.equal(r.status, 400, k);
      assert.equal(r.json.ok, false);
      assert.equal(r.json.error.code, 'BAD_BOX', k);
      assert.ok(bad[k].test(r.json.error.detail), r.json.error.detail);
    }
    assert.equal((await env.get('/box')).status, 405);
    assert.equal(env.svc.box.host, OLD);
    assert.equal((await env.get('/ping')).json.box, OLD);
    assert.equal(changeLines(env).length, 0);
    assert.equal(env.eventsOf('state').length, 0);
    assert.equal(env.box.log().length, 0, 'the box saw requests');
  } finally { await env.close(); }
});

test('POST /box while idle: changed; /ping, /status and hello report the new address; tunes go there; not persisted', async function () {
  const env = await setup({ box: { sources: { default: SRC } } });
  let env2 = null;
  try {
    assert.equal((await env.get('/ping')).json.box, OLD);
    const r = await setBox(env, NEW);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { ok: true, box: NEW, changed: true });
    assert.equal(env.box.log().length, 0, 'nothing to end and nothing to clean up');
    assert.equal((await env.get('/ping')).json.box, NEW);
    assert.equal((await env.get('/status')).json.box, NEW);
    const ev = events(env.port);
    await waitFor(function () { return ev.events.length >= 1; }, 2000, 'hello');
    ev.close();
    assert.equal(ev.events[0].type, 'hello');
    assert.equal(ev.events[0].box, NEW);
    const lines = changeLines(env);
    assert.equal(lines.length, 1);
    assert.ok(/192\.168\.178\.1 -> 192\.168\.0\.1$/.test(lines[0]), lines[0]);
    const old = await env.tune(synth.url(442, PIDS));
    assert.equal(old.status, 400);
    assert.equal(old.json.error.code, 'BAD_TARGET');
    assert.ok(/is not the box \(192\.168\.0\.1\)/.test(old.json.error.detail), old.json.error.detail);
    assert.equal(env.box.log().length, 0);
    const t = await env.tune(synth.url(442, PIDS, NEW));
    assert.equal(t.status, 200, t.text);
    assert.equal(t.json.url, synth.url(442, PIDS, NEW));
    assert.equal(env.box.log('SETUP')[0].uri, synth.url(442, PIDS, NEW));
    assert.equal(env.box.log('PLAY')[0].uri, 'rtsp://192.168.0.1:554/stream=1');
    assert.deepEqual(env.svc.persist.sessions.map(function (x) { return x.host; }), [NEW]);
    // A service started anew on the same session file has the default address again.
    const file = fs.readFileSync(path.join(env.dir, 'fritizen-relay-sessions.json'), 'utf8');
    assert.ok(file.indexOf('"box"') < 0, file);
    env2 = await setup({ noBox: true, connect: { host: '127.0.0.1', port: env.box.port }, stateDir: env.dir });
    assert.equal((await env2.get('/ping')).json.box, OLD);
    await sleep(100);
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY'], 'the session at the other address is left alone');
  } finally {
    await env.close();
    if (env2) await env2.close();
  }
});

test('POST /box with the address in use: changed false, the open session stays', async function () {
  const env = await setup({ box: { sources: { default: SRC } } });
  try {
    const a = await env.tune(synth.url(442, PIDS));
    assert.equal(a.status, 200);
    const rd = env.reader('/av.ts?tune=1');
    await waitFor(function () { return rd.bytes().length > 20000; }, 3000, 'bytes');
    const r = await setBox(env, OLD);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { ok: true, box: OLD, changed: false });
    await sleep(200);
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY']);
    assert.deepEqual(env.box.openSessions(), ['500']);
    assert.equal(env.svc.phase, 'playing');
    assert.equal(rd.ended, false, 'the reader still reads');
    assert.equal(changeLines(env).length, 0);
    rd.close();
  } finally { await env.close(); }
});

test('POST /box with an open session: TEARDOWN at the old address before the answer, then the new one; the 1.5 s hold', async function () {
  const env = await setup({ box: { sources: { default: SRC } } });
  try {
    const a = await env.tune(synth.url(442, PIDS));
    assert.equal(a.status, 200);
    const rd = env.reader('/av.ts?tune=1');
    await waitFor(function () { return rd.bytes().length > 20000; }, 3000, 'bytes');
    const r = await setBox(env, NEW);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { ok: true, box: NEW, changed: true });
    // At the answer the session at the old address has ended.
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'TEARDOWN']);
    const td = env.box.log('TEARDOWN')[0];
    assert.equal(td.uri, 'rtsp://192.168.178.1:554/stream=1');
    assert.equal(td.session, '500');
    assert.deepEqual(env.box.openSessions(), []);
    assert.equal(env.svc.persist.sessions.length, 0);
    assert.equal(env.svc.lastTeardown.result, 200);
    assert.equal(env.svc.lastTeardown.reason, 'box address changed');
    assert.equal(env.svc.phase, 'idle');
    assert.equal(env.svc.phaseReason, 'box address changed');
    assert.equal(env.eventsOf('state').slice(-1)[0].reason, 'box address changed');
    await rd.done;
    assert.equal(rd.ended, true, 'the reader at the old box is ended');
    const old = await env.tune(synth.url(442, PIDS));
    assert.equal(old.status, 400);
    assert.equal(old.json.error.code, 'BAD_TARGET');
    const b = await env.tune(synth.url(442, PIDS, NEW));
    assert.equal(b.status, 200, b.text);
    assert.ok(b.json.timing.gapWaitMs > 500, JSON.stringify(b.json.timing));
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'TEARDOWN', 'SETUP', 'PLAY']);
    const log = env.box.log();
    assert.equal(log[3].uri, synth.url(442, PIDS, NEW));
    assert.equal(log[4].uri, 'rtsp://192.168.0.1:554/stream=2');
    assert.ok(log[3].t - log[1].t >= 1490, 'PLAY at the old address to SETUP at the new one: ' + (log[3].t - log[1].t) + ' ms');
    assert.equal(changeLines(env).length, 1);
  } finally { await env.close(); }
});

test('POST /box replaces a tune that waits for its slot, as a stop does; nothing more goes to the box', async function () {
  const env = await setup({ box: { sources: { default: SRC } } });
  try {
    await env.tune(synth.url(442, PIDS));
    const tB = env.tune(synth.url(330, PIDS));
    await sleep(100);
    const r = await setBox(env, NEW);
    const b = await tB;
    assert.equal(b.status, 409);
    assert.equal(b.json.error.code, 'SUPERSEDED');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.changed, true);
    await sleep(1600);
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'TEARDOWN']);
    assert.equal(env.svc.phase, 'idle');
  } finally { await env.close(); }
});

test('requests that come while the address changes wait, then a tune is checked against the new address; the last tune wins', async function () {
  const env = await setup({ box: { sources: { default: SRC } } });
  try {
    const a = await env.tune(synth.url(442, PIDS));
    assert.equal(a.status, 200);
    const svc = env.svc;
    const order = [];
    function track(name, fn) { return call(function (cb) { fn(function (r) { order.push(name); cb(r); }); }); }
    const pBox = track('box', function (cb) { svc.setBox(NEW, cb); });
    assert.ok(svc.boxChange, 'the change runs (TEARDOWN on the wire)');
    // These come while the TEARDOWN at the old address is on the wire.
    const pOld = track('old', function (cb) { svc.tune({ url: synth.url(330, PIDS) }, cb); });
    const pFirst = track('first', function (cb) { svc.tune({ url: synth.url(330, PIDS, NEW) }, cb); });
    const pSame = track('same', function (cb) { svc.setBox(NEW, cb); });
    const pLast = track('last', function (cb) { svc.tune({ url: synth.url(314, PIDS, NEW) }, cb); });
    const res = await Promise.all([pBox, pOld, pFirst, pSame, pLast]);
    assert.deepEqual(res[0], { ok: true, box: NEW, changed: true });
    assert.equal(res[1].status, 400);
    assert.equal(res[1].error.code, 'BAD_TARGET');
    assert.equal(res[2].status, 409);
    assert.equal(res[2].error.code, 'SUPERSEDED');
    assert.deepEqual(res[3], { ok: true, box: NEW, changed: false });
    assert.equal(res[4].ok, true, JSON.stringify(res[4]));
    assert.deepEqual(order, ['box', 'old', 'same', 'first', 'last']);
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'TEARDOWN', 'SETUP', 'PLAY'], 'one SETUP at the new address');
    const log = env.box.log();
    assert.equal(log[2].uri, 'rtsp://192.168.178.1:554/stream=1');
    assert.equal(log[3].uri, synth.url(314, PIDS, NEW));
    assert.ok(log[3].t - log[1].t >= 1490, (log[3].t - log[1].t) + ' ms');
  } finally { await env.close(); }
});

test('sessions kept for the new address are torn down before the answer and before a tune there; others are left alone', async function () {
  const box = await new FakeBox({ sources: { default: SRC } }).start();
  const dir = tmpDir();
  try {
    // A session at the new address that an earlier run left open (here set up by hand).
    const c = new RtspConn('127.0.0.1', box.port);
    await new Promise(function (resolve, reject) { c.connect(2000, function (e) { if (e) reject(e); else resolve(); }); });
    const r0 = await new Promise(function (resolve, reject) {
      c.request('SETUP', synth.url(442, PIDS, NEW), { Transport: 'RTP/AVP;unicast;client_port=40000-40001' }, 2000,
        function (e, r) { if (e) reject(e); else resolve(r); });
    });
    c.destroy();
    assert.equal(r0.code, 200);
    assert.deepEqual(box.openSessions(), ['500']);
    fs.writeFileSync(path.join(dir, 'fritizen-relay-sessions.json'), JSON.stringify({ v: 1, lastTuneAt: Date.now() - 100000, sessions: [
      { host: NEW, port: 554, session: '500', streamId: '1', t: Date.now() - 2000 },
      { host: '10.1.1.1', port: 554, session: '500', streamId: '3', t: Date.now() - 2000 }
    ] }));
    const env = await setup({ noBox: true, connect: { host: '127.0.0.1', port: box.port }, stateDir: dir });
    try {
      await sleep(150);
      assert.deepEqual(methods(box), ['SETUP'], 'entries of other addresses are left alone at start');
      assert.equal(env.svc.status().staleSessions.length, 0);
      const svc = env.svc;
      let atAnswer = null;
      const pBox = call(function (cb) {
        svc.setBox(NEW, function (r) {
          atAnswer = { methods: methods(box), open: box.openSessions(), kept: svc.persist.sessions.map(function (x) { return x.host + ' ' + x.session; }) };
          cb(r);
        });
      });
      assert.ok(svc.boxChange, 'the change runs (stale TEARDOWN on the wire)');
      // Two tunes while the stale TEARDOWN is on the wire. The 1.5 s have long passed, and still
      // only the last one goes to the box once the change is done.
      const pFirst = call(function (cb) { svc.tune({ url: synth.url(330, PIDS, NEW) }, cb); });
      const pLast = call(function (cb) { svc.tune({ url: synth.url(442, PIDS, NEW) }, cb); });
      const r = await pBox;
      assert.deepEqual(r, { ok: true, box: NEW, changed: true });
      assert.deepEqual(atAnswer.methods, ['SETUP', 'TEARDOWN']);
      assert.deepEqual(atAnswer.open, []);
      // The entry of the third address (same session id) stays.
      assert.deepEqual(atAnswer.kept, ['10.1.1.1 500']);
      const td = box.log('TEARDOWN')[0];
      assert.equal(td.uri, 'rtsp://192.168.0.1:554/stream=1');
      assert.equal(td.session, '500');
      const st = svc.status().staleSessions;
      assert.equal(st.length, 1);
      assert.equal(st[0].host, NEW);
      assert.equal(st[0].result, 200);
      const first = await pFirst;
      assert.equal(first.status, 409);
      assert.equal(first.error.code, 'SUPERSEDED');
      const last = await pLast;
      assert.equal(last.ok, true, JSON.stringify(last));
      assert.deepEqual(methods(box), ['SETUP', 'TEARDOWN', 'SETUP', 'PLAY']);
      assert.equal(box.log('SETUP')[1].uri, synth.url(442, PIDS, NEW));
    } finally { await env.close(); }
  } finally { await box.close(); }
});

test('the service ends: POST /box answers 503 SHUTTING_DOWN; a change caught by the shutdown does not switch', async function () {
  const env = await setup({ box: { sources: { default: SRC } } });
  try {
    await env.tune(synth.url(442, PIDS));
    const p = call(function (cb) { env.svc.setBox(NEW, cb); });
    env.svc.shutdown('test');
    const r = await p;
    assert.equal(r.status, 503);
    assert.equal(r.error.code, 'SHUTTING_DOWN');
    assert.equal(env.svc.box.host, OLD);
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'TEARDOWN']);
    const r2 = await call(function (cb) { env.svc.setBox('10.0.0.1', cb); });
    assert.equal(r2.status, 503);
    assert.equal(r2.error.code, 'SHUTTING_DOWN');
  } finally { await env.close(); }
});
