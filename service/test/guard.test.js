// SPDX-License-Identifier: GPL-3.0-or-later
//
// What the service refuses (the security review before 1.0, docs/security.md): requests
// that are not the page's (Host, Origin, the page's key), answers of a box that would hang
// or fill the process, and values from the session file that are not a session's.
'use strict';

const assert = require('assert').strict;
const fs = require('fs');
const net = require('net');
const path = require('path');
const { test } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const { setup, sleep, waitFor, request, tmpDir } = require('./lib/env.js');
const { Pipeline } = require('../lib/pipeline.js');
const { StreamOut } = require('../lib/output.js');
const { RtspConn } = require('../lib/rtsp.js');
const { StateFile } = require('../lib/statefile.js');
const { LogRing } = require('../lib/util.js');

const SRC = { data: synth.channel({ seconds: 1 }).data, bps: 2000000 };
const KEY = 'k_0123456789abcdefABCDEF-_';
const OTHER = 'another-key-0123456789';

function raw(port, text) {
  return new Promise(function (resolve, reject) {
    const s = net.connect(port, '127.0.0.1');
    let got = '';
    s.on('data', function (d) { got += d.toString('latin1'); });
    s.on('error', reject);
    s.on('close', function () { resolve(got); });
    s.write(text);
    setTimeout(function () { s.destroy(); }, 400);
  });
}

test('Host: only this host\'s names are served (a page that came by a DNS name of its own is not)', async function () {
  const env = await setup({ box: { sources: { 442: SRC } } });
  try {
    for (const h of ['127.0.0.1:' + env.port, 'localhost:' + env.port, '127.0.0.1', 'LOCALHOST']) {
      assert.equal((await env.get('/ping', { Host: h })).status, 200, h);
    }
    for (const h of ['rebind.example:' + env.port, 'example.org', '127.0.0.1.example.org:8791', '192.168.178.20:8791']) {
      const r = await env.get('/log', { Host: h });
      assert.equal(r.status, 403, JSON.stringify(h) + ' -> ' + r.status + ' ' + r.text.slice(0, 80));
      assert.equal(r.json.error.code, 'FORBIDDEN_HOST');
      assert.equal(r.headers['access-control-allow-origin'], undefined);
    }
    const t = await request(env.port, 'POST', '/tune', { url: synth.url(442) }, { Host: 'rebind.example:8791' });
    assert.equal(t.status, 403);
    assert.equal(env.box.log().length, 0, 'nothing went to the box');
    assert.ok(env.svc.logRing.lines.some(function (l) { return /refused a request with Host rebind\.example/.test(l); }));
  } finally { await env.close(); }
});

test('Origin: the answer names the asking origin, never "*"; no Origin, no such header', async function () {
  const env = await setup({});
  try {
    assert.equal((await env.get('/ping', { Origin: 'null' })).headers['access-control-allow-origin'], 'null');
    assert.equal((await env.get('/ping', { Origin: 'file://' })).headers['access-control-allow-origin'], 'file://');
    assert.equal((await env.get('/ping')).headers['access-control-allow-origin'], undefined);
    const bad = await env.get('/ping', { Origin: 'http://example.org' });
    assert.equal(bad.status, 403);
    assert.equal(bad.headers['access-control-allow-origin'], undefined);
  } finally { await env.close(); }
});

test('key "claim": nothing without a key; the first key is the key; another one is refused', async function () {
  const env = await setup({ box: { sources: { 442: SRC } }, svc: { key: 'claim' } });
  try {
    // no key, or something that is not one: refused, and it does not become the key
    for (const p of ['/ping', '/status', '/log', '/events', '/av.ts', '/facts', '/ping?k=', '/ping?k=short', '/ping?k=' + 'x'.repeat(65), '/ping?k=has%20space%20in%20it%20xx']) {
      const r = await env.get(p);
      assert.equal(r.status, 403, p);
      assert.equal(r.json.error.code, 'FORBIDDEN_KEY', p);
    }
    assert.equal((await request(env.port, 'POST', '/tune', { url: synth.url(442) })).status, 403);
    assert.equal((await request(env.port, 'POST', '/quit', {})).status, 403);
    assert.equal(env.box.log().length, 0);
    assert.equal(env.svc.key, null);
    // a preflight carries no key and says nothing
    assert.equal((await request(env.port, 'OPTIONS', '/tune', undefined, { Origin: 'null', 'Access-Control-Request-Method': 'POST' })).status, 204);
    // the page's first request
    assert.equal((await env.get('/ping?k=' + KEY, { Origin: 'null' })).status, 200);
    assert.equal(env.svc.key, KEY);
    // someone else
    const o = await env.get('/status?k=' + OTHER, { Origin: 'null' });
    assert.equal(o.status, 403);
    assert.equal(o.json.error.code, 'FORBIDDEN_KEY');
    assert.equal((await env.get('/log')).status, 403);
    assert.equal(env.svc.key, KEY, 'the key stays');
    // the page goes on: control, events, the stream
    const t = await request(env.port, 'POST', '/tune?k=' + KEY, { url: synth.url(442) });
    assert.equal(t.status, 200);
    assert.equal((await env.get('/av.ts?tune=' + t.json.tuneId)).status, 403);
    const rd = env.reader('/av.ts?tune=' + t.json.tuneId + '&k=' + KEY);
    await waitFor(function () { return rd.bytes().length > 0; }, 3000, 'stream bytes with the key');
    rd.close();
    // the key is in no log line and in no status
    assert.ok(!JSON.stringify(env.svc.logRing.lines).includes(KEY));
    assert.ok(!(await env.get('/status?k=' + KEY)).text.includes(KEY));
    assert.ok(env.svc.logRing.lines.some(function (l) { return /refused a request without the page's key/.test(l); }));
  } finally { await env.close(); }
});

test('key: a fixed key is the key from the start; without the option there is none', async function () {
  const a = await setup({ svc: { key: KEY } });
  try {
    assert.equal((await a.get('/ping?k=' + OTHER)).status, 403);
    assert.equal((await a.get('/ping?k=' + KEY)).status, 200);
  } finally { await a.close(); }
  const b = await setup({});
  try {
    assert.equal((await b.get('/ping')).status, 200);
    assert.equal((await b.get('/ping?k=' + OTHER)).status, 200);
    assert.equal(b.svc.key, null);
  } finally { await b.close(); }
});

test('refused requests are counted; five a minute are logged, then one line says so', async function () {
  const env = await setup({});
  try {
    for (let i = 0; i < 12; i++) await env.get('/ping', { Origin: 'http://example.org' });
    const lines = env.svc.logRing.lines.filter(function (l) { return / refused /.test(l); });
    assert.equal(lines.length, 6);
    assert.match(lines[5], /refused more \(not logged for a minute; 6 in all\)/);
    assert.equal(env.svc.refusedTotal, 12);
  } finally { await env.close(); }
});

test('HEAD /events answers and takes no place; a request queued behind a stream ends its connection', async function () {
  const env = await setup({ box: { sources: { 442: SRC } } });
  try {
    for (let i = 0; i < 6; i++) assert.equal((await request(env.port, 'HEAD', '/events')).status, 200);
    assert.equal(env.svc.eventClients.length, 0);
    const t = await env.tune(synth.url(442));
    assert.equal(t.status, 200);
    // two requests on one connection: the second response has no socket while the first runs
    await raw(env.port, 'GET /events HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\nGET /av.ts HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
    await sleep(50);
    assert.equal(env.svc.session.av.readers.length, 0, 'no reader was registered for it');
    assert.equal(env.svc.eventClients.length, 0, 'and the event stream of that connection is gone');
    assert.equal((await env.get('/ping')).status, 200);
  } finally { await env.close(); }
});

function rtspServer(answer) {
  return new Promise(function (resolve) {
    const seen = [];
    const srv = net.createServer(function (sock) {
      sock.on('data', function (d) { seen.push(d.toString('latin1')); const a = answer(seen.length); if (a) sock.write(a); });
      sock.on('error', function () {});
    });
    srv.listen(0, '127.0.0.1', function () { resolve({ srv: srv, port: srv.address().port, seen: seen }); });
  });
}

test('RTSP: an answer with a negative or senseless Content-Length drops the connection (it used to loop for good)', async function () {
  for (const cl of ['-100000', '-1', '12x', '1e3', '99999999']) {
    const fake = await rtspServer(function () { return 'RTSP/1.0 200 OK\r\nCSeq: 1\r\nContent-Length: ' + cl + '\r\n\r\n'; });
    const env = await setup({ noBox: true, connect: { host: '127.0.0.1', port: fake.port }, svc: { rtspTimeoutMs: 2000 } });
    try {
      const t0 = Date.now();
      const r = await env.get('/describe');
      assert.equal(r.status, 502, cl);
      assert.ok(Date.now() - t0 < 4000, cl);
      assert.equal((await env.get('/ping')).status, 200, 'the service still answers');
      assert.ok(env.svc.logRing.lines.some(function (l) { return /bad Content-Length/.test(l); }), cl);
    } finally { await env.close(); fake.srv.close(); }
  }
});

test('RTSP: a request with a line break in its URI or a header is not sent; a long reason text is cut', async function () {
  const fake = await rtspServer(function () { return 'RTSP/1.0 404 ' + 'Not\x01Found '.repeat(100) + '\r\nCSeq: 1\r\n\r\n'; });
  const log = [];
  const c = new RtspConn('127.0.0.1', fake.port, function (l) { log.push(l); });
  try {
    await new Promise(function (resolve, reject) { c.connect(2000, function (e) { if (e) reject(e); else resolve(); }); });
    const ask = function (method, uri, headers) {
      return new Promise(function (resolve) { c.request(method, uri, headers, 2000, function (e, r) { resolve({ e: e, r: r }); }); });
    };
    const a = await ask('TEARDOWN', 'rtsp://192.168.178.1:554/stream=1 RTSP/1.0\r\nX: y', { Session: '1' });
    assert.ok(a.e && /not sent/.test(a.e.message));
    const b = await ask('TEARDOWN', 'rtsp://192.168.178.1:554/stream=1', { Session: '1\r\n\r\nSETUP rtsp://192.168.178.1:554/?freq=999 RTSP/1.0' });
    assert.ok(b.e && /not sent/.test(b.e.message));
    assert.equal(fake.seen.length, 0, 'nothing reached the box');
    const ok = await ask('OPTIONS', 'rtsp://192.168.178.1:554/', {});
    assert.equal(ok.e, null);
    assert.equal(ok.r.code, 404);
    assert.equal(ok.r.reason.length, 80);
    assert.ok(!/[^\x20-\x7e]/.test(ok.r.reason));
    assert.equal(fake.seen.length, 1);
  } finally { c.destroy(); fake.srv.close(); }
});

test('session file: only entries that look like a session of this service are taken; the file is this user\'s', function () {
  const dir = tmpDir();
  const file = path.join(dir, 'fritizen-relay-sessions.json');
  const t = Date.now() - 1000;
  fs.writeFileSync(file, JSON.stringify({ v: 1, lastTuneAt: 0, sessions: [
    { host: '192.168.178.1', port: 554, session: '1\r\nX-Injected: yes', streamId: '7', t: t },
    { host: '192.168.178.1', port: 554, session: '17', streamId: '1 RTSP/1.0\r\nX: y', t: t },
    { host: 'box.example', port: 554, session: '18', streamId: '8', t: t },
    { host: '192.168.178.1', port: 554, session: '19', streamId: '9', t: Date.now() + 3600000 },
    { host: '192.168.178.1', port: 554, session: 'A1b2', streamId: '10', t: t }
  ] }));
  const s = new StateFile(dir);
  assert.deepEqual(s.load().map(function (x) { return x.session; }), ['A1b2']);
  s.add({ host: '192.168.178.1', port: 554, session: '20', streamId: '11' });
  assert.equal(s.info().ok, true);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // a link put in the temporary file's place is not followed
  const victim = path.join(dir, 'victim');
  fs.writeFileSync(victim, 'untouched');
  fs.symlinkSync(victim, file + '.tmp');
  s.add({ host: '192.168.178.1', port: 554, session: '21', streamId: '12' });
  assert.equal(fs.readFileSync(victim, 'utf8'), 'untouched');
  assert.equal(s.info().ok, false);
  fs.unlinkSync(file + '.tmp');
  s.add({ host: '192.168.178.1', port: 554, session: '22', streamId: '13' });
  assert.equal(s.info().ok, true);
  for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
  fs.rmdirSync(dir);
});

test('audio repacking: a packet that never ends is dropped at 64 KiB, not collected', function () {
  const pmtPid = 0x100, apid = 0x102;
  const w = new synth.TsWriter();
  w.section(0, synth.section(0x00, 1, 1, [0x00, 0x01, 0xe0 | (pmtPid >> 8), pmtPid & 0xff]));
  w.section(pmtPid, synth.section(0x02, 1, 1, [0xe0 | (apid >> 8), apid & 0xff, 0xf0, 0, 0x11, 0xe0 | (apid >> 8), apid & 0xff, 0xf0, 0]));
  const head = Buffer.concat(w.out);
  const av = new StreamOut({ name: 'av', maxBytes: 8 << 20 });
  const p = new Pipeline({ mode: 'av', urlPids: [0, pmtPid, apid], av: av, tables: null, latm: 'adts', psi: 'box', text: 'pass' });
  p.feed(head, 0, head.length);
  assert.ok(p.latm[apid], 'the stream is repacked');
  let cc = 0;
  const pkt = function (start) {
    const b = Buffer.alloc(188, 0x55);
    b[0] = 0x47; b[1] = (start ? 0x40 : 0) | (apid >> 8); b[2] = apid & 0xff; b[3] = 0x10 | (cc++ & 15);
    if (start) b.set([0, 0, 1, 0xc0, 0, 0, 0x80, 0x00, 0x00], 4);   // PES_packet_length 0, no PTS
    return b;
  };
  p.feed(pkt(true), 0, 188);
  let most = 0;
  for (let i = 0; i < 20000; i++) {
    p.feed(pkt(false), 0, 188);
    const L = p.latm[apid];
    if (L.cur && L.have > most) most = L.have;
  }
  assert.ok(most > 60000 && most <= 65536 + 188, 'most bytes held: ' + most);
  assert.equal(p.latm[apid].cur, null);
  assert.ok(p.latm[apid].lost >= 1);
});

test('log: a line is one line of at most 600 characters', function () {
  const ring = new LogRing(10, false);
  ring.add('a\r\nb ' + 'x'.repeat(5000));
  assert.equal(ring.lines.length, 1);
  assert.ok(ring.lines[0].length <= 600 + 13);
  assert.ok(!/[\r\n]/.test(ring.lines[0]));
});
