// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Helper of test/engine.*.test.js and dev/engine-run.js (no tests here): the real engine
// (js/engine.js) against the relay service (service/lib/service.js) on a fake box
// (service/test/lib/fakebox.js), with the channel lists served by a small HTTP server and
// a fake AVPlay (dev/fake-tv.js). Everything on 127.0.0.1; nothing goes to a real box.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { FakeBox } = require('../service/test/lib/fakebox.js');
const { createService } = require('../service/lib/service.js');
const httpapi = require('../service/lib/httpapi.js');
const synth = require('../service/test/lib/synth.js');
const si = require('./core.si.js');

const ROOT = path.join(__dirname, '..');
const WASM = path.join(ROOT, 'wasm', 'channel_core.wasm');
const BOX = '192.168.178.1';

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitFor(cond, timeoutMs, what) {
  const t0 = Date.now();
  for (;;) {
    const v = cond();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error('timed out after ' + timeoutMs + ' ms waiting for ' + (what || 'a condition'));
    await sleep(20);
  }
}

// host: the address the list names (default: the box's)
function tuneUrl(freq, pids, host) {
  return 'rtsp://' + (host || BOX) + ':554/?avm=1&freq=' + freq + '&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=' + pids.join(',');
}

// TS packets of a buffer without the ones of `pid`.
function dropPid(buf, pid) {
  const out = [];
  for (let o = 0; o + 188 <= buf.length; o += 188) {
    const p = ((buf[o + 1] & 0x1f) << 8) | buf[o + 2];
    if (p !== pid) out.push(buf.subarray(o, o + 188));
  }
  return Buffer.concat(out);
}

// EIT present/following of the synthetic service (synth.js: program 0x2b66, tsid 0x0441,
// onid 1), now and next relative to the wall clock, every `every` packets.
function withEit(buf, title, every) {
  const now = Math.floor(Date.now() / 1000);
  const svc = { tsid: 0x0441, onid: 0x0001, sid: 0x2b66 };
  const eit = Buffer.from(si.concat([si.packetize(0x12, [
    si.eitSection(0x4E, svc, 0, [si.event(101, now - 600, 3600, title + ' jetzt', 'Beschreibung')]),
    si.eitSection(0x4E, svc, 1, [si.event(102, now + 3000, 1800, title + ' danach', '')])
  ], 0)]));
  const base = dropPid(buf, 0x12);
  const parts = [];
  for (let o = 0, n = 0; o < base.length; o += 188, n++) {
    if (n % every === 0) parts.push(eit);
    parts.push(base.subarray(o, o + 188));
  }
  return Buffer.concat(parts);
}

// The synthetic channels: { name, freq, pids, source, kind }
function synthChannels() {
  const hd = synth.channel({
    video: 'h264', v: { width: 1280, height: 720, interlaced: false, fps: 50, aspect: '16:9' }, seconds: 2, teletext: true,
    audio: [{ pid: 0x102, type: 0x04, lang: 'deu', audioType: 0 }, { pid: 0x103, type: 0x04, lang: 'deu', audioType: 3 }]
  });
  const sd = synth.channel({
    video: 'mpeg2', v: { width: 720, height: 576, interlaced: true, fps: 25, aspect: '4:3' }, seconds: 2,
    audio: [{ pid: 0x102, type: 0x04, lang: 'deu', audioType: 0 }]
  });
  const radio = synth.channel({ video: null, seconds: 2, audio: [{ pid: 0x102, type: 0x11, lang: 'deu', audioType: 0 }] });
  return [
    { name: 'Test HD', freq: 330, kind: 'tv', pids: [0, 16, 17, 18, 20, 0x100, 0x101, 0x102, 0x103, 0x104], source: { data: withEit(hd.data, 'HD', 400), bps: hd.bps } },
    { name: 'Test HD Zwei', freq: 330, kind: 'tv', pids: [0, 16, 17, 18, 20, 0x100, 0x101, 0x102], source: null },
    { name: 'Test SD', freq: 346, kind: 'tv', pids: [0, 16, 17, 18, 20, 0x100, 0x101, 0x102], source: { data: withEit(sd.data, 'SD', 400), bps: sd.bps } },
    { name: 'Test Belegt', freq: 354, kind: 'tv', pids: [0, 16, 17, 18, 20, 0x100, 0x101, 0x102], source: 'busy' },
    { name: 'Test Radio', freq: 306, kind: 'radio', pids: [0, 16, 17, 18, 20, 0x100, 0x102], source: { data: withEit(radio.data, 'Radio', 100), bps: radio.bps } }
  ];
}

// The recordings in fixtures/ (never committed), if present: the stream as the box sent it.
function fixturesDir() {
  const cands = [];
  if (process.env.FIXTURES_DIR) cands.push(path.resolve(process.env.FIXTURES_DIR));
  cands.push(path.join(ROOT, 'fixtures'));
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(ROOT, '.git'), 'utf8'));
    if (m) cands.push(path.resolve(path.resolve(ROOT, m[1].trim()), '..', '..', '..', 'fixtures'));
  } catch (e) { /* not a worktree */ }
  for (const d of cands) if (fs.existsSync(path.join(d, 'h264-720p50-daserste.ts'))) return d;
  return null;
}

// PIDs a box URL for a recording would list: all PIDs in the file except null packets.
function pidsOf(buf) {
  const seen = new Set();
  for (let o = 0; o + 188 <= buf.length; o += 188) seen.add(((buf[o + 1] & 0x1f) << 8) | buf[o + 2]);
  seen.delete(0x1fff);
  return Array.from(seen).sort((a, b) => a - b);
}

function fixtureChannels(dir) {
  const list = [
    ['Das Erste HD', 330, 'tv', 'h264-720p50-daserste'],
    ['ProSieben', 346, 'tv', 'mpeg2-576i-prosieben'],
    ['QVC HD', 354, 'tv', 'h264-1080i-qvchd'],
    ['Lilo.TV', 362, 'tv', 'h264-576i-lilotv'],
    ['Bayern 1', 306, 'radio', 'radio-aaclatm-bayern1']
  ];
  const out = [];
  for (const [name, freq, kind, slug] of list) {
    const file = path.join(dir, slug + '.ts');
    if (!fs.existsSync(file)) continue;
    const data = fs.readFileSync(file);
    const seconds = Number((/Duration: (\d+):(\d+):([\d.]+)/.exec(fs.readFileSync(path.join(dir, slug + '.ffprobe.txt'), 'utf8')) || [0, 0, 0, 20]).slice(1).reduce((a, x) => a * 60 + Number(x), 0)) || 20;
    out.push({ name, freq, kind, pids: pidsOf(data), source: { data, bps: Math.round(data.length * 8 / seconds) }, slug });
  }
  return out;
}

function m3u(channels) {
  return '#EXTM3U\n' + channels.map((c) => '#EXTINF:0,' + c.name + '\n#EXTVLCOPT:network-caching=1000\n' + tuneUrl(c.freq, c.pids, c.host) + '\n').join('');
}

// A server for the lists (/dvb/m3u/*.m3u) and, with `staticRoot`, files below it.
// extra(req, res) may answer other paths (returns true when it did).
function listServer(channels, opts) {
  opts = opts || {};
  const tv = m3u(channels.filter((c) => c.kind === 'tv'));
  const radio = m3u(channels.filter((c) => c.kind === 'radio'));
  const hits = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    hits.push(req.method + ' ' + u.pathname);
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (u.pathname === '/dvb/m3u/tv.m3u') { res.setHeader('Content-Type', 'audio/x-mpegurl'); res.end(tv); return; }
    if (u.pathname === '/dvb/m3u/radio.m3u') { res.setHeader('Content-Type', 'audio/x-mpegurl'); res.end(radio); return; }
    if (opts.extra && opts.extra(req, res, u)) return;
    if (opts.staticRoot) {
      const file = path.join(opts.staticRoot, path.normalize(decodeURIComponent(u.pathname)).replace(/^(\.\.[/\\])+/, ''));
      if (file.indexOf(opts.staticRoot) === 0 && fs.existsSync(file) && fs.statSync(file).isFile()) {
        const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
        res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store');
        fs.createReadStream(file).pipe(res);
        return;
      }
    }
    res.statusCode = 404;
    res.end('not found');
  });
  return new Promise((resolve) => server.listen(opts.port || 0, '127.0.0.1', () => resolve({
    server, hits, port: server.address().port, base: 'http://127.0.0.1:' + server.address().port + '/',
    close: () => new Promise((r) => { server.closeAllConnections ? server.closeAllConnections() : null; server.close(() => r()); })
  })));
}

// Fake box + service + list server. opts: { channels, svc (service options), box (fake box options), port, listServer,
//   quit: how a service that ends itself (POST /quit, its idle exit) goes away:
//     'tv' (default): as on the TV (Node 12): it goes on answering for
//       quitLingerMs (1100) after its shutdown, on the connections already open and here on new
//       ones too (its own HTTP handler on the same port: /ping and /status with its old start
//       time, a hello in state idle "shutdown: ..."), then every connection is reset; a launch
//       asked for meanwhile starts the new one after that (askWhileEnding 'drop': it is lost)
//     'at-once': gone at its shutdown }
async function startWorld(opts) {
  opts = opts || {};
  const channels = opts.channels || synthChannels();
  const sources = {};
  for (const c of channels) if (c.source && sources[c.freq] === undefined) sources[c.freq] = c.source;
  const box = await new FakeBox(Object.assign({ sources }, opts.box || {})).start();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fritizen-engine-test-'));
  const events = [];
  function makeService(port) {
    let me = null;
    me = createService(Object.assign({
      box: BOX,
      connect: { host: '127.0.0.1', port: box.port },
      listen: [{ host: '127.0.0.1', port: port }],
      stateDir: dir,
      allowOrigins: ['*'],
      onEvent: (ev) => events.push(ev),
      // POST /quit (or any shutdown): the service goes, as on the TV (opts.quit); a late world
      // starts it again when the page asks
      onQuit: (reason) => world.quitBy(me, reason)
    }, opts.svc || {}));
    return me;
  }
  async function startService(port) {
    const svc = makeService(port);
    await new Promise((resolve, reject) => svc.start((err) => (err ? reject(err) : resolve())));
    // Node 12 (the TV) keeps idle keep-alive connections when a server is closed; newer Node
    // closes them in close(): keep them, as on the TV
    for (const srv of svc.servers || []) srv.closeIdleConnections = () => {};
    return svc;
  }
  const world = { box, dir, events, channels, quiet: 0, ending: null, endings: [] };
  const QUIT = opts.quit || 'tv';
  const LINGER_MS = typeof opts.quitLingerMs === 'number' ? opts.quitLingerMs : 1100;
  // the service `svc` has shut itself down (or a test did: world.quiet)
  world.quitBy = (svc, reason) => {
    if (world.quiet || QUIT === 'at-once' || svc !== world.svc) {
      // gone at once: its kept connections too (startService keeps them, as Node 12 does)
      for (const srv of svc.servers || []) { try { if (srv.closeAllConnections) srv.closeAllConnections(); } catch (e) { /* ignore */ } }
      if (svc === world.svc) world.dead = true;
      return;
    }
    const E = world.ending = { svc, reason: String(reason || ''), at: Date.now(), asks: [], ghost: null, sockets: new Set(), goneAt: null };
    world.endings.push(E);
    const ghost = http.createServer((req, res) => httpapi.handle(svc, req, res, { host: '127.0.0.1', port: world.port }));
    ghost.on('connection', (sock) => { E.sockets.add(sock); sock.on('close', () => E.sockets.delete(sock)); });
    const listen = (tries) => {
      ghost.once('error', (e) => { if (tries > 0 && e.code === 'EADDRINUSE') setTimeout(() => listen(tries - 1), 20); });
      ghost.listen(world.port, '127.0.0.1');
    };
    setImmediate(() => listen(10));
    E.ghost = ghost;
    setTimeout(() => {
      // the end of it: every connection reset, the port free
      for (const c of svc.eventClients.slice()) { try { c.res.socket.destroy(); } catch (e) { /* ignore */ } }
      for (const sock of E.sockets) sock.destroy();
      for (const srv of svc.servers || []) { try { if (srv.closeAllConnections) srv.closeAllConnections(); } catch (e) { /* ignore */ } }
      ghost.close(() => {
        E.goneAt = Date.now();
        if (world.ending === E) world.ending = null;
        world.dead = true;
        const asks = E.asks.slice();
        if (asks.length && opts.askWhileEnding !== 'drop') world.ask(asks[0] + ' (asked while the old one ended)');
      });
    }, LINGER_MS);
  };
  world.svc = await startService(opts.port || 0);
  world.port = world.svc.listenResults[0].port;
  world.serviceBase = 'http://127.0.0.1:' + world.port;
  world.lists = await listServer(channels, opts.listServer);
  world.methods = () => box.log().map((r) => r.method);
  // the service dies and a new one starts on the same port (startedAt changes)
  world.restartService = async (gapMs) => {
    if (!world.dead) { world.quiet += 1; await new Promise((resolve) => world.svc.shutdown('test restart', resolve)); world.quiet -= 1; }
    world.dead = false;
    await sleep(gapMs || 0);
    world.svc = await startService(world.port);
  };
  world.killService = () => { world.quiet += 1; return new Promise((resolve) => world.svc.shutdown('test kill', resolve)).then(() => { world.quiet -= 1; world.dead = true; }); };
  // The service as on the TV: not running until the page asks for it (tizen.application.launch*;
  // the fake tizen tells this process through `launchUrl`, see serviceAsk), then listening
  // `delayMs` later. Measured on the TV from the launch to the first answered ping: 1.2-2.2 s.
  // world.lateInfo: { delayMs, asks: [{ at, via, dead }], starts: [{ at, askedAt }] }
  world.late = async (delayMs) => {
    await world.killService();
    world.lateInfo = { delayMs, asks: [], starts: [] };
  };
  world.ask = (via) => {
    const L = world.lateInfo;
    if (!L) return;
    const at = Date.now();
    L.asks.push({ at, via: String(via || '').slice(0, 60), dead: !!world.dead, ending: !!world.ending });
    if (world.ending) { world.ending.asks.push(String(via || '')); return; }
    if (!world.dead || world.starting) return;
    world.starting = world.restartService(L.delayMs).then(() => { L.starts.push({ at: Date.now(), askedAt: at }); world.starting = null; },
      (e) => { L.starts.push({ at: Date.now(), askedAt: at, error: String(e && e.message || e) }); world.starting = null; });
  };
  // a minimal tizen whose service launches reach world.ask (a late world starts the service)
  world.tizen = () => ({
    ApplicationControl: function (op) { this.operation = op; },
    application: {
      launchAppControl: (ctl, id, ok) => { world.ask('appcontrol'); if (ok) setTimeout(ok, 10); },
      launch: (id, ok) => { world.ask('launch'); if (ok) setTimeout(ok, 10); }
    }
  });
  world.close = async () => {
    if (world.ending && world.ending.ghost) { for (const sock of world.ending.sockets) sock.destroy(); try { world.ending.ghost.close(); } catch (e) { /* ignore */ } }
    world.quiet += 1;
    if (!world.dead) await new Promise((resolve) => world.svc.shutdown('test end', resolve));
    await world.lists.close();
    await box.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  };
  return world;
}

// For the page servers of the desktop runs: the fake tizen's launch request (POST launchUrl).
// -> true when it was that request
const LAUNCH_PATH = '/__service-launch';
function serviceAsk(world, req, res, u) {
  if (u.pathname !== LAUNCH_PATH) return false;
  const parts = [];
  req.on('data', (d) => parts.push(d));
  req.on('end', () => {
    let via = '';
    try { via = JSON.parse(Buffer.concat(parts).toString('utf8')).via; } catch (e) { /* ignore */ }
    world.ask(via);
    res.end('ok');
  });
  return true;
}

// The late start for a run's checks: { delayMs, asks, starts, firstAskAt, startedAt, firstSetupAt,
// ok } (ok: the page asked, the service listened delayMs later, the first SETUP came after it;
// 2 ms less count too: a timer and the wall clock round differently)
function lateSummary(world, boxLog) {
  const L = world.lateInfo;
  if (!L) return { delayMs: 0, ok: true, info: 'the service ran from the start (--late-ms 0)' };
  const ask = L.asks[0] || null, start = L.starts[0] || null;
  const setup = (boxLog || world.box.log()).find((r) => r.method === 'SETUP') || null;
  const ok = !!(ask && start && !start.error && start.at - ask.at >= L.delayMs - 2 && (!setup || setup.t >= start.at));
  const info = !ask ? 'the page never asked for the service' : 'asked ' + L.asks.length + 'x (' + L.asks.map((a) => a.via + (a.dead ? '' : ' (running)')).join(', ') + '), ' +
    (start ? 'listening ' + (start.at - ask.at) + ' ms after the first ask' + (start.error ? ' FAILED ' + start.error : '') : 'never started') +
    (setup ? ', first SETUP ' + (setup.t - ask.at) + ' ms after it' : ', no SETUP');
  return { delayMs: L.delayMs, asks: L.asks.length, starts: L.starts.length, ok, info };
}

// A document stand-in for the engine's visibility handling.
function fakeDoc() {
  const listeners = {};
  return {
    hidden: false,
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener(type, fn) { const l = listeners[type] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
    setHidden(h) { this.hidden = h; (listeners.visibilitychange || []).slice().forEach((fn) => fn()); }
  };
}

// A stand-in for js/engine/keep.js: the snapshot in memory. saves: [{ at, bytes, muxes, read }]
function memKeep() {
  const k = { rec: null, saves: [], loads: 0 };
  k.load = () => { k.loads += 1; return Promise.resolve(k.rec ? { bytes: k.rec.bytes.slice(0), at: k.rec.at, muxes: k.rec.muxes, read: k.rec.read } : null); };
  k.save = (bytes, info) => {
    k.rec = { bytes: bytes.slice(0), at: info.at, muxes: info.muxes, read: info.read };
    k.saves.push({ at: info.at, bytes: bytes.byteLength, muxes: info.muxes, read: info.read });
    return Promise.resolve(true);
  };
  k.info = () => ({ available: true });
  return k;
}

// The engine on a world, with every message recorded. -> { engine, av, msgs, of(type), wait(pred) }
function startEngine(world, opts) {
  opts = opts || {};
  const FAKE = require('../dev/fake-tv.js');
  const createEngine = require('../js/engine.js');
  const av = FAKE.createAvPlay({ opts: Object.assign({ prepareBytes: 8 * 1024, runDelayMs: 100 }, opts.avplay || {}) });
  const doc = opts.doc || fakeDoc();
  const msgs = [];
  // webapis.network: none unless the test brings one (then NETWORK_DOWN can come)
  const network = opts.network || null;
  const engine = createEngine({
    avplay: av, doc: doc, wasm: fs.readFileSync(WASM), network, navigator: null, win: null,
    // tizen: none unless the test brings one (world.tizen(): launches reach world.ask)
    tizen: opts.tizen || null,
    // the programme data kept across starts: none unless the test brings a store (memKeep())
    keep: opts.keep || null,
    config: Object.assign({ serviceBase: world.serviceBase, listBase: world.lists.base, pingMs: 1000, minTuneGapMs: 0 }, opts.config || {}),
    onError: (e) => msgs.push({ type: 'handler-error', payload: String(e && e.stack || e), at: Date.now() })
  });
  ['channels', 'state', 'tracks', 'firstFrame', 'epg', 'signal', 'stats', 'error', 'sweepProgress', 'box', 'teletext', 'radiotext', 'subtitle'].forEach((type) => {
    engine.on(type, (payload) => msgs.push({ type, payload, at: Date.now() }));
  });
  const api = { engine, av, doc, msgs, network };
  api.of = (type) => msgs.filter((m) => m.type === type).map((m) => m.payload);
  api.last = (type) => { const l = api.of(type); return l.length ? l[l.length - 1] : null; };
  api.wait = (pred, ms, what) => waitFor(() => msgs.find((m, i) => i >= (api.mark || 0) && pred(m)), ms || 10000, what);
  api.since = () => msgs.slice(api.mark || 0);
  api.setMark = () => { api.mark = msgs.length; };
  api.channel = (name) => engine.real.channels().find((c) => c.name === name);
  api.boot = async () => {
    engine.send('init', { box: '', profile: 'fast' });
    engine.send('loadChannels', { separate: false, radio: true });
    await api.wait((m) => m.type === 'channels' || m.type === 'error', 15000, 'channels');
    return api.last('channels');
  };
  api.playing = (name, ms) => api.wait((m) => m.type === 'state' && m.payload.phase === 'playing' && m.payload.channelId === api.channel(name).id, ms || 15000, name + ' playing');
  return api;
}

// The name of the browser's processes (/proc/<pid>/stat) for the desktop runs that measure them:
// `chrome` for Google Chrome and for a Chromium whose binary has that name, else `chromium`.
function browserComm() {
  let name = process.env.CHROMIUM || 'chromium';
  try { name = fs.realpathSync(name); } catch (e) { /* a name in the path */ }
  return /chrome/.test(path.basename(name)) ? 'chrome' : 'chromium';
}

module.exports = { browserComm, LAUNCH_PATH, serviceAsk, lateSummary, ROOT, WASM, BOX, sleep, waitFor, tuneUrl, synthChannels, fixturesDir, fixtureChannels, m3u, listServer, startWorld, startEngine, fakeDoc, memKeep };
