#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Prints the result of a Q1 run (dev/q1/q1.js, kind fritizen-q1): the seven targets
// (docs/measurements.md §2) and what was measured for each, then the figures behind them.
//   node dev/q1/summary.js <report.json> [--part stations|keys|list|home|zap|teletext|idle|soak|rest|churn|after|starts]
//                                        [--csv idle|soak|rest|churn]
//   node dev/q1/summary.js --progress <name>.progress.jsonl
//   node dev/q1/summary.js <report.json> --fill <name>.progress.jsonl
//   node dev/q1/summary.js --fill <name>.progress.jsonl
// --fill: the snapshots and samples a report lacks (it says so) from its progress lines; without
// a report the same as --progress.
// --part prints that part's record in full (JSON); --csv <part> prints that part's
// memory samples as CSV. --progress: a run that never sent its report (the TV switched off, the app closed): what
// the progress lines hold is put together as far as it goes (the starts, the parts that
// finished, the memory samples of the long run) and printed the same way.
// What the fields mean: dev/q1/RUN.md. Also require()d by dev/q1/desktop.js.
'use strict';
const fs = require('node:fs');
const Q = require('./calc.js');

function pad(v, n) { const s = v === null || v === undefined ? '-' : String(v); return s.length >= n ? s + ' ' : s + ' '.repeat(n - s.length); }
function st(x, unit) { return x ? x.median + ' / ' + x.p95 + ' / ' + x.max + (unit || '') + ' (n ' + x.n + ')' : '-'; }

function head(r) {
  return 'run ' + r.runId + ', build ' + (r.build ? r.build.commit + ' ' + r.build.builtAt : '-') + ', ' + (r.finished ? 'finished (' + r.finishReason + ')' : 'NOT finished') +
    ', ' + Math.round((r.wallMs || 0) / 60000) + ' min' + (r.error ? ', error: ' + r.error : '') + ', starts ' + (r.starts || []).length + ', parts done ' + JSON.stringify(r.done || []) +
    (r.interrupted && r.interrupted.length ? ', interrupted ' + r.interrupted.length + 'x' : '') + (r.fromProgress ? ' [put together from progress lines]' : '');
}

function seriesLine(name, s) {
  const a = s && s.all;
  if (!a) return '  ' + pad(name, 11) + '-';
  return '  ' + pad(name, 11) + pad(a.steps + ' (' + a.effective + ')', 10) + pad(st(a.h), 28) + pad(st(a.f1), 30) + pad(st(a.f2), 30) + pad(st(a.work), 28) + pad(a.over16, 8) + (s.longTaskCount ? s.longTaskCount + ' (max ' + s.longTaskMax + ' ms)' : '0');
}

const PART_TEXT = { idle: 'no stream', soak: 'stream', rest: 'no stream', churn: 'stream, changes' };
const COLUMN_TEXT = {
  tvFreeMB: 'the TV\'s free memory', appRssMB: 'app process', procSumMB: 'all processes, added up', memFreeMB: 'MemFree', memAvailMB: 'MemAvailable', cacheMB: 'cache (Cached+Buffers)', shmemMB: 'Shmem',
  anonMB: 'anonymous (active+inactive)', anonPagesMB: 'AnonPages', slabMB: 'Slab', kernelMB: 'kernel stacks, page tables', swapUsedMB: 'swap used', zramMB: 'zram takes', svcHeapMB: 'service, V8 heap', jsHeapMB: 'page, JS heap'
};
const v = (x) => (x === null || x === undefined ? '-' : x);

// ---- parts that should have a playing stream: was it there

function span(ms) { return ms < 60000 ? Math.round(ms / 1000) + ' s' : Q.r1(ms / 60000) + ' min'; }
function minutes(from, to) { return Q.r1(from / 60000) + '-' + Q.r1(to / 60000) + ' min'; }
const BACK = { self: 'came back by itself', retry: 'back by a retry of the driver', change: 'back with the planned change' };
// the time without a playing channel, the messages, the retries
function streamLines(P, indent) {
  const n = Q.noStream(P.columns, P.samples), out = [], total = P.samples && P.samples.length ? P.samples[P.samples.length - 1][0] : 0;
  const more = (list) => (list.length > 12 ? ', and ' + (list.length - 12) + ' more' : '');
  if (n) {
    out.push(n.spans.length ? 'NO PLAYING STREAM for ' + span(n.ms) + ' of ' + span(total) + ' by the samples (at ' + n.spans.slice(0, 12).map((s) => minutes(s[0], s[1])).join(', ') + more(n.spans) + ')'
      : 'the stream: playing in each of the ' + P.samples.length + ' samples');
  }
  const away = P.away || [], R = P.retries || [];
  if (P.startedWithout) out.push('the part began without a picture: ' + (P.startedWithout.error ? P.startedWithout.error.code : P.startedWithout.result));
  if (away.length) out.push('by the driver\'s own look, about once a second: ' + away.slice(0, 12).map((a) => minutes(a[0], a[1] === null ? total : a[1]) + ' ' + a[2] + ', ' + (BACK[a[3]] || 'not back') + ' after ' + span((a[1] === null ? total : a[1]) - a[0])).join('; ').replace(/not back after/g, 'not back within') + more(away));
  if (P.messages || R.length) out.push('messages of the app: ' + (P.messages || 0) + '; retries of the driver: ' + R.length + ', ' + R.filter((x) => x.result === 'playing').length + ' of them with a picture');
  for (const x of R.slice(0, 20)) out.push('  ' + Q.r1(x.t / 60000) + ' min: ' + x.code + ', chosen again after ' + Math.round(x.waitedMs / 1000) + ' s: ' + x.result + (x.error ? ' ' + x.error : '') + (x.tookMs === null ? '' : ' after ' + Q.r1(x.tookMs / 1000) + ' s'));
  if (R.length > 20) out.push('  and ' + (R.length - 20) + ' more');
  return out.map((l) => indent + l).concat(errorLines(P, indent));
}
// the engine's own words for each error message
function errorLines(P, indent) {
  const E = P.errors || [], out = [];
  if (E.length) out.push('the engine\'s error messages in its own words' + (E.length === 50 ? ' (the first 50)' : '') + ':');
  for (const e of E) {
    const t = e.tune, k = [];
    if (t && !t.error) {
      k.push(t.ranMs === null ? 'no picture before it' : 'the picture had run for ' + span(t.ranMs));
      k.push(t.player ? 'AVPlay "' + t.player + '" ' + t.playerMs + ' ms before' : 'nothing from AVPlay');
      k.push(t.stalls.length ? 'stalls ' + t.stalls.join(', ') : 'no stall');
      if (t.kbps !== null) k.push('last stats ' + t.kbps + ' kbit/s, RTP loss ' + t.rtpLoss + ', CC errors ' + t.ccErrors + ', holds ' + t.holds + ' (' + t.holdMs + ' ms)');
    }
    out.push('  ' + Q.r1(e.t / 60000) + ' min: ' + e.code + ' "' + e.detail + '"' + (k.length ? '; ' + k.join('; ') : ''));
  }
  return out.map((l) => indent + l);
}
// the part `stations`: a row per channel, then what the engine said where one did not play
function stationLines(p) {
  const rows = p.rows || [], played = (x) => x.result === 'playing' && x.end && x.end.playing;
  const out = ['', 'stations' + (p.error ? ': ' + p.error : p.skipped ? ': skipped, ' + p.skipped : '') + ': ' + rows.length + ' channels by name, ' + rows.filter(played).length + ' played to the end of their ' + Math.round((p.stayMs || 0) / 1000) + ' s' +
    (p.back ? '; then ' + p.back.channel + ': ' + p.back.result + (p.back.error ? ' ' + p.back.error : '') : '')];
  if (!rows.length) return out;
  out.push('  ' + pad('channel', 26) + pad('kind', 7) + pad('result', 28) + pad('playing ms', 12) + pad('retries', 9) + pad('at the end', 28) + pad('kbit/s', 8) + pad('loss', 7) + pad('holds', 7) + 'audio (pid type codec -> sent as)');
  for (const x of rows) {
    const e = x.end || {}, w = x.words || {};
    if (!x.channel) { out.push('  ' + pad(x.asked, 26) + 'NOT FOUND in the channel list' + ((x.similar || []).length ? '; similar: ' + x.similar.join(', ') : '')); continue; }
    out.push('  ' + pad(x.channel.name, 26) + pad(x.channel.kind, 7) + pad(x.result + (x.error ? ' ' + x.error.code : ''), 28) + pad(x.playingMs, 12) + pad(x.retries, 9) + pad(x.end ? e.phase + (e.message ? ' ' + e.message : '') : '-', 28) + pad(e.kbps, 8) + pad(e.rtpLoss, 7) + pad(e.holds, 7) +
      ((w.audio || []).map((a) => a[0] + ' ' + a[1] + ' ' + a[2] + (a[4] ? ' -> ' + a[4] : '')).join(', ') || '-') + (x.found > 1 ? ' (the first of ' + x.found + ' of this name)' : ''));
  }
  for (const x of rows) {
    if (!x.channel || (played(x) && !(x.errors || []).length && !x.retries)) continue;
    out.push('  ' + x.channel.name + ':');
    for (const e of x.errors || []) out.push('    after ' + e.afterMs + ' ms: ' + e.code + ' "' + e.detail + '"');
    for (const w of [x.words, x.later]) {
      if (!w || w.error) continue;
      out.push('    the service: ' + w.phase + ', latm ' + w.latm + '; AVPlay\'s tracks: ' + (w.avTracks || '-'));
      if (w.player) out.push('    AVPlay: stage ' + w.player.stage + ', prepared in ' + v(w.player.prepareMs) + ' ms, errors ' + (w.player.errors.join(' | ') || 'none') + '; last events ' + (w.player.events.join(' ') || 'none'));
      if ((w.retries || []).length) out.push('    attempts before: ' + w.retries.map((r) => r.stage + ' "' + r.error + '" ' + r.result).join('; '));
    }
    if (x.end && x.end.tunedAgain) out.push('    tuned again by the app during its time: ' + x.end.tunedAgain + ' times');
  }
  return out;
}
// next to figures that compare the first with the last window or give a slope
function awayWarning(P, o, indent) {
  const a = P.columns && P.samples ? Q.awayWindows(P, o) : null;
  if (!a) return [];
  const w = (name, x) => span(x.ms) + ' of the ' + name + ' window (' + minutes(x.from, x.to) + ')';
  return [indent + 'WARNING: no stream played for ' + span(a.ms) + ' of the ' + span(a.spanMs) + ' these figures cover: ' + w('first', a.first) + ', ' + w('last', a.last) + '; changes and slopes are not those of a playing stream throughout'];
}

// what the service could read and what it took
function readableLines(r) {
  const out = [], R = r.readable;
  if (R) {
    const ok = [], no = [];
    for (const k of Object.keys(R)) {
      const x = R[k];
      if (x === 'ok') ok.push(k);
      else if (x && typeof x === 'object') { if (x.ok) ok.push('/proc/<pid>/' + k + ' of ' + x.ok + ' of ' + x.asked + ' processes'); else no.push('/proc/<pid>/' + k + ' (' + (x.error || 'no process asked') + ')'); } else no.push(k + ' (' + x + ')');
    }
    out.push('  readable for the service: ' + (ok.join(', ') || 'nothing') + (no.length ? '; not readable: ' + no.join('; ') : ''));
  }
  if (r.readings) out.push('  what the readings took (ms, mean / longest, n): ' + Object.keys(r.readings).map((k) => k + ' ' + Q.r1(r.readings[k][1] / r.readings[k][0]) + ' / ' + r.readings[k][2] + ' (' + r.readings[k][0] + ')').join(', '));
  if (r.state) {
    out.push('  the saved state: ' + Math.round(r.state.chars / 1000) + ' thousand characters, ' + Math.round(r.state.maxChars / 1000) + ' at most, ' + r.state.saves + ' times saved, ' + r.state.maxMs + ' ms at most' +
      (r.state.lighter ? '; did not fit ' + r.state.lighter + ' times (then saved without snapshots the PC has)' : '') + (r.state.failed ? '; NOT SAVED ' + r.state.failed + ' times: ' + r.state.error : ''));
  }
  return out;
}

function balanceLine(b) {
  const what = b.of === 'tvFreeMB' ? 'the TV\'s free memory' : 'MemFree';
  return '    of the ' + b.lostMB + ' MB ' + what + ' lost: ' + b.items.map((i) => i.what + ' ' + (i.mb === null ? 'not readable' : i.counted ? Q.signed(i.mb) : '(' + Q.signed(i.mb) + ')') + (i.note ? ' [' + i.note + ']' : '')).join(', ') +
    '; not accounted ' + b.notAccountedMB + (b.unknown.length ? ' (with what is not readable: ' + b.unknown.join(', ') + ')' : '');
}
function processLine(x) {
  return '      ' + pad(x.name + ' (' + x.pid + ')', 26) + pad(x.first, 9) + pad(x.last, 9) + pad(Q.signed(x.change), 9) + pad(x.min, 9) + pad(x.max, 9) + pad(x.perHour === null ? '-' : Q.signed(x.perHour), 10) + pad(x.cpuPct, 8) +
    pad(x.swapLast === null ? '-' : x.swapFirst + ' -> ' + x.swapLast, 16) + (x.appeared ? 'appeared ' : '') + (x.gone ? 'went away' : '');
}
const PROCESS_HEAD = '      ' + pad('process (pid)', 26) + pad('first', 9) + pad('last', 9) + pad('change', 9) + pad('min', 9) + pad('max', 9) + pad('per hour', 10) + pad('CPU %', 8) + 'in the swap';
// who gained and who lost most, then who came and went
function processLines(p, count) {
  if (!p) return ['    processes: fewer than two snapshots'];
  const out = ['    processes over ' + p.snapshots + ' snapshots, added up ' + p.sum.first + ' -> ' + p.sum.last + ' MB; those that gained and lost most (MB):', PROCESS_HEAD];
  const stay = p.list.filter((x) => !x.appeared && !x.gone);
  const up = stay.filter((x) => x.change > 0).slice(0, count), down = stay.filter((x) => x.change < 0).slice(-count).reverse();
  for (const x of up.concat(down)) out.push(processLine(x));
  if (!up.length && !down.length) out.push('      none changed');
  const moved = p.list.filter((x) => x.appeared || x.gone).sort((a, b) => b.max - a.max);
  if (moved.length) {
    out.push('    came past 1 MB or ended in this stretch (' + moved.length + '), the largest:');
    for (const x of moved.slice(0, count)) out.push(processLine(x));
  }
  return out;
}
// what the kernel's own list (every key of /proc/meminfo) and its counters say between the
// first and the last look of a stretch
function endsLines(ends) {
  const a = (ends || []).find((e) => e.mem), b = (ends || []).slice().reverse().find((e) => e.mem);
  if (!a || !b || a === b) return [];
  const out = [], x = a.mem, y = b.mem;
  if (x.meminfo && y.meminfo) {
    const d = Object.keys(y.meminfo).filter((k) => typeof x.meminfo[k] === 'number' && !/^HugePages/.test(k)).map((k) => [k, Q.r1((y.meminfo[k] - x.meminfo[k]) * 1024 / 1e6)]).filter((e) => Math.abs(e[1]) >= 1).sort((p, q) => Math.abs(q[1]) - Math.abs(p[1]));
    out.push('    /proc/meminfo, first to last look (MB): ' + (d.slice(0, 14).map((e) => e[0] + ' ' + Q.signed(e[1])).join(', ') || 'nothing moved by 1 MB'));
  }
  if (x.vmstat && y.vmstat) out.push('    /proc/vmstat, counted in between: ' + (Object.keys(y.vmstat).filter((k) => y.vmstat[k] !== x.vmstat[k]).map((k) => k + ' ' + (y.vmstat[k] - x.vmstat[k])).join(', ') || 'nothing'));
  if (y.dmabuf) out.push('    dma-buf buffers: ' + (x.dmabuf ? Q.r1(x.dmabuf.bytes / 1e6) : '-') + ' -> ' + Q.r1(y.dmabuf.bytes / 1e6) + ' MB (' + y.dmabuf.buffers + ')');
  if (y.pressure) out.push('    memory pressure at the end: ' + y.pressure.split('\n').join('; '));
  return out;
}
function churnLines(P) {
  const c = Q.churnSteps(P);
  if (!c) return [];
  const g = (name, x) => '      ' + pad(name, 26) + pad(x.n, 5) + pad(range(x.stepMB), 32) + pad(range(x.peakMB), 32) + range(x.freeMB);
  const range = (x) => (x ? x.median + ' (' + x.min + ' to ' + x.max + ')' : '-');
  const out = ['    what a change added to the app process, by whether a copy of the programme data followed before the next one: ' + c.copy.n + ' with a copy, ' + c.none.n + ' without' + (c.leftOut ? ', ' + c.leftOut + ' left out (cut or not played)' : ''),
    '      (medians of the last ' + Math.round(c.windowMs / 1000) + ' s before a change and before the next one; median, min to max, MB)',
    '      ' + pad('', 26) + pad('n', 5) + pad('app process', 32) + pad('its highest sample', 32) + 'the TV\'s free memory', g('a copy followed', c.copy), g('no copy followed', c.none)];
  const n = Q.noStream(P.columns, P.samples), hit = n ? c.steps.filter((s) => Q.overlap(n.spans, s.t - c.windowMs, s.to) > 0) : [];
  if (hit.length) out.push('      WARNING: no stream played for a time around the change(s) at minute ' + hit.map((s) => Q.r1(s.t / 60000)).join(', ') + '; their steps are in the figures above');
  if (!c.copy.n || !c.none.n) out.push('      only one kind of change came up: nothing to compare');
  if (c.moment) {
    out.push('      over the moment of a copy that came apart from the change (' + Math.round(c.moment.afterMs / 1000) + ' s after it), ' + Math.round(c.windowMs / 1000) + ' s before against after: ' + range(c.moment.copy) + ' MB (n ' + (c.moment.copy ? c.moment.copy.n : 0) +
      '); at the same moment without a copy: ' + range(c.moment.none) + ' MB (n ' + (c.moment.none ? c.moment.none.n : 0) + ')');
  }
  out.push('      ' + pad('minute', 8) + pad('channel', 22) + pad('before', 9) + pad('after', 9) + pad('step', 8) + pad('highest', 9) + 'copy');
  for (const s of c.steps) out.push('      ' + pad(Q.r1(s.t / 60000), 8) + pad(s.channel, 22) + pad(s.before, 9) + pad(s.after, 9) + pad(s.step === null ? '-' : Q.signed(s.step), 8) + pad(s.peak === null ? '-' : Q.signed(s.peak), 9) + (s.copyAfterMs === null ? '-' : 'after ' + Math.round(s.copyAfterMs / 1000) + ' s'));
  return out;
}

// The memory of the whole TV over the stretches of samples (idle, soak, rest, churn): side by
// side, then each by itself. Nothing for a report without those columns.
function memoryLines(r) {
  const P = r.parts || {}, table = r.procs || [], c = Q.compareStretches(P, table);
  const cut = Object.keys(P).filter((id) => P[id] && (P[id].dropped || P[id].droppedRows));
  const lacks = cut.length ? ['', 'NOT ALL IS IN THIS REPORT: the saved state had no room for ' + cut.map((id) => (P[id].dropped || 0) + ' snapshots and ' + (P[id].droppedRows || 0) + ' samples of ' + id).join(', ') + '; the progress lines have them: --fill <name>.progress.jsonl'] : [];
  if (!c) return lacks;
  const out = lacks.concat(['', 'where the TV\'s memory goes: MB an hour, by stretch (warm-up left out; -: not readable or too few samples)']);
  out.push(...readableLines(r));
  const ids = c.parts.map((p) => p.id);
  out.push('  ' + pad('', 32) + ids.map((id) => pad(id, 17)).join(''));
  out.push('  ' + pad('', 32) + ids.map((id) => pad(PART_TEXT[id], 17)).join(''));
  out.push('  ' + pad('hours', 32) + c.parts.map((p) => pad(p.summary.hours, 17)).join(''));
  for (const row of c.columns) out.push('  ' + pad(COLUMN_TEXT[row.name] || row.name, 32) + ids.map((id) => pad(row.perHour[id] === null ? '-' : Q.signed(row.perHour[id]), 17)).join(''));
  const lost = c.parts.filter((p) => p.stream).map((p) => [p.id, Q.awayWindows(P[p.id], { warmupMs: P[p.id].warmupMs, windowMs: Q.STRETCH_WINDOW_MS })]).filter((x) => x[1]);
  if (lost.length) out.push('  WARNING: not all of the time under "stream" had one; without a playing stream: ' + lost.map((x) => x[0] + ' ' + span(x[1].ms) + ' of ' + span(x[1].spanMs)).join(', '));
  const top = c.processes.filter((x) => x.top >= 0.5).slice(0, 12);
  out.push('  processes whose resident memory moved most (MB an hour):' + (top.length ? '' : c.processes.length ? ' none by 0.5 or more' : ' no snapshots'));
  for (const x of top) out.push('  ' + pad(x.name + ' (' + x.pid + ')', 32) + ids.map((id) => pad(x.perHour[id] === undefined || x.perHour[id] === null ? '-' : Q.signed(x.perHour[id]), 17)).join(''));
  for (const p of c.parts) {
    const s = p.summary, k = P[p.id];
    out.push('  ' + p.id + ' (' + PART_TEXT[p.id] + '), ' + s.n + ' samples after the warm-up of ' + Q.r1((k.warmupMs || 0) / 60000) + ' min' + (k.error ? ', ' + k.error : '') + (k.skipped ? ', skipped: ' + k.skipped : '') +
      (k.stop ? '; the stop: TEARDOWN after ' + k.stop.teardownMs + ' ms (' + k.stop.code + ')' : '') + (k.back ? '; the channel again: ' + k.back.map((b) => b.channel + ' ' + b.result + ' ' + b.zapMs + ' ms').join(', ') : '') +
      (p.id !== 'soak' ? '; copies of the programme data: ' + (k.keeps || []).length : ''));
    if (p.stream && p.id !== 'soak') out.push(...streamLines(k, '    '));
    else if (!p.stream && k.messages) out.push('    messages of the app: ' + k.messages, ...errorLines(k, '    '));
    if (p.stream) out.push(...awayWarning(k, { warmupMs: k.warmupMs, windowMs: Q.STRETCH_WINDOW_MS }, '    '));
    if (s.free && s.free.of === 1) out.push('    the TV\'s free-memory figure is ' + s.free.offMB + ' MB away from MemFree in the median, the only figure of the kernel to compare it with');
    else if (s.free) out.push('    the TV\'s free-memory figure lies closest to ' + (s.free.is === 'free+cache' ? 'MemFree + cache' : COLUMN_TEXT[s.free.is]) + ' (' + s.free.offMB + ' MB apart in the median)');
    if (s.balance.length) out.push('    from the median of its first to that of its last ' + s.windowMin + ' min:');
    for (const b of s.balance) out.push(balanceLine(b));
    if (!s.balance.length) out.push('    no figure for the free memory');
    out.push(...endsLines(k.ends));
    out.push(...processLines(s.processes, 6));
    if (p.id === 'churn') out.push(...churnLines(k));
    if (p.id !== 'soak') for (const e of (k.events || []).slice(0, 10)) out.push('    ' + Math.round(e[0] / 60000) + ' min: ' + e[1]);
  }
  // the whole run, over the ends of the app as well
  let all = [];
  for (const id of ids) all = all.concat(P[id].snaps || []);
  if (P.after) for (const g of P.after.stages || []) all = all.concat(g.snaps || []);
  if (all.length > 1 && (ids.length > 1 || P.after)) {
    out.push('  the whole run, from the first snapshot to the last (the app ends and starts in it, so its processes come and go):');
    out.push(...processLines(Q.processChanges(all, table, 'w'), 8));
  }
  return out;
}

// The part `teletext`: a line per stretch, then what each kind has over the closed ones, and the
// reader's own figures.
function teletextLines(p) {
  const v = (x) => (x === null || x === undefined ? '-' : x), out = [''];
  out.push('teletext' + (p.error ? ': ' + p.error : p.skipped ? ': skipped, ' + p.skipped : '') + ': teletext next to the picture' + (p.channel ? ' on ' + p.channel.name : '') + (p.note ? ' (' + p.note + ')' : ''));
  out.push('  ' + pad('stretch', 16) + pad('s', 6) + pad('RTP loss', 10) + pad('cc errors', 11) + pad('pauses>100', 12) + pad('holds (ms)', 14) + pad('app CPU %', 11) + pad('service CPU % (max)', 21) + pad('TV load %', 11) + pad('long tasks (max ms)', 21) + pad('frames of the first 3 s: longest, >34', 40) + 'app MB');
  const list = p.stretches || [];
  for (const s of list) {
    if (s.skipped) { out.push('  ' + pad(s.name, 16) + 'skipped: ' + s.skipped); continue; }
    if (!s.longTasks) { out.push('  ' + pad(s.name, 16) + 'cut after ' + s.rows.length + ' s'); continue; }
    const f = s.frames;
    out.push('  ' + pad(s.name, 16) + pad(Math.round(s.ms / 1000), 6) + pad(s.rtpLoss, 10) + pad(s.ccErrors, 11) + pad(s.pauses100, 12) + pad(v(s.holds) + ' (' + v(s.holdMs) + ')', 14) + pad(s.appCpuPct, 11) +
      pad(v(s.svcCpuPct) + ' (' + v(s.svcCpuMaxPct) + ')', 21) + pad(s.tvLoadPct, 11) + pad(s.longTasks.count + ' (' + s.longTasks.maxMs + ')', 21) + pad(f && f.ms ? f.ms.max + ' ms, ' + f.over34 : '-', 40) + s.appRssMB.map(v).join(' -> ') + (s.ok ? '' : '; NOT playing at the end (' + s.phase + ')'));
  }
  const done = list.filter((s) => s.longTasks), names = Array.from(new Set(done.map((s) => s.name)));
  const perMin = (l, k) => { const g = l.filter((s) => typeof s[k] === 'number'), ms = g.reduce((a, s) => a + s.ms, 0); return ms ? Q.r1(g.reduce((a, s) => a + s[k], 0) / ms * 60000) : null; };
  const mean = (l, k) => { const g = l.filter((s) => typeof s[k] === 'number'), ms = g.reduce((a, s) => a + s.ms, 0); return ms ? Q.r1(g.reduce((a, s) => a + s[k] * s.ms, 0) / ms) : null; };
  if (names.length > 1) {
    out.push('  by kind, per minute (compare with "closed"):');
    for (const n of names) {
      const l = done.filter((s) => s.name === n);
      out.push('    ' + pad(n, 16) + 'RTP loss ' + pad(v(perMin(l, 'rtpLoss')), 7) + 'cc errors ' + pad(v(perMin(l, 'ccErrors')), 7) + 'holds ' + pad(v(perMin(l, 'holds')), 7) + 'held ms ' + pad(v(perMin(l, 'holdMs')), 8) + 'app CPU % ' + pad(v(mean(l, 'appCpuPct')), 7) + 'service CPU % ' + v(mean(l, 'svcCpuPct')));
    }
  }
  for (const s of done) {
    if (s.key && s.key.f2 !== undefined) out.push('  ' + s.name + ': the key ' + s.key.h + ' ms, following frame after ' + s.key.f2 + ' ms' + (s.closeKey ? '; Zurück ' + s.closeKey.h + ' / ' + s.closeKey.f2 + ' ms' : '') + (s.page ? '; subtitle page ' + s.page.label + (s.page.text === false ? ' (without text so far)' : '') : ''));
    if (s.longTasks.count) out.push('  ' + s.name + ': long tasks at (ms into the stretch: ms) ' + s.longTaskList.map((t) => t[0] + ': ' + t[1]).join(', '));
    if (s.holds > 0) out.push('  ' + s.name + ': holds (ms since the player opened, from-to) ' + s.holdList.map((h) => Math.round(h[0]) + '-' + Math.round(h[1])).join(', '));
    if (s.reader) {
      const x = s.reader;
      out.push('  ' + s.name + ': reader via ' + x.via + ', first page ' + v(x.firstPageMs) + ' ms, page 100 ' + v(x.page100Ms) + ' ms, ' + (x.store ? x.store.pages + ' pages, ' : '') + 'decoding ' + x.decodeMs + ' ms in ' + x.chunks + ' chunks (longest ' + x.maxChunkMs + ', most in a second ' + x.maxSecMs + ')' +
        (s.draws ? '; draws ' + ['full', 'part', 'subs'].filter((k) => s.draws[k]).map((k) => k + ' ' + s.draws[k].n + ' (' + s.draws[k].ms + ' ms)').join(', ') : ''));
    }
  }
  return out;
}

function lines(r) {
  const out = [head(r)];
  const P = r.parts || {};
  const targets = r.targets && r.targets.length && !r.fromProgress ? r.targets : Q.targets(r);
  out.push('');
  out.push('targets (docs/measurements.md §2):');
  out.push('  ' + pad('measure', 30) + pad('target', 36) + pad('verdict', 14) + 'measured');
  for (const t of targets) {
    out.push('  ' + pad(t.measure, 30) + pad(t.target, 36) + pad(t.verdict, 14) + t.value);
    if (t.note) out.push('  ' + ' '.repeat(81) + t.note);
    if (t.id === 'soak' && P.soak) out.push(...awayWarning(P.soak, { warmupMs: P.soak.warmupMs, windowMs: P.soak.windowMs }, '  ' + ' '.repeat(81)));
  }
  if (r.settings) out.push('settings of the run: ' + JSON.stringify(r.settings));
  if (r.channels) {
    out.push('channels: ' + r.channels.count + ' (' + r.channels.tv + ' TV, ' + r.channels.radio + ' radio, ' + r.channels.muxes + ' multiplexes); across multiplexes: ' + (r.channels.other || []).map((c) => c.name).join(', ') +
      '; inside: ' + (r.channels.same || []).map((l) => l.map((c) => c.name).join(' / ')).join('; ') + '; radio: ' + (r.channels.radioChannel ? r.channels.radioChannel.name : '-'));
  }
  out.push('');
  out.push('starts (ms since the page\'s navigation start):');
  out.push('  ' + pad('#', 3) + pad('kind', 10) + pad('result', 9) + pad('driver', 8) + pad('scripts', 9) + pad('boot', 13) + pad('channels', 10) + pad('tune', 8) + pad('picture', 9) + pad('zapMs', 7) + pad('service', 34) + 'channel');
  for (const s of r.starts || []) {
    const sv = s.service || {};
    const svc = sv.startedBeforeNavMs === null || sv.startedBeforeNavMs === undefined ? '-' : sv.startedBeforeNavMs >= 0 ? 'running (' + Math.round(sv.startedBeforeNavMs / 1000) + ' s old)' : 'started ' + (-sv.startedBeforeNavMs) + ' ms after nav';
    out.push('  ' + pad(s.load + 1, 3) + pad(s.kind, 10) + pad(s.result, 9) + pad(s.driverMs, 8) + pad(Math.round(s.scriptsEndMs), 9) + pad(s.boot ? Math.round(s.boot.start) + '-' + Math.round(s.boot.end) : '-', 13) +
      pad(s.channelsMs === null ? '-' : Math.round(s.channelsMs), 10) + pad(s.tuneMs === null ? '-' : Math.round(s.tuneMs), 8) + pad(s.playingMs === null ? '-' : Math.round(s.playingMs), 9) + pad(s.zapMs, 7) + pad(svc, 34) +
      (s.channel ? s.channel.name : '-') + (s.error ? ' ' + s.error.code : ''));
  }
  if (P.stations) out.push(...stationLines(P.stations));
  for (const id of ['keys', 'list']) {
    const p = P[id];
    if (!p) continue;
    out.push('');
    out.push(id + (p.error ? ': ' + p.error : p.skipped ? ': skipped, ' + p.skipped : '') + ' (median / p95 / max in ms; steps (with an effect))');
    out.push('  ' + pad('series', 11) + pad('steps', 10) + pad('key handling h', 28) + pad('frame after the key f1', 30) + pad('following frame f2', 30) + pad('work in the frame', 28) + pad('>16 ms', 8) + 'long tasks');
    for (const k of Object.keys(p.series || {})) out.push(seriesLine(k, p.series[k]));
    if (id === 'keys' && p.release) out.push('  release of the held key: ' + p.release.result + (p.release.zapMs ? ', ' + p.release.zapMs + ' ms' : '') + '; back on the first channel: ' + p.browseBack);
    if (id === 'list' && p.open) out.push('  open/close (f2 ms): ' + Object.keys(p.open).map((k) => k + ' ' + (p.open[k] ? p.open[k].f2 : '-')).join(', ') + '; list ' + p.listLength + ' rows, guide ' + p.guideLength);
  }
  if (P.logos) {
    const p = P.logos;
    const mem = (m) => (m ? (m.app ? m.app.rssMB : '-') + ' MB app, ' + m.jsHeapMB + ' MB JS heap, ' + m.tvFreeMB + ' MB free on the TV' : '-');
    out.push('');
    out.push('logos' + (p.error ? ': ' + p.error : p.skipped ? ': skipped, ' + p.skipped : '') + ': the channel list scrolled with a held key, down and up 100 ms apart, then as fast as the frames come (ms; median / p95 / max)');
    if (p.logos) out.push('  logos there: ' + p.logos.have + ' of ' + p.logos.known + ', ' + p.logos.small + ' with the small picture; loader ' + JSON.stringify(p.logos.loader) + (p.waitMs !== undefined ? ' after ' + Math.round(p.waitMs / 1000) + ' s' : '') + (p.logos.lastError ? '; last candidate without an answer: ' + p.logos.lastError : '') + (p.idle ? '' : '; the loader was still at work'));
    out.push('  ' + pad('variant.pass', 20) + pad('steps', 7) + pad('ms/step', 9) + pad('key handling h', 22) + pad('following frame f2', 24) + pad('work in the frame', 22) + pad('between frames', 24) + pad('>20', 6) + pad('>34', 6) + pad('>50', 6) + pad('>100', 6) + 'long tasks');
    for (const v of p.variants || []) {
      if (v.skipped) { out.push('  ' + pad(v.name, 20) + 'skipped: ' + v.skipped); continue; }
      for (const pass of ['down', 'up', 'fastDown', 'fastUp']) {
        const s = (p.series || {})[v.name + '.' + pass];
        const a = s && s.all, f = s && s.frames;
        if (!a) { out.push('  ' + pad(v.name + '.' + pass, 20) + '-'); continue; }
        out.push('  ' + pad(v.name + '.' + pass, 20) + pad(a.steps, 7) + pad(s.wallMs && a.steps ? Q.r1(s.wallMs / a.steps) : '-', 9) + pad(st(a.h), 22) + pad(st(a.f2), 24) + pad(st(a.work), 22) +
          pad(f ? st(f.ms) : '-', 24) + pad(f ? f.over20 : '-', 6) + pad(f ? f.over34 : '-', 6) + pad(f ? f.over50 : '-', 6) + pad(f ? f.over100 : '-', 6) + (s.longTaskCount ? s.longTaskCount + ' (max ' + s.longTaskMax + ' ms)' : '0'));
      }
      out.push('  ' + pad(v.name, 20) + v.rows + ' rows (' + v.tab + '), logos ' + (v.logos ? v.logos.have + '/' + v.logos.small : '-') + ', ' + mem(v.memory) + (v.pinMs !== undefined ? ', taking the pictures into memory took ' + v.pinMs + ' ms' : '') + (v.backAtTop ? '' : ', NOT back at the top'));
    }
    if (p.memoryEnd) out.push('  at the end: ' + mem(p.memoryEnd));
  }
  if (P.programmes) {
    const p = P.programmes, L = p.load || {};
    const mem = (m) => (m ? (m.app ? m.app.rssMB : '-') + ' MB app, ' + m.jsHeapMB + ' MB JS heap, ' + m.tvFreeMB + ' MB free on the TV' : '-');
    const epg = (e) => (e ? e.full + ' with programmes, ' + e.pf + ' with now/next only, ' + e.none + ' without, of ' + e.channels + ' channels (' + e.programmes + ' programmes on the page)' : '-');
    out.push('');
    out.push('programmes' + (p.error ? ': ' + p.error : p.skipped ? ': skipped, ' + p.skipped : '') + ': the programme data (reading time ' + p.readMs + ' ms)');
    out.push('  before: ' + epg(p.before && p.before.epg) + '; kept at the start: ' + JSON.stringify(p.before && p.before.kept && p.before.kept.loaded));
    out.push('  reading next to a playing channel (the window while the tables are read / as long again without):');
    out.push('  ' + pad('', 8) + pad('channel', 24) + pad('window ms', 16) + pad('app CPU %', 16) + pad('TV load %', 16) + pad('service CPU %', 16) + pad('long tasks (max ms)', 24) + pad('holds', 8) + 'tables');
    for (const k of ['readingFirst', 'readingAgain']) {
      const x = p[k];
      if (!x) continue;
      if (x.skipped || !x.reading) { out.push('  ' + pad(k === 'readingFirst' ? 'first' : 'again', 8) + pad(x.channel ? x.channel.name : '-', 24) + 'skipped: ' + x.skipped); continue; }
      const a = x.reading, b = x.after, two = (u, v) => u + ' / ' + v;
      out.push('  ' + pad(k === 'readingFirst' ? 'first' : 'again', 8) + pad(x.channel.name, 24) + pad(two(a.ms, b.ms), 16) + pad(two(a.appCpuPct, b.appCpuPct), 16) + pad(two(a.tvLoadPct, b.tvLoadPct), 16) + pad(two(a.svcCpuPct, b.svcCpuPct), 16) +
        pad(two(a.longTasks.count + ' (' + a.longTasks.maxMs + ')', b.longTasks.count + ' (' + b.longTasks.maxMs + ')'), 24) + pad(two(a.holds, b.holds), 8) + (x.tables ? x.tables.result + ' via ' + x.tables.via : '-'));
    }
    if (p.load) {
      out.push('  the load ("Programmdaten laden" by the keys): ' + L.result + ', ' + L.muxes + ' of ' + L.total + ' multiplexes in ' + (typeof L.ms === 'number' ? Q.r1(L.ms / 1000) + ' s' + (L.muxes ? ' (' + Q.r1(L.ms / 1000 / L.muxes) + ' s each)' : '') : '-') +
        '; paused screen after ' + L.pausedMs + ' ms; the channel again: ' + (L.resume ? L.resume.result + ' after ' + L.resume.ms + ' ms' : '-'));
      const steps = L.engine && L.engine.steps ? L.engine.steps : [];
      const bad = steps.filter((s) => s.result !== 'read');
      const tune = steps.filter((s) => s.tune && typeof s.tune.ms === 'number').map((s) => s.tune.ms), bytes = steps.filter((s) => s.tables).map((s) => s.tables.bytes), changes = steps.filter((s) => s.tables).map((s) => s.tables.changes);
      out.push('  multiplexes: ' + steps.length + ' steps, ' + (steps.length - bad.length) + ' read, ' + bad.length + ' not' + (bad.length ? ' (' + bad.map((s) => s.mux + ': ' + s.result).join('; ').slice(0, 400) + ')' : '') +
        '; tune answered after ' + st(Q.stats(tune)) + ' ms; tables ' + st(Q.stats(bytes.map((x) => Math.round(x / 1024)))) + ' KiB; changes ' + st(Q.stats(changes)));
      out.push('  the page while it ran: ' + (L.longTasks ? L.longTasks.count + ' long tasks, max ' + L.longTasks.maxMs + ' ms, together ' + L.longTasks.sumMs + ' ms' : '-') + '; TV load ' + st(Q.stats((L.samples || []).map((x) => x[1]).filter((x) => typeof x === 'number'))) + ' %');
      out.push('  memory before: ' + mem(L.memoryBefore) + '; after: ' + mem(L.memoryAfter));
      out.push('  kept: ' + JSON.stringify(L.kept && L.kept.saved) + (L.kept && L.kept.error ? ', error ' + L.kept.error : '') + '; after: ' + epg(L.epg));
    }
    out.push('  the guide, ▼ 300 ms apart (median / p95 / max in ms; steps (with an effect))' + (p.guideBefore ? '; before: ' + p.guideBefore : '') + (p.guideAfter ? '; after: ' + p.guideAfter : ''));
    out.push('  ' + pad('series', 11) + pad('steps', 10) + pad('key handling h', 28) + pad('frame after the key f1', 30) + pad('following frame f2', 30) + pad('work in the frame', 28) + pad('>16 ms', 8) + 'long tasks');
    for (const k of Object.keys(p.series || {})) out.push(seriesLine(k, p.series[k]));
  }
  if (P.kept) {
    const p = P.kept;
    out.push('');
    out.push('kept' + (p.error ? ': ' + p.error : p.skipped ? ': skipped, ' + p.skipped : '') + ': the starts and the programme data kept across them (ms since the page began)');
    out.push('  ' + pad('#', 3) + pad('kind', 9) + pad('list', 8) + pad('picture', 9) + pad('kept bytes', 12) + pad('read+import ms', 16) + pad('channels', 10) + 'channels with programmes when the start was measured');
    for (const s of p.starts || []) {
      const k = s.kept && s.kept.loaded;
      out.push('  ' + pad(s.load + 1, 3) + pad(s.kind, 9) + pad(s.channelsMs === null ? '-' : Math.round(s.channelsMs), 8) + pad(s.playingMs === null ? '-' : Math.round(s.playingMs), 9) + pad(k ? k.bytes : '-', 12) + pad(k ? k.ms : '-', 16) +
        pad(k && k.channels !== undefined ? k.channels : '-', 10) + (s.epg ? s.epg.full + ' of ' + s.epg.channels : '-') + (s.kept && s.kept.error ? ' (' + s.kept.error + ')' : ''));
    }
  }
  if (P.find) {
    const p = P.find, s = p.search || {}, a = s.answer || {}, w = p.way || {};
    out.push('');
    out.push('find' + (p.error ? ': ' + p.error : '') + ': the box found by the app');
    out.push('  the search by itself: ' + (s.error ? 'error ' + s.error : (a.off ? 'off in this service' : (a.found || []).length + ' found' + ((a.found || []).length ? ' (' + a.found.map((f) => f.name + ' at ' + f.host).join(', ') + ')' : '')) +
      ' after ' + s.ms + ' ms (the service: ' + a.ms + ' ms, ' + a.sent + ' questions sent, ' + a.answers + ' answers, ' + a.refused + ' not taken)'));
    out.push('  an address without a box entered (' + w.wrong + '; before: ' + JSON.stringify(w.before) + '):');
    out.push('    ' + (w.box ? 'box found after ' + w.box.ms + ' ms: ' + w.box.name + ' at ' + w.box.address + ' (was ' + w.box.was + '); its channel list after ' + (w.channels ? w.channels.ms + ' ms, ' + w.channels.n + ' channels' : '-') + '; toast ' + JSON.stringify(w.toast)
      : 'no box found' + (w.error ? '; ' + w.error.code + ' after ' + w.error.ms + ' ms: ' + w.error.detail : '')));
    out.push('    afterwards: ' + JSON.stringify(w.after) + '; the address from before again: ' + JSON.stringify(p.restored));
  }
  if (P.teletext) out.push(...teletextLines(P.teletext));
  if (P.home) {
    out.push('');
    out.push('home' + (P.home.error ? ': ' + P.home.error : P.home.skipped ? ': skipped, ' + P.home.skipped : '') + ' (ms)');
    out.push('  ' + pad('#', 3) + pad('channel', 22) + pad('hide()->hidden', 15) + pad('hidden->stop', 13) + pad('hidden->TEARDOWN', 17) + pad('answer', 8) + pad('back after', 11) + pad('visible->SETUP', 15) + pad('visible->picture', 16) + 'result');
    for (const c of P.home.cycles || []) {
      out.push('  ' + pad(c.n, 3) + pad(c.channel, 22) + pad(c.hiddenAfterMs, 15) + pad(c.stopArrivedAfterHiddenMs, 13) + pad(c.teardownAfterHiddenMs, 17) + pad(c.teardownCode, 8) + pad(c.visibleAfterMs, 11) + pad(c.setupAfterVisibleMs, 15) +
        pad(c.playingAfterVisibleMs, 16) + (c.skipped ? 'skipped: ' + c.skipped : c.result));
    }
  }
  if (P.zap) {
    const z = P.zap, s = z.summary;
    out.push('');
    out.push('zap' + (z.error ? ': ' + z.error : '') + ': ' + (z.changes || []).length + ' changes' + (s && s.results ? ', ' + s.playing + ' played, results ' + JSON.stringify(s.results) : ''));
    if (s) {
      out.push('  ' + pad('kind', 11) + pad('played', 9) + pad('zapMs median / p95 / max', 30) + pad('min', 7) + pad('key to picture (page)', 30) + 'without second attempts');
      for (const k of Object.keys(s.cats)) {
        const g = s.cats[k];
        out.push('  ' + pad(k, 11) + pad(g.playing + '/' + g.changes, 9) + pad(st(g.zapMs), 30) + pad(g.zapMs ? g.zapMs.min : '-', 7) + pad(st(g.uiMs), 30) + st(g.zapMsWithoutRetries));
      }
      for (const e of s.errors || []) out.push('  error: change ' + e[0] + ' ' + e[1] + ' ' + e[2] + ' ' + e[3]);
      if ((s.retried || []).length) out.push('  second attempts: ' + s.retried.map((x) => '#' + x[0] + ' ' + x[1] + ' (' + x[2] + 'x, ' + x[3] + ', ' + x[4] + ' ms)').join('; '));
    }
    if (z.keySeries) out.push('  CH key with a real tune: h ' + st(z.keySeries.h) + ', f1 ' + st(z.keySeries.f1) + ', f2 ' + st(z.keySeries.f2) + ', over 16 ms: ' + z.keySeries.over16);
    const m = z.memory || {};
    const mem = (x) => (x ? (x.app ? x.app.rssMB : '-') + ' MB app, ' + (x.svc ? x.svc.heapMB : '-') + ' MB service heap, ' + x.tvFreeMB + ' MB free on the TV' : '-');
    out.push('  memory before: ' + mem(m.before));
    out.push('  memory after:  ' + mem(m.after));
    out.push('  after the rest: ' + mem(m.rested) + (z.rest && z.rest.length ? ' (app every 30 s: ' + z.rest.map((x) => x[1]).join(' ') + ')' : ''));
    if ((z.away || []).length || z.messages) out.push('  WARNING: no stream played for a time during the rest: ' + (z.away || []).map((x) => minutes(x[0], x[1]) + ' ' + x[2]).join(', ') + '; messages of the app: ' + z.messages);
  }
  if (P.soak && P.soak.samples) {
    const k = P.soak, c = k.columns || [];
    const o = { warmupMs: k.warmupMs || 0, windowMs: k.windowMs || 30 * 60000 };
    out.push('');
    out.push('soak' + (k.error ? ': ' + k.error : '') + (k.still ? ' on one channel (' + ((k.rotation || [])[0] ? k.rotation[0].name + ', ' : '') + 'no change, no use of the interface)' : '') + ': ' + Q.r1((k.activeMs || 0) / 3600000) + ' h of ' + Q.r1((k.wantedMs || 0) / 3600000) + ' h, ' + k.samples.length + ' samples, ' + (k.changes || []).length + ' channel changes (' +
      (k.changes || []).filter((x) => x[2] === 'playing').length + ' played), ' + (k.uses || []).length + ' uses of the interface, ' + (k.segments || []).length + ' stretch(es)');
    out.push(...streamLines(k, '  '));
    out.push('  ' + pad('value', 16) + pad('first', 9) + pad('last', 9) + pad('growth', 10) + pad('min', 9) + pad('max', 9) + 'per hour');
    for (const name of ['appRssMB', 'svcHeapMB', 'svcProcRssMB', 'svcMaxRssMB', 'tvFreeMB', 'jsHeapMB', 'domNodes']) {
      const g = c.indexOf(name) >= 0 ? Q.growth(k.samples, c.indexOf(name), o) : null;
      out.push('  ' + pad(name, 16) + (g ? pad(g.first, 9) + pad(g.last, 9) + pad((g.growthPct >= 0 ? '+' : '') + g.growthPct + ' %', 10) + pad(g.min, 9) + pad(g.max, 9) + (g.perHour >= 0 ? '+' : '') + g.perHour : '-'));
    }
    out.push(...awayWarning(k, o, '  '));
    const col = (name) => Q.stats(k.samples.map((row) => row[c.indexOf(name)]));
    out.push('  app CPU % (median / p95 / max): ' + st(col('appCpuPct')) + '; TV load %: ' + st(col('tvLoadPct')) + '; kbit/s: ' + st(col('kbps')));
    const lastRow = k.samples[k.samples.length - 1] || [];
    out.push('  at the end: RTP loss ' + lastRow[c.indexOf('rtpLoss')] + ', holds ' + lastRow[c.indexOf('holds')] + ', pauses over 100 ms ' + lastRow[c.indexOf('pauses100')] + ' (counted since the last channel change)');
    const hourly = [];
    for (let h = 0; h * 3600000 <= (k.activeMs || 0); h++) {
      const row = k.samples.find((x) => x[0] >= h * 3600000);
      if (row) hourly.push(h + ' h: ' + row[c.indexOf('appRssMB')]);
    }
    hourly.push('end: ' + lastRow[c.indexOf('appRssMB')]);
    out.push('  app process MB by the hour: ' + hourly.join(', '));
    const zs = Q.stats((k.changes || []).map((x) => x[3]));
    out.push('  channel changes: zapMs ' + st(zs) + ((k.changes || []).some((x) => x[2] !== 'playing') ? '; not played: ' + (k.changes || []).filter((x) => x[2] !== 'playing').map((x) => Math.round(x[0] / 60000) + ' min ' + x[1] + ' ' + x[2] + ' ' + (x[6] || '')).join('; ') : ''));
    const us = k.uses || [];
    if (us.length) out.push('  interface: following frame max ' + Math.max.apply(null, us.map((x) => x[2] || 0)) + ' ms, work max ' + Math.max.apply(null, us.map((x) => x[3] || 0)) + ' ms, steps over 16 ms ' + us.reduce((a, x) => a + (x[4] || 0), 0) + ' of ' + us.reduce((a, x) => a + (x[1] || 0), 0) +
      '; first use: ' + us[0][2] + ' ms, last use: ' + us[us.length - 1][2] + ' ms');
    if ((k.processes || []).length > 1) out.push('  the app process changed: ' + k.processes.map((x) => Math.round(x[0] / 60000) + ' min pid ' + x[1]).join(', '));
    for (const e of (k.events || []).slice(0, 20)) out.push('  ' + Math.round(e[0] / 60000) + ' min: ' + e[1]);
    const ks = Q.keepSteps(k);
    if (ks && ks.n) {
      out.push('  copies of the programme data written: ' + ks.n + ' (' + Q.stats(ks.steps.map((x) => Math.round(x[1] / 1000))).median + ' kB in the median); the app process from its last sample before a copy to its highest in the minute after: ' +
        (ks.stepMB ? ks.stepMB.median + ' MB in the median, ' + ks.stepMB.min + ' to ' + ks.stepMB.max + ' (n ' + ks.stepMB.n + ')' : '-'));
      out.push('  largest steps: ' + ks.steps.filter((x) => x[4] !== null).sort((a, b) => b[4] - a[4]).slice(0, 5).map((x) => Math.round(x[0] / 60000) + ' min ' + x[2] + ' -> ' + x[3] + ' MB').join('; '));
    } else if (k.keeps) out.push('  copies of the programme data written: none');
  }
  if (P.after && P.after.stages) {
    const a = P.after, s = Q.afterSummary(P.soak || null, a);
    out.push('');
    out.push('after: what the TV gets back when the app ends' + (a.error ? ': ' + a.error : '') + (a.skipped ? ' (' + a.skipped + ')' : '') + ': ' + a.stages.length + ' of ' + (a.kinds || []).length + ' starts, medians of ' +
      Q.r1(s.stayMs / 60000) + ' min each' + (a.end && a.end.row ? '; the app just before its end: ' + a.end.row[(a.columns || []).indexOf('appRssMB')] + ' MB, TV free ' + a.end.row[(a.columns || []).indexOf('tvFreeMB')] + ' MB' : ''));
    out.push('  ' + pad('what', 28) + pad('kind', 7) + pad('away', 9) + pad('n', 5) + pad('app MB', 9) + pad('TV free', 9) + pad('svc heap', 10) + pad('svc proc', 10) + pad('svc peak', 10) + 'JS heap');
    for (const row of s.rows) {
      out.push('  ' + pad(row.what, 28) + pad(v(row.kind), 7) + pad(row.awayMs === null ? '-' : Q.r1(row.awayMs / 1000) + ' s', 9) + pad(row.n, 5) + pad(v(row.appRssMB), 9) + pad(v(row.tvFreeMB), 9) + pad(v(row.svcHeapMB), 10) + pad(v(row.svcProcRssMB), 10) + pad(v(row.svcMaxRssMB), 10) + v(row.jsHeapMB));
    }
    const off = [], look = (what, p, from, to) => { const n = Q.noStream(p.columns, p.samples), ms = n ? Q.overlap(n.spans, from, to) : 0; if (ms) off.push(what + ' ' + span(ms)); };
    if (P.soak && P.soak.samples && P.soak.samples.length) {
      const end = P.soak.samples[P.soak.samples.length - 1][0];
      look('the long run\'s first minutes', P.soak, 0, s.stayMs);
      look('the long run\'s last minutes', P.soak, end - s.stayMs, end);
    }
    a.stages.forEach((g, i) => look('start ' + (i + 1), { columns: a.columns, samples: g.samples }, 0, s.stayMs));
    if (off.length) out.push('  WARNING: no stream played for a time in: ' + off.join(', '));
    a.stages.forEach((g, i) => { if (g.messages || (g.away || []).length) out.push('  start ' + (i + 1) + ':', ...streamLines(Object.assign({}, g, { columns: a.columns }), '    ')); });
    const back = Object.keys(s.tvFreeBackMB);
    if (back.length) out.push('  the TV\'s free memory against the long run\'s first minutes: ' + back.map((k) => 'after the ' + k + ' start ' + (s.tvFreeBackMB[k] >= 0 ? '+' : '') + s.tvFreeBackMB[k] + ' MB').join(', '));
    if (s.rows.some((row) => typeof row.procSumMB === 'number')) {
      const names = ['procSumMB', 'memFreeMB', 'cacheMB', 'shmemMB', 'anonPagesMB', 'slabMB', 'swapUsedMB', 'zramMB'];
      out.push('  ' + pad('the whole TV (medians, MB)', 35) + pad('processes', 11) + pad('MemFree', 9) + pad('cache', 9) + pad('Shmem', 9) + pad('AnonPages', 11) + pad('Slab', 9) + pad('swap used', 11) + 'zram takes');
      for (const row of s.rows) out.push('  ' + pad(row.what + (row.kind ? ' (' + row.kind + ')' : ''), 35) + names.map((n, i) => pad(v(row[n]), [11, 9, 9, 9, 11, 9, 11, 0][i])).join(''));
    }
    for (const n of a.notes || []) out.push('  ' + n);
  }
  out.push(...memoryLines(r));
  for (const id of ['idle', 'rest', 'churn']) if (P[id] && (P[id].skipped || P[id].error) && !(P[id].samples || []).length) out.push('', id + ': ' + (P[id].skipped ? 'skipped, ' + P[id].skipped : P[id].error));
  if (r.box) out.push('', 'box: ' + JSON.stringify(r.box));
  if ((r.errors || []).length) out.push('', 'errors: ' + JSON.stringify(r.errors).slice(0, 1500));
  if ((r.realKeys || []).length) out.push('keys of the remote during the run: ' + JSON.stringify(r.realKeys));
  if (r.rtsp) out.push('RTSP of the last page load: ' + JSON.stringify(r.rtsp.thisLoad) + ', shortest gap between two SETUPs ' + r.rtsp.setupGapMinMs + ' ms, unanswered ' + JSON.stringify(r.rtsp.unanswered));
  return out;
}

// what the driver notes about the stream of a part (streamWatch of dev/q1/q1.js)
const WATCHED = ['events', 'errors', 'messages', 'retries', 'away'];

// a report as far as the progress lines hold it
function fromProgress(text) {
  const r = { kind: 'fritizen-q1', fromProgress: true, finished: false, finishReason: 'no report', starts: [], parts: {}, done: [], errors: [], procs: [] };
  // rows by their time: a line that was sent again (its answer was lost) brings no row twice
  const more = (have, add, time) => { const from = have.length ? time(have[have.length - 1]) : -1; return have.concat((add || []).filter((x) => time(x) > from)); };
  const soak = { samples: [], columns: null, activeMs: 0 };
  let last = null;
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    let p;
    try { p = JSON.parse(l); } catch (e) { continue; }
    last = p;
    r.runId = p.runId || r.runId;
    const d = p.data || {};
    if (d.build) r.build = d.build;
    if (d.start) r.starts.push(d.start);
    if (d.other && d.same) r.channels = d;
    if (d.procs) (d.procs.rows || []).forEach((row, i) => { r.procs[d.procs.from + i] = row; });
    if (d.stretch && d.stretch !== 'soak') {
      // a stretch that was cut began again: only its last beginning counts
      const old = r.parts[d.stretch], k = old && old.startedAt === d.began ? old : { id: d.stretch, startedAt: d.began, samples: [], snaps: [], events: [], stream: d.stretch === 'churn' };
      ['columns', 'activeMs', 'keeps', 'wantedMs', 'warmupMs', 'windowMs', 'ends', 'changes', 'changeMs'].concat(WATCHED).forEach((n) => { if (d[n] !== undefined) k[n] = d[n]; });
      k.samples = more(k.samples, d.samples, (x) => x[0]);
      k.snaps = more(k.snaps, d.snaps, (x) => x.t);
      r.parts[d.stretch] = k;
    }
    if (d.station) (r.parts.stations = r.parts.stations || { rows: [] }).rows.push(d.station);
    if (d.afterStage) {
      const a = r.parts.after = r.parts.after || { stages: [], kinds: ['warm', 'cold'], columns: null, stayMs: 180000 };
      a.stages.push(d.afterStage);
      a.columns = a.columns || soak.columns;
    }
    if (d.part && d.result) {
      r.done.push(d.part);
      if (d.part === 'soak') Object.assign(soak, d.result, { finished: true });
      else r.parts[d.part] = d.result;
    }
    if (d.soakSamples) { soak.columns = d.columns; soak.samples = more(soak.samples, d.soakSamples, (x) => x[0]); soak.snaps = more(soak.snaps || [], d.snaps, (x) => x.t); if (d.ends) soak.ends = d.ends; if (d.wantedMs) soak.wantedMs = d.wantedMs; soak.activeMs = d.activeMs; if (d.keeps) soak.keeps = d.keeps; if (d.still !== undefined) soak.still = d.still; WATCHED.forEach((n) => { if (d[n] !== undefined) soak[n] = d[n]; }); }
    if (d.targets) { r.finished = true; r.finishReason = 'see the last progress line'; }
  }
  if (soak.samples.length) {
    if (!soak.finished && soak.samples.length) soak.activeMs = Math.max(soak.activeMs || 0, soak.samples[soak.samples.length - 1][0]);
    r.parts.soak = Object.assign({ wantedMs: 4 * 3600000, warmupMs: 5 * 60000, windowMs: 30 * 60000, changes: [], uses: [], events: [], processes: [], segments: [] }, soak);
  }
  r.wallMs = last ? last.t : 0;
  return r;
}

// The snapshots and samples a report lacks because the page's saved state had to be made lighter
// (`dropped`, `droppedRows`), from the progress lines of the same run. Changes and returns the report.
function fill(r, p) {
  for (const id of Object.keys(r.parts || {})) {
    const k = r.parts[id], q = p.parts[id];
    if (!k || !q || r.runId !== p.runId) continue;
    if (k.dropped && q.snaps && q.snaps.length > k.snaps.length) { k.snaps = q.snaps; k.dropped = 0; }
    if (k.droppedRows && q.samples && q.samples.length > k.samples.length) { k.samples = q.samples; k.droppedRows = 0; }
    for (const n of WATCHED) if (k[n] === undefined && q[n] !== undefined) k[n] = q[n];
  }
  return r;
}

module.exports = { lines, fromProgress, fill };

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (name) => (args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : null);
  const given = opt('--progress') || args.find((a) => !/^--/.test(a) && a !== opt('--part') && a !== opt('--csv') && a !== opt('--fill'));
  // --fill without a report: the lines are all there is
  const fromLines = !!opt('--progress') || !given, file = given || opt('--fill');
  if (!file) { console.error('usage: node dev/q1/summary.js <report.json> [--part stations|keys|list|home|zap|teletext|idle|soak|rest|churn|after|starts] [--csv idle|soak|rest|churn] [--fill <name>.progress.jsonl] | --progress <name>.progress.jsonl'); process.exit(2); }
  const text = fs.readFileSync(file, 'utf8');
  const r = fromLines ? fromProgress(text) : JSON.parse(text);
  if (opt('--fill') && !fromLines) fill(r, fromProgress(fs.readFileSync(opt('--fill'), 'utf8')));
  // the reports recorded before the app was renamed have the kind fritztv-q1
  if (r.kind !== 'fritizen-q1' && r.kind !== 'fritztv-q1') { console.error('not a Q1 report (kind ' + r.kind + ')'); process.exit(2); }
  if (opt('--csv')) {
    const k = (r.parts || {})[opt('--csv')] || { columns: [], samples: [] };
    console.log(k.columns.join(','));
    for (const row of k.samples) console.log(row.map((v) => (v === null || v === undefined ? '' : v)).join(','));
  } else if (opt('--part')) {
    console.log(JSON.stringify(opt('--part') === 'starts' ? r.starts : (r.parts || {})[opt('--part')], null, 1));
  } else console.log(lines(r).join('\n'));
}
