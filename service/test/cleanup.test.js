// SPDX-License-Identifier: GPL-3.0-or-later
//
// Self clean-up: a session left by a crashed run is torn down at the next
// start (before any new tune, and the 1.5 s gap still holds); the session
// ends when the reader has been gone a few seconds, when no reader came, and
// when the page has been silent for a while.
'use strict';

const path = require('path');
const fs = require('fs');
const childProcess = require('child_process');
const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const { FakeBox } = require('./lib/fakebox.js');
const { setup, sleep, waitFor, methods, tmpDir, request } = require('./lib/env.js');

const HD = synth.channel({ video: 'h264', v: { width: 1280, height: 720, sar: '1:1', fps: 50 }, gop: 25, seconds: 1 });
const SRC = { data: HD.data, bps: 2000000 };
const URL = synth.url(442, [0, 16, 17, 18, 20, 0x100, 0x101, 0x102]);
const CLI = path.join(__dirname, '..', 'cli.js');

test('a run killed with SIGKILL leaves its session; the next start tears it down before it tunes', async function () {
  const box = await new FakeBox({ sources: { default: SRC } }).start();
  const dir = tmpDir();
  let child = null;
  try {
    child = childProcess.spawn(process.execPath, [CLI, '--url', URL, '--connect', '127.0.0.1:' + box.port, '--state-dir', dir,
      '--listen', '127.0.0.1:0', '--seconds', '60', '--stats-every', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', function (d) { out += d; });
    child.stderr.on('data', function (d) { out += d; });
    await waitFor(function () { return /tuned: session 500/.test(out); }, 5000, 'the CLI tune');
    child.kill('SIGKILL');
    await new Promise(function (r) { child.on('exit', r); });
    child = null;
    assert.deepEqual(box.openSessions(), ['500'], 'the killed run left its session open');
    const file = JSON.parse(fs.readFileSync(path.join(dir, 'fritizen-relay-sessions.json'), 'utf8'));
    assert.equal(file.sessions[0].session, '500');
    assert.equal(file.sessions[0].streamId, '1');
    const env = await setup({ box: null, noBox: true, connect: { host: '127.0.0.1', port: box.port }, stateDir: dir });
    try {
      const r = await env.tune(URL);   // sent at once; waits for the clean-up and for the 1.5 s since the killed run's PLAY
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(methods(box), ['SETUP', 'PLAY', 'TEARDOWN', 'SETUP', 'PLAY']);
      const log = box.log();
      assert.equal(log[2].session, '500');
      assert.ok(log[3].t - log[1].t >= 1490, 'gap across the restart: ' + (log[3].t - log[1].t) + ' ms');
      const st = env.svc.status();
      assert.equal(st.staleSessions.length, 1);
      assert.equal(st.staleSessions[0].result, 200);
      assert.deepEqual(box.openSessions(), ['501']);
    } finally { await env.close(); }
    assert.equal(box.openSessions().length, 0);
  } finally {
    if (child) child.kill('SIGKILL');
    await box.close();
  }
});

test('a slow write of the state file does not shorten the gap between tunes, nor the time kept for a restart', async function () {
  const dir = tmpDir();
  const env = await setup({ box: { sources: { default: SRC } }, stateDir: dir });
  try {
    const persist = env.svc.persist;
    const write = persist._write;
    persist._write = function () {
      write.call(persist);
      const end = Date.now() + 100;
      while (Date.now() < end) { /* a slow disk */ }
    };
    assert.equal((await env.tune(URL)).status, 200);
    const file = JSON.parse(fs.readFileSync(path.join(dir, 'fritizen-relay-sessions.json'), 'utf8'));
    const play = env.box.log()[1];
    assert.equal(play.method, 'PLAY');
    assert.ok(play.t - file.lastTuneAt < 50, 'time kept ' + (play.t - file.lastTuneAt) + ' ms before PLAY');
    assert.equal((await env.tune(URL.replace(/freq=[0-9]+/, 'freq=330'))).status, 200);
    const setups = env.box.log().filter(function (r) { return r.method === 'SETUP'; });
    assert.equal(setups.length, 2);
    assert.ok(setups[1].t - play.t >= 1490, 'PLAY to SETUP: ' + (setups[1].t - play.t) + ' ms');
  } finally { await env.close(); }
});

test('stale entries older than the box session timeout are ignored; other boxes are left alone', async function () {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'fritizen-relay-sessions.json'), JSON.stringify({ v: 1, lastTuneAt: Date.now() - 100000, sessions: [
    { host: '192.168.178.1', port: 554, session: '77', streamId: '3', t: Date.now() - 80000 },
    { host: '192.168.178.9', port: 554, session: '78', streamId: '4', t: Date.now() - 1000 }
  ] }));
  const env = await setup({ box: { sources: { default: SRC } }, stateDir: dir });
  try {
    await sleep(200);
    assert.equal(env.box.log().length, 0);
    assert.equal(env.svc.status().staleSessions.length, 0);
  } finally { await env.close(); }
});

test('reader gone: the session ends a few seconds after the last reader left', async function () {
  const env = await setup({ box: { sources: { default: SRC } }, svc: { readerGoneMs: 600, readerWaitMs: 5000 } });
  try {
    await env.tune(URL);
    const rd = env.reader('/av.ts');
    await waitFor(function () { return rd.bytes().length > 10000; }, 3000, 'bytes');
    await sleep(800);
    assert.equal(env.svc.phase, 'playing', 'still playing while read');
    rd.close();
    const t0 = Date.now();
    await waitFor(function () { return env.svc.phase === 'idle'; }, 3000, 'idle');
    assert.ok(Date.now() - t0 >= 500);
    assert.ok(/reader gone/.test(env.svc.phaseReason), env.svc.phaseReason);
    assert.equal(env.svc.lastTeardown.result, 200);
  } finally { await env.close(); }
});

test('no reader: the session ends when nobody comes for the stream', async function () {
  const env = await setup({ box: { sources: { default: SRC } }, svc: { readerWaitMs: 800 } });
  try {
    await env.tune(URL);
    await waitFor(function () { return env.svc.phase === 'idle'; }, 3000, 'idle');
    assert.ok(/no reader within/.test(env.svc.phaseReason), env.svc.phaseReason);
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'TEARDOWN']);
  } finally { await env.close(); }
});

test('page silent: the session ends when the page has not been heard for a while; pings keep it', async function () {
  const env = await setup({ box: { sources: { default: SRC } }, svc: { pageSilentMs: 800 } });
  try {
    await env.tune(URL);
    for (let i = 0; i < 6; i++) { await sleep(250); await env.get('/ping'); }
    assert.equal(env.svc.phase, 'playing', 'pings keep the session');
    const t0 = Date.now();
    await waitFor(function () { return env.svc.phase === 'idle'; }, 3000, 'idle');
    assert.ok(Date.now() - t0 >= 600);
    assert.ok(/page silent/.test(env.svc.phaseReason), env.svc.phaseReason);
    assert.equal(env.box.log('TEARDOWN').length, 1);
  } finally { await env.close(); }
});

test('quit: POST /quit ends the session, the listeners and calls onQuit (no process.exit)', async function () {
  let quit = null;
  const env = await setup({ box: { sources: { default: SRC } }, svc: { onQuit: function (why) { quit = why; } } });
  try {
    await env.tune(URL);
    const q = await request(env.port, 'POST', '/quit', { reason: 'app closed' });
    assert.equal(q.status, 200);
    await waitFor(function () { return quit !== null; }, 3000, 'onQuit');
    assert.equal(quit, 'page: app closed');
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'TEARDOWN']);
  } finally { await env.close(); }
});
