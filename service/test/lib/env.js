// SPDX-License-Identifier: GPL-3.0-or-later
//
// Test environment: a fake box, the service pointed at it (box address
// 192.168.178.1 as in production, RTSP TCP to the fake box on 127.0.0.1),
// HTTP helpers for the control interface, stream and event readers.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { FakeBox } = require('./fakebox.js');
const { createService } = require('../../lib/service.js');

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function waitFor(cond, timeoutMs, what) {
  const t0 = Date.now();
  for (;;) {
    const v = cond();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error('timed out after ' + timeoutMs + ' ms waiting for ' + (what || 'a condition'));
    await sleep(20);
  }
}

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'fritizen-svc-test-')); }

// HTTP request to the service. -> { status, headers, json, text }
function request(port, method, p, body, headers) {
  return new Promise(function (resolve, reject) {
    const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const h = Object.assign({}, headers || {});
    if (data) { h['Content-Type'] = h['Content-Type'] || 'text/plain'; h['Content-Length'] = data.length; }
    const req = http.request({ host: '127.0.0.1', port: port, method: method, path: p, headers: h }, function (res) {
      const chunks = [];
      res.on('data', function (d) { chunks.push(d); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, json: json, text: text });
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, function () { req.abort(); reject(new Error(method + ' ' + p + ' timed out')); });
    if (data) req.write(data);
    req.end();
  });
}

// A reader of /av.ts or /tables.ts. -> { status, headers, chunks, bytes(), close(), ended, done (promise) }
function reader(port, p) {
  const r = { status: null, headers: null, chunks: [], ended: false, req: null };
  r.bytes = function () { return Buffer.concat(r.chunks); };
  r.done = new Promise(function (resolve) {
    r.req = http.get({ host: '127.0.0.1', port: port, path: p }, function (res) {
      r.status = res.statusCode;
      r.headers = res.headers;
      res.on('data', function (d) { r.chunks.push(d); });
      res.on('end', function () { r.ended = true; resolve(r); });
      res.on('close', function () { r.ended = true; resolve(r); });
      res.on('error', function () { r.ended = true; resolve(r); });
    });
    r.req.on('error', function () { r.ended = true; resolve(r); });
  });
  r.close = function () { try { r.req.abort(); } catch (e) { /* ignore */ } };
  return r;
}

// The event stream, parsed line by line. -> { events, close(), of(type) }
function events(port, headers) {
  const e = { events: [], status: null, req: null, buf: '' };
  e.req = http.get({ host: '127.0.0.1', port: port, path: '/events', headers: headers || {} }, function (res) {
    e.status = res.statusCode;
    e.headers = res.headers;
    res.setEncoding('utf8');
    res.on('data', function (d) {
      e.buf += d;
      let i;
      while ((i = e.buf.indexOf('\n')) >= 0) {
        const line = e.buf.slice(0, i);
        e.buf = e.buf.slice(i + 1);
        if (line) e.events.push(JSON.parse(line));
      }
    });
    res.on('error', function () {});
  });
  e.req.on('error', function () {});
  e.of = function (type) { return e.events.filter(function (x) { return x.type === type; }); };
  e.close = function () { try { e.req.abort(); } catch (x) { /* ignore */ } };
  return e;
}

// Fake box + service. opts.box: FakeBox options; opts.svc: service options.
async function setup(opts) {
  opts = opts || {};
  const box = opts.noBox ? null : await new FakeBox(opts.box || {}).start();
  const dir = opts.stateDir || tmpDir();
  const evs = [];
  const svcOpts = Object.assign({
    box: '192.168.178.1',
    connect: box ? { host: '127.0.0.1', port: box.port } : (opts.connect || { host: '127.0.0.1', port: 1 }),
    listen: [{ host: '127.0.0.1', port: 0 }],
    stateDir: dir,
    checkMs: 100,
    statsMs: 250,
    readerWaitMs: 0,
    readerGoneMs: 0,
    pageSilentMs: 0,
    onEvent: function (ev) { evs.push(ev); }
  }, opts.svc || {});
  const svc = createService(svcOpts);
  await new Promise(function (resolve, reject) { svc.start(function (err) { if (err) reject(err); else resolve(); }); });
  const port = svc.listenResults[0].port;
  const env = {
    box: box, svc: svc, port: port, dir: dir, events: evs,
    tune: function (url, extra) { return request(port, 'POST', '/tune', Object.assign({ url: url }, extra || {})); },
    stop: function (reason) { return request(port, 'POST', '/stop', reason ? { reason: reason } : {}); },
    get: function (p, headers) { return request(port, 'GET', p, undefined, headers); },
    reader: function (p) { return reader(port, p || '/av.ts'); },
    eventsOf: function (type) { return evs.filter(function (x) { return x.type === type; }); },
    close: async function () {
      await new Promise(function (resolve) { svc.shutdown('test end', resolve); });
      if (box) await box.close();
      rmDir(dir);
    }
  };
  return env;
}

// Removes a temporary folder with its files. fs.rmSync came with Node 14.14; the TV's Node 12
// has none.
function rmDir(dir) {
  try {
    if (fs.rmSync) { fs.rmSync(dir, { recursive: true, force: true }); return; }
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    fs.rmdirSync(dir);
  } catch (e) { /* ignore */ }
}

// RTSP methods the fake box saw, in order.
function methods(box) { return box.log().map(function (r) { return r.method; }); }

module.exports = { sleep, waitFor, tmpDir, rmDir, request, reader, events, setup, methods };
