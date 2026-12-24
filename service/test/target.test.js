// SPDX-License-Identifier: GPL-3.0-or-later
//
// The tune-target check: only RTSP URLs on the configured box address (an
// IPv4 literal, never a host name or IPv6), the box port, path "/", and the
// SAT>IP query keys the box's M3U lists use. A refused target never reaches
// the box. A box address set by the page (POST /box) is an IPv4 literal in a
// private range.
'use strict';

const { test, assert } = require('./lib/harness.js');
const { parseTarget, isIpv4, isPrivateIpv4, checkBoxAddress } = require('../lib/target.js');
const { setup } = require('./lib/env.js');

const BOX = { host: '192.168.178.1', port: 554 };
const Q = 'avm=1&freq=442&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=0,16,17,18,20,5100,5101';
const GOOD = 'rtsp://192.168.178.1:554/?' + Q;

test('a box M3U URL is accepted and made canonical', function () {
  const t = parseTarget(GOOD, BOX);
  assert.equal(t.ok, true, t.detail);
  assert.equal(t.url, GOOD);
  assert.deepEqual(t.pids, [0, 16, 17, 18, 20, 5100, 5101]);
  assert.equal(t.mux, '442/dvbc/256qam/6900');
  assert.equal(t.mode, 'av');
  const noPort = parseTarget('rtsp://192.168.178.1/?' + Q, BOX);
  assert.equal(noPort.ok, true);
  assert.equal(noPort.url, GOOD);
  const dvbc2 = parseTarget('rtsp://192.168.178.1:554/?freq=602&bw=8&msys=dvbc2&mtype=256qam&sr=6900&plp=0&pids=0', BOX);
  assert.equal(dvbc2.ok, true, dvbc2.detail);
});

test('tables mode and table-only PID lists tune pids=0,16,17,18,20', function () {
  const t = parseTarget(GOOD, BOX, { mode: 'tables' });
  assert.equal(t.ok, true);
  assert.equal(t.mode, 'tables');
  assert.deepEqual(t.pids, [0, 16, 17, 18, 20]);
  assert.ok(/&pids=0,16,17,18,20$/.test(t.url), t.url);
  const auto = parseTarget(GOOD.replace(/pids=.*$/, 'pids=0,16,17,18,20'), BOX);
  assert.equal(auto.mode, 'tables');
});

test('targets that are not the box are refused', function () {
  const bad = {
    'host name': 'rtsp://fritz.box:554/?' + Q,
    'IPv6 literal': 'rtsp://[fe80::1]:554/?' + Q,
    'another IPv4 host': 'rtsp://192.168.178.77:554/?' + Q,
    'leading zero': 'rtsp://192.168.178.01:554/?' + Q,
    'other port': 'rtsp://192.168.178.1:8554/?' + Q,
    'other path': 'rtsp://192.168.178.1:554/stream=1?' + Q,
    'http scheme': 'http://192.168.178.1:554/?' + Q,
    'rtsps scheme': 'rtsps://192.168.178.1:554/?' + Q,
    'credentials': 'rtsp://user@192.168.178.1:554/?' + Q,
    'no query': 'rtsp://192.168.178.1:554/',
    'CR LF injection': GOOD + '\r\nGET_PARAMETER rtsp://192.168.178.1/ RTSP/1.0',
    'space': GOOD.replace('freq=442', 'freq=442 '),
    'unknown key': GOOD + '&x=1',
    'duplicate key': GOOD + '&freq=330',
    'missing pids': GOOD.replace(/&pids=.*$/, ''),
    'pid out of range': GOOD.replace('5101', '8192'),
    'bad pid list': GOOD.replace('5101', '5101,,7'),
    'bad msys': GOOD.replace('msys=dvbc', 'msys=dvbs2'),
    'fragment': GOOD + '#x',
    'too long': GOOD + '&pids=' + new Array(300).join('1,') + '1',
    'not a string': 42
  };
  for (const k of Object.keys(bad)) {
    const t = parseTarget(bad[k], BOX);
    assert.equal(t.ok, false, k + ' was accepted');
    assert.equal(typeof t.detail, 'string');
  }
  assert.equal(parseTarget(GOOD.replace(/pids=.*$/, 'pids=' + new Array(66).join('5,') + '5'), BOX).ok, false, '65 pids');
});

test('isIpv4 accepts only dotted IPv4 literals', function () {
  assert.equal(isIpv4('192.168.178.1'), true);
  assert.equal(isIpv4('0.0.0.0'), true);
  for (const s of ['256.1.1.1', '1.2.3', 'fritz.box', '::1', '1.2.3.4 ', '01.2.3.4', '']) assert.equal(isIpv4(s), false, s);
});

test('a box address from the page: an IPv4 literal in 10/8, 172.16/12, 192.168/16 or 169.254/16', function () {
  for (const s of ['192.168.178.1', '192.168.0.1', '192.168.255.254', '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.254',
    '169.254.1.1']) {
    assert.equal(isPrivateIpv4(s), true, s);
    assert.deepEqual(checkBoxAddress(s), { ok: true, host: s });
  }
  const notIpv4 = ['fritz.box', '192.168.178.01', '192.168.0', '192.168.0.1.5', '::1', 'fe80::1', '[fe80::1]', '::ffff:192.168.0.1',
    '192.168.0.1 ', ' 192.168.0.1', '192.168.0.1\n', '192.168.0.256', '', '192.168.0.1:554'];
  for (const s of notIpv4) {
    const c = checkBoxAddress(s);
    assert.equal(c.ok, false, JSON.stringify(s) + ' was accepted');
    assert.ok(/is not an IPv4 literal/.test(c.detail), c.detail);
  }
  const notPrivate = ['127.0.0.1', '127.1.2.3', '0.0.0.0', '8.8.8.8', '1.1.1.1', '11.0.0.1', '9.255.255.255', '172.15.255.255', '172.32.0.1',
    '192.167.0.1', '192.169.0.1', '169.253.0.1', '169.255.0.1', '100.64.0.1', '224.0.0.1', '255.255.255.255'];
  for (const s of notPrivate) {
    assert.equal(isPrivateIpv4(s), false, s);
    const c = checkBoxAddress(s);
    assert.equal(c.ok, false, s + ' was accepted');
    assert.ok(/is not in a private range/.test(c.detail), c.detail);
  }
  assert.equal(checkBoxAddress(42).ok, false);
  assert.equal(checkBoxAddress(null).ok, false);
});

test('POST /tune with a bad target answers 400 BAD_TARGET and sends nothing to the box', async function () {
  const env = await setup({ box: { sources: {} } });
  try {
    for (const url of ['rtsp://fritz.box:554/?' + Q, 'rtsp://10.0.0.1:554/?' + Q, GOOD + '\r\nX: y', 'file:///etc/passwd']) {
      const r = await env.tune(url);
      assert.equal(r.status, 400);
      assert.equal(r.json.ok, false);
      assert.equal(r.json.error.code, 'BAD_TARGET');
    }
    const r2 = await env.tune(GOOD, { mode: 'radio' });
    assert.equal(r2.status, 400);
    assert.equal(r2.json.error.code, 'BAD_REQUEST');
    const r3 = await env.get('/tune');
    assert.equal(r3.status, 405);
    assert.equal(env.box.log().length, 0, 'the box saw requests');
    assert.equal(env.svc.phase, 'idle');
  } finally { await env.close(); }
});
