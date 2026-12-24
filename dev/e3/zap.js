// SPDX-License-Identifier: GPL-3.0-or-later
// E3 zap run on the TV (dev only; the page of the package tools/tv-e3.sh zap builds, never part
// of the app). 100 channel changes across multiplexes, unattended: one channel per multiplex (TV
// and radio, the ones that played in earlier rounds first), in turn, so that every change is the
// service's TEARDOWN + SETUP + PLAY on another multiplex. A change is sent once the previous
// channel plays or failed (the engine's own limit ends every tune) and at least 4.5 s after the
// previous tune request; "tune request" is the SETUP the service sends the box. As on the gap
// page (dev/e3/gap.js), the page reads the service's own log (GET /log every 250 ms,
// FTV_E3U.rtspLog) and sends a change no earlier than 4.5 s after the newest SETUP in that log,
// only once the previous change's SETUP is in the log and every request in it has its answer.
// The engine's minTuneGapMs is 4000; the page's gap is 4.5 s (never scaled).
// Stop rule (the gap page's): the first RTSP request without an answer within 3 s, the first
// BOX_UNREACHABLE the box caused, a SETUP gap below 4.5 s or a change whose SETUP does not show
// within 5 s ends the run at once: no further tune; one stop to the engine; the screen says
// "Messung beendet"; the service's log is read for 8 more seconds, one status check, the report.
// A failed request to the service (/log, /status) is not the box's: the page waits for the
// service (at most 30 s, FTV_E3U run.serviceTrouble) and goes on, or ends ("service").
// Per change: the channel and its kind (radio, HD, SD), the result, zapMs, the error if any, the
// engine's retries, every RTSP request with its answer. Per channel kind: zapMs (min, median,
// mean, 90th percentile, max). Memory at the start and the end: the TV's free memory
// (tizen.systeminfo), the page's JS heap (rounded on this browser), the service's (the service
// probe dev/e3/service-probe.js, the package's service entry, on 127.0.0.1:8799, and /status).
// A channel the box sends scrambled is replaced by the next channel of its multiplex (or the
// multiplex is left out). OK or Back ends the run (stop, report). Hidden: the stream is stopped;
// shown again or started again within 30 minutes, the run starts its changes anew.
// window.FTV_E3 = { report, timeScale (unused: nothing here is scaled), changes (100), probe }.
// ES2017, classic script.
(function () {
  'use strict';
  var U = window.FTV_E3U;
  var run = U.run({ kind: 'fritizen-e3-zap', name: '100 Senderwechsel', storeKey: 'ftv.e3.zap', limitMs: 25 * 60000, parts: ['z'] });
  var C = run.C, R = run.R, brief = U.brief, errText = U.errText;
  var GAP_MS = 4500;          // between two tune requests: never below, never scaled
  var MARGIN_MS = 3;          // the log's times are whole milliseconds
  var NO_ANSWER_MS = 3000;
  var POLL_MS = 250;
  var SETTLE_MS = 25000;      // to playing or error (the engine's own limit is 16 s from POST /tune)
  var SETUP_WAIT_MS = 5000;
  var AFTER_STOP_MS = 8000;
  var N = C.changes || 100;
  var PROBE = String(C.probe || 'http://127.0.0.1:8799').replace(/\/$/, '');
  var M = U.meter(run, { probe: PROBE, appId: C.appId || 'Fritizen01.Fritizen', appComm: C.appComm });
  R.rules = { gapMs: GAP_MS, marginMs: MARGIN_MS, noAnswerMs: NO_ANSWER_MS, pollMs: POLL_MS, settleMs: SETTLE_MS, setupWaitMs: SETUP_WAIT_MS, afterStopMs: AFTER_STOP_MS, changes: N, engineGapMs: 4000 };
  var rotation = null;        // [{ mux, channels: [...], at }] one entry per multiplex
  var changes = [];           // the records of this page load, in order
  var stopWatch = null;

  function line(text) { run.line(text, false); }
  function kindOf(ch, tracks) {
    if (ch.kind === 'radio') return 'radio';
    if (tracks && tracks.video && typeof tracks.video.height === 'number') return tracks.video.height >= 720 ? 'HD' : 'SD';
    return /\bHD\b/i.test(ch.name) ? 'HD' : 'SD';
  }

  // ---- the SETUPs in the service's log (as dev/e3/gap.js)

  function setupsOfRun() { return run.rtsp.of('SETUP'); }
  function newestSetupAt() {
    var all = run.rtsp.reqs.filter(function (r) { return r.method === 'SETUP'; });
    return all.length ? all[all.length - 1].t : null;
  }
  function assignSetups() {
    var reqs = setupsOfRun();
    changes.forEach(function (c, i) {
      if (c.setupAtMs || !c.sentAtMs) return;
      var next = changes[i + 1];
      for (var k = 0; k < reqs.length; k++) {
        var r = reqs[k];
        if (!r.change && r.t >= c.sentAtMs && (!next || r.t < next.sentAtMs)) { r.change = c.n; c.setupAtMs = r.t; break; }
      }
    });
  }
  run.boxRule = function () {
    assignSetups();
    var s = setupsOfRun();
    for (var i = 1; i < s.length; i++) {
      if (s[i].t - s[i - 1].t < GAP_MS) return 'two SETUPs ' + (s[i].t - s[i - 1].t) + ' ms apart in the service log (less than ' + GAP_MS + ' ms)';
    }
    return null;
  };

  // ---- memory

  async function memory() {
    var out = { at: run.rel(), tvFree: null, jsHeap: null, service: null, probe: null };
    try { out.tvFree = tizen.systeminfo.getAvailableMemory(); } catch (e) { out.tvFree = null; }
    try { if (performance && performance.memory) out.jsHeap = { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize }; } catch (e) { out.jsHeap = null; }
    var st = await run.svcGet('/status', 3000);
    out.service = st && st.json ? st.json.memory || null : { error: st ? st.error : 'no answer' };
    var p = await M.probeGet('/probe', 3000);
    out.probe = p.ok && p.json.mem ? { rss: p.json.mem.rss, heapUsed: p.json.mem.heapUsed, external: p.json.mem.external, maxRssKB: p.json.mem.maxRssKB, via: p.json.mem.via, errors: p.json.mem.errors } : { error: p.ok ? 'no mem' : p.error };
    var a = await M.appReading();
    out.app = a && !a.error ? { pid: a.pid, rssMB: Math.round(a.rssPages * 4096 / 1e5) / 10 } : a;
    return out;
  }

  // ---- one change

  function nextChannel(i) {
    var e = rotation[i % rotation.length];
    return e.channels[e.at];
  }
  async function change(n, ch) {
    var prev = changes.length ? changes[changes.length - 1] : null;
    var rec = { n: n, channel: brief(ch), sentAt: null, sentAtMs: null, setupAtMs: null, guard: null };
    var w0 = Date.now();
    if (prev) {
      var seen = await run.waitFor(function () { assignSetups(); return prev.setupAtMs || null; }, SETUP_WAIT_MS, 50);
      if (!seen && run.svcChangedSince(prev.svc)) {
        // the service went away meanwhile (its log with it, or the tune never reached the box):
        // not the box's. Wait for it, look once more; still missing is recorded, not a verdict
        if (!(await run.serviceTrouble('the SETUP of change ' + prev.n + ' is not in the log; the service went away meanwhile'))) run.check();
        seen = await run.waitFor(function () { assignSetups(); return prev.setupAtMs || null; }, SETUP_WAIT_MS, 50);
        if (!seen) prev.setupMissing = 'not in the service log: the service went away or was replaced meanwhile';
      } else if (!seen) { run.end('box', 'the SETUP of change ' + prev.n + ' did not show in the service log within ' + SETUP_WAIT_MS + ' ms'); run.check(); }
    }
    var last = newestSetupAt();
    var due = Math.max(prev ? prev.sentAtMs + GAP_MS : run.lastTuneAt + GAP_MS, last !== null ? last + GAP_MS + MARGIN_MS : 0);
    if (due > Date.now()) await run.sleep(due - Date.now());
    var pendingMs = await run.noPending(NO_ANSWER_MS);
    var why = run.boxRule();
    if (why) { run.end('box', why); run.check(); }
    var last2 = newestSetupAt();
    if (last2 !== null && Date.now() < last2 + GAP_MS + MARGIN_MS) await run.sleep(last2 + GAP_MS + MARGIN_MS - Date.now());
    rec.guard = { waitedMs: Date.now() - w0, waitedForAnswersMs: pendingMs, afterPrevRequestMs: prev ? Date.now() - prev.sentAtMs : null, afterNewestSetupMs: last2 !== null ? Date.now() - last2 : null };
    rec.mark = run.msgs.length;
    run.lastTuneAt = Date.now();
    rec.sentAtMs = run.lastTuneAt;
    rec.sentAt = run.rel();
    rec.svc = run.svcMark();
    changes.push(rec);
    run.eng.send('tune', { channelId: ch.id });
    run.tunedId = ch.id;
    return rec;
  }

  async function zapPart(P) {
    P.changes = [];
    P.memory = { start: await memory() };
    P.replaced = [];
    for (var i = 0; i < N; i++) {
      var ch = nextChannel(i);
      var rec = await change(i + 1, ch);
      P.changes.push(rec);
      await run.waitFor(function () { return run.phaseSince(rec.mark, ch.id); }, SETTLE_MS);
      takeRetries(rec);
      var res = run.phaseSince(rec.mark, ch.id);
      var err = run.lastOf('error', ch.id, rec.mark);
      // a scrambled channel: the next one of its multiplex from now on
      if (err && err.code === 'SCRAMBLED') {
        var e = rotation[i % rotation.length];
        P.replaced.push({ n: rec.n, mux: e.mux, channel: ch.name });
        if (e.at + 1 < e.channels.length) e.at += 1;
        else if (rotation.length > 2) rotation.splice(i % rotation.length, 1);
      }
      if (res === 'error') run.tunedId = null;
      if (i % 10 === 9) {
        finalize();
        run.save();
        var s = summary(P.changes);
        line('Messung läuft: ' + (i + 1) + ' von ' + N + ' Senderwechseln. OK oder Zurück beendet sie.');
        run.progress((i + 1) + ' Wechsel: ' + s.playing + ' liefen, Fehler ' + JSON.stringify(s.errorCodes) + ', Umschaltzeit ' + JSON.stringify(s.zapMsAll), s);
      }
    }
    var lastRec = P.changes[P.changes.length - 1];
    await run.waitFor(function () { return run.phaseSince(lastRec.mark, lastRec.channel.id); }, SETTLE_MS);
    await run.sleep(1500);
    takeRetries(lastRec);
    finalize();
    P.memory.end = await memory();
    P.summary = summary(P.changes);
    run.save();
  }

  // the engine's own account of a change's AVPlay retries, read when the change has settled (and
  // before the next one is sent, so the engine's current tune is this change's). A retry on the
  // open session sends no new phase, so the phases cannot tell. retryLog[i].prepareMs is the
  // failed attempt's prepare; the record's prepareMs (firstFrame) is the attempt that ran.
  function takeRetries(rec) {
    var cur = null;
    try { cur = run.eng.real.current(); } catch (e) { cur = null; }
    if (!cur || cur.channelId !== rec.channel.id) return;
    rec.engine = {
      gen: cur.gen, prepRetries: cur.prepRetries,
      retryLog: (cur.retryLog || []).map(function (r) { return { n: r.n, at: r.at, stage: r.stage, error: r.error, prepareMs: r.prepareMs === undefined ? null : r.prepareMs, result: r.result, answeredAt: r.answeredAt === undefined ? null : r.answeredAt }; })
    };
  }
  function retriesOf(c, ff) {
    if (c.engine && typeof c.engine.prepRetries === 'number') return { n: c.engine.prepRetries, by: 'engine tune record' };
    if (ff && typeof ff.retries === 'number') return { n: ff.retries, by: 'firstFrame' };
    var m = c.error && /\(after (\d+) retry\)/.exec(String(c.error.detail || ''));
    if (m) return { n: Number(m[1]), by: 'error detail' };
    return { n: null, by: 'unknown' };
  }

  // results per change, from the messages between its request and the next one's
  function finalize() {
    assignSetups();
    var setups = setupsOfRun();
    for (var i = 0; i < changes.length; i++) {
      var c = changes[i], next = changes[i + 1];
      var upto = next ? next.mark : run.msgs.length;
      var res = null;
      for (var k = c.mark; k < upto; k++) {
        var m = run.msgs[k];
        if (m[1] === 'state' && m[2].channelId === c.channel.id && (m[2].phase === 'playing' || m[2].phase === 'error')) { res = m[2].phase; break; }
      }
      c.result = res || (next ? 'cut by the next change' : 'timeout');
      c.phases = run.phasesSince(c.mark, c.sentAt, upto);
      var ff = run.lastOf('firstFrame', c.channel.id, c.mark, upto);
      c.zapMs = ff ? ff.zapMs : null;
      c.prepareMs = ff && ff.prepareMs !== undefined ? ff.prepareMs : null;
      c.method = ff ? ff.method : null;
      var tr = run.lastOf('tracks', c.channel.id, c.mark, upto);
      c.kind = kindOf(c.channel, tr);
      c.error = run.lastOf('error', c.channel.id, c.mark, upto);
      var h = null;
      try { h = run.eng.real.snapshot().history.filter(function (x) { return x.name === c.channel.name && x.requestedAt === undefined; }); } catch (e) { h = null; }
      var until = next ? next.sentAtMs : Infinity;
      c.rtsp = run.rtsp.reqs.filter(function (r) { return !r.before && r.t >= c.sentAtMs && r.t < until; })
        .map(function (r) { return [r.t - c.sentAtMs, r.method, r.code, r.rttMs]; });
      c.setupAfterRequestMs = c.setupAtMs ? c.setupAtMs - c.sentAtMs : null;
      var si = setups.map(function (r) { return r.t; }).indexOf(c.setupAtMs);
      c.setupGapMs = si > 0 ? c.setupAtMs - setups[si - 1].t : null;
      c.requestGapMs = i > 0 ? c.sentAtMs - changes[i - 1].sentAtMs : null;
      var rt = retriesOf(c, ff);
      c.retries = rt.n;
      c.retriesBy = rt.by;
      c.retried = rt.n === null ? null : rt.n > 0;
    }
    // the engine's retries per tune (its history, newest last)
    try {
      var hist = run.eng.real.snapshot().history;
      var byGen = {};
      hist.forEach(function (x) { byGen[x.gen] = x; });
      R.engineHistoryTail = hist.slice(-5).map(function (x) { return { gen: x.gen, name: x.name, error: x.error, prepRetries: x.prepRetries, retryLog: x.retryLog }; });
    } catch (e) { /* ignore */ }
  }
  function dist(v) {
    if (!v.length) return null;
    var s = v.slice().sort(function (a, b) { return a - b; });
    function q(p) { return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]; }
    return { n: s.length, min: s[0], median: q(0.5), mean: U.mean(s), p90: q(0.9), max: s[s.length - 1] };
  }
  function summary(cs) {
    var kinds = {};
    cs.forEach(function (c) {
      var k = c.kind || 'unknown';
      if (!kinds[k]) kinds[k] = { changes: 0, playing: 0, errors: 0, zap: [] };
      kinds[k].changes += 1;
      if (c.result === 'playing') kinds[k].playing += 1;
      if (c.error) kinds[k].errors += 1;
      if (typeof c.zapMs === 'number') kinds[k].zap.push(c.zapMs);
    });
    Object.keys(kinds).forEach(function (k) { kinds[k].zapMs = dist(kinds[k].zap); delete kinds[k].zap; });
    var codes = {};
    cs.forEach(function (c) { if (c.error) codes[c.error.code] = (codes[c.error.code] || 0) + 1; });
    var sg = cs.map(function (c) { return c.setupGapMs; }).filter(function (v) { return typeof v === 'number'; });
    var rg = cs.map(function (c) { return c.requestGapMs; }).filter(function (v) { return typeof v === 'number'; });
    var zap = cs.map(function (c) { return c.zapMs; }).filter(function (v) { return typeof v === 'number'; });
    return {
      changes: cs.length, playing: cs.filter(function (c) { return c.result === 'playing'; }).length,
      results: cs.reduce(function (a, c) { a[c.result] = (a[c.result] || 0) + 1; return a; }, {}),
      errorCodes: codes, errors: cs.filter(function (c) { return c.error; }).map(function (c) { return [c.n, c.channel.name, c.error.code, String(c.error.detail || '').slice(0, 160)]; }),
      retried: cs.filter(function (c) { return c.retried; }).map(function (c) { return [c.n, c.channel.name, c.retries, c.result, c.zapMs]; }),
      perKind: kinds, zapMsAll: dist(zap), setupGapMs: dist(sg), requestGapMs: dist(rg), setupGapsBelowGap: sg.filter(function (g) { return g < GAP_MS; }).length,
      muxes: rotation ? rotation.map(function (e) { return e.mux; }) : null
    };
  }
  function runSummary() {
    var all = run.rtsp.reqs.filter(function (r) { return !r.before; });
    var by = {};
    all.forEach(function (r) { var k = r.method; by[k] = by[k] || { n: 0, answered: 0, codes: {} }; by[k].n += 1; if (r.code !== null) { by[k].answered += 1; by[k].codes[r.code] = (by[k].codes[r.code] || 0) + 1; } });
    var s = setupsOfRun().map(function (r) { return r.t; });
    var gaps = s.slice(1).map(function (t, i) { return t - s[i]; });
    return {
      requests: by, setups: s.length, setupGapMinMs: gaps.length ? Math.min.apply(null, gaps) : null, setupGapsBelowGap: gaps.filter(function (g) { return g < GAP_MS; }).length,
      unanswered: all.filter(function (r) { return r.code === null; }).map(function (r) { return [r.t - run.t0, r.method]; }),
      zap: R.parts.z ? R.parts.z.summary || null : null
    };
  }
  // the report keeps the per-change records slim
  function slim() {
    if (!R.parts.z || !R.parts.z.changes) return;
    R.parts.z.changes.forEach(function (c) { delete c.mark; delete c.svc; });
  }

  // ---- the ends

  async function stopRuleEnd() {
    var e = run.ended;
    if (stopWatch) stopWatch();
    run.setPhase('ending');
    var detail = String(e.detail || '');
    var serviceDown = /without an answer \(|\/status|status check/.test(detail) && !/^RTSP/.test(detail);
    var text = 'Messung beendet: ' + (serviceDown ? 'Der Dienst der App hat nicht geantwortet.' : /SETUPs .* apart/.test(detail) ? 'Zwei Senderwechsel lagen zu dicht beieinander.' : 'Die FRITZ!Box hat nicht rechtzeitig geantwortet.');
    line(text);
    var decided = Date.now();
    var first = null;
    run.rtsp.reqs.forEach(function (r) { if (!first && !r.before && r.code === null) first = r; });
    R.stopRule = { reason: detail, at: e.at, part: e.part, lastChange: changes.length ? changes[changes.length - 1].n : null };
    R.stopRule.firstUnanswered = first ? { t: first.t - run.t0, method: first.method, uri: first.uri, session: first.session } : null;
    try { run.eng.send('stop', {}); } catch (x) { /* ignore */ }
    run.tunedId = null;
    R.stopRule.stopSentAt = run.rel();
    if (!serviceDown) {
      var until = Date.now() + AFTER_STOP_MS;
      while (Date.now() < until) { if (!(await run.rtsp.poll(2500))) break; await U.sleep(500); }
    }
    finalize();
    var firstIdx = first ? run.rtsp.reqs.indexOf(first) : -1;
    function count(keep) {
      var out = { total: 0 };
      run.rtsp.reqs.forEach(function (r, i) { if (!r.before && keep(r, i)) { out.total += 1; out[r.method] = (out[r.method] || 0) + 1; } });
      return out;
    }
    R.stopRule.requestsAfterFailure = count(function (r, i) { return first ? i > firstIdx : r.t >= decided; });
    R.stopRule.requestsAfterStopDecision = count(function (r) { return r.t >= decided; });
    R.stopRule.decidedAfterFailureMs = first ? decided - first.t : null;
    var st = serviceDown ? null : await run.svcGet('/status', 4000);
    if (R.parts.z && R.parts.z.changes) R.parts.z.summary = summary(R.parts.z.changes);
    if (R.parts.z && !serviceDown) R.parts.z.memory = Object.assign({}, R.parts.z.memory || {}, { end: await memory() });
    R.summary = runSummary();
    slim();
    R.error = 'stop rule: ' + detail;
    await run.close({ reason: 'stop rule', status: st ? run.statusBrief(st) : { skipped: 'the service did not answer' }, line: text });
  }

  async function normalEnd(reason) {
    if (stopWatch) stopWatch();
    run.setPhase('ending');
    line('Messung wird beendet …');
    await run.stopEngine();
    await U.sleep(1500);
    await run.rtsp.poll(2500);
    finalize();
    if (R.parts.z && R.parts.z.changes && !R.parts.z.summary) R.parts.z.summary = summary(R.parts.z.changes);
    var st = await run.svcGet('/status', 4000);
    R.summary = runSummary();
    slim();
    await run.close({ reason: reason, status: run.statusBrief(st), logTail: true, line: reason === 'service' ? 'Messung beendet: Der Dienst der App antwortet nicht.' : 'Messung beendet.' });
  }

  // ---- the run

  async function main() {
    var saved = run.begin();
    line('Messung wird vorbereitet …');
    run.createEngine();
    run.progress(saved ? '100 Senderwechsel beginnen neu (vorher unterbrochen)' : '100 Senderwechsel gestartet', { build: run.BUILD, ua: R.ua, resumed: !!saved });
    run.setPhase('running');
    var minutes = Math.round(N * 5.5 / 60);
    line('Messung läuft (' + N + ' Senderwechsel), etwa ' + minutes + ' Minuten. OK oder Zurück beendet sie.');
    var ok = await run.loadList();
    if (!ok) { run.end('box', 'channel list fetch failed: ' + JSON.stringify(R.list)); run.check(); }
    // one entry per multiplex: the channels that played in earlier rounds first, then the
    // others of each multiplex in list order (TV and radio)
    var all = run.channels.channels;
    var known = [/^das erste hd$/i, /^prosieben$/i, /^qvc\s*hd$/i, /^lilo\.?\s*tv$/i, /^bayern\s*1$/i, /^wedotv\s*movies\s*hd$/i, /^zdf hd$/i, /^bayern\s*2$/i];
    var byMux = {}, order = [];
    function add(c) {
      if (!c) return;
      if (!byMux[c.mux]) { byMux[c.mux] = { mux: c.mux, channels: [], at: 0 }; order.push(c.mux); }
      if (byMux[c.mux].channels.indexOf(c) < 0) byMux[c.mux].channels.push(c);
    }
    known.forEach(function (re) { all.forEach(function (c) { if (re.test(c.name)) add(c); }); });
    all.forEach(add);
    rotation = order.map(function (m) { return byMux[m]; });
    R.channels = rotation.map(function (e) { return { mux: e.mux, first: brief(e.channels[0]), count: e.channels.length }; });
    run.progress(rotation.length + ' Multiplexe: ' + rotation.map(function (e) { return e.channels[0].name; }).join(', '), R.channels);
    if (rotation.length < 2) { R.error = 'fewer than two multiplexes among the channels'; run.end('failure', R.error); run.check(); }
    if (!(await run.boxCheck(NO_ANSWER_MS))) run.check();
    var st = await run.statusCheck('the status check at the start');
    R.service = { atStart: run.statusBrief(st) };
    run.eng.real.configure({ minTuneGapMs: 4000 });
    R.options = run.eng.real.options();
    if (!(await run.boxCheck(NO_ANSWER_MS))) run.check();
    stopWatch = run.watchBox(POLL_MS, NO_ANSWER_MS);
    run.part = 'z';
    R.parts.z = { id: 'z', startedAt: new Date().toISOString(), startedAtRel: run.rel() };
    await zapPart(R.parts.z);
    R.parts.z.endedAt = run.rel();
    R.done.push('z');
    run.save();
    var s = R.parts.z.summary;
    await run.progress('fertig: ' + s.playing + ' von ' + s.changes + ' liefen, Fehler ' + JSON.stringify(s.errorCodes) + ', Umschaltzeit ' + JSON.stringify(s.zapMsAll), s);
    run.part = null;
    await normalEnd('all changes');
  }

  function boot() {
    main().catch(function (e) {
      if (e !== run.ENDED) {
        R.errors.push([run.rel(), 'run: ' + errText(e) + ' ' + String(e && e.stack || '').slice(0, 600)]);
        R.error = 'run failed: ' + errText(e);
        if (!run.ended) run.end('failure', R.error);
      }
      var why = run.ended ? run.ended.reason : 'failure';
      var p = why === 'box' ? stopRuleEnd() : why === 'hidden' ? run.interrupted() : normalEnd(why);
      p.catch(function (x) { R.errors.push([run.rel(), 'end: ' + errText(x)]); });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
