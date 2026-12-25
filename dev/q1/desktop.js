#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Desktop dry runs of the Q1 package (the measurements against the targets), without TV and box:
//   - the package as tools/tv-q1.sh builds it (built into a temporary folder for the run, or
//     --package <fritizen-q1.wgt>): its files as they are; only the receiver and probe addresses
//     and the shortened stretches are put over its configuration, and the fakes are added;
//   - the relay service on a fake box (test/engine.env.js) with the channels of the E3 dry
//     runs (dev/e3/desktop-u.js: recordings of fixtures/ or synthetic stand-ins) and three
//     more entries in the multiplexes of Das Erste HD and ProSieben, so that there are
//     changes inside a multiplex;
//   - the page with the fake AVPlay and a fake tizen (dev/fake-tv.js) in headless Chromium.
//     exit() of the fake tizen loads the page anew 800 ms later (on the TV the receiver
//     launches the app again); a service ended for a cold start is started when the new page
//     asks for it, --late-ms later, as on the TV;
//   - the app's stored values are filled with a user's values before the run (another channel,
//     a favourite, other settings): they must be the same after it.
// Runs (--run, comma-separated; default all):
//   full     every part with few steps: three starts (install, cold, warm), keys, list, home,
//            zap, the start before the long run and a long run of 20 minutes (scaled); OK on
//            the last screen closes the app; opened again it is the normal app (no posts,
//            the user's last channel)
//   user     only the zap part; OK on the remote during it ends the run (tuner released, report)
//   box      only the zap part; the box stops answering (RTSP and RTP) 1 s after the fourth
//            PLAY: one stop, 60 s (scaled) without a request, one status check, report "box"
//   hidden   only the long run; the page is hidden for 2 s during it (Home on the remote): the
//            stream stops, shown again the page loads anew and the long run goes on
//   still    the long run on one channel (FTV_Q1.soakStill, a sample every 20 s) and the part
//            `after`: no change and no use of the interface in the long run; then the app ends
//            and starts twice (the service left running, the service ended), samples after each
//   memory2  the parts about the TV's memory: idle, a short long run on one channel, rest, churn,
//            after, against a model of a TV whose memory moves (fakeMemory of
//            dev/e3/desktop-u.js). The engine's times that are real ones on the TV are shortened
//            with the run's scale (a copy at most every 18 s, tables read for 2 s), so that the
//            order of changes and copies is the TV's
//   memory2denied  the same, shorter, on a TV that lets the service read nothing but
//            /proc/<pid>/stat, and with a localStorage too small for the saved state
//   lost     the stream is lost (the fake box sends nothing more, so the engine gives up after its
//            12 s) and the app brings it back by its own countdown (10, 20, 40 s: real seconds, which
//            --scale does not shorten; the stretches are long enough for them): in the long run
//            its first new tune brings no data either, the second finds all receivers busy, the
//            third plays; in churn once so late that the planned change comes first, and once so
//            that the app's tune falls just before the planned change, which then has to wait
//   lostStart  the start before the long run and the change after it bring no picture, and the
//            driver closes the message at the beginning of the part: the app does not count, the
//            driver tries. Its first retry ends in a message without "Neu versuchen" (the fake
//            AVPlay refuses the format), the second plays
//   lostOff  FTV_Q1.retryMs 0, with channel changes and the use of the interface: the same beginning,
//            nothing goes to the box until the planned change; lost again, the app brings it back,
//            and the use of the interface that falls into its countdown is left out
//   lostBox  the stream is lost and the box does not answer the TEARDOWN: the run ends with the app's
//            message on the screen, and its countdown sends nothing any more
//   stations  the part `stations` before a short long run: a radio and a TV channel that play, one
//            whose prepare the fake AVPlay refuses (UNSUPPORTED_FORMAT), a name not in the list
//   probe    no part, no planned restart; the service probe does not answer at the first start
//            (the service of the package installed before is still running): the driver ends
//            the service once and the app starts again, with the probe
//   logos    only the part `logos` (the channel list with logos in its five variants). The
//            logos come from this process, which stands in for the logos' server: a small
//            picture for every name, status 404 with a picture for the first radio channel
//   teletext only the part `teletext`. Das Erste HD is a synthetic channel with teletext of its own
//            (60 pages and a subtitle page), so that the run is the same with and without recordings
//   logosCount  the part `logos` without its scrolling (Q1_LOGO_PASSES=0): do the logos come
// Checks per run: the report, what it holds, the box side from the fake box's own log.
//
// usage: node dev/q1/desktop.js [--run full,user,box,hidden,still,probe,find (also: memory2, memory2denied, lost, lostStart, lostOff, lostBox, stations, logos, logosCount, programmes, teletext)] [--scale 0.06] [--synth] [--json]
//                               [--package build/tv/q1/fritizen-q1.wgt] [--late-ms 2000]
//   Reports go to build/q1-desktop/<run>.json (and .progress.jsonl). CHROMIUM, RUN_TIMEOUT_MS
//   (default 900000 per run), FIXTURES_DIR. Exit code 0 when every check passed.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const env = require('../../test/engine.env.js');
const { channels: e3Channels, fakeProbe, fakeMemory, boxChecks } = require('../e3/desktop-u.js');
const synth = require('../../service/test/lib/synth.js');
const enc = require('../../test/teletext.enc.js');
const summary = require('./summary.js');

const args = process.argv.slice(2);
const opt = (name, def) => (args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : def);
const RUN = opt('--run', 'full,user,box,hidden,still,probe,find');
const JSON_OUT = args.includes('--json');
const SCALE = Number(opt('--scale', '0.06'));
const TIMEOUT = Number(process.env.RUN_TIMEOUT_MS || 900000);
const LATE = Number(opt('--late-ms', '2000'));
const OUT = path.join(env.ROOT, 'build', 'q1-desktop');
let PACKAGE = opt('--package', null);
const temp = [];

const SMALL = { osdSteps: 5, browseSteps: 5, listSteps: 10, wraps: 2, guideSteps: 5, hides: 2, zapOther: 7, radioAt: [2, 5], zapSame: 3, zapWalk: 4, restMs: 60000, soakMs: 20 * 60000, changeMs: 5 * 60000, closeMs: 120000 };
const MEMORY2 = { starts: [], parts: ['idle', 'soak', 'rest', 'churn', 'after'], soakStill: true, sampleMs: 20000, procMs: 60000, afterMs: 180000, appComm: 'Fritizen01.Frit' };
const MEMORY2_ENGINE = { keepEveryMs: Math.round(300000 * SCALE), tablesReadMs: 2000 };
const RUNS = {
  full: { cfg: Object.assign({ starts: ['cold', 'warm'] }, SMALL), again: true },
  user: { cfg: Object.assign({}, SMALL, { starts: [], parts: ['zap'] }), okIn: 'zap' },
  box: { cfg: Object.assign({}, SMALL, { starts: [], parts: ['zap'] }), box: 4 },
  hidden: { cfg: Object.assign({}, SMALL, { starts: [], parts: ['soak'] }), hideIn: 'soak' },
  still: { cfg: Object.assign({}, SMALL, { starts: [], parts: ['soak', 'after'], soakStill: true, sampleMs: 20000, afterMs: 180000 }) },
  memory2: { cfg: Object.assign({}, SMALL, MEMORY2, { idleMs: 10 * 60000, soakMs: 12 * 60000, churnMs: 30 * 60000 }), memory: {}, engine: MEMORY2_ENGINE },
  memory2denied: { cfg: Object.assign({}, SMALL, MEMORY2, { idleMs: 6 * 60000, soakMs: 8 * 60000, churnMs: 12 * 60000 }), memory: { denied: true }, engine: MEMORY2_ENGINE, quota: 45000 },
  lost: { cfg: Object.assign({}, SMALL, { starts: [], parts: ['soak', 'churn'], soakStill: true, sampleMs: 20000, soakMs: 27 * 60000, churnMs: 33 * 60000, churnChangeMs: 500000 }), lose: 'both' },
  lostStart: { cfg: Object.assign({}, SMALL, { starts: [], parts: ['soak'], soakStill: true, sampleMs: 20000, soakMs: 8 * 60000 }), lose: 'start', refuseRetry: true },
  lostOff: { cfg: Object.assign({}, SMALL, { starts: [], parts: ['soak'], sampleMs: 20000, soakMs: 18 * 60000, changeMs: 570000, retryMs: 0 }), lose: 'start', loseAgain: true },
  // (the last screen stays long enough for the end of the app's countdown)
  lostBox: { cfg: Object.assign({}, SMALL, { starts: [], parts: ['soak'], soakStill: true, sampleMs: 20000, soakMs: 20 * 60000 }), lose: 'box', closeAfterMs: 14000 },
  stations: { cfg: Object.assign({}, SMALL, { starts: [], parts: ['stations', 'soak'], soakStill: true, sampleMs: 20000, soakMs: 5 * 60000, stationMs: 60000, stations: ['bayern 1', ' LILO.tv', 'Bayern', 'ProSieben'] }), refuse: 'Lilo.TV' },
  probe: { cfg: Object.assign({}, SMALL, { starts: [], parts: [] }), probeLate: true },
  logos: { cfg: Object.assign({}, SMALL, { starts: [], parts: ['logos'], logoSteps: 8, logoWaitMs: 60000 }), logos: true },
  logosCount: { cfg: Object.assign({}, SMALL, { starts: [], parts: ['logos'], logoPasses: false, logoWaitMs: 60000 }), logos: true },
  programmes: { cfg: Object.assign({}, SMALL, { starts: [], parts: ['programmes', 'kept'] }) },
  teletext: { cfg: Object.assign({}, SMALL, { starts: [], parts: ['teletext'], ttxMs: 130000, ttxOpenMs: 200000, ttxSubsMs: 130000 }), teletext: true },
  // the search for the box: the service's question goes to a responder on loopback that answers as
  // the box at the fake world's address; the lists of the address without a box go nowhere
  find: { cfg: Object.assign({}, SMALL, { starts: [], parts: ['find'] }), find: true }
};
const FIND_WRONG = '192.168.178.254';
// what a user has stored (js/store.js: an envelope { v: 1, d: ... } per key)
const USER = {
  'ftv.settings': JSON.stringify({ v: 1, d: { box: '', separate: false, radio: false, arrowZap: false, profile: 0, epgStart: false, diag: false } }),
  'ftv.tab': JSON.stringify({ v: 1, d: 'fav' })
};

function unpack() {
  if (!PACKAGE) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fritizen-q1-build-'));
    temp.push(dir);
    childProcess.execFileSync(path.join(env.ROOT, 'tools', 'tv-q1.sh'), [], { cwd: env.ROOT, env: Object.assign({}, process.env, { Q1_OUT: dir, Q1_REPORT: 'http://127.0.0.1:9' }), stdio: ['ignore', 'ignore', 'inherit'] });
    PACKAGE = path.join(dir, 'fritizen-q1.wgt');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fritizen-q1-'));
  temp.push(dir);
  childProcess.execFileSync('unzip', ['-q', path.resolve(PACKAGE), '-d', dir]);
  return dir;
}

function channels() {
  const ch = e3Channels();
  const twin = (name, of, pid) => {
    const c = ch.list.find((x) => x.name === of);
    return { name, freq: c.freq, kind: 'tv', pids: c.pids.concat([pid]), source: null };
  };
  ch.list.push(twin('Das Erste HD Zwei', 'Das Erste HD', 0x1ffe), twin('Das Erste HD Drei', 'Das Erste HD', 0x1ffd), twin('ProSieben Zwei', 'ProSieben', 0x1ffe));
  return ch;
}

// Das Erste HD with a teletext service: the stand-in's teletext packets of synth.js are taken out
// and the pages put in, evenly, before the picture's packets
function teletextChannel(freq) {
  const PID = 0x104, box = (s) => '\x07\x0B\x0B' + s + '\x0A\x0A';
  const c = synth.channel({ video: 'h264', v: { width: 1280, height: 720, interlaced: false, fps: 50, aspect: '16:9' }, seconds: 4, teletext: true, audio: [{ pid: 0x102, type: 0x04, lang: 'deu', audioType: 0 }] });
  const lines = [], text = (n) => { const r = {}; for (let y = 1; y < 24; y++) r[y] = 'Seite ' + n + ' Zeile ' + y + ' mit etwas Text'; return r; };
  for (let n = 0; n < 60; n++) {
    lines.push(...enc.page(String(100 + (n % 6) * 100 + Math.floor(n / 6)), text(n), { serial: true }));
    if (n % 6 === 0) lines.push(...enc.page('150', { 22: box('Satz ' + n / 6) }, { serial: true, subtitle: true, erase: true }));
  }
  lines.push(enc.header('1FF', { serial: true }));
  while (enc.ts(lines, 7, PID).length / 188 % 16) lines.push(enc.header('1FF', { serial: true }));
  // the counter goes on where the file starts again
  const own = Buffer.from(enc.ts(lines, 7, PID)), n = own.length / 188;
  for (let i = 0; i < n; i++) own[i * 188 + 3] = (own[i * 188 + 3] & 0xf0) | (i & 15);
  const rest = [];
  for (let o = 0; o < c.data.length; o += 188) if ((((c.data[o + 1] & 0x1f) << 8) | c.data[o + 2]) !== PID) rest.push(c.data.subarray(o, o + 188));
  const out = [];
  let k = 0;
  rest.forEach((p, i) => { out.push(p); while (k < n && k / n <= i / rest.length) { out.push(own.subarray(k * 188, k * 188 + 188)); k += 1; } });
  while (k < n) { out.push(own.subarray(k * 188, k * 188 + 188)); k += 1; }
  const data = Buffer.concat(out);
  return { name: 'Das Erste HD', freq, kind: 'tv', pids: [0, 16, 17, 18, 20, 0x100, 0x101, 0x102, PID], source: { data, bps: Math.round(data.length * 8 / c.durationS) } };
}

// the desktop's hands
function robot(spec) {
  return '<script>(function () {\n' +
    'var spec = ' + JSON.stringify({ okIn: spec.okIn || null, hideIn: spec.hideIn || null, again: !!spec.again, closeAfterMs: spec.closeAfterMs || 1500, user: USER }) + ', since = {}, okSent = false, closed = false;\n' +
    'if (!sessionStorage.getItem("q1test.seeded")) { sessionStorage.setItem("q1test.seeded", "1"); Object.keys(spec.user).forEach(function (k) { localStorage.setItem(k, spec.user[k]); }); }\n' +
    'function post(path, o) { try { fetch(path, { method: "POST", body: JSON.stringify(o) }); } catch (e) {} }\n' +
    'function finished() { try { return !!JSON.parse(localStorage.getItem("ftv.q1.state")).finished; } catch (e) { return false; } }\n' +
    // exit(): the app is gone; the receiver launches it again (here: the page loads anew)
    'var app = tizen.application.getCurrentApplication();\n' +
    'app.exit = function () { var f = finished(); post("/exited", { finished: f, at: Date.now() }); if (!f || spec.again) setTimeout(function () { location.reload(); }, 800); };\n' +
    'function vis(hidden) {\n' +
    '  Object.defineProperty(document, "hidden", { configurable: true, get: function () { return hidden; } });\n' +
    '  Object.defineProperty(document, "visibilityState", { configurable: true, get: function () { return hidden ? "hidden" : "visible"; } });\n' +
    '  document.dispatchEvent(new Event("visibilitychange"));\n' +
    '}\n' +
    'function stored() { var o = {}; for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k !== "ftv.q1.state") o[k] = localStorage.getItem(k); } return o; }\n' +
    'setInterval(function () {\n' +
    '  var s = window.FTV_Q1_STATE ? FTV_Q1_STATE() : null; if (!s) return;\n' +
    '  var k = s.phase + ":" + s.part; if (!since[k]) since[k] = Date.now(); var age = Date.now() - since[k];\n' +
    '  if (spec.hideIn && s.phase === "running" && s.part === spec.hideIn && age > 12000 && sessionStorage.getItem("q1test.hidden") !== "1") {\n' +
    '    sessionStorage.setItem("q1test.hidden", "1"); post("/note", { what: "hidden", at: Date.now() }); vis(true); setTimeout(function () { post("/note", { what: "visible", at: Date.now() }); vis(false); }, 2000); return;\n' +
    '  }\n' +
    '  if (spec.okIn && !okSent && s.phase === "running" && s.part === spec.okIn && age > 14000) { okSent = true; post("/note", { what: "ok", at: Date.now() }); FTV_Q1_KEY(13); }\n' +
    '  if (s.closing && !closed && age > spec.closeAfterMs) { closed = true; post("/storage", { stored: stored(), set: FTV.app.store.getState().set }); setTimeout(function () { FTV_Q1_KEY(13); }, 300); }\n' +
    '}, 150);\n' +
    // the model's free memory, and the TV's screensaver as the app and the driver set it
    (spec.memory ? 'var free = 600e6; setInterval(function () { fetch("/fake-free").then(function (r) { return r.json(); }).then(function (j) { free = j.free; }).catch(function () {}); }, 400);\n' +
      'tizen.systeminfo.getAvailableMemory = function () { return free; };\n' +
      'webapis.appcommon = { AppCommonScreenSaverState: { SCREEN_SAVER_OFF: 0, SCREEN_SAVER_ON: 1 }, setScreenSaver: function (v, ok) { post("/note", { what: "saver", on: v === 1, at: Date.now() }); if (ok) setTimeout(ok, 5); } };\n' : '') +
    // the fake AVPlay refuses one channel: switched in the store's own change, before the player opens
    (spec.refuse ? 'var refusing = setInterval(function () { var a = window.FTV && FTV.app; if (!a) return; clearInterval(refusing); a.store.subscribe(function () { var s = a.store.getState(), c = s.channels[s.tuned]; webapis.avplay.setOpts({ failPrepare: !!c && c.name === ' + JSON.stringify(spec.refuse) + ' }); }); }, 50);\n' : '') +
    // the same for a while, when this process says so
    (spec.refuseRetry ? 'setInterval(function () { fetch("/fake-refuse").then(function (r) { return r.json(); }).then(function (j) { webapis.avplay.setOpts({ failPrepare: j.refuse }); }).catch(function () {}); }, 300);\n' : '') +
    (spec.quota ? 'var set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === "ftv.q1.state" && v.length > ' + spec.quota + ') throw new DOMException("the quota has been exceeded", "QuotaExceededError"); return set.call(this, k, v); };\n' : '') +
    '}());</script>\n';
}

// A PNG of 96 x 40 with a dark bar on a clear ground (a grey one for "no logo"): what the
// logos' server of this run sends. The bar's width differs by name, so no two files are alike.
function fakeLogo(name, grey) {
  const zlib = require('node:zlib');
  const w = 96, h = 40, bar = 30 + (crc32(Buffer.from(name)) % 60);
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (y < 8 || y >= 32 || x < 4 || x >= 4 + bar) continue;
    raw.set(grey ? [150, 150, 150, 255] : [20, 40, 110, 255], y * (1 + w * 4) + 1 + x * 4);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type, 'latin1'), data]), crc = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) { c ^= buf[i]; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// answers every SSDP question as a FRITZ!Box with DVB-C at `host` would (docs/fritzbox.md, "Finding the box")
function ssdpResponder(host) {
  const dgram = require('node:dgram');
  const answer = Buffer.from(['HTTP/1.1 200 OK', 'Cache-Control: max-age=1800', 'Location: http://' + host + ':49000/satipdesc.xml',
    'Server: FRITZ!Box 6690 Cable UPnP/1.0 AVM FRITZ!Box 6690 Cable 267.08.51', 'Ext: ', 'ST: urn:ses-com:device:SatIPServer:1', '', ''].join('\r\n'), 'latin1');
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const r = { questions: 0, port: 0, close: () => new Promise((res) => s.close(res)) };
    s.on('message', (msg, rinfo) => { r.questions += 1; s.send(answer, rinfo.port, rinfo.address); });
    s.bind(0, '127.0.0.1', () => { r.port = s.address().port; resolve(r); });
  });
}

// The runs lost*: what the fake box does. Losses count from the progress lines and the box's own log.
async function loseStream(spec, world, progress, state) {
  const box = world.box, orig = box.onRequest.bind(box), cfg = spec.cfg;
  let blocked = false, over = false;
  box.onRequest = (sock, head) => { orig(sock, head); if (blocked) box.stall(); };
  const say = (what) => state.notes.push({ recvAt: Date.now(), what });
  const until = async (f) => { while (!over && !f()) await env.sleep(50); if (over) throw new Error('over'); };
  const line = (re) => progress.filter((p) => re.test(p.say)).length;
  const tunes = () => box.log('PLAY').length;
  state.stopLosing = () => { over = true; };
  if (spec.lose === 'start') {
    await until(() => progress.some((p) => p.relaunch));
    blocked = true; say('lost');
    await until(() => line(/^soak: kein Bild/));
    blocked = false; say('given back');
    if (spec.refuseRetry) {
      state.refuse = true;
      await until(() => line(/^soak: neuer Versuch .*kein Bild/));
      state.refuse = false;
    }
    if (!spec.loseAgain) return;
    const n = tunes();
    await until(() => tunes() > n);         // the planned change
    await env.sleep(2500);
    box.stall(); say('lost again');
    return;
  }
  await until(() => line(/^Teil soak .*beginnt/));
  await env.sleep(4000);
  if (spec.lose === 'box') {
    state.diedAt = Date.now(); state.diedIndex = box.requests.length;
    box.stopAnswering(['TEARDOWN']); box.stall(); say('lost');
    return;
  }
  blocked = true; box.stall(); say('lost');
  await until(() => line(/^soak: weiter kein Bild, Meldung NO_DATA/));
  // the app's second tune: every receiver busy
  blocked = false;
  const sources = Object.assign({}, box.sources);
  for (const k of Object.keys(sources)) box.sources[k] = 'busy';
  await until(() => line(/^soak: weiter kein Bild, Meldung TUNERS_BUSY/));
  Object.assign(box.sources, sources); say('given back');
  await until(() => line(/^Teil churn .*beginnt/));
  const change = cfg.churnChangeMs * SCALE;
  let n = tunes();
  await until(() => tunes() > n);
  // the message comes 12 s after the loss, the app's tune 10 s later
  await env.sleep(change - 16000);
  n = tunes();
  box.stall(); say('lost');
  await until(() => tunes() > n);           // the planned change, before the countdown ends
  await env.sleep(change - 24500);
  box.stall(); say('lost');
}

function pageHtml(dir, spec, serviceBase, base) {
  let html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const boot = fs.readFileSync(path.join(dir, 'dev/q1/boot.js'), 'utf8');
  const marker = '<script src="dev/q1/boot.js"></script>\n<script src="dev/q1/calc.js"></script>\n<script src="dev/q1/q1.js"></script>';
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/;
  if (html.split(marker).length !== 2 || !/window\.FTV_Q1=\{"report"/.test(boot) || !/window\.FTV_BUILD=\{"commit"/.test(boot) || html.indexOf('dev/q1/marks/m01.js') < 0 || !policy.test(html)) {
    throw new Error('the package index.html is not the Q1 page with its configuration and policy');
  }
  // The package's Content-Security-Policy stays in force, widened by what only this run has:
  // the scripts written into the page below, and this process on its ports (service, lists,
  // receiver, logos) in place of the TV's fixed addresses.
  html = html.replace(policy, (m, p) => '<meta http-equiv="Content-Security-Policy" content="' +
    p.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'").replace('connect-src ', 'connect-src http://127.0.0.1:* ').replace('img-src ', 'img-src http://127.0.0.1:* ') + '">');
  const b = base.replace(/\/$/, '');
  const cfg = Object.assign({ report: b, probe: b, appComm: env.browserComm(), timeScale: SCALE }, spec.cfg);
  const fakes = '<script src="/dev/fake-tv.js"></script>\n<script>FTV_FAKE.install(window, ' +
    JSON.stringify(Object.assign({ tizen: true, returnMs: 3000, avplay: { prepareBytes: 65536, radioPrepareDelayMs: 4000 } }, LATE > 0 ? { launchUrl: env.LAUNCH_PATH } : {})) + ');</script>\n' + robot(spec);
  const over = (spec.logos ? 'window.FTV_LOGOS=true;window.FTV_LOGO_MIRROR="/logo-server/";' : '') + 'window.FTV_ENGINE_CONFIG=' + JSON.stringify(Object.assign({}, spec.engine, { serviceBase, listBase: spec.find ? { [FIND_WRONG]: 'http://127.0.0.1:9/', '*': base } : base })) + ';window.FTV_Q1_BUILT=JSON.parse(JSON.stringify(window.FTV_Q1));Object.assign(window.FTV_Q1,' + JSON.stringify(cfg) + ');';
  const first = '<script src="dev/q1/boot.js"></script>\n';
  return html.replace(marker, first + '<script>' + over + '</script>\n' + fakes + marker.slice(first.length));
}

async function runOne(name, dir) {
  const spec = RUNS[name];
  const ch = channels();
  if (spec.teletext) { const i = ch.list.findIndex((c) => c.name === 'Das Erste HD'); ch.list[i] = teletextChannel(ch.list[i].freq); }
  const responder = spec.find ? await ssdpResponder(env.BOX) : null;
  // the service as on the TV: it answers the page's key only (service/main.js)
  const world = await env.startWorld({ channels: ch.list, svc: Object.assign({ key: 'claim' }, responder ? { find: { host: '127.0.0.1', port: responder.port } } : null) });
  if (LATE > 0) await world.late(LATE);
  const state = { diedAt: null, notes: [], exits: [], storage: null, posts: [], logoAsked: [] };
  if (spec.box) {
    const box = world.box, orig = box.onRequest.bind(box);
    let plays = 0;
    box.onRequest = (sock, head) => {
      orig(sock, head);
      if (state.diedAt || head.split(' ')[0] !== 'PLAY') return;
      plays += 1;
      if (plays === spec.box) {
        setTimeout(() => {
          state.diedAt = Date.now();
          state.diedIndex = box.requests.length;
          box.stopAnswering();
          box.stall();
        }, 1000);
      }
    };
  }
  const progress = [];
  const setups = () => world.box.log('SETUP').length;
  const memory = spec.memory ? fakeMemory(Object.assign({ scale: SCALE, playing: () => world.box.openSessions().length > 0, tunes: setups, starts: () => progress.filter((p) => p.relaunch).length }, spec.memory)) : null;
  if (spec.lose) loseStream(spec, world, progress, state).catch((e) => { if (e.message !== 'over') console.error('loseStream: ' + e.stack); });
  let gotReport;
  const reported = new Promise((r) => { gotReport = r; });
  const body = (req, cb) => { const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => cb(Buffer.concat(parts).toString('utf8'))); };
  const t0 = Date.now();
  const app = await env.listServer(ch.list, {
    staticRoot: dir,
    extra: (req, res, u) => {
      if (env.serviceAsk(world, req, res, u)) return true;
      if (u.pathname === '/dev/fake-tv.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(fs.readFileSync(path.join(env.ROOT, 'dev', 'fake-tv.js'))); return true; }
      if (u.pathname.indexOf('/logo-server/') === 0) {
        // as the logos' server answers: a PNG for a name it has, status 404 and a PNG for one it has not
        const missing = /^\/logo-server\/radio\//.test(u.pathname) && !state.logoAsked.some((p) => /\/radio\//.test(p) && p !== u.pathname);
        state.logoAsked.push(u.pathname);
        res.statusCode = missing ? 404 : 200;
        res.setHeader('Content-Type', 'image/png');
        res.end(fakeLogo(u.pathname, missing));
        return true;
      }
      if (u.pathname === '/q1-run.html') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(pageHtml(dir, spec, world.serviceBase, 'http://' + req.headers.host + '/'));
        return true;
      }
      if (u.pathname === '/fake-refuse') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ refuse: !!state.refuse })); return true; }
      if (memory && u.pathname === '/fake-free') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ free: memory.free() })); return true; }
      const fp = spec.probeLate && !progress.some((p) => p.relaunch) ? null : (memory && memory(u)) || fakeProbe(u);
      if (fp) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(fp)); return true; }
      if (req.method !== 'POST') return false;
      if (u.pathname === '/progress') {
        body(req, (b) => {
          res.end('ok');
          state.posts.push([Date.now(), 'progress']);
          try {
            const p = JSON.parse(b);
            p.recvAt = Date.now();
            progress.push(p);
            if (!JSON_OUT) console.log('  [' + name + '] ' + String(Math.round((Date.now() - t0) / 100) / 10).padStart(6) + ' s  ' + String(p.say).slice(0, 200));
          } catch (e) { /* ignore */ }
        });
        return true;
      }
      if (u.pathname === '/report') {
        body(req, (b) => { res.end('ok'); state.posts.push([Date.now(), 'report']); try { gotReport(JSON.parse(b)); } catch (e) { gotReport({ ok: false, error: 'bad report: ' + e.message }); } });
        return true;
      }
      if (u.pathname === '/exited' || u.pathname === '/note' || u.pathname === '/storage') {
        body(req, (b) => {
          res.end('ok');
          try {
            const o = JSON.parse(b);
            if (u.pathname === '/exited') state.exits.push(Object.assign({ recvAt: Date.now(), open: world.box.openSessions().length }, o));
            else if (u.pathname === '/note') state.notes.push(Object.assign({ recvAt: Date.now() }, o));
            else state.storage = o;
          } catch (e) { /* ignore */ }
        });
        return true;
      }
      return false;
    }
  });
  const url = app.base + 'q1-run.html?engine=real';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fritizen-q1-profile-'));
  const chrome = childProcess.spawn(process.env.CHROMIUM || 'chromium', [
    '--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--mute-audio', '--user-data-dir=' + profile,
    '--window-size=1920,1080', '--remote-debugging-port=0', '--autoplay-policy=no-user-gesture-required', url
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  chrome.stderr.on('data', (d) => { stderr += d; if (stderr.length > 20000) stderr = stderr.slice(-20000); });
  let limitTimer = null;
  const report = await Promise.race([reported, new Promise((r) => { limitTimer = setTimeout(() => r({ ok: false, error: 'no report within ' + TIMEOUT + ' ms' }), TIMEOUT); })]);
  clearTimeout(limitTimer);
  if (state.stopLosing) state.stopLosing();
  // the last screen: the robot presses OK, the app ends itself
  const until = Date.now() + 10000 + (spec.closeAfterMs || 0);
  while (!state.exits.some((e) => e.finished) && Date.now() < until) await env.sleep(100);
  const lastExit = state.exits.find((e) => e.finished) || null;
  // `again`: the page was loaded once more after the run: the normal app
  let after = null;
  if (spec.again && lastExit) {
    await env.sleep(7000);
    const log = world.box.log().filter((e) => e.t > lastExit.recvAt);
    after = { posts: state.posts.filter((p) => p[0] > lastExit.recvAt + 500).length, methods: log.map((e) => e.method), uris: log.filter((e) => e.method === 'SETUP').map((e) => e.uri) };
  }
  const wallMs = Date.now() - t0;
  const boxLog = world.box.log();
  const keyed = !!(world.svc && world.svc.key);
  chrome.kill('SIGTERM');
  await env.sleep(800);
  await app.close();
  await world.close();
  if (responder) await responder.close();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, name + '.json'), JSON.stringify(report, null, 1));
  fs.writeFileSync(path.join(OUT, name + '.progress.jsonl'), progress.map((p) => JSON.stringify(p)).join('\n') + '\n');
  return { name, spec, report, keyed, progress, boxLog, wallMs, state, lastExit, after, t0, stderr, source: ch.source + ', ' + (opt('--package', null) ? 'package ' + opt('--package', null) : 'a package built for this run') + (LATE > 0 ? ', service ' + LATE + ' ms late' : '') };
}

// ---- checks

function checks(run) {
  const out = [];
  const check = (name, ok, info) => out.push({ name, ok: !!ok, info: info === undefined || info === null ? '' : String(info) });
  const r = run.report || {}, P = r.parts || {}, spec = run.spec, name = run.name, dead = !!spec.box || spec.lose === 'box';
  check('the service took the page\'s key and answers nothing without it', run.keyed);
  const untilExit = run.lastExit ? run.boxLog.filter((e) => e.t <= run.lastExit.recvAt) : run.boxLog;
  const rec = { boxLog: run.state.diedAt ? run.boxLog.slice(0, run.state.diedIndex) : untilExit };
  check('a report of kind fritizen-q1 came', r.kind === 'fritizen-q1', r.error || '');
  // a desktop browser has neither the TV's webapis.js nor its AVPlay plugin for the <object>
  const errors = (r.errors || []).filter((e) => !/^resource: .*webapis\.js$/.test(e[2]) && e[2] !== 'element: OBJECT');
  check('no page errors (those of every page load are in the report)', errors.length === 0 && (r.errors || []).filter((e) => e[2] === 'element: OBJECT').length === (r.loads || []).length, JSON.stringify(errors).slice(0, 600));
  if (!spec.probeLate) check('the service probe answered at every start', (r.starts || []).length > 0 && (r.starts || []).every((x) => x.probe && !x.probe.error), JSON.stringify((r.starts || []).map((x) => x.probe)).slice(0, 300));
  check('the app ran with its default settings, not the user\'s', r.settings && r.settings.arrowZap === true && r.settings.radio === true, JSON.stringify(r.settings));
  const st = run.state.storage;
  check('the user\'s stored values are untouched', st && Object.keys(USER).every((k) => st.stored[k] === USER[k]) && ['ftv.last', 'ftv.favs'].every((k) => st.stored[k] === undefined) && st.stored['q1.ftv.last'] !== undefined,
    st ? Object.keys(st.stored).join(', ') : 'no storage dump');
  // (a box that stopped answering keeps the session its TEARDOWN was meant for)
  check('the app closed itself after OK on the last screen' + (dead ? '' : ', no box session left open'), run.lastExit && (dead || run.lastExit.open === 0), run.lastExit ? run.lastExit.open + ' open' : 'no exit');
  const gaps = boxChecks(rec, check, 2000);
  const sent = [].concat((P.zap && P.zap.changes) || []).map((c) => c.sentAt);
  const own = sent.slice(1).map((t, i) => t - sent[i]);
  if (sent.length > 1) check('at least 4500 ms between two changes of the driver', own.every((g) => g >= 4500), 'min ' + Math.min.apply(null, own) + ' ms over ' + own.length + ' gaps');
  const targets = r.targets || [];
  const byId = {};
  targets.forEach((t) => { byId[t.id] = t; });
  check('the report has the seven targets', targets.length === 7 && ['key', 'zapSame', 'zapOther', 'start', 'list', 'home', 'soak'].every((k) => byId[k]), targets.map((t) => t.id + '=' + t.verdict).join(', '));
  const fromLines = summary.fromProgress(run.progress.map((p) => JSON.stringify(p)).join('\n'));

  if (name === 'full') {
    check('report ok, all parts done', r.ok === true && r.finishReason === 'all parts' && JSON.stringify(r.done) === JSON.stringify(['keys', 'list', 'home', 'zap', 'soak']), (r.error || '') + ' ' + JSON.stringify(r.done));
    const s = r.starts || [];
    check('four starts: install, cold, warm, warm (before the long run), each with a picture', s.map((x) => x.kind).join(',') === 'install,cold,warm,warm' && s.every((x) => x.result === 'playing' && typeof x.playingMs === 'number'),
      s.map((x) => x.kind + ' ' + x.result + ' ' + Math.round(x.playingMs)).join(', '));
    const svc = (x) => (x.service ? x.service.startedBeforeNavMs : null);
    if (LATE > 0) {
      check('install and cold start: the service was started by the page; warm: it was running', s.length === 4 && svc(s[0]) < 0 && svc(s[1]) < 0 && svc(s[2]) > 0 && svc(s[3]) > 0, s.map(svc).join(', '));
      check('a cold start takes longer than a warm one (the service starts ' + LATE + ' ms late)', s.length === 4 && s[1].playingMs > s[2].playingMs + LATE / 2, s.map((x) => Math.round(x.playingMs)).join(', '));
    }
    check('every start records the driver\'s own share and the marks of the scripts', s.every((x) => typeof x.driverMs === 'number' && x.scriptsEndMs > 0 && x.boot && x.channelsMs > 0 && x.tuneMs > 0), s.map((x) => x.driverMs).join(', '));
    const k = P.keys || {}, ks = k.series || {};
    check('keys: the infobar appeared at each of the ' + SMALL.osdSteps + ' presses, frames measured', ks.osdShow && ks.osdShow.all.steps === SMALL.osdSteps && ks.osdShow.all.effective === SMALL.osdSteps && ks.osdShow.all.noFrame === 0 && ks.osdShow.all.f2,
      ks.osdShow ? JSON.stringify(ks.osdShow.all.f2) : '-');
    check('keys: a held CH key steps through the channels (' + 2 * SMALL.browseSteps + ' steps) and comes back', ks.browse && ks.browse.all.steps === 2 * SMALL.browseSteps && ks.browse.all.effective === 2 * SMALL.browseSteps && k.browseBack === true,
      ks.browse ? ks.browse.all.effective + ' effective' : '-');
    const line = (re) => run.progress.find((p) => re.test(p.say));
    const a = line(/^Teil keys .*beginnt/), b = line(/^Teil keys fertig/);
    const setupsInKeys = a && b ? run.boxLog.filter((e) => e.method === 'SETUP' && e.t > a.recvAt && e.t < b.recvAt).length : -1;
    // (the release is on the channel that plays: the service keeps its open session, the player starts anew)
    check('keys: nothing went to the box while the key was held; after its release the channel plays', setupsInKeys === 0 && k.release && k.release.result === 'playing', setupsInKeys + ' SETUP in the part, release ' + (k.release ? k.release.result : '-'));
    const l = P.list || {}, ls = l.series || {};
    check('list: ' + SMALL.listSteps + ' steps down, ' + 2 * SMALL.wraps + ' wraps, the guide ' + SMALL.guideSteps + ' steps, all with an effect; overlays closed again',
      ls.listDown && ls.listDown.all.effective === SMALL.listSteps && ls.listWrap && ls.listWrap.all.effective === 2 * SMALL.wraps && ls.guideDown && ls.guideDown.all.effective === SMALL.guideSteps && l.overlaysClosed === true,
      JSON.stringify({ down: ls.listDown && ls.listDown.all.effective, wrap: ls.listWrap && ls.listWrap.all.effective, guide: ls.guideDown && ls.guideDown.all.effective, skipped: l.skipped || l.guideSkipped }));
    const h = P.home || {}, cyc = h.cycles || [];
    check('home: ' + SMALL.hides + ' times hidden, the TEARDOWN timed, the picture back', cyc.length === SMALL.hides && cyc.every((c) => typeof c.teardownAfterHiddenMs === 'number' && c.teardownCode === 200 && c.result === 'playing' && typeof c.setupAfterVisibleMs === 'number'),
      cyc.map((c) => c.teardownAfterHiddenMs + ' ms, ' + c.result + (c.skipped ? ' ' + c.skipped : '')).join('; ') + (h.skipped ? ' ' + h.skipped : ''));
    const z = P.zap || {}, zs = z.summary || { cats: {} };
    const want = SMALL.zapOther + 2 * (1 + SMALL.zapSame) + SMALL.zapWalk;
    check('zap: about ' + want + ' changes, all played, each with the engine\'s time', (z.changes || []).length >= want - 2 && (z.changes || []).length <= want && zs.playing === (z.changes || []).length && (z.changes || []).every((c) => typeof c.zapMs === 'number'),
      (z.changes || []).length + ' changes, ' + zs.playing + ' played, ' + JSON.stringify(zs.results));
    check('zap: changes across multiplexes, inside a multiplex, to and from radio', ['other', 'same', 'radio', 'fromRadio'].every((c) => zs.cats[c] && zs.cats[c].zapMs) && zs.cats.same.changes >= 2 * SMALL.zapSame,
      Object.keys(zs.cats).map((c) => c + ' ' + zs.cats[c].changes).join(', '));
    check('zap: the CH key pressed ' + SMALL.zapWalk + ' times, each tuned the next channel', (z.walk || []).length === SMALL.zapWalk && (z.changes || []).filter((c) => c.by === 'chUp').every((c) => c.tunedOk && c.key && c.key.effect),
      (z.changes || []).filter((c) => c.by === 'chUp').map((c) => c.channel.name).join(', '));
    check('zap: memory before, after and at rest', z.memory && z.memory.before.app && z.memory.after.app && z.memory.rested.app && (z.rest || []).length >= 1, z.memory ? JSON.stringify([z.memory.before.app, z.memory.after.app]).slice(0, 200) : '-');
    const k2 = P.soak || {};
    check('soak: the whole time, a sample a minute, channel changes and uses of the interface', k2.activeMs >= SMALL.soakMs * 0.98 && (k2.samples || []).length >= 12 && (k2.changes || []).length >= 2 && (k2.changes || []).every((c) => c[2] === 'playing') && (k2.uses || []).length >= 2,
      Math.round(k2.activeMs / 60000) + ' min, ' + (k2.samples || []).length + ' samples, ' + (k2.changes || []).length + ' changes, ' + (k2.uses || []).length + ' uses');
    const ia = (k2.columns || []).indexOf('appRssMB'), ih = (k2.columns || []).indexOf('svcHeapMB');
    check('soak: the samples hold the app process\'s and the service\'s memory', ia > 0 && (k2.samples || []).every((x) => typeof x[ia] === 'number' && typeof x[ih] === 'number') && k2.summary && k2.summary.appRssMB,
      k2.summary ? JSON.stringify(k2.summary.appRssMB) : '-');
    check('soak: the samples went out with the progress lines too', fromLines.parts.soak && fromLines.parts.soak.samples.length >= (k2.samples || []).length - 6, fromLines.parts.soak ? fromLines.parts.soak.samples.length + ' of ' + (k2.samples || []).length : 'none');
    check('every target has a verdict', targets.every((t) => t.verdict === 'met' || t.verdict === 'missed'), targets.map((t) => t.id + '=' + t.verdict).join(', '));
    check('the summary from the progress lines alone has the same starts and parts', fromLines.starts.length === s.length && ['keys', 'list', 'home', 'zap'].every((p) => fromLines.parts[p]) && summary.lines(fromLines).length > 20, fromLines.starts.length + ' starts, ' + Object.keys(fromLines.parts).join(','));
    check('opened again after the run: the normal app (no post, one tune)', run.after && run.after.posts === 0 && run.after.methods.join(' ') === 'SETUP PLAY', run.after ? run.after.posts + ' posts, ' + run.after.methods.join(' ') : '-');
  }
  if (name === 'user') {
    const ok = run.state.notes.find((n) => n.what === 'ok');
    check('OK on the remote ended the run: report "user"', r.ok === false && r.finishReason === 'user' && r.ended && r.ended.detail === 'OK' && r.ended.part === 'zap', JSON.stringify(r.ended));
    check('the zap part holds what was measured until then', P.zap && (P.zap.changes || []).length >= 2 && /ended: user/.test(P.zap.error || ''), P.zap ? (P.zap.changes || []).length + ' changes, ' + P.zap.error : '-');
    // (the page's own time of the key: its note reaches this process after the TEARDOWN reached the box)
    const after = ok ? run.boxLog.filter((e) => e.t >= ok.at - 20 && e.t <= (run.lastExit ? run.lastExit.recvAt : Infinity)).map((e) => e.method) : null;
    check('after OK only the TEARDOWN went to the box (a SETUP under way may still get its PLAY)', after && after.filter((m) => m === 'SETUP').length === 0 && after.filter((m) => m === 'TEARDOWN').length === 1, after ? after.join(' ') : 'no OK');
    check('targets not measured are marked so', byId.soak && byId.soak.verdict === 'not measured' && byId.start && byId.start.verdict !== 'not measured', targets.map((t) => t.id + '=' + t.verdict).join(', '));
  }
  if (name === 'box') {
    check('the box stopped answering: report "box"', r.ok === false && r.finishReason === 'box' && r.box && r.box.waitedMs >= 3000, JSON.stringify(r.box || null).slice(0, 300));
    // (the change's TEARDOWN is the first request without an answer; the one stop sends another)
    const after = run.boxLog.slice(run.state.diedIndex).filter((e) => e.method !== '(timeout)');
    check('after the failure: no SETUP, no PLAY at the box; the first request without an answer is the TEARDOWN of the next change', run.state.diedAt && after.length >= 1 && after[0].method === 'TEARDOWN' && after.every((e) => e.method === 'TEARDOWN') && after.length <= 2 &&
      r.box && r.box.firstUnanswered && r.box.firstUnanswered.method === 'TEARDOWN', after.map((e) => e.method).join(' ') || 'nothing');
    check('the zap part holds what was measured until then', P.zap && (P.zap.changes || []).length >= 2 && /ended: box/.test(P.zap.error || ''), P.zap ? (P.zap.changes || []).length + ' changes, ' + P.zap.error : '-');
  }
  if (name === 'hidden') {
    const k2 = P.soak || {};
    check('report ok after the break', r.ok === true && r.finishReason === 'all parts', r.error || '');
    check('the break is recorded, the long run went on in a second stretch and reached its time', (r.interrupted || []).length === 1 && r.interrupted[0].part === 'soak' && (k2.segments || []).length === 2 && k2.activeMs >= SMALL.soakMs * 0.98 && !k2.error,
      JSON.stringify(r.interrupted) + ', ' + (k2.segments || []).length + ' stretches, ' + Math.round(k2.activeMs / 60000) + ' min');
    check('three starts: install, warm, unplanned', (r.starts || []).map((x) => x.kind).join(',') === 'install,warm,unplanned', (r.starts || []).map((x) => x.kind).join(','));
    const hid = run.state.notes.find((n) => n.what === 'hidden');
    const td = hid ? run.boxLog.find((e) => e.method === 'TEARDOWN' && e.t >= hid.recvAt - 200) : null;
    check('hidden: the TEARDOWN went out within 1 s', td && td.t - hid.recvAt < 1000, td ? td.t - hid.recvAt + ' ms' : 'none');
  }
  if (name === 'still') {
    const k = P.soak || {}, a = P.after || {}, stages = a.stages || [], s = r.starts || [];
    const cfg = spec.cfg, home = ((k.rotation || [])[0] || {}).name;
    check('report ok, the long run and the part after done', r.ok === true && r.finishReason === 'all parts' && JSON.stringify(r.done) === JSON.stringify(['soak', 'after']) && k.ok === true && a.ok === true,
      (r.error || '') + ' ' + JSON.stringify(r.done) + ' ' + (k.error || '') + ' ' + (a.skipped || a.error || ''));
    check('four starts: install, warm (before the long run), warm and cold (the part after)', s.map((x) => x.kind).join(',') === 'install,warm,warm,cold' && s.every((x) => x.result === 'playing'), s.map((x) => x.kind + ' ' + x.result).join(', '));
    const wantSamples = cfg.soakMs / cfg.sampleMs;
    check('the long run: its whole time on one channel, a sample every 20 s, no change, no use of the interface', k.still === true && k.activeMs >= cfg.soakMs * 0.98 && (k.samples || []).length >= wantSamples * 0.9 && (k.samples || []).length <= wantSamples + 1 &&
      (k.changes || []).length === 0 && (k.uses || []).length === 0 && (k.rotation || []).length === 1 && Array.isArray(k.keeps),
      Math.round(k.activeMs / 60000) + ' min, ' + (k.samples || []).length + ' samples, ' + (k.changes || []).length + ' changes, ' + (k.uses || []).length + ' uses, ' + (k.keeps || []).length + ' copies, ' + home);
    const line = (re) => run.progress.find((p) => re.test(p.say));
    const from = line(/^Teil soak .*beginnt/), to = line(/^Teil soak fertig/);
    const inSoak = from && to ? run.boxLog.filter((e) => e.t > from.recvAt && e.t < to.recvAt && e.method !== 'OPTIONS').map((e) => e.method) : null;
    check('the long run: nothing but keep-alives went to the box', inSoak && inSoak.every((m) => m !== 'SETUP' && m !== 'PLAY' && m !== 'TEARDOWN'), inSoak ? JSON.stringify(inSoak.reduce((o, m) => { o[m] = (o[m] || 0) + 1; return o; }, {})) : 'no lines');
    const ia = (a.columns || []).indexOf('appRssMB'), it = (a.columns || []).indexOf('tvFreeMB');
    check('after: two starts as asked (warm, cold), each with its samples on the long run\'s channel', stages.length === 2 && stages[0].asked === 'warm' && stages[0].kind === 'warm' && stages[1].asked === 'cold' && stages[1].kind === 'cold' &&
      stages.every((g) => g.done === true && g.samples.length >= cfg.afterMs / cfg.sampleMs && g.samples.every((x) => typeof x[ia] === 'number' && typeof x[it] === 'number') && g.channel && g.channel.name === home && g.awayMs > 0) && a.asked === 2,
      JSON.stringify(stages.map((g) => [g.asked, g.kind, g.samples.length, g.channel && g.channel.name, g.awayMs])) + ' asked ' + a.asked);
    const sum = a.summary || {};
    check('after: the comparison has the long run\'s start and end and both starts', (sum.rows || []).length === 4 && sum.rows.every((x) => x.n > 0 && typeof x.appRssMB === 'number') && typeof sum.tvFreeBackMB.warm === 'number' && typeof sum.tvFreeBackMB.cold === 'number' && a.end && typeof a.end.row[ia] === 'number',
      JSON.stringify(sum.tvFreeBackMB || null));
    check('target 7 is not judged on a run on one channel', byId.soak && byId.soak.verdict === 'not measured' && /one channel/.test(byId.soak.note), byId.soak ? byId.soak.verdict + ': ' + byId.soak.note.slice(0, 80) : '-');
    check('the summary has the long run on one channel and the part after', summary.lines(r).some((l) => /^soak on one channel/.test(l)) && summary.lines(r).some((l) => /^after: what the TV gets back/.test(l)), '');
    check('the summary from the progress lines alone has the long run and the part after', fromLines.parts.soak && fromLines.parts.soak.still === true && fromLines.parts.soak.samples.length >= (k.samples || []).length - 16 && fromLines.parts.after && (fromLines.parts.after.stages || []).length === 2,
      fromLines.parts.soak ? fromLines.parts.soak.samples.length + ' samples' : 'no soak');
  }
  if (name === 'stations') stationChecks(run, check, { r, P, fromLines });
  if (spec.lose) lostChecks(run, check, { r, P, fromLines });
  if (spec.memory) memoryChecks(run, check, { r, P, byId, fromLines });
  if (name === 'logosCount') {
    const L = P.logos || {}, c = L.logos || {}, ld = c.loader || {};
    check('report ok, the part logos done without its passes', r.ok === true && r.finishReason === 'all parts' && JSON.stringify(r.done) === JSON.stringify(['logos']) && L.ok === true && (L.variants || []).length === 0, (r.error || '') + ' ' + JSON.stringify(r.done) + ' ' + (L.skipped || L.error || ''));
    check('every channel but one has its logo, the one is "no logo" and no failure', c.known > 2 && c.have === c.known - 1 && c.small === c.have && ld.none === 1 && ld.failed === 0 && ld.loaded === c.have && c.lastError === '', JSON.stringify(c));
    check('the logos were asked of this run\'s server by the names of the rule', run.state.logoAsked.length >= c.known && run.state.logoAsked.every((p) => /^\/logo-server\/(hd\/|radio\/)?[a-z0-9_*()]+\.png$/.test(p)), run.state.logoAsked.slice(0, 4).join(' '));
  }
  if (name === 'logos') {
    const L = P.logos || {}, names = (L.variants || []).map((v) => v.name);
    check('report ok, the part logos done', r.ok === true && r.finishReason === 'all parts' && JSON.stringify(r.done) === JSON.stringify(['logos']) && L.ok === true, (r.error || '') + ' ' + JSON.stringify(r.done) + ' ' + (L.skipped || L.error || ''));
    check('logos were there, each with its small picture', L.logos && L.logos.have > 0 && L.logos.small === L.logos.have, JSON.stringify(L.logos));
    check('five variants in order, none skipped, each back at the top of the list', names.join(',') === 'off,plain,pinned,small,offAgain' && L.variants.every((v) => !v.skipped && v.backAtTop && v.steps > 0), JSON.stringify((L.variants || []).map((v) => [v.name, v.skipped || v.steps, v.backAtTop])));
    const passes = [];
    names.forEach((n) => ['down', 'up', 'fastDown', 'fastUp'].forEach((p) => passes.push(n + '.' + p)));
    const bad = passes.filter((k) => { const s = (L.series || {})[k]; return !(s && s.all && s.all.steps > 0 && s.all.effective === s.all.steps && s.frames && s.frames.frames > 0 && s.wallMs > 0); });
    check('every pass has its steps (each moved the cursor), its time and its frames', bad.length === 0, bad.join(', '));
    check('the setting is put back afterwards and the pictures are in memory', r.settings && L.variants.length === 5 && L.variants[2].pinMs !== undefined, JSON.stringify(r.settings));
  }
  if (name === 'programmes') {
    const G = P.programmes || {}, L = G.load || {}, K = P.kept || {}, steps = L.engine && L.engine.steps ? L.engine.steps : [];
    check('report ok, the parts programmes and kept done', r.ok === true && r.finishReason === 'all parts' && JSON.stringify(r.done) === JSON.stringify(['programmes', 'kept']) && G.ok === true && K.ok === true,
      (r.error || '') + ' ' + JSON.stringify(r.done) + ' ' + (G.skipped || G.error || '') + ' ' + (K.skipped || K.error || ''));
    const win = (x) => x && !x.skipped && x.tables && x.tables.result === 'read' && x.reading && x.after && x.reading.samples.length >= 5 && x.after.samples.length >= 5 && x.reading.longTasks && typeof x.reading.ms === 'number';
    check('the reading next to a playing channel was measured twice, on two multiplexes', win(G.readingFirst) && win(G.readingAgain) && G.readingFirst.channel.mux !== G.readingAgain.channel.mux,
      JSON.stringify([G.readingFirst && (G.readingFirst.skipped || G.readingFirst.tables), G.readingAgain && (G.readingAgain.skipped || G.readingAgain.tables)]));
    check('the load ran to its end: every multiplex that was due was read, a message each', L.result === 'done' && L.total >= 2 && L.muxes === L.total && steps.length === L.total && steps.every((s) => s.result === 'read') &&
      L.progress.length === L.total + 1 && typeof L.pausedMs === 'number', L.result + ', ' + L.muxes + ' of ' + L.total + ', ' + steps.map((s) => s.result).join(','));
    check('the channel that played came back, and the copy was kept', L.resume && L.resume.result === 'playing' && L.kept && L.kept.saved && L.kept.saved.bytes > 0 && typeof L.kept.saved.writeMs === 'number' && L.kept.saved.read === L.kept.saved.muxes,
      JSON.stringify([L.resume, L.kept]));
    // one tables-only SETUP per multiplex, in the box's own log
    const tables = run.boxLog.filter((e) => e.method === 'SETUP' && /[?&]pids=0,16,17,18,20(&|$)/.test(e.uri || ''));
    check('the box saw one tables-only SETUP per multiplex of the load', tables.length === L.total, tables.length + ' of ' + L.total);
    check('the guide was stepped through before and after', G.series && G.series.guideBefore && G.series.guideAfter && G.series.guideAfter.all.effective === SMALL.guideSteps, JSON.stringify([G.guideBefore, G.guideAfter]));
    const s = r.starts || [], last = s[s.length - 1] || {};
    check('two starts, the second read what the first kept', s.map((x) => x.kind).join(',') === 'install,cold' && s[0].kept && s[0].kept.loaded && s[0].kept.loaded.bytes === 0 && last.kept && last.kept.loaded && last.kept.loaded.bytes === L.kept.saved.bytes &&
      last.kept.loaded.muxes === L.kept.saved.muxes && (K.starts || []).length === 2, JSON.stringify(s.map((x) => [x.kind, x.kept && x.kept.loaded])));
    check('the summary has the two parts', summary.lines(r).some((l) => /^programmes: the programme data/.test(l)) && summary.lines(r).some((l) => /^kept: the starts/.test(l)), '');
  }
  if (name === 'teletext') {
    const X = P.teletext || {}, l = X.stretches || [], by = (n) => l.filter((s) => s.name === n);
    check('report ok, the part teletext done', r.ok === true && r.finishReason === 'all parts' && JSON.stringify(r.done) === JSON.stringify(['teletext']) && X.ok === true, (r.error || '') + ' ' + JSON.stringify(r.done) + ' ' + (X.skipped || X.error || ''));
    check('every stretch in its order, none skipped, playing at each end', l.map((s) => s.name).join(', ') === 'closed, first opening, closed, opened again, opened again, left open, closed, subtitles, closed, reading only, closed' && l.every((s) => !s.skipped && s.ok),
      l.map((s) => s.name + (s.skipped ? ' skipped: ' + s.skipped : s.ok ? '' : ' ' + s.phase)).join(', '));
    check('every stretch has its loss, errors, holds, loads and long tasks', l.every((s) => s.rows && s.rows.length >= 2 && ['rtpLoss', 'ccErrors', 'pauses100', 'holds', 'holdMs', 'appCpuPct', 'svcCpuPct', 'tvLoadPct'].every((k) => typeof s[k] === 'number') && s.longTasks && s.frames && s.frames.frames > 0),
      JSON.stringify(l.map((s) => [s.name, s.rtpLoss, s.ccErrors, s.pauses100, s.holds, s.appCpuPct, s.svcCpuPct, s.tvLoadPct, s.rows && s.rows.length])).slice(0, 900));
    const opened = by('first opening').concat(by('opened again'), by('left open'));
    check('the keys opened teletext each time and Zurück closed it at once', opened.length === 4 && opened.every((s) => s.opened && s.closed && s.key && s.key.effect && s.draws && s.draws.full.n > 0), JSON.stringify(opened.map((s) => [s.opened, s.closed, s.draws && s.draws.full.n])));
    check('teletext is not on the screen in the other stretches', by('closed').concat(by('reading only'), by('subtitles')).every((s) => s.overlay === null && s.draws && s.draws.full.n === 0 && s.draws.part.n === 0), '');
    const alone = by('reading only')[0] || {}, first = by('first opening')[0] || {};
    check('the reader alone read pages, from none, as the first opening did', alone.reader && first.reader && alone.reader.store.pages > 50 && first.reader.store.pages > 50 && alone.reader.tuneId !== first.reader.tuneId && alone.reader.firstPageMs !== null,
      JSON.stringify([first.reader && first.reader.store, alone.reader && alone.reader.store]));
    const sub = by('subtitles')[0] || {};
    check('subtitles: the page with text was chosen, drawn, and off again', sub.page && sub.page.text !== false && sub.draws && sub.draws.subs && sub.draws.subs.n > 0 && sub.offAgain === true, JSON.stringify([sub.page, sub.draws, sub.offAgain]));
    check('the summary has the part, from the report and from the progress lines', summary.lines(r).some((x) => /^teletext: teletext next to the picture/.test(x)) && fromLines.parts.teletext && fromLines.parts.teletext.stretches.length === l.length, '');
    // a driver's change needs its distance: the box's log says so
    check('two changes, away and back', (X.changes || []).length === 2 && X.changes.every((c) => c.result === 'playing'), JSON.stringify((X.changes || []).map((c) => [c.channel.name, c.result])));
  }
  if (name === 'find') {
    const F = P.find || {}, s = F.search || {}, a = s.answer || {}, w = F.way || {};
    check('report ok, the part find done', r.ok === true && r.finishReason === 'all parts' && JSON.stringify(r.done) === JSON.stringify(['find']) && F.ok === true, (r.error || '') + ' ' + JSON.stringify(r.done) + ' ' + (F.error || ''));
    check('the search by itself found the box', !s.error && a.ok === true && JSON.stringify(a.found) === JSON.stringify([{ host: env.BOX, name: 'FRITZ!Box 6690 Cable' }]) && a.sent >= 1 && a.cached === false, JSON.stringify(s));
    check('an address without a box entered: the box found, its list loaded, the toast', w.wrong === FIND_WRONG && w.box && w.box.address === env.BOX && w.box.was === FIND_WRONG && w.channels && w.channels.n > 0 && !w.error &&
      w.toast === 'FRITZ!Box 6690 Cable gefunden unter ' + env.BOX, JSON.stringify(w));
    check('the setting followed (the factory address is "not set") and is the one from before', w.after && w.after.box === '' && w.after.errorShown === null && F.restored && F.restored.same === true && F.restored.channels > 0, JSON.stringify([w.after, F.restored]));
    check('the channel went on playing', w.before && w.before.phase === 'playing' && w.after.phase === 'playing', JSON.stringify([w.before, w.after]));
    check('the summary has the part', summary.lines(r).some((l) => /^find: the box found by the app/.test(l)), '');
  }
  if (name === 'probe') {
    const s = r.starts || [];
    check('report ok; the start without the probe is followed by one cold start with it', r.ok === true && s.map((x) => x.kind).join(',') === 'install,cold' && s[0].probe.error && s[0].probe.fix && !s[1].probe.error,
      (r.error || '') + ' ' + JSON.stringify(s.map((x) => [x.kind, x.probe])));
  }
  void gaps;
  return out;
}

function stationChecks(run, check, x) {
  const p = x.P.stations || {}, rows = p.rows || [], text = summary.lines(x.r).join('\n'), names = rows.map((q) => (q.channel ? q.channel.name : q.asked));
  check('report ok, stations before the long run', x.r.ok === true && JSON.stringify(x.r.done) === JSON.stringify(['stations', 'soak']) && p.ok === true && x.P.soak.ok === true, (x.r.error || '') + ' ' + JSON.stringify(x.r.done) + ' ' + (p.error || p.skipped || ''));
  check('a row per name in their order, upper and lower case alike', names.join('|') === 'Bayern 1|Lilo.TV|Bayern|ProSieben', names.join('|'));
  const [radio, bad, none, tv] = rows.length === 4 ? rows : [{}, {}, {}, {}];
  check('the two that play: time, audio stream, the figures at the end', [radio, tv].every((q) => q.result === 'playing' && q.playingMs > 0 && q.end.playing && q.end.kbps > 0 && q.end.rtpLoss === 0 && q.words.audio.length > 0 && q.words.player.stage === 'running' && q.errors.length === 0) && /latm/.test(radio.words.audio[0][2]), JSON.stringify([radio, tv]).slice(0, 700));
  check('the one AVPlay refuses: UNSUPPORTED_FORMAT, the engine\'s and the player\'s words, bounded', bad.result === 'error' && bad.error.code === 'UNSUPPORTED_FORMAT' && bad.errors.length === 1 && bad.end.message === 'UNSUPPORTED_FORMAT' && !bad.end.playing && bad.words.player.errors.length > 0 && bad.words.retries.length === 1 && bad.words.audio.length > 0 && JSON.stringify(bad).length < 3500, JSON.stringify(bad));
  check('the name not in the list: said, with the similar one, nothing tuned', none.result === 'not found' && JSON.stringify(none.similar) === '["Bayern 1"]' && !none.channel, JSON.stringify(none));
  check('the home channel plays again afterwards', p.back && p.back.result === 'playing' && p.back.channel === x.r.channels.home.name, JSON.stringify(p.back));
  check('a line per station; the lines alone have every row', run.progress.filter((q) => /^stations \d\/4, /.test(q.say)).length === 4 && summary.fromProgress(run.progress.filter((q) => !(q.data && q.data.result)).map((q) => JSON.stringify(q)).join('\n')).parts.stations.rows.length === 4);
  check('the summary has the table and the words for the one that failed', /^stations: 4 channels by name, 2 played/m.test(text) && /Lilo\.TV\s+sd\s+error UNSUPPORTED_FORMAT/.test(text) && /Bayern\s+NOT FOUND in the channel list; similar: Bayern 1/.test(text) && /AVPlay: stage failed/.test(text));
}

// the runs lost, lostStart, lostOff and lostBox
function lostChecks(run, check, x) {
  const P = x.P, k = P.soak || {}, R = k.retries || [], away = k.away || [], text = summary.lines(x.r).join('\n'), atStart = run.spec.lose === 'start';
  const says = (re) => run.progress.filter((p) => re.test(p.say)), silent = k.columns ? k.samples.filter((s) => s[k.columns.indexOf('phase')] !== 'playing').length : 0;
  const wait = x.r.rules ? x.r.rules.retryMs : 0;
  const said = says(/^soak: kein Bild, /)[0], lost = run.state.notes.find((n) => n.what === 'lost');
  check('the loss is said at once, with its code and title where a message stands', said && (atStart ? /keine Meldung \(NO_DATA\)/ : /Meldung NO_DATA „Kein Empfang“/).test(said.say) && (atStart || said.recvAt - lost.recvAt < 18000), said ? said.say + ', ' + (said.recvAt - lost.recvAt) + ' ms after the loss' : 'no line');
  if (run.name === 'lostBox') {
    const ended = says(/^Fertig \(box\)/)[0], shut = run.lastExit ? run.lastExit.recvAt : 0, msg = said ? said.recvAt : Infinity;
    const later = run.boxLog.slice(run.state.diedIndex).filter((e) => e.method !== '(timeout)' && e.method !== 'OPTIONS');
    check('the run ended by the box rule while the message counted down', x.r.finishReason === 'box' && ended && ended.recvAt - msg < 10000 && k.messages === 1 && R.length === 0, (x.r.error || '') + ', ' + (ended ? ended.recvAt - msg : '-') + ' ms after the message');
    check('the app stayed open past the end of its countdown, and only TEARDOWN went to the box', shut - msg > 12000 && later.length >= 1 && later.every((e) => e.method === 'TEARDOWN'), shut - msg + ' ms, ' + later.map((e) => e.method).join(' '));
    return;
  }
  // (the start of a page is no tune of the driver's timing: the pause before it is scaled here)
  const all = run.boxLog.filter((e) => e.method === 'SETUP').map((e) => e.t), again = (says(/^Neustart /)[0] || {}).recvAt, started = all.findIndex((t) => t > again), gaps = all.map((t, i) => t - all[i - 1]).slice(started + 1);
  check('no two tunes within 4.5 s from the start of the page on, whoever made them', started > 0 && gaps.length > 0 && gaps.every((g) => g >= 4480), 'min ' + Math.min.apply(null, gaps) + ' ms over ' + gaps.length);
  check('report ok, the parts done to their end', x.r.ok === true && x.r.finishReason === 'all parts' && JSON.stringify(x.r.done) === JSON.stringify(run.spec.cfg.parts) && k.activeMs >= run.spec.cfg.soakMs * 0.98, (x.r.error || '') + ' ' + JSON.stringify(x.r.done));
  // (at the start the loss lies in the warm-up, which none of the figures covers)
  const warned = /WARNING: no stream played for .* of the first window .* of the last window/.test(text) && /WARNING: not all of the time under "stream" had one/.test(text);
  check('the samples show the time without a stream, the summary prints it, with a warning where it lies in the figures', silent > 0 && /NO PLAYING STREAM for /.test(text) && (run.name === 'lostStart' ? !/WARNING/.test(text) : run.name === 'lostOff' ? /WARNING/.test(text) : warned), silent + ' samples');
  const cut = summary.fromProgress(run.progress.filter((p) => !(p.data && p.data.part && p.data.result)).map((p) => JSON.stringify(p)).join('\n')).parts.soak || {};
  check('the progress lines alone have the events, the messages and the retries', JSON.stringify([cut.events, cut.messages, cut.retries]) === JSON.stringify([k.events, k.messages, k.retries]) && (cut.away || []).length === away.length, JSON.stringify([cut.messages, (cut.events || []).length, (cut.retries || []).length]));
  const from = said ? said.recvAt : 0, to = (says(/^Teil soak fertig/)[0] || {}).recvAt, setups = run.boxLog.filter((e) => e.method === 'SETUP' && e.t > from && e.t < to);
  const E = k.errors || [], e0 = E[0] || {}, codes = E.map((e) => e.code).join(',');
  check('each error has the engine\'s own words, bounded, in the report, the lines and the summary', codes === { lost: 'NO_DATA,NO_DATA,TUNERS_BUSY', lostStart: 'NO_DATA,UNSUPPORTED_FORMAT', lostOff: 'NO_DATA,NO_DATA' }[run.name] && E.every((e) => e.detail && e.tune && JSON.stringify(e).length < 800) && JSON.stringify(cut.errors) === JSON.stringify(E) && /no RTP packets for/.test(e0.detail) &&
    (atStart ? e0.tune.ranMs === null && e0.t === 0 : e0.tune.ranMs > 10000 && e0.tune.stalls.length > 0) && text.indexOf('NO_DATA "' + e0.detail + '"') > 0, codes + ' ' + JSON.stringify(E).slice(0, 900));
  const tries = (part) => (part.events || []).filter((e) => e[1] === 'the app tries again by itself').length;
  if (run.name === 'lost') {
    // from each message to the app's tune after it
    const waits = says(/^soak: (weiter )?kein Bild, /).map((p) => { const s = setups.find((e) => e.t > p.recvAt); return s ? s.t - p.recvAt : null; });
    check('soak: the app tuned three times, 10, 20 and 40 s after its messages', setups.length === 3 && waits.length === 3 && waits.every((w, i) => Math.abs(w - [10000, 20000, 40000][i]) < 2500), waits.join(', ') + ' ms, ' + setups.length + ' SETUP');
    check('soak: the driver made no retry, although its longest wait was over', R.length === 0 && wait > 0 && x.r.rules.retryMaxMs < 38000, R.length + ' retries, waits ' + wait + ' to ' + x.r.rules.retryMaxMs + ' ms');
    check('soak: three messages, one outage, closed by the app itself; said so in a line and in the summary', k.messages === 3 && away.length === 1 && away[0][3] === 'self' && tries(k) >= 2 && says(/^soak: Bild von selbst wieder da nach/).length === 1 && k.events.some((e) => /^came back by itself after \d+ s$/.test(e[1])) && /NO_DATA, came back by itself after/.test(text) && /messages of the app: 3; retries of the driver: 0/.test(text), JSON.stringify([k.messages, away, k.events.map((e) => e[1].slice(0, 40))]));
    check('soak: the regular lines name messages and time', says(/^soak \d+ min: .*3 Meldungen, .* ohne Bild$/).length > 0, (says(/^soak \d+ min: .*ohne Bild/)[0] || {}).say);
    const c = P.churn || {}, a = c.away || [], ch = c.changes || [], c0 = (says(/^Teil churn .*beginnt/)[0] || {}).recvAt, c1 = (says(/^Teil churn fertig/)[0] || {}).recvAt;
    const S = run.boxLog.filter((e) => e.method === 'SETUP' && e.t > c0 && e.t < c1).map((e) => e.t);
    check('churn: the first loss ends with the planned change, the second with the app\'s own tune or the change right after it; every change played, no retry of the driver', (c.retries || []).length === 0 && a.length === 2 && a[0][3] === 'change' && /^(self|change)$/.test(a[1][3]) && c.messages === 2 && ch.length === 3 && ch.every((q) => q[2] === 'playing') && S.length === 4, JSON.stringify([a, ch.map((q) => [q[0], q[2]]), S.length]));
    // changes 1, 2, the app's tune, change 3: due at the fixed rate, sent later
    const held = S.length === 4 && ch.length === 3 ? S[3] - S[1] - (ch[2][0] - ch[1][0]) * SCALE : 0;
    check('churn: a change due less than 4.5 s after the app\'s own tune waited for the 4.5 s', S.length === 4 && held > 500 && S[3] - S[2] >= 4480 && S[3] - S[2] < 6500, 'held for ' + Math.round(held) + ' ms, sent ' + (S[3] - S[2]) + ' ms after the app\'s');
    const s = summary.lines(x.r).filter((l) => /around the change\(s\) at minute/.test(l));
    check('churn: the summary names the changes whose steps lie over a loss', s.length === 1, s[0]);
  }
  if (atStart) check('the part says that it begins without a picture', says(/^Teil soak beginnt ohne Bild: .*NO_DATA/).length === 1 && k.startedWithout && k.startedWithout.result === 'error' && away.length > 0 && away[0][0] < 5000 && /the part began without a picture: NO_DATA/.test(text), JSON.stringify([k.startedWithout, away]));
  if (run.name === 'lostStart') {
    check('the driver\'s own retries: one on the closed message, one on a message without a new attempt, which plays', R.map((r) => r.code + ' ' + r.result + ' ' + r.error).join(', ') === 'NO_DATA error UNSUPPORTED_FORMAT, UNSUPPORTED_FORMAT playing null' && setups.length === 2 && k.messages === 1 && tries(k) === 0 && away.length === 1 && away[0][3] === 'retry', JSON.stringify([R, away, setups.length]));
    check('the first retry after the wait, the failed one doubles it', wait > 0 && R.length === 2 && R.every((r, i) => r.waitedMs >= wait * (i + 1) && r.waitedMs < wait * (i + 1) + 3500), R.map((r) => r.waitedMs).join(', ') + ' ms, the wait ' + wait);
    check('the regular lines name messages, time and retries', says(/^soak \d+ min: .*1 Meldung, .* ohne Bild, 2 neue Versuche/).length > 0, (says(/^soak \d+ min: .*ohne Bild/)[0] || {}).say);
  }
  if (run.name === 'lostOff') {
    const back = run.state.notes.find((n) => n.what === 'given back'), again = run.state.notes.find((n) => n.what === 'lost again');
    check('no retry of the driver: nothing went to the box until the planned change, which brought the picture', wait === 0 && R.length === 0 && setups.length === 2 && back && again && setups[0].t - back.recvAt > 20000 && setups[0].t < again.recvAt && away.length === 2 && away[0][3] === 'change' && (k.changes || []).length === 1, JSON.stringify([away, setups.map((e) => e.t - from)]));
    const u = k.uses || [], m = says(/^soak: kein Bild, Meldung NO_DATA/)[0];
    check('lost again, the app brings it back after its 10 s', away.length === 2 && away[1][3] === 'self' && k.messages === 1 && m && setups.length === 2 && Math.abs(setups[1].t - m.recvAt - 10000) < 2500, (m && setups[1] ? setups[1].t - m.recvAt : '-') + ' ms after the message');
    check('the use of the interface is left out while the stream is away, once inside the countdown', u.length === 2 && u.every((q) => q[1] === 0) && away.length === 2 && u[1][0] > away[1][0] && u[1][0] < away[1][1], JSON.stringify([u, away]));
  }
}

// the runs memory2 and memory2denied
function memoryChecks(run, check, x) {
  // a state that did not fit was saved without snapshots the PC has: they come from the lines
  const given = x.r, r = summary.fill(JSON.parse(JSON.stringify(given)), x.fromLines), P = r.parts || {}, cfg = run.spec.cfg, denied = !!run.spec.memory.denied, order = ['idle', 'soak', 'rest', 'churn', 'after'];
  check('report ok, the five parts done in their order', r.ok === true && r.finishReason === 'all parts' && JSON.stringify(r.done) === JSON.stringify(order) && order.every((k) => P[k] && P[k].ok === true),
    (r.error || '') + ' ' + JSON.stringify(r.done) + ' ' + order.map((k) => (P[k] && (P[k].skipped || P[k].error)) || '').join(' '));
  check('four starts: install, warm (before the long run), warm and cold (the part after)', (r.starts || []).map((s) => s.kind).join(',') === 'install,warm,warm,cold', (r.starts || []).map((s) => s.kind).join(','));
  const line = (re) => run.progress.find((p) => re.test(p.say));
  const box = run.boxLog.filter((e) => e.method !== 'OPTIONS');
  const between = (id) => { const a = line(new RegExp('^Teil ' + id + ' .*beginnt')), b = line(new RegExp('^Teil ' + id + ' fertig')); return a && b ? { from: a.recvAt, to: b.recvAt, log: box.filter((e) => e.t >= a.recvAt - 20 && e.t <= b.recvAt) } : null; };
  const S = {};
  for (const id of ['idle', 'rest']) {
    const w = S[id] = between(id), m = w ? w.log.map((e) => e.method) : [], quiet = w && w.log.length > 1 ? w.log[1].t - w.log[0].t : 0;
    check(id + ': the box saw one TEARDOWN at the start, no request for the whole time, then the one tune at the end', m.join(' ') === 'TEARDOWN SETUP PLAY' && quiet >= cfg.idleMs * SCALE && P[id].stop && P[id].stop.code === 200,
      m.join(' ') + ', ' + quiet + ' ms without a request of ' + cfg.idleMs * SCALE + ', stop ' + JSON.stringify(P[id] && P[id].stop));
    const c = P[id].columns, phase = c.indexOf('phase'), kbps = c.indexOf('kbps');
    check(id + ': nothing played in any sample, no bit rate; the home channel plays again after it', P[id].samples.length > 5 && P[id].samples.every((s) => s[phase] === 'idle' && s[kbps] === null) && P[id].back.length >= 1 && P[id].back[P[id].back.length - 1].result === 'playing' &&
      P[id].back[P[id].back.length - 1].channel === r.channels.home.name, JSON.stringify(P[id].back));
    // the screensaver: off for the whole stretch (the last call before each moment of it says off)
    const calls = run.state.notes.filter((n) => n.what === 'saver').sort((a, b) => a.at - b.at);
    const inside = w ? calls.filter((n) => n.at > w.log[0].t + 1500 && n.at < w.to) : [], before = w ? calls.filter((n) => n.at <= w.log[0].t + 1500).pop() : null;
    check(id + ': the screensaver is held off without a stream', before && before.on === false && inside.every((n) => !n.on) && P[id].saver.every((s) => s[1] === 'off' && s[2] === 'ok'), JSON.stringify([before, inside.length, P[id].saver.length]));
  }
  check('rest ran in the app process of the long run, idle in the one before', P.rest.load === P.soak.load && P.idle.load === P.soak.load - 1 && P.churn.load === P.soak.load, [P.idle.load, P.soak.load, P.rest.load, P.churn.load].join(','));
  // the driver's own tunes: everything from the first part on but the starts of the page
  const mine = [];
  for (const id of ['idle', 'rest', 'churn']) { const w = between(id); if (w) for (const e of w.log) if (e.method === 'SETUP') mine.push(e.t); }
  const all = box.filter((e) => e.method === 'SETUP').map((e) => e.t), gaps = mine.map((t) => { const p = all.filter((y) => y < t).pop(); return p ? t - p : Infinity; });
  check('every tune of the driver at least 4.5 s after the one before', gaps.length >= 4 && gaps.every((g) => g >= 4480), 'min ' + Math.min.apply(null, gaps) + ' ms over ' + gaps.length);
  const cols = P.soak.columns, i0 = cols.indexOf('procSumMB'), i = (n) => cols.indexOf(n);
  const stretches = ['idle', 'soak', 'rest', 'churn'].map((k) => P[k]).concat(P.after.stages.map((g) => Object.assign({ columns: P.after.columns }, g)));
  check('every sample has the new columns behind the old ones, the processes added up in each', i0 === 17 && stretches.every((k) => k.samples.every((s) => s.length === cols.length && typeof s[i0] === 'number' && s[i0 + 1] > 100 && typeof s[i('memFreeMB')] === 'number')), cols.slice(16).join(','));
  check('every stretch has a snapshot at its start and its end, and those in between', stretches.every((k) => k.snaps.length >= 2 && k.snaps[0].t < cfg.sampleMs && k.snaps[k.snaps.length - 1].t === k.samples[k.samples.length - 1][0] && k.ends.length === 2 && k.ends[0].at === 'start' && k.ends[1].at === 'end') &&
    ['idle', 'soak', 'rest', 'churn'].every((k) => P[k].snaps.length >= P[k].wantedMs / cfg.procMs * 0.6), stretches.map((k) => k.snaps.length).join(','));
  const names = (r.procs || []).map((p) => p[1]);
  check('the processes are named once, those under 1 MB and the kernel\'s threads are one sum', names.indexOf('media-server') >= 0 && names.indexOf('tv-daemon-0') < 0 && !names.some((n) => /^kworker/.test(n)) && new Set((r.procs || []).map((p) => p[0])).size === names.length, names.length + ' processes');
  const c = P.churn.churn || {}, n = (P.churn.changes || []).length;
  check('churn: changes at the fixed rate, all played; copies followed some and not others', n >= 2 && P.churn.changes.every((k) => k[2] === 'playing') && (P.churn.keeps || []).length >= 1 && c.copy && c.copy.n >= 1 && c.none.n >= 1 && P.churn.changes.slice(1).every((k, j) => Math.abs(k[0] - P.churn.changes[j][0] - P.churn.changeMs) < 60000),
    n + ' changes, ' + (P.churn.keeps || []).length + ' copies, with ' + (c.copy && c.copy.n) + ', without ' + (c.none && c.none.n) + ', copies after ' + JSON.stringify((c.steps || []).map((s) => (s.copyAfterMs === null ? null : Math.round(s.copyAfterMs / 1000)))) + ' s');
  const text = summary.lines(r).join('\n'), Q = require('./calc.js');
  const cmp = Q.compareStretches(P, r.procs), top = cmp.processes[0] || {};
  check('the summary names the process that grows, and that it does so with the stream only', top.name === 'media-server' && Math.abs(top.perHour.soak - 60) < 15 && Math.abs(top.perHour.idle) < 3 && Math.abs(top.perHour.rest) < 3 && /where the TV's memory goes/.test(text) && /media-server \(700\)/.test(text), JSON.stringify(top));
  const bal = Q.stretchSummary(P.soak, r.procs).balance, kernel = bal.find((b) => b.of === 'memFreeMB');
  const unread = ['cacheMB', 'shmemMB', 'anonMB', 'slabMB', 'swapUsedMB', 'zramMB'];
  if (denied) {
    check('nothing readable: the columns are null in every sample, the reasons are in the report, no event', stretches.every((k) => k.samples.every((s) => unread.every((u) => s[i(u)] === null)) && !(k.events || []).length) && r.readable && ['meminfo', 'vmstat', 'swaps', 'zram'].every((k) => /EACCES/.test(r.readable[k])) &&
      r.readable.status.ok === 0 && /EACCES/.test(r.readable.status.error) && r.readable.cmdline.ok === 0, JSON.stringify(r.readable).slice(0, 300));
    check('nothing readable: the summary says so instead of zeros', /not readable: .*meminfo \(EACCES/.test(text) && kernel && kernel.unknown.length >= 4 && /cache not readable, shmem not readable/.test(text) && P.soak.snaps.every((s) => s.p.every((v, j) => j % 4 !== 3 || v === -1)), kernel ? kernel.unknown.join(', ') : '-');
    check('a state too large for the TV\'s storage was saved without what the PC has; the run lost nothing', r.state && r.state.lighter > 0 && r.state.failed === 0 && r.state.maxChars <= run.spec.quota && order.some((k) => given.parts[k].dropped) && order.some((k) => given.parts[k].droppedRows) && /NOT ALL IS IN THIS REPORT/.test(summary.lines(given).join('\n')) && !/NOT ALL IS IN THIS REPORT/.test(text),
      JSON.stringify([r.state, order.map((k) => [given.parts[k].dropped, given.parts[k].droppedRows])]));
  } else {
    check('the balance of the long run names what the model takes, the rest is "not accounted"', kernel && kernel.unknown.length === 0 && Math.abs(kernel.notAccountedMB) < 6 && kernel.items.find((k) => k.what === 'processes').mb > 0, JSON.stringify(kernel));
    check('the TV\'s figure is known as MemAvailable, its cache not counted', Q.stretchSummary(P.soak, r.procs).free.is === 'memAvailMB' && bal.find((b) => b.of === 'tvFreeMB').items.find((k) => k.what === 'cache').counted === false, JSON.stringify(Q.stretchSummary(P.soak, r.procs).free));
    check('what was readable is in the report, with the reasons for the rest', r.readable && r.readable.meminfo === 'ok' && r.readable.zram === 'ok' && r.readable.status.ok === 73 && /EACCES/.test(r.readable.cgroup), JSON.stringify(r.readable).slice(0, 300));
    check('the readings are timed and the state\'s size is recorded, every save worked', r.readings && r.readings.procsFull && r.readings.mem && r.readings.sample && r.state && r.state.maxChars > 1000 && r.state.failed === 0 && r.state.lighter === 0, JSON.stringify([r.readings, r.state]));
  }
  const f = x.fromLines, before = run.progress.filter((p) => !(p.data && p.data.part && p.data.result)).map((p) => JSON.stringify(p)).join('\n');
  // a run that was cut: only the lines sent while the parts ran
  const cut = summary.fromProgress(before);
  check('the progress lines alone hold every sample and snapshot of the stretches, and the names', ['idle', 'soak', 'rest', 'churn'].every((k) => cut.parts[k] && cut.parts[k].samples.length === P[k].samples.length && cut.parts[k].snaps.length === P[k].snaps.length && P[k].snaps.length === given.parts[k].snaps.length + (given.parts[k].dropped || 0)) &&
    cut.procs.filter(Boolean).length === r.procs.length && cut.parts.after.stages.length === 2 && /media-server/.test(summary.lines(cut).join('\n')) && f.parts.churn.samples.length === P.churn.samples.length,
    ['idle', 'soak', 'rest', 'churn'].map((k) => k + ' ' + (cut.parts[k] ? cut.parts[k].samples.length + '/' + cut.parts[k].snaps.length : '-') + ' of ' + P[k].samples.length + '/' + P[k].snaps.length).join(', '));
}

async function main() {
  const names = RUN.split(',').map((x) => x.trim()).filter(Boolean);
  for (const n of names) if (!RUNS[n]) throw new Error('unknown run ' + n + ' (' + Object.keys(RUNS).join(', ') + ')');
  const dir = unpack();
  let allOk = true;
  const out = [];
  for (const name of names) {
    const run = await runOne(name, dir);
    const list = checks(run);
    allOk = allOk && list.every((c) => c.ok);
    out.push({ run: name, source: run.source, wallMs: run.wallMs, checks: list, file: path.join(OUT, name + '.json') });
    if (!JSON_OUT) {
      console.log('\n== ' + name + ' (' + run.source + ', ' + Math.round(run.wallMs / 1000) + ' s, report ' + path.relative(env.ROOT, path.join(OUT, name + '.json')) + ')');
      if (run.report && run.report.kind) console.log(summary.lines(run.report).map((l) => '  ' + l.slice(0, 320)).join('\n'));
      console.log('checks:');
      for (const c of list) console.log('  ' + (c.ok ? 'ok  ' : 'FAIL') + ' ' + c.name + (c.info ? ' - ' + c.info.slice(0, 400) : ''));
      if (!list.every((c) => c.ok)) console.log('chromium stderr (tail):\n' + run.stderr.slice(-1500));
    }
  }
  if (JSON_OUT) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  process.exitCode = allOk ? 0 : 1;
}

process.on('exit', () => { for (const d of temp) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* ignore */ } } });
main().catch((e) => { console.error(e); process.exitCode = 1; });
