// SPDX-License-Identifier: GPL-3.0-or-later
// E3 round C on the TV (dev only; the page of the package tools/tv-e3.sh round-c builds, never
// part of the app). Unattended checks of the app's life cycle (docs/architecture.md §6) and a long run, with
// the real engine without the app's interface, in four parts, each one reported even if a later
// one fails:
//   h. hide and return: Das Erste HD plays; the page asks the service probe to bring the app
//      back after 8 s (GET /relaunch, as in E2) and hides itself
//      (tizen.application.getCurrentApplication().hide()). Measured: hide() to visibilitychange,
//      to the service's TEARDOWN (its own log; the concept wants the tuner free 0.5 s after
//      Home), the return, the engine's own new tune of the channel, its zapMs. When the page
//      cannot hide itself or the probe cannot bring it back, the part is skipped and the run
//      sheet's checklist covers it;
//   s. the service quits and comes back: Das Erste HD plays; POST /quit (the service tears its
//      session down and ends itself, service/main.js); the engine notices, starts the service
//      again and tunes the channel again. Measured: the quit's answer, when a service with a new
//      start time answered /status (the old one goes on answering for about a second, with its
//      old start time), stale sessions the new service found, the time to the picture, every
//      error on the way (an error does not end the wait: the picture is waited for up to 40 s),
//      what the engine's service client saw (the ending, lost, launches);
//   k. keep-alive: ProSieben 10 minutes on one session: the session id every minute, the
//      service's OPTIONS (their answers, from its log), no SETUP or TEARDOWN meanwhile, loss,
//      pauses, holds;
//   b. the long run: Das Erste HD 30 minutes (25 + 5) with loss, pauses, holds (AVPlay's and the
//      media clock's), the TV's CPU load, the service's and the app process's CPU, the memory of
//      the TV, of the service and of the app process every minute; then 5 minutes with the
//      service's text option 'drop' (teletext and subtitle PIDs left out) against the last 5
//      minutes with 'pass'.
// The screen shows one German line (a measurement runs, about how long, OK or Back ends it).
// Ending by OK or Back releases the tuner and sends the report. Box rules as in round B: at
// least 4.5 s between tunes; a channel change is the service's TEARDOWN + SETUP + PLAY, the same
// channel again a stop and a new tune; the box check before every tune and while a channel plays
// (FTV_E3U.run.watchBox) ends the run on BOX_UNREACHABLE, a failed list fetch, an RTSP request
// without an answer for 3 s: no further tune, one stop, 60 s of waiting, one status check, the
// report ("box"). A failed request to the service, or a service the engine reports lost or
// ending, is not the box: the page waits for the service (at most 30 s, FTV_E3U run.serviceTrouble)
// and goes on, or ends the run ("service"); every part starts only once the service answers.
// Finished parts are kept in localStorage: opened again within 30 minutes, the
// run goes on with the next part not done (a part hidden by the user, not by part h, is redone).
// window.FTV_E3 = { report, timeScale (desktop runs: shorter stretches; the tune gap stays),
// probe, appId, appComm (desktop), sampleMs (default 60000), relaunchMs (default 8000), limitMs }.
// ES2017, classic script.
(function () {
  'use strict';
  var U = window.FTV_E3U;
  var run = U.run({ kind: 'fritizen-e3-c', name: 'Runde C', storeKey: 'ftv.e3.c', limitMs: 65 * 60000, parts: ['h', 's', 'k', 'b'] });
  var C = run.C, R = run.R, T = run.T, brief = U.brief, errText = U.errText;
  var GAP_MS = 4500;                 // between two tunes, never scaled
  var TUNE_WAIT_MS = 25000;
  var PROBE = String(C.probe || 'http://127.0.0.1:8799').replace(/\/$/, '');
  var APP_ID = C.appId || 'Fritizen01.Fritizen';
  var SAMPLE_MS = C.sampleMs || 60000;
  var RELAUNCH_MS = C.relaunchMs || 8000;
  var BACK_WAIT_MS = 40000;          // service quit: to the picture again
  var BOX_WAIT_MS = T(60000);
  var M = U.meter(run, { probe: PROBE, appId: APP_ID, appComm: C.appComm });
  R.rules = { tuneGapMs: GAP_MS, tuneWaitMs: TUNE_WAIT_MS, probe: PROBE, sampleMs: SAMPLE_MS, relaunchMs: RELAUNCH_MS, backWaitMs: BACK_WAIT_MS, boxWaitMs: BOX_WAIT_MS, noAnswerMs: 3000,
    minutes: { k: 10, b: 25, bPass: 5, bDrop: 5 } };
  // the parts' expected length (s, at time scale 1) for the line on the screen
  var EST = { h: 60, s: 60, k: 615, b: 25 * 60 + 5 * 60 + 5 * 60 + 30 };
  var found = null, defaults = null;

  function minutesLeft() {
    var left = 0;
    R.plan.forEach(function (p) {
      if (R.done.indexOf(p) >= 0) return;
      var e = EST[p] * run.SCALE;
      if (p === run.part && run.partStartedAt) e = Math.max(0, e - (Date.now() - run.partStartedAt) / 1000);
      left += e;
    });
    return Math.max(1, Math.round(left / 60));
  }
  var overPicture = false;
  function showRunning() {
    var m = minutesLeft();
    run.line('Messung läuft, noch etwa ' + m + (m === 1 ? ' Minute' : ' Minuten') + '. OK oder Zurück beendet sie.', overPicture);
  }
  setInterval(function () { if (run.phase === 'running') showRunning(); }, 5000);

  // the options of every tune: the engine's defaults (what the app uses), the page's tune gap
  function opts(patch) {
    var o = { bufferMs: defaults.bufferMs, svcTune: defaults.svcTune, minTuneGapMs: 4000, retryPrepare: defaults.retryPrepare };
    Object.keys(patch || {}).forEach(function (k) { o[k] = patch[k]; });
    return o;
  }
  async function boxCheck() { await run.noPending(3000); }
  var openRec = null;      // the tune whose facts are not taken yet (an end takes them)
  async function tune(ch, patch, label) {
    var stopWatch = null;
    try {
      var rec = await run.tune(ch, { gapMs: GAP_MS, options: opts(patch), beforeSend: boxCheck, label: label, waitMs: 0 });
      openRec = rec;
      overPicture = ch.kind !== 'radio';
      if (run.phase === 'running') showRunning();
      stopWatch = run.watchBox(500, 3000);
      await run.settle(rec, ch, TUNE_WAIT_MS);
      return rec;
    } finally { if (stopWatch) stopWatch(); }
  }
  function slimFacts(rec) {
    run.facts(rec);
    rec.zapMs = rec.firstFrame ? rec.firstFrame.zapMs : null;
    delete rec.mark;
    if (openRec === rec) openRec = null;
    return rec;
  }
  function brief2(rec) {
    return { label: rec.label, channel: rec.channel, requestedAt: rec.requestedAt, result: rec.result, afterMs: rec.afterMs, zapMs: rec.zapMs, error: rec.error,
      options: rec.options, svcAnswer: rec.engine ? rec.engine.svcAnswer : null, prepRetries: rec.engine ? rec.engine.prepRetries : null, phases: rec.phases };
  }
  function closeOpen() {
    var rec = openRec;
    if (!rec || rec.mark === undefined) return;
    try { rec.endedBy = run.ended ? run.ended.reason : null; slimFacts(rec); } catch (e) { R.errors.push([run.rel(), 'closeOpen: ' + errText(e)]); }
  }
  // the requests of the service's own log from fromMs (page time) on, compact
  function rtspFrom(fromMs, toMs) {
    return run.rtsp.reqs.filter(function (r) { return !r.before && r.t >= fromMs && (toMs === undefined || r.t <= toMs); })
      .map(function (r) { return [r.t - fromMs, r.method, r.code, r.rttMs, r.session]; });
  }
  function sessionOf(st) {
    var j = st && st.json ? st.json : null;
    var s = j && j.tune && j.tune.session ? j.tune.session : null;
    return s ? { id: s.sessionId, state: s.state, rtp: s.rtp ? { packets: s.rtp.packets, lost: s.rtp.lost, maxGapMs: s.rtp.maxGapMs } : null, keepalive: s.keepalive || null } : null;
  }
  // the TV's screensaver off for the run (50 minutes without a key), as the app does while it
  // plays (js/platform.js: webapis.appcommon.setScreenSaver with AppCommonScreenSaverState)
  R.screensaver = [];
  function screensaver(off) {
    var a = window.webapis && webapis.appcommon && typeof webapis.appcommon.setScreenSaver === 'function' ? webapis.appcommon : null;
    if (!a) { R.screensaver.push([run.rel(), off ? 'off' : 'on', 'no webapis.appcommon']); return; }
    var st = a.AppCommonScreenSaverState || {};
    var v = off ? (typeof st.SCREEN_SAVER_OFF === 'number' ? st.SCREEN_SAVER_OFF : 0) : (typeof st.SCREEN_SAVER_ON === 'number' ? st.SCREEN_SAVER_ON : 1);
    var rec = [run.rel(), off ? 'off' : 'on', 'pending'];
    R.screensaver.push(rec);
    try { a.setScreenSaver(v, function () { rec[2] = 'ok'; }, function (e) { rec[2] = 'error: ' + errText(e); }); } catch (e) { rec[2] = 'threw: ' + errText(e); }
  }
  function pageMemory() {
    var m = null, free = null;
    try { if (performance && performance.memory) m = { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize }; } catch (e) { m = null; }
    try { free = tizen.systeminfo.getAvailableMemory(); } catch (e) { free = null; }
    return { jsHeap: m, tvFree: free };
  }

  // ---- h. hide and return

  async function partH(P) {
    var ch = found.erste;
    var rec = await tune(ch, {}, 'Das Erste HD');
    if (rec.result !== 'playing') { slimFacts(rec); P.tune = brief2(rec); P.skipped = 'not playing: ' + rec.result + (rec.error ? ' ' + rec.error.code : ''); return; }
    await run.sleep(T(10000));
    slimFacts(rec);
    P.tune = brief2(rec);
    var app = null;
    try { app = tizen.application.getCurrentApplication(); } catch (e) { P.hideError = errText(e); }
    if (!app || typeof app.hide !== 'function') { P.skipped = 'tizen.application.getCurrentApplication().hide is not available' + (P.hideError ? ': ' + P.hideError : ''); P.checklist = true; return; }
    var back = await M.probeGet('/relaunch?after=' + RELAUNCH_MS + '&app=' + encodeURIComponent(APP_ID), 3000);
    P.relaunch = back.ok ? back.json : { error: back.error };
    if (!back.ok) { P.skipped = 'the probe cannot bring the app back: ' + back.error; P.checklist = true; return; }
    var ev = P.events = [];
    var mark = run.msgs.length;
    run.expectHidden = true;
    run.onVisibility = function (hidden) { ev.push([Date.now(), hidden ? 'hidden' : 'visible']); };
    try {
      P.hideAt = run.rel();
      var h0 = Date.now();
      try { app.hide(); } catch (e) { P.hideError = errText(e); }
      P.hideReturnedAfterMs = Date.now() - h0;
      var hid = await run.waitFor(function () { return ev.some(function (x) { return x[1] === 'hidden'; }); }, 5000);
      if (!hid) { P.skipped = 'the page did not become hidden within 5 s' + (P.hideError ? ' (' + P.hideError + ')' : ''); P.checklist = true; return; }
      var vis = await run.waitFor(function () { return ev.some(function (x) { return x[1] === 'visible'; }); }, RELAUNCH_MS + 30000);
      var hiddenAt = ev.filter(function (x) { return x[1] === 'hidden'; })[0][0];
      var visibleAt = vis ? ev.filter(function (x) { return x[1] === 'visible'; })[0][0] : null;
      P.hiddenAfterMs = hiddenAt - h0;
      P.visibleAfterMs = visibleAt ? visibleAt - h0 : null;
      if (!vis) { P.result = 'not back within ' + Math.round((RELAUNCH_MS + 30000) / 1000) + ' s'; P.checklist = true; return; }
      overPicture = true;
      var end = await run.waitFor(function () { return run.phaseSince(mark, ch.id); }, TUNE_WAIT_MS);
      P.result = end || 'timeout';
      P.playingAfterVisibleMs = end ? Date.now() - visibleAt : null;
      run.tunedId = end === 'playing' ? ch.id : null;
      await run.rtsp.poll(2500);
      var td = run.rtsp.of('TEARDOWN', h0)[0] || null;
      var su = visibleAt ? run.rtsp.of('SETUP', visibleAt)[0] || null : null;
      P.teardownAfterHideMs = td ? td.t - h0 : null;
      P.teardownAfterHiddenMs = td ? td.t - hiddenAt : null;
      P.teardownCode = td ? td.code : null;
      P.setupAfterVisibleMs = su ? su.t - visibleAt : null;
      // the page's stop as the service logged it ("[n] stop: page: hidden"): when the request
      // arrived, before its TEARDOWN
      var stopLine = run.rtsp.events.filter(function (x) { return x[0] >= h0 && /stop: page: hidden/.test(x[1]); })[0] || null;
      P.stopArrivedAfterHiddenMs = stopLine ? stopLine[0] - hiddenAt : null;
      // the engine's own handler: [at, hidden|visible, what it did, ms it took], relative to hiddenAt
      try {
        P.engineVisibility = (run.eng.real.snapshot().visibility || []).filter(function (x) { return x[0] >= h0; })
          .map(function (x) { return [x[0] - hiddenAt, x[1], x[2], x[3]]; });
      } catch (e) { P.engineVisibility = { error: errText(e) }; }
      P.pageEvents = ev.map(function (x) { return [x[0] - hiddenAt, x[1]]; });
      var ff = run.lastOf('firstFrame', ch.id, mark);
      P.zapMs = ff ? ff.zapMs : null;
      P.error = run.lastOf('error', ch.id, mark);
      P.phases = run.phasesSince(mark, P.hideAt);
      P.rtsp = rtspFrom(h0);
    } finally {
      run.expectHidden = false;
      run.onVisibility = null;
    }
    // what the engine logged around it
    P.engineLog = run.eng.real.log().filter(function (l) { return /hidden|visible|halt|stop|tuning/.test(l); }).slice(-12);
    P.engineResumeDelayMs = run.eng.real.config.resumeDelayMs;
  }

  // ---- s. the service quits and comes back

  async function partS(P) {
    var ch = found.erste;
    var rec = run.tunedId === ch.id ? null : await tune(ch, {}, 'Das Erste HD');
    if (rec && rec.result !== 'playing') { slimFacts(rec); P.tune = brief2(rec); P.skipped = 'not playing: ' + rec.result; return; }
    if (rec) { await run.sleep(T(8000)); slimFacts(rec); P.tune = brief2(rec); }
    var st0 = await run.svcGet('/status', 3000);
    P.before = st0 && st0.json ? { startedAt: st0.json.startedAt, uptimeMs: st0.json.uptimeMs, session: sessionOf(st0) } : { error: st0 ? st0.error : 'no answer' };
    var snap0 = run.eng.real.service.snapshot();
    var mark = run.msgs.length;
    var q0 = Date.now();
    P.quitAt = run.rel();
    var q = await run.eng.real.service.quit('round C: the service quits');
    P.quit = { ok: q.ok, status: q.status, ms: q.ms, error: q.error || null };
    // "new service" only from a /status with another start time (the ending one answers with its
    // old one for about a second): /status every 0.5 s from the quit on, alongside the wait for
    // the picture, until a new start time answers or BACK_WAIT_MS from the quit
    P.statusLooks = [];
    var fresh = null, lastSt = null;
    var looking = (async function () {
      while (!run.ended) {
        var st = await run.svcGet('/status', 2000);
        var js = st && st.json ? st.json : null;
        lastSt = st;
        if (P.statusLooks.length < 60) P.statusLooks.push([Date.now() - q0, js ? js.startedAt : null, js ? (js.state ? js.state.phase + (js.state.reason ? ' ' + String(js.state.reason).slice(0, 60) : '') : null) : st ? st.error || 'HTTP ' + st.status : 'no answer']);
        if (js && P.before.startedAt && js.startedAt !== P.before.startedAt) { fresh = st; return; }
        if (Date.now() - q0 >= BACK_WAIT_MS) return;
        await U.sleep(500);
      }
    }());
    // the picture again, up to BACK_WAIT_MS from the quit; an error on the way is recorded, it
    // does not end the wait (the engine may tune again)
    var playingAt = null;
    await run.waitFor(function () {
      for (var i = mark; i < run.msgs.length; i++) {
        var m = run.msgs[i];
        if (m[1] === 'state' && m[2].channelId === ch.id && m[2].phase === 'playing') { playingAt = m[0]; return true; }
      }
      return null;
    }, BACK_WAIT_MS - (Date.now() - q0));
    P.errors = run.msgs.slice(mark).filter(function (m) { return m[1] === 'error'; }).map(function (m) { return [m[0] - P.quitAt, m[2].code, String(m[2].detail || '').slice(0, 200), m[2].channelId || null]; });
    P.result = playingAt !== null ? 'playing' : P.errors.length ? 'error' : 'timeout';
    P.playingAfterQuitMs = playingAt !== null ? playingAt - P.quitAt : null;
    P.error = run.lastOf('error', ch.id, mark);
    P.errorBeforePicture = playingAt !== null && P.errors.some(function (x) { return x[0] + P.quitAt <= playingAt; });
    if (P.result !== 'playing') run.tunedId = null;
    await looking;
    run.check();
    // the service as it is now (the new one's view of the old session: staleSessions)
    var st1 = fresh ? await run.svcGet('/status', 3000) : lastSt;
    if (fresh && !(st1 && st1.json)) st1 = fresh;
    var j = st1 && st1.json ? st1.json : null;
    P.newService = !!(j && P.before.startedAt && j.startedAt !== P.before.startedAt);
    P.after = j ? { startedAt: j.startedAt, uptimeMs: j.uptimeMs, staleSessions: j.staleSessions, lastTeardown: j.lastTeardown, session: sessionOf(st1) } : { error: st1 ? st1.error : 'no answer' };
    P.answeredAgainAfterMs = P.newService ? j.startedAt - q0 : null;
    var snap1 = run.eng.real.service.snapshot();
    P.engineService = {
      restartsBefore: snap0.restarts, restarts: snap1.restarts, startedAt: snap1.startedAt, endings: (snap1.endings || []).slice(-2), lost: snap1.lost.slice(-3),
      launches: snap1.launches.slice(-3), starts: snap1.starts.slice(-3), events: { opens: snap1.events.opens, ends: snap1.events.ends.slice(-3) }
    };
    // relative to the quit: what the engine's service client did
    P.engineService.timeline = [].concat(
      (snap1.endings || []).filter(function (e) { return e.at >= q0; }).map(function (e) { return [e.at - q0, 'ending: ' + e.why + (e.how ? ' -> ' + e.how : '')]; }),
      snap1.lost.filter(function (l) { return l.at >= q0; }).map(function (l) { return [l.at - q0, 'lost: ' + l.why]; }),
      snap1.launches.filter(function (l) { return l.at >= q0; }).map(function (l) { return [l.at - q0, 'launch ' + l.how + ' ' + (l.ok ? 'ok' : l.error) + ' (' + l.ms + ' ms)']; })
    ).sort(function (a, b) { return a[0] - b[0]; });
    var cur = run.eng.real.current();
    P.engineTune = cur ? { gen: cur.gen, name: cur.name, restarts: cur.restarts, restartOf: cur.restartOf, running: cur.running, error: cur.error } : null;
    var ff = run.lastOf('firstFrame', ch.id, mark);
    P.zapMs = ff ? ff.zapMs : null;
    P.phases = run.phasesSince(mark, P.quitAt);
    var pr = await M.probeGet('/probe', 3000);
    P.probe = pr.ok ? { life: (pr.json.life || []).slice(-12), loadedAt: pr.json.loadedAt, uptimeS: pr.json.uptimeS } : { error: pr.error };
    await run.rtsp.poll(2500);
    P.rtsp = rtspFrom(q0);
    P.engineLog = run.eng.real.log().filter(function (l) { return /service|tun|lost|back|ending|playing/.test(l); }).slice(-20);
  }

  // ---- k. keep-alive on one session

  async function partK(P) {
    var ch = found.pro7 || found.erste;
    var rec = await tune(ch, {}, ch.name);
    if (rec.result !== 'playing') { slimFacts(rec); P.tune = brief2(rec); P.skipped = 'not playing: ' + rec.result; return; }
    var st0 = await run.svcGet('/status', 3000);
    P.keepaliveMs = st0 && st0.json && st0.json.config ? st0.json.config.keepaliveMs : null;
    P.sessions = [];
    var t0 = Date.now();
    var ms = T(600000), every = T(60000);
    var stopWatch = run.watchBox(1000, 3000);
    try {
      P.sessions.push([0, sessionOf(st0)]);
      while (Date.now() - t0 < ms) {
        await run.sleep(Math.min(every, ms - (Date.now() - t0)));
        var st = await run.svcGet('/status', 3000);
        if (!st || st.status === 0) {
          // the service's, not the box's: wait for it, then look again
          if (!(await run.serviceTrouble('part k: service /status without an answer: ' + (st ? st.error : '')))) run.check();
          st = await run.svcGet('/status', 3000);
        }
        P.sessions.push([Date.now() - t0, sessionOf(st)]);
      }
    } finally { stopWatch(); }
    P.ms = Date.now() - t0;
    await run.rtsp.poll(2500);
    var reqs = run.rtsp.reqs.filter(function (r) { return !r.before && r.t >= t0; });
    var ids = {};
    P.sessions.forEach(function (x) { if (x[1]) ids[x[1].id] = true; });
    var opt = reqs.filter(function (r) { return r.method === 'OPTIONS'; });
    P.summary = {
      seconds: Math.round(P.ms / 1000), sessionIds: Object.keys(ids), samples: P.sessions.length,
      options: opt.length, optionsAnswered200: opt.filter(function (r) { return r.code === 200; }).length,
      optionsSessions: Object.keys(opt.reduce(function (a, r) { a[r.session] = true; return a; }, {})),
      otherRequests: reqs.filter(function (r) { return r.method !== 'OPTIONS'; }).map(function (r) { return [r.t - t0, r.method, r.code]; }),
      keepalive: P.sessions.length ? (P.sessions[P.sessions.length - 1][1] || {}).keepalive || null : null,
      expectedOptions: P.keepaliveMs ? Math.floor(P.ms / P.keepaliveMs) : null
    };
    run.facts(rec);
    P.stats = run.statsOf(rec.mark, rec.requestedAt, rec.engine ? rec.engine.tuneId : null);
    slimFacts(rec);
    P.tune = brief2(rec);
    P.error = rec.error;
  }

  // ---- b. the long run, then text 'drop' against 'pass'

  function memTrend(ph) {
    var cols = ph.sampleColumns || [], S = ph.samples || [];
    function col(name, scale) {
      var i = cols.indexOf(name);
      var v = S.map(function (x) { return x[i]; }).filter(function (x) { return typeof x === 'number'; });
      return v.length ? { first: Math.round(v[0] * scale * 10) / 10, last: Math.round(v[v.length - 1] * scale * 10) / 10, min: Math.round(Math.min.apply(null, v) * scale * 10) / 10, max: Math.round(Math.max.apply(null, v) * scale * 10) / 10, n: v.length } : null;
    }
    return { tvFreeMB: col('tvFreeMem', 1e-6), svcRssMB: col('svcRss', 1e-6), svcHeapMB: col('svcHeapUsed', 1e-6), appRssMB: col('appRssPages', 4096e-6) };
  }
  function pick(ph) {
    var s = ph ? ph.summary : null;
    if (!s) return null;
    return {
      seconds: Math.round(ph.ms / 1000), tvCpuLoadPct: s.tvCpuLoadPct ? s.tvCpuLoadPct.mean : null, systemBusyPct: s.systemBusyPctFromOsCpus ? s.systemBusyPctFromOsCpus.mean : null,
      serviceCpuPct: s.serviceCpuPctOfOneCore ? s.serviceCpuPctOfOneCore.mean : null, serviceUsPerPacket: s.serviceCpuUsPerRtpPacket,
      appProcessPct: s.appProcessPct, appProcessPctSamples: s.appProcessPctSamples ? s.appProcessPctSamples.mean : null,
      kbps: s.kbps ? s.kbps.mean : null, rtpPackets: s.rtpPackets, rtpLost: s.rtpLost,
      avHolds: ph.playback && ph.playback.avplay ? ph.playback.avplay.holds : null, avHoldMs: ph.playback && ph.playback.avplay ? ph.playback.avplay.holdMs : null,
      clockHolds: ph.clock ? ph.clock.holds : null, clockHoldMs: ph.clock ? ph.clock.holdMs : null, clockMaxBehindMs: ph.clock ? ph.clock.maxBehindMs : null
    };
  }
  async function partB(P) {
    var ch = found.erste;
    P.pageMemory = { start: pageMemory() };
    var rec = await tune(ch, {}, 'Das Erste HD 30 min');
    if (rec.result !== 'playing') { slimFacts(rec); P.tune = brief2(rec); P.skipped = 'not playing: ' + rec.result + (rec.error ? ' ' + rec.error.code : ''); return; }
    var stopWatch = run.watchBox(1000, 3000);
    try {
      await run.sleep(T(5000));
      P.long = await M.phase('Das Erste HD 25 min', T(25 * 60000), T(SAMPLE_MS), { appEach: true });
      run.save();
      run.progress('b 25 min: ' + JSON.stringify(pick(P.long)), pick(P.long));
      P.pass = await M.phase('Das Erste HD 5 min, text pass', T(5 * 60000), T(30000), { appEach: true });
    } finally { stopWatch(); }
    run.facts(rec);
    P.stats = run.statsOf(rec.mark, rec.requestedAt, rec.engine ? rec.engine.tuneId : null);
    slimFacts(rec);
    P.tune = brief2(rec);
    P.memory = memTrend(P.long);
    P.pageMemory.after30 = pageMemory();
    run.save();
    // the same channel with the text PIDs left out (a stop, the tune gap, a new tune)
    var rec2 = await tune(ch, { svcTune: { text: 'drop' } }, 'Das Erste HD text drop');
    if (rec2.result !== 'playing') { slimFacts(rec2); P.dropTune = brief2(rec2); P.dropSkipped = 'not playing: ' + rec2.result + (rec2.error ? ' ' + rec2.error.code : ''); return; }
    var stopWatch2 = run.watchBox(1000, 3000);
    try {
      await run.sleep(T(5000));
      P.drop = await M.phase('Das Erste HD 5 min, text drop', T(5 * 60000), T(30000), { appEach: true });
    } finally { stopWatch2(); }
    // what the service left out (known once it has read the PMT; the tune's answer comes before)
    var stD = await run.svcGet('/status', 3000);
    var tD = stD && stD.json && stD.json.tune ? stD.json.tune : null;
    run.facts(rec2);
    P.dropStats = run.statsOf(rec2.mark, rec2.requestedAt, rec2.engine ? rec2.engine.tuneId : null);
    slimFacts(rec2);
    P.dropTune = brief2(rec2);
    P.pageMemory.end = pageMemory();
    P.compare = { pass: pick(P.pass), drop: pick(P.drop), textDropped: tD ? tD.textDropped : null, statusText: tD ? tD.text : null,
      dropAnswer: rec2.engine && rec2.engine.svcAnswer ? rec2.engine.svcAnswer.text : null };
  }

  // ---- the run

  var PARTS = { h: partH, s: partS, k: partK, b: partB };
  var PART_NAMES = { h: 'Verbergen und zurück', s: 'Dienst beendet und neu gestartet', k: 'Keep-alive 10 Minuten', b: 'Dauerlauf 30 Minuten' };

  async function boxEnd() {
    var e = run.ended;
    closeOpen();
    run.setPhase('ending');
    run.line('Messung wird beendet: Die FRITZ!Box antwortet nicht. Bitte etwa eine Minute warten.', false);
    R.box = { reason: e.detail, at: e.at, part: e.part, sentStopAt: null, waitedMs: null, status: null };
    var u = run.rtsp ? run.rtsp.unanswered(3000) : null;
    R.box.firstUnanswered = u ? { t: u.t - run.t0, method: u.method, uri: u.uri } : null;
    try { run.eng.send('stop', {}); } catch (x) { /* ignore */ }
    run.tunedId = null;
    screensaver(false);
    R.box.sentStopAt = run.rel();
    var w0 = Date.now();
    await U.sleep(BOX_WAIT_MS);
    R.box.waitedMs = Date.now() - w0;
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
    screensaver(false);
    await U.sleep(1500);
    var st = await run.svcGet('/status', 4000);
    await run.close({ reason: reason, status: run.statusBrief(st), logTail: true, line: reason === 'service' ? 'Messung beendet: Der Dienst der App antwortet nicht.' : 'Messung beendet.' });
  }

  async function main() {
    var saved = run.begin();
    run.line('Messung wird vorbereitet …', false);
    run.createEngine();
    run.onMessage = function (type, p) {
      if (type === 'error' && !run.ended && p.channelId && run.part !== 's') run.boxCheck(3000);
    };
    defaults = run.eng.real.options();
    R.defaults = defaults;
    run.progress(saved ? 'Runde C geht weiter (fertig: ' + R.done.join(', ') + ')' : 'Runde C gestartet', { build: run.BUILD, ua: R.ua, resumed: !!saved });
    run.setPhase('running');
    showRunning();
    screensaver(true);
    var ok = await run.loadList();
    if (!ok) { run.end('box', 'channel list fetch failed: ' + JSON.stringify(R.list)); run.check(); }
    found = { erste: run.byName(/^das erste hd$/i, 'tv'), pro7: run.byName(/^prosieben$/i, 'tv') };
    R.channels = { erste: brief(found.erste), pro7: brief(found.pro7) };
    run.progress('Sender: ' + Object.keys(R.channels).map(function (k) { return k + '=' + (R.channels[k] ? R.channels[k].name + ' (' + R.channels[k].mux + ')' : '-'); }).join(', '), R.channels);
    if (!found.erste) { R.error = 'Das Erste HD is not in the channel list'; run.end('failure', R.error); run.check(); }
    if (!(await run.boxCheck(3000))) run.check();
    var pr = await M.probeGet('/probe', 4000);
    R.probe = pr.ok ? { node: pr.json.node, cores: pr.json.cpus ? pr.json.cpus.cores : null, totalmem: pr.json.totalmem, mainError: pr.json.mainError || null, life: (pr.json.life || []).slice(-8) } : { error: pr.error };
    for (var i = 0; i < R.plan.length; i++) {
      var id = R.plan[i];
      if (R.done.indexOf(id) >= 0) continue;
      run.part = id;
      run.partStartedAt = Date.now();
      var P = R.parts[id] = { id: id, name: PART_NAMES[id], startedAt: new Date().toISOString(), startedAtRel: run.rel(), ok: false, error: null };
      run.progress('Teil ' + id + ' (' + PART_NAMES[id] + ') beginnt');
      try {
        // the service first (after part s it is still coming back): not the box's
        P.serviceBefore = await run.serviceFirst('before part ' + id);
        await PARTS[id](P);
        P.ok = !P.skipped;
      } catch (e) {
        if (e === run.ENDED) { P.error = 'ended: ' + run.ended.reason; P.endedAt = run.rel(); run.save(); throw e; }
        P.error = errText(e) + ' ' + String(e && e.stack || '').slice(0, 400);
        R.errors.push([run.rel(), 'part ' + id + ': ' + P.error]);
      }
      P.endedAt = run.rel();
      R.done.push(id);
      run.save();
      await run.progress('Teil ' + id + ' fertig' + (P.ok ? '' : P.skipped ? ' (übersprungen: ' + P.skipped + ')' : ' mit Fehler: ' + P.error), { part: id });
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
