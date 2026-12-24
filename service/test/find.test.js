// SPDX-License-Identifier: GPL-3.0-or-later
//
// POST /find: the search for the box. One SSDP question for SAT>IP servers
// goes out (twice), and the FRITZ! devices that answer are listed. Here the
// question goes to a fake responder on loopback (the option `find`) instead
// of the multicast address; what an answer must look like to count is tested
// on the functions of lib/find.js, with the answer the real box gave.
'use strict';

const dgram = require('dgram');
const { test, assert } = require('./lib/harness.js');
const { setup, sleep, request, methods } = require('./lib/env.js');
const find = require('../lib/find.js');

const BOX = '192.168.178.1';
const OTHER = '192.168.178.40';

// the answer of a FRITZ!Box 6690 Cable (FRITZ!OS 8.x) to the question
function answer(host, o) {
  o = o || {};
  return Buffer.from([
    o.status || 'HTTP/1.1 200 OK',
    'Cache-Control: max-age=1800',
    o.location !== undefined ? o.location : 'Location: http://' + host + ':49000/satipdesc.xml',
    o.server !== undefined ? o.server : 'Server: FRITZ!Box 6690 Cable UPnP/1.0 AVM FRITZ!Box 6690 Cable 267.08.51',
    'Ext: ',
    'ST: ' + (o.st || 'urn:ses-com:device:SatIPServer:1'),
    'USN: uuid:00000000-0000-0000-0000-000000000000::urn:ses-com:device:SatIPServer:1',
    '', ''
  ].filter(function (l) { return l !== null; }).join('\r\n'), 'latin1');
}

// A UDP socket on loopback that answers every question with `answers`
// (buffers), each after delayMs.
function responder(answers, delayMs) {
  return new Promise(function (resolve) {
    const s = dgram.createSocket('udp4');
    const r = { questions: [], port: 0, answers: answers, close: function () { return new Promise(function (res) { s.close(res); }); } };
    s.on('message', function (msg, rinfo) {
      r.questions.push(msg.toString('latin1'));
      setTimeout(function () {
        for (let i = 0; i < r.answers.length; i++) { try { s.send(r.answers[i], rinfo.port, rinfo.address); } catch (e) { /* closed */ } }
      }, delayMs || 0);
    });
    s.bind(0, '127.0.0.1', function () { r.port = s.address().port; resolve(r); });
  });
}

async function world(answers, svc, delayMs) {
  const r = await responder(answers, delayMs);
  const env = await setup({ svc: Object.assign({ find: { host: '127.0.0.1', port: r.port } }, svc || {}) });
  return { env: env, r: r, post: function () { return request(env.port, 'POST', '/find', {}); },
    close: async function () { await env.close(); await r.close(); } };
}

test('find: the question is an M-SEARCH for SAT>IP servers', function () {
  const q = find.question().toString('latin1');
  assert.ok(/^M-SEARCH \* HTTP\/1\.1\r\n/.test(q), q);
  assert.ok(/\r\nHOST: 239\.255\.255\.250:1900\r\n/.test(q));
  assert.ok(/\r\nMAN: "ssdp:discover"\r\n/.test(q));
  assert.ok(/\r\nMX: 1\r\n/.test(q));
  assert.ok(/\r\nST: urn:ses-com:device:SatIPServer:1\r\n\r\n$/.test(q));
});

test('find: what counts as an answer of a box', function () {
  assert.deepEqual(find.checkAnswer(answer(BOX), BOX, true), { host: BOX, name: 'FRITZ!Box 6690 Cable' });
  // header names in any case, a repeater's name
  const lower = Buffer.from(answer('10.0.0.7').toString('latin1').replace('Location:', 'LOCATION:').replace('ST:', 'st:')
    .replace(/Server: .*/, 'SERVER: FRITZ!WLAN Repeater DVB-C UPnP/1.0 AVM FRITZ!WLAN Repeater DVB-C 133.07.01'), 'latin1');
  assert.deepEqual(find.checkAnswer(lower, '10.0.0.7', true), { host: '10.0.0.7', name: 'FRITZ!WLAN Repeater DVB-C' });
  const refused = [
    [Buffer.from('hello'), BOX, /not an HTTP answer/],
    [Buffer.alloc(3000, 0x41), BOX, /not an HTTP answer/],
    [answer(BOX, { status: 'HTTP/1.1 404 Not Found' }), BOX, /status 404/],
    [answer(BOX, { st: 'upnp:rootdevice' }), BOX, /another search target/],
    [answer(BOX, { server: 'Server: Linux/4.9 UPnP/1.1 SomeSatIp/1.0' }), BOX, /not a FRITZ! device/],
    [answer(BOX, { server: null }), BOX, /not a FRITZ! device/],
    [answer(BOX, { location: null }), BOX, /no Location/],
    [answer(BOX, { location: 'Location: http://fritz.box:49000/satipdesc.xml' }), BOX, /no Location/],
    [answer(BOX, { location: 'Location: https://' + BOX + ':49000/satipdesc.xml' }), BOX, /no Location/],
    [answer('8.8.8.8'), '8.8.8.8', /not in a private range/],
    [answer('127.0.0.1'), '127.0.0.1', /not in a private range/],
    [answer('192.168.178.01'), BOX, /not in a private range/],
    // a device that answers in the name of another address
    [answer(BOX), OTHER, /another host than the sender/]
  ];
  for (const c of refused) {
    const r = find.checkAnswer(c[0], c[1], true);
    assert.ok(r.refused && c[2].test(r.refused), JSON.stringify(r) + ' for ' + c[2]);
  }
  assert.equal(find.nameOf('FRITZ!Box 6591 Cable\u0007\r\n UPnP/1.0 AVM x'), 'FRITZ!Box 6591 Cable');
  assert.equal(find.nameOf('A'.repeat(100)).length, 40);
  assert.equal(find.nameOf(undefined), '');
});

test('POST /find: the box that answers is listed, soon after its answer; nothing else changes', async function () {
  const w = await world([answer(BOX)]);
  try {
    const r = await w.post();
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.deepEqual(r.json.found, [{ host: BOX, name: 'FRITZ!Box 6690 Cable' }]);
    assert.equal(r.json.box, BOX);
    assert.equal(r.json.cached, false);
    assert.ok(r.json.sent >= 1 && r.json.answers >= 1 && r.json.refused === 0, JSON.stringify(r.json));
    // 300 ms for a second box, not the whole waiting time of 1500 ms
    assert.ok(r.json.ms >= 250 && r.json.ms < 1000, 'took ' + r.json.ms + ' ms');
    assert.ok(/^M-SEARCH \* HTTP\/1\.1\r\n/.test(w.r.questions[0]));
    // a search asks the box nothing by RTSP and leaves the address in use alone
    assert.deepEqual(methods(w.env.box), []);
    assert.equal(w.env.svc.box.host, BOX);
    assert.ok(w.env.svc.logRing.lines.some(function (l) { return /find: 1 box\(es\) in \d+ ms: 192\.168\.178\.1/.test(l); }));
  } finally { await w.close(); }
});

test('POST /find: nobody answers: an empty list after the waiting time, the question sent twice', async function () {
  const w = await world([], { findWaitMs: 600 });
  try {
    const r = await w.post();
    assert.equal(r.status, 200);
    assert.deepEqual([r.json.ok, r.json.found, r.json.answers], [true, [], 0]);
    assert.ok(r.json.ms >= 550 && r.json.ms < 1500, 'took ' + r.json.ms + ' ms');
    assert.equal(r.json.sent, 2);
    assert.equal(w.r.questions.length, 2);
  } finally { await w.close(); }
});

test('POST /find: two boxes are listed once each, in the order of their addresses; other answers are not taken', async function () {
  const w = await world([answer(OTHER), answer('8.8.8.8'), answer(BOX), answer(BOX, { st: 'upnp:rootdevice' }), Buffer.from('noise')], null, 20);
  try {
    const r = await w.post();
    assert.deepEqual(r.json.found.map(function (f) { return f.host; }), [BOX, OTHER]);
    assert.ok(r.json.refused >= 3, JSON.stringify(r.json));
    assert.ok(w.env.svc.logRing.lines.some(function (l) { return /find: answer from 127\.0\.0\.1 not taken: address not in a private range/.test(l); }));
  } finally { await w.close(); }
});

test('POST /find: requests during a search share it; one soon after gets the same answer; later a new search runs', async function () {
  const w = await world([answer(BOX)], { findKeepMs: 700 }, 100);
  try {
    const both = await Promise.all([w.post(), w.post(), w.post()]);
    for (const r of both) {
      assert.deepEqual(r.json.found, [{ host: BOX, name: 'FRITZ!Box 6690 Cable' }]);
      assert.equal(r.json.cached, false);
    }
    const asked = w.r.questions.length;
    assert.ok(asked >= 1 && asked <= 2, asked + ' questions for three requests');
    const again = await w.post();
    assert.equal(again.json.cached, true);
    assert.deepEqual(again.json.found, both[0].json.found);
    assert.equal(w.r.questions.length, asked, 'no new question within findKeepMs');
    await sleep(800);
    w.r.answers = [answer(OTHER)];
    const later = await w.post();
    assert.equal(later.json.cached, false);
    assert.deepEqual(later.json.found.map(function (f) { return f.host; }), [OTHER]);
    assert.ok(w.r.questions.length > asked);
  } finally { await w.close(); }
});

test('POST /find: GET is not allowed, a body that is not JSON is BAD_REQUEST, another origin is refused', async function () {
  const w = await world([answer(BOX)]);
  try {
    const g = await request(w.env.port, 'GET', '/find');
    assert.deepEqual([g.status, g.json.error.code], [405, 'METHOD_NOT_ALLOWED']);
    const b = await request(w.env.port, 'POST', '/find', 'nope');
    assert.deepEqual([b.status, b.json.error.code], [400, 'BAD_REQUEST']);
    const o = await request(w.env.port, 'POST', '/find', {}, { Origin: 'http://evil.example' });
    assert.deepEqual([o.status, o.json.error.code], [403, 'FORBIDDEN_ORIGIN']);
    assert.equal(w.r.questions.length, 0, 'none of them asked the network');
  } finally { await w.close(); }
});

test('POST /find: without the option `find` nothing is sent and the list is empty (PC tool, other tests)', async function () {
  const env = await setup({});
  try {
    const r = await request(env.port, 'POST', '/find', {});
    assert.equal(r.status, 200);
    assert.deepEqual([r.json.ok, r.json.found, r.json.sent, r.json.off], [true, [], 0, true]);
  } finally { await env.close(); }
});

test('find: a question that cannot be sent is an error, not an empty list', async function () {
  // port 0 is no destination
  const r = await new Promise(function (resolve) { find.findBoxes({ waitMs: 400, target: { host: '127.0.0.1', port: 0 } }, resolve); });
  assert.equal(r.ok, false);
  assert.ok(typeof r.error === 'string' && r.error.length > 0);
});
