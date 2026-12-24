// SPDX-License-Identifier: GPL-3.0-or-later
// E3 tune-gap run on the TV (dev only; the page of the package tools/tv-e3.sh gap builds, never
// part of the app). Channel changes 2 s apart, the shortest gap a client may use
// (docs/fritzbox.md §5); unattended:
//   series 1: 10 changes across different multiplexes, each sent once the previous channel
//             plays (or failed) and at least 2 s after the previous tune request;
//   a pause of 20 s (the last channel plays on);
//   series 2: 10 changes, each sent 2 s after the previous tune request whatever the state (the
//             previous tune is then usually cut off while AVPlay still prepares).
// "Tune request" is the SETUP the service sends the box. The page reads the service's own log
// (GET /log every 250 ms, FTV_E3U.rtspLog) and sends a change no earlier than 2 s after the
// newest SETUP in that log and 2 s after its own previous request, only once the previous
// change's SETUP is in the log and every request in it has its answer (so no tune waits at the
// service behind a request the box may not answer); it checks every gap between two SETUPs. The engine's
// minTuneGapMs is 2000 (its floor); a change is the service's TEARDOWN + SETUP + PLAY.
// Stop rule: the first RTSP request without an answer within 3 s, the first BOX_UNREACHABLE, the
// first failed status check (a /log or /status request without an answer), a SETUP gap below
// 2 s or a change whose SETUP does not show within 5 s ends the run at once: no further tune;
// one stop to the engine (the service then drops a tune still waiting for its SETUP and ends the
// session; it does not retry a SETUP); the screen says "Messung beendet"; the service's log is
// read for 8 more seconds (what the service still sent the box, for the report), one status
// check, the report.
// Per change: every RTSP request with its answer (status, round trip) from the service's log, the
// engine's phases, the error if any, zapMs where a picture came, the guard (how long the page
// waited and why). OK or Back ends the run (stop, report). Hidden: the stream is stopped; shown
// again or started again within 30 minutes, the run goes on with the series not done.
// window.FTV_E3 = { report, timeScale (the 20 s pause only), changes (10) }. ES2017, classic script.
(function () {
  'use strict';
  var U = window.FTV_E3U;
  var run = U.run({ kind: 'fritizen-e3-gap', name: 'Abstand 2 s', storeKey: 'ftv.e3.gap', limitMs: 10 * 60000, parts: ['s1', 's2'] });
  var C = run.C, R = run.R, T = run.T, brief = U.brief, errText = U.errText;
  var GAP_MS = 2000;          // between two tune requests: never below, never scaled
  var MARGIN_MS = 3;          // the log's times are whole milliseconds
  var NO_ANSWER_MS = 3000;
  var POLL_MS = 250;
  var PLAY_WAIT_MS = 15000;
  var SETUP_WAIT_MS = 5000;
  var PAUSE_MS = T(20000);
  var AFTER_STOP_MS = 8000;
  var N = C.changes || 10;
  R.rules = { gapMs: GAP_MS, marginMs: MARGIN_MS, noAnswerMs: NO_ANSWER_MS, pollMs: POLL_MS, playWaitMs: PLAY_WAIT_MS, setupWaitMs: SETUP_WAIT_MS, pauseMs: PAUSE_MS, afterStopMs: AFTER_STOP_MS, changes: N, engineGapMs: 2000 };
  var list = null;            // the channels, one per multiplex
  var changes = [];           // the records of this page load, in order
  var stopWatch = null;       // ends the polling of the service's log

  function line(text) { run.line(text, false); }

  // ---- the SETUPs in the service's log

  function setupsOfRun() { return run.rtsp.of('SETUP'); }
  function newestSetupAt() {
    var all = run.rtsp.reqs.filter(function (r) { return r.method === 'SETUP'; });
    return all.length ? all[all.length - 1].t : null;
  }
  // the first SETUP at or after a change's request (and before the next one's) is its SETUP
  function assignSetups() {
    var reqs = setupsOfRun();
    changes.forEach(function (c, i) {
      if (c.setupAtMs || !c.sentAtMs) return;
      var next = changes[i + 1];
      for (var k = 0; k < reqs.length; k++) {
        var r = reqs[k];
        if (!r.change && r.t >= c.sentAtMs && (!next || r.t < next.sentAtMs)) { r.change = c.series + '.' + c.n; c.setupAtMs = r.t; break; }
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

  // ---- one change

  async function change(series, n, ch) {
    var prev = changes.length ? changes[changes.length - 1] : null;
    var rec = { series: series, n: n, channel: brief(ch), guard: null, sentAt: null, sentAtMs: null, setupAtMs: null };
    var w0 = Date.now();
    if (prev) {
      // the previous change's SETUP must be in the service's log first
      var seen = await run.waitFor(function () { assignSetups(); return prev.setupAtMs || null; }, SETUP_WAIT_MS, 50);
      if (!seen && run.svcChangedSince(prev.svc)) {
        // the service went away meanwhile: not the box's (as dev/e3/zap.js)
        if (!(await run.serviceTrouble('the SETUP of change ' + prev.series + '.' + prev.n + ' is not in the log; the service went away meanwhile'))) run.check();
        seen = await run.waitFor(function () { assignSetups(); return prev.setupAtMs || null; }, SETUP_WAIT_MS, 50);
        if (!seen) prev.setupMissing = 'not in the service log: the service went away or was replaced meanwhile';
      } else if (!seen) { run.end('box', 'the SETUP of change ' + prev.series + '.' + prev.n + ' did not show in the service log within ' + SETUP_WAIT_MS + ' ms'); run.check(); }
      // the previous tune as it is now (series 2: usually still preparing)
      run.facts(prev, run.msgs.length);
    }
    var last = newestSetupAt();
    var due = Math.max(prev ? prev.sentAtMs + GAP_MS : run.lastTuneAt + GAP_MS, last !== null ? last + GAP_MS + MARGIN_MS : 0);
    if (due > Date.now()) await run.sleep(due - Date.now());
    // a fresh look at the log right before the request: every request answered (a tune is never
    // queued at the service behind one the box may not answer), no newer SETUP
    var pendingMs = await run.noPending(NO_ANSWER_MS);
    var why = run.boxRule();
    if (why) { run.end('box', why); run.check(); }
    var last2 = newestSetupAt();
    if (last2 !== null && Date.now() < last2 + GAP_MS + MARGIN_MS) await run.sleep(last2 + GAP_MS + MARGIN_MS - Date.now());
    rec.guard = {
      waitedMs: Date.now() - w0, waitedForAnswersMs: pendingMs, prevSetupSeenAfterMs: prev && prev.setupAtMs ? prev.setupAtMs - prev.sentAtMs : null,
      afterPrevRequestMs: prev ? Date.now() - prev.sentAtMs : null, afterNewestSetupMs: last2 !== null ? Date.now() - last2 : null
    };
    rec.mark = run.msgs.length;
    run.lastTuneAt = Date.now();
    rec.sentAtMs = run.lastTuneAt;
    rec.sentAt = run.rel();
    rec.requestedAt = rec.sentAt;
    rec.svc = run.svcMark();
    changes.push(rec);
    run.eng.send('tune', { channelId: ch.id });
    run.tunedId = ch.id;
    return rec;
  }

  async function series(id, offset) {
    var P = R.parts[id];
    P.changes = [];
    for (var i = 0; i < N; i++) {
      var ch = list[(offset + i) % list.length];
      var rec = await change(id, i + 1, ch);
      P.changes.push(rec);
      if (id === 's1') {
        await run.waitFor(function () { return run.phaseSince(rec.mark, ch.id); }, PLAY_WAIT_MS);
        run.facts(rec);
      }
      run.save();
    }
    // the last change of the series: its result
    var lastRec = P.changes[P.changes.length - 1];
    await run.waitFor(function () { return run.phaseSince(lastRec.mark, lastRec.channel.id); }, PLAY_WAIT_MS);
    run.facts(lastRec);
    finalize();
    P.summary = seriesSummary(P.changes);
    run.save();
  }

  // results per change, from the messages between its request and the next one's, and its RTSP
  // requests from the service's log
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
      c.firstFrame = ff;
      c.error = run.lastOf('error', c.channel.id, c.mark, upto);
      var until = next ? next.sentAtMs : Infinity;
      c.rtsp = run.rtsp.reqs.filter(function (r) { return !r.before && r.t >= c.sentAtMs && r.t < until; })
        .map(function (r) { return { tMs: r.t - c.sentAtMs, method: r.method, code: r.code, reason: r.reason, rttMs: r.rttMs, answeredAfterMs: r.answeredAt ? r.answeredAt - c.sentAtMs : null, session: r.session }; });
      c.setupAfterRequestMs = c.setupAtMs ? c.setupAtMs - c.sentAtMs : null;
      var si = setups.map(function (r) { return r.t; }).indexOf(c.setupAtMs);
      c.setupGapMs = si > 0 ? c.setupAtMs - setups[si - 1].t : null;
      c.requestGapMs = i > 0 ? c.sentAtMs - changes[i - 1].sentAtMs : null;
      c.setupAt = c.setupAtMs ? c.setupAtMs - run.t0 : null;
    }
  }
  function seriesSummary(cs) {
    var zap = cs.map(function (c) { return c.zapMs; }).filter(function (v) { return typeof v === 'number'; });
    // the gaps inside the series (the first change's is to the other series, across the pause)
    var inner = cs.filter(function (c) { return c.n > 1; });
    var sg = inner.map(function (c) { return c.setupGapMs; }).filter(function (v) { return typeof v === 'number'; });
    var rg = inner.map(function (c) { return c.requestGapMs; }).filter(function (v) { return typeof v === 'number'; });
    function mm(v) { return v.length ? { n: v.length, min: Math.min.apply(null, v), mean: U.mean(v), max: Math.max.apply(null, v) } : null; }
    return {
      changes: cs.length, playing: cs.filter(function (c) { return c.result === 'playing'; }).length,
      errors: cs.filter(function (c) { return c.error; }).map(function (c) { return c.series + '.' + c.n + ' ' + c.error.code; }),
      cut: cs.filter(function (c) { return /^cut/.test(c.result); }).length,
      retried: cs.filter(function (c) { return c.engine && c.engine.prepRetries; }).map(function (c) { return c.series + '.' + c.n; }),
      zapMs: mm(zap), setupGapMs: mm(sg), requestGapMs: mm(rg), setupGapsBelow2s: sg.filter(function (g) { return g < GAP_MS; }).length,
      muxes: cs.map(function (c) { return c.channel.mux; })
    };
  }
  function runSummary() {
    var all = run.rtsp.reqs.filter(function (r) { return !r.before; });
    var by = {};
    all.forEach(function (r) { var k = r.method; by[k] = by[k] || { n: 0, answered: 0, codes: {} }; by[k].n += 1; if (r.code !== null) { by[k].answered += 1; by[k].codes[r.code] = (by[k].codes[r.code] || 0) + 1; } });
    var s = setupsOfRun().map(function (r) { return r.t; });
    var gaps = s.slice(1).map(function (t, i) { return t - s[i]; });
    return {
      requests: by, setups: s.length, setupGapMinMs: gaps.length ? Math.min.apply(null, gaps) : null, setupGapsBelow2s: gaps.filter(function (g) { return g < GAP_MS; }).length,
      unanswered: all.filter(function (r) { return r.code === null; }).map(function (r) { return [r.t - run.t0, r.method]; }),
      series: { s1: R.parts.s1 ? R.parts.s1.summary || null : null, s2: R.parts.s2 ? R.parts.s2.summary || null : null }
    };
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
    R.stopRule = { reason: detail, at: e.at, part: e.part, lastChange: changes.length ? changes[changes.length - 1].series + '.' + changes[changes.length - 1].n : null };
    R.stopRule.firstUnanswered = first ? { t: first.t - run.t0, method: first.method, uri: first.uri, session: first.session } : null;
    // one stop: the service drops a pending tune instead of sending its SETUP and ends the session
    try { run.eng.send('stop', {}); } catch (x) { /* ignore */ }
    run.tunedId = null;
    R.stopRule.stopSentAt = run.rel();
    // the service's log a little longer: what it still sends the box (no box request from here)
    if (!serviceDown) {
      var until = Date.now() + AFTER_STOP_MS;
      while (Date.now() < until) { if (!(await run.rtsp.poll(2500))) break; await U.sleep(500); }
    }
    finalize();
    // after the failed request: the requests logged after it (the log's order; its times are
    // whole milliseconds, a TEARDOWN logged just before it can have the same time); after the
    // decision: the ones logged at or after that time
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
    R.summary = runSummary();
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
    var st = await run.svcGet('/status', 4000);
    R.summary = runSummary();
    await run.close({ reason: reason, status: run.statusBrief(st), logTail: true, line: reason === 'service' ? 'Messung beendet: Der Dienst der App antwortet nicht.' : 'Messung beendet.' });
  }

  // ---- the run

  async function main() {
    var saved = run.begin();
    line('Messung wird vorbereitet …');
    run.createEngine();
    run.progress(saved ? 'Abstand-2-s-Messung geht weiter (fertig: ' + R.done.join(', ') + ')' : 'Abstand-2-s-Messung gestartet', { build: run.BUILD, ua: R.ua, resumed: !!saved });
    run.setPhase('running');
    var minutes = Math.max(1, Math.round((R.done.indexOf('s1') >= 0 ? 1 : 2.5) * Math.max(run.SCALE, 0.6)));
    line('Messung läuft (Senderwechsel im Abstand von 2 Sekunden), etwa ' + minutes + (minutes === 1 ? ' Minute' : ' Minuten') + '. OK oder Zurück beendet sie.');
    var ok = await run.loadList();
    if (!ok) { run.end('box', 'channel list fetch failed: ' + JSON.stringify(R.list)); run.check(); }
    // one channel per multiplex: the ones that played in E2 first
    list = [];
    var muxes = {};
    function add(c) { if (c && c.kind !== 'radio' && muxes[c.mux] === undefined) { muxes[c.mux] = true; list.push(c); } }
    [/^das erste hd$/i, /^prosieben$/i, /^qvc\s*hd$/i, /^lilo\.?\s*tv$/i].forEach(function (re) { add(run.byName(re, 'tv')); });
    if (list.length < 3) [/^zdf hd$/i, /^wedotv\s*movies\s*hd$/i].forEach(function (re) { add(run.byName(re, 'tv')); });
    R.channels = list.map(brief);
    run.progress('Sender: ' + list.map(function (c) { return c.name + ' (' + c.mux + ')'; }).join(', '), R.channels);
    if (list.length < 2) { R.error = 'fewer than two multiplexes among the channels'; run.end('failure', R.error); run.check(); }
    // the first look at the service's log waits for a service that is still starting (on the TV
    // it answers about 1 s after the page asked for it; one run ended on the
    // status check below at 1.0 s); only then does a status request without an answer count
    if (!(await run.boxCheck(NO_ANSWER_MS))) run.check();
    var st = await run.statusCheck('the status check at the start');
    R.service = { atStart: run.statusBrief(st) };
    run.eng.real.configure({ minTuneGapMs: GAP_MS, svcTune: { psi: null, latm: null } });
    R.options = run.eng.real.options();
    if (!(await run.boxCheck(NO_ANSWER_MS))) run.check();
    stopWatch = run.watchBox(POLL_MS, NO_ANSWER_MS);
    for (var i = 0; i < R.plan.length; i++) {
      var id = R.plan[i];
      if (R.done.indexOf(id) >= 0) continue;
      if (id === 's2' && R.done.indexOf('s1') >= 0 && i > 0 && changes.length) {
        // the pause between the series; the last channel plays on
        run.progress('Pause ' + Math.round(PAUSE_MS / 1000) + ' s');
        await run.sleep(PAUSE_MS);
        await run.statusCheck('the status check between the series');
      }
      run.part = id;
      R.parts[id] = { id: id, startedAt: new Date().toISOString(), startedAtRel: run.rel() };
      run.progress('Serie ' + id.slice(1) + ' beginnt');
      await series(id, id === 's1' ? 0 : N);
      R.parts[id].endedAt = run.rel();
      R.done.push(id);
      run.save();
      var s = R.parts[id].summary;
      await run.progress('Serie ' + id.slice(1) + ' fertig: ' + s.playing + ' von ' + s.changes + ' liefen, ' + s.cut + ' abgeschnitten, Fehler ' + JSON.stringify(s.errors) +
        ', SETUP-Abstand min ' + (s.setupGapMs ? s.setupGapMs.min : '-') + ' ms, Umschaltzeit ' + JSON.stringify(s.zapMs), s);
    }
    run.part = null;
    await normalEnd('all series');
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
