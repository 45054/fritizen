// SPDX-License-Identifier: GPL-3.0-or-later
// The arithmetic of work package Q1 (the measurements against the targets, docs/measurements.md §2), shared by the TV page
// (dev/q1/q1.js, as a classic script: window.FTV_Q1C) and the Node tools (dev/q1/summary.js,
// dev/q1/desktop.js, test/q1.calc.test.js). No DOM, no clock. Dev only, never part of the app.
//
//   stats(values)             { n, min, median, mean, p95, max } of the numbers in `values`
//                             (p95: nearest rank), or null when there is none
//   stepWork(sample)          main-thread time of the frame task of one key step (dev/tv-probe.js)
//   seriesSummary(samples)    the figures of a key series: h, f1, r1, f2, work, busy, over16, ...
//   frameSummary(deltas)      the times between frames: spread, late frames, the longest
//   zapSummary(changes)       channel changes by category (same multiplex, other multiplex, radio)
//   growth(samples, i, o)     first window against last window of column i of the soak samples
//   afterSummary(soak, after) the app and the TV at the long run's start and end and after each
//                             start of the part `after`: medians of the memory columns
//   keepSteps(soak)           the app process around each copy of the programme data
//   tvColumns(list, mem)      the columns about the whole TV's memory (TV_COLUMNS) from the probe's
//                             process list and its /mem answer
//   packSnapshot(...)         a compact snapshot of the processes; processChanges(...): who gained
//                             and lost between the first and the last one
//   stretchSummary(P, table)  a stretch of samples: slope per hour of every memory column, where
//                             the free memory went, the processes
//   compareStretches(parts, table)  the stretches without and with the stream side by side
//   churnFirst(...), churnSteps(P)  the part `churn`: when to begin, and what a change adds with
//                             and without a copy of the programme data
//   noStream(columns, samples)  when no channel played, by the column `phase`
//   awayWindows(P, o)         how much of that lies in the windows and the span of growth()
//   targets(report)           the seven rows of docs/measurements.md §2 with value and verdict
// ES2017.
(function (root) {
  'use strict';

  function r1(x) { return Math.round(x * 10) / 10; }
  function nums(values) { return (values || []).filter(function (v) { return typeof v === 'number' && isFinite(v); }); }

  function stats(values) {
    var a = nums(values).sort(function (x, y) { return x - y; });
    var n = a.length;
    if (!n) return null;
    var sum = 0;
    a.forEach(function (v) { sum += v; });
    function nearest(p) { return a[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))]; }
    return {
      n: n, min: r1(a[0]), median: r1(n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2), mean: r1(sum / n),
      p95: r1(nearest(0.95)), max: r1(a[n - 1])
    };
  }

  // One key step (dev/tv-probe.js): h = the synchronous key handling, f1 = time to the first
  // animation frame callback after the key, ft = that frame's time stamp, r1 = when the main
  // thread was free again after that frame, f2 = the callback of the following frame.
  function stepWork(x) { return !x || x.r1 === null || x.f1 === null || x.r1 === undefined ? null : r1(x.r1 - Math.max(x.ft, x.h)); }

  function seriesSummary(samples) {
    var S = samples || [];
    function pick(k) { return stats(S.map(function (x) { return x[k]; })); }
    var out = {
      steps: S.length, h: pick('h'), f1: pick('f1'), r1: pick('r1'), f2: pick('f2'), work: stats(S.map(stepWork)),
      busy: stats(S.map(function (x) { var w = stepWork(x); return w === null ? null : r1(x.h + w); }))
    };
    out.effective = S.filter(function (x) { return x.effect; }).length;
    out.over16 = S.filter(function (x) { var w = stepWork(x); return x.h > 16 || (w !== null && w > 16); }).length;
    out.noFrame = S.filter(function (x) { return x.f1 === null || x.f2 === null; }).length;
    out.p95Le50 = !!(out.f1 && out.f2 && out.f1.p95 <= 50 && out.f2.p95 <= 50);
    return out;
  }

  // The times between the page's frames over a stretch (ms): how many frames, their spread,
  // how many came late (a frame is 16.7 ms at 60 Hz), the longest ones.
  function frameSummary(deltas) {
    var d = nums(deltas);
    function over(ms) { return d.filter(function (x) { return x > ms; }).length; }
    return {
      frames: d.length, ms: stats(d), over20: over(20), over34: over(34), over50: over(50), over100: over(100),
      worst: d.slice().sort(function (a, b) { return b - a; }).slice(0, 10)
    };
  }

  // changes: [{ result, zapMs, uiMs, cat: 'same' | 'other' | 'radio' | 'first', retries, channel, error }]
  function zapSummary(changes) {
    var C = changes || [];
    var out = { changes: C.length, playing: 0, results: {}, errors: [], retried: [], cats: {} };
    C.forEach(function (c) {
      out.results[c.result] = (out.results[c.result] || 0) + 1;
      if (c.result === 'playing') out.playing += 1;
      if (c.error) out.errors.push([c.n, c.channel ? c.channel.name : null, c.error.code, String(c.error.detail || '').slice(0, 160)]);
      if (c.retries) out.retried.push([c.n, c.channel ? c.channel.name : null, c.retries, c.result, c.zapMs]);
      var k = c.cat || 'other';
      var g = out.cats[k] = out.cats[k] || { changes: 0, playing: 0, zap: [], ui: [], clean: [] };
      g.changes += 1;
      if (c.result === 'playing') g.playing += 1;
      if (typeof c.zapMs === 'number') { g.zap.push(c.zapMs); if (!c.retries) g.clean.push(c.zapMs); }
      if (c.result === 'playing' && typeof c.uiMs === 'number') g.ui.push(c.uiMs);
    });
    Object.keys(out.cats).forEach(function (k) {
      var g = out.cats[k];
      g.zapMs = stats(g.zap); g.uiMs = stats(g.ui); g.zapMsWithoutRetries = stats(g.clean);
      delete g.zap; delete g.ui; delete g.clean;
    });
    return out;
  }

  function median(v) { var s = stats(v); return s ? s.median : null; }

  // samples: rows with the time (ms since the soak began) in column 0 and the value in column i.
  // o: { warmupMs (left out at the start), windowMs (the first and the last window) }.
  // -> { n, first, last, growthPct, min, max, perHour (least-squares slope), hours } or null
  function growth(samples, i, o) {
    o = o || {};
    var warm = o.warmupMs || 0, win = o.windowMs || 30 * 60000;
    var rows = (samples || []).filter(function (r) { return r && typeof r[0] === 'number' && typeof r[i] === 'number' && isFinite(r[i]) && r[0] >= warm; });
    if (rows.length < 4) return null;
    var t0 = rows[0][0], t1 = rows[rows.length - 1][0];
    // short runs: a quarter of the span at each end
    if (t1 - t0 < 2 * win) win = (t1 - t0) / 4;
    var first = rows.filter(function (r) { return r[0] <= t0 + win; }).map(function (r) { return r[i]; });
    var last = rows.filter(function (r) { return r[0] >= t1 - win; }).map(function (r) { return r[i]; });
    var a = median(first), b = median(last);
    var n = rows.length, sx = 0, sy = 0, sxx = 0, sxy = 0;
    rows.forEach(function (r) { var x = r[0] / 3600000; sx += x; sy += r[i]; sxx += x * x; sxy += x * r[i]; });
    var den = n * sxx - sx * sx;
    var all = rows.map(function (r) { return r[i]; });
    return {
      n: n, first: a, last: b, growthPct: a ? r1((b - a) / a * 100) : null,
      min: Math.min.apply(null, all), max: Math.max.apply(null, all),
      perHour: den ? r1((n * sxy - sx * sy) / den) : null, hours: r1((t1 - t0) / 3600000), windowMin: r1(win / 60000)
    };
  }

  // When no channel played: every row whose phase is not "playing" stands for the time up to the next
  // row. -> { ms, spans: [[from, to], ...] } or null without the column or without rows
  function noStream(columns, samples) {
    var i = (columns || []).indexOf('phase'), rows = (samples || []).filter(function (r) { return r && typeof r[0] === 'number'; });
    if (i < 0 || !rows.length) return null;
    var out = { ms: 0, spans: [] }, open = null;
    rows.forEach(function (r, k) {
      if (r[i] === 'playing') { open = null; return; }
      var to = k + 1 < rows.length ? rows[k + 1][0] : r[0];
      if (open) open[1] = to; else out.spans.push(open = [r[0], to]);
      out.ms += to - r[0];
    });
    return out;
  }
  function overlap(spans, from, to) { return spans.reduce(function (n, s) { return n + Math.max(0, Math.min(s[1], to) - Math.max(s[0], from)); }, 0); }
  // The same for the windows growth() compares and the span its slope runs over (o as there).
  // -> { ms, spanMs, first: { from, to, ms }, last: { from, to, ms } } or null when a channel
  // played all the time from the end of the warm-up on
  function awayWindows(P, o) {
    var n = noStream(P.columns, P.samples), warm = o.warmupMs || 0, win = o.windowMs || 30 * 60000;
    if (!n || !n.spans.length) return null;
    var t = P.samples.map(function (r) { return r[0]; }).filter(function (x) { return x >= warm; });
    if (!t.length) return null;
    var t0 = t[0], t1 = t[t.length - 1];
    if (t1 - t0 < 2 * win) win = (t1 - t0) / 4;
    var ms = overlap(n.spans, t0, t1);
    if (!ms) return null;
    return { ms: ms, spanMs: t1 - t0, first: { from: t0, to: t0 + win, ms: overlap(n.spans, t0, t0 + win) }, last: { from: t1 - win, to: t1, ms: overlap(n.spans, t1 - win, t1) } };
  }

  var MEMORY_COLUMNS = ['appRssMB', 'tvFreeMB', 'svcHeapMB', 'svcProcRssMB', 'svcMaxRssMB', 'jsHeapMB', 'procSumMB', 'memFreeMB', 'cacheMB', 'shmemMB', 'anonPagesMB', 'slabMB', 'swapUsedMB', 'zramMB'];
  // the medians of the memory columns over the rows with fromMs <= time <= toMs
  function memoryWindow(columns, rows, fromMs, toMs) {
    var sel = (rows || []).filter(function (r) { return r && typeof r[0] === 'number' && r[0] >= fromMs && r[0] <= toMs; });
    var out = { n: sel.length };
    MEMORY_COLUMNS.forEach(function (name) {
      var i = (columns || []).indexOf(name);
      out[name] = i < 0 ? null : median(sel.map(function (r) { return r[i]; }));
    });
    return out;
  }
  // soak: the long run's record (or null), after: the record of the part `after`.
  // -> { stayMs, rows: [{ what, kind, awayMs, n, appRssMB, tvFreeMB, ... }], tvFreeBackMB: { warm, cold } }
  // rows: the long run's first stayMs (a fresh app process, as each stage is), its last stayMs,
  // and each stage. tvFreeBackMB: the TV's free memory of a stage minus that of the long run's
  // start: about 0 when the TV got back what the long run took, negative when it did not.
  function afterSummary(soak, after) {
    if (!after || !after.stages) return null;
    var stay = after.stayMs || 180000, rows = [], back = {};
    var first = null;
    if (soak && soak.samples && soak.samples.length) {
      var endMs = soak.samples[soak.samples.length - 1][0];
      first = memoryWindow(soak.columns, soak.samples, 0, stay);
      rows.push(Object.assign({ what: 'long run, first minutes', kind: null, awayMs: null }, first));
      rows.push(Object.assign({ what: 'long run, last minutes', kind: null, awayMs: null }, memoryWindow(soak.columns, soak.samples, endMs - stay, endMs)));
    }
    after.stages.forEach(function (g, i) {
      var m = memoryWindow(after.columns, g.samples, 0, stay);
      rows.push(Object.assign({ what: 'start ' + (i + 1) + ' after the end', kind: g.kind || g.asked, awayMs: g.awayMs === undefined ? null : g.awayMs }, m));
      if (first && typeof first.tvFreeMB === 'number' && typeof m.tvFreeMB === 'number') back[g.asked || g.kind] = r1(m.tvFreeMB - first.tvFreeMB);
    });
    return { stayMs: stay, rows: rows, tvFreeBackMB: back };
  }

  // The app process around each copy of the programme data (soak.keeps: [tMs seen, tMs made,
  // bytes, ...]): its last sample before the copy was made against the highest of the samples
  // in the minute after. -> { n, stepMB: stats, steps: [[tMs made, bytes, before, after, step]] }
  function keepSteps(soak) {
    if (!soak || !soak.keeps || !soak.samples) return null;
    var ia = (soak.columns || []).indexOf('appRssMB');
    if (ia < 0) return null;
    var steps = [];
    soak.keeps.forEach(function (k) {
      var before = null, after = null;
      soak.samples.forEach(function (r) {
        if (typeof r[ia] !== 'number') return;
        if (r[0] < k[1]) before = r[ia];
        else if (r[0] <= k[1] + 60000 && (after === null || r[ia] > after)) after = r[ia];
      });
      steps.push([k[1], k[2], before, after, before === null || after === null ? null : r1(after - before)]);
    });
    return { n: steps.length, stepMB: stats(steps.map(function (x) { return x[4]; })), steps: steps };
  }

  // ---- the memory of the whole TV: the probe's /mem and /procs?full=1 (dev/e3/service-probe.js)
  //
  // MB are 10^6 bytes everywhere, as in the columns the reports had before.

  function kbMB(kb) { return typeof kb === 'number' && isFinite(kb) ? r1(kb * 1024 / 1e6) : null; }
  // the sum of the keys that are there; null when none is
  function sumOf(o, keys) {
    var s = null;
    keys.forEach(function (k) { if (o && typeof o[k] === 'number') s = (s === null ? 0 : s) + o[k]; });
    return s;
  }
  function plus(a, b) { return a === null || b === null || a === undefined || b === undefined ? null : r1(a + b); }

  // The columns added to a row of samples, in this order (appended: older reports have the
  // columns before them only):
  //   procSumMB, procCount  resident memory of all readable processes, added up, and their number.
  //                    Pages several processes share count once for each of them
  //   memFreeMB, memAvailMB  MemFree, MemAvailable
  //   cacheMB          Cached + Buffers (the kernel counts Shmem into Cached)
  //   shmemMB          Shmem
  //   anonMB           Active(anon) + Inactive(anon) (holds Shmem's pages too)
  //   slabMB           Slab
  //   swapUsedMB       SwapTotal - SwapFree: what was moved out, at its size before compression
  //   zramMB           what the compressed swap takes itself
  //   anonPagesMB      AnonPages: the processes' own memory, every page once
  //   kernelMB         KernelStack + PageTables
  var TV_COLUMNS = ['procSumMB', 'procCount', 'memFreeMB', 'memAvailMB', 'cacheMB', 'shmemMB', 'anonMB', 'slabMB', 'swapUsedMB', 'zramMB', 'anonPagesMB', 'kernelMB'];
  // list: the processes of /procs (or null), mem: the answer of /mem (or null) -> the values of
  // TV_COLUMNS, null where unknown
  function tvColumns(list, mem) {
    var m = mem && mem.meminfo ? mem.meminfo : null, pages = null;
    (list || []).forEach(function (p) { if (typeof p.rss === 'number') pages = (pages || 0) + p.rss; });
    var swap = m && typeof m.SwapTotal === 'number' && typeof m.SwapFree === 'number' ? m.SwapTotal - m.SwapFree : null;
    if (swap === null && mem && mem.swaps) swap = mem.swaps.reduce(function (s, x) { return s + (x.usedKB || 0); }, 0);
    var zram = mem && mem.zram ? mem.zram.reduce(function (s, d) { return s + (d.used || 0); }, 0) : null;
    var free = m && typeof m.MemFree === 'number' ? kbMB(m.MemFree) : mem && typeof mem.freemem === 'number' ? r1(mem.freemem / 1e6) : null;
    return [
      pages === null ? null : r1(pages * 4096 / 1e6), pages === null ? null : list.length, free, m ? kbMB(m.MemAvailable) : null,
      kbMB(sumOf(m, ['Cached', 'Buffers'])), m ? kbMB(m.Shmem) : null, kbMB(sumOf(m, ['Active(anon)', 'Inactive(anon)'])), m ? kbMB(m.Slab) : null,
      kbMB(swap), zram === null ? null : r1(zram / 1e6), m ? kbMB(m.AnonPages) : null, kbMB(sumOf(m, ['KernelStack', 'PageTables']))
    ];
  }

  // A snapshot of the processes. table: the run's processes, one row each, stored once:
  // [pid, name, command line or null, CPU ticks when first seen, start (ticks since boot)]; rows
  // are appended. A process comes into the table when it holds minMB or more, resident or in
  // the swap, and stays in every later snapshot while it lives; all others are one sum.
  // -> { t: ms of the stretch, w: s since the run began, n: processes, sum: resident, rn, rest:
  //      number and resident memory of those not in the table, p: [row of the table, resident,
  //      CPU ticks since first seen, in the swap (-1: not readable), row, ...] }; memory in
  // tenths of a MB
  function packSnapshot(list, table, tMs, wS, minMB, index) {
    var min = (minMB === undefined ? 1 : minMB) * 1e6, out = { t: Math.round(tMs), w: Math.round(wS), n: list.length, sum: 0, rn: 0, rest: 0, p: [] };
    index = index || tableIndex(table);
    function tenth(bytes) { return Math.round(bytes / 1e5); }
    var sum = 0, rest = 0;
    list.forEach(function (x) {
      var rss = x.rss * 4096, swap = typeof x.swapKB === 'number' ? x.swapKB * 1024 : null, ticks = x.utime + x.stime;
      var key = x.pid + ' ' + (x.start === undefined ? x.comm : x.start), i = index[key];
      sum += rss;
      if (i === undefined) {
        if (rss < min && !(swap >= min)) { rest += rss; out.rn += 1; return; }
        i = index[key] = table.length;
        table.push([x.pid, x.comm, x.cmd || null, ticks, x.start === undefined ? null : x.start]);
      }
      out.p.push(i, tenth(rss), ticks - table[i][3], swap === null ? -1 : tenth(swap));
    });
    out.sum = tenth(sum);
    out.rest = tenth(rest);
    return out;
  }
  function tableIndex(table) {
    var ix = {};
    (table || []).forEach(function (r, i) { if (r) ix[r[0] + ' ' + (r[4] === null || r[4] === undefined ? r[1] : r[4])] = i; });
    return ix;
  }
  // a name to print: the command line's program where it says more than the 15 characters
  function procName(row) {
    if (!row) return '?';
    var name = String(row[1]), prog = row[2] ? String(row[2]).split(' ')[0].split('/').pop() : '';
    return prog && prog !== name && prog.indexOf(name) === 0 ? prog : name;
  }

  function slope(points) {
    var n = points.length, sx = 0, sy = 0, sxx = 0, sxy = 0;
    if (n < 3) return null;
    points.forEach(function (p) { var x = p[0] / 3600000; sx += x; sy += p[1]; sxx += x * x; sxy += x * p[1]; });
    var den = n * sxx - sx * sx;
    return den > 1e-12 ? r1((n * sxy - sx * sy) / den) : null;
  }

  // The processes over a row of snapshots (of one stretch, or of the whole run with time 'w').
  // -> { snapshots, ms, sum: { first, last }, list: [{ i, pid, name, cmd, first, last, change, min,
  //      max, perHour, cpuPct, swapFirst, swapLast, appeared, gone }] } (by change, the largest
  //      first) or null with fewer than two snapshots. appeared: not in the first snapshot
  //      (new, or past 1 MB for the first time in the run); gone: not in the last one. Of a process
  //      that appeared or went away `change` is from its first to its last snapshot.
  function processChanges(snaps, table, time) {
    var S = (snaps || []).filter(function (s) { return s && s.p; });
    if (S.length < 2) return null;
    var by = {}, at = function (s) { return time === 'w' ? s.w * 1000 : s.t; };
    S.forEach(function (s, k) {
      for (var j = 0; j < s.p.length; j += 4) {
        var i = s.p[j], g = by[i] = by[i] || { i: i, from: k, pts: [], swapFirst: null };
        var v = s.p[j + 1] / 10, sw = s.p[j + 3] < 0 ? null : s.p[j + 3] / 10;
        if (!g.pts.length) { g.swapFirst = sw; g.ticks0 = s.p[j + 2]; }
        g.pts.push([at(s), v]);
        g.to = k; g.swapLast = sw; g.ticks1 = s.p[j + 2];
      }
    });
    var list = Object.keys(by).map(function (key) {
      var g = by[key], row = (table || [])[g.i] || null, v = g.pts.map(function (p) { return p[1]; });
      var span = g.pts[g.pts.length - 1][0] - g.pts[0][0];
      return { i: g.i, pid: row ? row[0] : null, name: procName(row), cmd: row ? row[2] : null, first: v[0], last: v[v.length - 1], change: r1(v[v.length - 1] - v[0]),
        min: Math.min.apply(null, v), max: Math.max.apply(null, v), perHour: slope(g.pts), cpuPct: span > 0 ? r1((g.ticks1 - g.ticks0) / 100 / (span / 1000) * 100) : null,
        swapFirst: g.swapFirst, swapLast: g.swapLast, appeared: g.from > 0, gone: g.to < S.length - 1 };
    }).sort(function (a, b) { return b.change - a.change || a.i - b.i; });
    return { snapshots: S.length, ms: at(S[S.length - 1]) - at(S[0]), sum: { first: S[0].sum / 10, last: S[S.length - 1].sum / 10 }, list: list };
  }

  // ---- a stretch of samples: idle, soak, rest, churn

  // the columns whose slope is given per stretch
  var SLOPE_COLUMNS = ['tvFreeMB', 'appRssMB', 'procSumMB', 'memFreeMB', 'memAvailMB', 'cacheMB', 'shmemMB', 'anonMB', 'anonPagesMB', 'slabMB', 'kernelMB', 'swapUsedMB', 'zramMB', 'svcHeapMB', 'jsHeapMB'];

  // first and last window of a stretch, for its balance: shorter than the long run's 30 minutes
  // (target 7), since what lies between the medians of the windows is all that the balance sees
  var STRETCH_WINDOW_MS = 10 * 60000;

  // what the TV's free-memory figure is: the kernel's figure it lies closest to, by the median
  // distance. -> { is: 'memFreeMB' | 'memAvailMB' | 'free+cache', offMB, of: how many of the three
  // are known } or null
  function freeKind(columns, rows) {
    var c = function (name) { return columns.indexOf(name); }, tv = c('tvFreeMB'), best = null, known = 0;
    function off(name, f) {
      var m = median((rows || []).map(function (r) { var v = f(r); return typeof v === 'number' && typeof r[tv] === 'number' ? Math.abs(r[tv] - v) : null; }));
      if (m === null) return;
      known += 1;
      if (!best || m < best.offMB) best = { is: name, offMB: m };
    }
    if (tv < 0 || c('memFreeMB') < 0) return null;
    off('memFreeMB', function (r) { return r[c('memFreeMB')]; });
    off('memAvailMB', function (r) { return r[c('memAvailMB')]; });
    off('free+cache', function (r) { return plus(r[c('memFreeMB')], r[c('cacheMB')]); });
    if (best) best.of = known;
    return best;
  }

  // Where the free memory went between the first and the last window of a stretch.
  // of: 'tvFreeMB' (what the TV says is free) or 'memFreeMB' (the kernel's MemFree).
  // -> { of, lostMB, items: [{ what, mb (null: not readable), counted, note }], notAccountedMB,
  //      unknown: [what could not be read] } or null when the free figure itself is missing.
  // Counted once each: the processes' own memory (AnonPages; without it the sum of the resident
  // memory, which counts shared pages several times and the file pages that are cache as
  // well), the file cache (Cached + Buffers - Shmem), Shmem, Slab, the kernel's stacks and
  // page tables, and the memory of the compressed swap. The file cache is left out of the count
  // when the TV's figure takes it for free memory (freeKind).
  function balance(columns, d, of, kind) {
    var lost = d(of);
    if (lost === null) return null;
    lost = r1(-lost);
    var items = [], unknown = [], sum = 0;
    function item(what, mb, counted, note) {
      items.push({ what: what, mb: mb, counted: counted && mb !== null, note: note || '' });
      if (mb === null) unknown.push(what); else if (counted) sum += mb;
    }
    var anon = d('anonPagesMB'), sumRss = d('procSumMB'), cache = d('cacheMB'), shmem = d('shmemMB'), zram = d('zramMB'), swap = d('swapUsedMB');
    if (anon !== null) item('processes', anon, true, 'AnonPages' + (sumRss !== null ? '; the sum of their resident memory ' + signed(sumRss) : ''));
    else item('processes', sumRss, true, sumRss === null ? '' : 'the sum of their resident memory, shared pages counted several times');
    var cacheIsFree = of === 'tvFreeMB' && !!kind && kind.is !== 'memFreeMB';
    item('cache', cache === null ? null : shmem === null ? cache : r1(cache - shmem), !cacheIsFree, (shmem === null && cache !== null ? 'with shmem in it' : '') + (cacheIsFree && cache !== null ? 'not counted: the TV\'s figure takes it for free' : ''));
    item('shmem', shmem, true);
    item('slab', d('slabMB'), true);
    item('kernel stacks and page tables', d('kernelMB'), true);
    item('swap/zram', zram, true, swap === null ? '' : 'moved out ' + signed(swap) + ' before compression');
    return { of: of, lostMB: lost, items: items, notAccountedMB: r1(lost - sum), unknown: unknown };
  }
  function signed(x) { return x === null || x === undefined ? '-' : (x >= 0 ? '+' : '') + x; }

  // P: the record of a stretch { columns, samples, snaps, warmupMs, ... }, table: the run's
  // processes. -> { n, hours, columns: { name: growth() or null }, unread: [columns without any
  // value], free: freeKind(), balance: [of the TV's figure, of MemFree], processes }
  function stretchSummary(P, table) {
    if (!P || !P.samples || !P.columns) return null;
    var warm = P.warmupMs || 0, rows = P.samples.filter(function (r) { return r && r[0] >= warm; });
    var out = { n: rows.length, hours: rows.length ? r1((rows[rows.length - 1][0] - rows[0][0]) / 3600000) : 0, columns: {}, windowMin: null, unread: [], free: null, balance: [], processes: null };
    SLOPE_COLUMNS.forEach(function (name) {
      var i = P.columns.indexOf(name);
      out.columns[name] = i < 0 ? null : growth(rows, i, { windowMs: STRETCH_WINDOW_MS });
      if (out.columns[name]) out.windowMin = out.columns[name].windowMin;
      if (i < 0 || !P.samples.some(function (r) { return typeof r[i] === 'number'; })) out.unread.push(name);
    });
    out.free = freeKind(P.columns, rows);
    var d = function (name) { var g = out.columns[name]; return g ? r1(g.last - g.first) : null; };
    ['tvFreeMB', 'memFreeMB'].forEach(function (of) { var b = balance(P.columns, d, of, out.free); if (b) out.balance.push(b); });
    out.processes = processChanges(P.snaps, table, 't');
    return out;
  }

  var STRETCHES = ['idle', 'soak', 'rest', 'churn'];
  // The stretches side by side. -> { parts: [{ id, stream, summary }], columns: [{ name, perHour:
  // { idle, soak, ... } }], processes: [{ i, pid, name, perHour: { ... } }] (the largest first) } or
  // null when no stretch has the TV's columns
  function compareStretches(parts, table) {
    var have = STRETCHES.filter(function (id) { var P = (parts || {})[id]; return P && P.columns && P.columns.indexOf('procSumMB') >= 0 && P.samples && P.samples.length; });
    if (!have.length) return null;
    var out = { parts: have.map(function (id) { return { id: id, stream: id === 'soak' || id === 'churn', summary: stretchSummary(parts[id], table) }; }), columns: [], processes: [] };
    SLOPE_COLUMNS.forEach(function (name) {
      var ph = {};
      out.parts.forEach(function (p) { var g = p.summary.columns[name]; ph[p.id] = g ? g.perHour : null; });
      out.columns.push({ name: name, perHour: ph });
    });
    var by = {};
    out.parts.forEach(function (p) {
      if (!p.summary.processes) return;
      p.summary.processes.list.forEach(function (x) {
        var g = by[x.i] = by[x.i] || { i: x.i, pid: x.pid, name: x.name, perHour: {}, top: 0 };
        g.perHour[p.id] = x.perHour;
        g.top = Math.max(g.top, Math.abs(x.perHour || 0));
      });
    });
    out.processes = Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return b.top - a.top || a.i - b.i; });
    return out;
  }

  // ---- the part churn: what a copy of the programme data adds

  // The time of the first change. Copies come at most every keepMs, by a timer once they are due,
  // so against changes every intervalMs they fall on a fixed grid of gcd(intervalMs, keepMs).
  // The first change is put where copies come a fifth of that grid after a change (20 s with
  // 200 s and 300 s: after the picture, and never just before the next change). lastCopyMs: the
  // time of the last copy (may be negative), or null: the first change makes one itself.
  function churnFirst(nowMs, lastCopyMs, intervalMs, keepMs) {
    if (lastCopyMs === null || lastCopyMs === undefined || nowMs - lastCopyMs >= keepMs) return nowMs;
    var a = Math.round(intervalMs / 1000), b = Math.round(keepMs / 1000);
    while (b) { var t = a % b; a = b; b = t; }
    var g = a * 1000, first = lastCopyMs - g / 5;
    first += Math.ceil((nowMs - first) / g) * g;
    return Math.round(first);
  }

  // Per change of the part: the app process in the last windowMs before it against the last
  // windowMs before the next one, and whether a copy was made in between.
  // -> { windowMs, steps: [{ t, channel, before, after, step, peak, free, copyAfterMs (null: none) }],
  //      copy, none: { n, stepMB, peakMB, freeMB (each stats()) }, moment: { copy, none } } or null.
  // peak: the highest sample after the change minus `before`. moment: the app process over the
  // windowMs before and after the copy itself, of copies that came at least windowMs after
  // the picture's change, against the same moment of the changes no copy followed.
  function churnSteps(P) {
    if (!P || !P.changes || !P.samples) return null;
    var ia = P.columns.indexOf('appRssMB'), it = P.columns.indexOf('tvFreeMB'), every = P.changeMs || 200000, w = Math.min(40000, every / 4);
    var end = P.activeMs || (P.samples.length ? P.samples[P.samples.length - 1][0] : 0);
    function med(i, from, to) { return median(P.samples.filter(function (r) { return r[0] >= from && r[0] <= to; }).map(function (r) { return r[i]; })); }
    var steps = [], left = 0;
    P.changes.forEach(function (c, k) {
      var from = c[0], to = k + 1 < P.changes.length ? P.changes[k + 1][0] : end;
      if (to - from < every * 0.75 || c[2] !== 'playing') { left += 1; return; }
      var b = med(ia, from - w, from), a = med(ia, to - w, to), hi = null;
      P.samples.forEach(function (r) { if (r[0] > from && r[0] <= to && typeof r[ia] === 'number' && (hi === null || r[ia] > hi)) hi = r[ia]; });
      var copy = (P.keeps || []).filter(function (x) { return x[1] >= from && x[1] < to; })[0] || null;
      steps.push({ t: from, to: to, channel: c[1], before: b, after: a, step: b === null || a === null ? null : r1(a - b), peak: b === null || hi === null ? null : r1(hi - b),
        free: med(it, from - w, from) === null ? null : plus(med(it, to - w, to), -med(it, from - w, from)), copyAfterMs: copy ? copy[1] - from : null });
    });
    function group(list) {
      return { n: list.length, stepMB: stats(list.map(function (s) { return s.step; })), peakMB: stats(list.map(function (s) { return s.peak; })), freeMB: stats(list.map(function (s) { return s.free; })) };
    }
    var withCopy = steps.filter(function (s) { return s.copyAfterMs !== null; }), without = steps.filter(function (s) { return s.copyAfterMs === null; });
    // the moment of the copy, apart from the change
    var late = withCopy.filter(function (s) { return s.copyAfterMs >= w && s.t + s.copyAfterMs + w <= s.to; });
    var at = median(late.map(function (s) { return s.copyAfterMs; }));
    function moment(s, off) { var b = med(ia, s.t + off - w, s.t + off), a = med(ia, s.t + off + 1, s.t + off + w); return b === null || a === null ? null : r1(a - b); }
    return { windowMs: w, leftOut: left, steps: steps, copy: group(withCopy), none: group(without),
      moment: at === null ? null : { afterMs: Math.round(at), copy: stats(late.map(function (s) { return moment(s, s.copyAfterMs); })), none: stats(without.map(function (s) { return moment(s, at); })) } };
  }

  function col(report, name) {
    var soak = report && report.parts ? report.parts.soak : null;
    return soak && soak.columns ? soak.columns.indexOf(name) : -1;
  }

  // -> [{ id, measure, target, value, verdict: 'met' | 'missed' | 'not measured', note }]
  function targets(report) {
    var R = report || {}, P = R.parts || {}, rows = [];
    function row(id, measure, target, value, verdict, note) { rows.push({ id: id, measure: measure, target: target, value: value, verdict: verdict, note: note || '' }); }
    function ms(v) { return v === null || v === undefined ? '-' : v + ' ms'; }

    // 1. key -> infobar
    var keys = P.keys && P.keys.series ? P.keys.series : {};
    var show = keys.osdShow ? keys.osdShow.all : null;
    var walk = P.zap && P.zap.keySeries ? P.zap.keySeries : null;
    if (show && show.f1 && show.f2) {
      row('key', 'key -> infobar visible', '<= 50 ms (p95)', 'frame after the key ' + ms(show.f1.p95) + ' p95, the following frame ' + ms(show.f2.p95) + ' p95 (n ' + show.steps + ')',
        show.p95Le50 ? 'met' : 'missed',
        (keys.browse && keys.browse.all && keys.browse.all.f2 ? 'held zap key ' + ms(keys.browse.all.f2.p95) + ' p95 (n ' + keys.browse.all.steps + ')' : '') +
        (walk && walk.f2 ? '; zap key with a real tune ' + ms(walk.f2.p95) + ' p95 (n ' + walk.steps + ')' : ''));
    } else row('key', 'key -> infobar visible', '<= 50 ms (p95)', '-', 'not measured');

    // 2., 3. zap
    var zs = P.zap && P.zap.summary ? P.zap.summary.cats || {} : {};
    function zapRow(id, name, cat, p50, p95) {
      var g = zs[cat], z = g ? g.zapMs : null;
      if (!z) { row(id, name, '<= ' + p50 + ' ms (p50), <= ' + p95 + ' ms (p95)', '-', 'not measured'); return; }
      row(id, name, '<= ' + p50 + ' ms (p50), <= ' + p95 + ' ms (p95)', ms(z.median) + ' p50, ' + ms(z.p95) + ' p95 (n ' + z.n + ', ' + z.min + '-' + z.max + ' ms)',
        z.median <= p50 && z.p95 <= p95 ? 'met' : 'missed',
        g.playing + ' of ' + g.changes + ' played' + (g.zapMsWithoutRetries && g.zapMsWithoutRetries.n !== z.n ? '; without the changes AVPlay needed a second attempt for: ' + ms(g.zapMsWithoutRetries.median) + ' p50, ' + ms(g.zapMsWithoutRetries.p95) + ' p95 (n ' + g.zapMsWithoutRetries.n + ')' : ''));
    }
    zapRow('zapSame', 'zap, same multiplex', 'same', 1000, 1500);
    zapRow('zapOther', 'zap, other multiplex', 'other', 1500, 2200);

    // 4. cold start
    var starts = (R.starts || []).filter(function (s) { return typeof s.playingMs === 'number'; });
    if (starts.length) {
      var by = {};
      starts.forEach(function (s) { (by[s.kind] = by[s.kind] || []).push(s.playingMs); });
      var cold = starts.filter(function (s) { return s.kind === 'install' || s.kind === 'cold'; }).map(function (s) { return s.playingMs; });
      var judged = cold.length ? cold : starts.map(function (s) { return s.playingMs; });
      var worst = Math.max.apply(null, judged);
      row('start', 'cold start to first picture', '<= 3000 ms', Object.keys(by).map(function (k) { var s = stats(by[k]); return k + ' ' + s.median + ' ms median (' + s.min + '-' + s.max + ', n ' + s.n + ')'; }).join('; '),
        worst <= 3000 ? 'met' : 'missed', 'from the page\'s navigation start to the running picture; "install"/"cold": the relay service was not running, "warm": it was');
    } else row('start', 'cold start to first picture', '<= 3000 ms', '-', 'not measured');

    // 5. list scrolling
    var ls = P.list && P.list.series ? P.list.series : {};
    var down = ls.listDown ? ls.listDown.all : null;
    if (down && down.work) {
      row('list', 'scrolling the channel list', 'no main-thread task > 16 ms', down.over16 + ' of ' + down.steps + ' steps over 16 ms; frame work max ' + ms(down.work.max) + ', key handling max ' + ms(down.h.max),
        down.over16 === 0 ? 'met' : 'missed',
        (ls.listWrap && ls.listWrap.all && ls.listWrap.all.work ? 'wrap between the last and the first channel: max ' + ms(ls.listWrap.all.work.max) + ' (n ' + ls.listWrap.all.steps + ', ' + ls.listWrap.all.over16 + ' over 16 ms)' : '') +
        (ls.guideDown && ls.guideDown.all && ls.guideDown.all.work ? '; guide: max ' + ms(ls.guideDown.all.work.max) + ' (n ' + ls.guideDown.all.steps + ', ' + ls.guideDown.all.over16 + ' over 16 ms)' : ''));
    } else row('list', 'scrolling the channel list', 'no main-thread task > 16 ms', '-', 'not measured');

    // 6. tuner free after Home (here: after the app hid itself)
    var cyc = P.home && P.home.cycles ? P.home.cycles.filter(function (c) { return typeof c.teardownAfterHiddenMs === 'number'; }) : [];
    if (cyc.length) {
      var td = stats(cyc.map(function (c) { return c.teardownAfterHiddenMs; }));
      row('home', 'tuner free after Home', '<= 500 ms', 'TEARDOWN ' + td.min + '-' + td.max + ' ms after the page\'s hidden event (median ' + td.median + ', n ' + td.n + ')',
        td.max <= 500 ? 'met' : 'missed', 'the app hid itself with hide(); the Home key itself cannot be pressed by a test');
    } else row('home', 'tuner free after Home', '<= 500 ms', '-', 'not measured', P.home && P.home.skipped ? P.home.skipped : '');

    // 7. continuous use
    var soak = P.soak;
    var ia = col(R, 'appRssMB');
    if (soak && soak.samples && ia >= 0) {
      var g = growth(soak.samples, ia, { warmupMs: soak.warmupMs || 0, windowMs: soak.windowMs || 30 * 60000 });
      var want = soak.wantedMs || 4 * 3600000;
      var full = (soak.activeMs || 0) >= want * 0.98;
      // on one channel, without a change or a use of the interface: not what the target asks
      var still = soak.still === true;
      if (g) {
        var ih = col(R, 'svcHeapMB'), gh = ih >= 0 ? growth(soak.samples, ih, { warmupMs: soak.warmupMs || 0, windowMs: soak.windowMs || 30 * 60000 }) : null;
        row('soak', 'continuous use', '4 h without memory growth > 10 %',
          'app process ' + g.first + ' -> ' + g.last + ' MB (' + (g.growthPct >= 0 ? '+' : '') + g.growthPct + ' %, ' + g.min + '-' + g.max + ' MB, ' + (g.perHour >= 0 ? '+' : '') + g.perHour + ' MB/h) over ' + g.hours + ' h',
          !full || still ? 'not measured' : g.growthPct <= 10 ? 'met' : 'missed',
          (still ? 'the long run stayed on one channel, without a change or a use of the interface: not the use the target asks for; ' : '') +
          (full ? '' : 'the run ended after ' + r1((soak.activeMs || 0) / 3600000) + ' h of ' + r1(want / 3600000) + ' h; ') +
          'median of the first against the last ' + g.windowMin + ' min' + (gh ? '; service heap ' + gh.first + ' -> ' + gh.last + ' MB (' + (gh.growthPct >= 0 ? '+' : '') + gh.growthPct + ' %)' : '') +
          (soak.processes && soak.processes.length > 1 ? '; the app process changed ' + (soak.processes.length - 1) + ' time(s) during the run' : ''));
      } else row('soak', 'continuous use', '4 h without memory growth > 10 %', '-', 'not measured', 'too few memory samples');
    } else row('soak', 'continuous use', '4 h without memory growth > 10 %', '-', 'not measured');
    return rows;
  }

  var api = { stats: stats, stepWork: stepWork, seriesSummary: seriesSummary, frameSummary: frameSummary, zapSummary: zapSummary, growth: growth, noStream: noStream, awayWindows: awayWindows, overlap: overlap, STRETCH_WINDOW_MS: STRETCH_WINDOW_MS, afterSummary: afterSummary, keepSteps: keepSteps, targets: targets, r1: r1,
    TV_COLUMNS: TV_COLUMNS, tvColumns: tvColumns, packSnapshot: packSnapshot, tableIndex: tableIndex, procName: procName, processChanges: processChanges,
    stretchSummary: stretchSummary, compareStretches: compareStretches, churnFirst: churnFirst, churnSteps: churnSteps, signed: signed };
  root.FTV_Q1C = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
