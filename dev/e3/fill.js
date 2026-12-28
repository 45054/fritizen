// SPDX-License-Identifier: GPL-3.0-or-later
// E3 start-filling run on the TV (dev only; the page of the package tools/tv-e3.sh fill builds,
// never part of the app). The setting "Schneller umschalten": what the filling ahead of the first
// picture (POST /tune fill, service/lib/fill.js) saves, and when AVPlay holds. Unattended:
//   Lilo.TV, ProSieben and Das Erste HD in turn, so every tune is a channel change; three rounds,
//   in each every channel twice with the filling and twice without, taking turns. 36 tunes, each
//   played for 20 s: prepareMs, zapMs, every hold with its time, retries, what the service filled in.
// Everything else as the app has it (the engine's defaults, buffer 1000 ms). The result is the
// table per channel and filling (R.summary): the median of prepareMs against that without,
// and the holds by 5 s of playing.
// Box rules, the stop rule, the end by OK or Back, the resume after Home (with the round not
// done): as round B (dev/e3/round-b.js), on dev/e3/common.js.
// window.FTV_E3 = { report, timeScale (the 20 s; the tune gap stays), rounds (3), fills (the
// fillings of a round) }. ES2017, classic script.
(function () {
  'use strict';
  var U = window.FTV_E3U;
  var C0 = window.FTV_E3 || {};
  var ROUNDS = [];
  for (var n = 1; n <= (C0.rounds || 3); n++) ROUNDS.push('r' + n);
  var run = U.run({ kind: 'fritizen-e3-fill', name: 'Startfüllung', storeKey: 'ftv.e3.fill', limitMs: 32 * 60000, parts: ROUNDS });
  var R = run.R, T = run.T, brief = U.brief, errText = U.errText;
  var GAP_MS = 4500;                 // between two tunes, never scaled
  var TUNE_WAIT_MS = 25000;
  var WATCH_MS = T(20000), BIN_MS = T(5000);
  var BOX_WAIT_MS = T(60000);
  var FILLS = C0.fills || ['off', 'es2', 'off', 'es2'];
  R.rules = { tuneGapMs: GAP_MS, tuneWaitMs: TUNE_WAIT_MS, watchMs: WATCH_MS, boxWaitMs: BOX_WAIT_MS, noAnswerMs: 3000, fills: FILLS };
  var channels = [], defaults = null, sent = 0, total = 0;

  // the tunes of round r (0, 1, ...): [channel, filling]
  function planOf(r) {
    var out = [];
    FILLS.forEach(function (f, s) {
      channels.forEach(function (ch, c) {
        var fill = FILLS[(s + c + r) % FILLS.length];
        out.push([ch, fill]);
      });
    });
    return out;
  }
  function showRunning(overPicture) {
    var m = Math.max(1, Math.round((total - sent) * (3500 + WATCH_MS) / 60000));
    run.line('Messung läuft, noch etwa ' + m + (m === 1 ? ' Minute' : ' Minuten') + '. OK oder Zurück beendet sie.', overPicture);
  }

  var openRec = null;      // the tune whose result is not taken yet (an end takes it)
  function take(rec) {
    if (openRec !== rec) return;
    openRec = null;
    run.facts(rec);
    var ff = rec.firstFrame || {}, e = rec.engine || {}, p = rec.player || {};
    ['zapMs', 'tuneMs', 'prepareMs', 'playToRunMs', 'heldMs', 'bufferMs'].forEach(function (k) { rec[k] = ff[k] === undefined ? null : ff[k]; });
    rec.retries = e.prepRetries === undefined ? null : e.prepRetries;
    rec.retryLog = e.retryLog || null;
    rec.timing = e.timing || null;
    rec.marks = e.marks || null;
    rec.svcFill = e.svcAnswer ? e.svcAnswer.fill : null;
    rec.holds = p.nHolds === undefined ? null : p.nHolds;
    rec.holdMs = p.holdMs === undefined ? null : p.holdMs;
    // every hold as [ms after the clock ran, its length]; the player counts from its start, 'open'
    var ran = rec.marks && rec.marks.running - rec.marks.open;
    rec.holdsAt = ran && p.holds ? p.holds.map(function (h) { return [Math.round(h[0] - ran), Math.round(h[1] - h[0])]; }) : null;
    rec.playerErrors = p.errors || null;
    ['mark', 'firstFrame', 'engine', 'player', 'tracks', 'avTracks', 'facts', 'phases', 'options', 'label', 'requestedAtMs'].forEach(function (k) { delete rec[k]; });
  }

  async function one(P, ch, fill) {
    var stopWatch = null;
    try {
      var rec = await run.tune(ch, {
        gapMs: GAP_MS, waitMs: 0, label: ch.name + ' ' + fill, beforeSend: function () { return run.noPending(3000); },
        options: { bufferMs: defaults.bufferMs, svcTune: Object.assign({}, defaults.svcTune, { fill: fill }), minTuneGapMs: 4000, retryPrepare: defaults.retryPrepare }
      });
      rec.n = ++sent;
      rec.round = P.id;
      rec.fill = fill;
      openRec = rec;
      P.tunes.push(rec);
      showRunning(true);
      stopWatch = run.watchBox(500, 3000);
      await run.settle(rec, ch, TUNE_WAIT_MS);
      if (rec.result === 'playing') {
        await run.sleep(WATCH_MS);
        var st = await run.svcGet('/status', 3000), s = st && st.json ? st.json.stats : null;
        if (s) { rec.filled = s.filled; rec.kbps = s.kbps; rec.rtpLoss = s.rtpLoss; rec.maxGapMs = s.rtp ? s.rtp.maxGapMs : null; }
      }
      take(rec);
      run.save();
      run.progress(sent + '/' + total + ' ' + ch.name + ' ' + fill + ': ' + rec.result + (rec.error ? ' ' + rec.error.code : '') + ', prepare ' + rec.prepareMs + ' ms, zap ' + rec.zapMs +
        ' ms, Aussetzer ' + rec.holds + (rec.retries ? ', Versuche ' + (rec.retries + 1) : ''));
    } finally { if (stopWatch) stopWatch(); }
  }

  // ---- the table

  function dist(v) {
    var s = v.filter(function (x) { return typeof x === 'number'; }).sort(function (a, b) { return a - b; });
    if (!s.length) return null;
    var h = Math.floor(s.length / 2);
    return { n: s.length, min: s[0], median: s.length % 2 ? s[h] : Math.round((s[h - 1] + s[h]) / 2), max: s[s.length - 1] };
  }
  function summary() {
    var all = [];
    ROUNDS.forEach(function (id) { if (R.parts[id]) all = all.concat(R.parts[id].tunes || []); });
    var rows = [];
    var order = ['off', 'es2'];
    (R.channels || []).forEach(function (ch) {
      var base = null;
      order.forEach(function (fill) {
        var ts = all.filter(function (t) { return t.channel.id === ch.id && t.fill === fill; });
        if (!ts.length) return;
        // a tune AVPlay ran only on the retry says nothing about the filling's prepare
        var clean = ts.filter(function (t) { return t.result === 'playing' && !t.retries; });
        var row = {
          channel: ch.name, fill: fill, tunes: ts.length, playing: ts.filter(function (t) { return t.result === 'playing'; }).length,
          retried: ts.filter(function (t) { return t.retries; }).length, errors: ts.filter(function (t) { return t.error; }).map(function (t) { return t.error.code; }),
          prepareMs: dist(clean.map(function (t) { return t.prepareMs; })), zapMs: dist(clean.map(function (t) { return t.zapMs; })),
          holds: clean.reduce(function (a, t) { return a + (t.holds || 0); }, 0), holdMs: clean.reduce(function (a, t) { return a + (t.holdMs || 0); }, 0), againstOffMs: null,
          holdsBy: [0, 0, 0, 0]        // in the first 5 s of playing, the second, ...
        };
        clean.forEach(function (t) { (t.holdsAt || []).forEach(function (h) { row.holdsBy[Math.max(0, Math.min(3, Math.floor(h[0] / BIN_MS)))] += 1; }); });
        if (fill === 'off') base = row.prepareMs;
        else if (base && row.prepareMs) row.againstOffMs = row.prepareMs.median - base.median;
        rows.push(row);
      });
    });
    return rows;
  }

  // ---- the ends (as dev/e3/round-b.js)

  function closeOpen() {
    var rec = openRec;
    if (!rec) return;
    try { rec.endedBy = run.ended ? run.ended.reason : null; take(rec); } catch (e) { R.errors.push([run.rel(), 'closeOpen: ' + errText(e)]); }
  }

  async function boxEnd() {
    var e = run.ended;
    closeOpen();
    run.setPhase('ending');
    run.line('Messung wird beendet: Die FRITZ!Box antwortet nicht. Bitte etwa eine Minute warten.', false);
    R.box = { reason: e.detail, at: e.at, part: e.part, sentStopAt: null, waitedMs: null, status: null };
    var u = run.rtsp ? run.rtsp.unanswered(3000) : null;
    R.box.firstUnanswered = u ? { t: u.t - run.t0, method: u.method, uri: u.uri } : null;
    // one stop: the service drops a tune still waiting for its SETUP and ends the session
    try { run.eng.send('stop', {}); } catch (x) { /* ignore */ }
    run.tunedId = null;
    R.box.sentStopAt = run.rel();
    var w0 = Date.now();
    await U.sleep(BOX_WAIT_MS);
    R.box.waitedMs = Date.now() - w0;
    var st = await run.svcGet('/status', 4000);
    R.box.status = run.statusBrief(st);
    R.summary = summary();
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
    R.summary = summary();
    await run.close({ reason: reason, status: run.statusBrief(st), logTail: true, line: reason === 'service' ? 'Messung beendet: Der Dienst der App antwortet nicht.' : 'Messung beendet.' });
  }

  // ---- the run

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
    run.progress(saved ? 'Startfüllung geht weiter (fertig: ' + R.done.join(', ') + ')' : 'Startfüllung gestartet', { build: run.BUILD, ua: R.ua, resumed: !!saved });
    run.setPhase('running');
    var ok = await run.loadList();
    if (!ok) { run.end('box', 'channel list fetch failed: ' + JSON.stringify(R.list)); run.check(); }
    channels = [run.byName(/^lilo\.?\s*tv$/i, 'tv'), run.byName(/^prosieben$/i, 'tv'), run.byName(/^das erste hd$/i, 'tv')].filter(Boolean);
    R.channels = channels.map(brief);
    run.progress('Sender: ' + channels.map(function (c) { return c.name + ' (' + c.mux + ')'; }).join(', '), R.channels);
    if (channels.length < 2) { R.error = 'fewer than two of the channels are in the list'; run.end('failure', R.error); run.check(); }
    ROUNDS.forEach(function (id, r) { var len = planOf(r).length; total += len; if (R.done.indexOf(id) >= 0) sent += len; });
    showRunning(false);
    if (!(await run.boxCheck(3000))) run.check();
    for (var i = 0; i < ROUNDS.length; i++) {
      var id = ROUNDS[i];
      if (R.done.indexOf(id) >= 0) continue;
      run.part = id;
      var P = R.parts[id] = { id: id, startedAt: new Date().toISOString(), startedAtRel: run.rel(), tunes: [] };
      var plan = planOf(i);
      for (var k = 0; k < plan.length; k++) await one(P, plan[k][0], plan[k][1]);
      P.endedAt = run.rel();
      R.done.push(id);
      R.summary = summary();
      run.save();
      await run.progress('Runde ' + (i + 1) + ' von ' + ROUNDS.length + ' fertig', R.summary);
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
      var p = why === 'box' ? boxEnd() : why === 'hidden' ? run.interrupted() : normalEnd(why);
      p.catch(function (x) { R.errors.push([run.rel(), 'end: ' + errText(x)]); });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
