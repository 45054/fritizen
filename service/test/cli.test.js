// SPDX-License-Identifier: GPL-3.0-or-later
//
// The PC tool against the fake box: one tune, the stream written to a file,
// statistics, and TEARDOWN at the end of --seconds and on Ctrl-C (SIGINT).
'use strict';

const path = require('path');
const fs = require('fs');
const childProcess = require('child_process');
const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const { FakeBox } = require('./lib/fakebox.js');
const { waitFor, methods, tmpDir } = require('./lib/env.js');
const { parseM3u } = require('../cli.js');

const HD = synth.channel({ video: 'h264', v: { width: 1280, height: 720, sar: '1:1', fps: 50 }, gop: 25, seconds: 1 });
const URL = synth.url(442, [0, 16, 17, 18, 20, 0x100, 0x101, 0x102]);
const CLI = path.join(__dirname, '..', 'cli.js');

function run(args) {
  const c = childProcess.spawn(process.execPath, [CLI].concat(args), { stdio: ['ignore', 'pipe', 'pipe'] });
  c.out = '';
  c.stdout.on('data', function (d) { c.out += d; });
  c.stderr.on('data', function (d) { c.out += d; });
  c.exited = new Promise(function (r) { c.on('exit', function (code, sig) { r({ code: code, sig: sig }); }); });
  return c;
}

function summary(out) {
  const l = out.split('\n').filter(function (x) { return x.indexOf('SUMMARY ') === 0; })[0];
  return l ? JSON.parse(l.slice(8)) : null;
}

test('CLI: --seconds, --out: a TS file that starts at PAT, PMT and the keyframe; TEARDOWN 200; summary', async function () {
  const box = await new FakeBox({ sources: { default: { data: HD.data, bps: 2000000 } } }).start();
  const dir = tmpDir();
  try {
    const out = path.join(dir, 'a.ts');
    const c = run(['--url', URL, '--connect', '127.0.0.1:' + box.port, '--state-dir', dir, '--listen', '127.0.0.1:0', '--seconds', '2', '--out', out, '--stats-every', '1']);
    const ex = await c.exited;
    assert.equal(ex.code, 0, c.out);
    assert.ok(/TEARDOWN -> 200/.test(c.out), c.out);
    const s = summary(c.out);
    assert.equal(s.teardown.result, 200);
    assert.equal(s.facts.video.width, 1280);
    assert.ok(s.session.rtp.packets > 100);
    assert.equal(typeof s.cpu.streamingMs.user, 'number');
    assert.equal(typeof s.memory.end.rssMB, 'number');
    assert.ok(/rtp \d+ pkts, lost 0/.test(c.out), 'stats lines');
    const b = fs.readFileSync(out);
    assert.ok(b.length > 100000, b.length + ' bytes');
    assert.equal(b.length % 188, 0);
    assert.equal(b[1] & 0x1f, 0);
    assert.equal(((b[189] & 0x1f) << 8) | b[190], 0x100);
    assert.equal(((b[377] & 0x1f) << 8) | b[378], 0x101);
    assert.deepEqual(methods(box), ['SETUP', 'PLAY', 'TEARDOWN']);
  } finally { await box.close(); }
});

test('CLI: Ctrl-C (SIGINT) ends with TEARDOWN', async function () {
  const box = await new FakeBox({ sources: { default: { data: HD.data, bps: 2000000 } } }).start();
  const dir = tmpDir();
  try {
    const c = run(['--url', URL, '--connect', '127.0.0.1:' + box.port, '--state-dir', dir, '--listen', '127.0.0.1:0', '--seconds', '60', '--stats-every', '0']);
    await waitFor(function () { return /state playing/.test(c.out); }, 5000, 'playing');
    c.kill('SIGINT');
    const ex = await c.exited;
    assert.equal(ex.code, 0, c.out);
    assert.ok(/finishing: signal SIGINT/.test(c.out), c.out);
    assert.equal(summary(c.out).teardown.result, 200);
    assert.deepEqual(methods(box), ['SETUP', 'PLAY', 'TEARDOWN']);
    assert.equal(box.openSessions().length, 0);
  } finally { await box.close(); }
});

test('CLI: bad arguments exit 2 and tune nothing; M3U parsing', async function () {
  const c = run(['--url', 'rtsp://fritz.box/?freq=1', '--seconds', '9999']);
  assert.equal((await c.exited).code, 2);
  const d = run(['--box', 'fritz.box', '--describe']);
  assert.equal((await d.exited).code, 2);
  const m = parseM3u('#EXTM3U\n#EXTINF:0,Das Erste HD\nrtsp://192.168.178.1:554/?avm=1&freq=330&pids=0,16\n#EXTINF:0,arte HD\r\nrtsp://192.168.178.1:554/?avm=1&freq=330&pids=0,17\r\n');
  assert.deepEqual(m.map(function (x) { return x.name; }), ['Das Erste HD', 'arte HD']);
  assert.equal(m[1].url, 'rtsp://192.168.178.1:554/?avm=1&freq=330&pids=0,17');
});
