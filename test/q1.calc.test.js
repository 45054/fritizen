// SPDX-License-Identifier: GPL-3.0-or-later
// The figures of the Q1 run (dev/q1/calc.js): statistics, key series, zap summary, memory
// growth, the seven targets, the long run on one channel with the part `after`, and
// the summary put together from progress lines.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Q = require('../dev/q1/calc.js');
const summary = require('../dev/q1/summary.js');

test('stats: median, nearest-rank p95, values that are not numbers left out', () => {
  assert.strictEqual(Q.stats([]), null);
  assert.strictEqual(Q.stats([null, undefined, NaN]), null);
  const a = [];
  for (let i = 1; i <= 100; i++) a.push(i);
  assert.deepStrictEqual(Q.stats(a), { n: 100, min: 1, median: 50.5, mean: 50.5, p95: 95, max: 100 });
  assert.deepStrictEqual(Q.stats([3, null, 1, 2]), { n: 3, min: 1, median: 2, mean: 2, p95: 3, max: 3 });
  // 20 values: the 95th percentile by nearest rank is the 19th
  assert.strictEqual(Q.stats(a.slice(0, 20)).p95, 19);
});

test('seriesSummary: frame work, steps over 16 ms, the 50 ms target on both frames', () => {
  const step = (h, f1, ft, r1, f2, effect) => ({ h, f1, ft, r1, f2, effect });
  const ok = [];
  for (let i = 0; i < 20; i++) ok.push(step(0.5, 8, 7.5, 10, 24.7, true));
  let s = Q.seriesSummary(ok);
  assert.strictEqual(s.steps, 20);
  assert.strictEqual(s.effective, 20);
  assert.strictEqual(s.work.max, 2.5);          // r1 - max(ft, h)
  assert.strictEqual(s.over16, 0);
  assert.strictEqual(s.noFrame, 0);
  assert.strictEqual(s.p95Le50, true);
  // one slow key handler, one slow frame, one step without frames
  s = Q.seriesSummary(ok.concat([step(20, 30, 29, 31, 46, true), step(1, 8, 7, 30, 24, false), step(1, null, null, null, null, true)]));
  assert.strictEqual(s.over16, 2);
  assert.strictEqual(s.noFrame, 1);
  assert.strictEqual(s.effective, 22);
  // two of 20 following frames late: the p95 (19th value) is over 50 ms
  const late = ok.slice(0, 18).concat([step(0.5, 8, 7.5, 10, 70, true), step(0.5, 8, 7.5, 10, 71, true)]);
  assert.strictEqual(Q.seriesSummary(late).p95Le50, false);
  // one of 20 late: met
  assert.strictEqual(Q.seriesSummary(ok.slice(0, 19).concat([step(0.5, 8, 7.5, 10, 70, true)])).p95Le50, true);
});

test('zapSummary: per kind of change, errors and second attempts apart', () => {
  const c = (n, cat, result, zapMs, extra) => Object.assign({ n, cat, result, zapMs, uiMs: zapMs === null ? null : zapMs + 5, channel: { name: 'C' + n } }, extra || {});
  const s = Q.zapSummary([
    c(1, 'other', 'playing', 1400), c(2, 'other', 'playing', 1600), c(3, 'other', 'playing', 5200, { retries: 1 }),
    c(4, 'same', 'playing', 900), c(5, 'same', 'error', null, { error: { code: 'NO_DATA', detail: 'nothing' } }), c(6, 'radio', 'playing', 4100)
  ]);
  assert.strictEqual(s.changes, 6);
  assert.strictEqual(s.playing, 5);
  assert.deepStrictEqual(s.results, { playing: 5, error: 1 });
  assert.strictEqual(s.cats.other.zapMs.n, 3);
  assert.strictEqual(s.cats.other.zapMs.median, 1600);
  assert.strictEqual(s.cats.other.zapMsWithoutRetries.n, 2);
  assert.strictEqual(s.cats.other.zapMsWithoutRetries.median, 1500);
  assert.strictEqual(s.cats.same.changes, 2);
  assert.strictEqual(s.cats.same.playing, 1);
  assert.strictEqual(s.cats.same.uiMs.median, 905);
  assert.deepStrictEqual(s.errors, [[5, 'C5', 'NO_DATA', 'nothing']]);
  assert.deepStrictEqual(s.retried, [[3, 'C3', 1, 'playing', 5200]]);
});

function soakRows(hours, at) {
  const rows = [];
  for (let m = 0; m <= hours * 60; m++) rows.push([m * 60000, at(m / 60)]);
  return rows;
}

test('growth: the median of the first window against the last, warm-up left out, slope per hour', () => {
  assert.strictEqual(Q.growth([], 1, {}), null);
  const flat = Q.growth(soakRows(4, () => 100), 1, { warmupMs: 300000, windowMs: 1800000 });
  assert.strictEqual(flat.growthPct, 0);
  assert.strictEqual(flat.perHour, 0);
  assert.strictEqual(flat.hours, 3.9);
  // 100 MB growing by 5 MB an hour: first window (5-35 min) median 101.7, last (210-240) 118.8
  const up = Q.growth(soakRows(4, (h) => 100 + 5 * h), 1, { warmupMs: 300000, windowMs: 1800000 });
  assert.strictEqual(up.perHour, 5);
  assert.ok(up.growthPct > 16 && up.growthPct < 18, String(up.growthPct));
  // a jump in the warm-up does not count
  const warm = Q.growth(soakRows(4, (h) => (h < 0.05 ? 60 : 100)), 1, { warmupMs: 300000, windowMs: 1800000 });
  assert.strictEqual(warm.growthPct, 0);
  assert.strictEqual(warm.min, 100);
  // a single spike does not move the medians
  const spike = Q.growth(soakRows(4, (h) => (Math.abs(h - 3.8) < 0.001 ? 140 : 100)), 1, { warmupMs: 300000, windowMs: 1800000 });
  assert.strictEqual(spike.growthPct, 0);
  assert.strictEqual(spike.max, 140);
  // a short run: the windows are a quarter of the span
  const short = Q.growth(soakRows(0.5, (h) => 100 + 10 * h), 1, { warmupMs: 0, windowMs: 1800000 });
  assert.strictEqual(short.windowMin, 7.5);
  // rows without a value are left out
  assert.strictEqual(Q.growth([[0, null], [60000, 1], [120000, null], [180000, 1], [240000, 1], [300000, 1]], 1, {}).n, 4);
});

function report(over) {
  const f = (v) => ({ n: 30, min: v, median: v, mean: v, p95: v, max: v });
  const ser = (f1, f2, over16) => ({ all: { steps: 30, effective: 30, h: f(0.5), f1: f(f1), f2: f(f2), work: f(3), over16: over16 || 0, noFrame: 0, p95Le50: f1 <= 50 && f2 <= 50 } });
  const cat = (median, p95) => ({ changes: 30, playing: 30, zapMs: { n: 30, min: median - 100, median, mean: median, p95, max: p95 }, zapMsWithoutRetries: { n: 30, min: median - 100, median, mean: median, p95, max: p95 } });
  const r = {
    starts: [{ kind: 'install', playingMs: 2900 }, { kind: 'cold', playingMs: 2800 }, { kind: 'warm', playingMs: 1700 }],
    parts: {
      keys: { series: { osdShow: ser(12, 29), browse: ser(12, 30) } },
      list: { series: { listDown: ser(10, 27), listWrap: ser(10, 27), guideDown: ser(10, 27) } },
      home: { cycles: [{ teardownAfterHiddenMs: 120 }, { teardownAfterHiddenMs: 180 }] },
      zap: { summary: { cats: { same: cat(900, 1400), other: cat(1400, 2100) } }, keySeries: ser(12, 29).all },
      soak: { columns: ['tMs', 'appRssMB', 'svcHeapMB'], samples: soakRows(4, () => 100).map((x) => x.concat([9])), warmupMs: 300000, windowMs: 1800000, wantedMs: 4 * 3600000, activeMs: 4 * 3600000, processes: [[0, 1]] }
    }
  };
  return Object.assign(r, over || {});
}
const verdicts = (r) => Q.targets(r).map((t) => t.id + '=' + t.verdict).join(' ');

test('targets: seven rows, all met when every figure is inside its limit', () => {
  const t = Q.targets(report());
  assert.deepStrictEqual(t.map((x) => x.id), ['key', 'zapSame', 'zapOther', 'start', 'list', 'home', 'soak']);
  assert.ok(t.every((x) => x.verdict === 'met'), verdicts(report()));
  assert.ok(t.every((x) => x.measure && x.target && x.value));
});

test('targets: each limit decides its own row', () => {
  let r = report();
  r.parts.keys.series.osdShow.all.p95Le50 = false;
  assert.match(verdicts(r), /^key=missed zapSame=met/);
  r = report();
  r.parts.zap.summary.cats.same.zapMs.median = 1001;
  r.parts.zap.summary.cats.other.zapMs.p95 = 2201;
  assert.match(verdicts(r), /zapSame=missed zapOther=missed start=met/);
  // the start: the slowest start without a running service decides; a slow warm start alone does not
  r = report();
  r.starts[1].playingMs = 3001;
  assert.match(verdicts(r), /start=missed/);
  r = report();
  r.starts = [{ kind: 'warm', playingMs: 3500 }];
  assert.match(verdicts(r), /start=missed/);      // nothing else measured: the warm ones are judged
  r = report();
  r.parts.list.series.listDown.all.over16 = 1;
  assert.match(verdicts(r), /list=missed/);
  r = report();
  r.parts.home.cycles.push({ teardownAfterHiddenMs: 640 });
  assert.match(verdicts(r), /home=missed/);
  r = report();
  r.parts.soak.samples = soakRows(4, (h) => 100 + 4 * h).map((x) => x.concat([9]));
  assert.match(verdicts(r), /soak=missed/);
  r = report();
  r.parts.soak.samples = soakRows(4, (h) => 100 + 2 * h).map((x) => x.concat([9]));
  assert.match(verdicts(r), /soak=met/);
});

test('targets: what did not run is "not measured", a long run that was cut too', () => {
  assert.strictEqual(verdicts({}), 'key=not measured zapSame=not measured zapOther=not measured start=not measured list=not measured home=not measured soak=not measured');
  const r = report();
  r.parts.soak.activeMs = 3.5 * 3600000;
  r.parts.soak.samples = soakRows(3.5, () => 100).map((x) => x.concat([9]));
  const soak = Q.targets(r).find((t) => t.id === 'soak');
  assert.strictEqual(soak.verdict, 'not measured');
  assert.match(soak.note, /ended after 3\.5 h of 4 h/);
  assert.match(soak.value, /100 -> 100 MB/);
  const h = report();
  h.parts.home = { cycles: [], skipped: 'hide is not available' };
  assert.strictEqual(Q.targets(h).find((t) => t.id === 'home').note, 'hide is not available');
});

test('a long run on one channel: target 7 is not judged, the copies and the part after are summed up', () => {
  const r = Object.assign(report(), { kind: 'fritizen-q1', runId: 'q1-s', finished: true, finishReason: 'all parts', wallMs: 15000000, done: ['soak', 'after'] });
  const cols = ['tMs', 'appRssMB', 'svcHeapMB', 'tvFreeMB'];
  // a sample every 20 s: the app at 200 MB, 204 MB from the copy at minute 10 on; the TV's free memory falls by 30 MB an hour
  const rows = [];
  for (let s = 0; s <= 4 * 3600; s += 20) rows.push([s * 1000, s >= 600 ? 204 : 200, 9, 500 - s / 120]);
  r.parts.soak = Object.assign(r.parts.soak, { columns: cols, samples: rows, still: true, rotation: [{ name: 'Das Erste HD' }], changes: [], uses: [],
    keeps: [[600000, 590000, 2500000, 19, 120, 200, 1], [900000, 890000, 2600000, 19, 120, 200, 2]] });
  const soak = Q.targets(r).find((t) => t.id === 'soak');
  assert.strictEqual(soak.verdict, 'not measured');
  assert.match(soak.note, /stayed on one channel/);
  assert.match(soak.value, /204 -> 204 MB/);      // the first window is minutes 5 to 35

  const ks = Q.keepSteps(r.parts.soak);
  assert.strictEqual(ks.n, 2);
  // the last sample before the copy against the highest in the minute after it
  assert.deepStrictEqual(ks.steps, [[590000, 2500000, 200, 204, 4], [890000, 2600000, 204, 204, 0]]);
  assert.strictEqual(ks.stepMB.max, 4);
  assert.strictEqual(Q.keepSteps({ samples: rows, columns: cols }), null);

  const stage = (kind, app, free) => ({ asked: kind, kind, awayMs: 9000, done: true, samples: [0, 20, 40, 60, 80, 100, 120, 140, 160, 181].map((s) => [s * 1000, app, 9, free]) });
  r.parts.after = { columns: cols, stayMs: 180000, kinds: ['warm', 'cold'], stages: [stage('warm', 190, 420), stage('cold', 188, 499)], end: { row: [0, 204, 9, 380] } };
  const a = Q.afterSummary(r.parts.soak, r.parts.after);
  assert.deepStrictEqual(a.rows.map((x) => [x.what, x.kind, x.n, x.appRssMB]), [
    ['long run, first minutes', null, 10, 200], ['long run, last minutes', null, 10, 204], ['start 1 after the end', 'warm', 9, 190], ['start 2 after the end', 'cold', 9, 188]]);
  // the long run began with 500 MB free (the median of its first three minutes: 499.3)
  assert.deepStrictEqual(a.tvFreeBackMB, { warm: -79.3, cold: -0.3 });
  assert.strictEqual(a.rows[2].svcProcRssMB, null);
  assert.strictEqual(Q.afterSummary(null, r.parts.after).rows.length, 2);
  assert.deepStrictEqual(Q.afterSummary(null, r.parts.after).tvFreeBackMB, {});
  assert.strictEqual(Q.afterSummary(r.parts.soak, null), null);

  const text = summary.lines(r).join('\n');
  assert.match(text, /soak on one channel \(Das Erste HD, no change, no use of the interface\)/);
  assert.match(text, /copies of the programme data written: 2 \(2550 kB in the median\)/);
  assert.match(text, /after: what the TV gets back when the app ends: 2 of 2 starts/);
  assert.match(text, /after the warm start -79\.3 MB, after the cold start -0\.3 MB/);

  // from the progress lines alone
  const lines = [
    { t: 300000, runId: 'q1-s', say: 'soak 5 min', data: { soakSamples: rows.slice(0, 15), columns: cols, activeMs: 280000, keeps: [], still: true } },
    { t: 900000, runId: 'q1-s', say: 'soak 15 min', data: { soakSamples: rows.slice(15, 45), columns: cols, activeMs: 880000, keeps: r.parts.soak.keeps.slice(0, 1), still: true } },
    { t: 15000000, runId: 'q1-s', say: 'Teil after fertig', data: { part: 'after', result: r.parts.after } }
  ].map((l) => JSON.stringify(l)).join('\n');
  const p = summary.fromProgress(lines);
  assert.strictEqual(p.parts.soak.still, true);
  assert.strictEqual(p.parts.soak.keeps.length, 1);
  assert.strictEqual(p.parts.after.stages.length, 2);
  assert.match(summary.lines(p).join('\n'), /after: what the TV gets back/);
});

test('summary: prints a report, and puts one together from progress lines', () => {
  const r = Object.assign(report(), { kind: 'fritizen-q1', runId: 'q1-x', finished: true, finishReason: 'all parts', wallMs: 15600000, done: ['keys', 'list', 'home', 'zap', 'soak'] });
  const text = summary.lines(r).join('\n');
  assert.match(text, /key -> infobar visible\s+<= 50 ms \(p95\)\s+met/);
  assert.match(text, /continuous use\s+4 h without memory growth > 10 %\s+met/);
  const lines = [
    { t: 100, runId: 'q1-x', say: 'Q1 gestartet', data: { build: { commit: 'abc', builtAt: 'now' } } },
    { t: 4000, runId: 'q1-x', say: 'Start 1', data: { start: { kind: 'install', load: 0, playingMs: 2900, result: 'playing', scriptsEndMs: 500 } } },
    { t: 9000, runId: 'q1-x', say: 'Teil keys fertig', data: { part: 'keys', result: r.parts.keys } },
    { t: 300000, runId: 'q1-x', say: 'soak 5 min', data: { soakSamples: r.parts.soak.samples.slice(0, 120), columns: r.parts.soak.columns, activeMs: 119 * 60000 } },
    { t: 600000, runId: 'q1-x', say: 'soak 10 min', data: { soakSamples: r.parts.soak.samples.slice(120, 200), columns: r.parts.soak.columns, activeMs: 199 * 60000 } }
  ].map((l) => JSON.stringify(l)).join('\n') + '\n{broken\n';
  const p = summary.fromProgress(lines);
  assert.strictEqual(p.fromProgress, true);
  assert.strictEqual(p.finished, false);
  assert.strictEqual(p.starts.length, 1);
  assert.deepStrictEqual(p.done, ['keys']);
  assert.strictEqual(p.parts.soak.samples.length, 200);
  assert.strictEqual(p.parts.soak.activeMs, 199 * 60000);
  const t = Q.targets(p);
  assert.strictEqual(t.find((x) => x.id === 'key').verdict, 'met');
  assert.strictEqual(t.find((x) => x.id === 'soak').verdict, 'not measured');
  assert.match(t.find((x) => x.id === 'soak').value, /100 -> 100 MB/);
  assert.match(summary.lines(p).join('\n'), /NOT finished/);
});

// ---- the memory of the whole TV

const KB = (mb) => mb * 1e6 / 1024;
const MEM = { freemem: 111e6, meminfo: { MemFree: KB(100), MemAvailable: KB(300), Cached: KB(210), Buffers: KB(10), Shmem: KB(40), 'Active(anon)': KB(500), 'Inactive(anon)': KB(50), Slab: KB(90), SwapTotal: KB(700), SwapFree: KB(680), AnonPages: KB(510), KernelStack: KB(8), PageTables: KB(12) },
  swaps: [{ name: '/dev/zram0', sizeKB: KB(700), usedKB: KB(20) }], zram: [{ name: 'zram0', used: 8e6 }] };
const page = (mb) => Math.round(mb * 1e6 / 4096);

test('tvColumns: the kernel\'s figures in MB, null where they could not be read', () => {
  const row = (list, mem) => { const v = Q.tvColumns(list, mem), o = {}; Q.TV_COLUMNS.forEach((n, i) => { o[n] = v[i]; }); return o; };
  assert.deepStrictEqual(row([{ rss: page(10) }, { rss: page(20) }], MEM), { procSumMB: 30, procCount: 2, memFreeMB: 100, memAvailMB: 300, cacheMB: 220, shmemMB: 40, anonMB: 550, slabMB: 90, swapUsedMB: 20, zramMB: 8, anonPagesMB: 510, kernelMB: 20 });
  // no /proc/meminfo: MemFree from os.freemem(), the swap from /proc/swaps
  const some = row(null, { freemem: 111e6, meminfo: null, swaps: MEM.swaps, zram: null });
  assert.strictEqual(some.memFreeMB, 111);
  assert.strictEqual(some.swapUsedMB, 20);
  assert.deepStrictEqual(['procSumMB', 'procCount', 'memAvailMB', 'cacheMB', 'shmemMB', 'anonMB', 'slabMB', 'zramMB', 'anonPagesMB', 'kernelMB'].map((k) => some[k]), new Array(10).fill(null));
  assert.ok(Q.tvColumns(null, null).every((v) => v === null));
});

test('packSnapshot and processChanges: names once, small processes as one sum, who gained, lost, came and went', () => {
  const table = [];
  const P = (pid, comm, mb, swap, ticks) => ({ pid, comm, utime: ticks || 0, stime: 0, rss: page(mb), start: pid, swapKB: swap === undefined ? null : KB(swap), cmd: pid === 1 ? '/usr/bin/a-process-with-a-long-name --x' : null });
  const s0 = Q.packSnapshot([P(1, 'a-process-with-', 50, 0, 100), P(2, 'b', 20), P(3, 'tiny', 0.5), P(4, 'swapped', 0.2, 30), P(9, 'gone', 5)], table, 0, 60);
  assert.deepStrictEqual(table.map((r) => r[0]), [1, 2, 4, 9]);
  assert.deepStrictEqual([s0.t, s0.w, s0.n, s0.rn, s0.rest, s0.sum], [0, 60, 5, 1, 5, 757]);
  assert.deepStrictEqual(s0.p, [0, 500, 0, 0, 1, 200, 0, -1, 2, 2, 0, 300, 3, 50, 0, -1]);
  // b falls under 1 MB and stays in the list; the pid 9 is another process now
  const s1 = Q.packSnapshot([P(1, 'a-process-with-', 55, 1, 3700), P(2, 'b', 0.6), P(3, 'tiny', 0.5), Object.assign(P(9, 'new', 7), { start: 77 })], table, 1800000, 1860);
  const s2 = Q.packSnapshot([P(1, 'a-process-with-', 60, 2, 7300), P(2, 'b', 0.6), P(3, 'tiny', 0.5), Object.assign(P(9, 'new', 8), { start: 77 })], table, 3600000, 3660);
  assert.strictEqual(table.length, 5);
  const c = Q.processChanges([s0, s1, s2], table);
  assert.strictEqual(c.ms, 3600000);
  const by = {};
  c.list.forEach((x) => { by[x.name] = x; });
  const a = by['a-process-with-a-long-name'];
  assert.deepStrictEqual([a.first, a.last, a.change, a.min, a.max, a.perHour, a.cpuPct, a.swapFirst, a.swapLast, a.appeared, a.gone], [50, 60, 10, 50, 60, 10, 2, 0, 2, false, false]);
  assert.strictEqual(c.list[0], a);
  assert.strictEqual(by.b.change, -19.4);
  assert.strictEqual(by.b.swapLast, null);
  assert.deepStrictEqual([by.swapped.gone, by.gone.gone, by.new.appeared, by.new.change], [true, true, true, 1]);
  assert.strictEqual(Q.processChanges([s0], table), null);
});

// a stretch of an hour, a sample a minute; f: { column: value at minute m }
function stretch(f, extra) {
  const names = ['tMs', 'appRssMB', 'tvFreeMB'].concat(Q.TV_COLUMNS), rows = [];
  for (let m = 0; m <= 60; m++) rows.push(names.map((n) => (n === 'tMs' ? m * 60000 : f[n] ? f[n](m) : null)));
  return Object.assign({ columns: names, samples: rows, snaps: [], keeps: [], warmupMs: 0, windowMs: 1800000, activeMs: 3600000 }, extra);
}

test('stretchSummary: where the free memory went, and what is not accounted for', () => {
  const P = stretch({ appRssMB: () => 200, tvFreeMB: (m) => 400 - m, memFreeMB: (m) => 401 - m, memAvailMB: (m) => 700 - m, cacheMB: (m) => 300 + m * 0.4, shmemMB: (m) => 40 + m * 0.2, anonPagesMB: (m) => 500 + m * 0.3, procSumMB: (m) => 900 + m * 0.5, slabMB: () => 90, kernelMB: () => 20, zramMB: () => 8, swapUsedMB: (m) => 20 + m * 0.1 });
  const s = Q.stretchSummary(P, []);
  assert.strictEqual(s.columns.tvFreeMB.perHour, -60);
  assert.strictEqual(s.free.is, 'memFreeMB');
  // the windows are the first and the last ten minutes, so their medians lie 50 minutes apart
  const b = s.balance[0];
  assert.strictEqual(b.of, 'tvFreeMB');
  assert.strictEqual(b.lostMB, 50);
  const of = {};
  b.items.forEach((i) => { of[i.what] = i.mb; });
  assert.deepStrictEqual(of, { processes: 15, cache: 10, shmem: 10, slab: 0, 'kernel stacks and page tables': 0, 'swap/zram': 0 });
  assert.strictEqual(b.notAccountedMB, 15);
  assert.deepStrictEqual(b.unknown, []);
  // a TV whose figure takes the cache for free: the cache is named, not counted
  const avail = stretch({ appRssMB: () => 200, tvFreeMB: (m) => 700 - m, memFreeMB: (m) => 401 - m, memAvailMB: (m) => 701 - m, cacheMB: (m) => 300 + m, shmemMB: () => 40, anonPagesMB: () => 500 });
  const c = Q.stretchSummary(avail, []);
  assert.strictEqual(c.free.is, 'memAvailMB');
  assert.strictEqual(c.balance[0].items.find((i) => i.what === 'cache').counted, false);
  assert.strictEqual(c.balance[0].notAccountedMB, 50);
  assert.strictEqual(c.balance[1].of, 'memFreeMB');
  assert.strictEqual(c.balance[1].notAccountedMB, 0);
});

test('stretchSummary and compareStretches: nothing readable is said, never printed as zero', () => {
  const some = { appRssMB: () => 200, tvFreeMB: (m) => 400 - m, procSumMB: (m) => 900 + m * 0.4, procCount: () => 150 };
  const s = Q.stretchSummary(stretch(some), []);
  assert.strictEqual(s.columns.cacheMB, null);
  assert.ok(s.unread.includes('zramMB') && !s.unread.includes('procSumMB'));
  assert.strictEqual(s.balance.length, 1);
  assert.deepStrictEqual(s.balance[0].unknown, ['cache', 'shmem', 'slab', 'kernel stacks and page tables', 'swap/zram']);
  assert.strictEqual(s.balance[0].notAccountedMB, 30);
  assert.strictEqual(s.processes, null);
  const r = Object.assign(report(), { kind: 'fritizen-q1', runId: 'q1-m', finished: true, finishReason: 'all parts', done: ['idle', 'soak', 'rest'], procs: [], readable: { meminfo: 'EACCES: permission denied', swaps: 'ok', status: { asked: 60, ok: 0, error: 'EACCES' } } });
  r.parts = { idle: stretch(Object.assign({}, some, { tvFreeMB: () => 400 })), soak: stretch(some), rest: stretch(some) };
  const c = Q.compareStretches(r.parts, []);
  assert.deepStrictEqual(c.columns.find((x) => x.name === 'tvFreeMB').perHour, { idle: 0, soak: -60, rest: -60 });
  assert.deepStrictEqual(c.columns.find((x) => x.name === 'slabMB').perHour, { idle: null, soak: null, rest: null });
  const text = summary.lines(r).join('\n');
  assert.match(text, /not readable: meminfo \(EACCES: permission denied\); \/proc\/<pid>\/status \(EACCES\)/);
  assert.match(text, /Slab\s+-\s+-\s+-/);
  assert.match(text, /of the 50 MB the TV's free memory lost: processes \+20 \[the sum of their resident memory, shared pages counted several times\], cache not readable/);
  assert.match(text, /processes: fewer than two snapshots/);
  // a report from before these columns has none of it
  assert.strictEqual(Q.compareStretches(report().parts, []), null);
});

// The app's rule for copies (js/engine.worker.js): made when a reading of the tables ends (11 s after
// the tune) and the last copy is 300 s old, or by a timer when it gets that old
function copiesOf(tunes, endMs) {
  const out = [];
  let kept = null, timer = null, dirty = false;
  const ev = tunes.map((t) => t + 13000);
  for (let t = Math.min.apply(null, tunes); t <= endMs; t += 1000) {
    if (timer !== null && t >= timer) { timer = null; dirty = false; kept = t; out.push(t); }
    if (ev.some((e) => e > t - 1000 && e <= t)) {
      dirty = true;
      if (timer === null) { const at = kept === null ? t : kept + 300000; if (at <= t) { dirty = false; kept = t; out.push(t); } else timer = at; }
    }
  }
  void dirty;
  return out;
}

test('churnFirst: with a change every 200 s two of three changes get a copy, 20 s and 120 s after them', () => {
  // the last tune before the part: 7 s before it, 25 s before it, or an hour ago
  for (const before of [-7000, -25000, -3600000]) {
    const early = copiesOf([before], 60000).filter((t) => t <= 60000);
    const last = early.length ? early[early.length - 1] : null;
    const first = Q.churnFirst(60000, last, 200000, 300000);
    assert.ok(first >= 60000 && first < 160000, String(first));
    const tunes = [];
    for (let k = 0; first + k * 200000 + 150000 <= 2700000; k++) tunes.push(first + k * 200000);
    assert.ok(tunes.length >= 13);
    const copies = copiesOf([before].concat(tunes), 2700000);
    const after = tunes.map((t) => { const c = copies.find((x) => x >= t && x < t + 200000); return c === undefined ? null : Math.round((c - t) / 1000); });
    const n = (f) => after.filter(f).length;
    assert.ok(n((x) => x === null) >= 4 && n((x) => x !== null && x >= 10 && x <= 25) >= 4 && n((x) => x >= 110 && x <= 125) >= 4, JSON.stringify(after));
    assert.strictEqual(n((x) => x !== null && !(x >= 10 && x <= 25) && !(x >= 110 && x <= 125)), 0, JSON.stringify(after));
  }
  assert.strictEqual(Q.churnFirst(60000, null, 200000, 300000), 60000);
});

test('churnSteps: the app before a change against before the next one, with and without a copy', () => {
  const cols = ['tMs', 'appRssMB', 'tvFreeMB'], rows = [], changes = [], keeps = [];
  for (let k = 0; k < 6; k++) { changes.push([100000 + k * 200000, k % 2 ? 'A' : 'B', 'playing', 2000, 'other', 0, null]); }
  keeps.push([325000, 320000, 2e6], [625000, 620000, 2e6]);      // 20 s after the 2nd change, 120 s after the 3rd
  // 1 MB per change, 5 MB per copy
  for (let t = 0; t <= 1300000; t += 10000) rows.push([t, 200 + changes.filter((c) => c[0] < t).length + 5 * keeps.filter((x) => x[1] < t).length, 400]);
  const P = { columns: cols, samples: rows, changes, keeps, changeMs: 200000, activeMs: 1300000 };
  const c = Q.churnSteps(P);
  assert.strictEqual(c.windowMs, 40000);
  assert.deepStrictEqual(c.steps.map((s) => s.step), [1, 6, 6, 1, 1, 1]);
  assert.deepStrictEqual([c.copy.n, c.copy.stepMB.median, c.none.n, c.none.stepMB.median, c.leftOut], [2, 6, 4, 1, 0]);
  assert.deepStrictEqual([c.moment.afterMs, c.moment.copy.median, c.moment.copy.n, c.moment.none.median, c.moment.none.n], [120000, 5, 1, 0, 4]);
  // a change that did not play, and one cut by the end, are left out
  changes[0][2] = 'error';
  P.activeMs = 1200000;
  assert.strictEqual(Q.churnSteps(P).leftOut, 2);
  assert.strictEqual(Q.churnSteps({ columns: cols, samples: [] }), null);
});

test('summary: the stretches from progress lines, a line sent twice, one that began again, a report filled up', () => {
  const P = stretch({ appRssMB: () => 200, tvFreeMB: (m) => 400 - m, procSumMB: () => 900 });
  const snap = (t) => ({ t, w: t / 1000, n: 1, sum: 500 + t / 1000, rn: 0, rest: 0, p: [0, 500 + t / 1000, 0, -1] });
  const l = (began, from, to, snaps) => JSON.stringify({ t: to * 60000, runId: 'q1-l', say: 'idle', data: { stretch: 'idle', began, columns: P.columns, samples: P.samples.slice(from, to), snaps, procs: { from: 0, rows: [[7, 'keeper', null, 0, 1]] }, activeMs: to * 60000, warmupMs: 0, keeps: [], ends: [] } });
  const p = summary.fromProgress([l('a', 0, 20, [snap(0)]), l('b', 0, 10, [snap(0), snap(300000)]), l('b', 0, 20, [snap(0), snap(300000), snap(600000)]), l('b', 20, 61, [snap(3600000)])].join('\n'));
  assert.strictEqual(p.parts.idle.samples.length, 61);
  assert.deepStrictEqual(p.parts.idle.snaps.map((s) => s.t), [0, 300000, 600000, 3600000]);
  assert.match(summary.lines(p).join('\n'), /keeper \(7\)/);
  const r = { runId: 'q1-l', parts: { idle: Object.assign({}, P, { snaps: [snap(3600000)], dropped: 3 }) } };
  assert.match(summary.lines(Object.assign({ kind: 'fritizen-q1', errors: [] }, r)).join('\n'), /NOT ALL IS IN THIS REPORT: the saved state had no room for 3 snapshots and 0 samples of idle; .*--fill/);
  assert.strictEqual(summary.fill(r, p).parts.idle.snaps.length, 4);
});

test('a stream that was away: the time by the samples, the windows it falls into, the lines of the summary', () => {
  const cols = ['tMs', 'appRssMB', 'phase'], rows = [];
  // 60 minutes, a sample a minute; nothing plays from minute 2 to 12 and from 50 on
  for (let m = 0; m <= 60; m++) rows.push([m * 60000, 200, (m >= 2 && m < 12) || m >= 50 ? 'error' : 'playing']);
  assert.deepStrictEqual(Q.noStream(cols, rows), { ms: 20 * 60000, spans: [[120000, 720000], [3000000, 3600000]] });
  assert.strictEqual(Q.noStream(['tMs', 'appRssMB'], rows), null);
  const P = { columns: cols, samples: rows, warmupMs: 300000, windowMs: 600000 };
  const a = Q.awayWindows(P, P);
  // after the warm-up: minutes 5 to 12 and 50 to 60, of 55
  assert.deepStrictEqual(a, { ms: 17 * 60000, spanMs: 55 * 60000, first: { from: 300000, to: 900000, ms: 7 * 60000 }, last: { from: 3000000, to: 3600000, ms: 10 * 60000 } });
  // the same windows as growth(): its medians change when the rows of those windows do
  assert.strictEqual(Q.growth(rows, 1, P).windowMin, 10);
  const well = rows.map((r) => [r[0], r[1], 'playing']);
  assert.strictEqual(Q.awayWindows(Object.assign({}, P, { samples: well }), P), null);
  const r = Object.assign(report(), { kind: 'fritizen-q1', runId: 'q1-w', finished: true, finishReason: 'all parts', done: ['soak'] });
  const soak = Object.assign({ activeMs: 3600000, wantedMs: 3600000, changes: [], uses: [], still: true, events: [[125000, 'message: NO_DATA Kein Empfang']] }, P);
  r.parts.soak = Object.assign({}, soak, { messages: 2, away: [[121000, 718000, 'NO_DATA', 'retry'], [2990000, 3600000, 'NO_DATA', null]], retries: [{ t: 141000, code: 'NO_DATA', waitedMs: 20100, result: 'playing', error: null, tookMs: 1900, zapMs: 1700 }],
    errors: [{ t: 121000, code: 'NO_DATA', detail: 'AVPlay stream: stream completed', tune: { ranMs: 119000, phase: 'playing', player: 'stream: stream completed', playerMs: 601, stalls: [], holds: 1, holdMs: 400, kbps: 11800, rtpLoss: 57, ccErrors: 3 } }] });
  let text = summary.lines(r).join('\n');
  assert.match(text, /NO PLAYING STREAM for 20 min of 60 min by the samples \(at 2-12 min, 50-60 min\)/);
  assert.match(text, /2-12 min NO_DATA, back by a retry of the driver after 10 min; 49\.8-60 min NO_DATA, not back within 10\.2 min/);
  assert.match(text, /2\.4 min: NO_DATA, chosen again after 20 s: playing after 1\.9 s/);
  assert.match(text, /WARNING: no stream played for 17 min of the 55 min these figures cover: 7 min of the first window \(5-15 min\), 10 min of the last window \(50-60 min\)/);
  assert.match(text, /2 min: NO_DATA "AVPlay stream: stream completed"; the picture had run for 2 min; AVPlay "stream: stream completed" 601 ms before; no stall; last stats 11800 kbit\/s, RTP loss 57, CC errors 3, holds 1 \(400 ms\)/);
  // a report without the driver's notes still has the time from its samples
  r.parts.soak = soak;
  assert.match(summary.lines(r).join('\n'), /NO PLAYING STREAM for 20 min/);
  r.parts.soak = Object.assign({}, soak, { samples: well });
  text = summary.lines(r).join('\n');
  assert.match(text, /the stream: playing in each of the 61 samples/);
  assert.doesNotMatch(text, /WARNING/);
  // from the lines alone
  const p = summary.fromProgress(JSON.stringify({ t: 1, runId: 'q1-w', data: { soakSamples: rows, columns: cols, activeMs: 1, events: soak.events, messages: 1, retries: [], away: [[121000, null, 'NO_DATA', null]] } }));
  assert.deepStrictEqual([p.parts.soak.events, p.parts.soak.messages, p.parts.soak.away.length], [soak.events, 1, 1]);
});
