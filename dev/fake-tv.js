// SPDX-License-Identifier: GPL-3.0-or-later
// A fake webapis.avplay (and a little of tizen.*) for running the real engine without a TV:
// in desktop Chromium (dev/engine-run.js) and in Node tests (test/engine.bridge.test.js).
// Not part of the app package.
//
//   var fake = FTV_FAKE.createAvPlay({ fetch, now, setTimeout, clearTimeout, opts });
//   window.webapis = { avplay: fake };            // or FTV_FAKE.install(window, opts)
//
// What it does, after the Samsung AVPlay reference (states, enum values, errors) and what the
// TV showed in spike S4:
//   - open(url) NONE -> IDLE; prepareAsync reads the URL with fetch and is READY once the PAT,
//     the PMT and `prepareBytes` more bytes have come; getTotalTrackInfo() lists VIDEO,
//     AUDIO and TEXT tracks built from the PMT (extra_info as JSON text, like the TV);
//   - play() PLAYING; the media clock (getCurrentTime, oncurrentplaytime every 500 ms) runs
//     `runDelayMs` after play() while bytes keep coming, holds when nothing came for 1 s
//     (onbufferingstart / onbufferingcomplete);
//   - stop() IDLE and close() NONE end the HTTP read;
//   - setDisplayMethod only takes the three PLAYER_DISPLAY_MODE_* values, setDisplayRect only
//     values inside 1920x1080, setVideoRoi throws NotSupportedError (opts.roi: true allows it);
//   - setBufferingParam takes `amount` as an unsigned long: anything else throws
//     TypeMismatchError (the reference since Tizen 6.0; opts.fractionalBuffer: true accepts 1.5);
//   - setSelectTrack only in PLAYING or PAUSED;
//   - audio tracks: AVPlay's fourCC for AAC is 'audio/mpeg' both for LATM (stream type 0x11,
//     bit_rate "0", as the TV listed Bayern 1 in E2 round 1) and for ADTS (0x0F; not measured:
//     inferred from GStreamer's caps name, which matches the TV's 'audio/mpeg' for MP2 and
//     'audio/x-ac3' for AC-3). opts.latmFourCC / adtsFourCC change them.
// opts: { prepareBytes (64 KiB), prepareMaxMs (ready that long after prepareAsync with fewer bytes too), runDelayMs (300), holdAfterMs (one hold of about 100 ms once the clock has run that long), dropAudio: [pmt audio ordinals AVPlay does
//   not list], noAc3 (AVPlay lists no AC-3), failOpen, failPrepare (every prepare fails),
//   failPrepareOnce (the next prepare fails, then the switch is off again), prepareDelayMs (READY
//   no earlier than that long after prepareAsync; the PAT, the PMT and prepareBytes are still
//   needed, so the prepare takes the longer of the two), failAfterAbortedPrepare (a player closed while it prepared makes the next
//   prepare fail once: a model of the "Format nicht unterstützt" after radio -> TV, unproven),
//   fractionalBuffer, latmFourCC, adtsFourCC, roi, radioPrepareDelayMs (instead of prepareDelayMs
//   when the PMT has no video: radio prepared slowly, as on the TV, the picture not),
//   prepareNever / prepareNeverOnce (prepareAsync calls neither callback, every time / the next
//   time), hangAfterAbortedPrepare (a player closed while it prepared makes the next prepare
//   call neither callback, once), clockStuck / clockStuckOnce (prepare succeeds, play() is
//   accepted, but the media clock never moves: getCurrentTime and oncurrentplaytime stay 0) }
// api.setOpts(patch) changes opts at run time; api.stats() counts opens, prepares and failures.
//
//   var n = FTV_FAKE.createNetwork({ up: true });   // webapis.network (Samsung Network API)
//   n.set(false) / n.set(true): isConnectedToGateway() changes and every listener gets
//   GATEWAY_DISCONNECTED (5) / GATEWAY_CONNECTED (4); n.set(false, { silent: true }) changes it
//   without an event (the engine then finds out by asking).
//
// FTV_FAKE.install(win, { avplay, network, tizen, returnMs, launchUrl }): with `tizen` a minimal
// window.tizen (application launch, hide, exit; systeminfo); with `launchUrl` every service
// launch is also posted there ({ via }), so that a desktop run can start the service late, as
// on the TV (test/engine.env.js world.late).
(function (root) {
  'use strict';

  var MODES = ['PLAYER_DISPLAY_MODE_LETTER_BOX', 'PLAYER_DISPLAY_MODE_FULL_SCREEN', 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO'];

  function err(name, message) {
    var e = new Error(message);
    e.name = name;
    return e;
  }

  // PAT and PMT of a transport stream, read incrementally.
  function createPsiReader() {
    // the service passes the box's PAT on (every programme of the multiplex) and only the
    // channel's PMT: the first PMT that comes is the one, as for a demuxer
    var r = { pmtPids: null, pmtPid: null, streams: null, rest: null, sections: {} };
    function section(pid, payload, start) {
      var s = r.sections[pid];
      if (start) {
        var ptr = payload[0];
        s = r.sections[pid] = { buf: Array.prototype.slice.call(payload, 1 + ptr) };
      } else if (s) {
        s.buf = s.buf.concat(Array.prototype.slice.call(payload));
      } else return null;
      if (s.buf.length < 3) return null;
      var len = ((s.buf[1] & 0x0f) << 8) | s.buf[2];
      if (s.buf.length < 3 + len) return null;
      var sec = s.buf.slice(0, 3 + len);
      delete r.sections[pid];
      return sec;
    }
    function onPat(sec) {
      var len = ((sec[1] & 0x0f) << 8) | sec[2];
      for (var i = 8; i + 4 <= 3 + len - 4; i += 4) {
        var prog = (sec[i] << 8) | sec[i + 1];
        var pid = ((sec[i + 2] & 0x1f) << 8) | sec[i + 3];
        if (prog !== 0) { r.pmtPids = r.pmtPids || {}; r.pmtPids[pid] = true; }
      }
    }
    function onPmt(sec) {
      var len = ((sec[1] & 0x0f) << 8) | sec[2];
      var end = 3 + len - 4;
      var pil = ((sec[10] & 0x0f) << 8) | sec[11];
      var i = 12 + pil;
      var out = [];
      while (i + 5 <= end) {
        var type = sec[i];
        var pid = ((sec[i + 1] & 0x1f) << 8) | sec[i + 2];
        var esl = ((sec[i + 3] & 0x0f) << 8) | sec[i + 4];
        var d = i + 5;
        var st = { type: type, pid: pid, lang: '', ac3: false, teletext: false, subtitle: false };
        while (d + 2 <= i + 5 + esl) {
          var tag = sec[d], dl = sec[d + 1];
          if (tag === 0x0a && dl >= 3) st.lang = String.fromCharCode(sec[d + 2], sec[d + 3], sec[d + 4]);
          if (tag === 0x6a || tag === 0x81) st.ac3 = true;
          if (tag === 0x56) { st.teletext = true; if (dl >= 3) st.lang = String.fromCharCode(sec[d + 2], sec[d + 3], sec[d + 4]); }
          if (tag === 0x59) st.subtitle = true;
          d += 2 + dl;
        }
        out.push(st);
        i += 5 + esl;
      }
      r.streams = out;
    }
    r.feed = function (u8) {
      var data = u8;
      if (r.rest) { data = new Uint8Array(r.rest.length + u8.length); data.set(r.rest, 0); data.set(u8, r.rest.length); }
      var n = data.length - (data.length % 188);
      r.rest = n < data.length ? data.slice(n) : null;
      for (var o = 0; o < n && !r.streams; o += 188) {
        if (data[o] !== 0x47) continue;
        var pid = ((data[o + 1] & 0x1f) << 8) | data[o + 2];
        var start = !!(data[o + 1] & 0x40);
        var afc = (data[o + 3] >> 4) & 3;
        var p = o + 4;
        if (afc === 2) continue;
        if (afc === 3) p += 1 + data[o + 4];
        if (p >= o + 188) continue;
        var payload = data.subarray(p, o + 188);
        if (pid === 0 && r.pmtPids === null) { var s0 = section(0, payload, start); if (s0 && s0[0] === 0) onPat(s0); }
        else if (r.pmtPids !== null && r.pmtPids[pid]) { var s1 = section(pid, payload, start); if (s1 && s1[0] === 2) { r.pmtPid = pid; onPmt(s1); } }
      }
      return !!r.streams;
    };
    return r;
  }

  function tracksOf(streams, o) {
    var list = [];
    var video = null, audio = [], text = [];
    streams.forEach(function (s) {
      if (s.type === 0x1b) video = video || { fourCC: 'H264' };
      else if (s.type === 0x02 || s.type === 0x01) video = video || { fourCC: 'MPEG2' };
      else if (s.type === 0x24) video = video || { fourCC: 'HEVC' };
      else if (s.type === 0x03 || s.type === 0x04) audio.push({ s: s, fourCC: 'audio/mpeg', bitRate: 256000 });
      else if (s.type === 0x0f) audio.push({ s: s, fourCC: o.adtsFourCC || 'audio/mpeg', bitRate: 128000 });
      else if (s.type === 0x11) audio.push({ s: s, fourCC: o.latmFourCC || 'audio/mpeg', bitRate: 0 });
      else if (s.type === 0x06 && s.ac3) audio.push({ s: s, fourCC: 'audio/x-ac3', bitRate: 448000 });
      else if (s.type === 0x81) audio.push({ s: s, fourCC: 'audio/x-ac3', bitRate: 448000 });
      else if (s.type === 0x06 && (s.teletext || s.subtitle)) text.push(s);
    });
    var idx = 0;
    if (video) list.push({ type: 'VIDEO', index: idx++, extra_info: JSON.stringify({ fourCC: video.fourCC, Width: '0', Height: '0', Bit_rate: '0' }) });
    audio.forEach(function (a, i) {
      if (o.noAc3 && a.fourCC === 'audio/x-ac3') return;
      if (o.dropAudio && o.dropAudio.indexOf(i) >= 0) return;
      // stream_type is not in AVPlay's extra_info; the fake adds it for the tests' eyes only
      list.push({ type: 'AUDIO', index: idx++, extra_info: JSON.stringify({ language: a.s.lang || '', channels: '2', sample_rate: '48000', bit_rate: String(a.bitRate), fourCC: a.fourCC, fake_stream_type: a.s.type }) });
    });
    if (text.length) list.push({ type: 'TEXT', index: idx++, extra_info: JSON.stringify({ track_num: '0', track_lang: '', subtitle_type: '-1', fourCC: 'text/plain' }) });
    return list;
  }

  function createAvPlay(deps) {
    deps = deps || {};
    var o = {};
    Object.keys(deps.opts || {}).forEach(function (k) { o[k] = deps.opts[k]; });
    var now = deps.now || function () { return Date.now(); };
    var setT = deps.setTimeout || function (fn, ms) { return setTimeout(fn, ms); };
    var clearT = deps.clearTimeout || function (h) { clearTimeout(h); };
    var fetchFn = deps.fetch || (typeof fetch === 'function' ? fetch : null);
    function prepareBytes() { return o.prepareBytes || 64 * 1024; }
    function runDelayMs() { return o.runDelayMs === undefined ? 300 : o.runDelayMs; }

    var P = null;      // the open player
    var calls = [];    // every call, for tests: [t, name, args]
    var history = [];  // closed players
    var counts = { opens: 0, prepares: 0, prepared: 0, prepareFailed: 0, abortedPrepares: 0, prepareHung: 0, clockStuck: 0 };
    var abortedPrepare = false;   // failAfterAbortedPrepare: a prepare was cut off by stop/close

    function rec(name, args) { calls.push([now(), name, args]); if (calls.length > 2000) calls.shift(); }
    function need(states, name) {
      var s = P ? P.state : 'NONE';
      if (states.indexOf(s) < 0) throw err('InvalidStateError', name + ' in state ' + s);
    }
    function fire(name) {
      var args = Array.prototype.slice.call(arguments, 1);
      var p = P;
      if (!p || !p.listener || typeof p.listener[name] !== 'function') return;
      try { p.listener[name].apply(null, args); } catch (e) { /* the page's problem */ }
    }

    function read(p) {
      if (!fetchFn) { p.readError = 'no fetch'; return; }
      var ctl = typeof AbortController === 'function' ? new AbortController() : null;
      p.abort = function () { if (ctl) ctl.abort(); };
      fetchFn(p.url, ctl ? { signal: ctl.signal } : {}).then(function (res) {
        p.status = res.status;
        if (res.status !== 200 || !res.body) { p.readError = 'HTTP ' + res.status; p.ended = true; tickPrepare(p); return null; }
        var reader = res.body.getReader();
        function pump() {
          return reader.read().then(function (r) {
            if (p.closed) { try { reader.cancel(); } catch (e) { /* ignore */ } return null; }
            if (r.done) { p.ended = true; onEnd(p); return null; }
            var v = r.value;
            p.bytes += v.length;
            p.lastDataAt = now();
            // in pieces: what follows the PMT in a large chunk counts too
            for (var at = 0; at < v.length; at += 18800) {
              var piece = v.subarray(at, at + 18800);
              if (!p.psi.streams) p.psi.feed(piece);
              else p.afterPsi += piece.length;
            }
            tickPrepare(p);
            return pump();
          });
        }
        return pump();
      }).catch(function (e) {
        if (p.closed) return;
        p.readError = String(e && e.message || e);
        p.ended = true;
        tickPrepare(p);
        onEnd(p);
      });
    }

    function onEnd(p) {
      if (p !== P || p.closed) return;
      if (p.state === 'PLAYING') fire('onstreamcompleted');
    }

    function tickPrepare(p) {
      if (!p.preparing || p !== P) return;
      if (p.psi.streams && (p.afterPsi >= prepareBytes() || (o.prepareMaxMs && now() - p.prepStartedAt >= o.prepareMaxMs))) {
        var delay = o.prepareDelayMs || 0;
        if (o.radioPrepareDelayMs && !p.psi.streams.some(function (s) { return s.type === 0x1b || s.type === 0x01 || s.type === 0x02 || s.type === 0x24; })) delay = o.radioPrepareDelayMs;
        var wait = delay ? delay - (now() - p.prepStartedAt) : 0;
        if (wait > 0 && !p.delayed) {
          // READY later, data or not (a slow prepare, as radio on the TV: 3.8-4.5 s in all)
          p.delayed = true;
          setT(function () { p.delayDone = true; tickPrepare(p); }, wait);
          return;
        }
        if (p.delayed && !p.delayDone) return;
        p.preparing = false;
        clearT(p.prepTimer);
        p.tracks = tracksOf(p.psi.streams, o);
        p.state = 'READY';
        counts.prepared += 1;
        var ok = p.prepareOk;
        setT(function () { if (P === p) ok(); }, 0);
        return;
      }
      if (p.ended) {
        p.preparing = false;
        clearT(p.prepTimer);
        var cb = p.prepareErr;
        setT(function () { if (P === p && cb) cb(err('PLAYER_ERROR_CONNECTION_FAILED', 'stream ended before prepare: ' + (p.readError || 'end'))); }, 0);
      }
    }

    function clock(p) {
      p.clockTimer = setT(function step() {
        if (P !== p || p.state !== 'PLAYING') return;
        var t = now();
        var fresh = p.lastDataAt !== null && t - p.lastDataAt < 1000;
        if (o.holdAfterMs && !p.holdUntil && p.runningSince !== null && p.media + t - p.runningSince >= o.holdAfterMs) p.holdUntil = t + 100;
        if (p.holdUntil > t) fresh = false;
        if (p.stuck) { /* the clock never moves */ }
        else if (p.runningSince === null && !p.holding && t - p.playAt >= runDelayMs() && fresh) { p.runningSince = t; }
        else if (p.runningSince !== null && !fresh && !p.holding) {
          p.media += t - p.runningSince; p.runningSince = null; p.holding = true; fire('onbufferingstart');
        } else if (p.holding && fresh) { p.holding = false; p.runningSince = t; fire('onbufferingcomplete'); }
        if (t - p.lastCb >= 500) { p.lastCb = t; fire('oncurrentplaytime', current(p)); }
        p.clockTimer = setT(step, 40);
      }, 40);
    }

    function current(p) {
      if (!p) return 0;
      return Math.round(p.media + (p.runningSince !== null ? now() - p.runningSince : 0));
    }

    var api = {
      open: function (url) {
        rec('open', [url]);
        counts.opens += 1;
        if (P) throw err('InvalidStateError', 'open in state ' + P.state);
        if (o.failOpen) throw err('UnknownError', 'fake: open failed');
        P = { url: url, state: 'IDLE', listener: null, rect: null, method: null, roi: null, buffering: {}, psi: createPsiReader(),
          bytes: 0, afterPsi: 0, lastDataAt: null, status: null, readError: null, ended: false, closed: false, abort: null,
          preparing: false, tracks: null, playAt: null, runningSince: null, media: 0, holding: false, lastCb: 0, selected: {},
          openedAt: now(), displays: [] };
      },
      setListener: function (l) { rec('setListener', []); need(['IDLE', 'READY', 'PLAYING', 'PAUSED'], 'setListener'); P.listener = l; },
      setDisplayRect: function (x, y, w, h) {
        rec('setDisplayRect', [x, y, w, h]);
        need(['IDLE', 'READY', 'PLAYING', 'PAUSED'], 'setDisplayRect');
        var bad = [x, y, w, h].some(function (v) { return typeof v !== 'number' || v < 0 || Math.round(v) !== v; });
        if (bad || x + w > 1920 || y + h > 1080) throw err('TypeMismatchError', 'setDisplayRect(' + [x, y, w, h].join(',') + ')');
        P.rect = [x, y, w, h];
        P.displays.push(['rect', P.rect]);
      },
      setDisplayMethod: function (m) {
        rec('setDisplayMethod', [m]);
        need(['IDLE', 'READY', 'PLAYING', 'PAUSED'], 'setDisplayMethod');
        if (MODES.indexOf(m) < 0) throw err('TypeMismatchError', 'setDisplayMethod(' + m + ')');
        P.method = m;
        P.displays.push(['method', m]);
      },
      setVideoRoi: function (x, y, w, h) {
        rec('setVideoRoi', [x, y, w, h]);
        if (!o.roi) throw err('NotSupportedError', 'setVideoRoi is not supported on this device');
        P.roi = [x, y, w, h];
      },
      setBufferingParam: function (type, unit, value) {
        rec('setBufferingParam', [type, unit, value]);
        need(['IDLE'], 'setBufferingParam');
        if (type !== 'PLAYER_BUFFER_FOR_PLAY' && type !== 'PLAYER_BUFFER_FOR_RESUME') throw err('TypeMismatchError', type);
        if (unit !== 'PLAYER_BUFFER_SIZE_IN_SECOND' && unit !== 'PLAYER_BUFFER_SIZE_IN_BYTE') throw err('TypeMismatchError', unit);
        var whole = typeof value === 'number' && value >= 0 && Math.floor(value) === value;
        if (!whole && !(o.fractionalBuffer && typeof value === 'number' && value > 0)) throw err('TypeMismatchError', 'amount ' + value + ' is not an unsigned long');
        P.buffering[type] = value;
      },
      prepareAsync: function (ok, fail) {
        rec('prepareAsync', []);
        need(['IDLE'], 'prepareAsync');
        counts.prepares += 1;
        var p = P;
        function failSoon(why) {
          counts.prepareFailed += 1;
          setT(function () { if (P === p && fail) fail(err('PLAYER_ERROR_NOT_SUPPORTED_FORMAT', 'fake: ' + why)); }, 50);
        }
        if (o.failPrepare) { failSoon('prepare failed'); return; }
        if (o.failPrepareOnce) { o.failPrepareOnce = false; failSoon('prepare failed once'); return; }
        if (abortedPrepare && o.failAfterAbortedPrepare) { abortedPrepare = false; failSoon('prepare failed after a prepare was cut off'); return; }
        var hang = o.prepareNever || o.prepareNeverOnce || (abortedPrepare && o.hangAfterAbortedPrepare);
        if (hang) {
          // neither callback ever comes (stop/close end it; a hung prepare closed does not count
          // as a prepare cut off for failAfterAbortedPrepare / hangAfterAbortedPrepare)
          if (o.prepareNeverOnce) o.prepareNeverOnce = false;
          if (abortedPrepare && o.hangAfterAbortedPrepare) abortedPrepare = false;
          counts.prepareHung += 1;
          p.preparing = true;
          p.hung = true;
          return;
        }
        p.preparing = true;
        p.prepStartedAt = now();
        p.prepareOk = ok;
        p.prepareErr = fail;
        p.prepTimer = setT(function () {
          if (!p.preparing) return;
          p.preparing = false;
          if (P === p && fail) fail(err('PLAYER_ERROR_CONNECTION_FAILED', 'fake: no data within 15 s'));
        }, 15000);
        read(p);
      },
      play: function () {
        rec('play', []);
        need(['READY', 'PAUSED'], 'play');
        P.state = 'PLAYING';
        P.playAt = now();
        P.stuck = !!(o.clockStuck || o.clockStuckOnce);
        if (o.clockStuckOnce) o.clockStuckOnce = false;
        if (P.stuck) counts.clockStuck += 1;
        clock(P);
      },
      pause: function () { rec('pause', []); need(['PLAYING'], 'pause'); P.state = 'PAUSED'; },
      stop: function () {
        rec('stop', []);
        if (!P) return;
        if (P.preparing) { P.preparing = false; counts.abortedPrepares += 1; if (!P.hung) abortedPrepare = true; }
        P.state = 'IDLE';
        P.closed = true;
        if (P.abort) P.abort();
        if (P.clockTimer) clearT(P.clockTimer);
      },
      close: function () {
        rec('close', []);
        if (!P) return;
        if (P.preparing) { P.preparing = false; counts.abortedPrepares += 1; if (!P.hung) abortedPrepare = true; }
        P.closed = true;
        if (P.abort) P.abort();
        if (P.clockTimer) clearT(P.clockTimer);
        history.push(api.describe());
        if (history.length > 20) history.shift();
        P = null;
      },
      getState: function () { return P ? P.state : 'NONE'; },
      getCurrentTime: function () { return current(P); },
      getTotalTrackInfo: function () {
        need(['READY', 'PLAYING', 'PAUSED'], 'getTotalTrackInfo');
        return P.tracks ? P.tracks.map(function (t) { return { type: t.type, index: t.index, extra_info: t.extra_info }; }) : [];
      },
      getCurrentStreamInfo: function () {
        need(['READY', 'PLAYING', 'PAUSED'], 'getCurrentStreamInfo');
        var out = [];
        var tr = P.tracks || [];
        ['VIDEO', 'AUDIO', 'TEXT'].forEach(function (type) {
          var sel = P.selected[type];
          var t = tr.filter(function (x) { return x.type === type && (sel === undefined || x.index === sel); })[0];
          if (t) out.push({ type: t.type, index: t.index, extra_info: t.extra_info });
        });
        return out;
      },
      setSelectTrack: function (type, index) {
        rec('setSelectTrack', [type, index]);
        need(['PLAYING', 'PAUSED'], 'setSelectTrack');
        var ok = (P.tracks || []).some(function (t) { return t.type === type && t.index === index; });
        if (!ok) throw err('InvalidValuesError', 'no ' + type + ' track ' + index);
        P.selected[type] = index;
      },
      getVersion: function () { return 'fake-avplay-1'; },
      suspend: function () { rec('suspend', []); },
      restore: function () { rec('restore', []); },
      // for tests and the desktop run
      describe: function () {
        if (!P) return null;
        return { url: P.url, state: P.state, rect: P.rect, method: P.method, roi: P.roi, buffering: P.buffering, bytes: P.bytes,
          status: P.status, readError: P.readError, tracks: P.tracks, selected: P.selected, media: current(P), displays: P.displays.slice() };
      },
      calls: function () { return calls.slice(); },
      history: function () { return history.slice(); },
      setOpts: function (patch) { Object.keys(patch || {}).forEach(function (k) { o[k] = patch[k]; }); return o; },
      stats: function () { var c = {}; Object.keys(counts).forEach(function (k) { c[k] = counts[k]; }); return c; }
    };
    return api;
  }

  // A fake webapis.network: the calls the engine makes (Samsung Network API reference).
  function createNetwork(o) {
    o = o || {};
    var up = o.up !== false;
    var listeners = {}, seq = 0, calls = [];
    var NetworkState = { INTERNET_CONNECTED: 0, LAN_CABLE_ATTACHED: 1, LAN_CABLE_DETACHED: 2, LAN_CABLE_STATE_UNKNOWN: 3, GATEWAY_CONNECTED: 4,
      GATEWAY_DISCONNECTED: 5, WIFI_MODULE_STATE_ATTACHED: 6, WIFI_MODULE_STATE_DETACHED: 7, WIFI_MODULE_STATE_UNKNOWN: 8, INTERNET_DISCONNECTED: 9 };
    return {
      NetworkState: NetworkState,
      isConnectedToGateway: function () { calls.push('isConnectedToGateway'); return up; },
      addNetworkStateChangeListener: function (fn) { calls.push('add'); seq += 1; listeners[seq] = fn; return seq; },
      removeNetworkStateChangeListener: function (id) { calls.push('remove'); if (!listeners[id]) { var e = new Error('no listener ' + id); e.name = 'InvalidValuesError'; throw e; } delete listeners[id]; },
      set: function (v, so) {
        up = !!v;
        if (so && so.silent) return;
        var st = up ? NetworkState.GATEWAY_CONNECTED : NetworkState.GATEWAY_DISCONNECTED;
        Object.keys(listeners).forEach(function (k) { setTimeout(function () { if (listeners[k]) listeners[k](st); }, 0); });
      },
      listeners: function () { return Object.keys(listeners).length; },
      calls: function () { return calls.slice(); }
    };
  }

  // window.webapis.avplay (+ productinfo) and, with opts.tizen, a minimal window.tizen.
  function install(win, opts) {
    opts = opts || {};
    var av = createAvPlay({ opts: opts.avplay || {}, fetch: win.fetch ? win.fetch.bind(win) : null });
    win.webapis = win.webapis || {};
    win.webapis.avplay = av;
    // A page with the fake TV looks like a TV to the app, which would then load channel logos
    // from the internet (js/main.js): the PC runs stay off it.
    if (win.FTV_LOGOS === undefined) win.FTV_LOGOS = false;
    win.webapis.productinfo = win.webapis.productinfo || { getFirmware: function () { return 'fake'; }, getModel: function () { return 'fake'; } };
    if (opts.network) win.webapis.network = createNetwork(opts.network === true ? {} : opts.network);
    if (opts.tizen) {
      var launched = [];
      // hide(): the page becomes hidden (document.hidden, visibilitychange) and comes back
      // after opts.returnMs (default 3000), as the service's relaunch does on the TV
      var hidden = false;
      try { Object.defineProperty(win.document, 'hidden', { configurable: true, get: function () { return hidden; } }); } catch (e) { /* ignore */ }
      try { Object.defineProperty(win.document, 'visibilityState', { configurable: true, get: function () { return hidden ? 'hidden' : 'visible'; } }); } catch (e) { /* ignore */ }
      var flip = function (h) { hidden = h; win.document.dispatchEvent(new win.Event('visibilitychange')); };
      // opts.launchUrl: every launch is posted there (the desktop runs start the service late)
      var tell = function (via) {
        if (!opts.launchUrl || !win.fetch) return;
        win.fetch(opts.launchUrl, { method: 'POST', body: JSON.stringify({ via: via }) }).catch(function () { /* ignore */ });
      };
      var app = {
        appInfo: { id: 'Fritizen01.Fritizen' },
        hide: function () { launched.push(['hide']); flip(true); setTimeout(function () { flip(false); }, opts.returnMs || 3000); },
        exit: function () { launched.push(['exit']); }
      };
      win.tizen = {
        ApplicationControl: function (op) { this.operation = op; },
        application: {
          launchAppControl: function (ctl, id, ok) { launched.push(['appcontrol', id]); tell('appcontrol'); if (ok) setTimeout(ok, 10); },
          launch: function (id, ok) { launched.push(['launch', id]); tell('launch'); if (ok) setTimeout(ok, 10); },
          getCurrentApplication: function () { return app; }
        },
        systeminfo: {
          getPropertyValue: function (name, ok) { setTimeout(function () { ok(name === 'CPU' ? { load: 0.1 } : {}); }, 1); },
          getCapability: function () { return false; },
          getAvailableMemory: function () { return 600e6; },
          getTotalMemory: function () { return 1869.5e6; }
        },
        _launched: launched
      };
    }
    return av;
  }

  var FAKE = { createAvPlay: createAvPlay, createNetwork: createNetwork, install: install, createPsiReader: createPsiReader, tracksOf: tracksOf, MODES: MODES };
  root.FTV_FAKE = FAKE;
  if (typeof module !== 'undefined' && module.exports) module.exports = FAKE;
})(typeof self !== 'undefined' ? self : this);
