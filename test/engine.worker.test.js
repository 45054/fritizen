// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// js/engine.worker.js as a Worker sees it: a worker-like global (importScripts, postMessage,
// onmessage, no document), loading js/core.js and js/engine/net.js next to it. Fed with list
// bytes and synthetic SI packets (test/core.si.js), it answers with channels and epg.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const si = require('./core.si.js');

const JS = path.join(__dirname, '..', 'js');
const WASM = path.join(__dirname, '..', 'wasm', 'channel_core.wasm');
const skip = fs.existsSync(WASM) ? false : 'wasm/channel_core.wasm missing – build it with `make core`';

function workerScope() {
  const out = [];
  const ctx = {
    TextEncoder, TextDecoder, WebAssembly, Uint8Array, ArrayBuffer, Promise, JSON, Math, Date, Object, Error, String, Array,
    TypeError, Number, Boolean, RegExp, setTimeout, clearTimeout, console, fetch, AbortController,
    // a `keep` message's bytes stay as they are (JSON would lose them)
    postMessage: (m) => out.push(Object.assign(JSON.parse(JSON.stringify(m)), m && m.bytes ? { bytes: m.bytes } : null))
  };
  ctx.self = ctx;
  ctx.importScripts = function () {
    for (const f of arguments) vm.runInContext(fs.readFileSync(path.join(JS, f), 'utf8'), ctx, { filename: f });
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(JS, 'engine.worker.js'), 'utf8'), ctx, { filename: 'engine.worker.js' });
  const send = (m) => ctx.onmessage({ data: m });
  const reply = async (id) => {
    for (let i = 0; i < 200; i++) {
      const r = out.find((m) => m.type === 'reply' && m.id === id);
      if (r) return r;
      await new Promise((res) => setTimeout(res, 10));
    }
    throw new Error('no reply ' + id);
  };
  return { ctx, out, send, reply };
}

function url(freq, pids) {
  return 'rtsp://192.168.178.1:554/?avm=1&freq=' + freq + '&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=0,16,17,18,20,' + pids;
}

test('engine.worker.js: loads its scripts by importScripts and wires onmessage', () => {
  const w = workerScope();
  assert.strictEqual(typeof w.ctx.onmessage, 'function');
  assert.strictEqual(typeof w.ctx.FTV.loadCore, 'function');
  assert.strictEqual(typeof w.ctx.FTV.net.openStream, 'function');
  assert.strictEqual(typeof w.ctx.FTV.logoNames.candidates, 'function');
  w.send({ type: 'nonsense', id: 1 });
  assert.strictEqual(w.out[0].ok, false);
  assert.strictEqual(w.out[0].error.code, 'BAD_MESSAGE');
});

test('engine.worker.js: plan, build, tables feed -> epg', { skip }, async () => {
  const w = workerScope();
  w.send({ type: 'init', id: 1, wasm: new Uint8Array(fs.readFileSync(WASM)).buffer, readMs: 400 });
  assert.strictEqual((await w.reply(1)).ok, true);
  w.send({ type: 'plan', id: 2, box: '192.168.178.1', settings: { separate: false, radio: false } });
  const plan = (await w.reply(2)).result;
  assert.strictEqual(plan.steps[0].url, 'http://192.168.178.1/dvb/m3u/tv.m3u');
  const tv = '#EXTM3U\n#EXTINF:0,Das Erste HD\n' + url(330, '5100,5101') + '\n#EXTINF:0,arte HD\n' + url(330, '5200,5201') + '\n';
  w.send({ type: 'build', id: 3, lists: { tv: new TextEncoder().encode(tv).buffer }, settings: { separate: false, radio: false } });
  const built = (await w.reply(3)).result;
  assert.deepStrictEqual(built.channels.map((c) => c.num + ' ' + c.name), ['1 Das Erste HD', '2 arte HD']);
  // where each channel's logo may be: made from its name and kind (js/logo-names.js)
  const base = 'https://tv.avm.de/tvapp/logos/';
  assert.deepStrictEqual(built.channels.map((c) => c.logo),
    [[base + 'hd/das_erste_hd.png', base + 'das_erste_hd.png'], [base + 'hd/arte_hd.png', base + 'arte_hd.png']]);
  const id = built.channels[0].id;
  // a tables session fed by the page (no url)
  w.send({ type: 'tables', id: 4, channelId: id, tuneId: 7 });
  assert.strictEqual((await w.reply(4)).result.mux, '330/dvbc/256qam/6900');
  const now = Math.floor(Date.now() / 1000);
  const svc = (sid) => ({ tsid: 0x0401, onid: 0x85, sid });
  const packets = si.concat([
    si.packetize(0, [si.patSection(0x0401, [[0, 0x10], [0x2841, 5100], [0x2842, 5200]])], 0),
    si.packetize(0x11, [si.sdtSection(0x85, 0x0401, [[0x2841, 'Das Erste HD'], [0x2842, 'arte HD']])], 0),
    si.packetize(0x12, [
      si.eitSection(0x4E, svc(0x2841), 0, [si.event(1, now - 600, 1800, 'Tagesschau', 'Nachrichten')]),
      si.eitSection(0x4E, svc(0x2841), 1, [si.event(2, now + 1200, 900, 'Wetter', '')]),
      si.eitSection(0x4E, svc(0x2842), 0, [si.event(3, now - 60, 3600, 'Doku', '')]),
      si.eitSection(0x4E, svc(0x2842), 1, [si.event(4, now + 3540, 3600, 'Film', '')])
    ], 0)
  ]);
  // split inside a packet: the worker keeps whole packets across chunks
  w.send({ type: 'feed', bytes: packets.slice(0, 1000).buffer });
  w.send({ type: 'feed', bytes: packets.slice(1000).buffer });
  for (let i = 0; i < 100 && !w.out.some((m) => m.type === 'tables' && m.event === 'end'); i++) await new Promise((r) => setTimeout(r, 20));
  const epg = w.out.filter((m) => m.type === 'epg');
  assert.deepStrictEqual(epg.map((m) => m.channelId === id ? 'erste' : 'arte').sort(), ['arte', 'erste']);
  const erste = epg.filter((m) => m.channelId === id).pop();
  assert.strictEqual(erste.status, 'pf');
  assert.deepStrictEqual(erste.events.map((e) => [e.title, e.desc]), [['Tagesschau', 'Nachrichten'], ['Wetter', '']]);
  assert.deepStrictEqual(Object.keys(erste.events[0]).sort(), ['desc', 'end', 'start', 'title']);
  const end = w.out.find((m) => m.type === 'tables' && m.event === 'end');
  // the session reads for its time, also after now/next of every channel came
  assert.strictEqual(end.reason, 'read');
  assert.ok(end.ms >= 400, 'read for ' + end.ms + ' ms');
  assert.strictEqual(end.complete, true);
  assert.strictEqual(end.read, true);
  assert.strictEqual(end.mux, '330/dvbc/256qam/6900');
  assert.strictEqual(end.tuneId, 7);
  assert.strictEqual(end.packets, packets.length / 188);
});

test('engine.worker.js: marks travel with the programmes and count as a change; numbers order the next list', { skip }, async () => {
  const w = workerScope();
  w.send({ type: 'init', id: 1, wasm: new Uint8Array(fs.readFileSync(WASM)).buffer, readMs: 60000 });
  await w.reply(1);
  const tv = '#EXTM3U\n#EXTINF:0,Das Erste HD\n' + url(330, '5100,5101') + '\n#EXTINF:0,arte HD\n' + url(330, '5200,5201') + '\n';
  const build = async (id, settings) => {
    w.send({ type: 'build', id, lists: { tv: new TextEncoder().encode(tv).buffer }, settings: Object.assign({ separate: false, radio: false }, settings) });
    return (await w.reply(id)).result;
  };
  const built = await build(2);
  assert.strictEqual(built.order, null, 'not asked for');
  const id = built.channels[0].id;
  w.send({ type: 'tables', id: 3, channelId: id, tuneId: 1 });
  await w.reply(3);
  const now = Math.floor(Date.now() / 1000);
  const eit = (version, more) => si.packetize(0x12, [si.eitSection(0x4E, { tsid: 0x0401, onid: 0x85, sid: 1 }, 0, [si.event(1, now - 600, 1800, 'Krimi', '', more)], version)], version - 1);
  const feed = (...p) => w.send({ type: 'feed', bytes: si.concat(p).slice().buffer });
  const erste = () => w.out.filter((m) => m.type === 'epg' && m.channelId === id);
  feed(si.packetize(0, [si.patSection(0x0401, [[1, 5100], [2, 5200]])], 0),
    si.packetize(0x11, [si.sdtSection(0x85, 0x0401, [[1, 'Das Erste HD'], [2, 'arte HD']])], 0),
    si.packetize(0x10, [si.nitSection(1, [[0x0401, 0x85, [[1, 50], [2, 7]]]])], 0), eit(1, []));
  assert.deepStrictEqual(erste().map((m) => Object.keys(m.events[0]).sort()), [['desc', 'end', 'start', 'title']]);
  feed(eit(2, si.content(0x11)));               // the same programme, now with a genre
  assert.deepStrictEqual(erste().map((m) => m.events[0].marks), [undefined, { genre: 0x11 }]);
  const again = await build(4, { numbers: true });
  assert.deepStrictEqual(again.order, { applied: true, numbers: 2, unread: 0 });
  assert.deepStrictEqual(again.channels.map((c) => c.num + ' ' + c.name), ['7 arte HD', '50 Das Erste HD']);
  assert.ok(w.out.some((m) => m.type === 'log' && /channel numbers of the network: 2/.test(JSON.stringify(m))));
});

test('engine.worker.js: a new channel list leaves the reading of the tables running', { skip }, async () => {
  const w = workerScope();
  w.send({ type: 'init', id: 1, wasm: new Uint8Array(fs.readFileSync(WASM)).buffer, readMs: 600 });
  await w.reply(1);
  const list = (rows) => new TextEncoder().encode('#EXTM3U\n' + rows.map((r) => '#EXTINF:0,' + r[0] + '\n' + url(r[1], r[2]) + '\n').join('')).buffer;
  const build = async (id, settings) => {
    w.send({ type: 'build', id, lists: { tv: list([['Das Erste HD', 330, '5100,5101']]), radio: list([['Radio Eins', 330, '5200,5201'], ['Radio Zwei', 338, '5300,5301']]) },
      settings: Object.assign({ separate: false, radio: false }, settings) });
    return (await w.reply(id)).result;
  };
  const feed = (...p) => w.send({ type: 'feed', bytes: si.concat(p).slice().buffer });
  const ends = () => w.out.filter((m) => m.type === 'tables' && m.event === 'end');
  const now = Math.floor(Date.now() / 1000);
  await build(2);
  w.send({ type: 'tables', id: 3, mux: '330/dvbc/256qam/6900', tuneId: 5 });
  await w.reply(3);
  feed(si.packetize(0, [si.patSection(0x0401, [[1, 5100], [2, 5200]])], 0),
    si.packetize(0x11, [si.sdtSection(0x85, 0x0401, [[1, 'Das Erste HD'], [2, 'Radio Eins']])], 0));
  // the setting is changed, then the rest of the tables comes
  const radio = (await build(4, { radio: true })).channels[1];
  assert.deepStrictEqual(ends(), []);
  feed(si.packetize(0x10, [si.nitSection(1, [[0x0401, 0x85, [[1, 50], [2, 601]]]])], 0),
    si.packetize(0x12, [si.eitSection(0x4E, { tsid: 0x0401, onid: 0x85, sid: 2 }, 0, [si.event(1, now - 600, 1800, 'Musik', '')])], 0));
  assert.deepStrictEqual(w.out.filter((m) => m.type === 'epg').map((m) => [m.channelId === radio.id, m.events[0].title]), [[true, 'Musik']]);
  for (let i = 0; i < 100 && !ends().length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepStrictEqual(ends().map((m) => [m.tuneId, m.reason, m.read]), [[5, 'read', true]]);
  const last = await build(6, { radio: true, numbers: true });
  assert.deepStrictEqual([last.order.numbers, last.channels.slice(0, 2).map((c) => c.num)], [2, [1, 201]], 'one of three channels is on a multiplex never read');

  // a list without the multiplex ends the reading
  w.send({ type: 'tables', id: 7, mux: '338/dvbc/256qam/6900', tuneId: 6 });
  await w.reply(7);
  await build(8);
  assert.deepStrictEqual(ends().slice(1).map((m) => [m.tuneId, m.reason, m.read]), [[6, 'list', false]]);
});

// Two multiplexes; the sweep's messages and the programme data kept across starts.
test('engine.worker.js: nextScan, a session by multiplex, keep and import', { skip }, async () => {
  const tv = '#EXTM3U\n#EXTINF:0,Das Erste HD\n' + url(330, '5100,5101') + '\n#EXTINF:0,ZDF HD\n' + url(346, '6100,6101') + '\n';
  const now = Math.floor(Date.now() / 1000);
  const svc = (sid) => ({ tsid: 0x0401, onid: 0x85, sid });
  const packets = si.concat([
    si.packetize(0, [si.patSection(0x0401, [[0, 0x10], [0x2841, 5100]])], 0),
    si.packetize(0x11, [si.sdtSection(0x85, 0x0401, [[0x2841, 'Das Erste HD']])], 0),
    si.packetize(0x12, [
      si.eitSection(0x4E, svc(0x2841), 0, [si.event(1, now - 600, 1800, 'Tagesschau', 'Nachrichten')]),
      si.eitSection(0x50, svc(0x2841), 0, [si.event(5, now + 20 * 3600, 1800, 'Morgen', 'in 20 Stunden')])
    ], 0)
  ]);
  const ended = async (w, n) => {
    for (let i = 0; i < 200 && w.out.filter((m) => m.type === 'tables' && m.event === 'end').length < n; i++) await new Promise((r) => setTimeout(r, 10));
    return w.out.filter((m) => m.type === 'tables' && m.event === 'end')[n - 1];
  };
  const start = async (keepEveryMs) => {
    const w = workerScope();
    w.send({ type: 'init', id: 1, wasm: new Uint8Array(fs.readFileSync(WASM)).buffer, readMs: 150, keepEveryMs });
    assert.strictEqual((await w.reply(1)).ok, true);
    return w;
  };
  const build = async (w, id) => {
    w.send({ type: 'build', id, lists: { tv: new TextEncoder().encode(tv).buffer }, settings: { separate: false, radio: false } });
    return (await w.reply(id)).result;
  };

  const w = await start(60000);
  const built = await build(w, 2);
  assert.strictEqual(built.muxes, 2);
  w.send({ type: 'nextScan', id: 3, retryAt: {} });
  const first = (await w.reply(3)).result;
  assert.deepStrictEqual([first.mux, first.reason, first.pending], ['330/dvbc/256qam/6900', 'missing', 2]);
  assert.match(first.scanUrl, /^rtsp:\/\/192\.168\.178\.1:554\/\?.*freq=330.*pids=0,16,17,18,20$/);
  // a multiplex the page has tried is passed over
  w.send({ type: 'nextScan', id: 4, retryAt: { '330/dvbc/256qam/6900': Date.now() + 60000 } });
  assert.deepStrictEqual((await w.reply(4)).result.mux, '346/dvbc/256qam/6900');
  w.send({ type: 'tables', id: 5, mux: 'nonsense', tuneId: 1 });
  assert.strictEqual((await w.reply(5)).error.code, 'UNKNOWN_MUX');

  // the first multiplex read by its key
  w.send({ type: 'tables', id: 6, mux: first.mux, tuneId: 11 });
  assert.deepStrictEqual((await w.reply(6)).result, { mux: first.mux, channels: 1 });
  w.send({ type: 'feed', bytes: packets.slice().buffer });
  const end = await ended(w, 1);
  assert.deepStrictEqual([end.tuneId, end.reason, end.read, end.mux], [11, 'read', true, first.mux]);
  const epg = w.out.filter((m) => m.type === 'epg').pop();
  assert.strictEqual(epg.status, 'full');
  assert.deepStrictEqual(epg.events.map((e) => e.title), ['Tagesschau', 'Morgen'], 'a programme 20 hours ahead is kept');
  // the programme data to keep: at once after the first session that brought something
  const keep = w.out.filter((m) => m.type === 'keep');
  assert.strictEqual(keep.length, 1);
  assert.deepStrictEqual([keep[0].muxes, keep[0].read], [2, 1]);
  assert.ok(keep[0].bytes instanceof ArrayBuffer && keep[0].bytes.byteLength > 100);
  w.send({ type: 'nextScan', id: 7, retryAt: {} });
  assert.deepStrictEqual([(await w.reply(7)).result.mux, 1], ['346/dvbc/256qam/6900', 1]);

  // a second session within keepEveryMs: no keep by itself, one when asked, none without news
  w.send({ type: 'tables', id: 8, mux: first.mux, tuneId: 12 });
  await w.reply(8);
  const later = si.concat([si.packetize(0x12, [si.eitSection(0x50, svc(0x2841), 1, [si.event(6, now + 30 * 3600, 1800, 'Danach', '')])], 0)]);
  w.send({ type: 'feed', bytes: later.slice().buffer });
  await ended(w, 2);
  assert.strictEqual(w.out.filter((m) => m.type === 'keep').length, 1);
  w.send({ type: 'keep', id: 9 });
  await w.reply(9);
  assert.strictEqual(w.out.filter((m) => m.type === 'keep').length, 2);
  w.send({ type: 'keep', id: 10 });
  await w.reply(10);
  assert.strictEqual(w.out.filter((m) => m.type === 'keep').length, 2);
  const snapshot = w.out.filter((m) => m.type === 'keep').pop().bytes;

  // a new start: the snapshot before the list; the build then sends what is known
  const w2 = await start(60000);
  w2.send({ type: 'import', id: 2, bytes: snapshot.slice(0) });
  const imported = (await w2.reply(2)).result;
  assert.deepStrictEqual([imported.channels, imported.muxes], [1, 1]);
  await build(w2, 3);
  const known = w2.out.filter((m) => m.type === 'epg');
  assert.strictEqual(known.length, 1);
  assert.deepStrictEqual(known[0].events.map((e) => e.title), ['Tagesschau', 'Morgen', 'Danach']);
  w2.send({ type: 'nextScan', id: 4, retryAt: {} });
  assert.strictEqual((await w2.reply(4)).result.mux, '346/dvbc/256qam/6900', 'the multiplex read before the start is not due');
  assert.strictEqual(w2.out.filter((m) => m.type === 'keep').length, 0);
  // not a snapshot: refused, the worker goes on
  w2.send({ type: 'import', id: 5, bytes: new TextEncoder().encode('{"nonsense":1}').buffer });
  assert.strictEqual((await w2.reply(5)).error.code, 'BAD_SNAPSHOT');
  w2.send({ type: 'epgFor', id: 6, channelId: known[0].channelId });
  assert.strictEqual((await w2.reply(6)).result.events.length, 3);
});

test('engine.worker.js: a list that is not M3U gives NO_CHANNEL_LIST', { skip }, async () => {
  const w = workerScope();
  w.send({ type: 'init', id: 1, wasm: new Uint8Array(fs.readFileSync(WASM)).buffer });
  await w.reply(1);
  w.send({ type: 'build', id: 2, lists: { tv: new TextEncoder().encode('<html>login</html>').buffer }, settings: {} });
  const r = await w.reply(2);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error.code, 'NO_CHANNEL_LIST');
});
