// SPDX-License-Identifier: GPL-3.0-or-later
// E3 round B on the TV (dev only; the page of the package tools/tv-e3.sh round-b builds, never
// part of the app). Unattended measurements of the real engine without the app's interface, in
// four parts, each one reported even if a later one fails:
//   a. radio to TV (a fault seen once after such a change): Bayern 1 -> Das Erste HD, (i) once the radio
//      plays, (ii) while the radio still prepares (the TV tune as early as the tune gap
//      allows), each with retryPrepare 0 and 1, three times per combination: per change the
//      error (code, detail), the retry log, zapMs, AVPlay's calls and errors;
//   b. the AVPlay buffer on QVC HD: 1000, 1500 and 2000 ms, 120 s each: holds, pauses, loss,
//      ccAv, the service's /timing every 20 s, what setBufferingParam took (1500: the fallback);
//   c. the service's psi variants box, pat, patpmt on Lilo.TV and on Bayern 1 (svcTune.latm of
//      FTV_E3.latm, default 'pass'), 30 s each: zapMs, prepareMs, AVPlay's track list, holds,
//      the service's CPU;
//   d. processor load per thread (E2's round 2b, on this engine):
//      Das Erste HD and ProSieben 3 minutes each, Bayern 1 2 minutes: the TV's CPU load
//      (tizen.systeminfo 'CPU'), the system CPU and the service's CPU (the service probe
//      dev/e3/service-probe.js, packaged as the service entry service/probe.js, on
//      127.0.0.1:8799), CPU per process and per thread of the app process (/proc through the
//      probe), the media clock (getCurrentTime every 200 ms), as in E2.
// The screen shows one German line (a measurement runs, about how long, OK or Back ends it).
// Ending by OK or Back releases the tuner and sends the report. Box rules: at least 4.5 s
// between tunes throughout; a channel change is the service's TEARDOWN + SETUP + PLAY, the same
// channel again a stop and a new tune. The box check before every tune and while a tune runs
// (FTV_E3U.run.watchBox): BOX_UNREACHABLE, a failed list fetch, a service request without an
// answer, an RTSP request without an answer for 3 s in the service's own log end the run: no
// further tune, one stop (the service drops a pending tune), 60 s of waiting, one status check
// of the service, the report ("box"). Finished parts are kept in localStorage: opened again
// within 30 minutes after the app was closed (or shown again after Home), the run goes on with
// the next part not done.
// window.FTV_E3 = { report, timeScale (desktop runs: shorter stretches; the tune gap stays),
// latm, probe, appId, appComm (desktop), sampleMs, limitMs }. ES2017, classic script.
(function () {
  'use strict';
  var U = window.FTV_E3U;
  var run = U.run({ kind: 'fritizen-e3-b', name: 'Runde B', storeKey: 'ftv.e3.b', limitMs: 32 * 60000, parts: ['a', 'b', 'c', 'd'] });
  var C = run.C, R = run.R, T = run.T, brief = U.brief, num = U.num, errText = U.errText;
  var GAP_MS = 4500;                 // between two tunes, never scaled
  var TUNE_WAIT_MS = 25000;
  var LATM = ['pass', 'adts', 'adts2'].indexOf(C.latm) >= 0 ? C.latm : 'pass';
  var PROBE = String(C.probe || 'http://127.0.0.1:8799').replace(/\/$/, '');
  var APP_ID = C.appId || 'Fritizen01.Fritizen';
  var SAMPLE_MS = C.sampleMs || 3000;
  var BOX_WAIT_MS = T(60000);
  R.rules = { tuneGapMs: GAP_MS, tuneWaitMs: TUNE_WAIT_MS, latm: LATM, probe: PROBE, sampleMs: SAMPLE_MS, boxWaitMs: BOX_WAIT_MS, noAnswerMs: 3000 };
  // the parts' expected length (s, at time scale 1) for the line on the screen
  var EST = { a: 150, b: 3 * (120 + 12), c: 6 * (30 + 9), d: 180 + 180 + 120 + 3 * 12 };
  var found = null, defaults = null;

  function minutesLeft() {
    var left = 0;
    run.R.plan.forEach(function (p) {
      if (R.done.indexOf(p) >= 0) return;
      var e = EST[p] * run.SCALE;
      if (p === run.part && run.partStartedAt) e = Math.max(0, e - (Date.now() - run.partStartedAt) / 1000);
      left += e;
    });
    return Math.max(1, Math.round(left / 60));
  }
  function showRunning(overPicture) {
    var m = minutesLeft();
    run.line('Messung läuft, noch etwa ' + m + (m === 1 ? ' Minute' : ' Minuten') + '. OK oder Zurück beendet sie.', overPicture);
  }
  var overPicture = false;
  setInterval(function () { if (run.phase === 'running') showRunning(overPicture); }, 5000);

  // the options of every tune: the engine's defaults with the part's changes
  function opts(patch) {
    var o = { bufferMs: defaults.bufferMs, svcTune: { psi: null, latm: null }, minTuneGapMs: 4000, retryPrepare: defaults.retryPrepare };
    Object.keys(patch || {}).forEach(function (k) { o[k] = patch[k]; });
    return o;
  }
  // the box check before each tune (every RTSP request answered, nothing unanswered for 3 s)
  // and while it runs (the service's log every 500 ms)
  async function boxCheck() { await run.noPending(3000); }
  async function tune(ch, patch, label, waitMs, onSent) {
    var stopWatch = null;
    try {
      var rec = await run.tune(ch, { gapMs: GAP_MS, options: opts(patch), beforeSend: boxCheck, label: label, waitMs: 0 });
      openRec = rec;
      if (onSent) onSent(rec);
      overPicture = ch.kind !== 'radio';
      if (run.phase === 'running') showRunning(overPicture);
      stopWatch = run.watchBox(500, 3000);
      if (waitMs !== 0) await run.settle(rec, ch, waitMs || TUNE_WAIT_MS);
      return rec;
    } finally { if (stopWatch) stopWatch(); }
  }
  var openRec = null;      // the tune whose facts are not taken yet (an end takes them)
  function slimFacts(rec) {
    run.facts(rec);
    delete rec.mark;
    if (openRec === rec) openRec = null;
    return rec;
  }
  function closeOpen() {
    var rec = openRec;
    if (!rec || rec.mark === undefined) return;
    try {
      rec.endedBy = run.ended ? run.ended.reason : null;
      slimFacts(rec);
      rec.stats = statsSince(rec);
      rec.zapMs = rec.firstFrame ? rec.firstFrame.zapMs : null;
      rec.prepareMs = rec.firstFrame && rec.firstFrame.prepareMs !== undefined ? rec.firstFrame.prepareMs : rec.player ? rec.player.prepareMs : null;
    } catch (e) { R.errors.push([run.rel(), 'closeOpen: ' + errText(e)]); }
  }

  // ---- a. radio to TV

  async function partA(P) {
    var radio = found.radio, tv = found.erste;
    P.radio = brief(radio); P.tv = brief(tv); P.latm = LATM;
    if (!radio || !tv) { P.skipped = 'channel not in the list: ' + (!radio ? 'Bayern 1 ' : '') + (!tv ? 'Das Erste HD' : ''); return; }
    P.changes = [];
    var combos = [];
    ['i', 'ii'].forEach(function (v) { [0, 1].forEach(function (r) { for (var k = 1; k <= 3; k++) combos.push({ variant: v, retryPrepare: r, rep: k }); }); });
    for (var i = 0; i < combos.length; i++) {
      var c = combos[i];
      var ch = { variant: c.variant, retryPrepare: c.retryPrepare, rep: c.rep, radio: null, tv: null };
      P.changes.push(ch);
      var r = await tune(radio, { retryPrepare: c.retryPrepare, svcTune: { psi: null, latm: LATM } }, 'Bayern 1 (' + c.variant + ')', c.variant === 'i' ? TUNE_WAIT_MS : 0,
        function (rec) { ch.radio = rec; });
      if (c.variant === 'i' && r.result === 'playing') await run.sleep(T(3000));
      // the TV tune: (i) after the radio played a little, (ii) at the tune gap, whatever the radio does
      var atRequest = null;
      var t = await run.tune(tv, {
        gapMs: GAP_MS, options: opts({ retryPrepare: c.retryPrepare }), label: 'Das Erste HD',
        beforeSend: async function () {
          await boxCheck();
          // the radio as it is when the TV is asked for (the engine's tune, AVPlay's player)
          run.facts(r, run.msgs.length);
          var phase = null;
          for (var k = run.msgs.length - 1; k >= r.mark; k--) {
            var m = run.msgs[k];
            if (m[1] === 'state' && m[2].channelId === radio.id) { phase = m[2].phase; break; }
          }
          atRequest = {
            msAfterRadioRequest: Date.now() - r.requestedAtMs, radioPhase: phase, radioPlaying: run.phaseSince(r.mark, radio.id) === 'playing',
            playerStage: r.player ? r.player.stage : null, playerGen: r.player ? r.player.gen : null
          };
        }
      });
      r.result = r.result || run.phaseSince(r.mark, radio.id) || 'cut by the TV tune';
      r.zapMs = r.firstFrame ? r.firstFrame.zapMs : null;
      r.atTvRequest = atRequest;
      r.stillPreparing = atRequest ? !atRequest.radioPlaying : null;
      delete r.mark;
      ch.radio = r;
      ch.tv = t;
      openRec = t;
      var stopWatch = run.watchBox(500, 3000);
      try { await run.settle(t, tv, TUNE_WAIT_MS); } finally { stopWatch(); }
      if (t.result === 'playing') { overPicture = true; showRunning(true); await run.sleep(T(3000)); }
      ch.tv = slimFacts(t);
      ch.tv.zapMs = ch.tv.firstFrame ? ch.tv.firstFrame.zapMs : null;
      run.save();
      var e = ch.tv.error;
      run.progress('a ' + c.variant + ' retry ' + c.retryPrepare + ' #' + c.rep + ': Radio ' + (ch.radio.stillPreparing ? 'bereitete noch vor' : 'lief') +
        ', Das Erste HD ' + t.result + (e ? ' ' + e.code + ' (' + String(e.detail).slice(0, 80) + ')' : '') + (ch.tv.zapMs !== null ? ' ' + ch.tv.zapMs + ' ms' : '') +
        (ch.tv.engine && ch.tv.engine.prepRetries ? ', retry ' + JSON.stringify(ch.tv.engine.retryLog) : ''));
    }
    P.summary = summarizeA(P.changes);
  }
  function summarizeA(list) {
    var out = {};
    list.forEach(function (c) {
      var k = c.variant + '/retry' + c.retryPrepare;
      var s = out[k] || (out[k] = { n: 0, playing: 0, errors: [], retried: 0, zapMs: [], radioStillPreparing: 0 });
      s.n += 1;
      if (c.tv && c.tv.result === 'playing') { s.playing += 1; if (c.tv.zapMs !== null) s.zapMs.push(c.tv.zapMs); }
      if (c.tv && c.tv.error) s.errors.push(c.tv.error.code);
      if (c.tv && c.tv.engine && c.tv.engine.prepRetries) s.retried += 1;
      if (c.radio && c.radio.stillPreparing) s.radioStillPreparing += 1;
    });
    return out;
  }

  // ---- b. buffer on QVC HD

  function slimTiming(r, fromMs, full) {
    var j = r && r.json ? r.json : null;
    if (!j) return { t: Date.now() - fromMs, error: r ? r.error || ('HTTP ' + r.status) : 'no answer' };
    var o = { t: Date.now() - fromMs, tuneId: j.tuneId, timing: j.timing };
    if (full) o.audio = j.audio;
    else if (j.audio && j.audio.list) o.audioN = j.audio.list.length;
    return o;
  }
  async function partB(P) {
    var ch = found.qvc;
    P.channel = brief(ch);
    if (!ch) { P.skipped = 'QVC HD not in the list'; return; }
    P.cases = [];
    var values = [1000, 1500, 2000];
    for (var i = 0; i < values.length; i++) {
      var rec = await tune(ch, { bufferMs: values[i] }, 'QVC HD ' + values[i] + ' ms', undefined, function (x) { x.bufferWanted = values[i]; P.cases.push(x); });
      if (rec.result === 'playing') {
        var from = Date.now(), total = T(120000), every = T(20000);
        rec.timing = [];
        while (Date.now() - from < total) {
          await run.sleep(Math.min(every, total - (Date.now() - from)));
          var tm = await run.svcGet('/timing', 4000);
          run.check();
          if (!tm || tm.status === 0) {
            // the service's, not the box's: wait for it, then read once more
            if (!(await run.serviceTrouble('part b: service /timing without an answer: ' + (tm ? tm.error : '')))) run.check();
            tm = await run.svcGet('/timing', 4000);
            run.check();
          }
          rec.timing.push(slimTiming(tm, rec.requestedAtMs, Date.now() - from >= total - 50));
        }
        rec.watchMs = Date.now() - from;
      }
      slimFacts(rec);
      rec.stats = statsSince(rec);
      rec.buffer = rec.engine ? rec.engine.buffer : null;
      run.save();
      var s = rec.stats.summary;
      run.progress('b QVC HD ' + values[i] + ' ms: ' + rec.result + (rec.error ? ' ' + rec.error.code : '') + ', Puffer ' + JSON.stringify(rec.buffer) +
        ', Aussetzer ' + s.holds + ' (' + s.holdMs + ' ms), Pausen ' + s.pauses100 + ' (max ' + s.maxPauseMs + ' ms), Verlust ' + s.rtpLoss + ', ccAv ' + s.ccAv);
    }
  }
  // the stats of one tune: the messages from its request on, of its tune id
  function statsSince(rec) {
    var mark = 0;
    for (var i = 0; i < run.msgs.length; i++) if (run.msgs[i][0] >= rec.requestedAt) { mark = i; break; }
    return run.statsOf(mark, rec.requestedAt, rec.engine ? rec.engine.tuneId : null);
  }

  // ---- c. psi variants

  async function partC(P) {
    P.latm = LATM;
    P.cases = [];
    var list = [[found.lilo, 'Lilo.TV'], [found.radio, 'Bayern 1']];
    for (var i = 0; i < list.length; i++) {
      var ch = list[i][0];
      if (!ch) { P.cases.push({ label: list[i][1], skipped: 'not in the list' }); continue; }
      var psis = ['box', 'pat', 'patpmt'];
      for (var k = 0; k < psis.length; k++) {
        var radio = ch.kind === 'radio';
        var rec = await tune(ch, { svcTune: { psi: psis[k], latm: radio ? LATM : null } }, ch.name + ' psi ' + psis[k], undefined, function (x) { x.psi = psis[k]; P.cases.push(x); });
        if (rec.result === 'playing') { await run.sleep(T(30000)); rec.watchMs = T(30000); }
        slimFacts(rec);
        rec.stats = statsSince(rec);
        rec.zapMs = rec.firstFrame ? rec.firstFrame.zapMs : null;
        rec.prepareMs = rec.firstFrame && rec.firstFrame.prepareMs !== undefined ? rec.firstFrame.prepareMs : rec.player ? rec.player.prepareMs : null;
        run.save();
        var s = rec.stats.summary;
        run.progress('c ' + ch.name + ' psi ' + psis[k] + ': ' + rec.result + (rec.error ? ' ' + rec.error.code : '') + ', zap ' + rec.zapMs + ' ms, prepare ' + rec.prepareMs +
          ' ms, Dienst ' + JSON.stringify(rec.engine ? rec.engine.svcAnswer : null) + ', AVPlay ' + (rec.avTracks ? rec.avTracks.length : '-') + ' Spuren, Aussetzer ' + s.holds + ', Dienst-CPU ' + s.svcCpuPctMean + ' %');
      }
    }
  }

  // ---- d. processor load per thread (ported from E2's TV driver, round 2b)

  var M = U.meter(run, { probe: PROBE, appId: APP_ID, appComm: C.appComm });
  var probeGet = M.probeGet, phase = M.phase;
  async function partD(P) {
    var pr = await probeGet('/probe', 4000);
    P.probe = pr.ok ? { life: pr.json.life, node: pr.json.node, cores: pr.json.cpus ? pr.json.cpus.cores : null, totalmem: pr.json.totalmem, mainError: pr.json.mainError || null } : { error: pr.error };
    P.appComm = (C.appComm || APP_ID).slice(0, 15);
    P.phases = [];
    var list = [[found.erste, 180000, 'Das Erste HD'], [found.pro7, 180000, 'ProSieben'], [found.radio, 120000, 'Bayern 1']];
    for (var i = 0; i < list.length; i++) {
      var ch = list[i][0];
      if (!ch) { P.phases.push({ name: list[i][2], skipped: 'not in the list' }); continue; }
      var radio = ch.kind === 'radio';
      var rec = await tune(ch, { svcTune: { psi: null, latm: radio ? LATM : null } }, list[i][2]);
      if (rec.result !== 'playing') {
        slimFacts(rec);
        P.phases.push({ name: list[i][2], skipped: 'not playing: ' + rec.result + (rec.error ? ' ' + rec.error.code : ''), tune: rec });
        run.save();
        continue;
      }
      await run.sleep(T(3000));
      var ph = await phase(list[i][2] + ' playing', T(list[i][1]), SAMPLE_MS);
      slimFacts(rec);
      ph.tune = { channel: rec.channel, requestedAt: rec.requestedAt, result: rec.result, zapMs: rec.firstFrame ? rec.firstFrame.zapMs : null, options: rec.options, svcAnswer: rec.engine ? rec.engine.svcAnswer : null };
      P.phases.push(ph);
      run.save();
      var s = ph.summary;
      run.progress('d ' + ph.name + ': TV ' + (s.tvCpuLoadPct ? s.tvCpuLoadPct.mean : '-') + ' %, Dienst ' + (s.serviceCpuPctOfOneCore ? s.serviceCpuPctOfOneCore.mean : '-') +
        ' % eines Kerns, App-Prozess ' + s.appProcessPct + ' %, Threads ' + (ph.appThreads ? ph.appThreads.totalPct : '-') + ' %', { summary: s, appThreads: ph.appThreads });
    }
  }

  // ---- the run

  var PARTS = { a: partA, b: partB, c: partC, d: partD };
  var PART_NAMES = { a: 'Radio zu Fernsehen', b: 'Puffer QVC HD', c: 'psi-Varianten', d: 'Prozessorlast je Thread' };

  async function boxEnd() {
    var e = run.ended;
    closeOpen();
    run.setPhase('ending');
    run.line('Messung wird beendet: Die FRITZ!Box antwortet nicht. Bitte etwa eine Minute warten.', false);
    R.box = { reason: e.detail, at: e.at, part: e.part, sentStopAt: null, waitedMs: null, status: null };
    if (e.detail && typeof e.detail === 'object') R.box.reason = e.detail;
    var u = run.rtsp ? run.rtsp.unanswered(3000) : null;
    R.box.firstUnanswered = u ? { t: u.t - run.t0, method: u.method, uri: u.uri } : null;
    // one stop: the service drops a tune still waiting for its SETUP and ends the session
    try { run.eng.send('stop', {}); } catch (x) { /* ignore */ }
    run.tunedId = null;
    R.box.sentStopAt = run.rel();
    var w0 = Date.now();
    await U.sleep(BOX_WAIT_MS);
    R.box.waitedMs = Date.now() - w0;
    // one status check of the service, nothing else
    var st = await run.svcGet('/status', 4000);
    R.box.status = run.statusBrief(st);
    R.error = 'the box stopped answering: ' + (typeof e.detail === 'string' ? e.detail : JSON.stringify(e.detail));
    await run.close({ reason: 'box', line: 'Messung beendet: Die FRITZ!Box hat nicht geantwortet.' });
  }

  async function normalEnd(reason) {
    closeOpen();
    run.setPhase('ending');
    run.line('Messung wird beendet …', false);
    await run.stopEngine();
    await U.sleep(1500);
    var st = await run.svcGet('/status', 4000);
    await run.close({ reason: reason, status: run.statusBrief(st), logTail: true, line: reason === 'service' ? 'Messung beendet: Der Dienst der App antwortet nicht.' : 'Messung beendet.' });
  }

  async function main() {
    var saved = run.begin();
    run.line('Messung wird vorbereitet …', false);
    run.createEngine();
    run.onMessage = function (type, p) {
      // a lost stream or a failed tune: look at the service's log at once
      if (type === 'error' && !run.ended && p.channelId) run.boxCheck(3000);
    };
    defaults = run.eng.real.options();
    R.defaults = defaults;
    run.progress(saved ? 'Runde B geht weiter (fertig: ' + R.done.join(', ') + ')' : 'Runde B gestartet', { build: run.BUILD, ua: R.ua, resumed: !!saved, latm: LATM });
    run.setPhase('running');
    showRunning(false);
    var ok = await run.loadList();
    if (!ok) { run.end('box', 'channel list fetch failed: ' + JSON.stringify(R.list)); run.check(); }
    found = {
      radio: run.byName(/^bayern\s*1$/i, 'radio'), erste: run.byName(/^das erste hd$/i, 'tv'), pro7: run.byName(/^prosieben$/i, 'tv'),
      qvc: run.byName(/^qvc\s*hd$/i, 'tv'), lilo: run.byName(/^lilo\.?\s*tv$/i, 'tv')
    };
    R.channels = {};
    Object.keys(found).forEach(function (k) { R.channels[k] = brief(found[k]); });
    run.progress('Sender: ' + Object.keys(R.channels).map(function (k) { return k + '=' + (R.channels[k] ? R.channels[k].name + ' (' + R.channels[k].mux + ')' : '-'); }).join(', '), R.channels);
    if (!(await run.boxCheck(3000))) run.check();
    for (var i = 0; i < R.plan.length; i++) {
      var id = R.plan[i];
      if (R.done.indexOf(id) >= 0) continue;
      run.part = id;
      run.partStartedAt = Date.now();
      var P = R.parts[id] = { id: id, name: PART_NAMES[id], startedAt: new Date().toISOString(), startedAtRel: run.rel(), ok: false, error: null };
      run.progress('Teil ' + id + ' (' + PART_NAMES[id] + ') beginnt');
      try {
        await PARTS[id](P);
        P.ok = true;
      } catch (e) {
        if (e === run.ENDED) { P.error = 'ended: ' + run.ended.reason; P.endedAt = run.rel(); run.save(); throw e; }
        P.error = errText(e) + ' ' + String(e && e.stack || '').slice(0, 400);
        R.errors.push([run.rel(), 'part ' + id + ': ' + P.error]);
      }
      P.endedAt = run.rel();
      R.done.push(id);
      run.save();
      await run.progress('Teil ' + id + ' fertig' + (P.ok ? '' : ' mit Fehler: ' + P.error) + (P.skipped ? ' (übersprungen: ' + P.skipped + ')' : ''), { part: id, summary: P.summary || null });
    }
    run.part = null;
    await normalEnd('all parts');
  }

  function boot() {
    main().catch(function (e) {
      if (e !== run.ENDED) {
        R.errors.push([run.rel(), 'run: ' + errText(e) + ' ' + String(e && e.stack || '').slice(0, 600)]);
        R.error = 'run failed: ' + errText(e);
        if (!run.ended) run.end('failure', R.error);
      }
      var why = run.ended ? run.ended.reason : 'failure';
      var p = why === 'box' ? boxEnd() : why === 'hidden' ? run.interrupted() : normalEnd(why === 'user' ? 'user' : why);
      p.catch(function (x) { R.errors.push([run.rel(), 'end: ' + errText(x)]); });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
