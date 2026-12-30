#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Prints the result of an unattended E3 run as tables: round B (dev/e3/round-b.js, kind
// fritizen-e3-b), the tune-gap run (dev/e3/gap.js, kind fritizen-e3-gap), round C
// (dev/e3/round-c.js, kind fritizen-e3-c), the zap run (dev/e3/zap.js, kind fritizen-e3-zap) or
// the "Mitlesen" run (dev/e3/readalong.js, kind fritizen-e3-readalong).
// What the fields mean: dev/e3/RUN.md.
//   node dev/e3/summary-u.js <report.json> [--part a|b|c|d|s1|s2|h|s|k|z|p|v]
// --part prints that part's record in full (JSON). Also require()d by dev/e3/desktop-u.js.
'use strict';
const fs = require('node:fs');

function pad(v, n) { const s = v === null || v === undefined ? '-' : String(v); return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length); }
function st(x) { return x ? x.mean + ' (max ' + x.max + ')' : '-'; }

function head(r) {
  return 'run ' + r.runId + ', build ' + (r.build ? r.build.commit + ' ' + r.build.builtAt : '-') + ', ' + (r.finished ? 'finished (' + r.finishReason + ')' : 'NOT finished') +
    ', ' + Math.round((r.wallMs || 0) / 1000) + ' s' + (r.error ? ', error: ' + r.error : '') + (r.ended ? ', ended by ' + JSON.stringify(r.ended).slice(0, 200) : '') +
    ', loads ' + (r.loads || []).length + ', done ' + JSON.stringify(r.done || []);
}

function roundB(r) {
  const out = [head(r)];
  const p = r.parts || {};
  out.push('channels: ' + Object.keys(r.channels || {}).map((k) => k + '=' + (r.channels[k] ? r.channels[k].name + ' (' + r.channels[k].mux + ')' : '-')).join(', '));
  if (p.a) {
    out.push('a. radio -> TV (latm ' + p.a.latm + ')' + (p.a.skipped ? ': skipped, ' + p.a.skipped : '') + (p.a.error ? ': ' + p.a.error : ''));
    out.push('  ' + pad('change', 15) + pad('radio at TV request', 40) + pad('TV result', 30) + pad('zapMs', 7) + 'retry log / AVPlay errors');
    for (const c of p.a.changes || []) {
      const at = c.radio && c.radio.atTvRequest;
      const tv = c.tv || {};
      const e = tv.error;
      out.push('  ' + pad(c.variant + ' retry ' + c.retryPrepare + ' #' + c.rep, 15) +
        pad(at ? (at.radioPlaying ? 'playing' : 'still ' + (at.radioPhase || '-') + '/' + (at.playerStage || '-')) + ' at ' + at.msAfterRadioRequest + ' ms' : '-', 40) +
        pad((tv.result || '-') + (e ? ' ' + e.code : ''), 30) + pad(tv.zapMs, 7) +
        JSON.stringify(tv.engine ? tv.engine.retryLog : null) + ' ' + JSON.stringify(tv.player ? (tv.player.errors || []).slice(-2) : null).slice(0, 160));
    }
    if (p.a.summary) out.push('  summary: ' + JSON.stringify(p.a.summary));
  }
  if (p.b) {
    out.push('b. buffer on QVC HD' + (p.b.skipped ? ': skipped, ' + p.b.skipped : '') + (p.b.error ? ': ' + p.b.error : ''));
    out.push('  ' + pad('wanted', 8) + pad('result', 22) + pad('applied/fallback', 30) + pad('holds/ms', 12) + pad('pauses/max', 12) + pad('loss', 6) + pad('ccAv', 6) + pad('timings', 8) + 'skewMs per /timing');
    for (const c of p.b.cases || []) {
      const s = c.stats ? c.stats.summary : {};
      const skew = (c.timing || []).map((t) => (t.timing ? t.timing.skewMs : 'x')).join(' ');
      out.push('  ' + pad(c.bufferWanted, 8) + pad(c.result + (c.error ? ' ' + c.error.code : ''), 22) + pad(c.buffer ? c.buffer.appliedMs + '/' + (c.buffer.fallback ? 'fallback' : 'none') : '-', 30) +
        pad(s.holds + '/' + s.holdMs, 12) + pad(s.pauses100 + '/' + s.maxPauseMs, 12) + pad(s.rtpLoss, 6) + pad(s.ccAv, 6) + pad((c.timing || []).length, 8) + skew);
    }
  }
  if (p.c) {
    out.push('c. psi variants' + (p.c.error ? ': ' + p.c.error : ''));
    out.push('  ' + pad('case', 22) + pad('result', 20) + pad('zapMs', 7) + pad('prepMs', 8) + pad('service', 18) + pad('AVPlay', 8) + pad('holds', 7) + 'svc CPU mean/max');
    for (const c of p.c.cases || []) {
      const s = c.stats ? c.stats.summary : {};
      out.push('  ' + pad(c.label, 22) + pad(c.skipped || (c.result + (c.error ? ' ' + c.error.code : '')), 20) + pad(c.zapMs, 7) + pad(c.prepareMs, 8) +
        pad(c.engine && c.engine.svcAnswer ? c.engine.svcAnswer.psi + '/' + c.engine.svcAnswer.latm : '-', 18) + pad(c.avTracks ? c.avTracks.length + ' tr' : '-', 8) + pad(s.holds, 7) + s.svcCpuPctMean + '/' + s.svcCpuPctMax);
    }
  }
  if (p.d) {
    out.push('d. CPU per thread (probe ' + JSON.stringify(p.d.probe ? { node: p.d.probe.node, cores: p.d.probe.cores, error: p.d.probe.error } : null) + ', app process "' + p.d.appComm + '")' + (p.d.error ? ': ' + p.d.error : ''));
    out.push('  ' + pad('phase', 24) + pad('s', 5) + pad('TV load %', 20) + pad('system %', 20) + pad('service % core', 22) + pad('us/pkt', 8) + pad('app proc %', 11) + 'threads % (top 5)');
    for (const x of p.d.phases || []) {
      if (!x.summary) { out.push('  ' + pad(x.name, 24) + (x.skipped || '-')); continue; }
      const s = x.summary;
      const th = x.appThreads && x.appThreads.top ? x.appThreads.totalPct + ': ' + x.appThreads.top.slice(0, 5).map((t) => t.comm + ' ' + t.pct).join(', ') : JSON.stringify(x.appThreads).slice(0, 80);
      out.push('  ' + pad(x.name, 24) + pad(Math.round(x.ms / 1000), 5) + pad(st(s.tvCpuLoadPct), 20) + pad(st(s.systemBusyPctFromOsCpus), 20) + pad(st(s.serviceCpuPctOfOneCore), 22) +
        pad(s.serviceCpuUsPerRtpPacket, 8) + pad(s.appProcessPct, 11) + th);
    }
  }
  if (r.box) out.push('box stopped answering: ' + JSON.stringify(r.box).slice(0, 500));
  return out;
}

function gap(r) {
  const out = [head(r)];
  out.push('channels: ' + (r.channels || []).map((c) => c.name + ' (' + c.mux + ')').join(', ') + '; engine options ' + JSON.stringify(r.options || null));
  for (const id of ['s1', 's2']) {
    const P = (r.parts || {})[id];
    if (!P) continue;
    out.push('series ' + id.slice(1) + ': ' + JSON.stringify(P.summary || null).slice(0, 500));
    out.push('  ' + pad('n', 4) + pad('channel', 16) + pad('result', 24) + pad('zapMs', 7) + pad('req gap', 8) + pad('SETUP gap', 10) + pad('SETUP+ms', 9) + 'RTSP (ms after the request: method status rtt)');
    for (const c of P.changes || []) {
      const rt = (c.rtsp || []).map((x) => x.tMs + ':' + x.method + ' ' + (x.code === null ? 'NO ANSWER' : x.code + ' ' + x.rttMs)).join(', ');
      out.push('  ' + pad(c.n, 4) + pad(c.channel ? c.channel.name : '-', 16) + pad(c.result + (c.error ? ' ' + c.error.code : ''), 24) + pad(c.zapMs, 7) + pad(c.requestGapMs, 8) +
        pad(c.setupGapMs, 10) + pad(c.setupAfterRequestMs, 9) + rt);
    }
  }
  if (r.summary) out.push('run: ' + JSON.stringify(r.summary.requests) + ', SETUPs ' + r.summary.setups + ', min SETUP gap ' + r.summary.setupGapMinMs + ' ms, below 2 s ' + r.summary.setupGapsBelow2s + ', unanswered ' + JSON.stringify(r.summary.unanswered));
  if (r.stopRule) out.push('STOP RULE: ' + JSON.stringify(r.stopRule));
  return out;
}

function mb(x) { return x ? x.first + ' -> ' + x.last + ' (min ' + x.min + ', max ' + x.max + ')' : '-'; }
function cmp(x) {
  return x ? 'TV ' + x.tvCpuLoadPct + ' %, system ' + (x.systemBusyPct === null ? '-' : Math.round(x.systemBusyPct * 10) / 10) + ' %, service ' + (x.serviceCpuPct === null ? '-' : Math.round(x.serviceCpuPct * 10) / 10) +
    ' % of a core (' + x.serviceUsPerPacket + ' us/packet), app process ' + x.appProcessPct + ' %, ' + x.kbps + ' kbit/s, lost ' + x.rtpLost + ' of ' + x.rtpPackets +
    ', AVPlay holds ' + x.avHolds + '/' + x.avHoldMs + ' ms, clock holds ' + x.clockHolds + '/' + x.clockHoldMs + ' ms (max behind ' + x.clockMaxBehindMs + ' ms)' : '-';
}

function roundC(r) {
  const out = [head(r)];
  const p = r.parts || {};
  out.push('channels: ' + Object.keys(r.channels || {}).map((k) => k + '=' + (r.channels[k] ? r.channels[k].name + ' (' + r.channels[k].mux + ')' : '-')).join(', ') + '; probe ' + JSON.stringify(r.probe ? { node: r.probe.node, cores: r.probe.cores, error: r.probe.error } : null));
  const tn = (t) => (t ? t.label + ' ' + t.result + (t.error ? ' ' + t.error.code : '') + ', zapMs ' + t.zapMs : '-');
  // a part the run ended before it began has only its head: "not run"
  const notRun = (x, has) => (!x.skipped && !has ? ': NOT RUN (' + (x.error || 'ended before it began') + ')' : null);
  const waited = (x) => (x.serviceBefore && x.serviceBefore.waitedMs ? ' (waited ' + x.serviceBefore.waitedMs + ' ms for the service first)' : '');
  if (p.h) {
    const h = p.h, nr = notRun(h, h.tune);
    out.push('h. hide and return' + (nr || '') + (h.skipped ? ': SKIPPED, ' + h.skipped + (h.checklist ? ' (run sheet checklist)' : '') : '') + (!nr && h.error && typeof h.error === 'string' ? ': ' + h.error : '') + waited(h));
    if (!nr) {
      out.push('  tune ' + tn(h.tune) + '; hide() returned ' + (h.hideReturnedAfterMs === undefined ? '-' : h.hideReturnedAfterMs) + ' ms, -> hidden ' + h.hiddenAfterMs + ' ms, -> TEARDOWN ' + h.teardownAfterHideMs + ' ms (' + h.teardownAfterHiddenMs + ' ms after hidden, answer ' + h.teardownCode +
        '; the stop at the service ' + (h.stopArrivedAfterHiddenMs === undefined ? '-' : h.stopArrivedAfterHiddenMs) + ' ms after hidden)' +
        ', -> visible ' + h.visibleAfterMs + ' ms; visible -> SETUP ' + h.setupAfterVisibleMs + ' ms, -> ' + h.result + ' ' + h.playingAfterVisibleMs + ' ms, zapMs ' + h.zapMs + (h.error && h.error.code ? ', error ' + h.error.code : ''));
      if (h.engineVisibility) out.push('  engine (ms after hidden, what, did, handler ms; resumeDelayMs ' + h.engineResumeDelayMs + '): ' + JSON.stringify(h.engineVisibility));
    }
  }
  if (p.s) {
    const x = p.s, nr = notRun(x, x.quit);
    out.push('s. service quit and back' + (nr || '') + (x.skipped ? ': SKIPPED, ' + x.skipped : '') + (!nr && x.error && typeof x.error === 'string' ? ': ' + x.error : '') + waited(x));
    if (!nr) {
      out.push('  quit ' + JSON.stringify(x.quit) + '; new service ' + x.newService + ' (its start stamp ' + x.answeredAgainAfterMs + ' ms after the quit), stale sessions ' + JSON.stringify(x.after ? x.after.staleSessions : null) +
        '; ' + x.result + ' ' + x.playingAfterQuitMs + ' ms after the quit, zapMs ' + x.zapMs + (x.error && x.error.code ? ', error ' + x.error.code + ' ' + x.error.detail : '') +
        '; engine restarts ' + (x.engineService ? x.engineService.restartsBefore + ' -> ' + x.engineService.restarts : '-') + (x.engineTune ? ', tune restarts ' + x.engineTune.restarts : ''));
      if (x.errors) out.push('  errors on the way (ms after the quit, code, detail): ' + (x.errors.length ? JSON.stringify(x.errors) : 'none'));
      if (x.engineService && x.engineService.timeline) out.push('  engine service client (ms after the quit): ' + JSON.stringify(x.engineService.timeline));
      if (x.statusLooks) out.push('  /status after the quit (ms, startedAt, state): ' + JSON.stringify(x.statusLooks.slice(0, 8)) + (x.statusLooks.length > 8 ? ' ... ' + x.statusLooks.length + ' looks' : ''));
      out.push('  box after the quit: ' + (x.rtsp || []).map((q) => q[0] + ':' + q[1] + ' ' + (q[2] === null ? 'NO ANSWER' : q[2])).join(', '));
    }
  }
  if (p.k) {
    const k = p.k, s = k.summary || {}, nr = notRun(k, k.tune);
    out.push('k. keep-alive' + (nr || '') + (k.skipped ? ': SKIPPED, ' + k.skipped : '') + (!nr && k.error && typeof k.error === 'string' ? ': ' + k.error : '') + waited(k));
    if (!nr) {
      out.push('  ' + tn(k.tune) + '; ' + s.seconds + ' s on sessions ' + JSON.stringify(s.sessionIds) + ' (' + s.samples + ' looks); OPTIONS ' + s.options + ' (200: ' + s.optionsAnswered200 + ', expected about ' + s.expectedOptions +
        ' at ' + k.keepaliveMs + ' ms), other requests ' + JSON.stringify(s.otherRequests) + '; service keepalive ' + JSON.stringify(s.keepalive) +
        '; loss ' + (k.stats ? k.stats.summary.rtpLoss + ', pauses ' + k.stats.summary.pauses100 + '/' + k.stats.summary.maxPauseMs + ' ms, holds ' + k.stats.summary.holds + '/' + k.stats.summary.holdMs + ' ms' : '-'));
    }
  }
  if (p.b) {
    const b = p.b, nr = notRun(b, b.tune);
    out.push('b. long run' + (nr || '') + (b.skipped ? ': SKIPPED, ' + b.skipped : '') + (!nr && b.error && typeof b.error === 'string' ? ': ' + b.error : '') + waited(b));
  }
  if (p.b && p.b.tune) {
    const b = p.b;
    out.push('  ' + tn(b.tune) + '; whole tune: ' + (b.stats ? JSON.stringify(b.stats.summary) : '-'));
    out.push('  25 min: ' + cmp(b.long ? pick(b.long) : null));
    if (b.memory) out.push('  memory MB: TV free ' + mb(b.memory.tvFreeMB) + '; service rss ' + mb(b.memory.svcRssMB) + ', heap ' + mb(b.memory.svcHeapMB) + '; app process rss ' + mb(b.memory.appRssMB));
    if (b.pageMemory) out.push('  page JS heap (rounded by the browser): ' + JSON.stringify(b.pageMemory));
    out.push('  text pass, 5 min: ' + cmp(b.compare ? b.compare.pass : null));
    out.push('  text drop, 5 min: ' + cmp(b.compare ? b.compare.drop : null) + (b.dropSkipped ? ' SKIPPED ' + b.dropSkipped : '') + '; the service left out ' + JSON.stringify(b.compare ? b.compare.textDropped : null) + ' (answer ' + (b.compare ? b.compare.dropAnswer : '-') + ')');
  }
  const never = (r.plan || []).filter((id) => !p[id]);
  if (never.length) out.push('not begun: ' + never.join(', ') + ' (NOT RUN)');
  if (r.box) out.push('box stopped answering: ' + JSON.stringify(r.box).slice(0, 500));
  return out;
}
// the 25-minute stretch in the comparison's form (round-c.js pick())
function pick(ph) {
  const s = ph.summary || {};
  const m = (x) => (x ? x.mean : null);
  return {
    tvCpuLoadPct: m(s.tvCpuLoadPct), systemBusyPct: m(s.systemBusyPctFromOsCpus), serviceCpuPct: m(s.serviceCpuPctOfOneCore), serviceUsPerPacket: s.serviceCpuUsPerRtpPacket,
    appProcessPct: s.appProcessPct, kbps: m(s.kbps), rtpPackets: s.rtpPackets, rtpLost: s.rtpLost,
    avHolds: ph.playback && ph.playback.avplay ? ph.playback.avplay.holds : null, avHoldMs: ph.playback && ph.playback.avplay ? ph.playback.avplay.holdMs : null,
    clockHolds: ph.clock ? ph.clock.holds : null, clockHoldMs: ph.clock ? ph.clock.holdMs : null, clockMaxBehindMs: ph.clock ? ph.clock.maxBehindMs : null
  };
}

function zap(r) {
  const out = [head(r)];
  out.push('multiplexes: ' + (r.channels || []).map((c) => (c.first ? c.first.name : '-') + ' (' + c.mux + ')').join(', ') + '; engine options ' + JSON.stringify(r.options || null));
  const P = (r.parts || {}).z;
  if (P) {
    const s = P.summary || {};
    out.push('changes ' + s.changes + ', playing ' + s.playing + ', results ' + JSON.stringify(s.results) + ', errors ' + JSON.stringify(s.errorCodes) + ', replaced (scrambled) ' + JSON.stringify(P.replaced || []));
    out.push('zapMs all ' + JSON.stringify(s.zapMsAll) + '; request gap ' + JSON.stringify(s.requestGapMs) + '; SETUP gap ' + JSON.stringify(s.setupGapMs) + ', below 4.5 s ' + s.setupGapsBelowGap);
    out.push('  ' + pad('kind', 7) + pad('changes', 8) + pad('playing', 8) + pad('errors', 7) + 'zapMs n / min / median / mean / p90 / max');
    Object.keys(s.perKind || {}).forEach((k) => {
      const x = s.perKind[k], z = x.zapMs;
      out.push('  ' + pad(k, 7) + pad(x.changes, 8) + pad(x.playing, 8) + pad(x.errors, 7) + (z ? [z.n, z.min, z.median, z.mean, z.p90, z.max].join(' / ') : '-'));
    });
    for (const e of s.errors || []) out.push('  error #' + e[0] + ' ' + e[1] + ': ' + e[2] + ' ' + e[3]);
    if (s.retried) out.push('AVPlay retried on the open session (engine record; n, channel, retries, result, zapMs): ' + JSON.stringify(s.retried));
    const mem = (m) => (m ? 'TV free ' + (typeof m.tvFree === 'number' ? Math.round(m.tvFree / 1e6) + ' MB' : '-') + ', JS heap ' + (m.jsHeap ? Math.round(m.jsHeap.used / 1e6) + ' MB' : '-') +
      ', service (probe) ' + (m.probe && typeof m.probe.rss === 'number' ? Math.round(m.probe.rss / 1e6) + ' MB rss, heap ' + Math.round(m.probe.heapUsed / 1e6) + ' MB' : JSON.stringify(m.probe)) +
      ', app process ' + (m.app && m.app.rssMB ? m.app.rssMB + ' MB' : JSON.stringify(m.app)) : '-');
    if (P.memory) { out.push('memory at the start: ' + mem(P.memory.start)); out.push('memory at the end:   ' + mem(P.memory.end)); }
    out.push('  ' + pad('n', 4) + pad('channel', 18) + pad('kind', 6) + pad('result', 26) + pad('zapMs', 7) + pad('prepMs', 7) + pad('retry', 6) + pad('req gap', 8) + pad('SETUP gap', 10) + 'RTSP (ms after the request: method status rtt)');
    for (const c of P.changes || []) {
      const rt = (c.rtsp || []).map((x) => x[0] + ':' + x[1] + ' ' + (x[2] === null ? 'NO ANSWER' : x[2] + ' ' + x[3])).join(', ');
      out.push('  ' + pad(c.n, 4) + pad(c.channel ? c.channel.name : '-', 18) + pad(c.kind, 6) + pad(c.result + (c.error ? ' ' + c.error.code : ''), 26) + pad(c.zapMs, 7) + pad(c.prepareMs, 7) +
        pad(c.retries === undefined ? (c.retried ? 'yes' : '-') : c.retries, 6) + pad(c.requestGapMs, 8) + pad(c.setupGapMs, 10) + rt);
    }
  }
  if (r.summary) out.push('run: ' + JSON.stringify(r.summary.requests) + ', SETUPs ' + r.summary.setups + ', min SETUP gap ' + r.summary.setupGapMinMs + ' ms, below 4.5 s ' + r.summary.setupGapsBelowGap + ', unanswered ' + JSON.stringify(r.summary.unanswered));
  if (r.stopRule) out.push('STOP RULE: ' + JSON.stringify(r.stopRule));
  return out;
}

function readalong(r) {
  const out = [head(r)];
  const p = (r.parts || {}).p, v = (r.parts || {}).v;
  const note = (x) => (x.skipped ? ': SKIPPED, ' + x.skipped : '') + (x.error ? ': ' + x.error : '');
  out.push('channels: ' + (r.channels || []).map((c) => c.name + ' (' + c.mux + ')').join(', '));
  if (p) {
    out.push('p. the picture smaller' + note(p));
    out.push('  tunes: ' + (p.tunes || []).map((t) => t.label + ' ' + t.channel.name + ' ' + t.result + ', zapMs ' + t.zapMs + ', rect ' + (t.display ? t.display.rect.join(',') : '-')).join('; '));
    out.push('  answers: ' + (p.answers || []).map((a) => a.q + '=' + (a.answer || '(none)')).join(', '));
    out.push('  ' + pad('to', 7) + pad('object', 8) + pad('setDisplayRect', 34) + pad('call ms', 9) + pad('holds/ms', 10) + pad('clock behind', 14) + pad('longest frame', 15) + 'player errors');
    for (const s of p.switches || []) {
      out.push('  ' + pad(s.to, 7) + pad(s.object ? 'moved' : '-', 8) + pad(s.results ? s.results.rect : '-', 34) + pad(s.callMs, 9) + pad(s.holds + '/' + s.holdMs, 10) + pad(s.clockBehindMs, 14) + pad(s.maxFrameMs, 15) + s.errors);
    }
  }
  if (v) {
    out.push('v. how long before its picture a subtitle is there (ms)' + note(v));
    out.push('  ' + pad('channel', 18) + pad('kind', 10) + pad('result', 15) + pad('s', 5) + pad('texts', 7) + pad('by pts', 8) + pad('min', 7) + pad('p10', 7) + pad('median', 8) + pad('max', 7) + pad('next there', 12) + pad('holds', 7) + 'with the words?');
    for (const s of v.stretches || []) {
      const u = s.summary || {}, a = u.aheadMs || {};
      out.push('  ' + pad(s.channel.name, 18) + pad(s.kind, 10) + pad(s.result, 15) + pad(s.seconds, 5) + pad(u.texts, 7) + pad(a.n, 8) + pad(a.min, 7) + pad(a.p10, 7) + pad(a.median, 8) + pad(a.max, 7) +
        pad(s.summary ? u.nextThere + ' of ' + u.nextOf : '-', 12) + pad(s.holds, 7) + (s.answer ? s.answer.answer || '(no answer)' : '-'));
    }
  }
  if (r.box) out.push('box stopped answering: ' + JSON.stringify(r.box).slice(0, 500));
  return out;
}

function lines(r) {
  // the reports recorded before the app was renamed have the kinds fritztv-e3-…
  const kind = String(r.kind).replace(/^fritztv-/, 'fritizen-');
  const out = kind === 'fritizen-e3-gap' ? gap(r) : kind === 'fritizen-e3-c' ? roundC(r) : kind === 'fritizen-e3-zap' ? zap(r) : kind === 'fritizen-e3-readalong' ? readalong(r) : roundB(r);
  // the page waited for the service (not the box): FTV_E3U run.serviceTrouble
  if (r.serviceWaits && r.serviceWaits.length) out.push('waited for the service: ' + JSON.stringify(r.serviceWaits).slice(0, 800));
  if (r.rtsp && r.rtsp.lostWithService && r.rtsp.lostWithService.length) out.push('RTSP requests whose answer went with an ended service (not counted against the box): ' + JSON.stringify(r.rtsp.lostWithService));
  out.push('service at the end: ' + JSON.stringify(r.service && r.service.status ? r.service.status.state : r.box ? r.box.status : null) +
    '; page errors: ' + ((r.errors || []).length ? JSON.stringify(r.errors).slice(0, 400) : 'none') + '; visibility ' + JSON.stringify(r.visibility || []) +
    '; keys ' + (r.keys || []).length + '; interrupted ' + JSON.stringify((r.interrupted || []).map((x) => x.part + ' ' + x.reason)));
  return out;
}

module.exports = { lines };

if (require.main === module) {
  const args = process.argv.slice(2);
  if (!args[0]) { process.stderr.write('usage: node dev/e3/summary-u.js <report.json> [--part a|b|c|d|s1|s2|h|s|k|z|p|v]\n'); process.exitCode = 2; return; }
  const r = JSON.parse(fs.readFileSync(args[0], 'utf8'));
  const pi = args.indexOf('--part');
  if (pi >= 0) { process.stdout.write(JSON.stringify((r.parts || {})[args[pi + 1]] || null, null, 2) + '\n'); return; }
  process.stdout.write(lines(r).join('\n') + '\n');
}
