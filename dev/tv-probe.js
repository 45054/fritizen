// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen TV probe (work packages U6, U7). Dev only: tools/wgt-probe.sh injects this file into a
// copy of index.html (build/fritizen-probe.wgt); the normal package never contains it.
//
// Runs inside the real app (mock engine) and POSTs ONE JSON report (Content-Type text/plain, so
// no CORS preflight) to the receiver (tools/recv-report.py), then ends the app. All times are ms
// since the navigation start (performance.now()). Measures:
//   - startup: navigation timing, the end of every app script (marks injected by wgt-probe.sh),
//     FTV.boot (start, end: renderer init and first render) and FTV.platform.init inside it
//     (`platformInit`: key registration), the first frame after boot and when
//     its main-thread work ended, channel list, first `playing`, fonts (loading events,
//     fonts.ready), paint timing, resource timing, long tasks before `playing`;
//   - platform: user agent, viewport, tizen/webapis, remote keys, what js/platform.js did for the
//     screensaver and for exit; fonts (Inter, JetBrains Mono); FTV.loadCore (wasm, at the end);
//   - key series with synthetic keydown/keyup events carrying the real Tizen key code through
//     `document` (keys.js and the store are exercised):
//       listDown  50 x cursor down in the channel list, every 300 ms
//       guideDown 30 x cursor down in the guide, every 300 ms
//       zap      500 x channel up (infobar update and tune), every 360 ms (just above the 350 ms
//                zap window, so every step tunes at once), with a 1.4 s pause every 100 steps in
//                which the tune completes and memory is sampled. Summaries for all steps and for
//                the first and the last 50 (slow-down check).
//     Per step: h = duration of the synchronous key handling (dispatchEvent returning; with the
//     renderers running in the key handler this includes them), f1 = time to the first animation
//     frame callback after the key (renderers coalesced into the frame run before it), r1 = time
//     at which the main thread was free again after that frame (a message posted from the f1
//     callback; it runs after style, layout, paint and commit of the frame), f2 = time to the
//     callback of the following frame (by then the first frame has been produced), ft = frame
//     time stamp of f1, work = r1 - max(ft, h) = estimated main-thread time of the frame task,
//     busy = h + work = main-thread time spent on the key; `over16` counts steps where the key
//     handling or the frame task took longer than 16 ms;
//   - memory: performance.memory (Chromium 85 rounds it to coarse buckets), element and text
//     node counts, tizen.systeminfo.getAvailableMemory()/getTotalMemory() when allowed;
//   - every uncaught error, failed resource load and console.error seen during the run.
// The whole run is limited to about 4 minutes (limitMs); whatever exists then is reported.
//
// Configuration: window.FTV_PROBE = { report, limitMs, label, zapSteps, zapGapMs, listSteps,
// guideSteps, uiGapMs } (one line injected by tools/wgt-probe.sh). For desktop tests the query
// parameters probeReport, probeLimit, probeLabel, probeSteps (zap steps), probeGap (zap gap),
// probeListSteps, probeGuideSteps and probeUiGap override it. ES2017, classic script.
(function (root) {
  'use strict';
  var cfg = root.FTV_PROBE || {};
  var query = {};
  try {
    var params = new URLSearchParams(root.location.search);
    ['probeReport', 'probeSteps', 'probeGap', 'probeLimit', 'probeLabel', 'probeListSteps', 'probeGuideSteps', 'probeUiGap'].forEach(function (k) {
      if (params.has(k)) query[k] = params.get(k);
    });
  } catch (e) { /* no query */ }
  function num(q, c, d) { var v = Number(q !== undefined ? q : c); return isFinite(v) && v > 0 ? v : d; }

  var REPORT_URL = query.probeReport || cfg.report || '';    // set by tools/wgt-probe.sh; no default
  var LIMIT_MS = num(query.probeLimit, cfg.limitMs, 240000);
  var LABEL = query.probeLabel || cfg.label || '';
  var ZAP_STEPS = num(query.probeSteps, cfg.zapSteps, 500);
  var ZAP_GAP = num(query.probeGap, cfg.zapGapMs, 360);
  var LIST_STEPS = num(query.probeListSteps, cfg.listSteps, 50);
  var GUIDE_STEPS = num(query.probeGuideSteps, cfg.guideSteps, 30);
  var UI_GAP = num(query.probeUiGap, cfg.uiGapMs, 300);
  var ZAP_PAUSE_EVERY = 100;
  var ZAP_PAUSE_MS = 1400;     // longer than the mock's slowest tune (1260 ms)
  var APP_ID = 'Fritizen01.Fritizen';
  var KEY = { chUp: 427, down: 40, list: 10073, guide: 458, back: 10009 };

  var T0 = performance.now();
  var R = {
    app: APP_ID, variant: 'probe', probeVersion: 2, label: LABEL, result: null, startedAt: new Date().toISOString(), durationMs: null,
    config: { report: REPORT_URL, limitMs: LIMIT_MS, zapSteps: ZAP_STEPS, zapGapMs: ZAP_GAP, listSteps: LIST_STEPS, guideSteps: GUIDE_STEPS, uiGapMs: UI_GAP, zapPauseEvery: ZAP_PAUSE_EVERY, zapPauseMs: ZAP_PAUSE_MS },
    timeBase: 'ms since navigation start', probeStart: r1(T0),
    stages: [], errors: [], resourceErrors: [], consoleErrors: [], visibility: [], realKeys: [], longTasks: [],
    startup: { scripts: [], fontEvents: [] }, memory: [], series: {}
  };
  var finished = false;
  var aborted = false;

  // ---- helpers ----

  function r1(x) { return Math.round(x * 10) / 10; }
  function now() { return r1(performance.now()); }
  function stage(name) { R.stages.push({ at: now(), name: name }); setStatus(name); }
  function errText(e) {
    if (e && typeof e === 'object') {
      return (e.name || 'Error') + ': ' + (e.message || '') + (e.code ? ' [' + e.code + ']' : '') + (e.detail ? ' (' + e.detail + ')' : '');
    }
    return String(e);
  }
  function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, Math.max(0, ms)); }); }
  function withTimeout(promise, ms, what) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('timeout after ' + ms + ' ms: ' + what)); }, ms);
      promise.then(function (v) { clearTimeout(timer); resolve(v); }, function (e) { clearTimeout(timer); reject(e); });
    });
  }
  function waitFor(fn, ms, what) {
    var t = performance.now();
    return new Promise(function (resolve, reject) {
      (function poll() {
        var v;
        try { v = fn(); } catch (e) { v = false; }
        if (v) return resolve(v);
        if (aborted) return reject(new Error('aborted while waiting for ' + what));
        if (performance.now() - t > ms) return reject(new Error('timeout after ' + ms + ' ms: ' + what));
        setTimeout(poll, 50);
      })();
    });
  }

  function stats(values) {
    var a = values.filter(function (v) { return typeof v === 'number'; }).sort(function (x, y) { return x - y; });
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

  // Runs fn in a task after the current one (and after the rendering of a frame when called
  // from an animation frame callback).
  var afterQueue = [];
  var channel = null;
  try {
    channel = new root.MessageChannel();
    channel.port1.onmessage = function () { var fn = afterQueue.shift(); if (fn) fn(); };
  } catch (e) { channel = null; }
  function afterTask(fn) {
    if (channel) { afterQueue.push(fn); channel.port2.postMessage(0); } else setTimeout(fn, 0);
  }

  // ---- status text on the screen (changed between the measurements only) ----

  var statusEl = null;
  function setStatus(text) {
    try {
      if (!statusEl && root.document && root.document.body) {
        statusEl = root.document.createElement('div');
        statusEl.style.cssText = 'position:fixed;right:24px;bottom:16px;max-width:1000px;padding:8px 14px;' +
          'background:rgba(0,0,0,.75);color:#fff;font:22px monospace;z-index:99999;pointer-events:none;white-space:pre-wrap';
        root.document.body.appendChild(statusEl);
      }
      if (statusEl) statusEl.textContent = 'Fritizen Probe' + (LABEL ? ' [' + LABEL + ']' : '') + '  ' + text;
    } catch (e) { /* ignore */ }
  }

  // ---- collectors that must exist before the app boots ----

  root.addEventListener('error', function (e) {
    var t = e.target;
    if (t && t !== root && (t.src || t.href)) {
      R.resourceErrors.push({ at: now(), tag: t.tagName, url: String(t.src || t.href).slice(0, 160) });
    } else if (R.errors.length < 40) {
      R.errors.push({ at: now(), kind: 'error', message: String(e.message), source: String(e.filename || '').slice(-60), line: e.lineno, col: e.colno });
    }
  }, true);
  root.addEventListener('unhandledrejection', function (e) {
    if (R.errors.length < 40) R.errors.push({ at: now(), kind: 'unhandledrejection', message: errText(e.reason) });
  });
  if (root.console && root.console.error) {
    var origError = root.console.error;
    root.console.error = function () {
      if (R.consoleErrors.length < 40) {
        R.consoleErrors.push({ at: now(), text: Array.prototype.map.call(arguments, function (a) { return a && a.message ? errText(a) : String(a); }).join(' ').slice(0, 300) });
      }
      return origError.apply(this, arguments);
    };
  }
  if (root.document) {
    root.document.addEventListener('visibilitychange', function () {
      R.visibility.push({ at: now(), hidden: root.document.hidden });
    });
    // keys really pressed on the remote while the probe runs (not part of the measurement)
    root.document.addEventListener('keydown', function (e) {
      if (e.isTrusted && R.realKeys.length < 40) R.realKeys.push({ at: now(), key: e.key, keyCode: e.keyCode });
    }, true);
    root.document.addEventListener('DOMContentLoaded', function () { R.startup.domContentLoaded = now(); });
    var fonts = root.document.fonts;
    if (fonts && fonts.addEventListener) {
      ['loading', 'loadingdone', 'loadingerror'].forEach(function (type) {
        fonts.addEventListener(type, function (e) {
          if (R.startup.fontEvents.length >= 20) return;
          var faces = (e.fontfaces || []).map(function (f) { return f.family + ' ' + f.weight; });
          R.startup.fontEvents.push({ at: now(), type: type, faces: faces });
        });
      });
    }
  }
  try {
    new PerformanceObserver(function (list) {
      list.getEntries().forEach(function (en) {
        if (R.longTasks.length < 300) R.longTasks.push({ start: r1(en.startTime), duration: r1(en.duration) });
      });
    }).observe({ entryTypes: ['longtask'] });
    R.longTaskSupport = true;
  } catch (e) { R.longTaskSupport = false; }

  // ---- startup: script marks (injected by wgt-probe.sh after every <script src>) and boot ----

  function appState() { return root.FTV && root.FTV.app ? root.FTV.app.store.getState() : null; }

  function watchBoot() {
    var FTV = root.FTV;
    if (!FTV || typeof FTV.boot !== 'function' || FTV.boot.__probe) return;
    var orig = FTV.boot;
    var wrapped = function () {
      var t = now();
      var app = orig.apply(this, arguments);
      var S = R.startup;
      if (!S.boot) {
        S.boot = { start: t, end: now() };
        root.requestAnimationFrame(function () {
          S.firstFrame = now();
          afterTask(function () { S.firstFrameDone = now(); });
        });
        try {
          var check = function (s) {
            if (!S.channels && s.channels && Object.keys(s.channels).length) S.channels = now();
            if (!S.firstTune && s.phase === 'tuning') S.firstTune = now();
            if (!S.firstPlaying && s.phase === 'playing') {
              S.firstPlaying = now();
              root.requestAnimationFrame(function () { S.firstPlayingFrame = now(); });
            }
          };
          check(app.store.getState());
          app.store.subscribe(check);
        } catch (e) { S.watchError = errText(e); }
      }
      return app;
    };
    wrapped.__probe = true;
    FTV.boot = wrapped;
  }

  // FTV.platform.init (remote key registration, the first thing FTV.boot does) on its own: on
  // the TV boot took 100-120 ms against about 20 ms on the PC at 6x (U7, docs/samsung-tizen.md §1).
  function watchPlatformInit() {
    var P = root.FTV && root.FTV.platform;
    if (!P || typeof P.init !== 'function' || P.init.__probe) return;
    var orig = P.init;
    var wrapped = function () {
      var t = now();
      var out = orig.apply(this, arguments);
      if (!R.startup.platformInit) R.startup.platformInit = { start: t, end: now() };
      return out;
    };
    wrapped.__probe = true;
    P.init = wrapped;
  }

  root.FTV_PROBE_MARK = function (name) {
    R.startup.scripts.push({ name: name, end: now() });
    if (/platform\.js$/.test(name)) watchPlatformInit();
    if (/main\.js$/.test(name)) watchBoot();
  };

  function collectStartup() {
    var S = R.startup;
    try {
      var t = performance.timing, n0 = t.navigationStart;
      var nav = {};
      ['fetchStart', 'responseEnd', 'domLoading', 'domInteractive', 'domContentLoadedEventStart', 'domContentLoadedEventEnd',
        'domComplete', 'loadEventStart', 'loadEventEnd'].forEach(function (k) { if (t[k]) nav[k] = t[k] - n0; });
      S.nav = nav;
    } catch (e) { S.navError = errText(e); }
    try {
      S.paint = performance.getEntriesByType('paint').map(function (p) { return { name: p.name, at: r1(p.startTime) }; });
      S.resources = performance.getEntriesByType('resource').slice(0, 60).map(function (r) {
        return { name: String(r.name).split('/').slice(-2).join('/').slice(0, 60), start: r1(r.startTime), end: r1(r.responseEnd), type: r.initiatorType };
      });
    } catch (e) { S.entriesError = errText(e); }
    S.longTasksBeforePlaying = R.longTasks.filter(function (l) { return !S.firstPlaying || l.start < S.firstPlaying; });
  }

  // ---- platform, fonts, core ----

  function collectStatic() {
    var nav = root.navigator;
    R.ua = nav.userAgent;
    R.href = String(root.location.href).slice(0, 120);
    R.viewport = { iw: root.innerWidth, ih: root.innerHeight, dpr: root.devicePixelRatio, sw: root.screen && root.screen.width, sh: root.screen && root.screen.height };
    R.globals = {
      tizen: typeof root.tizen,
      webapis: typeof root.webapis,
      appcommon: typeof (root.webapis && root.webapis.appcommon),
      tvinputdevice: typeof (root.tizen && root.tizen.tvinputdevice),
      systeminfo: typeof (root.tizen && root.tizen.systeminfo),
      FTV: typeof root.FTV, FTVplatform: typeof (root.FTV && root.FTV.platform), loadCore: typeof (root.FTV && root.FTV.loadCore),
      WebAssembly: typeof root.WebAssembly, PerformanceObserver: typeof root.PerformanceObserver, MessageChannel: typeof root.MessageChannel,
      appFlush: typeof (root.FTV && root.FTV.app && root.FTV.app.flush)
    };
    if (root.FTV && root.FTV.platform) R.platform = root.FTV.platform.report();
  }

  function textWidth(family, text) {
    var s = root.document.createElement('span');
    s.style.cssText = 'position:absolute;left:0;top:-400px;font-size:72px;white-space:nowrap;font-family:' + family;
    s.textContent = text;
    root.document.body.appendChild(s);
    var w = s.getBoundingClientRect().width;
    root.document.body.removeChild(s);
    return r1(w);
  }

  function listFaces() {
    var faces = [];
    root.document.fonts.forEach(function (f) { faces.push({ family: f.family, weight: f.weight, style: f.style, status: f.status }); });
    return faces;
  }

  async function probeFonts() {
    var out = {};
    if (!root.document.fonts) { out.error = 'no document.fonts'; return out; }
    out.facesBefore = listFaces();
    await withTimeout(root.document.fonts.ready, 8000, 'document.fonts.ready');
    out.readyAt = now();
    out.statusAfterReady = root.document.fonts.status;
    var loaded = {};
    try { loaded.inter = (await withTimeout(root.document.fonts.load('400 24px Inter'), 8000, 'load Inter')).length; } catch (e) { loaded.inter = errText(e); }
    try { loaded.mono = (await withTimeout(root.document.fonts.load('500 24px "JetBrains Mono"'), 8000, 'load JetBrains Mono')).length; } catch (e) { loaded.mono = errText(e); }
    out.loadResult = loaded;
    out.check = { inter: root.document.fonts.check('400 24px Inter'), mono: root.document.fonts.check('500 24px "JetBrains Mono"') };
    out.faces = listFaces();
    var sample = 'Hamburgefonstiv 0123456789';
    var serif = textWidth('serif', sample);
    out.rendered = {
      fallback: serif,
      inter: textWidth('Inter, serif', sample), interDiffers: textWidth('Inter, serif', sample) !== serif,
      mono: textWidth('"JetBrains Mono", serif', sample), monoDiffers: textWidth('"JetBrains Mono", serif', sample) !== serif
    };
    out.interLoaded = !!(out.check.inter && out.faces.some(function (f) { return /Inter/.test(f.family) && f.status === 'loaded'; }));
    out.monoLoaded = !!(out.check.mono && out.faces.some(function (f) { return /JetBrains/.test(f.family) && f.status === 'loaded'; }));
    return out;
  }

  // Made-up entries in the shape of the box's lists (docs/fritzbox.md §1).
  function sampleM3u() {
    function url(freq, pids) {
      return 'rtsp://192.0.2.10:554/?avm=1&freq=' + freq + '&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=0,16,17,18,20,' + pids;
    }
    return '#EXTM3U\n' +
      '#EXTINF:0,Probe Eins HD\n#EXTVLCOPT:network-caching=1000\n' + url(314, '5100,5101,5102') + '\n' +
      '#EXTINF:0,Probe Zwei HD\n#EXTVLCOPT:network-caching=1000\n' + url(314, '5200,5201') + '\n' +
      '#EXTINF:0,Probe Drei\n#EXTVLCOPT:network-caching=1000\n' + url(466, '3000,3001') + '\n' +
      '#EXTINF:0,Probe Viertel\n#EXTVLCOPT:network-caching=1000\n' + url(610, '7000,7001') + '\n';
  }

  async function probeCore() {
    var out = { url: 'wasm/channel_core.wasm' };
    if (!root.FTV || typeof root.FTV.loadCore !== 'function') { out.error = 'FTV.loadCore missing'; return out; }
    var t = performance.now();
    try {
      var core = await withTimeout(root.FTV.loadCore(out.url), 20000, 'loadCore');
      out.loadMs = r1(performance.now() - t);
      var t1 = performance.now();
      var channels = core.parseM3u(sampleM3u());
      out.parseMs = r1(performance.now() - t1);
      out.channelCount = channels.length;
      out.firstChannel = channels[0] || null;
      out.ok = channels.length === 4;
      try {
        var t2 = performance.now();
        var built = core.buildChannels({ tv: sampleM3u() }, { separate: false, radio: false }, Date.now());
        out.buildMs = r1(performance.now() - t2);
        out.build = { channels: built.channels.length, muxes: built.muxes.length, firstId: built.channels[0] && built.channels[0].id, firstNum: built.channels[0] && built.channels[0].num };
      } catch (e) { out.buildError = errText(e); }
    } catch (e) {
      out.ok = false;
      out.error = errText(e);
      out.errorName = e && e.name;
      out.errorCode = e && e.code;
      if (e && e.stack) out.stack = String(e.stack).split('\n').slice(0, 4).join(' | ').slice(0, 400);
    }
    return out;
  }

  // ---- memory ----

  var sysMemError = null;
  function memSample(step) {
    var m = { at: now(), step: step };
    var pm = root.performance && root.performance.memory;
    if (pm) { m.used = pm.usedJSHeapSize; m.total = pm.totalJSHeapSize; m.limit = pm.jsHeapSizeLimit; }
    try {
      m.elements = root.document.getElementsByTagName('*').length;
      var walker = root.document.createTreeWalker(root.document.body, 4 /* NodeFilter.SHOW_TEXT */, null, false);
      var n = 0;
      while (walker.nextNode()) n++;
      m.textNodes = n;
    } catch (e) { m.domError = errText(e); }
    var si = root.tizen && root.tizen.systeminfo;
    if (si && !sysMemError) {
      try {
        var t = performance.now();
        m.sysAvailable = si.getAvailableMemory();
        m.sysTotal = si.getTotalMemory();
        m.sysMs = r1(performance.now() - t);
      } catch (e) { sysMemError = errText(e); }
    }
    if (sysMemError) m.sysError = sysMemError;
    R.memory.push(m);
    return m;
  }

  // ---- key series ----

  async function idleFrames() {
    var times = [];
    await new Promise(function (resolve) {
      var n = 0;
      (function tick(ts) {
        times.push(ts);
        if (++n > 60 || aborted) return resolve();
        root.requestAnimationFrame(tick);
      })(performance.now());
      setTimeout(resolve, 3000);
    });
    var d = [];
    for (var i = 2; i < times.length; i++) d.push(times[i] - times[i - 1]);
    return { intervals: stats(d) };
  }

  function dispatchKey(type, code) {
    var e = new root.KeyboardEvent(type, { key: 'Unidentified', code: '', keyCode: code, which: code, bubbles: true, cancelable: true });
    root.document.dispatchEvent(e);
  }
  function press(code) { dispatchKey('keydown', code); dispatchKey('keyup', code); }

  // One step: dispatch, then h, f1 (+ ft, r1) and f2 as described at the top.
  function measureStep(code, probeFn) {
    return new Promise(function (resolve) {
      var done = false;
      var sample = { h: null, f1: null, ft: null, r1: null, f2: null, effect: false };
      var before = probeFn();
      var t0 = performance.now();
      dispatchKey('keydown', code);
      sample.h = r1(performance.now() - t0);
      sample.effect = probeFn() !== before;
      function finish() {
        if (done) return;
        done = true;
        try { dispatchKey('keyup', code); } catch (e) { /* ignore */ }
        resolve(sample);
      }
      root.requestAnimationFrame(function (ts) {
        sample.f1 = r1(performance.now() - t0);
        sample.ft = r1(ts - t0);
        afterTask(function () { sample.r1 = r1(performance.now() - t0); });
        root.requestAnimationFrame(function () {
          sample.f2 = r1(performance.now() - t0);
          finish();
        });
      });
      setTimeout(finish, 1000);   // no frames (page hidden): keep going
    });
  }

  function work(x) { return x.r1 === null || x.f1 === null ? null : r1(x.r1 - Math.max(x.ft, x.h)); }

  function summary(samples) {
    var pick = function (k) { return stats(samples.map(function (x) { return x[k]; })); };
    var out = {
      steps: samples.length, h: pick('h'), f1: pick('f1'), r1: pick('r1'), f2: pick('f2'), work: stats(samples.map(work)),
      busy: stats(samples.map(function (x) { var w = work(x); return w === null ? null : r1(x.h + w); }))
    };
    out.effective = samples.filter(function (x) { return x.effect; }).length;
    out.over16 = samples.filter(function (x) { var w = work(x); return x.h > 16 || (w !== null && w > 16); }).length;
    out.targetP95Le50 = !!(out.f1 && out.f2 && out.f1.p95 <= 50 && out.f2.p95 <= 50);
    return out;
  }

  // steps at start + i * gap; `pause(i)` may return a promise that runs before step i (the
  // schedule restarts after it); stops early at `deadline` (performance.now()).
  async function runSeries(name, code, steps, gap, probeFn, opts) {
    opts = opts || {};
    var s = R.series[name] = { keyCode: code, steps: steps, gapMs: gap, startedAt: now(), samples: [] };
    var start = performance.now(), base = 0;
    for (var i = 0; i < steps && !aborted; i++) {
      if (opts.deadline && performance.now() > opts.deadline) { s.stoppedEarly = i; break; }
      if (opts.pause) {
        var p = opts.pause(i);
        if (p) { await p; start = performance.now(); base = i; }
      }
      await sleep(start + (i - base) * gap - performance.now());
      s.samples.push(await measureStep(code, probeFn));
      if (opts.each) opts.each(i);
    }
    s.endedAt = now();
    return s;
  }

  function summarize() {
    Object.keys(R.series).forEach(function (name) {
      var s = R.series[name];
      s.all = summary(s.samples);
      if (s.samples.length >= 150) {
        s.first50 = summary(s.samples.slice(0, 50));
        s.last50 = summary(s.samples.slice(-50));
      }
      s.longTasks = R.longTasks.filter(function (t) { return t.start >= s.startedAt - 1 && (s.endedAt === undefined || t.start <= s.endedAt + 1); });
      s.longTaskCount = s.longTasks.length;
      s.longTaskMax = s.longTasks.reduce(function (m, t) { return Math.max(m, t.duration); }, 0);
    });
  }

  async function sequence() {
    var deadline = T0 + LIMIT_MS - 12000;   // the zap series stops here: time for core and report

    stage('Start: warte auf Wiedergabe');
    await waitFor(function () { return root.FTV && root.FTV.app; }, 15000, 'FTV.app');
    await waitFor(function () { var s = appState(); return s && s.phase === 'playing'; }, 20000, 'phase playing');
    await sleep(1500);
    collectStartup();

    stage('Plattformdaten, Schriften');
    collectStatic();
    try { R.fonts = await probeFonts(); } catch (e) { R.fonts = { error: errText(e) }; }
    memSample('start');

    stage('Bildrate');
    R.idleFrames = await idleFrames();
    await sleep(500);

    stage('Messreihe 1: Kanalliste x' + LIST_STEPS);
    press(KEY.list);
    await waitFor(function () { var s = appState(); return s && s.overlay === 'list'; }, 3000, 'channel list open');
    await sleep(800);
    await runSeries('listDown', KEY.down, LIST_STEPS, UI_GAP, function () { var s = appState(); return s && s.listCur; });
    press(KEY.back);
    await sleep(400);

    stage('Messreihe 2: Programmführer x' + GUIDE_STEPS);
    press(KEY.guide);
    await waitFor(function () { var s = appState(); return s && s.overlay === 'epg'; }, 3000, 'guide open');
    await sleep(800);
    await runSeries('guideDown', KEY.down, GUIDE_STEPS, UI_GAP, function () { var s = appState(); return s && s.epgCur; });
    press(KEY.back);
    await sleep(400);
    R.overlaysClosed = !!(appState() && appState().overlay === null);

    stage('Messreihe 3: Umschalten 0/' + ZAP_STEPS);
    await runSeries('zap', KEY.chUp, ZAP_STEPS, ZAP_GAP, function () { var s = appState(); return s && s.cur; }, {
      deadline: deadline,
      pause: function (i) {
        if (i === 0 || i % ZAP_PAUSE_EVERY) return null;
        return sleep(ZAP_PAUSE_MS).then(function () { memSample(i); });
      },
      each: function (i) { if ((i + 1) % 50 === 0) setStatus('Messreihe 3: Umschalten ' + (i + 1) + '/' + ZAP_STEPS); }
    });
    await sleep(ZAP_PAUSE_MS);
    memSample(R.series.zap.samples.length);

    stage('Core (wasm)');
    R.core = await probeCore();
  }

  // ---- report ----

  function send(done) {
    if (!REPORT_URL) { done(false, 'no report URL configured'); return; }
    var x = new root.XMLHttpRequest();
    x.open('POST', REPORT_URL, true);
    x.setRequestHeader('Content-Type', 'text/plain');
    x.timeout = 8000;
    x.onload = function () { done(x.status >= 200 && x.status < 300, 'HTTP ' + x.status); };
    x.onerror = function () { done(false, 'error'); };
    x.ontimeout = function () { done(false, 'timeout'); };
    x.send(JSON.stringify(R));
  }

  function line(name, sum) {
    if (!sum || !sum.f1) return name + ': -';
    return name + ': f1 p95 ' + sum.f1.p95 + ', f2 p95 ' + sum.f2.p95 + ', Arbeit max ' + (sum.work ? sum.work.max : '?') + ' ms (' + sum.steps + ')';
  }

  function summaryLines() {
    var lines = [];
    var S = R.series;
    if (S.listDown) lines.push(line('Liste', S.listDown.all));
    if (S.guideDown) lines.push(line('Guide', S.guideDown.all));
    if (S.zap) {
      lines.push(line('Zap erste 50', S.zap.first50 || S.zap.all));
      if (S.zap.last50) lines.push(line('Zap letzte 50', S.zap.last50));
    }
    var m0 = R.memory[0], m1 = R.memory[R.memory.length - 1];
    if (m0 && m1) lines.push('Speicher: Heap ' + m0.used + ' -> ' + m1.used + ', Knoten ' + m0.elements + ' -> ' + m1.elements + (m1.sysAvailable ? ', frei ' + Math.round(m1.sysAvailable / 1048576) + ' MB' : ''));
    lines.push('Core: ' + (R.core ? (R.core.ok ? 'ok ' + R.core.loadMs + ' ms' : 'FEHLER ' + (R.core.error || '?')) : '-'));
    return lines.join('\n');
  }

  function finish(result) {
    if (finished) return;
    finished = true;
    aborted = true;
    R.result = result;
    R.durationMs = r1(performance.now() - T0);
    try {
      if (!R.startup.nav) collectStartup();
      summarize();
      if (root.FTV && root.FTV.platform) R.platformEnd = root.FTV.platform.report();
    } catch (e) { R.errors.push({ at: now(), kind: 'summarize', message: errText(e) }); }
    var attempt = 0;
    (function post() {
      attempt++;
      setStatus('sende Ergebnis ...');
      try {
        send(function (ok, info) {
          if (ok) {
            R.sent = true;
            setStatus('Ergebnis gesendet (' + result + ').\n' + summaryLines() + '\nDie App beendet sich gleich selbst.');
            setTimeout(function () {
              if (root.FTV && root.FTV.platform) root.FTV.platform.exit();
            }, 4000);
          } else if (attempt < 3) {
            setTimeout(post, 3000);
          } else {
            setStatus('Senden fehlgeschlagen (' + info + ') an ' + REPORT_URL + '\n' + summaryLines() + '\nZurueck-Taste beendet die App.');
          }
        });
      } catch (e) {
        setStatus('Senden fehlgeschlagen: ' + errText(e) + '\n' + summaryLines());
      }
    })();
  }

  // the limit counts from the start of this script, whatever the page does
  setTimeout(function () { aborted = true; finish('timeout'); }, LIMIT_MS);

  function start() {
    sequence().then(function () { finish('ok'); }, function (e) {
      R.errors.push({ at: now(), kind: 'sequence', message: errText(e), stack: e && e.stack ? String(e.stack).split('\n').slice(0, 4).join(' | ').slice(0, 400) : '' });
      finish('error');
    });
  }

  // wait for the page (and with it boot) before measuring
  if (root.document.readyState === 'complete') setTimeout(start, 100);
  else root.addEventListener('load', function () { R.startup.load = now(); setTimeout(start, 300); });
})(typeof self !== 'undefined' ? self : this);
