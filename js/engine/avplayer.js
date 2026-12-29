// SPDX-License-Identifier: GPL-3.0-or-later
// FTV.createAvPlayer: webapis.avplay for the real engine. One player at a time; every start()
// gets a generation, and callbacks of an older generation are dropped. Classic script, ES2017.
//
//   var p = FTV.createAvPlayer({ avplay, doc, env, now, log });
//   p.start(url, { bufferMs, display, prepareTimeoutMs, runTimeoutMs, playDelayMs }, onEvent) -> generation
//       playDelayMs: play() comes this long after AVPlay is prepared (default 0: at once)
//       onEvent(kind, data): 'prepared' { prepareMs, tracks }
//                            'running'  { playAt, runAt, by, prepareMs }   first running picture
//                            'buffering' { on: true|false }
//                            'error'    { stage, error, ran }
//   p.stop()             -> { stop, close, stopMs, closeMs } (synchronous; stop() blocks ~0.2 s on the TV)
//   p.isOpen()
//   p.setDisplay(d)      d = { method, rect: [x, y, w, h], roi: null | [x, y, w, h] ratios }
//   p.selectAudio(index) -> 'ok' | error text   (AVPlay track index, PLAYING or PAUSED only)
//   p.tracks()           -> getTotalTrackInfo() list or null
//   p.streamInfo()       -> getCurrentStreamInfo() list or null
//   p.currentTime()      -> getCurrentTime() in ms or null (nothing open)
//   p.snapshot()         diagnostics of the current or last start
//
// The calls and their order are those that ran on the TV first (docs/samsung-tizen.md §3):
// open, setListener, setDisplayRect, setDisplayMethod, setBufferingParam (PLAY and RESUME,
// PLAYER_BUFFER_SIZE_IN_SECOND), prepareAsync, play; stop + close before the next open.
// Display modes (Samsung AVPlay API reference): PLAYER_DISPLAY_MODE_LETTER_BOX,
// PLAYER_DISPLAY_MODE_FULL_SCREEN, PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO ("based on video
// dar/par info"); setDisplayMethod in IDLE, READY, PLAYING, PAUSED. setDisplayRect takes
// 1920x1080 coordinates. setVideoRoi is documented for B2B (LFD) products; on a TV it is
// expected to throw NotSupportedError, which is recorded and answered by the caller.
//
// Buffer: setBufferingParam(option, 'PLAYER_BUFFER_SIZE_IN_SECOND', amount) takes `amount` as an
// unsigned long (Samsung AVPlay reference; "since Tizen 6.0 ... a value which is not unsigned
// long" throws TypeMismatchError), and the reference asks for at least 4 s (the TV accepted 1 s
// and 2 s, spike S4). A buffer that is not a whole second (1500 ms) is tried as 1.5 once; when
// AVPlay refuses it, the next whole second up is used and the fallback is recorded. Whether the
// TV takes, truncates or refuses 1.5 is not known (not measured).
//
// First running picture: the first time getCurrentTime() moves after play(), sampled every
// 40 ms, or the first oncurrentplaytime value that differs from the first one, whichever
// comes first. In S4 the media clock held from onbufferingstart to onbufferingcomplete
// after play(), so the clock moving is the nearest the page can see of a picture.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  FTV.createAvPlayer = function (deps) {
    var env = deps.env || null;
    var now = deps.now || function () { return Date.now(); };
    var mono = deps.mono || now;         // for the holds and the start of the picture: a clock that nobody sets
    var setT = (env && env.setTimeout) || function (fn, ms) { return setTimeout(fn, ms); };
    var clearT = (env && env.clearTimeout) || function (h) { clearTimeout(h); };
    var log = deps.log || function () {};
    var net = deps.net || FTV.net;
    var hide = deps.hide || function (u) { return u; };   // a URL as reports may show it (js/engine.js: without the service key)
    var errText = net ? net.errText : function (e) { return String(e && e.message || e); };
    var getAv = typeof deps.avplay === 'function' ? deps.avplay : function () { return deps.avplay || null; };

    var gen = 0;
    var open = false;
    var cur = null;       // record of the current/last start
    var display = { method: 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO', rect: [0, 0, 1920, 1080], roi: null };
    var lastDisplay = null;
    var objectEl = null;

    // The <object type="application/avplayer"> the player draws through: #av-player of
    // index.html (static, as in spike S4); created from script (the Samsung guide allows it)
    // only if the page has none. Without a document (tests) there is none.
    function ensureObject() {
      var doc = deps.doc;
      if (objectEl || !doc || typeof doc.createElement !== 'function') return objectEl;
      var found = doc.getElementById ? doc.getElementById('av-player') : null;
      if (found) { objectEl = found; return objectEl; }
      try {
        var el = doc.createElement('object');
        el.setAttribute('type', 'application/avplayer');
        el.id = 'av-player';
        var host = (doc.getElementById && doc.getElementById('stage')) || doc.body;
        if (host) host.insertBefore(el, host.firstChild);
        objectEl = el;
      } catch (e) { log('avplay: object element: ' + errText(e)); }
      return objectEl;
    }

    function call(rec, name, fn) {
      var t = now();
      try {
        var v = fn();
        rec.calls.push([t - rec.t0, name, 'ok']);
        return { ok: true, v: v };
      } catch (e) {
        var msg = errText(e);
        rec.calls.push([t - rec.t0, name, 'ERR', msg]);
        return { ok: false, err: msg, name: e && e.name };
      }
    }

    function applyDisplay(rec, a, d) {
      var out = { method: d.method, rect: d.rect, roi: d.roi, results: {} };
      var r = call(rec, 'setDisplayRect', function () { return a.setDisplayRect(d.rect[0], d.rect[1], d.rect[2], d.rect[3]); });
      out.results.rect = r.ok ? 'ok' : r.err;
      r = call(rec, 'setDisplayMethod', function () { return a.setDisplayMethod(d.method); });
      out.results.method = r.ok ? 'ok' : r.err;
      if (d.roi) {
        r = call(rec, 'setVideoRoi', function () { return a.setVideoRoi(d.roi[0], d.roi[1], d.roi[2], d.roi[3]); });
        out.results.roi = r.ok ? 'ok' : r.err;
        // the TV (round 1): "NotSupportedErr: PLAYER_ERROR_FEATURE_NOT_SUPPORTED_ON_DEVICE"
        out.roiSupported = r.ok ? true : (/NotSupported|NOT_SUPPORTED/.test(String(r.name) + ' ' + r.err) ? false : null);
      }
      lastDisplay = out;
      return out;
    }

    // PLAY and RESUME buffer; -> { wantedMs, seconds, appliedMs, fallback, results }
    function applyBuffer(rec, a, ms) {
      var want = ms / 1000;
      var tries = Math.floor(want) === want ? [want] : [want, Math.ceil(want)];
      var out = { wantedMs: ms, seconds: null, appliedMs: null, fallback: null, results: {} };
      ['PLAY', 'RESUME'].forEach(function (k) {
        var list = out.seconds !== null ? [out.seconds] : tries;
        for (var i = 0; i < list.length; i++) {
          var s = list[i];
          var r = call(rec, 'setBufferingParam(' + k + ',' + s + 's)', function () { return a.setBufferingParam('PLAYER_BUFFER_FOR_' + k, 'PLAYER_BUFFER_SIZE_IN_SECOND', s); });
          out.results[k] = r.ok ? 'ok' : r.err;
          if (r.ok) { if (out.seconds === null) out.seconds = s; return; }
          if (i < list.length - 1) out.fallback = k + ' ' + s + ' s refused (' + r.err + '), ' + list[i + 1] + ' s instead';
        }
      });
      out.appliedMs = out.seconds === null ? null : Math.round(out.seconds * 1000);
      return out;
    }

    function stop() {
      var a = getAv();
      gen += 1;
      var res = { stop: 'not open', close: null, stopMs: 0, closeMs: 0 };
      if (cur && cur.timer) { clearT(cur.timer); cur.timer = null; }
      if (cur && cur.sampler) { clearT(cur.sampler); cur.sampler = null; }
      if (!a || !open) return res;
      var t = now();
      try { a.stop(); res.stop = 'ok'; } catch (e) { res.stop = errText(e); }
      var t2 = now();
      try { a.close(); res.close = 'ok'; } catch (e) { res.close = errText(e); }
      res.stopMs = t2 - t;
      res.closeMs = now() - t2;
      open = false;
      if (cur) cur.closed = res;
      return res;
    }

    function start(url, o, onEvent) {
      o = o || {};
      var a = getAv();
      if (open) stop();
      var my = ++gen;
      var t0 = now(), m0 = mono();
      var rec = cur = {
        gen: my, url: url, t0: t0, calls: [], events: [], errors: [], holds: [], holdOpen: null, nHolds: 0, holdMs: 0, nBuffering: 0,
        buffering: false, playAt: null, runAt: null, runMono: null, runClock: null, runBy: null, prepareMs: null, firstCb: null,
        nPlaytime: 0, samples: 0, display: null, bufferMs: o.bufferMs || 1000, buffer: null, stage: 'open', closed: null,
        timer: null, sampler: null
      };
      function live() { return my === gen; }
      function emit(kind, data) { if (live()) { try { onEvent(kind, data); } catch (e) { log('avplay: listener threw ' + errText(e)); } } }
      // the first 40 events and the latest 40
      function ev(name, arg) {
        if (rec.events.length >= 80) rec.events.splice(40, 1);
        rec.events.push(arg === undefined ? [now() - t0, name] : [now() - t0, name, String(arg).slice(0, 160)]);
      }
      function fail(stage, error) {
        if (!live()) return;
        rec.stage = 'failed:' + stage;
        rec.errors.push(stage + ': ' + error);
        emit('error', { stage: stage, error: error, ran: rec.runAt !== null });
      }
      function running(by, clock) {
        if (rec.runAt !== null || !live()) return;
        rec.runAt = now();
        rec.runMono = mono();
        rec.runClock = typeof clock === 'number' ? clock : null;
        rec.runBy = by;
        rec.stage = 'running';
        if (rec.timer) { clearT(rec.timer); rec.timer = null; }
        emit('running', { playAt: rec.playAt, runAt: rec.runAt, runMono: rec.runMono, runClock: rec.runClock, by: by, prepareMs: rec.prepareMs });
      }
      if (!a) { setT(function () { fail('open', 'webapis.avplay missing'); }, 0); return my; }
      ensureObject();

      var listener = {
        onbufferingstart: function () {
          if (!live()) return;
          ev('bufferingstart');
          rec.nBuffering += 1;
          rec.buffering = true;
          if (rec.runAt !== null && rec.holdOpen === null) rec.holdOpen = mono();
          emit('buffering', { on: true });
        },
        onbufferingprogress: function () {},
        onbufferingcomplete: function () {
          if (!live()) return;
          ev('bufferingcomplete');
          rec.buffering = false;
          if (rec.holdOpen !== null) {
            rec.nHolds += 1;
            rec.holdMs += mono() - rec.holdOpen;
            if (rec.holds.length >= 40) rec.holds.splice(20, 1);
            rec.holds.push([rec.holdOpen - m0, mono() - m0]);
            rec.holdOpen = null;
          }
          emit('buffering', { on: false });
        },
        oncurrentplaytime: function (v) {
          if (!live()) return;
          rec.nPlaytime += 1;
          if (rec.firstCb === null) { rec.firstCb = { t: now() - t0, v: v }; return; }
          if (rec.playAt !== null && v !== rec.firstCb.v) running('oncurrentplaytime', v);
        },
        onstreamcompleted: function () { if (live()) { ev('streamcompleted'); fail('stream', 'stream completed'); } },
        onevent: function (type, data) { if (live()) ev('onevent', type + ' ' + data); },
        onerror: function (type) { if (live()) { ev('onerror', type); fail('play', String(type)); } },
        onerrormsg: function (type, msg) { if (live()) { ev('onerrormsg', type + ': ' + msg); rec.errors.push(type + ': ' + msg); } },
        ondrmevent: function () {},
        onsubtitlechange: function () {},
        onresourceconflicted: function () { if (live()) { ev('onresourceconflicted'); fail('play', 'resource conflicted'); } }
      };

      var r = call(rec, 'open', function () { return a.open(url); });
      if (!r.ok) {
        try { a.close(); } catch (e) { /* ignore */ }
        setT(function () { fail('open', r.err); }, 0);
        return my;
      }
      open = true;
      call(rec, 'setListener', function () { return a.setListener(listener); });
      rec.display = applyDisplay(rec, a, display);
      rec.buffer = applyBuffer(rec, a, rec.bufferMs);
      if (rec.buffer.fallback) log('avplay buffer: ' + rec.buffer.fallback);
      rec.stage = 'prepare';
      var tp = now();
      var done = false;
      var prepTimer = setT(function () {
        if (done) return;
        done = true;
        fail('prepare', 'prepareAsync: no callback within ' + (o.prepareTimeoutMs || 10000) + ' ms');
      }, o.prepareTimeoutMs || 10000);
      function prepared() {
        if (done) return;
        done = true;
        clearT(prepTimer);
        if (!live()) return;
        rec.prepareMs = now() - tp;
        var tracks = null;
        try { tracks = a.getTotalTrackInfo(); } catch (e) { rec.errors.push('getTotalTrackInfo: ' + errText(e)); }
        emit('prepared', { prepareMs: rec.prepareMs, tracks: tracks });
        if (!live()) return;
        if (o.playDelayMs > 0) rec.timer = setT(play, o.playDelayMs);
        else play();
      }
      function play() {
        if (!live()) return;
        rec.playAt = now();
        rec.stage = 'play';
        var pr = call(rec, 'play', function () { return a.play(); });
        if (!pr.ok) { fail('play', pr.err); return; }
        rec.timer = setT(function () {
          rec.timer = null;
          if (live() && rec.runAt === null) fail('run', 'no running picture within ' + (o.runTimeoutMs || 8000) + ' ms after play()');
        }, o.runTimeoutMs || 8000);
        sample(null);
      }
      function sample(prev) {
        rec.sampler = setT(function () {
          rec.sampler = null;
          if (!live() || rec.runAt !== null) return;
          var ct = null;
          try { ct = a.getCurrentTime(); } catch (e) { ct = null; }
          rec.samples += 1;
          if (typeof ct === 'number' && prev !== null && ct !== prev) { running('getCurrentTime', ct); return; }
          sample(typeof ct === 'number' ? ct : prev);
        }, 40);
      }
      try {
        a.prepareAsync(prepared, function (e) {
          if (done) return;
          done = true;
          clearT(prepTimer);
          fail('prepare', errText(e));
        });
      } catch (e) {
        if (!done) { done = true; clearT(prepTimer); var m = errText(e); setT(function () { fail('prepare', m); }, 0); }
      }
      return my;
    }

    return {
      start: start,
      stop: stop,
      isOpen: function () { return open; },
      generation: function () { return gen; },
      ensureObject: ensureObject,
      setDisplay: function (d) {
        display = { method: d.method, rect: d.rect || [0, 0, 1920, 1080], roi: d.roi || null };
        var a = getAv();
        if (!a || !open || !cur) return null;
        return applyDisplay(cur, a, display);
      },
      display: function () { return { wanted: display, applied: lastDisplay }; },
      selectAudio: function (index) {
        var a = getAv();
        if (!a || !open) return 'not open';
        try { a.setSelectTrack('AUDIO', index); return 'ok'; } catch (e) { return errText(e); }
      },
      tracks: function () {
        var a = getAv();
        if (!a || !open) return null;
        try { return a.getTotalTrackInfo(); } catch (e) { return null; }
      },
      streamInfo: function () {
        var a = getAv();
        if (!a || !open) return null;
        try { return a.getCurrentStreamInfo(); } catch (e) { return null; }
      },
      currentTime: function () {
        var a = getAv();
        if (!a || !open) return null;
        try { return a.getCurrentTime(); } catch (e) { return null; }
      },
      state: function () {
        var a = getAv();
        if (!a) return null;
        try { return a.getState(); } catch (e) { return 'error: ' + errText(e); }
      },
      snapshot: function () {
        if (!cur) return null;
        var c = cur;
        return {
          gen: c.gen, url: hide(c.url), stage: c.stage, bufferMs: c.bufferMs, buffer: c.buffer, prepareMs: c.prepareMs,
          playToRunMs: c.runAt !== null && c.playAt !== null ? c.runAt - c.playAt : null, runBy: c.runBy,
          holds: c.holds.slice(), holdOpen: c.holdOpen !== null, holdOpenMs: c.holdOpen !== null ? mono() - c.holdOpen : 0, buffering: c.buffering,
          nHolds: c.nHolds, holdMs: c.holdMs, nBuffering: c.nBuffering,
          playtimeCallbacks: c.nPlaytime, samples: c.samples, calls: c.calls.slice(0, 30), events: c.events.slice(-30),
          errors: c.errors.slice(-10), display: c.display, closed: c.closed, open: open
        };
      }
    };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.createAvPlayer;
})(typeof self !== 'undefined' ? self : this);
