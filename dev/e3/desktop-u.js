#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Desktop dry runs of the unattended E3 packages, without TV and box: round B
// (dev/e3/round-b.html + round-b.js), the tune-gap run (dev/e3/gap.html + gap.js), round C
// (dev/e3/round-c.html + round-c.js), the zap run (dev/e3/zap.html + zap.js) and the "Mitlesen"
// run (dev/e3/readalong.html + readalong.js), all on dev/e3/common.js.
//   - the relay service on a fake box (test/engine.env.js) with the recordings of fixtures/
//     (Das Erste HD, ProSieben, QVC HD, Lilo.TV, Bayern 1; synthetic stand-ins with --synth or
//     without fixtures) and a synthetic "wedotv Movies HD";
//   - the page with the fake AVPlay and a fake tizen (dev/fake-tv.js) in headless Chromium; the
//     page's stretches shortened by FTV_E3.timeScale (the tune gaps are not shortened). Round B:
//     the fake prepares radio in 5 s (the TV took 4.1 s in E2), so the TV tune of part a (ii)
//     cuts a radio prepare, and a prepare cut off makes the next one fail once (the fake's
//     model of a fault seen once on the TV, unproven); the service probe's answers (CPU, /proc)
//     come from this process (dev/engine-run.js does the same).
// Runs (--run, comma-separated, or a group):
//   round-b            round B to its end
//   round-b-box        the box stops answering (RTSP and RTP) while Das Erste HD plays in part a:
//                      the abort rule (one stop, 60 s scaled, one status check, report "box")
//   round-b-resume     the page is reloaded during part b (the app closed and opened again): the
//                      run goes on with part b; OK during part c ends it (tuner released, report)
//   gap                the tune-gap run to its end
//   gap-stop-setup     the box stops answering right after a TEARDOWN of series 2 was answered:
//                      the first request without an answer is a SETUP
//   gap-stop-teardown  the box stops answering (and sending RTP) while a channel of series 2
//                      plays: the first request without an answer is the next change's TEARDOWN
//   gap-hidden         the page is hidden for 2 s during series 2 (Home on the remote; here
//                      document.hidden is faked and visibilitychange sent): the stream stops at
//                      once, shown again the page starts anew and goes on with series 2
//   round-c            round C to its end: the page hides itself (the fake tizen's hide() comes back
//                      after 3 s), the service quits and the engine starts it again, keep-alive
//                      (the service's keepaliveMs 3000 here), the long run and text pass/drop; the
//                      service ends on /quit as on the TV (test/engine.env.js quit 'tv': it answers
//                      on for 1.1 s with its old start time, then every connection is reset)
//   round-c-svc-gone   as round-c, but 3 s after the channel of part k plays the service ends at once (no lingering)
//                      and stays away until the engine launches it again: part k waits for it and
//                      goes on, the run is not ended as the box's
//   zap                the 100 changes to their end
//   zap-stop-setup     the box stops answering right after TEARDOWN #13 was answered: the first
//                      request without an answer is a SETUP
//   zap-stop-teardown  the box stops answering (and sending RTP) 1 s after PLAY #14: the first
//                      request without an answer is the next change's TEARDOWN
//   readalong          the "Mitlesen" run to its end, its questions answered by keys. Das Erste HD
//                      has teletext subtitles without time stamps, ZDF HD DVB subtitles 2 s
//                      ahead of their time, ProSieben none
//   readalong-object   the viewer says the picture is not in the frame: the page tries the player's element
//   readalong-user     Back during a question ends the run
//   readalong-box      the box stops answering while a channel plays: one stop, nothing more to the box
//   groups: b (round-b, round-b-box, round-b-resume), g (gap, gap-stop-setup, gap-stop-teardown, gap-hidden),
//   c (round-c), z (zap, zap-stop-setup, zap-stop-teardown), m (the four of readalong), all (all five), default all; groups
//   and runs can be mixed (--run b,g or --run c,gap-hidden)
// Checks per run: the report, what it holds, the box side from the fake box's own log (methods,
// SETUP gaps, PLAY after SETUP, what came after the box stopped answering, sessions left).
//
// usage: node dev/e3/desktop-u.js [--run all|b|g|c|z|m|<runs>] [--scale 0.06] [--synth] [--json] [--shots]
//                                 [--package-b build/tv/e3/fritizen-e3-b.wgt] [--package-gap build/tv/e3/fritizen-e3-gap.wgt]
//                                 [--package-c build/tv/e3/fritizen-e3-c.wgt] [--package-zap build/tv/e3/fritizen-e3-zap.wgt]
//                                 [--package-readalong build/tv/e3/fritizen-e3-readalong.wgt]
//   --package-*: run the built package instead of the sources (its files as they are; only the
//   receiver URL and the probe address in its index.html are pointed at this process, the fakes
//   are added). --late-ms (default 2000): the service is not running until the page asks for it
//   (the fake tizen's launch), then listens that much later, as on the TV (1.2-2.2 s measured);
//   0: it runs from the start. Reports go to build/e3-desktop/<run>.json (and .progress.jsonl); --shots: the first
//   screen of each kind to build/e3-desktop/shots/. CHROMIUM, RUN_TIMEOUT_MS (default 600000 per
//   run), FIXTURES_DIR. Exit code 0 when every check passed.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const env = require('../../test/engine.env.js');
const synth = require('../../service/test/lib/synth.js');
const enc = require('../../test/teletext.enc.js');
const dvb = require('../../test/dvbsub.enc.js');
const { shooter, synthTv } = require('./desktop.js');
const summary = require('./summary-u.js');

const args = process.argv.slice(2);
const opt = (name, def) => (args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : def);
const RUN = opt('--run', 'all');
const SYNTH = args.includes('--synth');
const JSON_OUT = args.includes('--json');
const SCALE = Number(opt('--scale', '0.06'));
const TIMEOUT = Number(process.env.RUN_TIMEOUT_MS || 600000);
const OUT = path.join(env.ROOT, 'build', 'e3-desktop');
const SHOTS = args.includes('--shots');
const PACKAGES = { b: opt('--package-b', null), gap: opt('--package-gap', null), c: opt('--package-c', null), zap: opt('--package-zap', null), readalong: opt('--package-readalong', null) };
const LATE = Number(opt('--late-ms', '2000'));
const unpacked = {};
function unpack(kind) {
  if (!PACKAGES[kind]) return null;
  if (!unpacked[kind]) {
    unpacked[kind] = fs.mkdtempSync(path.join(os.tmpdir(), 'fritizen-e3u-'));
    childProcess.execFileSync('unzip', ['-q', path.resolve(PACKAGES[kind]), '-d', unpacked[kind]]);
  }
  return unpacked[kind];
}

const RUNS = {
  'round-b': { kind: 'b', page: 'round-b' },
  'round-b-box': { kind: 'b', page: 'round-b', box: 'tv-playing' },
  'round-b-resume': { kind: 'b', page: 'round-b', reloadIn: 'b', okIn: 'c' },
  gap: { kind: 'gap', page: 'gap' },
  'gap-stop-setup': { kind: 'gap', page: 'gap', box: 'after-teardown' },
  'gap-stop-teardown': { kind: 'gap', page: 'gap', box: 'while-playing' },
  'gap-hidden': { kind: 'gap', page: 'gap', hideIn: 's2' },
  'round-c': { kind: 'c', page: 'round-c', svc: { keepaliveMs: 3000 } },
  'round-c-svc-gone': { kind: 'c', page: 'round-c', svc: { keepaliveMs: 3000 }, svcGoneIn: 'k' },
  zap: { kind: 'zap', page: 'zap', stuckAfterPrepares: [10, 28] },
  'zap-stop-setup': { kind: 'zap', page: 'zap', box: 'after-teardown' },
  'zap-stop-teardown': { kind: 'zap', page: 'zap', box: 'while-playing' },
  readalong: { kind: 'readalong', page: 'readalong', answers: { place: 1, switch: 1, 'place-opened': 1, opened: 1, full: 1, sync: 1 } },
  'readalong-object': { kind: 'readalong', page: 'readalong', answers: { place: 3, 'place-object': 1, switch: 5 }, backAt: 'place-opened' },
  'readalong-user': { kind: 'readalong', page: 'readalong', answers: {}, backAt: 'place' },
  'readalong-box': { kind: 'readalong', page: 'readalong', answers: {}, box: 'first-playing' }
};
const GROUPS = { b: ['round-b', 'round-b-box', 'round-b-resume'], g: ['gap', 'gap-stop-setup', 'gap-stop-teardown', 'gap-hidden'], c: ['round-c', 'round-c-svc-gone'], z: ['zap', 'zap-stop-setup', 'zap-stop-teardown'], m: ['readalong', 'readalong-object', 'readalong-user', 'readalong-box'] };
GROUPS.all = GROUPS.b.concat(GROUPS.g, GROUPS.c, GROUPS.z, GROUPS.m);

function channels() {
  const fx = SYNTH ? null : env.fixturesDir();
  let list = [];
  if (fx) list = env.fixtureChannels(fx).filter((c) => ['Bayern 1', 'QVC HD', 'Lilo.TV', 'Das Erste HD', 'ProSieben'].includes(c.name));
  const have = (n) => list.some((c) => c.name === n);
  if (!have('Bayern 1')) {
    const r = synth.channel({ video: null, seconds: 2, audio: [{ pid: 0x102, type: 0x11, lang: 'deu', audioType: 0 }] });
    list.push({ name: 'Bayern 1', freq: 306, kind: 'radio', pids: [0, 16, 17, 18, 20, 0x100, 0x102], source: { data: r.data, bps: r.bps } });
  }
  if (!have('Das Erste HD')) list.push(synthTv('Das Erste HD', 330, { width: 1280, height: 720, interlaced: false, fps: 50, aspect: '16:9' }, 0x04));
  if (!have('ProSieben')) list.push(synthTv('ProSieben', 346, { width: 720, height: 576, interlaced: true, fps: 25, aspect: '16:9' }, 0x04));
  if (!have('QVC HD')) list.push(synthTv('QVC HD', 354, { width: 1920, height: 1080, interlaced: true, fps: 25, aspect: '16:9' }, 0x81));
  if (!have('Lilo.TV')) list.push(synthTv('Lilo.TV', 362, { width: 720, height: 576, interlaced: true, fps: 25, aspect: '16:9' }, 0x04));
  list.push(synthTv('wedotv Movies HD', 370, { width: 1920, height: 1080, interlaced: false, fps: 25, aspect: '16:9' }, 0x0f));
  return { list, source: fx ? 'fixtures (' + fx + ') and synthetic' : 'synthetic' };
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

// ZDF HD with DVB subtitles: from the third second on one every 2 s for 1.4 s, 2 s ahead of its time
function dvbChannel(freq) {
  const PID = 0x106, seconds = 60;
  const c = synth.channel({ video: 'h264', v: { width: 1280, height: 720, interlaced: false, fps: 50, aspect: '16:9' }, seconds, subtitles: true, audio: [{ pid: 0x102, type: 0x04, lang: 'deu', audioType: 0 }] });
  const parts = [];
  let frame = -1, sent = -1;
  for (let o = 0; o < c.data.length; o += 188) {
    const p = c.data.subarray(o, o + 188), pid = ((p[1] & 0x1f) << 8) | p[2];
    if (pid === 0x101 && (p[1] & 0x40)) frame += 1;
    if (pid !== PID) parts.push(p);
    const n = Math.floor(frame / 10);        // steps of 200 ms
    if (n <= sent) continue;
    sent = n;
    const due = n + 10;
    if (due < 15 || (due % 10 !== 0 && due % 10 !== 7)) continue;
    parts.push(dvb.ts(dvb.pes(due % 10 ? dvb.empty() : dvb.plain(300 + due, 40, 400, 600), 90000 + due * 18000), PID));
  }
  const data = Buffer.concat(parts);
  return { name: 'ZDF HD', freq, kind: 'tv', pids: [0, 16, 17, 18, 20, 0x100, 0x101, 0x102, PID], source: { data, bps: c.bps } };
}

function commit() {
  try { return childProcess.execSync('git rev-parse --short HEAD', { cwd: env.ROOT }).toString().trim(); } catch (e) { return 'unknown'; }
}

// the service probe's answers (dev/e3/service-probe.js), from this process
function fakeProbe(u) {
  const stat = (file) => {
    const s = fs.readFileSync(file, 'utf8');
    const a = s.indexOf('('), b = s.lastIndexOf(')');
    const f = s.slice(b + 2).split(' ');
    return { comm: s.slice(a + 1, b), utime: Number(f[11]), stime: Number(f[12]), rss: Number(f[21]) };
  };
  if (u.pathname === '/probe') {
    const cpus = { user: 0, nice: 0, sys: 0, idle: 0, irq: 0, cores: 0, perCore: [] };
    for (const c of os.cpus()) {
      const t = c.times;
      cpus.user += t.user; cpus.nice += t.nice; cpus.sys += t.sys; cpus.idle += t.idle; cpus.irq += t.irq; cpus.cores += 1;
      cpus.perCore.push([t.user + t.nice + t.sys + t.irq, t.idle]);
    }
    const m = process.memoryUsage();
    const mem = { rss: m.rss, heapUsed: m.heapUsed, heapTotal: m.heapTotal, external: m.external, maxRssKB: process.resourceUsage().maxRSS, via: ['memoryUsage'], errors: {} };
    return { ok: true, now: Date.now(), node: process.version, cpu: process.cpuUsage(), mem, cpus, loadavg: os.loadavg(), totalmem: os.totalmem(), freemem: os.freemem(), life: [{ t: Date.now(), what: 'desktop fake probe' }] };
  }
  if (u.pathname === '/mem') {
    // this PC's own figures
    const meminfo = {};
    for (const l of fs.readFileSync('/proc/meminfo', 'utf8').split('\n')) { const m = /^(.+?):\s+(\d+)/.exec(l); if (m) meminfo[m[1]] = Number(m[2]); }
    return { at: Date.now(), ms: 0.1, freemem: os.freemem(), meminfo, vmstat: null, swaps: [], zram: [], errors: { vmstat: 'not asked on the desktop' } };
  }
  if (u.pathname === '/procs') {
    const list = [];
    for (const n of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(n)) continue;
      try { list.push(Object.assign({ pid: Number(n) }, stat('/proc/' + n + '/stat'))); } catch (e) { /* gone */ }
    }
    return { at: Date.now(), list, error: null, hz: 100 };
  }
  if (u.pathname === '/relaunch') return { ok: true, after: Number(u.searchParams.get('after')) };
  if (u.pathname === '/threads') {
    const pid = u.searchParams.get('pid');
    const list = [];
    try {
      for (const n of fs.readdirSync('/proc/' + pid + '/task')) {
        try { list.push(Object.assign({ tid: Number(n) }, stat('/proc/' + pid + '/task/' + n + '/stat'))); } catch (e) { /* gone */ }
      }
    } catch (e) { return { at: Date.now(), pid, list, error: String(e.message), hz: 100 }; }
    return { at: Date.now(), pid: Number(pid), list, error: null, hz: 100 };
  }
  return null;
}

// A TV whose memory moves, for the runs about memory (dev/q1/desktop.js --run memory2): the
// answers of /procs and /mem from a model instead of this PC's own. Per hour of the run's time:
//   always           log_dump gives 12 MB back, the slab grows by 6 MB, the swap by 8 MB (3 MB in zram)
//   with a stream    media-server grows by 60 MB, Shmem by 20 MB, the file cache by 30 MB, and
//                    15 MB go to something no figure names; the app process grows by 12 MB
// and 1 MB per change in the app process. photo-frame-helper runs only for a while. 70 more
// processes keep their size, 90 kernel threads have none.
// o: { scale (the run's), playing() (does the box send), tunes() (SETUPs so far), starts() (starts
//   of the app so far), denied (true: no file but /proc/<pid>/stat can be read) }
// -> answer(u) as fakeProbe, null for what it leaves to it; answer.free(): the TV's free memory in
// bytes (the model's MemAvailable), as tizen.systeminfo would say it
function fakeMemory(o) {
  const M = { at: null, on: 0, all: 0, appOn: 0, start: 0, tunes: 0 };
  const APP = 5000;
  function step() {
    const t = Date.now();
    if (o.starts() !== M.start) { M.start = o.starts(); M.appOn = 0; M.tunes = o.tunes(); }
    if (M.at !== null) {
      const h = (t - M.at) / o.scale / 3600000;
      M.all += h;
      if (o.playing()) { M.on += h; M.appOn += h; }
    }
    M.at = t;
  }
  const mbKB = (mb) => Math.round(mb * 1e6 / 1024);
  function world() {
    step();
    const list = [];
    const add = (pid, comm, mb, cpu, cmd, swap) => list.push({ pid, comm, utime: Math.round(cpu * M.all * 360000), stime: 5, rss: Math.round(mb * 1e6 / 4096), start: pid * 10, swapKB: mbKB(swap || 0), anonKB: mbKB(mb * 0.7), fileKB: mbKB(mb * 0.3), shmemKB: 0, cmd });
    for (let i = 0; i < 90; i++) list.push({ pid: 2 + i, comm: 'kworker/u8:' + i, utime: 10, stime: Math.round(M.all * 3600), rss: 0, start: 1, swapKB: null, anonKB: null, fileKB: null, shmemKB: null, cmd: null });
    for (let i = 0; i < 70; i++) add(300 + i, 'tv-daemon-' + i, 0.4 + (i * 7 % 40) / 2, 0.001 * (i % 5), '/usr/bin/tv-daemon-' + i, 0.2 * (i % 4));
    add(700, 'media-server', 40 + 60 * M.on, 0.1, '/usr/bin/media-server --all', 0);
    add(710, 'log_dump', 60 - 12 * M.all, 0.01, '/usr/bin/log_dump', 1 + 8 * M.all);
    if (M.all > 0.08 && M.all < 0.3) add(720, 'photo-frame-hel', 9, 0.02, '/usr/apps/photo-frame-helper x', 0);
    const app = 180 + 12 * M.appOn + (o.tunes() - M.tunes);
    add(APP + M.start, 'Fritizen01.Frit', app, 0.4, '/usr/bin/wrt-loader Fritizen01.Fritizen', 0);
    const own = 0.7 * list.reduce((s, p) => s + p.rss * 4096 / 1e6, 0);
    const cache = 260 + 30 * M.on, shmem = 50 + 20 * M.on, slab = 90 + 6 * M.all, swap = 20 + 8 * M.all, zram = 8 + 3 * M.all;
    const free = 1869.5 - 300 - own - cache - shmem - slab - zram - 20 - 15 * M.on;
    return { list, own, cache, shmem, slab, swap, zram, free };
  }
  function answer(u) {
    if (u.pathname === '/procs') {
      const full = u.searchParams.get('full') === '1';
      const no = 'EACCES: permission denied, open \'/proc/300/';
      const list = world().list.map((p) => {
        const q = { pid: p.pid, comm: p.comm, utime: p.utime, stime: p.stime, rss: p.rss };
        if (!full) return q;
        return Object.assign(q, o.denied ? { start: p.start, swapKB: null, anonKB: null, fileKB: null, shmemKB: null, cmd: null } : p);
      });
      const out = { at: Date.now(), list, error: null, hz: 100, ms: full ? 9.5 : 4.2 };
      if (full) out.read = o.denied ? { status: { asked: 60, ok: 0, error: no + 'status\'' }, cmdline: { asked: 60, ok: 0, error: no + 'cmdline\'' } } : { status: { asked: 74, ok: 73, error: no + 'status\'' }, cmdline: { asked: 74, ok: 74, error: null } };
      return out;
    }
    if (u.pathname === '/mem') {
      const w = world(), all = u.searchParams.get('all') === '1';
      const out = { at: Date.now(), ms: 0.6, freemem: Math.round(w.free * 1e6), meminfo: null, vmstat: null, swaps: null, zram: null, errors: {} };
      if (all) Object.assign(out, { pressure: null, cgroup: null, dmabuf: null });
      const files = { meminfo: '/proc/meminfo', vmstat: '/proc/vmstat', swaps: '/proc/swaps', zram: '/sys/block', pressure: '/proc/pressure/memory', cgroup: '/sys/fs/cgroup/memory/memory.stat', dmabuf: '/sys/kernel/dmabuf/buffers' };
      for (const k of Object.keys(files)) if (out[k] === null && (o.denied || k === 'cgroup' || k === 'dmabuf')) out.errors[k] = 'EACCES: permission denied, open \'' + files[k] + '\'';
      if (o.denied) return out;
      const anon = w.own + w.shmem;
      out.meminfo = { MemTotal: mbKB(1869.5), MemFree: mbKB(w.free), MemAvailable: mbKB(w.free + w.cache), Buffers: mbKB(20), Cached: mbKB(w.cache + w.shmem - 20), 'Active(anon)': mbKB(anon * 0.6), 'Inactive(anon)': mbKB(anon * 0.4),
        SwapTotal: mbKB(700), SwapFree: mbKB(700 - w.swap), AnonPages: mbKB(w.own), Shmem: mbKB(w.shmem), Slab: mbKB(w.slab), KernelStack: mbKB(8), PageTables: mbKB(12) };
      out.vmstat = { pswpout: Math.round(w.swap * 244), pgfault: Math.round(M.all * 1e6), oom_kill: 0 };
      out.swaps = [{ name: '/dev/zram0', sizeKB: mbKB(700), usedKB: mbKB(w.swap) }];
      out.zram = [{ name: 'zram0', disksize: 700e6, orig: w.swap * 1e6, compr: w.zram * 0.95e6, used: Math.round(w.zram * 1e6), limit: 0, usedMax: Math.round(w.zram * 1e6), same: 0 }];
      if (all) out.pressure = 'some avg10=0.00 avg60=0.00 avg300=0.00 total=0';
      return out;
    }
    return null;
  }
  answer.free = () => { const w = world(); return Math.round((w.free + w.cache) * 1e6); };
  return answer;
}

function e3Config(spec, base) {
  const c = { report: base.replace(/\/$/, ''), timeScale: SCALE };
  if (spec.kind === 'b') Object.assign(c, { latm: 'pass', probe: base.replace(/\/$/, ''), appId: 'Fritizen01.Fritizen', appComm: env.browserComm(), sampleMs: 1000 });
  if (spec.kind === 'c' || spec.kind === 'zap') Object.assign(c, { probe: base.replace(/\/$/, ''), appId: 'Fritizen01.Fritizen', appComm: env.browserComm() });
  return c;
}
function fakeOpts(spec) {
  // gap: a TV prepare of 2.5 s (Das Erste HD took about that on the TV in E2), so series 2 cuts tunes
  // zap: radio prepared in 4 s (the TV took 3.8-4.5 s), TV at once
  if (spec.kind === 'zap') return { prepareBytes: 65536, radioPrepareDelayMs: 4000 };
  if (spec.kind === 'c') return { prepareBytes: 65536 };
  return spec.kind === 'b' ? { prepareBytes: 65536, radioPrepareDelayMs: 5000, failAfterAbortedPrepare: true } : { prepareBytes: 65536, prepareDelayMs: 2500 };
}
// the desktop's hands: reload once in a part, OK in a part (round-b-resume), OK on the last screen
function robot(spec) {
  return '<script>(function () {\n' +
    'var spec = ' + JSON.stringify({ answers: spec.answers || null, backAt: spec.backAt || null, reloadIn: spec.reloadIn || null, okIn: spec.okIn || null, hideIn: spec.hideIn || null, stuckAfterPrepares: spec.stuckAfterPrepares || null }) + ', since = {}, asked = null, okSent = false, stuckDone = {};\n' +
    'function vis(hidden) {\n' +
    '  Object.defineProperty(document, "hidden", { configurable: true, get: function () { return hidden; } });\n' +
    '  Object.defineProperty(document, "visibilityState", { configurable: true, get: function () { return hidden ? "hidden" : "visible"; } });\n' +
    '  document.dispatchEvent(new Event("visibilitychange"));\n' +
    '}\n' +
    'function key(c) { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Unidentified", keyCode: c, which: c, bubbles: true, cancelable: true })); }\n' +
    'setInterval(function () {\n' +
    '  var s = window.FTV_E3_STATE ? FTV_E3_STATE() : null; if (!s) return;\n' +
    '  var k = s.name + ":" + s.part; if (!since[k]) since[k] = Date.now(); var age = Date.now() - since[k];\n' +
    '  if (spec.reloadIn && s.name === "running" && s.part === spec.reloadIn && age > 1500) {\n' +
    '    var done = sessionStorage.getItem("ftv.e3u.reloaded") === "1";\n' +
    '    if (!done) { sessionStorage.setItem("ftv.e3u.reloaded", "1"); location.reload(); return; }\n' +
    '  }\n' +
    '  if (spec.hideIn && s.name === "running" && s.part === spec.hideIn && age > 3000 && sessionStorage.getItem("ftv.e3u.hidden") !== "1") {\n' +
    '    sessionStorage.setItem("ftv.e3u.hidden", "1"); sessionStorage.setItem("ftv.e3u.hiddenAt", String(Date.now())); vis(true); setTimeout(function () { vis(false); }, 2000); return;\n' +
    '  }\n' +
    // a question (dev/e3/readalong.js): the n-th answer by ▼ and OK, once more OK (must do nothing), or Back
    '  if (s.name === "ask" && s.q && age > 900 && asked !== s.at) {\n' +
    '    if (s.q === spec.backAt) { asked = s.at; key(10009); }\n' +
    '    else if (spec.answers && spec.answers[s.q]) { asked = s.at; for (var i = 0; i < spec.answers[s.q]; i++) key(40); key(13); setTimeout(function () { key(13); }, 100); }\n' +
    '  }\n' +
    '  if (spec.okIn && !okSent && s.name === "running" && s.part === spec.okIn && age > 2000) { okSent = true; key(13); }\n' +
    // the TV's "no running picture within 4000 ms after play()": the prepare after the n-th one
    // succeeds, play() is accepted, the clock never moves; the engine retries on the open session
    '  if (spec.stuckAfterPrepares && window.webapis && webapis.avplay && webapis.avplay.stats) { var np = webapis.avplay.stats().prepares; spec.stuckAfterPrepares.forEach(function (n) { if (np >= n && !stuckDone[n]) { stuckDone[n] = true; webapis.avplay.setOpts({ clockStuckOnce: true }); } }); }\n' +
    '  if (s.name === "done" && age > 1500 && !window.__closed) { window.__closed = true; key(13); }\n' +
    '}, 150);\n' +
    '}());</script>\n';
}

function pageHtml(spec, serviceBase, base) {
  const fakes = '<script src="dev/fake-tv.js"></script>\n<script>FTV_FAKE.install(window, ' + JSON.stringify(Object.assign({ tizen: true, avplay: fakeOpts(spec) }, LATE > 0 ? { launchUrl: env.LAUNCH_PATH } : {})) + ');</script>\n' + robot(spec);
  const engineCfg = 'window.FTV_ENGINE_CONFIG=' + JSON.stringify({ serviceBase, listBase: base }) + ';';
  if (PACKAGES[spec.kind]) {
    const html = fs.readFileSync(path.join(unpack(spec.kind), 'index.html'), 'utf8');
    const marker = '<link rel="stylesheet" href="dev/e3/unattended.css">';
    if (html.split(marker).length !== 2 || !/window\.FTV_E3=\{"report"/.test(html) || !/window\.FTV_BUILD=\{"commit"/.test(html) || html.indexOf('dev/e3/' + spec.page + '.js') < 0) {
      throw new Error('the package index.html is not a ' + spec.page + ' page with its configuration');
    }
    return html.replace(marker, '<script>' + engineCfg + 'window.FTV_E3_BUILT=window.FTV_E3;window.FTV_E3=' + JSON.stringify(e3Config(spec, base)) + ';</script>\n' + fakes + marker);
  }
  const html = fs.readFileSync(path.join(env.ROOT, 'dev', 'e3', spec.page + '.html'), 'utf8');
  const marker = '<!--FTV_E3_CONFIG-->';
  if (html.split(marker).length !== 2) throw new Error('marker not found in dev/e3/' + spec.page + '.html');
  return html.replace(marker, '<script>' + engineCfg + 'window.FTV_E3=' + JSON.stringify(e3Config(spec, base)) + ';window.FTV_BUILD=' +
    JSON.stringify({ commit: commit() + '-desktop', builtAt: new Date().toISOString() }) + ';</script>\n' + fakes);
}

// the box stops answering (every method; RTP too) at a moment given by its own log
function arm(world, spec, state) {
  if (!spec.box) return;
  const box = world.box;
  const orig = box.onRequest.bind(box);
  let n = { SETUP: 0, PLAY: 0, TEARDOWN: 0 };
  const die = (why) => {
    if (state.diedAt) return;
    state.diedAt = Date.now();
    state.diedIndex = box.requests.length;    // the requests from here on came after the death
    state.diedWhy = why;
    box.stopAnswering();
    box.stall();
  };
  box.onRequest = (sock, head) => {
    const method = head.split(' ')[0];
    if (state.diedAt) { orig(sock, head); return; }
    orig(sock, head);
    if (n[method] !== undefined) n[method] += 1;
    // the answer to this request went out in orig(); from now on nothing is answered
    const where = spec.kind === 'gap' ? ' (series 2, change 4)' : ' (change 14)';
    if (spec.box === 'after-teardown' && method === 'TEARDOWN' && n.TEARDOWN === 13) die('after TEARDOWN #13' + where);
    if (spec.box === 'while-playing' && method === 'PLAY' && n.PLAY === 14) setTimeout(() => die('1 s after PLAY #14' + where), 1000);
    if (spec.box === 'first-playing' && method === 'PLAY' && n.PLAY === 1) setTimeout(() => die('2.5 s after the first PLAY'), 2500);
    if (spec.box === 'tv-playing' && method === 'PLAY' && n.PLAY === 6) setTimeout(() => die('2.5 s after PLAY #6 (part a, Das Erste HD, variant i, retryPrepare 0, third time)'), 2500);
  };
}

async function runOne(name) {
  const spec = RUNS[name];
  const ch = channels();
  if (spec.kind === 'readalong') {
    const i = ch.list.findIndex((c) => c.name === 'Das Erste HD');
    ch.list[i] = teletextChannel(ch.list[i].freq);
    ch.list.push(dvbChannel(450));
  }
  // the service as on the TV: it answers the page's key only (service/main.js)
  const world = await env.startWorld({ channels: ch.list, svc: Object.assign({ key: 'claim' }, spec.svc) });
  if (LATE > 0) await world.late(LATE);
  const state = { diedAt: null };
  arm(world, spec, state);
  const progress = [];
  let gotReport;
  const reported = new Promise((r) => { gotReport = r; });
  let exited = null;
  const body = (req, cb) => { const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => cb(Buffer.concat(parts).toString('utf8'))); };
  const t0 = Date.now();
  const app = await env.listServer(ch.list, {
    staticRoot: PACKAGES[spec.kind] ? unpack(spec.kind) : env.ROOT,
    extra: (req, res, u) => {
      if (env.serviceAsk(world, req, res, u)) return true;
      if (PACKAGES[spec.kind] && u.pathname === '/dev/fake-tv.js') {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(fs.readFileSync(path.join(env.ROOT, u.pathname)));
        return true;
      }
      if (u.pathname === '/e3-run.html') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(pageHtml(spec, world.serviceBase, 'http://' + req.headers.host + '/'));
        return true;
      }
      const fp = spec.kind !== 'gap' && spec.kind !== 'readalong' ? fakeProbe(u) : null;
      if (fp) { res.setHeader('Content-Type', 'application/json'); res.setHeader('Access-Control-Allow-Origin', '*'); res.end(JSON.stringify(fp)); return true; }
      if (u.pathname === '/progress' && req.method === 'POST') {
        body(req, (b) => {
          res.end('ok');
          try {
            const p = JSON.parse(b);
            progress.push(p);
            if (/^App wird beendet/.test(p.say)) exited = p;
            if (spec.svcGoneIn && !state.svcGoneAt && new RegExp('^Teil ' + spec.svcGoneIn + ' ').test(p.say) && /beginnt/.test(p.say)) {
              state.svcGoneAt = -1;
              // not before the part's own channel plays: how long its tune takes differs by machine
              const before = world.svc.current ? world.svc.current.id : null;
              const look = setInterval(() => {
                const cur = world.svc.current;
                if (!cur || cur.id === before || world.svc.phase !== 'playing') return;
                clearInterval(look);
                setTimeout(() => { state.svcGoneAt = Date.now(); world.killService().catch(() => {}); }, 3000);
              }, 100);
              look.unref();
            }
            if (!JSON_OUT) console.log('  [' + name + '] ' + String(Math.round((Date.now() - t0) / 100) / 10).padStart(6) + ' s  ' + String(p.say).slice(0, 220));
          } catch (e) { /* ignore */ }
        });
        return true;
      }
      if (u.pathname === '/report' && req.method === 'POST') {
        body(req, (b) => { res.end('ok'); try { gotReport(JSON.parse(b)); } catch (e) { gotReport({ ok: false, error: 'bad report: ' + e.message }); } });
        return true;
      }
      return false;
    }
  });
  const url = app.base + 'e3-run.html';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fritizen-e3u-profile-'));
  const chrome = childProcess.spawn(process.env.CHROMIUM || 'chromium', [
    '--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--mute-audio', '--user-data-dir=' + profile,
    '--window-size=1920,1080', '--remote-debugging-port=0', '--autoplay-policy=no-user-gesture-required', url
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  chrome.stderr.on('data', (d) => { stderr += d; if (stderr.length > 20000) stderr = stderr.slice(-20000); });
  let shots = null;
  if (SHOTS) {
    const ws = await env.waitFor(() => (/DevTools listening on (ws:\/\/\S+)/.exec(stderr) || [])[1], 10000, 'DevTools URL');
    const dir = path.join(OUT, 'shots');
    fs.mkdirSync(dir, { recursive: true });
    shots = await shooter(ws, name, dir);
  }
  let limitTimer = null;
  const report = await Promise.race([reported, new Promise((r) => { limitTimer = setTimeout(() => r({ ok: false, error: 'no report within ' + TIMEOUT + ' ms' }), TIMEOUT); })]);
  clearTimeout(limitTimer);
  const until = Date.now() + 8000;
  while (!exited && Date.now() < until) await env.sleep(100);
  const wallMs = Date.now() - t0;
  const shotFiles = shots ? await shots.stop() : [];
  const boxLog = world.box.log();
  const open = world.box.openSessions();
  const svcStatus = world.svc.status();
  const keyed = !!world.svc.key;
  const late = env.lateSummary(world, boxLog);
  const quits = world.endings.map((e) => ({ at: e.at - t0, reason: e.reason, goneAfterMs: e.goneAt ? e.goneAt - e.at : null, asksWhileEnding: e.asks.length }));
  chrome.kill('SIGTERM');
  await env.sleep(800);
  await app.close();
  await world.close();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, name + '.json'), JSON.stringify(report, null, 1));
  fs.writeFileSync(path.join(OUT, name + '.progress.jsonl'), progress.map((p) => JSON.stringify(p)).join('\n') + '\n');
  // the fake box's own log: ms since the start, method, session; and when it stopped answering
  fs.writeFileSync(path.join(OUT, name + '.box.json'), JSON.stringify({ diedAt: state.diedAt ? state.diedAt - t0 : null, diedWhy: state.diedWhy || null, t0: t0,
    requests: boxLog.map((e) => [e.t - t0, e.method, e.session]) }));
  return { name, spec, report, progress, boxLog, open, svcStatus, keyed, wallMs, exited, source: ch.source + (PACKAGES[spec.kind] ? ', package ' + PACKAGES[spec.kind] : ', sources') + (LATE > 0 ? ', service ' + LATE + ' ms late' : ''), stderr, shotFiles, state, t0, late, quits };
}

// ---- checks

// minSetupGap: 2000 is the box's rule and holds to the millisecond. A longer one is the run's own
// spacing, kept by the page and measured at the box: 10 ms for the way there.
function boxChecks(run, check, minSetupGap) {
  const least = minSetupGap > 2000 ? minSetupGap - 10 : minSetupGap;
  const m = run.boxLog.map((e) => e.method).filter((x) => x !== 'OPTIONS');
  check('box methods only SETUP, PLAY, TEARDOWN (no OPTIONS but keep-alives, no DESCRIBE)', m.every((x) => /^(SETUP|PLAY|TEARDOWN)$/.test(x)), Array.from(new Set(run.boxLog.map((e) => e.method))).join(','));
  const playOk = m.every((x, i) => x !== 'PLAY' || m[i - 1] === 'SETUP');
  check('every PLAY right after its SETUP (no re-tune by PLAY)', playOk, m.filter((x) => x === 'SETUP').length + ' SETUP, ' + m.filter((x) => x === 'PLAY').length + ' PLAY, ' + m.filter((x) => x === 'TEARDOWN').length + ' TEARDOWN');
  const setups = run.boxLog.filter((e) => e.method === 'SETUP').map((e) => e.t);
  const gaps = setups.slice(1).map((t, i) => t - setups[i]);
  check('at least ' + minSetupGap + ' ms between two SETUPs at the box', gaps.every((g) => g >= least), 'min ' + (gaps.length ? Math.min.apply(null, gaps) : '-') + ' ms over ' + gaps.length + ' gaps');
  return gaps;
}
// what reached the box after it stopped answering
function afterDeath(run) {
  const died = run.state.diedAt;
  const reqs = died ? run.boxLog.slice(run.state.diedIndex) : [];
  const first = reqs[0] || null;
  const later = first ? reqs.slice(1) : [];
  const by = {};
  later.forEach((e) => { by[e.method] = (by[e.method] || 0) + 1; });
  return { first, later, by, list: reqs.map((e) => [e.t - died, e.method]) };
}

function checksB(run) {
  const checks = [];
  const check = (name, ok, info) => checks.push({ name, ok: !!ok, info: info === undefined ? '' : String(info) });
  const r = run.report || {};
  const parts = r.parts || {};
  check('no page errors', (r.errors || []).length === 0, JSON.stringify(r.errors || []).slice(0, 500));
  check('the service started late, as on the TV, and the page waited for it', run.late.ok, run.late.info);
  if (run.name === 'round-b') {
    check('report arrived, all parts done', r.ok && r.finished && r.finishReason === 'all parts' && JSON.stringify(r.done) === '["a","b","c","d"]' &&
      ['a', 'b', 'c', 'd'].every((p) => parts[p] && parts[p].ok), (r.finishReason || r.error || '') + ', done ' + JSON.stringify(r.done) + ', ' + Math.round((r.wallMs || 0) / 1000) + ' s');
  }
  if (parts.a && parts.a.changes && (run.name === 'round-b' || run.name === 'round-b-resume')) {
    const a = parts.a.changes;
    const gaps = [];
    for (const c of a) {
      const k = c.variant + '/' + c.retryPrepare + '#' + c.rep;
      if (!c.radio || !c.tv) { gaps.push(k + ': no radio or tv'); continue; }
      if (!c.tv.error && typeof c.tv.zapMs !== 'number') gaps.push(k + ': neither error nor zapMs');
      if (!c.tv.engine || !Array.isArray(c.tv.engine.retryLog)) gaps.push(k + ': no retryLog');
      if (!c.tv.player || !Array.isArray(c.tv.player.calls) || !Array.isArray(c.tv.player.errors)) gaps.push(k + ': no AVPlay calls/errors');
      if (!c.radio.atTvRequest) gaps.push(k + ': radio state at the TV request missing');
      if (c.tv.options.retryPrepare !== c.retryPrepare) gaps.push(k + ': retryPrepare ' + c.tv.options.retryPrepare);
    }
    check('part a: 12 changes (i, ii x retryPrepare 0, 1 x 3) with error/zapMs, retryLog, AVPlay calls and errors, the radio at the TV request', a.length === 12 && gaps.length === 0, a.length + ' changes; ' + gaps.join('; '));
    const s = parts.a.summary || {};
    // the fake's model: (ii) cuts the radio's prepare, the next prepare fails once
    const want = { 'i/retry0': [3, 0], 'i/retry1': [3, 0], 'ii/retry0': [0, 0], 'ii/retry1': [3, 3] };
    const got = Object.keys(want).map((k) => k + ' playing ' + (s[k] ? s[k].playing : '-') + ' retried ' + (s[k] ? s[k].retried : '-') + ' errors ' + (s[k] ? JSON.stringify(s[k].errors) : '-') + ' radio preparing ' + (s[k] ? s[k].radioStillPreparing : '-'));
    check('part a on the fake: (i) plays; (ii) the radio still prepares, retryPrepare 0 fails, 1 plays after one retry',
      Object.keys(want).every((k) => s[k] && s[k].playing === want[k][0] && s[k].retried === want[k][1]) && s['ii/retry0'] && s['ii/retry0'].radioStillPreparing === 3 && s['ii/retry1'].radioStillPreparing === 3 && s['i/retry0'].radioStillPreparing === 0,
      got.join('; '));
  }
  if (parts.b && parts.b.cases && run.name !== 'round-b-box') {
    const b = parts.b.cases;
    const gaps = [];
    for (const c of b) {
      if (c.result !== 'playing') { gaps.push(c.bufferWanted + ': ' + c.result); continue; }
      const s = c.stats.summary;
      ['holds', 'holdMs', 'pauses100', 'maxPauseMs', 'rtpLoss', 'ccAv'].forEach((f) => { if (!(f in s)) gaps.push(c.bufferWanted + ': stats.' + f); });
      if (!c.timing || c.timing.length < 5 || !c.timing.every((x) => x.timing !== undefined || x.error)) gaps.push(c.bufferWanted + ': /timing ' + (c.timing ? c.timing.length : 0));
      if (!c.buffer || typeof c.buffer.appliedMs !== 'number') gaps.push(c.bufferWanted + ': buffer ' + JSON.stringify(c.buffer));
    }
    const b15 = b.find((c) => c.bufferWanted === 1500);
    check('part b: QVC HD with 1000, 1500, 2000 ms, holds/pauses/loss/ccAv, /timing every 20 s (scaled), what setBufferingParam took',
      b.length === 3 && gaps.length === 0 && b15 && b15.buffer && 'fallback' in b15.buffer,
      b.map((c) => c.bufferWanted + ': ' + (c.buffer ? 'applied ' + c.buffer.appliedMs + ' fallback ' + JSON.stringify(c.buffer.fallback) : '-') + ', timing ' + (c.timing ? c.timing.length : 0)).join('; ') + (gaps.length ? '; ' + gaps.join('; ') : ''));
  }
  if (run.name === 'round-b') {
    const c = parts.c.cases || [];
    const gaps = c.filter((x) => x.result !== 'playing' || !x.engine || !x.engine.svcAnswer || x.engine.svcAnswer.psi !== x.psi || typeof x.zapMs !== 'number' || !Array.isArray(x.avTracks) || !x.stats)
      .map((x) => x.label + ': ' + x.result + ' ' + JSON.stringify(x.engine ? x.engine.svcAnswer : null));
    check('part c: Lilo.TV and Bayern 1 with psi box, pat, patpmt (the service applied it), zapMs, prepareMs, AVPlay tracks, holds, service CPU',
      c.length === 6 && gaps.length === 0, c.map((x) => x.label + ' ' + x.zapMs + '/' + x.prepareMs + ' ms ' + (x.avTracks ? x.avTracks.length : '-') + ' tracks').join('; ') + (gaps.length ? '; ' + gaps.join('; ') : ''));
    const d = parts.d.phases || [];
    const dg = d.filter((p) => !p.summary || !p.summary.tvCpuLoadPct || !p.summary.serviceCpuPctOfOneCore || !p.appThreads || !Array.isArray(p.appThreads.top) || !p.summary.topProcesses)
      .map((p) => p.name + ': ' + (p.skipped || JSON.stringify(p.appThreads).slice(0, 80)));
    check('part d: Das Erste HD, ProSieben, Bayern 1 with TV load, system and service CPU, top processes, app threads',
      d.length === 3 && dg.length === 0, d.map((p) => p.name + ' ' + (p.ms ? Math.round(p.ms / 1000) + ' s, ' + (p.samples || []).length + ' samples, threads ' + (p.appThreads ? p.appThreads.totalPct : '-') + ' %' : p.skipped)).join('; ') + (dg.length ? '; ' + dg.join('; ') : ''));
  }
  if (run.name === 'round-b-box') {
    const ad = afterDeath(run);
    const bx = r.box || {};
    check('the box stopped answering in part a: the run ended with "box", parts b-d not run', r.finished && r.finishReason === 'box' && r.ended && r.ended.part === 'a' && JSON.stringify(r.done) === '[]',
      (run.state.diedWhy || 'not died') + '; ended ' + JSON.stringify(r.ended) + ', done ' + JSON.stringify(r.done));
    check('after the failure: no SETUP, no PLAY at the box', ad.first && !ad.by.SETUP && !ad.by.PLAY,
      'first unanswered ' + (ad.first ? ad.first.method : '-') + ', then ' + JSON.stringify(ad.by) + ' ' + JSON.stringify(ad.list));
    check('one stop, then ' + Math.round(60000 * SCALE / 1000) + ' s (60 s scaled) of waiting, one status check, the report', bx.sentStopAt !== null && bx.waitedMs >= Math.round(60000 * SCALE) - 50 && bx.status && !bx.status.error,
      'waited ' + bx.waitedMs + ' ms, status ' + JSON.stringify(bx.status ? bx.status.state : null) + ', reason ' + JSON.stringify(bx.reason));
  }
  if (run.name === 'round-b-resume') {
    const loads = r.loads || [];
    check('reloaded in part b: the second load went on with part b (part a kept)', loads.length === 2 && loads[1].resumed && JSON.stringify(loads[1].done) === '["a"]' && parts.b && parts.b.ok,
      JSON.stringify(loads.map((l) => ({ resumed: l.resumed, done: l.done }))));
    check('OK in part c ended the run: tuner released, report sent', r.finished && r.finishReason === 'user' && r.ended && r.ended.part === 'c' && r.service && r.service.status && r.service.status.state && r.service.status.state.phase === 'idle',
      (r.finishReason || '') + ' ' + JSON.stringify(r.ended) + ' service ' + JSON.stringify(r.service && r.service.status ? r.service.status.state : null));
  }
  check('OK on the last screen closes the app', !!run.exited, run.exited ? run.exited.say : 'no exit');
  boxChecks(run, check, 4000);
  const open = run.open.length;
  const phase = run.svcStatus && run.svcStatus.state ? run.svcStatus.state.phase : null;
  if (run.name === 'round-b-box') check('the service holds no session (the box keeps the unanswered one until its own timeout)', !run.svcStatus.tune || !run.svcStatus.tune.session, 'box sessions ' + open + ', service phase ' + phase);
  else check('no box session left open, service idle', open === 0 && phase === 'idle', 'box sessions ' + open + ', service phase ' + phase);
  return checks;
}

function checksGap(run) {
  const checks = [];
  const check = (name, ok, info) => checks.push({ name, ok: !!ok, info: info === undefined ? '' : String(info) });
  const r = run.report || {};
  const parts = r.parts || {};
  check('no page errors', (r.errors || []).length === 0, JSON.stringify(r.errors || []).slice(0, 500));
  check('the service started late, as on the TV, and the page waited for it', run.late.ok, run.late.info);
  const all = [].concat(parts.s1 ? parts.s1.changes || [] : [], parts.s2 ? parts.s2.changes || [] : []);
  const s = r.summary || {};
  if (run.name === 'gap-hidden') {
    const it = (r.interrupted || [])[0];
    const loads = r.loads || [];
    check('hidden in series 2: interrupted, shown again the page started anew and finished series 2', r.finished && r.finishReason === 'all series' && it && it.part === 's2' && it.reason === 'hidden' &&
      loads.length === 2 && loads[1].resumed && JSON.stringify(loads[1].done) === '["s1"]' && JSON.stringify(r.done) === '["s1","s2"]',
      (r.finishReason || r.error || '') + ', interrupted ' + JSON.stringify((r.interrupted || []).map((x) => [x.part, x.reason, x.at])) + ', loads ' + JSON.stringify(loads.map((l) => l.done)));
    const at = it ? Date.parse(it.at) : null;
    // the hide: the visibility entry of the first load is not kept; the interruption record is
    // written a few ms after it. The box's TEARDOWN of the stop must come right then, before
    // any request of the second load.
    const td = at ? run.boxLog.filter((e) => e.method === 'TEARDOWN' && e.t >= at - 200 && e.t <= at + 1000) : [];
    const near = at ? run.boxLog.filter((e) => e.t >= at - 2500 && e.t <= at + 2500).map((e) => [e.t - at, e.method]) : [];
    check('the stream stopped at the hide (TEARDOWN at the box right then)', td.length >= 1, (td.length ? 'TEARDOWN ' + (td[0].t - at) + ' ms from the interruption record' : 'none') + '; box around it ' + JSON.stringify(near));
    boxChecks(run, check, 2000);
    const open = run.open.length;
    const phase = run.svcStatus && run.svcStatus.state ? run.svcStatus.state.phase : null;
    check('no box session left open, service idle', open === 0 && phase === 'idle', 'box sessions ' + open + ', service phase ' + phase);
  } else if (run.name === 'gap') {
    check('report arrived, both series done', r.ok && r.finished && r.finishReason === 'all series' && all.length === 20, (r.finishReason || r.error || '') + ', ' + all.length + ' changes, ' + Math.round((r.wallMs || 0) / 1000) + ' s');
    const gaps = [];
    for (const c of all) {
      const k = c.series + '.' + c.n;
      if (!Array.isArray(c.rtsp) || !c.rtsp.some((x) => x.method === 'SETUP' && x.code === 200)) gaps.push(k + ': no answered SETUP in rtsp');
      if (!Array.isArray(c.phases)) gaps.push(k + ': no phases');
      if (c.result === 'playing' && typeof c.zapMs !== 'number') gaps.push(k + ': playing without zapMs');
      if (c.series === 's1' && c.result !== 'playing') gaps.push(k + ': ' + c.result);
      if (c.requestGapMs !== null && c.requestGapMs < 2000) gaps.push(k + ': request gap ' + c.requestGapMs);
    }
    check('every change: its RTSP requests with status and round trip, phases, zapMs where it played; series 1 all played', gaps.length === 0, gaps.join('; ') || all.map((c) => c.series + '.' + c.n + ' ' + c.result + (c.zapMs ? ' ' + c.zapMs : '')).join(', ').slice(0, 400));
    const s2 = parts.s2.summary || {};
    check('series 2: sent 2 s after the previous request (its SETUP), most tunes cut off',
      s2.requestGapMs && s2.requestGapMs.min >= 2000 && s2.requestGapMs.max < 2600 && s2.cut >= 5,
      'request gaps ' + JSON.stringify(s2.requestGapMs) + ', cut ' + s2.cut + ', playing ' + s2.playing);
    check('the page\'s own check of the service log: no SETUP gap below 2 s', s.setupGapsBelow2s === 0 && s.setups === 20, 'SETUPs ' + s.setups + ', min gap ' + s.setupGapMinMs + ' ms');
    check('the 20 s pause between the series (scaled)', parts.s2 && parts.s1 && parts.s2.startedAtRel - parts.s1.endedAt >= Math.max(400, Math.round(20000 * SCALE)) - 50, parts.s2 ? (parts.s2.startedAtRel - parts.s1.endedAt) + ' ms' : '-');
    boxChecks(run, check, 2000);
    const open = run.open.length;
    const phase = run.svcStatus && run.svcStatus.state ? run.svcStatus.state.phase : null;
    check('no box session left open, service idle', open === 0 && phase === 'idle', 'box sessions ' + open + ', service phase ' + phase);
  } else {
    const ad = afterDeath(run);
    const sr = r.stopRule || {};
    const wantFirst = run.name === 'gap-stop-setup' ? 'SETUP' : 'TEARDOWN';
    check('the box stopped answering (' + (run.state.diedWhy || 'not died') + '): the run ended by the stop rule', r.finished && r.finishReason === 'stop rule' && /without an answer|BOX_UNREACHABLE/.test(sr.reason || ''),
      (sr.reason || r.error || '') + ', decided ' + sr.decidedAfterFailureMs + ' ms after the failed request');
    check('the first request without an answer is the ' + wantFirst, ad.first && ad.first.method === wantFirst && sr.firstUnanswered && sr.firstUnanswered.method === wantFirst,
      'box: ' + (ad.first ? ad.first.method : '-') + ', page: ' + JSON.stringify(sr.firstUnanswered));
    const allowed = run.name === 'gap-stop-setup' ? 0 : 1;
    check('requests at the box after the failure: no SETUP, no PLAY' + (allowed ? ', at most the service\'s one TEARDOWN retry' : ', none at all'),
      !ad.by.SETUP && !ad.by.PLAY && ad.later.length <= allowed && (ad.by.TEARDOWN || 0) <= allowed,
      'count of requests after the failure: ' + (ad.later.length || 'none') + (ad.later.length ? ' ' + JSON.stringify(ad.by) : '') + '; box log from the failure on ' + JSON.stringify(ad.list) +
      '; page counted ' + JSON.stringify(sr.requestsAfterFailure) + ' (after its decision ' + JSON.stringify(sr.requestsAfterStopDecision) + ')');
    const late = ad.first ? all.filter((c) => c.sentAtMs > ad.first.t) : [];
    check('no further tune: no change sent after the failed request', ad.first && late.length === 0,
      all.length + ' changes sent, the last ' + (all.length ? all[all.length - 1].series + '.' + all[all.length - 1].n : '-') + (late.length ? '; after the failure: ' + late.map((c) => c.series + '.' + c.n).join(', ') : ''));
    const said = (r.screen || []).filter((x) => /^Messung beendet/.test(x[1]));
    check('the screen said "Messung beendet" before the report went out', said.length >= 1 && said[0][0] <= (r.reportPosts && r.reportPosts[0] ? r.reportPosts[0][0] : Infinity),
      said.length ? said[0][1] : JSON.stringify((r.screen || []).slice(-3)));
    check('the service holds no session, nothing keeps one alive at the box', !run.svcStatus.tune || !run.svcStatus.tune.session || run.svcStatus.tune.session.state === 'closed',
      'service phase ' + (run.svcStatus.state ? run.svcStatus.state.phase : '-') + ', box sessions ' + run.open.length + (run.open.length ? ' (its TEARDOWN went unanswered: the box ends it at its session timeout, no keep-alive reaches it)' : ''));
    boxChecks(run, check, 2000);
  }
  check('OK on the last screen closes the app', !!run.exited, run.exited ? run.exited.say : 'no exit');
  return checks;
}

function checksC(run) {
  const checks = [];
  const check = (name, ok, info) => checks.push({ name, ok: !!ok, info: info === undefined ? '' : String(info) });
  const r = run.report || {};
  const p = r.parts || {};
  check('no page errors', (r.errors || []).length === 0, JSON.stringify(r.errors || []).slice(0, 500));
  check('the service started late, as on the TV, and the page waited for it', run.late.ok, run.late.info);
  check('report arrived, all parts done (not ended as the box\'s or the service\'s)', r.ok && r.finished && r.finishReason === 'all parts' && JSON.stringify(r.done) === '["h","s","k","b"]' && ['h', 's', 'k', 'b'].every((x) => p[x] && p[x].ok),
    (r.finishReason || r.error || '') + ', done ' + JSON.stringify(r.done) + ', ' + ['h', 's', 'k', 'b'].map((x) => x + ' ' + (p[x] ? (p[x].ok ? 'ok' : p[x].skipped || p[x].error) : '-')).join(', ') + ', ' + Math.round((r.wallMs || 0) / 1000) + ' s');
  const h = p.h || {};
  check('h: hidden by the page itself, TEARDOWN within 0.5 s of the hide, back: the engine tuned the channel again and it played',
    typeof h.teardownAfterHiddenMs === 'number' && h.teardownAfterHiddenMs <= 500 && h.teardownCode === 200 && h.result === 'playing' && typeof h.setupAfterVisibleMs === 'number' && typeof h.zapMs === 'number',
    'hidden ' + h.hiddenAfterMs + ' ms, TEARDOWN ' + h.teardownAfterHiddenMs + ' ms after (' + h.teardownCode + '), visible ' + h.visibleAfterMs + ' ms, SETUP ' + h.setupAfterVisibleMs + ' ms after, ' + h.result + ', zapMs ' + h.zapMs);
  check('h: the engine\'s own visibility log (hidden: stop sent; visible: tune again), the service\'s stop line, the hide() return time',
    Array.isArray(h.engineVisibility) && h.engineVisibility.some((x) => x[1] === 'hidden' && /stop sent/.test(x[2])) && h.engineVisibility.some((x) => x[1] === 'visible' && /tune again/.test(x[2])) &&
    typeof h.stopArrivedAfterHiddenMs === 'number' && typeof h.hideReturnedAfterMs === 'number' && h.engineResumeDelayMs === 0,
    'engine ' + JSON.stringify(h.engineVisibility) + ', stop at the service ' + h.stopArrivedAfterHiddenMs + ' ms after hidden, hide() returned after ' + h.hideReturnedAfterMs + ' ms, resumeDelayMs ' + h.engineResumeDelayMs);
  const s = p.s || {};
  const q = run.quits || [];
  check('s: the service ended as on the TV (answering on with its old start time for 1.1 s, then reset); the page saw the old start time after the quit and judged "new" only by a new one',
    q.length === 1 && q[0].goneAfterMs >= 1000 && /round C: the service quits/.test(q[0].reason) && Array.isArray(s.statusLooks) && s.before &&
    s.statusLooks.some((x) => x[1] === s.before.startedAt && x[0] > 100) && s.statusLooks[s.statusLooks.length - 1][1] !== s.before.startedAt && typeof s.statusLooks[s.statusLooks.length - 1][1] === 'number',
    JSON.stringify(q) + ', /status looks ' + JSON.stringify(s.statusLooks).slice(0, 300));
  check('s: the service quit (TEARDOWN first: no stale session), the engine saw it end, started a new one and the channel played, no error on the way',
    s.quit && s.quit.ok && s.newService && s.result === 'playing' && !s.error && Array.isArray(s.errors) && s.errors.length === 0 && s.after && Array.isArray(s.after.staleSessions) && s.after.staleSessions.length === 0 &&
    s.engineService && s.engineService.restarts === s.engineService.restartsBefore + 1 && s.engineService.endings.length >= 1 && /^gone/.test(s.engineService.endings[s.engineService.endings.length - 1].how || '') &&
    s.engineTune && s.engineTune.restarts === 1,
    'quit ' + JSON.stringify(s.quit) + ', new ' + s.newService + ' after ' + s.answeredAgainAfterMs + ' ms, ' + s.result + ' after ' + s.playingAfterQuitMs + ' ms, errors ' + JSON.stringify(s.errors) + ', stale ' + JSON.stringify(s.after ? s.after.staleSessions : null) +
    ', restarts ' + JSON.stringify(s.engineService ? [s.engineService.restartsBefore, s.engineService.restarts] : null) + ', engine ' + JSON.stringify(s.engineService ? s.engineService.timeline : null) + ', tune ' + JSON.stringify(s.engineTune));
  // the page's waits for the service (kind 'wait'; 'replaced' only notes a new service)
  const waits = (r.serviceWaits || []).filter((w) => w.kind === 'wait');
  const wk = waits.filter((w) => w.part === 'k' && w.ok === true && typeof w.waitedMs === 'number');
  if (run.name === 'round-c-svc-gone') {
    check('k: the service gone in part k: the page waited for it (not the box), the engine brought it back and tuned again, part k went on',
      run.state.svcGoneAt > 0 && wk.length >= 1 && p.k && p.k.ok && !waits.some((w) => w.ok === false) && !(r.ended && r.ended.reason === 'box') && (p.k.summary || {}).sessionIds && p.k.summary.sessionIds.length === 2,
      'gone at ' + (run.state.svcGoneAt > 0 ? run.state.svcGoneAt - run.t0 : '-') + ' ms; waits ' + JSON.stringify(waits).slice(0, 600) + '; k sessions ' + JSON.stringify(p.k && p.k.summary ? p.k.summary.sessionIds : null));
  } else {
    check('the page never waited for the service in parts k and b (the service was back after part s)', !waits.some((w) => w.part === 'k' || w.part === 'b'), JSON.stringify(waits).slice(0, 400));
  }
  const k = p.k || {}, ks = k.summary || {};
  if (run.name !== 'round-c-svc-gone') check('k: one session throughout, its OPTIONS answered 200 at the service\'s keep-alive rate, no other request',
    ks.sessionIds && ks.sessionIds.length === 1 && ks.options >= Math.max(1, (ks.expectedOptions || 0) - 1) && ks.optionsAnswered200 === ks.options && ks.otherRequests && ks.otherRequests.length === 0 && !k.error,
    ks.seconds + ' s, sessions ' + JSON.stringify(ks.sessionIds) + ', OPTIONS ' + ks.options + ' (200: ' + ks.optionsAnswered200 + ', expected ' + ks.expectedOptions + '), other ' + JSON.stringify(ks.otherRequests));
  const b = p.b || {};
  const long = b.long && b.long.summary;
  check('b: the long run with TV load, service and app process CPU, memory of TV, service and app process over time',
    long && long.tvCpuLoadPct && long.serviceCpuPctOfOneCore && long.appProcessPctSamples && b.memory && b.memory.tvFreeMB && b.memory.svcRssMB && b.memory.appRssMB && b.stats && b.stats.summary.n > 5,
    long ? 'samples ' + (b.long.samples || []).length + ', memory ' + JSON.stringify(b.memory).slice(0, 300) : JSON.stringify(b).slice(0, 300));
  check('b: text pass and drop 5 min each, the service applied drop', b.compare && b.compare.pass && b.compare.drop && b.compare.dropAnswer === 'drop',
    b.compare ? 'dropped ' + JSON.stringify(b.compare.textDropped) + ', pass ' + JSON.stringify(b.compare.pass).slice(0, 160) + ', drop ' + JSON.stringify(b.compare.drop).slice(0, 160) : b.dropSkipped);
  check('OK on the last screen closes the app', !!run.exited, run.exited ? run.exited.say : 'no exit');
  boxChecks(run, check, 4000);
  const open = run.open.length;
  const phase = run.svcStatus && run.svcStatus.state ? run.svcStatus.state.phase : null;
  check('no box session left open, service idle', open === 0 && phase === 'idle', 'box sessions ' + open + ', service phase ' + phase);
  return checks;
}

function checksZap(run) {
  const checks = [];
  const check = (name, ok, info) => checks.push({ name, ok: !!ok, info: info === undefined ? '' : String(info) });
  const r = run.report || {};
  const P = (r.parts || {}).z || {};
  const s = P.summary || {};
  const all = P.changes || [];
  check('no page errors', (r.errors || []).length === 0, JSON.stringify(r.errors || []).slice(0, 500));
  check('the service started late, as on the TV, and the page waited for it', run.late.ok, run.late.info);
  if (run.name === 'zap') {
    check('report arrived, 100 changes done', r.ok && r.finished && r.finishReason === 'all changes' && all.length === 100, (r.finishReason || r.error || '') + ', ' + all.length + ' changes, ' + Math.round((r.wallMs || 0) / 1000) + ' s');
    const gaps = [];
    for (const c of all) {
      if (!Array.isArray(c.rtsp) || !c.rtsp.some((x) => x[1] === 'SETUP' && x[2] === 200)) gaps.push(c.n + ': no answered SETUP');
      if (c.result !== 'playing') gaps.push(c.n + ': ' + c.result);
      if (typeof c.zapMs !== 'number') gaps.push(c.n + ': no zapMs');
      if (c.requestGapMs !== null && c.requestGapMs < 4500) gaps.push(c.n + ': request gap ' + c.requestGapMs);
      if (!/TEARDOWN/.test(c.method || '') && c.n > 1) gaps.push(c.n + ': method ' + c.method);
    }
    check('every change across multiplexes by TEARDOWN + SETUP + PLAY, played, zapMs, at least 4.5 s after the previous request', gaps.length === 0, gaps.slice(0, 12).join('; ') || 'request gap ' + JSON.stringify(s.requestGapMs));
    // the robot stops the media clock of two prepares (as the TV's "no running picture within 4000 ms")
    const re = all.filter((c) => c.retried);
    const reOk = re.length === 2 && re.every((c) => c.retriesBy === 'engine tune record' && c.retries === 1 && c.engine && c.engine.retryLog.length === 1 && c.engine.retryLog[0].stage === 'run' &&
      typeof c.engine.retryLog[0].prepareMs === 'number' && c.engine.retryLog[0].result === 'reopened' && c.zapMs > 4000) && all.every((c) => c.retried === true || c.retried === false);
    check('the two changes AVPlay ran only on the retry: retried from the engine\'s record (with the failed attempt\'s prepareMs), every other change not retried', reOk,
      re.map((c) => c.n + ' ' + c.channel.name + ' retries ' + c.retries + ' by ' + c.retriesBy + ', zapMs ' + c.zapMs + ', prepareMs ' + c.prepareMs + ' (failed attempt ' + (c.engine && c.engine.retryLog[0] ? c.engine.retryLog[0].prepareMs : '-') + ')').join('; ') +
      '; summary ' + JSON.stringify(s.retried));
    const kinds = Object.keys(s.perKind || {});
    check('zap time per channel kind (radio, HD, SD) and for all', ['radio', 'HD', 'SD'].every((k) => kinds.indexOf(k) >= 0 && s.perKind[k].zapMs) && s.zapMsAll && s.zapMsAll.n === 100,
      kinds.map((k) => k + ' ' + s.perKind[k].changes + ' changes, zap ' + JSON.stringify(s.perKind[k].zapMs)).join('; '));
    const m = P.memory || {};
    check('memory at the start and the end (TV, page, service, app process)', m.start && m.end && typeof m.start.tvFree === 'number' && m.end.probe && typeof m.end.probe.rss === 'number' && m.end.app && m.end.app.rssMB,
      JSON.stringify(m).slice(0, 400));
    check('the page\'s own check of the service log: no SETUP gap below 4.5 s', r.summary && r.summary.setupGapsBelowGap === 0 && r.summary.setups === 100, r.summary ? 'SETUPs ' + r.summary.setups + ', min gap ' + r.summary.setupGapMinMs + ' ms' : '-');
    boxChecks(run, check, 4500);
    const open = run.open.length;
    const phase = run.svcStatus && run.svcStatus.state ? run.svcStatus.state.phase : null;
    check('no box session left open, service idle', open === 0 && phase === 'idle', 'box sessions ' + open + ', service phase ' + phase);
  } else {
    const ad = afterDeath(run);
    const sr = r.stopRule || {};
    const wantFirst = run.name === 'zap-stop-setup' ? 'SETUP' : 'TEARDOWN';
    check('the box stopped answering (' + (run.state.diedWhy || 'not died') + '): the run ended by the stop rule', r.finished && r.finishReason === 'stop rule' && /without an answer|BOX_UNREACHABLE/.test(sr.reason || ''),
      (sr.reason || r.error || '') + ', decided ' + sr.decidedAfterFailureMs + ' ms after the failed request');
    check('the first request without an answer is the ' + wantFirst, ad.first && ad.first.method === wantFirst && sr.firstUnanswered && sr.firstUnanswered.method === wantFirst,
      'box: ' + (ad.first ? ad.first.method : '-') + ', page: ' + JSON.stringify(sr.firstUnanswered));
    const allowed = run.name === 'zap-stop-setup' ? 0 : 1;
    check('requests at the box after the failure: no SETUP, no PLAY' + (allowed ? ', at most the service\'s one TEARDOWN retry' : ', none at all'),
      !ad.by.SETUP && !ad.by.PLAY && ad.later.length <= allowed && (ad.by.TEARDOWN || 0) <= allowed,
      'count after the failure: ' + (ad.later.length || 'none') + (ad.later.length ? ' ' + JSON.stringify(ad.by) : '') + '; box log from the failure on ' + JSON.stringify(ad.list));
    const late = ad.first ? all.filter((c) => c.sentAtMs > ad.first.t) : [];
    check('no further tune: no change sent after the failed request', ad.first && late.length === 0, all.length + ' changes sent' + (late.length ? '; after the failure: ' + late.map((c) => c.n).join(', ') : ''));
    const said = (r.screen || []).filter((x) => /^Messung beendet/.test(x[1]));
    check('the screen said "Messung beendet" before the report went out', said.length >= 1 && said[0][0] <= (r.reportPosts && r.reportPosts[0] ? r.reportPosts[0][0] : Infinity), said.length ? said[0][1] : JSON.stringify((r.screen || []).slice(-3)));
    check('the changes before the failure are in the report with their summary', all.length >= 12 && s.changes === all.length, all.length + ' changes, summary ' + JSON.stringify(s.results));
    check('the service holds no session, nothing keeps one alive at the box', !run.svcStatus.tune || !run.svcStatus.tune.session || run.svcStatus.tune.session.state === 'closed',
      'service phase ' + (run.svcStatus.state ? run.svcStatus.state.phase : '-') + ', box sessions ' + run.open.length);
    boxChecks(run, check, 4500);
  }
  check('OK on the last screen closes the app', !!run.exited, run.exited ? run.exited.say : 'no exit');
  return checks;
}

function checksReadalong(run) {
  const checks = [];
  const check = (name, ok, info) => checks.push({ name, ok: !!ok, info: info === undefined ? '' : String(info) });
  const r = run.report || {};
  const p = (r.parts || {}).p || {}, v = (r.parts || {}).v || {};
  const FULL = '0,0,1920,1080', SMALL = '56,150,1096,616';
  const answers = (p.answers || []).map((a) => a.q + '=' + a.answer).join(' ');
  const sw = p.switches || [];
  check('no page errors', (r.errors || []).length === 0, JSON.stringify(r.errors || []).slice(0, 500));
  check('the service started late, as on the TV, and the page waited for it', run.late.ok, run.late.info);
  if (run.name !== 'readalong-box') {
    check('every change of size was asked of AVPlay and taken', sw.length >= 5 && sw.every((s) => s.results && s.results.rect === 'ok' && String(s.rect) === (s.to === 'full' ? FULL : SMALL) && typeof s.clockBehindMs === 'number' && s.maxFrameMs > 0),
      sw.map((s) => s.to + ' ' + (s.results ? s.results.rect : '-') + ' behind ' + s.clockBehindMs).join(', '));
  }
  if (run.name === 'readalong') {
    check('report arrived, both parts done', r.ok && r.finished && r.finishReason === 'all parts' && p.ok && v.ok && JSON.stringify(r.done) === '["p","v"]', (r.finishReason || r.error || '') + ', ' + Math.round((r.wallMs || 0) / 1000) + ' s');
    check('part p: each question once, answered by its keys', answers === 'place=fits switch=clean place-opened=fits opened=small full=yes', answers);
    check('the second channel was opened small, before AVPlay prepared', (p.tunes || []).length === 2 && String(p.tunes[0].display.rect) === FULL && String(p.tunes[1].display.rect) === SMALL && p.tunes[1].display.results.rect === 'ok', JSON.stringify((p.tunes || []).map((t) => t.display && t.display.rect)));
    check('part v runs with the full picture', (v.tunes || []).length === 3 && v.tunes.every((t) => t.result === 'playing' && String(t.display.rect) === FULL), JSON.stringify((v.tunes || []).map((t) => [t.channel.name, t.result])));
    const by = (n, k) => (v.stretches || []).find((s) => s.channel.name === n && s.kind === k) || {};
    const d = by('ZDF HD', 'dvb'), t = by('Das Erste HD', 'teletext');
    // 2 s ahead in the stream; the player's buffer and start come on top
    check('the DVB subtitles: measured by their time stamps, at least the 2 s the stream has them ahead', d.result === 'measured' && d.summary.aheadMs && d.summary.aheadMs.n >= 2 && d.summary.aheadMs.min >= 1800 && d.summary.aheadMs.max < 8000, JSON.stringify(d.summary));
    check('the next one was there while one was shown', d.summary && d.summary.nextThere >= 1, d.summary ? d.summary.nextThere + ' of ' + d.summary.nextOf : '-');
    check('the teletext subtitles without time stamps count as rough, not as measured', t.result === 'measured' && t.summary.aheadMs === null && t.summary.roughMs && t.summary.roughMs.n >= 2, JSON.stringify(t.summary));
    check('the viewer was asked about both', d.answer && d.answer.answer === 'fits' && t.answer && t.answer.answer === 'fits', '');
    check('a kind the channel does not have: said so, not measured', by('ProSieben', 'dvb').result === 'none offered' && by('ProSieben', 'teletext').result === 'none offered' && by('Das Erste HD', 'dvb').result === 'none offered', JSON.stringify((v.stretches || []).map((s) => [s.channel.name, s.kind, s.result])));
  } else if (run.name === 'readalong-object') {
    check('"not in the frame": tried again with the player\'s element moved, kept because it helped; "once more" shows the changes again', answers.indexOf('place=wrong place-object=fits switch=again switch=again switch=again') === 0 && sw.some((s) => s.object) && sw.length > 15, answers + ', ' + sw.length + ' changes');
    check('Back at a later question ended the run, with the report', r.finished && r.finishReason === 'user', r.finishReason);
  } else if (run.name === 'readalong-user') {
    check('Back at the first question ended the run, with the report', r.finished && r.finishReason === 'user' && r.ended && r.ended.part === 'p' && JSON.stringify(r.done) === '[]', (r.finishReason || '') + ' ' + JSON.stringify(r.ended));
  } else {
    const ad = afterDeath(run);
    check('the box stopped answering (' + (run.state.diedWhy || 'not died') + '): the run ended as the box\'s', r.finished && r.finishReason === 'box' && r.box && ad.first, (r.box ? r.box.reason : r.error) || '');
    check('no SETUP and no PLAY at the box after it, at most the service\'s one TEARDOWN retry', !ad.by.SETUP && !ad.by.PLAY && (ad.by.TEARDOWN || 0) <= 1, JSON.stringify(ad.list));
  }
  check('OK on the last screen closes the app', !!run.exited, run.exited ? run.exited.say : 'no exit');
  boxChecks(run, check, 4500);
  const phase = run.svcStatus && run.svcStatus.state ? run.svcStatus.state.phase : null;
  if (run.name !== 'readalong-box') check('no box session left open, service idle', run.open.length === 0 && phase === 'idle', 'box sessions ' + run.open.length + ', service phase ' + phase);
  return checks;
}

async function main() {
  const names = [];
  for (const n of [].concat(...RUN.split(',').map((x) => GROUPS[x] || [x]))) {
    if (!RUNS[n]) throw new Error('unknown run ' + n + ' (' + Object.keys(RUNS).join(', ') + ', or the groups ' + Object.keys(GROUPS).join(', ') + ')');
    if (names.indexOf(n) < 0) names.push(n);
  }
  let allOk = true;
  const out = [];
  for (const name of names) {
    const run = await runOne(name);
    const checks = run.spec.kind === 'b' ? checksB(run) : run.spec.kind === 'c' ? checksC(run) : run.spec.kind === 'zap' ? checksZap(run) : run.spec.kind === 'readalong' ? checksReadalong(run) : checksGap(run);
    checks.push({ name: 'the service took the page\'s key and answers nothing without it', ok: !!run.keyed, info: '' });
    allOk = allOk && checks.every((c) => c.ok);
    out.push({ run: name, source: run.source, wallMs: run.wallMs, checks, file: path.join(OUT, name + '.json') });
    if (!JSON_OUT) {
      console.log('\n== ' + name + ' (' + run.source + ', ' + Math.round(run.wallMs / 1000) + ' s, report ' + path.relative(env.ROOT, path.join(OUT, name + '.json')) + ')');
      if (run.report && run.report.kind) console.log(summary.lines(run.report).map((l) => '  ' + l.slice(0, 300)).join('\n'));
      if (run.shotFiles.length) console.log('  screenshots: ' + run.shotFiles.join(', '));
      console.log('checks:');
      for (const c of checks) console.log('  ' + (c.ok ? 'ok  ' : 'FAIL') + ' ' + c.name + (c.info ? ' - ' + c.info : ''));
      if (!checks.every((c) => c.ok)) console.log('chromium stderr (tail):\n' + run.stderr.slice(-1500));
    }
  }
  if (JSON_OUT) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  process.exitCode = allOk ? 0 : 1;
}

// dev/q1/desktop.js uses the same channels, the same answers of the service probe and the same box checks
module.exports = { channels, teletextChannel, fakeProbe, fakeMemory, boxChecks };

if (require.main === module) {
  process.on('exit', () => { for (const k of Object.keys(unpacked)) { try { fs.rmSync(unpacked[k], { recursive: true, force: true }); } catch (e) { /* ignore */ } } });
  main().catch((e) => { console.error(e); process.exitCode = 1; });
}
