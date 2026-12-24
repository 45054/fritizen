// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Tests of js/core.js with wasm/channel_core.wasm (built by channel_core/build.sh).
// Without the module the wasm tests are skipped, so `make test` works without Rust.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadCore } = require('../js/core.js');
const si = require('./core.si.js');

const WASM = path.join(__dirname, '..', 'wasm', 'channel_core.wasm');
const skip = fs.existsSync(WASM) ? false : 'wasm/channel_core.wasm missing – build it with channel_core/build.sh';

const NOW = 1766000000; // seconds
const NOW_MS = NOW * 1000;

function url(freq, pids) {
  return 'rtsp://192.168.178.1:554/?avm=1&freq=' + freq +
    '&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=0,16,17,18,20,' + pids;
}

const TV = '#EXTM3U\n' +
  '#EXTINF:0,Das Erste HD\n#EXTVLCOPT:network-caching=1000\n' + url(314, '5100,5101,5102') + '\n' +
  '#EXTINF:0,arte HD\n#EXTVLCOPT:network-caching=1000\n' + url(314, '5200,5201') + '\n' +
  '#EXTINF:0,ZDF HD\n#EXTVLCOPT:network-caching=1000\n' + url(322, '650,6110') + '\n' +
  '#EXTINF:0,ProSieben\n#EXTVLCOPT:network-caching=1000\n' + url(466, '3000,3001') + '\n';
const RADIO = '#EXTM3U\n#EXTINF:0,Bayern 1\n' + url(610, '7000,7001') + '\n';

let core;
test.before(async () => {
  if (!skip) core = await loadCore(fs.readFileSync(WASM));
});

test('core.js is a classic script that defines FTV.loadCore without module', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'core.js'), 'utf8');
  // a worker-like global: no module, no require, no window or document
  const context = { TextEncoder, TextDecoder, WebAssembly, Uint8Array, ArrayBuffer, Promise, JSON, Math, Date, Object, Error, String, Array };
  context.self = context;
  vm.createContext(context);
  vm.runInContext(source, context);
  assert.strictEqual(typeof context.FTV.loadCore, 'function');
  assert.strictEqual(typeof context.FTV.CoreError, 'function');
});

test('the module has no imports', { skip }, () => {
  const module = new WebAssembly.Module(fs.readFileSync(WASM));
  assert.deepStrictEqual(WebAssembly.Module.imports(module), []);
  const exports = WebAssembly.Module.exports(module).map((e) => e.name);
  for (const name of ['memory', 'cc_alloc', 'cc_free', 'cc_feed', 'cc_changes', 'cc_parse_m3u']) {
    assert.ok(exports.includes(name), name);
  }
});

test('loadCore accepts a path and a compiled module', { skip }, async () => {
  const fromPath = await loadCore(WASM);
  assert.strictEqual(fromPath.parseM3u('#EXTM3U\n').length, 0);
  const fromModule = await loadCore(new WebAssembly.Module(fs.readFileSync(WASM)));
  assert.strictEqual(fromModule.parseM3u('').length, 0);
});

test('parseM3u: UTF-8 list', { skip }, () => {
  const channels = core.parseM3u(Buffer.from(TV, 'utf8'));
  assert.strictEqual(channels.length, 4);
  assert.deepStrictEqual(channels[0], { name: 'Das Erste HD', url: url(314, '5100,5101,5102') });
});

test('parseM3u: ISO-8859-1, BOM, CRLF, missing names and control codes', { skip }, () => {
  const latin1 = Buffer.from('#EXTM3U\n#EXTINF:0,BR Fernsehen S\xfcd HD\nrtsp://x/?freq=338\n', 'latin1');
  assert.strictEqual(core.parseM3u(latin1)[0].name, 'BR Fernsehen Süd HD');

  const bom = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]),
    Buffer.from('#EXTM3U\r\n#EXTINF:0,Bremen Vier\r\nrtsp://x/?freq=410\r\n\r\nrtsp://x/?freq=330\r\n')]);
  assert.deepStrictEqual(core.parseM3u(bom), [
    { name: 'Bremen Vier', url: 'rtsp://x/?freq=410' },
    { name: 'rtsp://x/?freq=330', url: 'rtsp://x/?freq=330' },
  ]);

  // a UTF-8 BOM in front of ISO-8859-1 text
  const bomLatin1 = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), latin1]);
  assert.strictEqual(core.parseM3u(bomLatin1)[0].name, 'BR Fernsehen Süd HD');

  const emphasis = '#EXTM3U\n#EXTINF:0,\u0086ROCK ANT\u0087ENNE\nrtsp://x/?freq=1\n';
  assert.strictEqual(core.parseM3u(emphasis)[0].name, 'ROCK ANTENNE');
  assert.deepStrictEqual(core.parseM3u(''), []);
});

test('parseM3u: a login page is not a channel list', { skip }, () => {
  assert.throws(() => core.parseM3u('<!DOCTYPE html><html><body>Login</body></html>'),
    (e) => e.code === 'NO_CHANNEL_LIST');
});

test('planLists: requests and 404 fallbacks', { skip }, () => {
  const plan = core.planLists('', { separate: false, radio: true });
  assert.strictEqual(plan.base, 'http://fritz.box/');
  assert.deepStrictEqual(plan.steps.map((s) => s.url), [
    'http://fritz.box/dvb/m3u/tv.m3u', 'http://fritz.box/dvb/m3u/radio.m3u']);
  assert.deepStrictEqual(plan.steps[0].on404.map((r) => r.list), ['hd', 'sd']);
  assert.strictEqual(plan.hint.url, 'http://fritz.box/dvb/m3u/tvhd.m3u');
  assert.strictEqual(plan.connectTimeoutMs, 5000);

  const separate = core.planLists('http://192.168.178.1:8080/x', { separate: true, radio: false });
  assert.deepStrictEqual(separate.steps.map((s) => s.url), [
    'http://192.168.178.1:8080/dvb/m3u/tvhd.m3u', 'http://192.168.178.1:8080/dvb/m3u/tvsd.m3u']);
  assert.strictEqual(separate.hint, null);
  assert.strictEqual(core.planLists('[fd00::1]', {}).base, 'http://[fd00::1]/');
  assert.throws(() => core.planLists('fritz box', {}), (e) => e.code === 'INVALID_ADDRESS');
});

test('buildChannels: numbering, kind, short labels', { skip }, () => {
  const built = core.buildChannels({ tv: TV, radio: Buffer.from(RADIO) }, { separate: false, radio: true }, NOW_MS);
  assert.deepStrictEqual(built.channels.map((c) => c.num), [1, 2, 3, 4, 201]);
  assert.deepStrictEqual(built.channels.map((c) => c.short), ['ERSTE', 'arte', 'ZDF', 'Pro7', 'B1']);
  assert.deepStrictEqual(built.channels.map((c) => c.kind), ['hd', 'hd', 'hd', 'sd', 'radio']);
  assert.strictEqual(built.lists.all.length, 4);
  assert.strictEqual(built.lists.radio.length, 1);
  assert.deepStrictEqual(built.lists.hd, []);
  assert.deepStrictEqual(built.muxes.map((m) => m.key),
    ['314/dvbc/256qam/6900', '322/dvbc/256qam/6900', '466/dvbc/256qam/6900', '610/dvbc/256qam/6900']);
  assert.strictEqual(built.muxes[0].scanUrl,
    'rtsp://192.168.178.1:554/?avm=1&freq=314&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=0,16,17,18,20');
  const erste = built.channels[0];
  assert.strictEqual(erste.id, url(314, '5100,5101,5102').split('?')[1]);
  assert.deepStrictEqual(erste.pids, [5100, 5101, 5102]);
  assert.strictEqual(erste.logo, undefined, 'logo candidates are the worker\'s matter (js/logo-names.js)');

  const separate = core.buildChannels({ hd: TV, sd: RADIO.replace('Bayern 1', 'Sat.1') }, { separate: true, radio: true }, NOW_MS);
  assert.deepStrictEqual(separate.channels.map((c) => c.num), [1, 2, 3, 4, 101]);
  assert.deepStrictEqual(separate.lists.all, []);

  assert.throws(() => core.buildChannels({ tv: '<html>' }, {}), (e) => e.code === 'NO_CHANNEL_LIST' && /^tv: /.test(e.detail));
});

test('synthetic SI: now/next for a channel', { skip }, () => {
  const built = core.buildChannels({ tv: TV, radio: RADIO }, { separate: false, radio: true }, NOW_MS);
  const erste = built.channels[0].id;
  const arte = built.channels[1].id;
  assert.deepStrictEqual(core.tune(erste, NOW_MS), { mux: '314/dvbc/256qam/6900' });

  const service = (sid) => ({ onid: 0x85, tsid: 0x0401, sid });
  const packets = si.concat([
    si.packetize(0, [si.patSection(0x0401, [[0, 0x10], [0x2841, 5100], [0x2842, 5200]])], 0),
    si.packetize(0x11, [si.sdtSection(0x85, 0x0401, [[0x2841, 'Das Erste HD'], [0x2842, 'arte HD']])], 0),
    si.packetize(0x12, [
      si.eitSection(0x4E, service(0x2841), 0, [si.event(1, NOW - 600, 1800, 'Tagesschau', 'Nachrichten')]),
      si.eitSection(0x4E, service(0x2841), 1, [si.event(2, NOW + 1200, 900, 'Wetter', '')]),
      si.eitSection(0x4E, service(0x2842), 0, [si.event(3, NOW - 60, 3600, 'Doku', '')]),
      si.eitSection(0x4E, service(0x2842), 1, [si.event(4, NOW + 3540, 3600, 'Film', '')]),
    ], 0),
    si.packetize(0x14, [si.tdtSection(NOW)], 0),
  ]);
  // also padding packets of another PID, more than one feed chunk in total
  const padding = new Uint8Array(188 * 400);
  for (let i = 0; i < padding.length; i += 188) {
    padding[i] = 0x47; padding[i + 1] = 0x1F; padding[i + 2] = 0xFF; padding[i + 3] = 0x10;
  }
  const changes = core.feed(si.concat([padding, packets]), NOW_MS);
  assert.deepStrictEqual(changes.map((c) => c.type), ['service', 'service', 'epg', 'epg', 'mux', 'time']);
  assert.deepStrictEqual(changes[0], {
    type: 'service', channelId: erste, onid: 0x85, tsid: 0x0401, sid: 0x2841, scrambled: false, sdtName: 'Das Erste HD',
  });
  assert.strictEqual(changes[4].complete, true);
  assert.strictEqual(changes[5].utc, NOW_MS);

  const epg = core.epgFor(erste, NOW_MS, 8);
  assert.strictEqual(epg.status, 'pf');
  assert.deepStrictEqual(epg.events.map((e) => [e.title, e.start, e.end]), [
    ['Tagesschau', (NOW - 600) * 1000, (NOW + 1200) * 1000],
    ['Wetter', (NOW + 1200) * 1000, (NOW + 2100) * 1000],
  ]);
  assert.strictEqual(epg.events[0].desc, 'Nachrichten');
  const nowNext = core.nowNext(arte, NOW_MS);
  assert.strictEqual(nowNext.now.title, 'Doku');
  assert.strictEqual(nowNext.next.title, 'Film');
  assert.strictEqual(core.status(erste, NOW_MS).service.sid, 0x2841);

  // the same packets again change nothing; the frozen empty array is returned
  const again = core.feed(packets, NOW_MS + 100);
  assert.strictEqual(again.length, 0);

  // the sweep: the tuned multiplex is complete, the next one is missing
  const muxes = core.muxStatus(NOW_MS);
  assert.strictEqual(muxes[0].tuned, true);
  assert.strictEqual(muxes[0].complete, true);
  // 3.5 s after the last new present/following section
  assert.strictEqual(muxes[0].deadline, NOW_MS + 3500);
  assert.deepStrictEqual(core.nextScan(NOW_MS, {}).mux, '322/dvbc/256qam/6900');
  assert.deepStrictEqual(core.nextScan(NOW_MS, { '322/dvbc/256qam/6900': NOW_MS + 1000 }).mux, '466/dvbc/256qam/6900');
  core.untune(NOW_MS + 3000);
  assert.strictEqual(core.status(erste, NOW_MS).lastScan, NOW_MS + 3000);
  assert.strictEqual(core.session(), null);
});

test('exportStore/importStore round trip into a second instance', { skip }, async () => {
  const exported = core.exportStore();
  assert.strictEqual(typeof exported, 'string');
  const other = await loadCore(fs.readFileSync(WASM));
  other.buildChannels({ tv: TV }, { separate: false, radio: false }, NOW_MS);
  const counts = other.importStore(exported, NOW_MS + 60000);
  assert.ok(counts.services >= 2 && counts.channels >= 2 && counts.muxes === 1, JSON.stringify(counts));
  const erste = other.parseM3u(TV)[0].url.split('?')[1];
  assert.strictEqual(other.nowNext(erste, NOW_MS + 60000).now.title, 'Tagesschau');
  // an object works as well; ended programmes are dropped on import
  other.importStore(JSON.parse(exported), (NOW + 1300) * 1000);
  assert.strictEqual(other.nowNext(erste, (NOW + 1300) * 1000).now.title, 'Wetter');
  assert.throws(() => other.importStore('not json', NOW_MS), (e) => e.code === 'BAD_SNAPSHOT');
  assert.strictEqual(other.nowNext(erste, (NOW + 1300) * 1000).now.title, 'Wetter');
});
