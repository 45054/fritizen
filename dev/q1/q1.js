// SPDX-License-Identifier: GPL-3.0-or-later
// Work package Q1: the measurements against the targets (docs/measurements.md §2), on the TV, in the
// real app. Dev only: tools/tv-q1.sh injects this file into a copy of index.html (with
// dev/q1/calc.js; dev/e3/common.js, whose reader of the service's log it uses, is in the
// package and loaded once the first picture runs, so that it costs the start nothing) and makes
// the service probe (dev/e3/service-probe.js) the package's service entry; the normal package
// never contains any of it. The app runs as it is (its interface, the real engine, the relay
// service); this driver presses keys (synthetic key events with the real Tizen key codes
// through `document`, so js/keys.js and the store are exercised), watches the store and the
// engine's messages, and posts text/plain JSON to the receiver on the dev PC (tools/recv-run.py:
// /progress after each step, /report once at the end).
//
// One run per package build (FTV_Q1.runTag). It spans several starts of the app: the page ends
// the app and asks the receiver to launch it again (a progress line with `relaunch: true`), so
// that the start itself is measured; what is done is kept in localStorage (ftv.q1.state).
//   starts  every page load: navigation start -> script ends -> boot -> channel list -> first
//           tune -> running picture. The first start follows the install (the relay service is
//           not running: "install"); then starts with the service ended first ("cold") and
//           with the service left running ("warm"), FTV_Q1.starts (default cold, cold, warm, warm,
//           warm);
//   keys    key -> infobar: ► shows the infobar (30 times); a held CH key steps through the
//           channels without tuning (25 up, 25 down); per step h, f1, r1, f2 as in
//           dev/tv-probe.js (U6, U7), now with the real engine and a channel playing;
//   list    the channel list: 50 steps down, 10 wraps between the first and the last channel;
//           the guide: 30 steps down; opening and closing them;
//   home    the tuner after the app is hidden: the page hides itself (hide(), as round C of E3;
//           the service probe brings it back after 8 s), 5 times: the page's hidden event ->
//           the stop at the service -> the TEARDOWN at the box; the return -> SETUP -> picture;
//   zap     channel changes with the engine's own time (firstFrame.zapMs): 30 across
//           multiplexes (two of them to a radio channel and two back), 10 inside each of up to
//           three multiplexes, then 20 presses of CH up with the key step measured; the app
//           process's memory before, after, and over 5 minutes of rest;
//   soak    after one more start (a fresh page process): 4 hours of use: a channel change every
//           10 minutes, a short use of the interface (infobar, channel list, guide) every 10
//           minutes, a memory and load sample every minute (app process, relay service, TV).
//           With FTV_Q1.soakStill the long run stays on one channel: no change, no use of the
//           interface; the copies of the programme data the engine writes are noted with it;
//   stations  (only when named; before all other parts) the channels named in FTV_Q1.stations, one
//           after the other: does each play, after what time, what the engine says when it does
//           not, how the stream stands after FTV_Q1.stationMs; then the home channel again;
//   idle    (only when named) before the long run's own restart: the control without our stream.
//           The app stays on the screen, the stream is stopped as the app stops it when it is
//           hidden (store.setVisible(false): the box gets its TEARDOWN), samples as in the long
//           run; at the end the app takes the channel up again (store.setVisible(true));
//   rest    (only when named) the same once more right after the long run, in its app process;
//   churn   (only when named) what a copy of the programme data adds: a channel change every 200 s
//           between two channels, a sample every 10 s. The app writes a copy at most every 5
//           minutes, so of three changes two are followed by a copy (one after about 20 s, one
//           after about 120 s) and one is not;
//   teletext (only when named) one channel with teletext closed, opened, left open, subtitles on, and
//           the reader alone: per stretch the loss, the holds, the load and the page's long tasks;
//   after   (only when named) what the TV gets back when the app ends: the app ends itself and
//           is started again, first with the relay service left running, then with the service
//           ended too; after each start three minutes of samples as in the long run.
// Every sample has the whole TV's memory (Q.TV_COLUMNS: all processes together, and the kernel's
// own figures as far as the sandbox lets the service read them). At the start and the end of
// every stretch of samples and every FTV_Q1.procMs in between a snapshot of all processes is
// taken (Q.packSnapshot; the processes' names once in S.procs). Rows and snapshots go out with
// the progress lines, again and again until the PC has confirmed them (P.sent); when the saved
// state no longer fits, it is saved without what the PC has (save()).
// The stream of a part that measures one (soak, churn, after; at rest in zap: said only) is watched
// (streamWatch): a message of the app, or a channel that does not play, is said to the PC at once,
// and how it comes back is recorded. The app tunes again by itself where its message counts down
// to that; only where it does not, the driver chooses the same channel again after FTV_Q1.retryMs
// (20 s), each time it fails after twice the wait, 5 minutes at most.
// Box rules: the driver's own changes are sent no earlier than 4.5 s after the previous tune
// request (the app's own gap of 2 s stays as it is); a change is the service's TEARDOWN + SETUP
// + PLAY. Stop rule as in E3: an RTSP request without an answer for 3 s (the service's own log,
// GET /log) or a BOX_UNREACHABLE the box caused ends the run: one stop, nothing sent for 60 s
// (nor by the app's countdown, see quiet()), one status check, the report.
// The app's stored values (settings, favourites, last channel) are not touched: for the run the
// app reads and writes them under a prefix ("q1."), so it runs with its defaults.
// A real key of the remote never reaches the app during the run; OK or Back ends the run (the
// tuner is released, the report goes out), on the last screen they close the app.
// Hidden by someone (Home): the stream stops (the app does that); shown again within 30
// minutes the page loads anew and goes on with the part that was cut. After a longer break,
// and after the run, the package behaves as the normal app.
//
// window.FTV_Q1 = { report, runTag, probe, appId, appComm (desktop), timeScale (desktop: the
//   stretches shortened; the tune gap never), starts: ['cold', ...], parts: ['keys', ...] (the
//   parts to run, default the five of the targets; `logos`, the channel list with logos, and
//   `programmes` and `kept`, the programme data, `find`, `teletext`, `idle`, `rest`, `churn` and `after` only
//   when they are named), logoSteps, logoWaitMs, loadLimitMs, soakMs, soakStill, sampleMs, changeMs,
//   idleMs (idle and rest, each), churnMs, churnChangeMs, churnSampleMs, procMs, afterMs, ttxMs (teletext,
//   a stretch), ttxOpenMs (left open), ttxSubsMs, retryMs (0: no retry by the driver), stations: ['name', ...],
//   stationMs, limitMs, hides, zapOther,
//   zapSame, zapWalk, radioAt, restMs, common (the path of dev/e3/common.js) }; window.FTV_BUILD;
//   window.FTV_Q1_T0 (performance.now() before the driver's scripts). ES2017, classic script.
(function (root) {
  'use strict';
  var C = root.FTV_Q1 || {};
  var Q = root.FTV_Q1C;
  var doc = root.document;
  var perf = root.performance;
  var NAV = perf && perf.timing ? perf.timing.navigationStart : Date.now();
  var STATE_KEY = 'ftv.q1.state', ALIVE_KEY = 'ftv.q1.alive', APP_PREFIX = 'q1.';
  var APP_KEYS = ['ftv.settings', 'ftv.favs', 'ftv.last', 'ftv.tab'];
  var RESUME_MS = 30 * 60000;
  var SCALE = typeof C.timeScale === 'number' && C.timeScale > 0 ? C.timeScale : 1;
  function T(ms) { return Math.max(400, Math.round(ms * SCALE)); }
  var REPORT = String(C.report || '').replace(/\/$/, '');
  var PROBE = String(C.probe || 'http://127.0.0.1:8799').replace(/\/$/, '');
  var APP_ID = C.appId || 'Fritizen01.Fritizen';
  var GAP_MS = 4500;                 // between two tune requests of the driver: never scaled
  var SETTLE_MS = 25000;             // to playing or error (the engine's own limit is 16 s)
  var NO_ANSWER_MS = 3000;
  var BOX_WAIT_MS = T(60000);
  var DWELL_MS = T(3000);
  var SOAK_MS = C.soakMs || 4 * 3600000;
  var SAMPLE_MS = C.sampleMs || 60000;
  var CHANGE_MS = C.changeMs || 600000;
  var SOAK_STILL = C.soakStill === true;   // the long run on one channel: no change, no use of the interface
  var AFTER_MS = C.afterMs || 180000;      // the part `after`: the samples after each start
  var AFTER_KINDS = ['warm', 'cold'];
  var IDLE_MS = C.idleMs || 40 * 60000;    // the parts `idle` and `rest`, each
  var CHURN_MS = C.churnMs || 45 * 60000;
  var CHURN_CHANGE_MS = C.churnChangeMs || 200000;
  var CHURN_SAMPLE_MS = C.churnSampleMs || 10000;
  var TTX_MS = T(C.ttxMs || 60000), TTX_OPEN_MS = T(C.ttxOpenMs || 180000), TTX_SUBS_MS = T(C.ttxSubsMs || 120000);   // the part `teletext`
  var PROC_MS = C.procMs || 300000;        // between two snapshots of the processes
  // a stream that is gone and that the app does not try again: the first wait before the driver
  // chooses the channel again (0: never), and the longest
  var RETRY_MS = C.retryMs === 0 ? 0 : Math.max(GAP_MS, T(C.retryMs || 20000));
  var RETRY_MAX_MS = Math.max(RETRY_MS, T(300000));
  var CLEAR_MS = 30000;              // of the stretch: no retry when a planned change is closer than this
  var STATIONS = Array.isArray(C.stations) ? C.stations.slice(0, 60) : [];
  var STATION_MS = C.stationMs || 30000;   // the part `stations`: how long each stays
  function partNamed(k) { return Array.isArray(C.parts) && C.parts.indexOf(k) >= 0; }
  var EXTRA_MS = (partNamed('idle') ? IDLE_MS : 0) + (partNamed('rest') ? IDLE_MS : 0) + (partNamed('churn') ? CHURN_MS : 0) + (partNamed('stations') ? STATIONS.length * (STATION_MS + 30000) : 0);
  var LIMIT_MS = C.limitMs || Math.round((SOAK_MS + EXTRA_MS) * SCALE) + 75 * 60000;
  var KEY = { ok: 13, back: 10009, left: 37, up: 38, right: 39, down: 40, chUp: 427, chDown: 428, guide: 458, blue: 406 };
  var KNOWN = [/^das erste hd$/i, /^prosieben$/i, /^qvc\s*hd$/i, /^lilo\.?\s*tv$/i, /^zdf hd$/i, /^wedotv\s*movies\s*hd$/i, /^rbb berlin hd$/i, /^sonnenklar\.tv hd$/i];
  var SAME_FIRST = [/^das erste hd$/i, /^zdf hd$/i, /^prosieben$/i];
  var SOAK_COLUMNS = ['tMs', 'appRssMB', 'appCpuPct', 'svcHeapMB', 'svcProcRssMB', 'svcMaxRssMB', 'tvFreeMB', 'jsHeapMB', 'domNodes', 'tvLoadPct', 'kbps', 'rtpLoss', 'holds', 'holdMs', 'pauses100', 'phase', 'appPid'].concat(Q.TV_COLUMNS);
  var PART_NAMES = { stations: 'einzelne Sender', keys: 'Tasten und Infobar', list: 'Senderliste und Programmübersicht', logos: 'Senderliste mit Logos', programmes: 'Programmdaten laden', kept: 'Start mit behaltenen Programmdaten', find: 'FRITZ!Box suchen', teletext: 'Teletext und Untertitel', home: 'Verbergen und zurück', zap: 'Senderwechsel', idle: 'Ruhe ohne Sender', soak: 'Dauerlauf', rest: 'Ruhe ohne Sender nach dem Dauerlauf', churn: 'Umschalten und Programmdaten', after: 'Speicher nach dem Ende der App' };

  function now() { return Math.round(perf.now() * 10) / 10; }      // ms since the navigation start
  function errText(e) { return e && e.name ? e.name + ': ' + e.message : String(e); }
  function sleepPlain(ms) { return new Promise(function (r) { setTimeout(r, Math.max(0, ms)); }); }
  function brief(c) { return c ? { id: c.id, num: c.num, name: c.name, kind: c.kind, mux: c.mux } : null; }
  function mb(bytes) { return typeof bytes === 'number' ? Math.round(bytes / 1e5) / 10 : null; }

  // ---- the saved state and what this page load is

  function readState() {
    try { return JSON.parse(root.localStorage.getItem(STATE_KEY) || 'null'); } catch (e) { return null; }
  }
  var S = readState();
  var aliveAt = 0;
  try { aliveAt = Number(root.localStorage.getItem(ALIVE_KEY)) || 0; } catch (e) { aliveAt = 0; }
  var mode;
  if (!C.runTag) mode = 'off';
  else if (!S || S.runTag !== C.runTag) mode = 'fresh';
  else if (S.finished) mode = 'off';
  else if (Date.now() - Math.max(S.savedAt || 0, aliveAt) > RESUME_MS) mode = 'stale';
  else mode = 'resume';
  var active = mode === 'fresh' || mode === 'resume';
  // The part `logos` compares the lists with and without the logo pictures kept in memory: the
  // app's loader must start without keeping them (js/main.js reads this before it boots).
  var LOGOS_PART = Array.isArray(C.parts) && C.parts.indexOf('logos') >= 0;
  // parts that are not measurements of the targets: they run only when FTV_Q1.parts names them
  var ONLY_NAMED = { stations: true, logos: true, programmes: true, kept: true, find: true, teletext: true, idle: true, rest: true, churn: true, after: true };
  var named = partNamed;
  if (active && LOGOS_PART) root.FTV_LOGO_PINNING = false;

  if (mode === 'fresh') {
    S = {
      runTag: C.runTag, runId: 'q1-' + Date.now().toString(36), startedAtMs: Date.now(), savedAt: Date.now(), finished: false,
      queue: Array.isArray(C.starts) ? C.starts.slice() : ['cold', 'cold', 'warm', 'warm', 'warm'],
      expect: null, loads: [], starts: [], done: [], parts: {}, interrupted: [], errors: [], realKeys: [], soakRestarted: false, lastTuneAt: 0, relaunches: 0
    };
    // the app of this run starts with its defaults
    try { APP_KEYS.forEach(function (k) { root.localStorage.removeItem(APP_PREFIX + k); }); } catch (e) { /* ignore */ }
  }
  // The state as it is saved when it no longer fits. level 1: without the snapshots of the
  // processes the PC has confirmed (sent), 2: without any snapshot, 3: without the rows of
  // samples as well. What is left out is counted (dropped, droppedRows). The page itself keeps
  // everything; after the next page load the rest is on the PC only (dev/q1/summary.js --fill).
  function lighter(level) {
    var c = Object.assign({}, S, { parts: {} });
    Object.keys(S.parts).forEach(function (k) {
      var P = S.parts[k];
      if (P && P.snaps && P.samples) {
        var sent = P.sent || { rows: 0, snaps: 0 }, from = level > 1 ? P.snaps.length : sent.snaps, row = level > 2 ? P.samples.length : 0;
        P = Object.assign({}, P, { snaps: P.snaps.slice(from), samples: P.samples.slice(row), sent: { rows: Math.max(0, sent.rows - row), snaps: Math.max(0, sent.snaps - from) },
          dropped: (P.dropped || 0) + from, droppedRows: (P.droppedRows || 0) + row });
      }
      c.parts[k] = P;
    });
    return JSON.stringify(c);
  }
  // S.saving: what saving costs and whether it worked (in the report as `state`)
  function store1(text) {
    var V = S.saving;
    try { root.localStorage.setItem(STATE_KEY, text); V.chars = text.length; V.maxChars = Math.max(V.maxChars, text.length); return true; } catch (e) { V.error = errText(e); return false; }
  }
  // true: saved, whole or lighter
  function save() {
    if (!S) return false;
    if (!S.saving) S.saving = { saves: 0, chars: 0, maxChars: 0, maxMs: 0, failed: 0, lighter: 0, error: null };
    var V = S.saving, t0 = perf.now(), ok = false;
    // what the page noted of errors goes with the state, so that a later page load reports it
    while (pageErrors.length && S.errors.length < 200) S.errors.push([Math.max(0, S.loads.length - 1)].concat(pageErrors.shift()));
    S.savedAt = Date.now();
    V.saves += 1;
    try {
      ok = store1(JSON.stringify(S));
      if (!ok) { V.lighter += 1; ok = store1(lighter(1)) || store1(lighter(2)) || store1(lighter(3)); }
      // a finished run must stay finished: the next start is the normal app
      if (!ok && S.finished) ok = store1(JSON.stringify({ runTag: S.runTag, finished: true, savedAt: S.savedAt }));
    } catch (e) { V.error = errText(e); }
    alive();
    V.maxMs = Math.max(V.maxMs, Math.round(perf.now() - t0));
    if (!ok) {
      // the run goes on and its report will be whole; only a page load after this one would not
      // know of it. Said once in the errors and at once on the PC
      V.failed += 1;
      if (V.failed === 1) {
        pageErrors.push([now(), 'localStorage: ' + V.error]);
        progress('Der Zwischenstand lässt sich nicht speichern (' + V.error + '); die Messung läuft weiter');
      }
    }
    return ok;
  }
  function alive() { try { root.localStorage.setItem(ALIVE_KEY, String(Date.now())); } catch (e) { /* ignore */ } }

  // ---- collectors that must exist before the app boots

  var pageErrors = [], visibility = [], longTasks = [], marks = [], startup = {};
  // what the driver's own scripts (dev/q1/calc.js and this file) add to the start
  startup.driverStart = typeof root.FTV_Q1_T0 === 'number' ? Math.round(root.FTV_Q1_T0 * 10) / 10 : null;
  var run = { ended: null, part: null, phase: 'loading', closing: false, exiting: false, expectHidden: false, onVisibility: null };
  var ENDED = { ended: true };

  root.addEventListener('error', function (e) {
    var t = e.target;
    if (t && t !== root && (t.src || t.href)) pageErrors.push([now(), 'resource: ' + String(t.src || t.href).slice(-80)]);
    else if (t && t !== root && t.tagName) pageErrors.push([now(), 'element: ' + t.tagName]);
    else if (pageErrors.length < 60) pageErrors.push([now(), String(e.message).slice(0, 300), String(e.filename || '').slice(-60) + ':' + e.lineno]);
  }, true);
  root.addEventListener('unhandledrejection', function (e) {
    if (e.reason === ENDED) return;
    if (pageErrors.length < 60) pageErrors.push([now(), 'unhandled rejection: ' + String(e.reason && e.reason.message || e.reason).slice(0, 300)]);
  });
  try {
    new root.PerformanceObserver(function (list) {
      list.getEntries().forEach(function (en) { if (longTasks.length < 2000) longTasks.push([Math.round(en.startTime), Math.round(en.duration)]); });
    }).observe({ entryTypes: ['longtask'] });
    startup.longTaskSupport = true;
  } catch (e) { startup.longTaskSupport = false; }
  doc.addEventListener('DOMContentLoaded', function () { startup.domContentLoaded = now(); });

  // The marks tools/tv-q1.sh puts after every script of the app. After js/store.js: the app's
  // stored values live under a prefix during the run. After js/main.js: FTV.boot is timed.
  root.FTV_Q1_MARK = function (name) {
    marks.push([name, now()]);
    var FTV = root.FTV;
    if (!active || !FTV) return;
    if (/store\.js$/.test(name) && FTV.store && !FTV.store.q1) {
      var orig = FTV.store.defaultBackend;
      FTV.store.q1 = true;
      FTV.store.defaultBackend = function (win) {
        var b = orig(win);
        if (!b) return b;
        return {
          getItem: function (k) { return b.getItem(APP_PREFIX + k); },
          setItem: function (k, v) { return b.setItem(APP_PREFIX + k, v); },
          removeItem: function (k) { return b.removeItem(APP_PREFIX + k); }
        };
      };
    }
    if (/main\.js$/.test(name) && typeof FTV.boot === 'function' && !FTV.boot.q1) {
      var boot = FTV.boot;
      var wrapped = function () {
        var t = now();
        var app = boot.apply(this, arguments);
        if (!startup.boot) { startup.boot = { start: t, end: now() }; attach(app); }
        return app;
      };
      wrapped.q1 = true;
      FTV.boot = wrapped;
    }
  };

  // ---- waits that end with the run

  var waiters = [];
  function end(reason, detail) {
    if (run.ended) return false;
    run.ended = { reason: reason, detail: detail === undefined ? null : detail, at: Date.now() - S.startedAtMs, part: run.part };
    var w = waiters;
    waiters = [];
    w.forEach(function (f) { try { f(); } catch (e) { /* ignore */ } });
    return true;
  }
  function check() { if (run.ended) throw ENDED; }
  function sleep(ms) {
    return new Promise(function (resolve, reject) {
      if (run.ended) { reject(ENDED); return; }
      var h = null;
      var f = function () { clearTimeout(h); reject(ENDED); };
      waiters.push(f);
      h = setTimeout(function () { var i = waiters.indexOf(f); if (i >= 0) waiters.splice(i, 1); resolve(); }, Math.max(0, ms));
    });
  }
  function waitFor(cond, ms, every) {
    return new Promise(function (resolve, reject) {
      if (run.ended) { reject(ENDED); return; }
      var start = Date.now(), h = null;
      var f = function () { clearTimeout(h); reject(ENDED); };
      waiters.push(f);
      function off() { var i = waiters.indexOf(f); if (i >= 0) waiters.splice(i, 1); }
      (function poll() {
        var v = null;
        try { v = cond(); } catch (e) { v = null; }
        if (v) { off(); resolve(v); return; }
        if (Date.now() - start > ms) { off(); resolve(null); return; }
        h = setTimeout(poll, every || 50);
      }());
    });
  }

  // ---- posts

  function post(path, obj) {
    return new Promise(function (resolve) {
      try {
        if (!REPORT) { resolve(0); return; }
        var x = new root.XMLHttpRequest();
        x.open('POST', REPORT + path, true);
        x.timeout = 15000;
        x.setRequestHeader('Content-Type', 'text/plain');
        x.onload = function () { resolve(x.status); };
        x.onerror = function () { resolve(0); };
        x.ontimeout = function () { resolve(0); };
        x.send(JSON.stringify(obj));
      } catch (e) { resolve(0); }
    });
  }
  function progress(text, data, extra) {
    var p = { t: S ? Date.now() - S.startedAtMs : 0, runId: S ? S.runId : null, part: run.part, say: text, now: Date.now(), sinceNav: Math.round(now()) };
    if (data !== undefined) p.data = data;
    Object.keys(extra || {}).forEach(function (k) { p[k] = extra[k]; });
    return post('/progress', p);
  }

  // ---- the line on the screen

  var lineEl = null, lineText = '', screenLog = [];
  function line(text, full) {
    try {
      if (!lineEl && doc.body) {
        lineEl = doc.createElement('div');
        lineEl.id = 'q1-line';
        doc.body.appendChild(lineEl);
      }
      if (!lineEl) return;
      lineEl.style.cssText = full
        ? 'position:absolute;left:0;top:0;width:1920px;height:1080px;box-sizing:border-box;padding:440px 200px 0 200px;text-align:center;background:#000;color:#fff;font:36px/1.5 sans-serif;z-index:99999;pointer-events:none'
        : 'position:absolute;left:0;top:0;width:1920px;box-sizing:border-box;padding:8px 0;text-align:center;background:rgba(0,0,0,.55);color:#fff;font:22px sans-serif;z-index:99999;pointer-events:none';
      if (lineEl.textContent !== text) lineEl.textContent = text;
      if (lineText !== text && screenLog.length < 200) screenLog.push([S ? Date.now() - S.startedAtMs : 0, text]);
      lineText = text;
    } catch (e) { /* ignore */ }
  }
  function wanted(k) { return S.done.indexOf(k) < 0 && (ONLY_NAMED[k] ? named(k) : !Array.isArray(C.parts) || C.parts.indexOf(k) >= 0); }
  // the starts the part `after` has still to ask for
  function afterLeft() {
    var a = S.parts.after;
    return wanted('after') ? Math.max(0, AFTER_KINDS.length - (a && a.stages ? a.stages.length + (a.waiting ? 1 : 0) : 0)) : 0;
  }
  // the planned restarts that follow the one asked for now
  function restartsLeft() {
    return S.queue.length + (wanted('kept') && !S.keptRestarted ? 1 : 0) + (wanted('soak') && !S.soakRestarted && C.soakRestart !== false ? 1 : 0) + afterLeft();
  }
  function minutesLeft() {
    var left = 0, soak = S.parts.soak;
    if (S.queue.length) left += S.queue.length * 25000;
    var est = { stations: STATIONS.length * (STATION_MS + 7000), keys: 110000, list: 75000, logos: 330000, programmes: 420000, kept: 40000, find: 60000, teletext: (TTX_MS * 7.7 + TTX_OPEN_MS + TTX_SUBS_MS) + 120000, home: 5 * 30000, zap: 80 * 5500 + 330000 };
    Object.keys(est).forEach(function (k) { if (wanted(k)) left += est[k] * (k === 'zap' && SCALE < 1 ? 0.5 : 1); });
    if (wanted('soak')) left += Math.max(0, SOAK_MS * SCALE - (soak ? soakElapsed() * SCALE : 0));
    ['idle', 'rest', 'churn'].forEach(function (k) {
      if (wanted(k)) left += Math.max(0, (k === 'churn' ? CHURN_MS : IDLE_MS) - (stretchNow && stretchNow.id === k ? (Date.now() - stretchNow.t0) / SCALE : 0)) * SCALE + 15000;
    });
    if (wanted('after')) left += (afterLeft() + (S.parts.after && S.parts.after.waiting ? 1 : 0)) * (AFTER_MS * SCALE + 25000);
    return Math.max(1, Math.round(left / 60000));
  }
  function showRunning() {
    if (run.ended || run.phase !== 'running') return;
    var m = minutesLeft();
    line('Fritizen-Messung läuft' + (run.part ? ' (' + PART_NAMES[run.part] + ')' : '') + ', noch etwa ' + (m >= 90 ? String(Math.round(m / 6) / 10).replace('.', ',') + ' Stunden' : m + (m === 1 ? ' Minute' : ' Minuten')) + '. OK oder Zurück beendet sie.', false);
  }

  // ---- keys of the remote: they never reach the app during the run

  function exitApp(how) {
    run.exiting = true;
    progress('App wird beendet (' + how + ')').then(function () {
      try { root.tizen.application.getCurrentApplication().exit(); } catch (e) { doc.title = 'exit'; }
    });
  }
  function realKey(code, type) {
    if (type !== 'keydown') return;
    if (S && S.realKeys.length < 100) S.realKeys.push([Date.now() - S.startedAtMs, code, run.part]);
    if (code !== KEY.ok && code !== KEY.back) return;
    if (run.closing) { run.closing = false; exitApp(code === KEY.ok ? 'OK' : 'Zurück'); return; }
    if (!run.ended && run.phase !== 'ending') end('user', code === KEY.ok ? 'OK' : 'Zurück');
  }
  if (active) {
    ['keydown', 'keyup'].forEach(function (type) {
      root.addEventListener(type, function (e) {
        if (!e.isTrusted) return;
        e.stopImmediatePropagation();
        e.preventDefault();
        realKey(e.keyCode, type);
      }, true);
    });
    // desktop runs: a key as if from the remote
    root.FTV_Q1_KEY = function (code) { realKey(code, 'keydown'); };
    root.FTV_Q1_STATE = function () { return { phase: run.phase, part: run.part, ended: run.ended, closing: run.closing, line: lineText, mode: mode, done: S.done.slice(), queue: S.queue.length }; };
  }

  // ---- visibility: this listener is the first one (before the engine's and the store's)

  var hiddenAt = null, quieted = false;
  doc.addEventListener('visibilitychange', function (e) {
    var t = Date.now();
    if (visibility.length < 80) visibility.push([S ? t - S.startedAtMs : 0, doc.hidden ? 'hidden' : 'visible', run.part, run.phase]);
    // stopped for good (quiet()): shown again, the app would tune
    if (quieted && !doc.hidden) e.stopImmediatePropagation();
    if (!active || run.exiting) return;
    if (run.expectHidden) {
      if (run.onVisibility) { try { run.onVisibility(!!doc.hidden, t); } catch (e) { pageErrors.push([now(), 'onVisibility: ' + errText(e)]); } }
      return;
    }
    if (doc.hidden) {
      // the app stops the stream itself (js/platform.js -> store.setVisible(false))
      hiddenAt = t;
      if (run.phase === 'running') {
        S.interrupted.push({ part: run.part, at: new Date().toISOString(), why: 'hidden' });
        save();
        end('hidden', 'the app went to the background');
      }
    } else if (run.ended && run.ended.reason === 'hidden') {
      // shown again: the store tunes the last channel in its own handler (the engine may hold
      // that SETUP back for up to 2 s, its own gap). The page stops that tune 4.5 s later and
      // loads anew, so that the new page's first SETUP is never closer than 2 s to it; the run
      // goes on with the part that was cut
      setTimeout(function () {
        try { root.FTV.app.engine.send('stop', {}); } catch (e) { /* ignore */ }
        setTimeout(function () { root.location.reload(); }, 400);
      }, GAP_MS);
    }
  });

  // ---- the app: store, engine, messages

  var app = null, store = null, eng = null;
  var msgs = [];             // [ms since navigation start, type, payload] of this page load
  var first = {};            // the first message of a kind (the start)
  var listErrorsExpected = false;   // the part `find` asks an address where no box is
  // the engine's error messages of this page with its own words: [time of day, { code, detail, tune }]
  var engineErrors = [];
  var boxErrors = [], rtsp = null, seenStartedAt = null, serviceLooks = { failed: 0, replaced: [] };
  function st() { return store.getState(); }
  // The app's message counts down to a new tune of its own (js/state.js: only a message that offers
  // "Neu versuchen", while it is on the screen)
  function counting() { return st().retryIn > 0; }
  // The stream stopped for good: the way of the hidden app, which sends the engine's stop once and
  // ends the countdown of a message, now and for one still to come. After an engine stop alone a
  // message on the screen would tune again.
  // The way back is shut with it: the app is not told when its page is shown again (see `visibility`).
  function quiet() { quieted = true; try { store.setVisible(false); } catch (e) { /* no app */ } }
  // the driver's own questions to the service carry the page's key, as the engine's do
  function svcGet(path, ms) { return root.FTV.net.request({ url: eng.real.service.url(path), timeoutMs: ms || 4000 }); }

  // What the engine knows of the tune an error ended, a few hundred characters at most:
  // { ranMs: from the picture to the error (null: none came), phase: the service's, player: AVPlay's
  // last error, playerMs: how long before the message that came, stalls: the last two times without
  // data, holds, holdMs, kbps, rtpLoss, ccErrors: the last `stats` the page had }
  function tuneWords(id) {
    try {
      var c = eng.real.current(), x = st().stats || {}, m = c && c.marks ? c.marks : {};
      if (!c || c.channelId !== id) return null;
      var at = c.error && typeof c.error.at === 'number' ? c.error.at : null;
      var since = function (t) { return at === null || typeof t !== 'number' ? null : Math.round(at - t); };
      var n = function (v) { return typeof v === 'number' ? v : null; };
      return { ranMs: since(m.running), phase: c.svcPhase || null, player: c.playerError ? (c.playerError.stage + ': ' + c.playerError.error).slice(0, 120) : null, playerMs: c.playerError ? since(m.playerError) : null,
        stalls: (c.stalls || []).slice(-2).map(function (y) { return since(y.at) + ' ms before: ' + (y.resumed ? 'data again' : String(y.detail || y.code).slice(0, 90)); }),
        holds: n(x.holds), holdMs: n(x.holdMs), kbps: n(x.kbps), rtpLoss: n(x.rtpLoss), ccErrors: n(x.ccErrors) };
    } catch (e) { return { error: errText(e).slice(0, 100) }; }
  }
  function attach(a) {
    app = a; store = a.store; eng = a.engine;
    if (!eng || !eng.real) { pageErrors.push([now(), 'the app runs with the mock engine: no measurement']); return; }
    ['channels', 'state', 'tracks', 'firstFrame', 'error'].forEach(function (type) {
      eng.on(type, function (p) {
        var t = now();
        if (type === 'channels') { if (first.channels === undefined) first.channels = t; return; }
        if (type === 'state' && p.phase === 'tuning') { if (first.tuning === undefined) first.tuning = t; if (S) S.lastTuneAt = Date.now(); }
        if (type === 'state' && p.phase === 'playing' && first.playing === undefined) first.playing = t;
        if (type === 'firstFrame' && first.firstFrame === undefined) first.firstFrame = { at: t, p: p };
        if (type === 'error') {
          if (first.error === undefined) first.error = { at: t, code: p.code, detail: String(p.detail || '').slice(0, 200) };
          if (engineErrors.length < 1000) engineErrors.push([Date.now(), { code: p.code, detail: String(p.detail || '').slice(0, 200), tune: engineErrors.length < 100 ? tuneWords(p.channelId) : null }]);
          // "relay service ..." in the detail: the service's, not the box's (js/engine.js)
          if (p.code === 'BOX_UNREACHABLE' && !/relay service/.test(String(p.detail || '')) && !(listErrorsExpected && p.channelId === null)) {
            boxErrors.push([Date.now(), p.detail, p.channelId]);
            // the run ends at the driver's next look; should that take long, the app must not try again
            // before it (its first countdown is 10 s)
            setTimeout(quiet, 5000);
          }
        }
        if (type === 'tracks') p = { channelId: p.channelId, video: p.video };
        if (msgs.length < 20000) msgs.push([t, type, p]);
      });
    });
  }
  function loadScript(src) {
    return new Promise(function (resolve) {
      var el = doc.createElement('script');
      el.src = src;
      el.onload = function () { resolve(true); };
      el.onerror = function () { resolve(false); };
      doc.head.appendChild(el);
    });
  }
  // the reader of the service's log (dev/e3/common.js): every request since this page began
  async function openLog() {
    if (rtsp) return true;
    if (!root.FTV_E3U) await loadScript(C.common || 'dev/e3/common.js');
    if (!root.FTV_E3U || !root.FTV_E3U.rtspLog) return false;
    rtsp = root.FTV_E3U.rtspLog(svcGet, NAV - 500, 15000);
    return true;
  }
  function phaseSince(mark, id) {
    for (var i = mark; i < msgs.length; i++) {
      var m = msgs[i];
      if (m[1] === 'state' && m[2].channelId === id && (m[2].phase === 'playing' || m[2].phase === 'error')) return m;
    }
    return null;
  }
  function lastOf(type, id, mark) {
    for (var i = msgs.length - 1; i >= (mark || 0); i--) {
      var m = msgs[i];
      if (m[1] === type && (!id || m[2].channelId === undefined || m[2].channelId === id)) return m[2];
    }
    return null;
  }

  // ---- the box: the stop rule on the service's own log (as dev/e3/common.js)

  function noteReplaced() {
    var cur = null;
    try { cur = eng.real.service.startedAt(); } catch (e) { cur = null; }
    if (cur === null) return;
    if (seenStartedAt !== null && cur !== seenStartedAt) {
      var n = rtsp.serviceReplaced(cur);
      if (serviceLooks.replaced.length < 20) serviceLooks.replaced.push([Date.now() - S.startedAtMs, seenStartedAt, cur, n]);
    }
    seenStartedAt = cur;
  }
  // true when all is well; ends the run ('box') on an RTSP request without an answer for 3 s or
  // a BOX_UNREACHABLE the box caused. A failed look at the log is the service's (the engine
  // starts it again by itself): counted, not a verdict.
  async function boxCheck() {
    if (run.ended) return false;
    if (boxErrors.length) { end('box', 'BOX_UNREACHABLE: ' + boxErrors[0][1]); return false; }
    var ok = await rtsp.poll(2500);
    if (run.ended) return false;
    if (!ok) { serviceLooks.failed += 1; return true; }
    noteReplaced();
    var u = rtsp.unanswered(NO_ANSWER_MS);
    if (u) { end('box', 'RTSP ' + u.method + ' without an answer for ' + Math.round(NO_ANSWER_MS / 1000) + ' s'); return false; }
    return true;
  }
  function watchBox(everyMs) {
    var on = true;
    (async function loop() {
      while (on && !run.ended) {
        var t = Date.now();
        if (!(await boxCheck())) return;
        await sleepPlain(Math.max(50, everyMs - (Date.now() - t)));
      }
    }()).catch(function (e) { pageErrors.push([now(), 'watchBox: ' + errText(e)]); });
    return function () { on = false; };
  }
  function lastSetupAt() {
    var a = rtsp ? rtsp.of('SETUP') : [];
    return a.length ? a[a.length - 1].t : 0;
  }
  // before a change of the driver: 4.5 s since the last tune request and since the last SETUP
  // in the service's log (the engine may send a SETUP up to 2 s after its request, and a
  // service that was just started later still), every RTSP request answered
  async function beforeTune() {
    for (;;) {
      if (!(await boxCheck())) check();
      var wait = Math.max(S.lastTuneAt || 0, lastSetupAt()) + GAP_MS - Date.now();
      if (wait > 0) { await sleep(Math.min(wait, 1000)); continue; }
      if (!rtsp.pending().length) break;
      await sleep(100);
    }
    check();
  }

  // ---- keys the driver presses

  function keyEvent(type, code, repeat) {
    return new root.KeyboardEvent(type, { key: 'Unidentified', code: '', keyCode: code, which: code, bubbles: true, cancelable: true, repeat: !!repeat });
  }
  function press(code) { doc.dispatchEvent(keyEvent('keydown', code)); doc.dispatchEvent(keyEvent('keyup', code)); }

  var afterQueue = [], channel = null;
  try {
    channel = new root.MessageChannel();
    channel.port1.onmessage = function () { var fn = afterQueue.shift(); if (fn) fn(); };
  } catch (e) { channel = null; }
  function afterTask(fn) { if (channel) { afterQueue.push(fn); channel.port2.postMessage(0); } else setTimeout(fn, 0); }

  // One key step, as dev/tv-probe.js: h, f1 (ft, r1), f2; `effect`: probeFn() changed.
  // o: { repeat (a held key: keydown with repeat, no keyup) }
  function measureStep(code, probeFn, o) {
    o = o || {};
    return new Promise(function (resolve) {
      var done = false;
      var s = { h: null, f1: null, ft: null, r1: null, f2: null, effect: false };
      var before = probeFn();
      var t0 = perf.now();
      doc.dispatchEvent(keyEvent('keydown', code, o.repeat));
      s.h = Q.r1(perf.now() - t0);
      s.effect = probeFn() !== before;
      function finish() {
        if (done) return;
        done = true;
        if (!o.repeat) { try { doc.dispatchEvent(keyEvent('keyup', code)); } catch (e) { /* ignore */ } }
        resolve(s);
      }
      root.requestAnimationFrame(function (ts) {
        s.f1 = Q.r1(perf.now() - t0);
        s.ft = Q.r1(ts - t0);
        afterTask(function () { s.r1 = Q.r1(perf.now() - t0); });
        root.requestAnimationFrame(function () { s.f2 = Q.r1(perf.now() - t0); finish(); });
      });
      setTimeout(finish, 1000);   // no frames (page hidden): keep going
    });
  }
  // `steps` key steps `gap` ms apart into P.series[name]
  async function series(P, name, code, steps, gap, probeFn, o) {
    var s = P.series[name] = P.series[name] || { keyCode: code, gapMs: gap, startedAt: now(), samples: [] };
    var start = perf.now();
    for (var i = 0; i < steps; i++) {
      await sleep(start + i * gap - perf.now());
      s.samples.push(await measureStep(code, probeFn, o));
    }
    s.endedAt = now();
    return s;
  }
  function closeSeries(P) {
    Object.keys(P.series).forEach(function (name) {
      var s = P.series[name];
      if (s.endedAt === undefined) s.endedAt = now();
      s.all = Q.seriesSummary(s.samples);
      var lt = longTasks.filter(function (t) { return t[0] >= s.startedAt - 1 && t[0] <= s.endedAt + 1; });
      s.longTasks = lt.slice(0, 40);
      s.longTaskCount = lt.length;
      s.longTaskMax = lt.reduce(function (m, t) { return Math.max(m, t[1]); }, 0);
    });
  }
  // back to the plain picture (an overlay, a message or the infobar may be open). A message closed
  // with Zurück ends the app's countdown. keepMessage: it stays.
  async function plainPicture(keepMessage) {
    for (var i = 0; i < 4 && (st().overlay || (st().error && !keepMessage)); i++) { press(KEY.back); await sleep(300); }
    // ► on the infobar opens the channel menu, which Zurück closes together with the infobar
    for (var k = 0; k < 3 && st().osd; k++) { press(KEY.right); await sleep(300); if (st().overlay) { press(KEY.back); await sleep(300); } }
  }

  // ---- the probe (dev/e3/service-probe.js) and the TV

  function probeGet(path, ms) {
    return root.FTV.net.request({ url: PROBE + path, timeoutMs: ms || 4000 }).then(function (r) {
      return r.ok && r.json ? { ok: true, json: r.json } : { ok: false, error: r.error || ('HTTP ' + r.status) };
    });
  }
  function cpuLoad() {
    return new Promise(function (resolve) {
      var done = false;
      setTimeout(function () { if (!done) { done = true; resolve(null); } }, 2000);
      try {
        root.tizen.systeminfo.getPropertyValue('CPU', function (v) { if (!done) { done = true; resolve(typeof v.load === 'number' ? Math.round(v.load * 1000) / 10 : null); } },
          function () { if (!done) { done = true; resolve(null); } });
      } catch (e) { done = true; resolve(null); }
    });
  }
  // the app process: the busiest process whose name starts with the app id (15 characters)
  var lastApp = null;
  async function memory() { return (await readMemory(false)).out; }
  // S.readings: how long the probe's readings took, by kind: [number, ms together, the longest];
  // `sample` is the whole sample as the page sees it
  function reading(kind, ms) {
    if (typeof ms !== 'number') return;
    var R = S.readings = S.readings || {}, r = R[kind] = R[kind] || [0, 0, 0];
    r[0] += 1; r[1] = Math.round((r[1] + ms) * 10) / 10; r[2] = Math.max(r[2], ms);
  }
  // full: the processes with their swap, kinds of memory and command lines (/procs?full=1).
  // -> { out: what memory() returns, list: the processes or null }
  async function readMemory(full) {
    var out = { at: Date.now(), app: null, svc: null, tvFreeMB: null, jsHeapMB: null, dom: null, tvLoadPct: null, errors: [] };
    try { out.tvFreeMB = mb(root.tizen.systeminfo.getAvailableMemory()); } catch (e) { out.tvFreeMB = null; }
    try { if (perf.memory) out.jsHeapMB = mb(perf.memory.usedJSHeapSize); } catch (e) { out.jsHeapMB = null; }
    try { out.dom = doc.getElementsByTagName('*').length; } catch (e) { out.dom = null; }
    out.tvLoadPct = await cpuLoad();
    var p = await probeGet('/probe', 4000);
    var l = await probeGet(full ? '/procs?full=1' : '/procs', full ? 15000 : 6000);
    if (l.ok) { reading(full ? 'procsFull' : 'procs', l.json.ms); if (l.json.read) noteReadable(l.json.read); }
    if (!p.ok) out.errors.push('probe: ' + p.error);
    if (!l.ok) out.errors.push('procs: ' + l.error);
    var list = l.ok && l.json.list ? l.json.list : [];
    var hz = l.ok && l.json.hz ? l.json.hz : 100;
    var name = String(C.appComm || APP_ID).slice(0, 15), best = null, svcProc = null;
    list.forEach(function (x) {
      if (String(x.comm).indexOf(name) === 0 && (!best || x.utime + x.stime > best.utime + best.stime)) best = x;
      if (p.ok && x.pid === p.json.pid) svcProc = x;
    });
    // the same process as at the last reading while it is there (a desktop browser has several of
    // that name, and the busiest one changes)
    if (best && lastApp) best = list.filter(function (x) { return x.pid === lastApp.pid && String(x.comm).indexOf(name) === 0; })[0] || best;
    if (best) {
      out.app = { pid: best.pid, rssMB: Math.round(best.rss * 4096 / 1e5) / 10, ticks: best.utime + best.stime, cpuPct: null };
      if (lastApp && lastApp.pid === best.pid && out.at > lastApp.at) out.app.cpuPct = Math.round((out.app.ticks - lastApp.ticks) / hz / ((out.at - lastApp.at) / 1000) * 1000) / 10;
      lastApp = { pid: best.pid, ticks: out.app.ticks, at: out.at };
    } else if (l.ok) out.errors.push('app process not found');
    if (p.ok && p.json.mem) {
      out.svc = { pid: p.json.pid, heapMB: mb(p.json.mem.heapUsed), rssMB: mb(p.json.mem.rss), maxRssMB: typeof p.json.mem.maxRssKB === 'number' ? Math.round(p.json.mem.maxRssKB / 100) / 10 : null,
        procRssMB: svcProc ? Math.round(svcProc.rss * 4096 / 1e5) / 10 : null, uptimeS: Math.round(p.json.uptimeS) };
    }
    return { out: out, list: l.ok && list.length ? list : null };
  }
  // What the sandbox lets the service read, once per kind (S.readable, in the report): 'ok' or the
  // reason why not. Of the files per process: { asked, ok, error } of the reading that got most.
  function noteReadable(read) {
    var R = S.readable = S.readable || {};
    Object.keys(read).forEach(function (k) { if (!R[k] || read[k].ok > R[k].ok) R[k] = read[k]; });
  }
  async function readMem(all) {
    var r = await probeGet(all ? '/mem?all=1' : '/mem', 5000);
    var R = S.readable = S.readable || {};
    if (!r.ok) { if (!R.mem) R.mem = 'the probe did not answer: ' + r.error; return null; }
    reading(all ? 'memAll' : 'mem', r.json.ms);
    delete R.mem;
    ['meminfo', 'vmstat', 'swaps', 'zram', 'pressure', 'cgroup', 'dmabuf'].forEach(function (k) {
      if (r.json[k] !== undefined && r.json[k] !== null) R[k] = 'ok'; else if (r.json.errors && r.json.errors[k] && R[k] !== 'ok') R[k] = r.json.errors[k];
    });
    return r.json;
  }

  // ---- the start of this page load

  async function measureStart(load) {
    // the first tune of this page ends in a picture or in a message
    var settled = await waitFor(function () { return first.playing !== undefined || first.error !== undefined ? true : null; }, 45000, 100);
    var snap = null, cur = null, early = null;
    try { snap = eng.real.snapshot(); cur = eng.real.current(); } catch (e) { snap = null; }
    try { if (root.FTV.engineEarly) early = { at: root.FTV.engineEarly.at - NAV, launch: await Promise.race([root.FTV.engineEarly.launch, sleepPlain(100).then(function () { return 'pending'; })]) }; } catch (e) { early = { error: errText(e) }; }
    var svc = snap ? snap.service : null;
    var paint = [];
    try { paint = perf.getEntriesByType('paint').map(function (p) { return [p.name, Math.round(p.startTime)]; }); } catch (e) { paint = []; }
    var ff = first.firstFrame ? first.firstFrame.p : null;
    // the kind is what the service says: it was running when the page began ("warm") or not
    // ("cold", after the install "install"), whatever the driver had asked for (`asked`)
    var running = svc && typeof svc.startedAt === 'number' ? svc.startedAt < NAV : null;
    var kind = load.kind;
    if (running === true && (kind === 'cold' || kind === 'install')) kind = 'warm';
    if (running === false && kind === 'warm') kind = 'cold';
    var rec = {
      kind: kind, asked: load.kind, load: load.i, nav: NAV, result: first.playing !== undefined ? 'playing' : settled ? 'error' : 'timeout',
      driverMs: startup.driverStart === null || startup.driverEnd === undefined ? null : Q.r1(startup.driverEnd - startup.driverStart),
      scriptsEndMs: marks.length ? marks[marks.length - 1][1] : null, firstScriptMs: marks.length ? marks[0][1] : null,
      domContentLoadedMs: startup.domContentLoaded === undefined ? null : startup.domContentLoaded, boot: startup.boot || null,
      channelsMs: first.channels === undefined ? null : first.channels, tuneMs: first.tuning === undefined ? null : first.tuning,
      playingMs: first.playing === undefined ? null : first.playing,
      zapMs: ff ? ff.zapMs : null, firstFrame: ff ? { zapMs: ff.zapMs, tuneMs: ff.tuneMs, prepareMs: ff.prepareMs, playToRunMs: ff.playToRunMs, serviceStartMs: ff.serviceStartMs, heldMs: ff.heldMs, retries: ff.retries, method: ff.method } : null,
      channel: cur ? { name: cur.name, kind: cur.kind, mux: cur.mux } : null, tuneMarks: cur ? cur.marks : null, error: first.error || null,
      service: svc ? {
        startedBeforeNavMs: typeof svc.startedAt === 'number' ? NAV - svc.startedAt : null, restarts: svc.restarts,
        starts: (svc.starts || []).map(function (x) { return { at: x.at - NAV, afterMs: x.afterMs, launched: x.launched, ok: x.ok, pings: x.pings, error: x.error }; }),
        launches: (svc.launches || []).map(function (x) { return { at: x.at - NAV, how: x.how, ok: x.ok, ms: x.ms, early: !!x.early, error: x.error }; })
      } : null,
      early: early, list: snap && snap.list ? { ms: snap.list.ms, channels: snap.list.channels, error: snap.list.error, at: snap.list.at - NAV } : null,
      worker: snap ? snap.worker : null, paint: paint,
      // the programme data kept across starts, and how many channels had programme data by now
      kept: snap && snap.kept ? JSON.parse(JSON.stringify(snap.kept)) : null, epg: epgCount(),
      longTasks: longTasks.filter(function (t) { return first.playing === undefined || t[0] <= first.playing; }).slice(0, 40)
    };
    return rec;
  }

  // the app ends itself and the receiver launches it again. kind: 'cold' (the relay service is
  // ended first) or 'warm'
  async function restart(kind) {
    run.phase = 'restarting';
    S.expect = { kind: kind, askedAtMs: Date.now() };
    S.relaunches += 1;
    // a page that does not know what was done would do it again, and again at each restart
    if (!save()) { end('failure', 'the state could not be saved before a restart: ' + S.saving.error); check(); }
    line('Fritizen-Messung: Die App startet gleich neu (' + restartsLeft() + ' Neustarts folgen noch).', false);
    quiet();
    await sleepPlain(1500);
    var quit = null;
    if (kind === 'cold') {
      // the engine must not start a new service for the one that ends now
      try { eng.real.close(); } catch (e) { /* ignore */ }
      var q = await root.FTV.net.request({ method: 'POST', url: eng.real.service.url('/quit'), body: JSON.stringify({ reason: 'q1: cold start' }), timeoutMs: 3000 });
      quit = { ok: q.ok, status: q.status, error: q.error || null };
      await sleepPlain(300);
    }
    run.exiting = true;
    await progress('Neustart (' + kind + '): die App beendet sich, der PC startet sie neu', { kind: kind, quit: quit, left: S.queue.length }, { relaunch: true, kind: kind });
    try { root.tizen.application.getCurrentApplication().exit(); } catch (e) { pageErrors.push([now(), 'exit: ' + errText(e)]); }
  }

  // ---- channels

  var picked = null;
  function pickChannels() {
    var s = st();
    var all = store.visible().filter(function (c) { return !/^Service \d+$/i.test(c.name); });
    var tv = all.filter(function (c) { return c.kind !== 'radio'; });
    var radio = all.filter(function (c) { return c.kind === 'radio'; });
    var byMux = {}, order = [];
    tv.forEach(function (c) { if (!byMux[c.mux]) { byMux[c.mux] = []; order.push(c.mux); } byMux[c.mux].push(c); });
    function named(re) { return tv.filter(function (c) { return re.test(c.name); })[0] || null; }
    var other = [], used = {};
    KNOWN.forEach(function (re) { var c = named(re); if (c && !used[c.mux]) { used[c.mux] = true; other.push(c); } });
    order.forEach(function (m) { if (!used[m] && other.length < 8) { used[m] = true; other.push(byMux[m][0]); } });
    var same = [], usedSame = {};
    function addSame(c) {
      if (!c || usedSame[c.mux] || byMux[c.mux].length < 2 || same.length >= 3) return;
      usedSame[c.mux] = true;
      same.push([c].concat(byMux[c.mux].filter(function (x) { return x !== c; })).slice(0, 3));
    }
    SAME_FIRST.forEach(function (re) { addSame(named(re)); });
    order.forEach(function (m) { addSame(byMux[m][0]); });
    var r = radio.filter(function (c) { return /^bayern\s*1$/i.test(c.name); })[0] || radio[0] || null;
    picked = { other: other, same: same, radio: r, home: other[0] || tv[0] || all[0] || null, count: all.length, tuned: s.tuned };
    return {
      count: all.length, tv: tv.length, radio: radio.length, muxes: order.length, other: other.map(brief), same: same.map(function (l) { return l.map(brief); }), radioChannel: brief(r), home: brief(picked.home)
    };
  }

  // ---- one channel change of the driver. how: 'zapTo' (the store's own function behind the
  // number entry, the list and the guide) or 'chUp' (the CH key, with the key step measured)

  var changeN = 0, prevChange = null;
  async function change(ch, how, into) {
    await beforeTune();
    var from = st().tuned ? st().channels[st().tuned] : null;
    var wasPlaying = st().phase === 'playing';
    var rec = { n: ++changeN, channel: brief(ch), by: how, from: from ? from.name : null, sentAt: Date.now() - S.startedAtMs, result: null, zapMs: null, uiMs: null };
    var mark = msgs.length, t0 = now();
    if (how === 'chUp') rec.key = await measureStep(KEY.chUp, function () { return st().cur; });
    else if (how === 'visible') store.setVisible(true);      // after the parts idle and rest: the app tunes its channel again
    else store.zapTo(ch.id);
    rec.tunedOk = st().tuned === ch.id;
    var m = await waitFor(function () { return phaseSince(mark, ch.id); }, SETTLE_MS, 20);
    rec.result = m ? m[2].phase : 'timeout';
    rec.uiMs = m ? Math.round(m[0] - t0) : null;
    var ff = lastOf('firstFrame', ch.id, mark);
    if (ff) { rec.zapMs = ff.zapMs; rec.sameMux = !!ff.sameMux; rec.method = ff.method; rec.prepareMs = ff.prepareMs; rec.tuneMs = ff.tuneMs; rec.heldMs = ff.heldMs; rec.retries = ff.retries || 0; }
    var err = lastOf('error', ch.id, mark);
    if (err) rec.error = { code: err.code, detail: String(err.detail || '').slice(0, 200) };
    var cur = null;
    try { cur = eng.real.current(); } catch (e) { cur = null; }
    if (cur && cur.channelId === ch.id) {
      if (!ff && cur.prepRetries) rec.retries = cur.prepRetries;
      if (cur.retryLog && cur.retryLog.length) rec.retryLog = cur.retryLog.map(function (r) { return { n: r.n, stage: r.stage, error: r.error, prepareMs: r.prepareMs === undefined ? null : r.prepareMs, result: r.result }; });
    }
    var tr = lastOf('tracks', ch.id, mark);
    rec.height = tr && tr.video && typeof tr.video.height === 'number' ? tr.video.height : null;
    // the category: by the multiplexes of the two channels, and only when the one before played
    rec.cat = ch.kind === 'radio' ? 'radio' : !from || !wasPlaying ? 'first' : from.kind === 'radio' ? 'fromRadio' : from.mux === ch.mux ? 'same' : 'other';
    if (into) into.push(rec);
    prevChange = rec;
    return rec;
  }
  // ---- the stream of a part that measures one: is it there, and how it comes back

  // the engine's last error of this page, unless a channel has played since
  function lastError() {
    for (var i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i][1] === 'error') return msgs[i][2];
      if (msgs[i][1] === 'state' && msgs[i][2].phase === 'playing') return null;
    }
    return null;
  }
  function minText(ms) { return ms < 60000 ? Math.round(ms / 1000) + ' s' : String(Q.r1(ms / 60000)).replace('.', ',') + ' min'; }
  // P gets: messages (their number), events (one row per message), errors (the first 50 error messages
  // of the engine, { t, code, detail, tune: see tuneWords }), away [[from ms, to ms or null,
  // code, how it came back]] (the times without a playing stream; how: 'self' the app or the
  // stream by itself, 'retry' the driver, 'change' a planned change, null not at all), retries
  // [{ t, code, waitedMs, result, error, tookMs, zapMs }] (the driver's). o: { stream: false (nothing
  // should play: a message is only said), retry: false (only said), clock(): ms of the stretch,
  // next(): the time of the next planned change, send(text): a progress line with the part's data }.
  // An outage begins with the first look that finds no playing channel. It is said, and the wait
  // for the retry begins, when a message stands or the engine gave up (phase "error"), or
  // SETTLE_MS later (a tune that ends in nothing, a stream that was stopped).
  // While the app counts down or tunes, the driver does nothing. Its own retry is for the rest: a
  // message without "Neu versuchen", or none (closed at the beginning of the part). A retry is
  // store.zapTo of the same channel, what choosing it in the channel list does: the engine ended
  // the session with the error, so the box gets SETUP + PLAY. No key is pressed on a message.
  function streamWatch(id, P, o) {
    var seen = '', open = null, said = false, downAt = 0, since = 0, wait = RETRY_MS, playedFrom = 0, hold = null, tuneSeen = 0, appTries = false;
    P.messages = P.messages || 0; P.retries = P.retries || []; P.away = P.away || []; P.events = P.events || []; P.errors = P.errors || [];
    // a part that begins without a picture: the error before it is its own
    var taken = Math.max(0, engineErrors.length - (lastError() ? 1 : 0));
    function takeErrors() {
      for (; taken < engineErrors.length; taken++) {
        var x = engineErrors[taken];
        if (P.errors.length < 50) P.errors.push(Object.assign({ t: Math.max(0, Math.round(o.clock() - (Date.now() - x[0]) / SCALE)) }, x[1]));
      }
    }
    // left open by a page that ended
    P.away.forEach(function (a) { if (a[1] === null) a[1] = Math.max(a[0], Math.round(P.activeMs || 0)); });
    function event(text) { if (P.events.length < 200) P.events.push([Math.round(o.clock()), text]); }
    // a message is a new one when it says something else or a tune lies between (its object may change
    // while a countdown runs in it)
    function keyOf(e) { return e ? [e.code, e.title, e.detail, S.lastTuneAt].join('|') : ''; }
    function noteMessage(e) {
      seen = keyOf(e);
      P.messages += 1;
      event('message: ' + (e.code || '') + ' ' + (e.title || '') + (e.detail ? ' (' + String(e.detail).slice(0, 160) + ')' : ''));
    }
    function code() { var e = st().error || lastError(); return e && e.code ? e.code : 'NO_PICTURE'; }
    function begin(from) {
      // lost again within a minute after it came back: that counts as one more failure
      wait = playedFrom && Date.now() - playedFrom < T(60000) ? Math.min(RETRY_MAX_MS, wait * 2) : RETRY_MS;
      open = [Math.round(from), null, code(), null];
      said = false; appTries = false;
      downAt = Date.now();
      if (P.away.length < 400) P.away.push(open);
    }
    // the picture is back; -> how long it was away, or null when that was not worth a word
    function over(how) {
      var a = open, short = !said && Date.now() - downAt < 5000;
      open = null; hold = null;
      playedFrom = Date.now();
      a[1] = Math.round(o.clock()); a[3] = how;
      if (short) { P.away.splice(P.away.indexOf(a), 1); return null; }
      return a[1] - a[0];
    }
    // a tune is under way: the app's own, or the engine's after a restart of the service
    function tuning() { return st().phase !== 'error' && Date.now() - (S.lastTuneAt || 0) < SETTLE_MS; }
    async function retry() {
      await beforeTune();
      // the app may have been faster
      if (st().phase === 'playing' || tuning() || counting()) return;
      var s = st(), r = { t: Math.round(o.clock()), code: code(), waitedMs: Date.now() - since, result: 'pending', error: null, tookMs: null, zapMs: null }, t0 = Date.now();
      if (P.retries.length < 400) P.retries.push(r);
      var c = await change(s.channels[s.tuned] || picked.home, 'zapTo');
      r.result = c.result; r.error = c.error ? c.error.code : null; r.tookMs = Date.now() - t0; r.zapMs = c.zapMs;
      since = Date.now(); tuneSeen = S.lastTuneAt;
      var text = id + ': neuer Versuch nach ' + Math.round(r.waitedMs / 1000) + ' s (derselbe Sender noch einmal): ';
      if (r.result === 'playing') { o.send(text + 'Bild wieder da, es fehlte ' + minText(over('retry') || 0)); return; }
      takeErrors();
      if (st().error && keyOf(st().error) !== seen) noteMessage(st().error);
      wait = Math.min(RETRY_MAX_MS, wait * 2);
      o.send(text + 'kein Bild (' + (r.error || r.result) + '), ' + (counting() ? 'die App versucht es nun selbst weiter' : 'der nächste frühestens in ' + Math.round(wait / 1000) + ' s'));
    }
    // "playing" while AVPlay stands still: nearly all the time of 20 s spent in holds
    function holds() {
      var x = st().stats, ms = x && typeof x.holdMs === 'number' ? x.holdMs : null, t = Date.now();
      if (ms === null || !hold || ms < hold.ms) { hold = ms === null ? null : { at: t, ms: ms, said: false }; return; }
      if (t - hold.at < 20000) return;
      var stands = ms - hold.ms > (t - hold.at) * 0.8;
      if (stands && !hold.said) { event('the picture stands still: AVPlay holds, the phase is "playing"'); o.send(id + ': das Bild steht (AVPlay wartet auf Daten), obwohl der Sender als laufend gilt'); }
      hold = { at: t, ms: ms, said: stands };
    }
    var W = {
      // one look; called about once a second
      tick: async function () {
        var e = st().error, fresh = !!e && keyOf(e) !== seen;
        takeErrors();
        if (fresh) noteMessage(e);
        var what = e ? 'Meldung ' + (e.code || '-') + ' „' + (e.title || '') + '“' : 'keine Meldung (' + code() + ')';
        if (o.stream === false) { if (fresh) o.send(id + ': unerwartete ' + what + ', hier soll nichts laufen'); return; }
        if (st().phase === 'playing') {
          if (open) {
            var ms = over('self');
            if (ms !== null) { event('came back by itself after ' + Math.round(ms / 1000) + ' s'); o.send(id + ': Bild von selbst wieder da nach ' + minText(ms)); }
          }
          // an error of the list or the box leaves the channel playing
          if (fresh) o.send(id + ': ' + what + ', der Sender läuft weiter');
          holds();
          return;
        }
        if (!open) begin(o.clock());
        if (!said && (e || st().phase === 'error' || Date.now() - downAt >= SETTLE_MS)) {
          said = true; fresh = false;
          since = Date.now(); tuneSeen = S.lastTuneAt;
          open[2] = code();
          o.send(id + ': kein Bild, ' + what + ' (' + P.messages + (P.messages === 1 ? ' Meldung' : ' Meldungen') + ' bisher)');
        }
        if (!said) return;
        // the app has tuned by itself: it is left to do so, the driver steps in when that ends
        if (S.lastTuneAt !== tuneSeen) { tuneSeen = S.lastTuneAt; since = Date.now(); appTries = true; event('the app tries again by itself'); }
        if (fresh) o.send(id + ': weiter kein Bild, ' + what);
        if (!RETRY_MS || o.retry === false || tuning()) return;
        if (counting()) { appTries = true; return; }
        // without a network the app waits for it and tunes again by itself
        if (Date.now() - since < (appTries || code() === 'NETWORK_DOWN' ? RETRY_MAX_MS : wait)) return;
        if (o.next && o.next() - o.clock() < CLEAR_MS) return;
        await retry();
      },
      // after a planned change that began at `from`: one that failed began the outage there
      changed: function (from, rec) {
        if (rec.result === 'playing') {
          if (open) { var ms = over('change'); if (ms !== null) o.send(id + ': Bild mit dem geplanten Umschalten wieder da, es fehlte ' + minText(ms)); }
          return;
        }
        if (!open) begin(from);
        since = Date.now(); tuneSeen = S.lastTuneAt;
      },
      noStreamMs: function () { var t = o.clock(); return P.away.reduce(function (n, a) { return n + (a[1] === null ? t : a[1]) - a[0]; }, 0); },
      // for the regular lines; '' while all is well
      text: function () {
        var ms = W.noStreamMs();
        return (P.messages ? ', ' + P.messages + (P.messages === 1 ? ' Meldung' : ' Meldungen') : '') + (ms ? ', ' + minText(ms) + ' ohne Bild' : '') + (P.retries.length ? ', ' + P.retries.length + (P.retries.length === 1 ? ' neuer Versuch' : ' neue Versuche') : '');
      },
      end: function () { takeErrors(); if (open) { open[1] = Math.round(o.clock()); open = null; } P.noStreamMs = Math.round(W.noStreamMs()); }
    };
    return W;
  }
  // what goes with every line of a part
  function watched(P) { return { events: P.events, errors: P.errors, messages: P.messages, retries: P.retries, away: P.away }; }
  async function dwell(ms) { await sleep(ms === undefined ? DWELL_MS : ms); }

  // ---- part: named channels, one after the other (only when named)

  // What the engine and AVPlay say of the current tune, for one row: about a thousand characters
  // at most. audio: [pid, stream type, codec, language, what the service makes of it (`out`)]
  function stationWords(id) {
    function cut(x, n) { return x === null || x === undefined ? null : String(typeof x === 'string' ? x : JSON.stringify(x)).slice(0, n); }
    try {
      var snap = eng.real.snapshot(), c = snap.current, p = snap.player;
      if (!c || c.channelId !== id) return null;
      return {
        audio: ((c.facts && c.facts.streams) || []).filter(function (x) { return x.kind === 'audio'; }).slice(0, 4).map(function (x) { return [x.pid, x.type, x.codec, x.lang || '', x.out || null]; }),
        latm: c.svcOpts ? c.svcOpts.latm || null : null, phase: c.svcPhase || null,
        avTracks: cut(c.avTracks, 300),
        player: p ? { stage: p.stage, prepareMs: p.prepareMs, errors: p.errors.slice(-4).map(function (x) { return cut(x, 120); }), events: p.events.slice(-4).map(function (x) { return cut(x, 80); }) } : null,
        retries: (c.retryLog || []).slice(0, 3).map(function (x) { return { stage: x.stage, error: cut(x.error, 120), result: x.result }; })
      };
    } catch (e) { return { error: errText(e).slice(0, 100) }; }
  }
  async function partStations(P) {
    P.stayMs = STATION_MS; P.rows = [];
    if (!STATIONS.length) { P.skipped = 'no channel is named (Q1_STATIONS)'; return; }
    function norm(x) { return String(x).trim().replace(/\s+/g, ' ').toLowerCase(); }
    var all = store.visible(), stop = watchBox(2000);
    await plainPicture();
    try {
      for (var i = 0; i < STATIONS.length; i++) {
        var want = norm(STATIONS[i]), hits = all.filter(function (c) { return norm(c.name) === want; }), ch = hits[0];
        var row = { asked: String(STATIONS[i]).slice(0, 60), found: hits.length, at: Date.now() - S.startedAtMs, result: 'not found' };
        P.rows.push(row);
        if (!ch) {
          row.similar = all.filter(function (c) { return norm(c.name).indexOf(want) >= 0; }).slice(0, 5).map(function (c) { return c.name; });
          await progress('stations ' + (i + 1) + '/' + STATIONS.length + ', ' + row.asked + ': nicht in der Senderliste' + (row.similar.length ? ' (ähnlich: ' + row.similar.join(', ') + ')' : ''), { station: row });
          continue;
        }
        var mark = engineErrors.length, m0 = msgs.length;
        var rec = await change(ch, 'zapTo');
        row.channel = brief(ch); row.result = rec.result; row.error = rec.error || null; row.playingMs = rec.result === 'playing' ? rec.uiMs : null; row.zapMs = rec.zapMs; row.retries = rec.retries || 0;
        row.words = stationWords(ch.id);
        var tunes = function () { return msgs.slice(m0).filter(function (m) { return m[1] === 'state' && m[2].phase === 'tuning'; }).length; }, t1 = tunes();
        await sleep(T(STATION_MS));
        var x = st().stats || {}, e = st().error, n = function (v) { return typeof v === 'number' ? v : null; };
        // tunedAgain: the app itself (its message may count down to that)
        row.end = { phase: st().phase, playing: st().phase === 'playing' && st().tuned === ch.id, message: e ? e.code || e.title : null, kbps: n(x.kbps), rtpLoss: n(x.rtpLoss), ccErrors: n(x.ccErrors), holds: n(x.holds), holdMs: n(x.holdMs), tunedAgain: tunes() - t1 };
        row.errors = engineErrors.slice(mark, mark + 5).map(function (y) { return Object.assign({ afterMs: y[0] - S.startedAtMs - rec.sentAt }, y[1]); });
        // an error that came or a picture that came only during the stay
        if (row.end.playing !== (rec.result === 'playing')) row.later = stationWords(ch.id);
        await progress('stations ' + (i + 1) + '/' + STATIONS.length + ', ' + ch.name + ': ' + (rec.result === 'playing' ? 'läuft nach ' + row.playingMs + ' ms' : 'läuft nicht (' + (rec.error ? rec.error.code + ' ' + rec.error.detail : rec.result) + ')') +
          '; nach ' + Math.round(STATION_MS / 1000) + ' s ' + (row.end.playing ? 'läuft er, ' + row.end.kbps + ' kbit/s, Verlust ' + row.end.rtpLoss + ', ' + row.end.holds + ' Halte' : 'läuft er nicht (' + (row.end.message || row.end.phase) + ')'), { station: row });
        save();
      }
      if (picked.home && (st().tuned !== picked.home.id || st().phase !== 'playing')) {
        var h = await change(picked.home, 'zapTo');
        P.back = { channel: picked.home.name, result: h.result, error: h.error ? h.error.code : null };
        await dwell();
      }
    } finally { stop(); }
  }

  // ---- part: keys and the infobar

  async function partKeys(P) {
    P.series = {};
    await plainPicture();
    P.channel = st().tuned && st().channels[st().tuned] ? brief(st().channels[st().tuned]) : null;
    P.phase = st().phase;
    // a. ► shows the infobar; ► again opens the channel menu with the programme details
    var show = P.series.osdShow = { keyCode: KEY.right, gapMs: null, startedAt: now(), samples: [] };
    var next = P.series.osdNext = { keyCode: KEY.right, gapMs: null, startedAt: now(), samples: [] };
    for (var i = 0; i < (C.osdSteps || 30); i++) {
      await plainPicture();
      await sleep(350);
      show.samples.push(await measureStep(KEY.right, function () { return st().osd; }));
      await sleep(600);
      // ► again: the channel menu opens (once: a further ► would change a row of the menu)
      if (st().osd) { next.samples.push(await measureStep(KEY.right, function () { return String(st().osd) + st().osdExt + st().overlay; })); await sleep(250); }
      await plainPicture();
    }
    show.endedAt = next.endedAt = now();
    await sleep(500);
    // b. a held CH key: the infobar steps through the channels, nothing is tuned until the
    // key is released
    var n = C.browseSteps || 25;
    var startCur = st().cur;
    await series(P, 'browse', KEY.chUp, n, 300, function () { return st().cur; }, { repeat: true });
    P.series.browse.keyCode2 = KEY.chDown;
    var b = P.series.browse, start = perf.now();
    for (var d = 0; d < n; d++) {
      await sleep(start + (d + 1) * 300 - perf.now());
      b.samples.push(await measureStep(KEY.chDown, function () { return st().cur; }, { repeat: true }));
    }
    b.endedAt = now();
    P.browseBack = st().cur === startCur;
    // the release tunes the channel shown (the one that plays, when the steps came back to it)
    await beforeTune();
    var mark = msgs.length, id = st().cur;
    doc.dispatchEvent(keyEvent('keyup', KEY.chDown));
    var m = await waitFor(function () { return phaseSince(mark, id); }, SETTLE_MS, 50);
    P.release = { result: m ? m[2].phase : 'timeout', zapMs: (lastOf('firstFrame', id, mark) || {}).zapMs || null };
    closeSeries(P);
    await plainPicture();
  }

  // ---- part: channel list and guide

  async function partList(P) {
    P.series = {};
    await plainPicture();
    P.phase = st().phase;
    P.open = {};
    if (st().error) { P.skipped = 'a message is on the screen (' + st().error.code + ')'; return; }   // OK would be "try again"
    P.open.list = await measureStep(KEY.ok, function () { return st().overlay; });
    if (st().overlay !== 'list') { P.skipped = 'the channel list did not open (overlay ' + st().overlay + ')'; return; }
    P.listLength = store.listFor(st().listTab).length;
    await sleep(800);
    await series(P, 'listDown', KEY.down, C.listSteps || 50, 300, function () { return st().listCur; });
    for (var i = 0; i < 40 && st().listCur > 0; i++) { press(KEY.chUp); await sleep(120); }
    await sleep(400);
    var w = P.series.listWrap = { keyCode: KEY.up, keyCode2: KEY.down, gapMs: 400, startedAt: now(), samples: [] };
    for (var k = 0; k < (C.wraps || 5) && st().listCur === 0; k++) {
      w.samples.push(await measureStep(KEY.up, function () { return st().listCur; }));
      await sleep(400);
      w.samples.push(await measureStep(KEY.down, function () { return st().listCur; }));
      await sleep(400);
    }
    w.endedAt = now();
    P.open.listClose = await measureStep(KEY.back, function () { return st().overlay; });
    await sleep(500);
    P.open.guide = await measureStep(KEY.guide, function () { return st().overlay; });
    if (st().overlay === 'epg') {
      P.guideLength = store.epgList().length;
      await sleep(800);
      await series(P, 'guideDown', KEY.down, C.guideSteps || 30, 300, function () { return st().epgCur; });
      P.open.guideClose = await measureStep(KEY.back, function () { return st().overlay; });
    } else P.guideSkipped = 'the guide did not open (overlay ' + st().overlay + ')';
    closeSeries(P);
    await sleep(400);
    await plainPicture();
    P.overlaysClosed = st().overlay === null;
  }

  // ---- part: the channel list with logos (only when FTV_Q1.parts names it)
  //
  // The channel list scrolled with a held key in five variants, one after the other in one page
  // load:
  //   off       the setting "Senderlogos" off: the lists without logos
  //   plain     logos as 0.8 drew them: the large picture, not kept in memory
  //   pinned    the large picture, kept in memory (js/logos.js, step 4)
  //   small     the picture of a list tile's size, kept in memory: the app as it is
  //   offAgain  the setting off once more (what the page's age adds)
  // Each variant: the list from its top, N steps down and N up 100 ms apart (keydown with
  // repeat, as a held key), then N down and N up as fast as the frames come. Per pass: the
  // key steps (h, f1, r1, f2 as in the other parts), the time it took, and the time between
  // the page's frames while it ran.

  function frameLog() {
    var t = [], on = true;
    function tick(ts) { if (!on) return; t.push(ts); root.requestAnimationFrame(tick); }
    root.requestAnimationFrame(tick);
    return function () {
      on = false;
      var d = [];
      for (var i = 1; i < t.length; i++) d.push(Q.r1(t[i] - t[i - 1]));
      return Q.frameSummary(d);
    };
  }
  // logos the list knows, logos that are there, and how many of them with the small picture
  function logoCount() {
    var s = st(), out = { known: 0, have: 0, small: 0 };
    Object.keys(s.channels).forEach(function (id) {
      var c = s.channels[id];
      var urls = root.FTV.ui.logoUrls(s, c);
      if (!urls) return;
      out.known++;
      var e = s.logos[urls[0]];
      if (e && e.u) out.have++;
      if (e && e.s) out.small++;
    });
    return out;
  }
  // the setting "Senderlogos" by the keys a user has: Blue, down to the row, then ► until it
  // stands at `source` (0 = off, 1 = the box maker's logos, 2 = picons)
  async function logosSetting(source) {
    if (st().set.logos === source) return true;
    await plainPicture();
    press(KEY.blue);
    await sleep(500);
    var row = function () { var r = store.setRows()[st().setRow]; return r ? r.key : null; };
    for (var i = 0; i < 12 && st().overlay === 'settings' && row() !== 'logos'; i++) { press(KEY.down); await sleep(150); }
    if (st().overlay === 'settings' && row() === 'logos') {
      for (var n = 0; n < 2 && st().set.logos !== source; n++) { press(KEY.right); await sleep(500); }
    }
    await plainPicture();
    return st().set.logos === source;
  }
  // the loader has nothing left to do, for two seconds
  async function logosIdle(ms) {
    var quiet = 0, t0 = perf.now();
    while (perf.now() - t0 < ms) {
      var x = app.logos.stats();
      quiet = x && !x.running && !x.waiting ? quiet + 500 : 0;
      if (quiet >= 2000) return true;
      await sleep(500);
    }
    return false;
  }
  async function logoPass(P, name, code, steps, gap) {
    var stop = frameLog(), t0 = perf.now(), s;
    var cur = function () { return st().listCur; };
    if (gap) s = await series(P, name, code, steps, gap, cur, { repeat: true });
    else {
      s = P.series[name] = { keyCode: code, gapMs: 0, startedAt: now(), samples: [] };
      for (var i = 0; i < steps; i++) s.samples.push(await measureStep(code, cur, { repeat: true }));
      s.endedAt = now();
    }
    doc.dispatchEvent(keyEvent('keyup', code));
    s.wallMs = Q.r1(perf.now() - t0);
    await sleep(300);                 // the frames that follow the last step belong to the pass
    s.frames = stop();
  }
  async function logoVariant(P, v, steps) {
    await plainPicture();
    await sleep(600);
    press(KEY.ok);
    await waitFor(function () { return st().overlay === 'list'; }, 3000, 50);
    if (st().overlay !== 'list') { v.skipped = 'the channel list did not open (overlay ' + st().overlay + ')'; return; }
    await sleep(800);
    for (var i = 0; i < 40 && st().listCur > 0; i++) { press(KEY.chUp); await sleep(120); }
    await sleep(800);
    v.tab = st().listTab;
    v.rows = store.listFor(st().listTab).length;
    v.steps = Math.max(0, Math.min(steps, v.rows - 1));
    if (st().listCur !== 0 || !v.steps) { v.skipped = 'the list is not at its top or too short (row ' + st().listCur + ' of ' + v.rows + ')'; press(KEY.back); await sleep(400); return; }
    await logoPass(P, v.name + '.down', KEY.down, v.steps, 100);
    await sleep(600);
    await logoPass(P, v.name + '.up', KEY.up, v.steps, 100);
    await sleep(600);
    await logoPass(P, v.name + '.fastDown', KEY.down, v.steps, 0);
    await sleep(600);
    await logoPass(P, v.name + '.fastUp', KEY.up, v.steps, 0);
    v.backAtTop = st().listCur === 0;
    press(KEY.back);
    await sleep(500);
  }
  async function partLogos(P) {
    P.series = {};
    P.variants = [];
    var ui = root.FTV.ui, lg = app.logos;
    if (!lg || !lg.pinning || !lg.stats()) { P.skipped = 'this page has no logo loader'; return; }
    if (root.FTV_LOGO_PINNING !== false) { P.skipped = 'the loader did not start without its pictures in memory'; return; }
    await plainPicture();
    if (st().error) { P.skipped = 'a message is on the screen (' + st().error.code + ')'; return; }
    // the source that is set, or the box maker's; the setting is put back at the end
    var was = st().set.logos, source = was || 1;
    if (!(await logosSetting(source))) { P.skipped = 'the setting "Senderlogos" could not be switched on'; return; }
    var tWait = perf.now();
    P.idle = await logosIdle(C.logoWaitMs || 240000);
    P.waitMs = Math.round(perf.now() - tWait);
    await sleep(1500);
    P.logos = Object.assign(logoCount(), { loader: lg.stats(), lastError: lg.lastError ? lg.lastError() : '' });
    if (!P.logos.have) { P.skipped = 'no logo is there (' + JSON.stringify(P.logos) + ')'; return; }
    // logoPasses: false = only "do the logos come": no scrolling
    if (C.logoPasses === false) { await logosSetting(was); await lg.pinning(true); return; }
    var steps = C.logoSteps || 150;
    var plan = [
      { name: 'off', on: false },
      { name: 'plain', on: true, small: false },
      { name: 'pinned', on: true, small: false, pin: true },
      { name: 'small', on: true, small: true, pin: true },
      { name: 'offAgain', on: false }
    ];
    try {
      for (var i = 0; i < plan.length; i++) {
        var p = plan[i], v = { name: p.name, at: now() };
        P.variants.push(v);
        if (!(await logosSetting(p.on ? source : 0))) { v.skipped = 'the setting "Senderlogos" did not change'; continue; }
        if (p.pin) { var t0 = perf.now(); await lg.pinning(true); v.pinMs = Q.r1(perf.now() - t0); }
        if (p.small !== undefined) ui.logoSmall = p.small;
        if (p.on) await logosIdle(20000);
        v.logos = logoCount();
        v.memory = await memory();
        await progress('Logos: Variante ' + v.name + ' (' + (i + 1) + ' von ' + plan.length + ')');
        await logoVariant(P, v, steps);
        showRunning();
      }
    } finally {
      ui.logoSmall = true;
      closeSeries(P);
    }
    P.memoryEnd = await memory();
    await logosSetting(was);
    await lg.pinning(true);
    await plainPicture();
  }

  // ---- parts: programme data (only when FTV_Q1.parts names them; docs/programme-data.md)
  //
  // `programmes`: what reading a multiplex's tables for 11 s costs next to a playing channel
  // (the app's and the TV's processor, long tasks of the page, holds of the picture; once
  // before and once after the load), a whole "Programmdaten laden" started with the keys a
  // user has (time per multiplex, failures, memory, the copy that is kept), and the guide's
  // key steps before and after it. `kept`: the start that follows, with everything kept.

  function epgCount() {
    var s = st(), n = { channels: 0, full: 0, pf: 0, none: 0, programmes: 0 };
    Object.keys(s.channels || {}).forEach(function (id) {
      var e = s.epg ? s.epg[id] : null;
      var status = e && (e.status === 'full' || e.status === 'pf') ? e.status : 'none';
      n.channels += 1;
      n[status] += 1;
      if (e && e.events) n.programmes += e.events.length;
    });
    return n;
  }
  function keptInfo() {
    try { return JSON.parse(JSON.stringify(eng.real.snapshot().kept || null)); } catch (e) { return { error: errText(e) }; }
  }
  function tasksIn(a, b) {
    var lt = longTasks.filter(function (t) { return t[0] >= a && t[0] <= b; });
    return { count: lt.length, maxMs: lt.reduce(function (m, t) { return Math.max(m, t[1]); }, 0), sumMs: Math.round(lt.reduce(function (m, t) { return m + t[1]; }, 0)) };
  }
  // one second apart: [ms, the TV's load in percent, the service's, holds of the picture]
  async function loadSamples(ms, into) {
    var t0 = Date.now();
    for (var i = 1; Date.now() - t0 < ms; i++) {
      await sleep(t0 + i * 1000 - Date.now());
      var stats = st().stats || {};
      into.push([Date.now() - t0, await cpuLoad(), typeof stats.svcCpuPct === 'number' ? stats.svcCpuPct : null, typeof stats.holds === 'number' ? stats.holds : null]);
    }
  }
  function meanOf(samples, col) {
    var v = samples.map(function (x) { return x[col]; }).filter(function (x) { return typeof x === 'number'; });
    return v.length ? Math.round(v.reduce(function (a, b) { return a + b; }, 0) / v.length * 10) / 10 : null;
  }
  // a change to `ch`, then two windows: while the tables of its multiplex are read (from the
  // first picture to the end of the reading) and as long again without reading
  async function readingNextTo(ch) {
    var rec = { channel: brief(ch), reading: null, after: null };
    var c = await change(ch, 'zapTo');
    rec.change = { result: c.result, zapMs: c.zapMs, cat: c.cat };
    if (c.result !== 'playing') { rec.skipped = 'the channel did not play (' + c.result + ')'; return rec; }
    var readMs = eng.real.config.tablesReadMs || 11000;
    // the reading begins when the service has answered the tune, at most a second after the request
    var endAt = (S.lastTuneAt || Date.now()) + readMs + 1500;
    var a = { samples: [] }, b = { samples: [] };
    var m1 = await memory(), t1 = now();
    await loadSamples(Math.max(1000, endAt - Date.now()), a.samples);
    var m2 = await memory(), t2 = now();
    var tables = null;
    try { tables = eng.real.snapshot().tables; } catch (e) { tables = null; }
    rec.tables = tables ? { result: tables.result, via: tables.via, mux: tables.mux } : null;
    await loadSamples(Math.max(1000, m2.at - m1.at), b.samples);
    var m3 = await memory(), t3 = now();
    function win(w, from, to, ta, tb) {
      w.ms = to.at - from.at;
      w.appCpuPct = to.app ? to.app.cpuPct : null;
      w.tvLoadPct = meanOf(w.samples, 1);
      w.svcCpuPct = meanOf(w.samples, 2);
      w.holds = w.samples.length ? w.samples[w.samples.length - 1][3] : null;
      w.longTasks = tasksIn(ta, tb);
      return w;
    }
    rec.reading = win(a, m1, m2, t1, t2);
    rec.after = win(b, m2, m3, t2, t3);
    return rec;
  }
  async function guideSteps(P, name) {
    await plainPicture();
    await sleep(400);
    press(KEY.guide);
    await waitFor(function () { return st().overlay === 'epg'; }, 3000, 50);
    if (st().overlay !== 'epg') return 'the guide did not open (overlay ' + st().overlay + ')';
    await sleep(800);
    await series(P, name, KEY.down, C.guideSteps || 30, 300, function () { return st().epgCur; });
    press(KEY.back);
    await sleep(500);
    return null;
  }
  // "Programmdaten laden" by the keys: Back opens the menu, down to the row, OK
  async function startLoadByKeys() {
    await plainPicture();
    await sleep(400);
    press(KEY.back);
    await waitFor(function () { return st().overlay === 'menu'; }, 3000, 50);
    if (st().overlay !== 'menu') return 'the menu did not open (overlay ' + st().overlay + ')';
    var rows = store.menuRows(), want = -1;
    for (var i = 0; i < rows.length; i++) if (rows[i].key === 'sweep') want = i;
    if (want < 0) { press(KEY.back); return 'the menu has no row "Programmdaten laden"'; }
    for (var k = 0; k < 20 && st().menuRow !== want; k++) { press(KEY.down); await sleep(150); }
    if (st().menuRow !== want) { press(KEY.back); return 'the row was not reached'; }
    await sleep(300);
    press(KEY.ok);
    return null;
  }
  async function partProgrammes(P) {
    P.series = {};
    P.readMs = eng.real.config.tablesReadMs || null;
    P.before = { epg: epgCount(), kept: keptInfo() };
    await plainPicture();
    if (st().error) { P.skipped = 'a message is on the screen (' + st().error.code + ')'; return; }
    var chans = picked.other.filter(function (c) { return c.id !== st().tuned; });
    if (chans.length < 2) { P.skipped = 'fewer than three multiplexes with a channel'; return; }
    P.guideBefore = await guideSteps(P, 'guideBefore');

    // a. the reading next to a playing channel, a multiplex not read in this run yet
    await progress('Programmdaten: Lesen neben dem laufenden Sender (' + chans[0].name + ')');
    P.readingFirst = await readingNextTo(chans[0]);
    P.afterReading = { epg: epgCount() };
    showRunning();

    // b. the whole load
    var L = P.load = { at: now(), progress: [], samples: [], result: null };
    var listening = true;
    eng.on('sweepProgress', function (p) { if (listening && L.progress.length < 400) L.progress.push([now(), p.index, p.total, p.mux, p.reason, !!p.done]); });
    try {
      await beforeTune();
      L.memoryBefore = await memory();
      var prev = st().tuned, mark = msgs.length;
      L.at = now();
      L.startError = await startLoadByKeys();
      if (L.startError) { P.skipped = L.startError; return; }
      var t0 = Date.now(), limit = C.loadLimitMs || 15 * 60000, lastSaid = -1;
      var isDone = function () { return L.progress.length && L.progress[L.progress.length - 1][5]; };
      await waitFor(function () { return L.progress.length ? true : null; }, 8000, 50);
      if (!L.progress.length) { P.skipped = 'the load did not start (no message within 8 s)'; return; }
      L.pausedMs = (function () { for (var i = mark; i < msgs.length; i++) if (msgs[i][1] === 'state' && msgs[i][2].phase === 'paused') return Q.r1(msgs[i][0] - L.at); return null; }());
      while (!isDone() && Date.now() - t0 < limit) {
        await sleep(5000);
        var mem = { tvFreeMB: null, jsHeapMB: null };
        try { mem.tvFreeMB = mb(root.tizen.systeminfo.getAvailableMemory()); } catch (e) { mem.tvFreeMB = null; }
        try { if (perf.memory) mem.jsHeapMB = mb(perf.memory.usedJSHeapSize); } catch (e) { mem.jsHeapMB = null; }
        L.samples.push([Date.now() - t0, await cpuLoad(), mem.jsHeapMB, mem.tvFreeMB]);
        var last = L.progress[L.progress.length - 1];
        if (last[1] !== lastSaid && last[1] % 5 === 0) { lastSaid = last[1]; progress('Programmdaten: Frequenz ' + (last[1] + 1) + ' von ' + last[2]); }
      }
      var end = L.progress[L.progress.length - 1];
      L.result = !isDone() ? 'not over after ' + Math.round((Date.now() - t0) / 1000) + ' s' : end[2] === 0 ? 'nothing was due' : end[1] === end[2] ? 'done' : 'ended early';
      L.ms = Q.r1(end[0] - L.at);
      L.muxes = end[1];
      L.total = end[2];
      L.longTasks = tasksIn(L.at, now());
      if (!isDone()) { try { eng.send('sweep', { action: 'stop' }); } catch (e) { /* ignore */ } }
      // the channel that played comes back by itself
      var doneAt = end[0];
      var back = prev ? await waitFor(function () { var m = phaseSince(mark, prev); return m && m[0] >= doneAt ? m : null; }, SETTLE_MS, 50) : null;
      L.resume = { channel: prev && st().channels[prev] ? st().channels[prev].name : null, result: back ? back[2].phase : 'timeout', ms: back ? Q.r1(back[0] - doneAt) : null };
      // the copy that is kept: written after the end
      var saved = await waitFor(function () { var k = eng.real.snapshot().kept; return k && k.saved && k.saved.at >= S.startedAtMs && k.saves > ((P.before.kept || {}).saves || 0) ? k : null; }, 15000, 500);
      L.kept = saved ? JSON.parse(JSON.stringify(saved)) : keptInfo();
      var snap = eng.real.snapshot();
      L.engine = snap.sweeps && snap.sweeps.length ? snap.sweeps[snap.sweeps.length - 1] : null;
      L.memoryAfter = await memory();
      L.epg = epgCount();
    } finally { listening = false; }
    await progress('Programmdaten: Laden ' + L.result + ' (' + L.muxes + ' von ' + L.total + ' Frequenzen in ' + Math.round(L.ms / 1000) + ' s; Sender mit Programmdaten ' + P.before.epg.full + ' -> ' + L.epg.full + ' von ' + L.epg.channels + ')');
    showRunning();
    await dwell();

    // c. the same reading with everything known, and the guide with every channel filled
    P.readingAgain = await readingNextTo(chans[1]);
    P.guideAfter = await guideSteps(P, 'guideAfter');
    closeSeries(P);
    P.memoryEnd = await memory();
    await plainPicture();
  }
  // the start after the load (main() restarts the app before this part): what was kept is
  // there before the first channel plays
  async function partKept(P) {
    P.kept = keptInfo();
    P.epg = epgCount();
    P.starts = S.starts.map(function (s) {
      return { load: s.load, kind: s.kind, result: s.result, channelsMs: s.channelsMs, tuneMs: s.tuneMs, playingMs: s.playingMs, list: s.list, kept: s.kept || null, epg: s.epg || null };
    });
    var mine = P.starts[P.starts.length - 1];
    if (!mine || !mine.kept || !mine.kept.loaded || !mine.kept.loaded.bytes) P.skipped = 'this start read no kept programme data (' + JSON.stringify(mine ? mine.kept : null) + ')';
    P.memory = await memory();
  }

  // ---- part: the box found by the app (not a measurement of the targets)

  // 1. One search by the relay service (POST /find): does the question leave the TV, and
  //    does the box's answer come back? 2. The whole way: an address where no device is gets
  //    entered (the store's setBox, as the address entry does), the list does not come, the
  //    engine searches and takes the box that answers; the setting follows. The address is
  //    the one from before again at the end, whatever happened. A channel that plays keeps
  //    playing through it: its list entry names the box.
  async function partFind(P) {
    await plainPicture();
    var t0 = now();
    var r = await root.FTV.net.request({ method: 'POST', url: eng.real.service.url('/find'), body: '{}', timeoutMs: 8000 });
    P.search = { ms: Math.round((now() - t0) * 10) / 10, status: r.status, answer: r.json || null, error: r.ok ? null : (r.error || 'HTTP ' + r.status) };
    var found = r.json && Array.isArray(r.json.found) ? r.json.found : [];
    await progress('Suche: ' + (P.search.error ? 'Fehler ' + P.search.error : found.length + ' gefunden' + (found.length ? ' (' + found.map(function (f) { return f.name + ' ' + f.host; }).join(', ') + ')' : '') + ' nach ' + P.search.ms + ' ms'));
    // the service answers a second request within 3 s from its memory: wait that out
    await sleep(3500);
    // an address of the box's factory network where no device is expected (its DHCP range ends
    // at .200). Not 169.254.1.1: that is the emergency address every FRITZ!Box answers at,
    // with its channel lists (seen on the TV).
    var wrong = C.findWrong || '192.168.178.254';
    var before = { box: st().set.box, channels: Object.keys(st().channels).length, phase: st().phase };
    var seen = { box: null, channels: null, error: null, toast: null };
    var t1 = now();
    var onBox = function (m) { seen.box = { ms: Math.round((now() - t1) * 10) / 10, address: m.address, name: m.name, was: m.was }; };
    var onChannels = function (m) { if (seen.channels === null) seen.channels = { ms: Math.round((now() - t1) * 10) / 10, n: m.channels.length }; };
    var onError = function (m) { if (m.channelId === null && seen.error === null) seen.error = { ms: Math.round((now() - t1) * 10) / 10, code: m.code, detail: m.detail }; };
    eng.on('box', onBox); eng.on('channels', onChannels); eng.on('error', onError);
    listErrorsExpected = true;
    try {
      store.setBox(wrong);
      await waitFor(function () {
        if (seen.box && seen.toast === null && st().toast) seen.toast = st().toast;
        return seen.channels !== null || seen.error !== null;
      }, 45000, 100);
      await sleep(500);
      var snap = eng.real.snapshot();
      P.way = { wrong: wrong, before: before, box: seen.box, channels: seen.channels, error: seen.error, toast: seen.toast,
        after: { box: st().set.box, channels: Object.keys(st().channels).length, phase: st().phase, errorShown: st().error ? st().error.title : null },
        find: snap.find || null, listFound: snap.list ? snap.list.found : null };
      await progress('Falsche Adresse ' + wrong + ': ' + (seen.box ? seen.box.name + ' gefunden unter ' + seen.box.address + ' nach ' + seen.box.ms + ' ms, Senderliste nach ' + (seen.channels ? seen.channels.ms + ' ms' : '-') : 'nichts gefunden' + (seen.error ? ' (' + seen.error.code + ' nach ' + seen.error.ms + ' ms)' : '')));
    } finally {
      eng.off('box', onBox); eng.off('channels', onChannels); eng.off('error', onError);
      // the address from before, whatever happened
      if (st().set.box !== before.box) {
        var n = null, back = function () { n = true; };
        eng.on('channels', back); eng.on('error', back);
        store.setBox(before.box);
        await waitFor(function () { return n; }, 30000, 100);
        eng.off('channels', back); eng.off('error', back);
      }
      P.restored = { box: st().set.box, same: st().set.box === before.box, channels: Object.keys(st().channels).length };
      listErrorsExpected = false;
      await plainPicture();
    }
  }

  // ---- part: the tuner after the app is hidden

  async function partHome(P) {
    P.cycles = [];
    await plainPicture();
    var appObj = null;
    try { appObj = root.tizen.application.getCurrentApplication(); } catch (e) { P.hideError = errText(e); }
    if (!appObj || typeof appObj.hide !== 'function') { P.skipped = 'tizen.application.getCurrentApplication().hide is not available' + (P.hideError ? ': ' + P.hideError : ''); return; }
    var relaunchMs = C.relaunchMs || 8000;
    for (var i = 0; i < (C.hides || 5); i++) {
      var c = { n: i + 1 };
      P.cycles.push(c);
      // a channel plays, for at least 8 s (scaled), and the last tune request is 4.5 s old
      var id = st().tuned;
      if (st().phase !== 'playing') { c.skipped = 'not playing (' + st().phase + ')'; if (picked.home) { await change(picked.home, 'zapTo'); } await dwell(T(4000)); continue; }
      c.channel = st().channels[id] ? st().channels[id].name : null;
      await sleep(T(8000));
      await beforeTune();
      var back = await probeGet('/relaunch?after=' + relaunchMs + '&app=' + encodeURIComponent(APP_ID), 3000);
      if (!back.ok) { c.skipped = 'the probe cannot bring the app back: ' + back.error; P.skipped = c.skipped; return; }
      var ev = [], mark = msgs.length;
      run.expectHidden = true;
      run.onVisibility = function (hidden, t) { ev.push([t, hidden ? 'hidden' : 'visible']); };
      try {
        var h0 = Date.now();
        try { appObj.hide(); } catch (e) { c.hideError = errText(e); }
        c.hideReturnedAfterMs = Date.now() - h0;
        var hid = await waitFor(function () { return ev.some(function (x) { return x[1] === 'hidden'; }); }, 6000, 20);
        if (!hid) { c.skipped = 'the page did not become hidden within 6 s' + (c.hideError ? ' (' + c.hideError + ')' : ''); P.skipped = c.skipped; return; }
        var vis = await waitFor(function () { return ev.some(function (x) { return x[1] === 'visible'; }); }, relaunchMs + 30000, 20);
        var hiddenT = ev.filter(function (x) { return x[1] === 'hidden'; })[0][0];
        var visibleT = vis ? ev.filter(function (x) { return x[1] === 'visible'; })[0][0] : null;
        c.hiddenAfterMs = hiddenT - h0;
        c.visibleAfterMs = visibleT ? visibleT - h0 : null;
        if (!vis) { c.result = 'not back'; P.skipped = 'the app did not come back within ' + Math.round((relaunchMs + 30000) / 1000) + ' s'; return; }
        var m = await waitFor(function () { return phaseSince(mark, id); }, SETTLE_MS, 20);
        c.result = m ? m[2].phase : 'timeout';
        c.playingAfterVisibleMs = m && m[2].phase === 'playing' ? Math.round(NAV + m[0] - visibleT) : null;
        var ff = lastOf('firstFrame', id, mark);
        c.zapMs = ff ? ff.zapMs : null;
        await rtsp.poll(2500);
        noteReplaced();
        var td = rtsp.of('TEARDOWN', h0)[0] || null;
        var su = rtsp.of('SETUP', visibleT)[0] || null;
        c.teardownAfterHideMs = td ? td.t - h0 : null;
        c.teardownAfterHiddenMs = td ? td.t - hiddenT : null;
        c.teardownCode = td ? td.code : null;
        c.teardownRttMs = td ? td.rttMs : null;
        c.setupAfterVisibleMs = su ? su.t - visibleT : null;
        var stopLine = rtsp.events.filter(function (x) { return x[0] >= h0 && /stop: /.test(x[1]); })[0] || null;
        c.stopArrivedAfterHiddenMs = stopLine ? stopLine[0] - hiddenT : null;
        c.stopLine = stopLine ? stopLine[1].slice(0, 80) : null;
        try { c.engineVisibility = (eng.real.snapshot().visibility || []).filter(function (x) { return x[0] >= h0; }).map(function (x) { return [x[0] - hiddenT, x[1], x[2], x[3]]; }); } catch (e) { c.engineVisibility = null; }
      } finally { run.expectHidden = false; run.onVisibility = null; }
      await progress('home ' + c.n + ': TEARDOWN ' + c.teardownAfterHiddenMs + ' ms nach dem Verbergen, zurück: ' + c.result + (c.zapMs ? ' nach ' + c.zapMs + ' ms' : ''));
    }
    var ok = P.cycles.filter(function (c) { return typeof c.teardownAfterHiddenMs === 'number'; });
    P.summary = { n: ok.length, teardownAfterHiddenMs: Q.stats(ok.map(function (c) { return c.teardownAfterHiddenMs; })), hiddenAfterHideMs: Q.stats(ok.map(function (c) { return c.hiddenAfterMs; })),
      setupAfterVisibleMs: Q.stats(ok.map(function (c) { return c.setupAfterVisibleMs; })), playingAfterVisibleMs: Q.stats(ok.map(function (c) { return c.playingAfterVisibleMs; })) };
  }

  // ---- part: channel changes

  async function partZap(P) {
    P.changes = [];
    await plainPicture();
    P.memory = { before: await memory() };
    var stop = watchBox(500);
    try {
      // a. across multiplexes, a radio channel twice
      var O = picked.other, nOther = C.zapOther === undefined ? 30 : C.zapOther, radioAt = C.radioAt || [9, 19];
      var at = 0;
      for (var i = 0; i < nOther && O.length >= 2; i++) {
        var ch = O[at % O.length];
        if (ch.id === st().tuned) { at += 1; ch = O[at % O.length]; }
        if (picked.radio && radioAt.indexOf(i) >= 0) ch = picked.radio; else at += 1;
        await change(ch, 'zapTo', P.changes);
        await dwell();
        if (i % 10 === 9) { save(); progress('zap: ' + P.changes.length + ' Wechsel, ' + JSON.stringify(brief2(Q.zapSummary(P.changes)))); showRunning(); }
      }
      // b. inside a multiplex
      var nSame = C.zapSame === undefined ? 10 : C.zapSame;
      for (var s = 0; s < picked.same.length && nSame > 0; s++) {
        var set = picked.same[s];
        if (st().tuned !== set[0].id) { await change(set[0], 'zapTo', P.changes); await dwell(); }
        for (var k = 0; k < nSame; k++) {
          await change(set[(k + 1) % set.length], 'zapTo', P.changes);
          await dwell();
        }
        save();
        progress('zap: gleicher Multiplex ' + set[0].mux + ' fertig, ' + JSON.stringify(brief2(Q.zapSummary(P.changes))));
        showRunning();
      }
      // c. the CH key, with the key step measured
      var nWalk = C.zapWalk === undefined ? 20 : C.zapWalk;
      P.walk = [];
      for (var w = 0; w < nWalk; w++) {
        var list = store.zapList(), idx = -1;
        for (var q = 0; q < list.length; q++) if (list[q].id === st().cur) { idx = q; break; }
        if (list.length < 2) break;
        var nextCh = list[(Math.max(0, idx) + 1) % list.length];
        var rec = await change(nextCh, 'chUp', P.changes);
        P.walk.push(rec.key);
        await dwell();
        // a message (a placeholder entry without a programme) is closed before the next key
        if (st().error) { rec.message = st().error.title || st().error.code || true; }
      }
      P.keySeries = Q.seriesSummary(P.walk);
    } finally { stop(); }
    await plainPicture();
    P.summary = Q.zapSummary(P.changes);
    P.memory.after = await memory();
    await progress('zap: ' + P.changes.length + ' Wechsel fertig, Speicher der App ' + (P.memory.before.app ? P.memory.before.app.rssMB : '-') + ' -> ' + (P.memory.after.app ? P.memory.after.app.rssMB : '-') + ' MB');
    // d. rest: is the memory given back?
    P.rest = [];
    var restMs = T(C.restMs || 300000), t0 = Date.now(), stop2 = watchBox(2000);
    var W = streamWatch('zap', P, { retry: false, clock: function () { return Date.now() - t0; }, send: function (text) { return progress(text + ' (in der Ruhe nach den Wechseln)'); } });
    try {
      await W.tick();
      while (Date.now() - t0 < restMs) {
        await sleep(Math.min(T(30000), restMs - (Date.now() - t0)));
        var mem = await memory();
        P.rest.push([Date.now() - t0, mem.app ? mem.app.rssMB : null, mem.svc ? mem.svc.heapMB : null, mem.tvFreeMB, mem.jsHeapMB]);
        await W.tick();
      }
    } finally { stop2(); W.end(); }
    P.memory.rested = await memory();
  }
  function brief2(s) {
    var out = { playing: s.playing + '/' + s.changes };
    Object.keys(s.cats).forEach(function (k) { var z = s.cats[k].zapMs; out[k] = z ? z.median + ' ms (n ' + z.n + ', ' + z.min + '-' + z.max + ')' : '-'; });
    if (s.errors.length) out.errors = s.errors.length;
    return out;
  }

  // ---- part: the long run

  var soakSeg = null;      // when this page load took the soak up
  function soakElapsed() {
    var P = S.parts.soak;
    if (!P) return 0;
    return (P.activeMs || 0) + (soakSeg !== null ? (Date.now() - soakSeg) / SCALE : 0);
  }
  async function soakUse(P) {
    // a short use of the interface: infobar, channel list (5 steps), guide (3 steps)
    var u = { at: Math.round(soakElapsed()), steps: [] };
    // not while the stream is away or a message counts down: an overlay, or Zurück, would stop that
    if (st().phase !== 'playing' || counting()) { P.uses.push([u.at, 0, null, null, 0, 0]); return; }
    await plainPicture();
    u.steps.push(await measureStep(KEY.right, function () { return st().osd; }));
    await sleep(1200);
    await plainPicture(true);
    if (st().error) { P.uses.push([u.at, 0, null, null, 0, 0]); return; }   // OK would be "try again"
    u.steps.push(await measureStep(KEY.ok, function () { return st().overlay; }));
    for (var i = 0; i < 5 && st().overlay === 'list'; i++) { await sleep(300); u.steps.push(await measureStep(KEY.down, function () { return st().listCur; })); }
    await sleep(300);
    u.steps.push(await measureStep(KEY.back, function () { return st().overlay; }));
    await sleep(500);
    u.steps.push(await measureStep(KEY.guide, function () { return st().overlay; }));
    for (var k = 0; k < 3 && st().overlay === 'epg'; k++) { await sleep(300); u.steps.push(await measureStep(KEY.down, function () { return st().epgCur; })); }
    await sleep(300);
    u.steps.push(await measureStep(KEY.back, function () { return st().overlay; }));
    await sleep(300);
    await plainPicture(true);
    var sum = Q.seriesSummary(u.steps);
    P.uses.push([u.at, sum.steps, sum.f2 ? sum.f2.max : null, sum.work ? sum.work.max : null, sum.over16, sum.effective]);
  }
  // One row of SOAK_COLUMNS at `el` ms of a stretch; into: { processes, events } of that stretch.
  // snap ('start', 'mid', 'end', or null): with the row a snapshot of the processes goes into
  // into.snaps, and at the start and the end everything the kernel says (into.ends).
  async function sampleRow(el, into, snap) {
    var t0 = perf.now(), full = !!snap && !!into.snaps, ends = full && snap !== 'mid';
    var got = await readMemory(full), mem = got.out, tv = await readMem(ends), stats = into.stream === false ? {} : st().stats || {};
    reading(full ? 'sampleWithSnapshot' : 'sample', Math.round(perf.now() - t0));
    if (mem.app && (!into.processes.length || into.processes[into.processes.length - 1][1] !== mem.app.pid)) into.processes.push([Math.round(el), mem.app.pid]);
    if (mem.errors.length && into.events.length < 200) into.events.push([Math.round(el), 'memory: ' + mem.errors.join('; ')]);
    if (full && got.list) into.snaps.push(snapshot(got.list, el));
    if (ends && into.ends.length < 40) into.ends.push({ t: Math.round(el), at: snap, mem: tv, kinds: got.list ? kindsOf(got.list) : null });
    return [Math.round(el), mem.app ? mem.app.rssMB : null, mem.app ? mem.app.cpuPct : null, mem.svc ? mem.svc.heapMB : null, mem.svc ? mem.svc.procRssMB : null, mem.svc ? mem.svc.maxRssMB : null,
      mem.tvFreeMB, mem.jsHeapMB, mem.dom, mem.tvLoadPct, typeof stats.kbps === 'number' ? stats.kbps : null, typeof stats.rtpLoss === 'number' ? stats.rtpLoss : null,
      typeof stats.holds === 'number' ? stats.holds : null, typeof stats.holdMs === 'number' ? stats.holdMs : null, typeof stats.pauses100 === 'number' ? stats.pauses100 : null, st().phase, mem.app ? mem.app.pid : null]
      .concat(Q.tvColumns(got.list, tv));
  }
  // S.procs: every process that ever held 1 MB, once: [pid, name, command line, CPU ticks when
  // first seen, start]; the snapshots name them by their row
  var procIndex = null;
  function snapshot(list, el) {
    if (!S.procs) S.procs = [];
    if (!procIndex) procIndex = Q.tableIndex(S.procs);
    return Q.packSnapshot(list, S.procs, el, (Date.now() - S.startedAtMs) / 1000 / SCALE, 1, procIndex);
  }
  // [row in S.procs, own (anonymous) memory, file pages, shared memory, ...] in tenths of a MB, of
  // the processes whose status file could be read
  function kindsOf(list) {
    var out = [];
    function tenth(kb) { return typeof kb === 'number' ? Math.round(kb * 1024 / 1e5) : -1; }
    list.forEach(function (x) {
      var i = procIndex[x.pid + ' ' + x.start];
      if (i !== undefined && typeof x.anonKB === 'number') out.push(i, tenth(x.anonKB), tenth(x.fileKB), tenth(x.shmemKB));
    });
    return out.length ? out : null;
  }
  // which row of a stretch comes with a snapshot: the first, then one every PROC_MS
  var snapNext = null;
  function snapKind(el) {
    if (snapNext === null) { snapNext = el + PROC_MS; return 'start'; }
    if (el < snapNext) return null;
    while (snapNext <= el) snapNext += PROC_MS;
    return 'mid';
  }
  // The rows and snapshots of a stretch the PC does not have yet, with a progress line. They count
  // as sent when the PC has confirmed them; until then they go out again with the next line.
  var flushing = Promise.resolve();
  function flush(id, P, text, data) {
    flushing = flushing.then(function () { return flushNow(id, P, text, data); }).catch(function (e) { pageErrors.push([now(), 'flush: ' + errText(e)]); });
    return flushing;
  }
  async function flushNow(id, P, text, data) {
    if (!P.sent) P.sent = { rows: 0, snaps: 0 };
    var rows = P.samples.length, snaps = P.snaps.length, procs = (S.procs || []).length;
    var d = Object.assign({ columns: P.columns, stretch: id, began: P.startedAt, snaps: P.snaps.slice(P.sent.snaps), procs: { from: S.procsSent || 0, rows: (S.procs || []).slice(S.procsSent || 0) }, ends: P.ends, activeMs: Math.round(P.activeMs), keeps: P.keeps, wantedMs: P.wantedMs, warmupMs: P.warmupMs, windowMs: P.windowMs }, watched(P), data);
    d[id === 'soak' ? 'soakSamples' : 'samples'] = P.samples.slice(P.sent.rows);
    if ((await progress(text, d)) === 200) { P.sent = { rows: rows, snaps: snaps }; S.procsSent = procs; }
  }
  // The copies of the programme data this page's engine has written (js/engine.js, saveKept):
  // one row per copy, seen at the sample after it. [tMs of that sample, tMs the copy was made
  // at, bytes, multiplexes, ms to make it, ms to write it, the page's count of copies]
  var keepSeen = 0;
  function noteKeep(P, el) {
    var k = null;
    try { k = eng.real.snapshot().kept; } catch (e) { k = null; }
    if (!k || typeof k.saves !== 'number') return;
    if (k.saves > keepSeen && k.saved && P.keeps.length < 400) {
      P.keeps.push([Math.round(el), Math.round(el - (Date.now() - k.saved.at) / SCALE), k.saved.bytes, k.saved.muxes, k.saved.exportMs, Math.round(k.saved.writeMs), k.saves]);
    }
    keepSeen = k.saves;
  }
  var soakWatch = null;
  function flushSoak(P, text) {
    var last = P.samples[P.samples.length - 1] || [];
    return flush('soak', P, text || 'soak ' + Math.round(soakElapsed() / 60000) + ' min: App ' + last[1] + ' MB, Dienst-Heap ' + last[3] + ' MB, TV frei ' + last[6] + ' MB, ' + P.changes.length + ' Wechsel' + (soakWatch ? soakWatch.text() : ''),
      { changes: P.changes.length, uses: P.uses.length, still: P.still });
  }
  async function partSoak(P) {
    if (!P.columns) {
      P.columns = SOAK_COLUMNS; P.wantedMs = SOAK_MS; P.sampleMs = SAMPLE_MS; P.changeMs = CHANGE_MS; P.warmupMs = 5 * 60000; P.windowMs = 30 * 60000;
      P.activeMs = 0; P.samples = []; P.changes = []; P.uses = []; P.events = []; P.processes = []; P.segments = []; P.keeps = [];
      P.still = SOAK_STILL; P.snaps = []; P.ends = []; P.sent = { rows: 0, snaps: 0 };
      P.rotation = (SOAK_STILL ? [picked.home] : picked.other.slice(0, 5).concat(picked.radio ? [picked.radio] : [])).map(brief);
    }
    await plainPicture();
    var rot = picked.other.slice(0, 5).concat(picked.radio ? [picked.radio] : []);
    // on one channel: the page started on it (main() tuned it before the restart); if not, one change
    if (SOAK_STILL && picked.home && st().tuned !== picked.home.id) {
      var r0 = await change(picked.home, 'zapTo');
      P.changes.push([Math.round(P.activeMs), picked.home.name, r0.result, r0.zapMs, r0.cat, r0.retries || 0, r0.error ? r0.error.code : null]);
      await dwell();
    }
    P.segments.push({ load: S.loads.length - 1, fromMs: Math.round(P.activeMs), at: new Date().toISOString(), sinceNavMs: Math.round(now()) });
    soakSeg = Date.now();
    lastApp = null;
    var changeEvery = Math.max(CHANGE_MS, 7000 / SCALE), useOffset = changeEvery / 2;
    var nextSample = Math.floor(P.activeMs / SAMPLE_MS) * SAMPLE_MS + (P.samples.length ? SAMPLE_MS : 0);
    var nextChange = Math.ceil((P.activeMs + 1) / changeEvery) * changeEvery;
    var nextUse = Math.floor(P.activeMs / changeEvery) * changeEvery + useOffset;
    if (nextUse <= P.activeMs) nextUse += changeEvery;
    var lastSave = Date.now();
    var W = soakWatch = streamWatch('soak', P, { clock: soakElapsed, next: function () { return SOAK_STILL ? Infinity : nextChange; }, send: function (text) { return flushSoak(P, text); } });
    snapNext = null;
    var stop = watchBox(T(5000));
    try {
      for (;;) {
        var el = soakElapsed();
        if (el >= SOAK_MS) { P.samples.push(await sampleRow(el, P, 'end')); noteKeep(P, el); break; }
        if (el >= nextSample) {
          P.samples.push(await sampleRow(el, P, snapKind(el)));
          noteKeep(P, el);
          nextSample += SAMPLE_MS;
          if (nextSample < el) nextSample = Math.ceil(el / SAMPLE_MS) * SAMPLE_MS;
        }
        await W.tick();
        if (!SOAK_STILL && el >= nextChange) {
          var ch = rot[P.changes.length % rot.length];
          if (ch && ch.id === st().tuned) ch = rot[(P.changes.length + 1) % rot.length];
          if (ch) {
            var rec = await change(ch, 'zapTo');
            P.changes.push([Math.round(el), ch.name, rec.result, rec.zapMs, rec.cat, rec.retries || 0, rec.error ? rec.error.code : null]);
            W.changed(el, rec);
          }
          nextChange += changeEvery;
        }
        if (!SOAK_STILL && soakElapsed() >= nextUse) { await soakUse(P); nextUse += changeEvery; }
        if (Date.now() - lastSave >= T(300000)) {
          P.activeMs += (Date.now() - soakSeg) / SCALE;
          soakSeg = Date.now();
          save();
          lastSave = Date.now();
          flushSoak(P);
          showRunning();
        }
        alive();
        await sleep(Math.min(T(1000), 1000));
      }
    } finally {
      stop();
      W.end();
      if (soakSeg !== null) { P.activeMs += (Date.now() - soakSeg) / SCALE; soakSeg = null; }
      P.activeMs = Math.round(P.activeMs);
    }
    await flushSoak(P);
    var ia = SOAK_COLUMNS.indexOf('appRssMB'), ih = SOAK_COLUMNS.indexOf('svcHeapMB'), it = SOAK_COLUMNS.indexOf('tvFreeMB');
    var o = { warmupMs: P.warmupMs, windowMs: P.windowMs };
    P.summary = { hours: Q.r1(P.activeMs / 3600000), samples: P.samples.length, changes: P.changes.length, uses: P.uses.length, still: P.still, keeps: P.keeps.length,
      appRssMB: Q.growth(P.samples, ia, o), svcHeapMB: Q.growth(P.samples, ih, o), tvFreeMB: Q.growth(P.samples, it, o),
      appCpuPct: Q.stats(P.samples.map(function (r) { return r[2]; })), tvLoadPct: Q.stats(P.samples.map(function (r) { return r[9]; })),
      played: P.changes.filter(function (c) { return c[2] === 'playing'; }).length, events: P.events.length, messages: P.messages, retries: P.retries.length, noStreamMs: P.noStreamMs };
  }

  // ---- parts idle, rest and churn: stretches of samples beside the long run (only when named)
  //
  // Each is one stretch in one page load: a part that is cut starts again from its beginning.

  var stretchNow = null;        // { id, t0 } of the stretch that runs
  function startStretch(P, o) {
    Object.assign(P, { columns: SOAK_COLUMNS, stream: true, sampleMs: SAMPLE_MS, warmupMs: Math.min(5 * 60000, o.wantedMs / 8), windowMs: 30 * 60000, procMs: PROC_MS,
      activeMs: 0, samples: [], snaps: [], ends: [], keeps: [], events: [], errors: [], messages: 0, retries: [], away: [], processes: [], changes: [], sent: { rows: 0, snaps: 0 } }, o);
  }
  // P.wantedMs of samples; step(el, W) after each look at the clock (the changes of `churn`), W: the
  // watch over the stream; nextChange(): when the next change is planned
  async function runStretch(P, step, nextChange) {
    var t0 = Date.now(), next = 0, lastSave = t0;
    var elapsed = function () { return (Date.now() - t0) / SCALE; };
    var say = function () {
      var last = P.samples[P.samples.length - 1] || [];
      return P.id + ' ' + Math.round(elapsed() / 60000) + ' min: App ' + last[1] + ' MB, TV frei ' + last[6] + ' MB, alle Prozesse ' + last[SOAK_COLUMNS.indexOf('procSumMB')] + ' MB' + (step ? ', ' + P.changes.length + ' Wechsel, ' + P.keeps.length + ' Kopien' : '') + W.text();
    };
    var send = function (text) { return flush(P.id, P, text, { changes: P.changes, changeMs: P.changeMs }); };
    var W = streamWatch(P.id, P, { stream: P.stream, clock: elapsed, next: nextChange, send: send });
    stretchNow = { id: P.id, t0: t0 };
    lastApp = null;
    snapNext = null;
    // copies written before this stretch are not its own
    try { var k0 = eng.real.snapshot().kept; if (k0 && typeof k0.saves === 'number') keepSeen = k0.saves; } catch (e) { /* as it was */ }
    var stop = watchBox(T(5000));
    try {
      for (;;) {
        var el = elapsed();
        if (el >= P.wantedMs) { P.samples.push(await sampleRow(el, P, 'end')); noteKeep(P, el); break; }
        if (el >= next) {
          var kind = snapKind(el);
          P.samples.push(await sampleRow(el, P, kind));
          noteKeep(P, el);
          if (P.stream === false && kind) saverOff(P);
          while (next <= el) next += P.sampleMs;
        }
        await W.tick();
        if (step) await step(elapsed(), W);
        P.activeMs = Math.round(elapsed());
        if (Date.now() - lastSave >= T(300000)) { save(); lastSave = Date.now(); send(say()); showRunning(); }
        alive();
        await sleep(Math.min(T(1000), 1000));
      }
      P.activeMs = Math.round(elapsed());
    } finally { stop(); W.end(); stretchNow = null; }
    await send(say());
  }

  // The TV's screensaver in a stretch without video. The app leaves it to the TV then
  // (js/platform.js, which acts only when its own state changes: once, right after the stop, and
  // again when a channel is tuned), so the driver asks the TV itself, after the app. From the
  // next tune on it is the app's again; when the run ends before that, the driver gives it back.
  function saver(P, off) {
    var rec = [Date.now() - S.startedAtMs, off ? 'off' : 'on', 'pending'];
    if (P.saver.length < 200) P.saver.push(rec);
    try {
      var a = root.webapis.appcommon, v = a.AppCommonScreenSaverState || {};
      var value = off ? v.SCREEN_SAVER_OFF : v.SCREEN_SAVER_ON;
      a.setScreenSaver(typeof value === 'number' ? value : off ? 0 : 1, function () { rec[2] = 'ok'; }, function (e) { rec[2] = 'error: ' + errText(e); });
    } catch (e) { rec[2] = 'threw: ' + errText(e); }
  }
  function saverOff(P) { saver(P, true); }

  async function partIdle(P) {
    startStretch(P, { wantedMs: IDLE_MS, stream: false });
    P.saver = [];
    await plainPicture();
    P.channel = brief(st().tuned ? st().channels[st().tuned] : null);
    if (!st().tuned) { P.skipped = 'no channel is tuned'; return; }
    // no request of the last tune under way
    await beforeTune();
    var t0 = Date.now(), done = false;
    store.setVisible(false);
    try {
      await waitFor(function () { return st().phase === 'idle' ? true : null; }, 3000, 20);
      await sleep(600);
      var td = null;
      for (var i = 0; i < 10 && !td; i++) { await rtsp.poll(2500); noteReplaced(); td = rtsp.of('TEARDOWN', t0 - 50)[0] || null; if (!td) await sleep(500); }
      P.stop = { phase: st().phase, teardownMs: td ? td.t - t0 : null, code: td ? td.code : null };
      if (!td) P.events.push([0, 'no TEARDOWN in the service\'s log after the stop']);
      saverOff(P);
      await runStretch(P, null);
      // the channel again, as when the app is shown again
      var back = st().channels[st().tuned], c = await change(back, 'visible');
      P.back = [{ channel: back.name, result: c.result, zapMs: c.zapMs }];
      done = c.result === 'playing';
    } finally {
      // no picture came, or the run ends here: the screen is the TV's again
      if (!done) saver(P, false);
    }
    await dwell();
    // then the home channel, if it was another
    if (picked.home && st().tuned !== picked.home.id) {
      c = await change(picked.home, 'zapTo');
      P.back.push({ channel: picked.home.name, result: c.result, zapMs: c.zapMs });
      await dwell();
    }
  }

  // Which changes get a copy: a copy (js/engine.worker.js) is made when a reading of the tables ends
  // (11 s after a change; every reading brings something, at least the multiplex's name) and
  // the last copy is keepEveryMs old, or else by a timer at the moment it gets that old. So the
  // copies come every 300 s, on a fixed grid against changes every 200 s, and Q.churnFirst puts
  // the first change where they come 20 s and 120 s after a change; every third change has none.
  // The channels take turns by twos, never threes: both kinds of change then go to each channel
  // equally often.
  async function partChurn(P) {
    startStretch(P, { wantedMs: CHURN_MS, sampleMs: Math.min(CHURN_SAMPLE_MS, SAMPLE_MS), changeMs: Math.max(CHURN_CHANGE_MS, 7000 / SCALE) });
    var rot = picked.other.slice(0, 2);
    if (rot.length < 2) { P.skipped = 'fewer than two multiplexes with a channel'; return; }
    P.rotation = rot.map(brief);
    P.keepEveryMs = (eng.real.config && eng.real.config.keepEveryMs) || 300000;
    await plainPicture();
    var nextChange = null, t0 = Date.now();
    await runStretch(P, async function (el, W) {
      if (nextChange === null) {
        // a minute without a change first; the copy that follows the last tune comes in it
        if (el < Math.min(60000, P.changeMs / 3)) return;
        var k = null;
        try { k = eng.real.snapshot().kept; } catch (e) { k = null; }
        nextChange = Q.churnFirst(el, k && k.saved ? (k.saved.at - t0) / SCALE : null, P.changeMs, P.keepEveryMs / SCALE);
        P.firstChangeMs = nextChange;
      }
      // no change whose time would be cut by the end of the part
      if (el < nextChange || el + P.changeMs * 0.75 > P.wantedMs) return;
      var ch = rot[P.changes.length % 2];
      if (ch.id === st().tuned) { rot.reverse(); ch = rot[P.changes.length % 2]; }
      var at = (Date.now() - t0) / SCALE;
      var rec = await change(ch, 'zapTo');
      P.changes.push([Math.round(at), ch.name, rec.result, rec.zapMs, rec.cat, rec.retries || 0, rec.error ? rec.error.code : null]);
      W.changed(at, rec);
      nextChange += P.changeMs;
    }, function () { return nextChange === null || nextChange + P.changeMs * 0.75 > P.wantedMs ? Infinity : nextChange; });
    P.churn = Q.churnSteps(P);
  }

  // ---- part: what the TV gets back when the app ends (only when named; after the long run)
  //
  // The app ends itself and is started again, first with the relay service left running
  // ("warm"), then with the service ended too ("cold"). After each start AFTER_MS of samples as
  // in the long run, on the channel the app starts with (after a long run on one channel: that
  // channel). The first minutes of the long run, a fresh app process as well, are what the
  // stages compare with (Q.afterSummary). The part spans three page loads.

  var RESTARTED = { restarted: true };
  async function partAfter(P) {
    var load = S.loads[S.loads.length - 1];
    if (!P.stages) { P.columns = SOAK_COLUMNS; P.sampleMs = SAMPLE_MS; P.stayMs = AFTER_MS; P.kinds = AFTER_KINDS.slice(); P.stages = []; P.asked = 0; P.waiting = null; P.end = null; P.notes = []; }
    if (P.waiting) {
      var w = P.waiting;
      P.waiting = null;
      if (load.i === w.load + 1 && load.kind === w.kind) {
        // this page load is the start that was asked for
        var start = S.starts[S.starts.length - 1] || {};
        var cur = st().tuned ? st().channels[st().tuned] : null;
        var g = { asked: w.kind, kind: start.kind || null, load: load.i, awayMs: typeof load.askedAtMs === 'number' ? load.nav - load.askedAtMs : null, sinceNavMs: Math.round(now()),
          channel: brief(cur), samples: [], processes: [], events: [], snaps: [], ends: [] };
        P.stages.push(g);
        await plainPicture();
        lastApp = null;
        var t0 = Date.now(), next = 0, stop = watchBox(T(5000));
        var W = streamWatch('after', g, { clock: function () { return (Date.now() - t0) / SCALE; }, send: function (text) { return progress(text + ' (Start ' + P.stages.length + ', ' + g.kind + ')', watched(g)); } });
        snapNext = null;
        try {
          for (;;) {
            var el = (Date.now() - t0) / SCALE;
            if (el >= AFTER_MS) { g.samples.push(await sampleRow(el, g, 'end')); break; }
            if (el >= next) { g.samples.push(await sampleRow(el, g, snapKind(el))); next += SAMPLE_MS; }
            await W.tick();
            alive();
            await sleep(Math.min(T(1000), 1000));
          }
        } finally { stop(); W.end(); }
        g.done = true;
        save();
        var lastRow = g.samples[g.samples.length - 1] || [];
        await progress('after, Start ' + P.stages.length + ' (' + g.kind + '): App ' + lastRow[1] + ' MB, TV frei ' + lastRow[6] + ' MB' + W.text(), { afterStage: g, procs: { from: 0, rows: S.procs || [] } });
      } else if (P.notes.length < 20) P.notes.push('load ' + load.i + ' (' + load.kind + ') was not the ' + w.kind + ' start asked for at load ' + w.load);
    }
    if (P.stages.length < AFTER_KINDS.length) {
      if (P.asked >= AFTER_KINDS.length + 2) { P.skipped = 'the app did not come back as asked (' + P.asked + ' restarts)'; return null; }
      // the app as the parts before left it, just before its first end
      if (!P.end) { var e0 = { processes: [], events: [] }; P.end = { row: await sampleRow(0, e0), channel: brief(st().tuned ? st().channels[st().tuned] : null) }; }
      P.asked += 1;
      P.waiting = { kind: AFTER_KINDS[P.stages.length], load: load.i };
      await sleep(T(3000));
      await restart(P.waiting.kind);
      return RESTARTED;
    }
    P.summary = Q.afterSummary(S.parts.soak || null, P);
    return null;
  }

  // ---- part: teletext (only when named)
  //
  // One channel, the picture going on, and stretches one after the other: teletext closed, opened
  // for the first time in this start, opened again, left open, subtitles on; then, after a
  // change away and back (the pages are forgotten with a tune), the reader alone without the
  // screen. What a stretch has over the closed ones next to it is what teletext costs; reading
  // against open tells the reader and the decoder from the drawing.

  function ttxFigures() {
    var out = { teletext: null, holds: null, holdMs: null, buffering: null, holdList: null, draws: null };
    try {
      var s = eng.real.snapshot(), x = s.teletext || {}, p = s.player || {};
      out.teletext = x.current || (x.past && x.past.length ? x.past[x.past.length - 1] : null);
      out.holds = p.nHolds === undefined ? null : p.nHolds;
      out.holdMs = p.holdMs === undefined ? null : p.holdMs;
      out.buffering = p.nBuffering === undefined ? null : p.nBuffering;
      out.holdList = p.holds || null;
      out.teletext = out.teletext ? JSON.parse(JSON.stringify(out.teletext)) : null;
    } catch (e) { out.error = errText(e); }
    var ui = root.FTV.ui || {}, d = ui.ttxDraws, b = ui.subsDraws;
    if (d) out.draws = { full: [d.full.n, Q.r1(d.full.ms), Q.r1(d.full.max)], part: [d.part.n, Q.r1(d.part.ms), Q.r1(d.part.max)], subs: b ? [b.n, Q.r1(b.ms), Q.r1(b.max)] : null };
    return out;
  }
  // One stretch of `ms`. o.begin: what starts it (its answer is kept as `key`), done after the
  // first look, so that what it causes falls into the stretch.
  async function ttxStretch(P, name, ms, o) {
    o = o || {};
    var r = { name: name, columns: ['tMs', 'tvLoadPct', 'svcCpuPct', 'kbps', 'rtpLoss', 'ccErrors', 'pauses100', 'holds'], rows: [], ok: false };
    P.stretches.push(r);
    var m1 = await memory(), a = ttxFigures(), t1 = now(), w1 = Date.now(), before = st().stats || {};
    r.at = Math.round(t1);
    var frames = frameLog(), framesMs = Math.min(3000, ms / 2), first3 = null;
    if (o.begin) r.key = await o.begin();
    for (var i = 1; Date.now() - w1 < ms; i++) {
      await sleep(Math.min(w1 + i * 1000, w1 + ms) - Date.now());
      if (!first3 && Date.now() - w1 >= framesMs) first3 = frames();
      var s = st().stats || {}, load = await cpuLoad();
      r.rows.push([Date.now() - w1, load].concat(['svcCpuPct', 'kbps', 'rtpLoss', 'ccErrors', 'pauses100', 'holds'].map(function (k) { return typeof s[k] === 'number' ? s[k] : null; })));
    }
    var t2 = now(), b = ttxFigures(), m2 = await memory();
    if (!first3) first3 = frames();
    // counted by the service since the tune: against the value before the stretch began
    function step(col) {
      var v = r.rows.map(function (x) { return x[col]; }).filter(function (x) { return x !== null; }), from = before[r.columns[col]];
      return v.length ? v[v.length - 1] - (typeof from === 'number' ? from : v[0]) : null;
    }
    function minus(x, y) { return typeof x === 'number' && typeof y === 'number' ? Q.r1(x - y) : null; }
    r.ms = Math.round(t2 - t1);
    r.phase = st().phase;
    r.overlay = st().overlay;
    r.appCpuPct = m2.app && m1.app && m2.app.pid === m1.app.pid ? m2.app.cpuPct : null;
    r.appRssMB = [m1.app ? m1.app.rssMB : null, m2.app ? m2.app.rssMB : null];
    r.jsHeapMB = [m1.jsHeapMB, m2.jsHeapMB];
    r.tvLoadPct = meanOf(r.rows, 1);
    r.svcCpuPct = meanOf(r.rows, 2);
    r.svcCpuMaxPct = r.rows.reduce(function (m, x) { return x[2] !== null && (m === null || x[2] > m) ? x[2] : m; }, null);
    r.rtpLoss = step(4); r.ccErrors = step(5); r.pauses100 = step(6);
    r.holds = minus(b.holds, a.holds); r.holdMs = minus(b.holdMs, a.holdMs); r.buffering = minus(b.buffering, a.buffering);
    r.holdList = r.holds > 0 && b.holdList ? b.holdList.slice(-Math.min(r.holds, 20)) : [];
    r.longTasks = tasksIn(t1, t2);
    r.longTaskList = longTasks.filter(function (t) { return t[0] >= t1 && t[0] <= t2; }).slice(0, 20).map(function (t) { return [Math.round(t[0] - t1), t[1]]; });
    r.frames = first3;
    r.reader = o.reads ? b.teletext : null;
    r.draws = null;
    if (a.draws && b.draws) {
      r.draws = {};
      ['full', 'part', 'subs'].forEach(function (k) { if (a.draws[k] && b.draws[k]) r.draws[k] = { n: b.draws[k][0] - a.draws[k][0], ms: Q.r1(b.draws[k][1] - a.draws[k][1]), maxSoFar: b.draws[k][2] }; });
    }
    r.ok = r.phase === 'playing';
    progress('teletext, ' + name + ': ' + r.holds + ' Halte (' + r.holdMs + ' ms), RTP-Verlust ' + r.rtpLoss + ', App ' + r.appCpuPct + ' %, längste Aufgabe ' + r.longTasks.maxMs + ' ms', { stretch: r });
    showRunning();
    return r;
  }
  // the channel menu by the keys (► the infobar, ► again the menu), then down to a row.
  // -> null, or why not
  async function chanRowByKeys(key) {
    await plainPicture();
    await sleep(400);
    for (var i = 0; i < 3 && st().overlay !== 'chan'; i++) { press(KEY.right); await sleep(500); }
    if (st().overlay !== 'chan') return 'the channel menu did not open (overlay ' + st().overlay + ')';
    function at() { var rows = store.chanRows(), k = st().chanRow; return rows.some(function (r) { return r.key === k; }) ? k : rows.length ? rows[0].key : null; }
    if (!store.chanRows().some(function (r) { return r.key === key; })) { await plainPicture(); return 'the channel menu has no row "' + key + '"'; }
    for (var n = 0; n < 8 && at() !== key; n++) { press(KEY.down); await sleep(250); }
    if (at() === key) return null;
    await plainPicture();
    return 'the row "' + key + '" was not reached';
  }
  async function ttxOpened(P, name, ms) {
    var why = await chanRowByKeys('ttx');
    if (why) { P.stretches.push({ name: name, skipped: why }); return; }
    await sleep(1000);
    var r = await ttxStretch(P, name, ms, { reads: true, begin: function () { return measureStep(KEY.ok, function () { return st().overlay; }); } });
    r.opened = r.overlay === 'ttx';
    if (st().overlay === 'ttx') { r.closeKey = await measureStep(KEY.back, function () { return st().overlay; }); r.closed = st().overlay !== 'ttx'; }
    await plainPicture();
    await sleep(T(5000));
  }
  // The rest of a tune's own work (the tables of the multiplex) must not fall into a stretch.
  async function ttxSettle() { await plainPicture(); await sleep((S.lastTuneAt || 0) + 20000 * Math.max(SCALE, 0.2) - Date.now()); }
  async function ttxSubtitles(P) {
    var why = await chanRowByKeys('subs');
    if (why) { P.stretches.push({ name: 'subtitles', skipped: why }); return; }
    // those that have carried text come first: ► from "Aus" is the first of them, and the DVB
    // subtitles of a channel are passed over (this stretch is about teletext)
    var chosen = null, page = null, n = 0;
    do {
      chosen = await measureStep(KEY.right, function () { return st().opts.subs; });
      var tr = st().tracks;
      page = tr && tr.subs ? tr.subs[st().opts.subs - 1] || null : null;
    } while (page && page.kind === 'dvb' && ++n < tr.subs.length);
    await sleep(300);
    await plainPicture();
    var r = await ttxStretch(P, 'subtitles', TTX_SUBS_MS, { reads: true });
    r.key = chosen;
    r.page = page ? JSON.parse(JSON.stringify(page)) : null;
    if (!(await chanRowByKeys('subs'))) for (; n >= 0; n--) { press(KEY.left); await sleep(300); }
    r.offAgain = st().opts.subs === 0;
    await plainPicture();
    await sleep(T(5000));
  }
  async function partTeletext(P) {
    P.stretches = [];
    P.changes = [];
    if (st().tuned !== picked.home.id) P.changes.push(await change(picked.home, 'zapTo'));
    P.channel = brief(picked.home);
    var has = await waitFor(function () { return st().phase === 'playing' && st().tracks && st().tracks.channelId === picked.home.id && st().tracks.teletext ? true : null; }, 15000, 200);
    if (!has) { P.skipped = 'no teletext on ' + picked.home.name + ' (' + st().phase + ')'; return; }
    var stop = watchBox(T(5000));
    try {
      await ttxSettle();
      await ttxStretch(P, 'closed', TTX_MS);
      await ttxOpened(P, 'first opening', TTX_MS);
      await ttxStretch(P, 'closed', TTX_MS);
      await ttxOpened(P, 'opened again', TTX_MS / 3);
      await ttxOpened(P, 'opened again', TTX_MS / 3);
      await ttxOpened(P, 'left open', TTX_OPEN_MS);
      await ttxStretch(P, 'closed', TTX_MS);
      await ttxSubtitles(P);
      // away and back: a new tune, so that the reader starts without a page
      var away = picked.other.filter(function (c) { return c.id !== picked.home.id; })[0];
      if (away) {
        P.changes.push(await change(away, 'zapTo'));
        await dwell();
        P.changes.push(await change(picked.home, 'zapTo'));
        if (P.changes[P.changes.length - 1].result !== 'playing') { P.note = 'the channel did not come back: no stretches after the change'; return; }
      } else P.note = 'one multiplex only: the reader alone had the pages of the stretches before';
      await ttxSettle();
      await ttxStretch(P, 'closed', TTX_MS);
      try {
        await ttxStretch(P, 'reading only', TTX_MS, { reads: true, begin: function () { eng.send('teletext', { on: true, page: '100' }); return null; } });
      } finally { try { eng.send('teletext', { on: false }); } catch (e) { /* ignore */ } }
      await sleep(T(5000));
      await ttxStretch(P, 'closed', TTX_MS);
    } finally { stop(); }
  }

  // ---- the report and the ends

  function buildReport(reason) {
    var R = {
      kind: 'fritizen-q1', version: 1, ok: false, finished: true, finishReason: reason, ended: run.ended, error: null,
      build: root.FTV_BUILD || null, runTag: S.runTag, runId: S.runId, startedAt: new Date(S.startedAtMs).toISOString(), finishedAt: new Date().toISOString(), wallMs: Date.now() - S.startedAtMs,
      ua: root.navigator.userAgent, timeScale: SCALE, config: {}, rules: { tuneGapMs: GAP_MS, settleMs: SETTLE_MS, noAnswerMs: NO_ANSWER_MS, dwellMs: DWELL_MS, soakMs: SOAK_MS, sampleMs: SAMPLE_MS, changeMs: CHANGE_MS, limitMs: LIMIT_MS, idleMs: IDLE_MS, churnMs: CHURN_MS, churnChangeMs: CHURN_CHANGE_MS, procMs: PROC_MS, retryMs: RETRY_MS, retryMaxMs: RETRY_MAX_MS },
      loads: S.loads, starts: S.starts, done: S.done, parts: S.parts, interrupted: S.interrupted, relaunches: S.relaunches, channels: S.channels || null, settings: S.settings || null,
      errors: S.errors.concat(pageErrors.map(function (e) { return [Math.max(0, S.loads.length - 1)].concat(e); })), realKeys: S.realKeys, visibility: visibility, screen: screenLog,
      serviceLooks: serviceLooks, longTaskSupport: startup.longTaskSupport,
      // the processes of the snapshots, what the sandbox let the service read, what the readings
      // took, and the saved state: its size (characters; the browser takes 2 bytes for one) and failures
      procs: S.procs || [], readable: S.readable || null, readings: S.readings || null, state: S.saving || null
    };
    Object.keys(C).forEach(function (k) { if (k !== 'report') R.config[k] = C[k]; });
    try {
      var snap = eng.real.snapshot();
      R.engine = { options: eng.real.options(), createdAt: snap.createdAt, service: snap.service, worker: snap.worker, list: snap.list,
        history: snap.history.map(function (h) { return { gen: h.gen, name: h.name, error: h.error, prepRetries: h.prepRetries, stopReason: h.stopReason, firstFrame: h.firstFrame }; }),
        log: eng.real.log().slice(-200) };
    } catch (e) { R.engine = { error: errText(e) }; }
    if (rtsp) {
      var by = {};
      rtsp.reqs.forEach(function (r) { if (r.before) return; var b = by[r.method] = by[r.method] || { n: 0, answered: 0, rttMax: 0 }; b.n += 1; if (r.code !== null) { b.answered += 1; if (r.rttMs > b.rttMax) b.rttMax = r.rttMs; } });
      var su = rtsp.of('SETUP').map(function (r) { return r.t; });
      var gaps = su.slice(1).map(function (t, i) { return t - su[i]; });
      R.rtsp = { thisLoad: by, polls: rtsp.polls, failed: rtsp.failed, overflows: rtsp.overflows, setupGapMinMs: gaps.length ? Math.min.apply(null, gaps) : null,
        unanswered: rtsp.reqs.filter(function (r) { return !r.before && !r.lost && r.code === null; }).map(function (r) { return [r.t - S.startedAtMs, r.method]; }),
        events: rtsp.events.slice(-60).map(function (e) { return [e[0] - S.startedAtMs, e[1]]; }) };
    }
    R.targets = Q.targets(R);
    R.error = reason === 'all parts' ? null : 'the run ended early: ' + reason + (run.ended && run.ended.detail ? ' (' + (typeof run.ended.detail === 'string' ? run.ended.detail : JSON.stringify(run.ended.detail)) + ')' : '');
    R.ok = !R.error;
    return R;
  }
  async function sendReport(R) {
    var code = 0;
    R.reportPosts = [];
    for (var i = 1; i <= 3 && code !== 200; i++) {
      code = await post('/report', R);
      R.reportPosts.push([Date.now() - S.startedAtMs, code]);
      if (code !== 200 && i < 3) await sleepPlain(3000);
    }
    return code;
  }
  async function finish(reason) {
    run.phase = 'ending';
    var box = reason === 'box';
    line(box ? 'Fritizen-Messung wird beendet: Die FRITZ!Box antwortet nicht. Bitte etwa eine Minute warten.' : 'Fritizen-Messung wird beendet …', true);
    quiet();
    var extra = {};
    if (box) {
      var u = rtsp ? rtsp.unanswered(NO_ANSWER_MS) : null;
      extra.box = { reason: run.ended.detail, firstUnanswered: u ? { t: u.t - S.startedAtMs, method: u.method, uri: u.uri } : null, sentStopAt: Date.now() - S.startedAtMs };
      var w0 = Date.now();
      await sleepPlain(BOX_WAIT_MS);
      extra.box.waitedMs = Date.now() - w0;
    } else await sleepPlain(1500);
    var stq = null;
    try { stq = await svcGet('/status', 4000); if (rtsp) await rtsp.poll(2500); } catch (e) { stq = null; }
    S.finished = true;
    S.finishReason = reason;
    save();
    var R = buildReport(reason);
    Object.keys(extra).forEach(function (k) { R[k] = extra[k]; });
    var j = stq && stq.json ? stq.json : null;
    R.service = j ? { state: j.state, uptimeMs: j.uptimeMs, lastTeardown: j.lastTeardown, lastError: j.lastError, memory: j.memory, internalErrors: j.internalErrors, tune: j.tune ? { id: j.tune.id, session: j.tune.session ? { state: j.tune.session.state } : null } : null } : { error: stq ? stq.error || ('HTTP ' + stq.status) : 'no answer' };
    run.phase = 'reporting';
    var code = await sendReport(R);
    run.phase = 'done';
    var said = box ? 'Fritizen-Messung beendet: Die FRITZ!Box hat nicht geantwortet.' : reason === 'all parts' ? 'Fritizen-Messung beendet – vielen Dank!' : 'Fritizen-Messung beendet.';
    line(said + ' ' + (code === 200 ? 'Der Bericht ist beim PC angekommen.' : 'Der Bericht kam beim PC nicht an.') + ' OK oder Zurück schließt die App; nach zwei Minuten schließt sie sich selbst.', true);
    run.closing = true;
    await progress('Fertig (' + reason + '), Bericht ' + code, { targets: R.targets });
    setTimeout(function () { if (run.closing) { run.closing = false; exitApp('von selbst'); } }, C.closeMs || 120000);
  }

  // ---- the run

  var PARTS = { stations: partStations, keys: partKeys, list: partList, logos: partLogos, programmes: partProgrammes, kept: partKept, find: partFind, teletext: partTeletext, home: partHome, zap: partZap, idle: partIdle, soak: partSoak, rest: partIdle, churn: partChurn, after: partAfter };

  async function main() {
    await waitFor(function () { return app && eng && eng.real ? true : null; }, 20000, 50);
    if (!app || !eng || !eng.real) { S.errors.push([S.loads.length, now(), 'no app with the real engine on this page']); end('failure', 'no app with the real engine'); check(); }
    var load = { i: S.loads.length, at: new Date().toISOString(), nav: NAV, kind: S.expect ? S.expect.kind : S.loads.length ? 'unplanned' : 'install', askedAtMs: S.expect ? S.expect.askedAtMs : null, mode: mode };
    S.expect = null;
    S.loads.push(load);
    save();
    setTimeout(function () { end('limit', 'time limit ' + LIMIT_MS + ' ms'); }, Math.max(0, LIMIT_MS - (Date.now() - S.startedAtMs)));
    run.phase = 'running';
    showRunning();
    setInterval(function () { if (run.phase === 'running' && run.part !== 'keys' && run.part !== 'list' && run.part !== 'logos' && run.part !== 'programmes') showRunning(); alive(); }, 30000);
    progress(load.i === 0 ? 'Q1 gestartet' : 'Q1 geht weiter (Start ' + (load.i + 1) + ', ' + load.kind + ')', { build: root.FTV_BUILD || null, ua: root.navigator.userAgent, load: load, done: S.done, queue: S.queue });

    var start = await measureStart(load);
    // the service probe must be the service's entry: without it there is no memory figure. A
    // service of the package installed before may still be running: it is ended once, the
    // next start brings this package's
    var pr = await probeGet('/probe', 4000);
    start.probe = pr.ok ? { pid: pr.json.pid, uptimeS: Math.round(pr.json.uptimeS) } : { error: pr.error };
    if (!pr.ok && !S.probeFixed) { S.probeFixed = true; S.queue.unshift('cold'); start.probe.fix = 'one more cold start'; }
    S.starts.push(start);
    save();
    if (!(await openLog())) { end('failure', 'dev/e3/common.js did not load: no look at the service\'s log'); check(); }
    await progress('Start ' + (load.i + 1) + ' (' + start.kind + (start.kind !== start.asked ? ', verlangt ' + start.asked : '') + '): ' + (start.playingMs !== null ? 'Bild nach ' + Math.round(start.playingMs) + ' ms' : start.result) + ' (Senderliste ' + (start.channelsMs === null ? '-' : Math.round(start.channelsMs)) + ' ms, Umschaltzeit ' + start.zapMs + ' ms)', { start: start });
    if (!(await boxCheck())) check();
    if (start.result !== 'playing' && !Object.keys(st().channels).length) { end('failure', 'no channel list: ' + JSON.stringify(start.error)); check(); }
    if (S.queue.length) {
      await sleep(T(5000));
      check();
      await restart(S.queue.shift());
      return;
    }
    S.channels = pickChannels();
    if (!picked.home) { end('failure', 'no channel to measure with'); check(); }
    if (load.kind !== 'unplanned' || !S.channelsSaid) { S.channelsSaid = true; progress('Sender: ' + picked.other.map(function (c) { return c.name; }).join(', ') + '; gleicher Multiplex: ' + picked.same.map(function (l) { return l.map(function (c) { return c.name; }).join(' / '); }).join('; ') + '; Radio: ' + (picked.radio ? picked.radio.name : '-'), S.channels); }
    var order = ['stations', 'keys', 'list', 'logos', 'programmes', 'kept', 'find', 'teletext', 'home', 'zap', 'idle', 'soak', 'rest', 'churn', 'after'];
    S.settings = st().set;
    for (var i = 0; i < order.length; i++) {
      var id = order[i];
      if (S.done.indexOf(id) >= 0) continue;
      if (Array.isArray(C.parts) && C.parts.indexOf(id) < 0) continue;
      if (ONLY_NAMED[id] && !named(id)) continue;       // not one of the measurements of the targets
      if (id === 'kept' && !S.keptRestarted) {
        // the start with what the parts before have kept
        S.keptRestarted = true;
        await sleep(T(3000));
        await restart('cold');
        return;
      }
      if (id === 'soak' && !S.soakRestarted && C.soakRestart !== false) {
        // the long run in a fresh page process; on one channel: the page then starts on it
        if (SOAK_STILL && picked.home && st().tuned !== picked.home.id) { await change(picked.home, 'zapTo'); await dwell(); }
        S.soakRestarted = true;
        await sleep(T(3000));
        await restart('warm');
        return;
      }
      run.part = id;
      showRunning();
      // a part cut by a new page load starts again; the long run and the part `after` go on
      var goesOn = (id === 'soak' || id === 'after') && !!S.parts[id];
      var P = goesOn ? S.parts[id] : (S.parts[id] = { id: id, startedAt: new Date().toISOString(), load: load.i, ok: false, error: null });
      P.error = null;
      await progress('Teil ' + id + ' (' + PART_NAMES[id] + ') ' + (goesOn ? 'geht weiter' : 'beginnt'));
      // every part starts with a channel playing
      if (st().phase !== 'playing') {
        var w = await waitFor(function () { return st().phase === 'playing' ? true : null; }, 6000, 100);
        if (!w) {
          var c0 = await change(picked.home, 'zapTo');
          // the part begins all the same; those that watch the stream go on trying
          if (c0.result !== 'playing') { P.startedWithout = { result: c0.result, error: c0.error || null }; progress('Teil ' + id + ' beginnt ohne Bild: ' + picked.home.name + ' ' + (c0.error ? c0.error.code : c0.result), { startedWithout: P.startedWithout }); }
          await dwell();
        }
      }
      try {
        if ((await PARTS[id](P)) === RESTARTED) return;      // the part goes on in the next page load
        P.ok = !P.skipped;
      } catch (e) {
        if (e === ENDED) { P.error = 'ended: ' + run.ended.reason; save(); throw e; }
        P.error = errText(e) + ' ' + String(e && e.stack || '').slice(0, 400);
        S.errors.push([load.i, now(), 'part ' + id + ': ' + P.error]);
      }
      P.endedAt = new Date().toISOString();
      S.done.push(id);
      save();
      await progress('Teil ' + id + ' fertig' + (P.ok ? '' : P.skipped ? ' (übersprungen: ' + P.skipped + ')' : ' mit Fehler: ' + P.error), { part: id, result: id === 'soak' ? { summary: P.summary, changes: P.changes, uses: P.uses, events: P.events, errors: P.errors, messages: P.messages, retries: P.retries, away: P.away, noStreamMs: P.noStreamMs, startedWithout: P.startedWithout, processes: P.processes, keeps: P.keeps, still: P.still, rotation: P.rotation, ends: P.ends } : P });
    }
    run.part = null;
    await finish('all parts');
  }

  function startRun() {
    main().catch(function (e) {
      if (e !== ENDED) {
        S.errors.push([S.loads.length - 1, now(), 'run: ' + errText(e) + ' ' + String(e && e.stack || '').slice(0, 600)]);
        if (!run.ended) end('failure', errText(e));
      }
      var why = run.ended ? run.ended.reason : 'failure';
      if (why === 'hidden') { run.phase = 'interrupted'; line('Fritizen-Messung unterbrochen. Sie geht weiter, sobald Fritizen wieder zu sehen ist.', true); progress('unterbrochen (App verborgen) in Teil ' + run.part); return; }
      finish(why).catch(function (x) { pageErrors.push([now(), 'end: ' + errText(x)]); });
    });
  }

  if (mode === 'stale' && S) {
    // too long a break: no new run, the package is the normal app from now on. What there is
    // goes to the receiver once (if one listens)
    root.addEventListener('load', function () {
      setTimeout(function () {
        S.finished = true; S.finishReason = 'stale';
        save();
        try {
          eng = root.FTV.app.engine;
          run.ended = { reason: 'stale', detail: 'not shown again within ' + RESUME_MS / 60000 + ' minutes', at: Date.now() - S.startedAtMs, part: null };
          post('/report', buildReport('stale'));
        } catch (e) { /* ignore */ }
      }, 3000);
    });
  } else if (active) {
    if (doc.readyState === 'complete') setTimeout(startRun, 100);
    else root.addEventListener('load', function () { setTimeout(startRun, 100); });
  }
  startup.driverEnd = now();
})(typeof self !== 'undefined' ? self : this);
