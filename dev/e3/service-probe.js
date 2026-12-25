// SPDX-License-Identifier: GPL-3.0-or-later
//
// Service entry of the TV measurement packages only (rounds B and C and the zap run of
// tools/tv-e3.sh, packaged as service/probe.js; the test package's config.xml points
// <tizen:content> at it; written for work package E2). It loads the real entry
// service/main.js unchanged, passes the lifecycle calls on, and records them; and it answers
// on http://127.0.0.1:8799 with what the page cannot measure itself:
//   GET /probe              lifecycle calls, process.cpuUsage(), memory, os.cpus() totals
//                           and per core, loadavg, os.tmpdir(), Node version. Memory:
//                           process.memoryUsage() fails on the TV (EACCES in
//                           uv_resident_set_memory, round 1), so also v8.getHeapStatistics(),
//                           process.resourceUsage().maxRSS and /proc/self/statm|status
//   GET /procs              CPU ticks per process from /proc/<pid>/stat (name, utime, stime),
//                           when the sandbox allows reading them; `ms`: how long the reading took
//   GET /procs?full=1       the same with what is dearer to read, for a snapshot every few minutes:
//                           per process its start (ticks since boot), from /proc/<pid>/status
//                           swapKB, anonKB, fileKB, shmemKB and from /proc/<pid>/cmdline `cmd`
//                           (the first 120 characters; the name in stat is cut to 15), null where
//                           not readable; `read`: per kind of file how many were asked for, how
//                           many could be read, and the first error
//   GET /mem                what the kernel says about memory, each file on its own, null with its
//                           reason in `errors` when the sandbox refuses it: meminfo (every key,
//                           kB), vmstat (chosen counters), swaps, zram (per disk, bytes), and
//                           freemem (os.freemem(), which works without /proc/meminfo)
//   GET /mem?all=1          also the memory pressure (/proc/pressure/memory), the root memory
//                           cgroup and the sum of the dma-buf buffers (picture memory)
//   GET /threads?pid=<pid>  CPU ticks per thread of one process from /proc/<pid>/task/*/stat
//                           (thread name, utime, stime), when readable
//   GET /relaunch?after=ms&app=<id>   calls tizen.application.launch(<id>) after `after` ms
//                           (brings the hidden app back for the hide/return step)
// Node 12.16.3, ES2019, CommonJS; never process.exit() (the process is shared with other
// services). Not part of the product package.
'use strict';

const os = require('os');
const fs = require('fs');
const http = require('http');
const url = require('url');
const v8 = require('v8');

// (tests: another port, and a folder in place of / for the files under /proc and /sys)
const PORT = Number(process.env.FTV_PROBE_PORT) || 8799;
const ROOT = process.env.FTV_PROBE_ROOT || '';
const life = [];
const loadedAt = Date.now();
let server = null;
let serverError = null;
let mainError = null;
let main = null;

function note(what) {
  life.push({ t: Date.now(), what: String(what).slice(0, 300) });
  if (life.length > 200) life.shift();
}

note('probe loaded');
try {
  main = require('./main.js');
  note('main.js loaded');
} catch (e) {
  // the page gets the message (GET /probe), the stack goes to the service's own output only
  mainError = errMsg(e);
  console.error(e);
  note('main.js failed: ' + mainError);
}

function cpuTotals() {
  const out = { user: 0, nice: 0, sys: 0, idle: 0, irq: 0, cores: 0, perCore: [] };
  try {
    const cpus = os.cpus();
    out.cores = cpus.length;
    for (let i = 0; i < cpus.length; i++) {
      const t = cpus[i].times;
      out.user += t.user; out.nice += t.nice; out.sys += t.sys; out.idle += t.idle; out.irq += t.irq;
      // [busy ms, idle ms] per core
      out.perCore.push([t.user + t.nice + t.sys + t.irq, t.idle]);
    }
  } catch (e) { out.error = errMsg(e); }
  return out;
}

function errMsg(e) { return e && e.message ? String(e.message).slice(0, 160) : 'thrown: ' + typeof e; }

// rss / heapUsed / external in bytes from whatever the sandbox allows; errors kept
function memory() {
  const out = { rss: null, heapUsed: null, heapTotal: null, external: null, maxRssKB: null, via: [], errors: {} };
  try {
    const m = process.memoryUsage();
    out.rss = m.rss; out.heapUsed = m.heapUsed; out.heapTotal = m.heapTotal; out.external = m.external;
    out.via.push('memoryUsage');
  } catch (e) { out.errors.memoryUsage = errMsg(e); }
  if (out.heapUsed === null) {
    try {
      const h = v8.getHeapStatistics();
      out.heapUsed = h.used_heap_size; out.heapTotal = h.total_heap_size;
      if (typeof h.external_memory === 'number') out.external = h.external_memory;
      out.malloced = h.malloced_memory;
      out.via.push('v8');
    } catch (e) { out.errors.v8 = errMsg(e); }
  }
  try { out.maxRssKB = process.resourceUsage().maxRSS; } catch (e) { out.errors.resourceUsage = errMsg(e); }
  if (out.rss === null) {
    try {
      const f = fs.readFileSync('/proc/self/statm', 'utf8').trim().split(/\s+/);
      out.rss = Number(f[1]) * 4096;
      out.via.push('statm (4 KiB pages)');
    } catch (e) { out.errors.statm = errMsg(e); }
  }
  if (out.rss === null) {
    try {
      const m = /VmRSS:\s+(\d+) kB/.exec(fs.readFileSync('/proc/self/status', 'utf8'));
      if (m) { out.rss = Number(m[1]) * 1024; out.via.push('status'); }
    } catch (e) { out.errors.status = errMsg(e); }
  }
  return out;
}

function msSince(t) { const d = process.hrtime(t); return Math.round((d[0] * 1e3 + d[1] / 1e6) * 10) / 10; }

// A kind of file read per process: how many were asked for and read, the first error. Processes
// differ in what the sandbox lets the service read, so one refusal says nothing about the
// next; after 60 refusals and no success the kind is left out of this reading.
function kind() { return { asked: 0, ok: 0, error: null }; }
function readKind(k, file) {
  if (!k.ok && k.asked >= 60) return null;
  k.asked += 1;
  try { const s = fs.readFileSync(file, 'utf8'); k.ok += 1; return s; } catch (e) { if (!k.error) k.error = errMsg(e); return null; }
}
function statusKB(s, key) {
  const m = s === null ? null : new RegExp('^' + key + ':\\s+(\\d+) kB', 'm').exec(s);
  return m ? Number(m[1]) : null;
}

function procs(full) {
  const out = { at: Date.now(), list: [], error: null, hz: 100 };
  const t0 = process.hrtime();
  const read = { status: kind(), cmdline: kind() };
  let names;
  try { names = fs.readdirSync(ROOT + '/proc'); } catch (e) { out.error = 'readdir /proc: ' + (e && e.message); return out; }
  for (let i = 0; i < names.length; i++) {
    if (!/^\d+$/.test(names[i])) continue;
    try {
      const s = fs.readFileSync(ROOT + '/proc/' + names[i] + '/stat', 'utf8');
      const a = s.indexOf('('), b = s.lastIndexOf(')');
      const comm = s.slice(a + 1, b);
      const f = s.slice(b + 2).split(' ');
      // fields after the name: state(0) ppid(1) ... utime(11) stime(12) ... start(19) vsize(20) rss(21)
      const p = { pid: Number(names[i]), comm: comm, utime: Number(f[11]), stime: Number(f[12]), rss: Number(f[21]) };
      if (full) {
        p.start = Number(f[19]);
        // a kernel thread (no address space) has neither memory nor a command line
        const user = Number(f[20]) > 0;
        const st = user ? readKind(read.status, ROOT + '/proc/' + names[i] + '/status') : null;
        const cmd = user ? readKind(read.cmdline, ROOT + '/proc/' + names[i] + '/cmdline') : null;
        p.swapKB = statusKB(st, 'VmSwap');
        p.anonKB = statusKB(st, 'RssAnon');
        p.fileKB = statusKB(st, 'RssFile');
        p.shmemKB = statusKB(st, 'RssShmem');
        p.cmd = cmd ? cmd.split('\0').join(' ').trim().slice(0, 120) || null : null;
      }
      out.list.push(p);
    } catch (e) { /* gone or not readable */ }
  }
  if (full) out.read = read;
  out.ms = msSince(t0);
  if (!out.list.length) out.error = out.error || 'no /proc/<pid>/stat readable';
  return out;
}

// counters of /proc/vmstat that say where memory goes: swapped in and out, page faults, what
// was reclaimed (steal) and looked at for it (scan), compaction, the out-of-memory killer
const VMSTAT = ['pswpin', 'pswpout', 'pgfault', 'pgmajfault', 'pgsteal_kswapd', 'pgsteal_direct', 'pgscan_kswapd', 'pgscan_direct', 'allocstall_normal',
  'allocstall_movable', 'compact_stall', 'compact_success', 'compact_fail', 'drop_pagecache', 'drop_slab', 'oom_kill'];

function mem(all) {
  const out = { at: Date.now(), ms: null, freemem: null, meminfo: null, vmstat: null, swaps: null, zram: null, errors: {} };
  const t0 = process.hrtime();
  function part(name, fn) {
    try {
      const v = fn();
      if (v === null) out.errors[name] = 'nothing in it that is known here'; else out[name] = v;
    } catch (e) { out[name] = null; out.errors[name] = errMsg(e); }
  }
  function text(file) { return fs.readFileSync(ROOT + file, 'utf8'); }
  function table(s, re, want) {
    const o = {};
    let n = 0;
    s.split('\n').forEach(function (l) { const m = re.exec(l); if (m && (!want || want.indexOf(m[1]) >= 0)) { o[m[1]] = Number(m[2]); n += 1; } });
    return n ? o : null;
  }
  part('freemem', function () { return os.freemem(); });
  part('meminfo', function () { return table(text('/proc/meminfo'), /^(.+?):\s+(\d+)/); });
  part('vmstat', function () { return table(text('/proc/vmstat'), /^(\S+)\s+(\d+)/, VMSTAT); });
  part('swaps', function () {
    // a heading, then: name, type, size, used, priority (kB); no line: no swap
    return text('/proc/swaps').trim().split('\n').slice(1).map(function (l) { const f = l.trim().split(/\s+/); return { name: f[0], sizeKB: Number(f[2]), usedKB: Number(f[3]) }; });
  });
  part('zram', function () {
    let names, listError = null;
    // a folder that may not be listed may still hold files that may be read
    try { names = fs.readdirSync(ROOT + '/sys/block').filter(function (n) { return /^zram\d+$/.test(n); }); } catch (e) { listError = e; names = ['zram0', 'zram1', 'zram2', 'zram3']; }
    const disks = [];
    let error = null;
    names.forEach(function (n) {
      try {
        // bytes: data as it was, compressed, memory taken, limit, highest ever, pages of one value
        const f = text('/sys/block/' + n + '/mm_stat').trim().split(/\s+/).map(Number);
        const d = { name: n, disksize: null, orig: f[0], compr: f[1], used: f[2], limit: f[3], usedMax: f[4], same: f[5] };
        try { d.disksize = Number(text('/sys/block/' + n + '/disksize')); } catch (e) { d.disksize = null; }
        disks.push(d);
      } catch (e) { if (!error) error = e; }
    });
    if (!disks.length && (error || listError)) throw error || listError;
    return disks;
  });
  if (all) {
    part('pressure', function () { return text('/proc/pressure/memory').trim().slice(0, 300); });
    part('cgroup', function () { return table(text('/sys/fs/cgroup/memory/memory.stat'), /^(total_\S+)\s+(\d+)/); });
    part('dmabuf', function () {
      try {
        const m = /Total (\d+) objects, (\d+) bytes/.exec(text('/sys/kernel/debug/dma_buf/bufinfo'));
        if (m) return { buffers: Number(m[1]), bytes: Number(m[2]), via: 'debugfs' };
      } catch (e) { /* the other place then; its error is the one kept */ }
      const names = fs.readdirSync(ROOT + '/sys/kernel/dmabuf/buffers').slice(0, 1000);
      let sum = 0;
      names.forEach(function (n) { sum += Number(text('/sys/kernel/dmabuf/buffers/' + n + '/size')) || 0; });
      return { buffers: names.length, bytes: sum, via: 'sysfs' };
    });
  }
  out.ms = msSince(t0);
  return out;
}

// fields after the name in /proc/.../stat: state(0) ppid(1) ... utime(11) stime(12) ... rss(21)
function statLine(s) {
  const a = s.indexOf('('), b = s.lastIndexOf(')');
  const f = s.slice(b + 2).split(' ');
  return { comm: s.slice(a + 1, b), utime: Number(f[11]), stime: Number(f[12]), rss: Number(f[21]) };
}

function threads(pid) {
  const out = { at: Date.now(), pid: pid, list: [], error: null, hz: 100 };
  if (!/^\d+$/.test(String(pid))) { out.error = 'pid missing'; return out; }
  const dir = ROOT + '/proc/' + Number(pid) + '/task';
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { out.error = 'readdir task: ' + errMsg(e); return out; }
  for (let i = 0; i < names.length; i++) {
    try {
      const t = statLine(fs.readFileSync(dir + '/' + names[i] + '/stat', 'utf8'));
      t.tid = Number(names[i]);
      out.list.push(t);
    } catch (e) { /* gone or not readable */ }
  }
  if (!out.list.length) out.error = out.error || 'no thread stat readable';
  return out;
}

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
  res.end(body);
}

function startServer() {
  if (server) return;
  server = http.createServer(function (req, res) {
    const u = url.parse(req.url, true);
    if (u.pathname === '/probe') {
      const m = memory();
      send(res, 200, {
        ok: true, now: Date.now(), loadedAt: loadedAt, uptimeS: process.uptime(), pid: process.pid, node: process.version,
        cpu: process.cpuUsage(), mem: m, cpus: cpuTotals(), loadavg: os.loadavg(), totalmem: os.totalmem(), freemem: os.freemem(),
        tmpdir: os.tmpdir(), life: life.slice(), mainError: mainError, mainExports: main ? Object.keys(main) : null,
        hasTizen: typeof tizen !== 'undefined', serverError: serverError
      });
      return;
    }
    if (u.pathname === '/procs') { send(res, 200, procs(u.query.full === '1')); return; }
    if (u.pathname === '/mem') { send(res, 200, mem(u.query.all === '1')); return; }
    if (u.pathname === '/threads') { send(res, 200, threads(u.query.pid)); return; }
    if (u.pathname === '/relaunch') {
      const asked = Number(u.query.after) || 3000;
      const after = asked < 60000 ? Math.max(0, asked) : 60000;
      const app = String(u.query.app || '');
      note('relaunch asked: ' + app + ' after ' + after + ' ms');
      setTimeout(function () {
        try {
          tizen.application.launch(app, function () { note('relaunch ok'); }, function (e) { note('relaunch error: ' + (e && e.message)); });
          note('relaunch called');
        } catch (e) { note('relaunch threw: ' + (e && e.message)); }
      }, after);
      send(res, 200, { ok: true, after: after });
      return;
    }
    send(res, 404, { ok: false });
  });
  server.on('error', function (e) { serverError = String(e && e.message || e); note('probe server: ' + serverError); server = null; });
  server.listen(PORT, '127.0.0.1', function () { note('probe server on ' + PORT); });
}

function pass(name) {
  return function () {
    note(name);
    startServer();
    if (main && typeof main[name] === 'function') {
      try { return main[name].apply(this, arguments); } catch (e) { note(name + ' threw: ' + (e && e.message)); }
    }
    return undefined;
  };
}

module.exports.onStart = pass('onStart');
module.exports.onRequest = pass('onRequest');
module.exports.onExit = function () {
  note('onExit');
  if (main && typeof main.onExit === 'function') { try { main.onExit.apply(this, arguments); } catch (e) { note('onExit threw: ' + (e && e.message)); } }
  if (server) { try { server.close(); } catch (e) { /* ignore */ } server = null; }
};
module.exports.onStop = function () {
  note('onStop');
  if (main && typeof main.onStop === 'function') { try { main.onStop.apply(this, arguments); } catch (e) { note('onStop threw: ' + (e && e.message)); } }
};

startServer();
