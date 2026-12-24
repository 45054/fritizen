// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// The box found by the app: when the channel list does not come from the address in use, the
// engine has the relay service ask the home network once (POST /find) and takes a FRITZ!
// device with DVB-C that answers at another address: the `box` message, that box's list, and
// tunes there. Real engine, real service, fake box; the service's question goes to a UDP
// responder on loopback instead of the SSDP multicast address. Skipped without
// wasm/channel_core.wasm (`make core`).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const dgram = require('node:dgram');
const env = require('./engine.env.js');

const skip = fs.existsSync(env.WASM) ? false : 'wasm/channel_core.wasm missing – build it with `make core`';
const OTHER = '192.168.0.1';
const WRONG = '192.168.178.9';
const NAME = 'FRITZ!Box 6690 Cable';

function answer(host) {
  return Buffer.from(['HTTP/1.1 200 OK', 'Cache-Control: max-age=1800', 'Location: http://' + host + ':49000/satipdesc.xml',
    'Server: ' + NAME + ' UPnP/1.0 AVM ' + NAME + ' 267.08.51', 'Ext: ', 'ST: urn:ses-com:device:SatIPServer:1', '', ''].join('\r\n'), 'latin1');
}

// answers every question with one answer per host in `hosts`
function responder(hosts) {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const r = { questions: 0, port: 0, hosts, close: () => new Promise((res) => s.close(res)) };
    s.on('message', (msg, rinfo) => { r.questions += 1; for (const h of r.hosts) s.send(answer(h), rinfo.port, rinfo.address); });
    s.bind(0, '127.0.0.1', () => { r.port = s.address().port; resolve(r); });
  });
}

// a server that takes requests and never answers them
function silentServer() {
  return new Promise((resolve) => {
    const socks = new Set();
    const server = http.createServer(() => {});
    server.on('connection', (s) => { socks.add(s); s.on('close', () => socks.delete(s)); });
    server.listen(0, '127.0.0.1', () => resolve({
      base: 'http://127.0.0.1:' + server.address().port,
      close: () => new Promise((res) => { for (const s of socks) s.destroy(); server.close(res); })
    }));
  });
}

function server(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ base: 'http://127.0.0.1:' + srv.address().port, close: () => new Promise((res) => srv.close(res)) }));
  });
}

// opts: { found: hosts the responder answers with, lists: { '<box address>': base URL | 'dead' | 'silent' | 'slow' | 'empty' },
//         otherChannels: the list of OTHER (default: the synthetic channels at that address), svc, config }
async function withWorld(opts, fn) {
  const r = await responder(opts.found || []);
  const world = await env.startWorld({ svc: Object.assign({ find: { host: '127.0.0.1', port: r.port }, findWaitMs: 500 }, opts.svc || {}), listServer: opts.listServer });
  const other = await env.listServer(opts.otherChannels || env.synthChannels().map((c) => Object.assign({}, c, { host: OTHER })));
  const silent = await silentServer();
  // 'slow': the world's own list, 700 ms late; 'empty': a list without channels
  const slow = await server((req, res) => { setTimeout(() => { http.get(world.lists.base.replace(/\/$/, '') + req.url, (up) => { res.statusCode = up.statusCode; res.setHeader('Access-Control-Allow-Origin', '*'); up.pipe(res); }).on('error', () => res.destroy()); }, 700); });
  const empty = await server((req, res) => { res.setHeader('Access-Control-Allow-Origin', '*'); res.end('#EXTM3U\n'); });
  const bases = Object.assign({ [OTHER]: other.base }, opts.lists || {});
  const special = { dead: 'http://127.0.0.1:9', silent: silent.base, slow: slow.base, empty: empty.base };
  // every address has the world's list unless `lists` says otherwise
  const listBase = (url) => {
    const m = /^http:\/\/([0-9.]+)(\/.*)$/.exec(url);
    const to = m ? bases[m[1]] : undefined;
    if (to === undefined) return world.lists.base.replace(/\/$/, '') + (m ? m[2] : '');
    return (special[to] || to).replace(/\/$/, '') + m[2];
  };
  const e = env.startEngine(world, { config: Object.assign({ listBase, findAfterMs: 300 }, opts.config || {}) });
  e.start = async (box) => {
    e.engine.send('init', { box: box || '', profile: 'fast' });
    e.engine.send('loadChannels', { separate: false, radio: true });
    await e.wait((m) => m.type === 'channels' || m.type === 'error', 15000, 'channels or error');
  };
  try {
    await fn(e, world, r);
    assert.deepStrictEqual(e.of('handler-error'), []);
  } catch (err) {
    err.message += '\n--- engine log\n' + e.engine.real.log().slice(-40).join('\n');
    throw err;
  } finally {
    e.engine.real.close();
    await env.sleep(100);
    await world.close();
    await other.close();
    await silent.close();
    await slow.close();
    await empty.close();
    await r.close();
  }
}

test('find: no list at the address entered, a box answers the search at another one: `box`, its list, and a tune there', { skip },
  () => withWorld({ found: [OTHER], lists: { [WRONG]: 'dead' } }, async (e, world, r) => {
    await e.start(WRONG);
    assert.deepStrictEqual(e.of('error'), []);
    assert.deepStrictEqual(e.of('box'), [{ address: OTHER, name: NAME, was: WRONG }]);
    // `box` comes before the list of that box
    assert.ok(e.msgs.findIndex((m) => m.type === 'box') < e.msgs.findIndex((m) => m.type === 'channels'));
    assert.ok(e.last('channels').channels.length > 0);
    const snap = e.engine.real.snapshot();
    assert.strictEqual(snap.box, OTHER);
    assert.deepStrictEqual(snap.list.found, { host: OTHER, name: NAME, was: WRONG, why: 'BOX_UNREACHABLE' });
    assert.ok(r.questions >= 1 && r.questions <= 2, r.questions + ' questions');
    // the service is told that address with the first tune
    e.engine.send('tune', { channelId: e.channel('Test HD').id });
    await e.playing('Test HD');
    assert.strictEqual(world.svc.box.host, OTHER);
    assert.deepStrictEqual(e.of('error'), []);
  }));

test('find: no address entered and the factory address silent: the search starts before the list request gives up', { skip },
  () => withWorld({ found: [OTHER], lists: { [env.BOX]: 'silent' } }, async (e) => {
    const t0 = Date.now();
    await e.start('');
    assert.deepStrictEqual(e.of('error'), []);
    assert.deepStrictEqual(e.of('box'), [{ address: OTHER, name: NAME, was: env.BOX }]);
    assert.ok(e.last('channels').channels.length > 0);
    assert.ok(Date.now() - t0 < 5000, 'took ' + (Date.now() - t0) + ' ms');
    assert.match(e.engine.real.snapshot().list.found.why, /^no channel list after \d+ ms$/);
  }));

test('find: no address entered, a slow list and a search that finds the same box: the list is taken, nothing changes', { skip },
  () => withWorld({ found: [env.BOX], lists: { [env.BOX]: 'slow' }, config: { findAfterMs: 150 } }, async (e, world, r) => {
    await e.start('');
    assert.deepStrictEqual(e.of('error'), []);
    assert.deepStrictEqual(e.of('box'), []);
    assert.ok(e.last('channels').channels.length > 0);
    assert.ok(r.questions >= 1, 'the search ran');
    assert.strictEqual(e.engine.real.snapshot().box, env.BOX);
  }));

test('find: an address entered and a slow list: no search while the list is on its way', { skip },
  () => withWorld({ found: [OTHER], lists: { '192.168.178.2': 'slow' }, config: { findAfterMs: 150 } }, async (e, world, r) => {
    await e.start('192.168.178.2');
    assert.deepStrictEqual(e.of('error'), []);
    assert.deepStrictEqual(e.of('box'), []);
    assert.ok(e.last('channels').channels.length > 0);
    assert.strictEqual(r.questions, 0);
  }));

test('find: nobody answers the search: the error of the list, after one search', { skip },
  () => withWorld({ found: [], lists: { [WRONG]: 'dead' } }, async (e, world, r) => {
    await e.start(WRONG);
    assert.deepStrictEqual(e.of('box'), []);
    assert.deepStrictEqual(e.of('error').map((x) => [x.code, x.channelId]), [['BOX_UNREACHABLE', null]]);
    assert.strictEqual(r.questions, 2);
    assert.strictEqual(e.engine.real.snapshot().box, WRONG);
    assert.ok(e.engine.real.log().some((l) => /find: 0 box\(es\)/.test(l)));
  }));

test('find: the search finds only the address that gave no list: the error, no `box`', { skip },
  () => withWorld({ found: [WRONG], lists: { [WRONG]: 'dead' } }, async (e) => {
    await e.start(WRONG);
    assert.deepStrictEqual(e.of('box'), []);
    assert.deepStrictEqual(e.of('error').map((x) => x.code), ['BOX_UNREACHABLE']);
  }));

test('find: the box in use answers the search next to another device: it stays the box (no other device takes its place)', { skip },
  () => withWorld({ found: [OTHER, WRONG], lists: { [WRONG]: 'dead' } }, async (e) => {
    await e.start(WRONG);
    assert.deepStrictEqual(e.of('box'), []);
    assert.deepStrictEqual(e.of('error').map((x) => x.code), ['BOX_UNREACHABLE']);
    assert.strictEqual(e.engine.real.snapshot().find.found.length, 2);
  }));

test('find: an address that is not an IPv4 address of a home network is not asked for a list; the search may find the box', { skip },
  () => withWorld({ found: [OTHER] }, async (e, world) => {
    const asked = [];
    const cfg = e.engine.real.config, was = cfg.listBase;
    cfg.listBase = (url, base) => { asked.push(url); return was(url, base); };
    await e.start('tracker.example.net:8443');
    assert.ok(asked.length > 0 && asked.every((u) => u.indexOf('http://' + OTHER + '/') === 0), JSON.stringify(asked));
    assert.deepStrictEqual(e.of('box'), [{ address: OTHER, name: NAME, was: 'tracker.example.net:8443' }]);
    assert.ok(e.last('channels').channels.length > 0);
    assert.ok(world);
  }));

test('find: a list larger than the limit (a megabyte) is not a channel list', { skip },
  () => withWorld({ found: [], config: { listMaxBytes: 300 } }, async (e) => {
    await e.start(WRONG);
    assert.deepStrictEqual(e.of('error').map((x) => x.code), ['NO_CHANNEL_LIST']);
    assert.match(e.of('error')[0].detail, /bytes are not a channel list/);
    assert.strictEqual(e.of('channels').length, 0);
  }));

test('find: the box found has no channels either: its error, and no second search', { skip },
  () => withWorld({ found: [OTHER], lists: { [WRONG]: 'dead' }, otherChannels: [] }, async (e, world, r) => {
    await e.start(WRONG);
    assert.deepStrictEqual(e.of('box'), [{ address: OTHER, name: NAME, was: WRONG }]);
    await e.wait((m) => m.type === 'error', 10000, 'the error of the found box');
    assert.deepStrictEqual(e.of('error').map((x) => x.code), ['DVBC_UNAVAILABLE']);
    assert.match(e.of('error')[0].detail, /192\.168\.0\.1/);
    assert.ok(r.questions <= 2, r.questions + ' questions');
    assert.strictEqual(e.engine.real.snapshot().box, OTHER);
  }));

test('find: an empty list at the address in use also starts the search (a FRITZ!Box without cable TV as the router)', { skip },
  () => withWorld({ found: [OTHER], lists: { [env.BOX]: 'empty' } }, async (e) => {
    await e.start('');
    assert.deepStrictEqual(e.of('error'), []);
    assert.deepStrictEqual(e.of('box'), [{ address: OTHER, name: NAME, was: env.BOX }]);
    assert.ok(e.last('channels').channels.length > 0);
    assert.strictEqual(e.engine.real.snapshot().list.found.why, 'DVBC_UNAVAILABLE');
  }));

test('find: with findBox off nothing is asked', { skip },
  () => withWorld({ found: [OTHER], lists: { [WRONG]: 'dead' }, config: { findBox: false } }, async (e, world, r) => {
    await e.start(WRONG);
    assert.deepStrictEqual(e.of('box'), []);
    assert.deepStrictEqual(e.of('error').map((x) => x.code), ['BOX_UNREACHABLE']);
    assert.strictEqual(r.questions, 0);
  }));
