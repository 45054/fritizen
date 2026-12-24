// SPDX-License-Identifier: GPL-3.0-or-later
// FTV.platform: the thin layer between the interface and the Tizen TV (every `tizen.*` and
// `webapis.*` call of the app lives here). All of it sits behind feature detection, so the same
// index.html runs in desktop Chromium, where every function is a harmless no-op.
//
// API facts (Samsung developer documentation, looked up 2026-12-18):
//   tizen.tvinputdevice.getSupportedKeys() -> [{ name, code }], without the mandatory keys
//     (arrows, Enter, Back); registerKey(name) makes the key produce DOM key events; privilege
//     http://tizen.org/privilege/tv.inputdevice (config.xml).
//   tizen.application.getCurrentApplication().exit() ends the app.
//   webapis.appcommon.setScreenSaver(state, onsuccess, onerror) with
//     webapis.appcommon.AppCommonScreenSaverState.SCREEN_SAVER_OFF (0) / SCREEN_SAVER_ON (1);
//     needs <script src="$WEBAPIS/webapis/webapis.js"> in index.html; no effect when "Auto
//     Protection Time" is off in the TV settings.
//   tizen.systeminfo.getPropertyValue('CPU', onsuccess, onerror) -> { load } (0..1, whole TV);
//     getAvailableMemory() -> bytes. Same calls as dev/tv-probe.js and dev/e3/common.js.
//   `visibilitychange` fires when the app is hidden or resumed, and also when it exits;
//     JavaScript is paused while the app is hidden.
//   Exit key (looked up 2026-12-19, guides "Remote Control", "Terminating Applications", FAQ
//     "User Interaction" Q4): on the Samsung Smart Remote a click of Back/Exit is `Back`, a long
//     press is `Exit`, and "long-pressing the Return/Exit key forces the application to
//     terminate"; Samsung's store policy wants Exit unregistered and the app ended at once.
//     The user saw a held Back end Fritizen at once (2026-12-19). This app registers `Exit`
//     anyway, for a separate EXIT key of another remote, which then opens the exit dialog
//     (js/state.js); a forced termination goes through `visibilitychange` (attach below), which
//     stops playback as when the app is hidden. Not verified on the TV: whether the app sees
//     the Exit key of a held Back before it is terminated.
//
// Use (js/main.js does this at boot):
//   FTV.platform.init()                    // registers the remote keys, returns what happened
//   FTV.platform.getExitApp()              // function for createStore({ exitApp }), or undefined;
//                                          // it returns false when the exit call failed
//   FTV.platform.reload()                  // loads the page again; false when the call failed
//   FTV.platform.attach(store, document)   // visibility, clock and screensaver; returns detach()
//   FTV.platform.readSystem(cb)            // one reading { cpuPct, freeMemMB } (null where unknown)
//   FTV.platform.watchSystem(cb)           // readings every 3 s while the page is visible; returns stop()
//   FTV.platform.report()                  // what was detected and done (read by dev/tv-probe.js)
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  // Phases in which the screensaver must stay off: the app shows or is about to show video.
  // `idle` (hidden), `off` (exited) and `error` leave the screensaver to the TV.
  var ACTIVE_PHASES = { tuning: true, waitPsi: true, waitKeyframe: true, playing: true, paused: true };

  var keyInfo = null;                  // result of the one-time key registration
  var screensaver = { state: null, calls: [] };   // state: 'off' while this app holds it off
  var exitInfo = { calls: 0, ok: null, error: null };

  function g() { return root; }
  function tizenObj() { var t = g().tizen; return t && typeof t === 'object' ? t : null; }
  function webapisObj() { var w = g().webapis; return w && typeof w === 'object' ? w : null; }
  function errText(e) {
    if (e && typeof e === 'object') {
      var text = (e.name || '') + (e.message ? ': ' + e.message : '');
      if (!text && e.code !== undefined) text = 'code ' + e.code;
      return text || 'error';
    }
    return String(e);
  }
  function nowMs() { return typeof Date.now === 'function' ? Date.now() : 0; }

  // ---- remote keys ----

  // Registers the names of FTV.keys.TIZEN_KEYS that the TV reports as supported.
  // Returns { available, wanted, supported, codes, registered, missing, failed, error }, where
  // `missing` = wanted names the TV does not list; `failed` = names whose registerKey threw.
  function registerKeys(wanted) {
    var names = wanted || (FTV.keys && FTV.keys.TIZEN_KEYS) || [];
    var out = { available: false, wanted: names.slice(), supported: [], codes: {}, registered: [], missing: [], failed: [], error: null };
    var t = tizenObj();
    var dev = t && t.tvinputdevice;
    if (!dev || typeof dev.getSupportedKeys !== 'function' || typeof dev.registerKey !== 'function') {
      out.missing = names.slice();
      return out;
    }
    out.available = true;
    var list;
    try {
      list = dev.getSupportedKeys() || [];
    } catch (e) {
      out.error = 'getSupportedKeys: ' + errText(e);
      out.missing = names.slice();
      return out;
    }
    var have = {};
    for (var i = 0; i < list.length; i++) {
      if (list[i] && typeof list[i].name === 'string') {
        out.supported.push(list[i].name);
        have[list[i].name] = true;
        out.codes[list[i].name] = list[i].code;
      }
    }
    names.forEach(function (name) {
      if (!have[name]) { out.missing.push(name); return; }
      try {
        dev.registerKey(name);
        out.registered.push(name);
      } catch (e) {
        out.failed.push(name + ' (' + errText(e) + ')');
      }
    });
    return out;
  }

  // Registers the keys once; later calls return the first result.
  function init() {
    if (!keyInfo) keyInfo = registerKeys();
    return keyInfo;
  }

  // ---- exit ----

  // Ends the app. Returns { ok, error }; without tizen.application it does nothing (ok false).
  function exit() {
    exitInfo.calls++;
    var t = tizenObj();
    if (!t || !t.application || typeof t.application.getCurrentApplication !== 'function') {
      exitInfo.ok = false;
      exitInfo.error = 'tizen.application missing';
      return { ok: false, error: exitInfo.error };
    }
    try {
      t.application.getCurrentApplication().exit();
      exitInfo.ok = true;
      exitInfo.error = null;
    } catch (e) {
      exitInfo.ok = false;
      exitInfo.error = errText(e);
      if (root.console && root.console.error) root.console.error('FTV platform exit', e);
    }
    return { ok: exitInfo.ok, error: exitInfo.error };
  }

  // Loads the page again (the end of the reset, js/reset.js): the app stays on the screen, its
  // relay service goes on running. Returns false when the call failed.
  function reload() {
    try { root.location.reload(); return true; } catch (e) {
      if (root.console && root.console.error) root.console.error('FTV platform reload', e);
      return false;
    }
  }

  // The function for the store's `exitApp` dependency. Undefined without Tizen: the harness
  // then shows the "exited" screen instead of ending anything.
  function getExitApp() {
    var t = tizenObj();
    if (!t || !t.application || typeof t.application.getCurrentApplication !== 'function') return undefined;
    return function exitApp() { return exit().ok; };   // false: the store shows its exited screen
  }

  // ---- screensaver ----

  function screensaverApi() {
    var w = webapisObj();
    var a = w && w.appcommon;
    return a && typeof a.setScreenSaver === 'function' ? a : null;
  }

  // Turns the TV screensaver off (`off` true) or gives it back. Only acts on a change, and only
  // gives back what this app switched off. Returns { acted, state, error }.
  function setScreenSaverOff(off) {
    var api = screensaverApi();
    if (!api) return { acted: false, state: screensaver.state, error: null, available: false };
    var want = off ? 'off' : 'on';
    if (want === 'on' && screensaver.state !== 'off') return { acted: false, state: screensaver.state, error: null, available: true };
    if (want === 'off' && screensaver.state === 'off') return { acted: false, state: 'off', error: null, available: true };
    var states = api.AppCommonScreenSaverState || {};
    var value = off
      ? (typeof states.SCREEN_SAVER_OFF === 'number' ? states.SCREEN_SAVER_OFF : 0)
      : (typeof states.SCREEN_SAVER_ON === 'number' ? states.SCREEN_SAVER_ON : 1);
    var rec = { state: want, at: nowMs(), result: 'pending' };
    if (screensaver.calls.length < 20) screensaver.calls.push(rec);
    try {
      api.setScreenSaver(value,
        function () { rec.result = 'ok'; },
        function (e) { rec.result = 'error: ' + errText(e); });
      screensaver.state = want;
      return { acted: true, state: want, error: null, available: true };
    } catch (e) {
      rec.result = 'threw: ' + errText(e);
      return { acted: false, state: screensaver.state, error: rec.result, available: true };
    }
  }

  // ---- store connection ----

  // Connects the store to the platform: `visibilitychange` -> store.setVisible (this releases the
  // tuner when the app goes to the background), clock correction after the return, screensaver
  // off while the app is in the foreground and showing video. Returns detach().
  function attach(store, doc) {
    doc = doc || g().document;
    var canListen = !!(doc && typeof doc.addEventListener === 'function');
    var unsubscribe = null;
    var attached = true;

    function foreground() { return !(doc && doc.hidden); }
    function syncScreensaver() {
      var s = store.getState();
      setScreenSaverOff(foreground() && !!ACTIVE_PHASES[s && s.phase]);
    }
    function onVisibility() {
      if (!attached) return;
      var visible = foreground();
      store.setVisible(visible);
      // JavaScript was paused while hidden: bring the clock right at once
      if (visible && typeof store.tick === 'function') store.tick();
      syncScreensaver();
    }

    if (typeof store.subscribe === 'function') unsubscribe = store.subscribe(syncScreensaver);
    if (canListen) doc.addEventListener('visibilitychange', onVisibility);
    syncScreensaver();

    return function detach() {
      attached = false;
      if (unsubscribe) unsubscribe();
      if (canListen) doc.removeEventListener('visibilitychange', onVisibility);
      setScreenSaverOff(false);
    };
  }

  // ---- system load (technical information page) ----

  var SYSTEM_EVERY_MS = 3000;     // the least time between two readings
  var SYSTEM_ANSWER_MS = 2000;    // a guard: the CPU callback may never come (the TV packages wait 2 s too)

  function systemApi() {
    var t = tizenObj();
    var si = t && t.systeminfo;
    return si && typeof si.getPropertyValue === 'function' ? si : null;
  }

  // One reading of the TV's processor load (percent of the whole TV) and free memory (MB, 10^6
  // bytes). `cb({ cpuPct, freeMemMB })` is called once, a field is null when it is not known;
  // without tizen.systeminfo (desktop browser) at once with both null. Returns whether the TV
  // was asked.
  function readSystem(cb, deps) {
    var out = { cpuPct: null, freeMemMB: null };
    var si = systemApi();
    if (!si) { cb(out); return false; }
    var setT = (deps && deps.setTimeout) || function (fn, ms) { return root.setTimeout(fn, ms); };
    var clearT = (deps && deps.clearTimeout) || function (id) { root.clearTimeout(id); };
    try {
      if (typeof si.getAvailableMemory === 'function') {
        var m = si.getAvailableMemory();
        if (typeof m === 'number' && m >= 0) out.freeMemMB = Math.round(m / 1e6);
      }
    } catch (e) { out.freeMemMB = null; }
    var done = false, timer = null;
    function finish() {
      if (done) return;
      done = true;
      if (timer !== null) clearT(timer);
      cb(out);
    }
    timer = setT(function () { timer = null; finish(); }, SYSTEM_ANSWER_MS);
    try {
      si.getPropertyValue('CPU', function (v) {
        if (v && typeof v.load === 'number') out.cpuPct = Math.round(v.load * 100);
        finish();
      }, function () { finish(); });
    } catch (e) { finish(); }
    return true;
  }

  // Readings for as long as the caller wants them: now, then every 3 s, but not while the page
  // is hidden (the app is in the background). `cb` gets what readSystem delivers. Without
  // tizen.systeminfo it delivers one empty reading and starts nothing. Returns stop().
  // deps (tests): setTimeout, clearTimeout, doc.
  function watchSystem(cb, deps) {
    deps = deps || {};
    var setT = deps.setTimeout || function (fn, ms) { return root.setTimeout(fn, ms); };
    var clearT = deps.clearTimeout || function (id) { root.clearTimeout(id); };
    var doc = deps.doc || g().document;
    var stopped = false, timer = null;
    if (!systemApi()) { readSystem(cb); return function () {}; }
    function tick() {
      timer = null;
      if (stopped) return;
      if (!(doc && doc.hidden)) {
        readSystem(function (v) { if (!stopped) cb(v); }, deps);
      }
      timer = setT(tick, SYSTEM_EVERY_MS);
    }
    tick();
    return function stop() {
      stopped = true;
      if (timer !== null) { clearT(timer); timer = null; }
    };
  }

  // What was detected and done so far (JSON-serialisable).
  function report() {
    var t = tizenObj();
    var w = webapisObj();
    return {
      tizen: typeof g().tizen,
      webapis: typeof g().webapis,
      tvinputdevice: !!(t && t.tvinputdevice),
      application: !!(t && t.application),
      systeminfo: !!systemApi(),
      appcommon: !!(w && w.appcommon),
      keys: keyInfo,
      screensaver: { available: !!screensaverApi(), state: screensaver.state, calls: screensaver.calls.slice() },
      exit: { available: !!getExitApp(), calls: exitInfo.calls, ok: exitInfo.ok, error: exitInfo.error }
    };
  }

  FTV.platform = {
    init: init,
    registerKeys: registerKeys,
    getExitApp: getExitApp, reload: reload,
    exit: exit,
    setScreenSaverOff: setScreenSaverOff,
    attach: attach,
    readSystem: readSystem,
    watchSystem: watchSystem,
    SYSTEM_EVERY_MS: SYSTEM_EVERY_MS,
    report: report,
    ACTIVE_PHASES: ACTIVE_PHASES,
    // forget the one-time state (tests)
    _reset: function () {
      keyInfo = null;
      screensaver = { state: null, calls: [] };
      exitInfo = { calls: 0, ok: null, error: null };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.platform;
})(typeof self !== 'undefined' ? self : this);
