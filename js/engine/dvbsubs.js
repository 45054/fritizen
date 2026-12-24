// SPDX-License-Identifier: GPL-3.0-or-later
// FTV.createDvbSubs: the DVB subtitles of the playing channel, read while one of them is chosen
// (`selectSubs`, docs/engine-interface.md). Reads GET /subs.ts of the relay service into a
// FTV.dvbsub.Decoder (js/dvbsub/dvbsub.js) in the page and hands its pictures on; when one is
// shown is js/engine/subtitles.js's. Classic script, ES2017, also loadable in Node.
//
//   var dv = FTV.createDvbSubs({ net, dvbsub, url(path), log, now, perf, config, env,
//                                onPicture(picture), onLost(), onBreak(), onEnd(why, error) });
//   dv.start(tune, track)   read this entry of `tracks.subs` (kind 'dvb'). false: not possible
//   dv.stop(why)            no longer; the caller's own wish, so without onEnd
//   dv.snapshot()           counters and times of the last use (diagnostics, JSON)
//
// onLost: packets are missing, and what they carried is not known; onBreak: the stream broke off and is opened again; onEnd: it could not be, reading is over.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var TS = 188;

  FTV.createDvbSubs = function (deps) {
    var cfg = deps.config || {};
    var env = deps.env || {};
    var now = deps.now;
    var perf = deps.perf || (typeof performance !== 'undefined' && performance.now ? function () { return performance.now(); } : now);
    var log = deps.log || function () {};
    var setT = env.setTimeout || function (fn, ms) { return setTimeout(fn, ms); };
    var clearT = env.clearTimeout || function (h) { clearTimeout(h); };
    var lib = deps.dvbsub || FTV.dvbsub || null;

    var R = { t: null, track: null, dec: null, rec: null, stream: null, seq: 0, rest: null, fails: 0, retry: null };

    function open() {
      var my = ++R.seq, over = false;
      R.rest = null;
      R.dec.resync();
      R.rec.opens += 1;
      var h = deps.net.openStream({
        url: deps.url('/subs.ts?tune=' + R.t.tuneId), mode: 'bytes', env: env, prefer: 'fetch',
        onData: function (chunk) { if (my === R.seq) onData(chunk); },
        onEnd: function (reason) {
          over = true;
          if (my === R.seq) onEnd(reason);
          else if (h) h.abort();
        }
      });
      if (!over) R.stream = h;
    }

    function onData(chunk) {
      var rec = R.rec, t0 = perf(), buf = chunk;
      R.fails = 0;
      rec.bytes += chunk.length;
      // the network cuts where it likes, the decoder takes whole packets
      if (R.rest) {
        buf = new Uint8Array(R.rest.length + chunk.length);
        buf.set(R.rest);
        buf.set(chunk, R.rest.length);
      }
      var whole = buf.length - buf.length % TS;
      R.rest = whole < buf.length ? buf.slice(whole) : null;
      R.dec.now = now();
      R.dec.pushTs(buf.subarray(0, whole), R.track.pid);
      var ms = perf() - t0;
      rec.decodeMs += ms;
      if (ms > rec.maxChunkMs) rec.maxChunkMs = ms;
    }

    // The stream ended by itself: again after a moment, a few times in a row at most.
    function onEnd(reason) {
      var h = R.stream;
      R.stream = null;
      if (h) h.abort();
      if (reason === 'recycle') { open(); return; }        // the XMLHttpRequest fallback, by design
      R.fails += 1;
      R.rec.errors.push({ at: now() - R.rec.at, reason: String(reason).slice(0, 200) });
      if (R.rec.errors.length > 10) R.rec.errors.shift();
      log('DVB subtitles: stream ended (' + reason + ')');
      if (deps.onBreak) deps.onBreak();
      if (R.fails > cfg.teletextRetries) {
        stop('not readable');
        if (deps.onEnd) deps.onEnd('not readable', String(reason));
        return;
      }
      R.retry = setT(function () { R.retry = null; open(); }, cfg.teletextRetryMs);
    }

    function start(t, track) {
      stop('another one');
      if (!lib || !t || t.ended || t.tuneId === null) return false;
      R.t = t;
      R.track = track;
      R.fails = 0;
      R.dec = new lib.Decoder({ page: track.composition, ancillary: track.ancillary });
      R.dec.onpicture = function (pic) { deps.onPicture(pic); };
      R.dec.onlost = function () { if (deps.onLost) deps.onLost(); };
      R.rec = { at: now(), channelId: t.channelId, tuneId: t.tuneId, pid: track.pid, page: track.page, ended: null, opens: 0, bytes: 0, decodeMs: 0, maxChunkMs: 0, errors: [], stats: R.dec.stats };
      open();
      return true;
    }

    function stop(why) {
      if (!R.t) return;
      R.seq += 1;
      if (R.retry) { clearT(R.retry); R.retry = null; }
      var h = R.stream;
      R.stream = null;
      R.rest = null;
      R.t = null;
      R.track = null;
      R.dec = null;                  // with its memory for the regions
      R.rec.ended = why;
      if (h) h.abort();
    }

    function r2(x) { return Math.round(x * 100) / 100; }
    return {
      start: start, stop: stop,
      // stats: the decoder's counters. decodeMs: all of it, maxChunkMs: the worst single chunk
      snapshot: function () {
        return R.rec ? Object.assign({}, R.rec, { reading: !!R.stream, decodeMs: r2(R.rec.decodeMs), maxChunkMs: r2(R.rec.maxChunkMs), errors: R.rec.errors.slice(), stats: Object.assign({}, R.rec.stats) }) : null;
      }
    };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.createDvbSubs;
})(typeof self !== 'undefined' ? self : this);
