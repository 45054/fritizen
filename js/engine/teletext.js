// SPDX-License-Identifier: GPL-3.0-or-later
// FTV.createTeletext: the teletext of the playing channel, read on request (the `teletext`
// messages of docs/engine-interface.md). Reads GET /text.ts of the relay service into a
// FTV.ttx.Decoder (js/teletext/ttx.js) in the page and says when something changed. Nothing
// is asked, read or decoded unless ask() or subs() was called. Both uses, the teletext screen
// and the subtitles, share one stream and one store; the stream ends with the last of them.
// While only the subtitles are read, the store takes in no page but theirs.
// Classic script, ES2017, also loadable in Node.
//
//   var tx = FTV.createTeletext({ net, ttx, url(path), emit(message), log, now, perf, config, env,
//                                 onPage(page), onBreak(), onSubsEnd(why, error) });
//   tx.ask(tune, page)   read for this tune: { tuneId, channelId, facts, ended }, read as they
//                        fill (tune() below); page: the one the screen opens with, for `wantedMs`
//   tx.leave(why)        the screen closed, the channel stays: stop reading, keep the pages
//   tx.subs(tune, page)  read for the subtitles of this page (null: no longer): each complete copy
//                        goes to onPage; onBreak: the stream broke off and is opened again;
//                        onSubsEnd: reading for them ended by itself, `error` when it could not
//                        be read. true: reading, or waiting for the streams to be known
//   tx.end(why)          the tune is over: stop reading, forget the pages
//   tx.tune(tune)        the service answered the tune, or its facts came or changed
//   tx.view()            { channelId, state, store }
//   tx.snapshot()        counters and times (diagnostics, JSON)
//
// Why the decoder runs in the page: the viewer looks up neighbours, subpages and links among
// all pages at a key press, so the store has to be where the viewer is, and decoding a full
// service costs far less than one frame per second (docs/engine-interface.md has the figure
// and where the TV's is to be read).
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var TS = 188;

  // The teletext PID to decode: the first DVB teletext stream of the PMT, else the first other
  // one (VBI data); -1: none.
  function pidOf(facts) {
    var list = ((facts && facts.streams) || []).filter(function (s) { return s.kind === 'teletext'; });
    var dvb = list.filter(function (s) { return s.codec === 'dvb_teletext'; });
    return list.length ? (dvb[0] || list[0]).pid : -1;
  }

  FTV.createTeletext = function (deps) {
    var cfg = deps.config || {};
    var env = deps.env || {};
    var net = deps.net;
    var now = deps.now;
    var perf = deps.perf || (typeof performance !== 'undefined' && performance.now ? function () { return performance.now(); } : now);
    var log = deps.log || function () {};
    var setT = env.setTimeout || function (fn, ms) { return setTimeout(fn, ms); };
    var clearT = env.clearTimeout || function (h) { clearTimeout(h); };
    var ttx = deps.ttx || FTV.ttx || null;

    // rec: the figures of the current request; past: those of the requests before it
    // asked: for the screen; subs: the page read for the subtitles, or null. `state` is the
    // reader's; the messages and view() are about the screen only (stateNow()).
    var R = { state: 'off', asked: false, subs: null, t: null, channelId: null, dec: null, pid: -1, rec: null, past: [],
      stream: null, seq: 0, rest: null, fails: 0, detail: '',
      retry: null, notify: null, sentAt: 0, sentPages: 0, sentClock: '' };

    // ---- messages

    function clockOf(dec) { return dec && dec.clock ? String.fromCharCode.apply(null, dec.clock) : ''; }

    function reading() { return R.asked || R.subs !== null; }
    function stateNow() { return R.asked ? R.state : 'off'; }

    function say() {
      if (R.notify) { clearT(R.notify); R.notify = null; }
      R.sentAt = now();
      R.sentPages = R.dec ? R.dec.stats.pages : 0;
      R.sentClock = clockOf(R.dec);
      if (R.rec) R.rec.messages += 1;
      deps.emit({ channelId: R.channelId, state: stateNow(), pages: R.dec ? R.dec.list.length : 0, clock: R.sentClock, detail: R.detail });
    }
    function setState(state, detail) {
      R.state = state;
      R.detail = detail || '';
      if (R.asked) say();
    }
    // something in the store changed: one message per teletextNotifyMs at most
    function changed() {
      if (!R.asked || R.notify || (R.dec.stats.pages === R.sentPages && clockOf(R.dec) === R.sentClock)) return;
      var wait = R.sentAt + cfg.teletextNotifyMs - now();
      if (wait <= 0) { say(); return; }
      R.notify = setT(function () { R.notify = null; say(); }, wait);
    }

    // ---- the stream

    function open() {
      var my = ++R.seq, rec = R.rec, over = false;
      R.rest = null;
      R.dec.resync();                // whatever came before: this is a new start of the stream
      rec.opens += 1;
      var h = net.openStream({
        url: deps.url('/text.ts?tune=' + R.t.tuneId), mode: 'bytes', env: env, prefer: 'fetch',
        onData: function (chunk) { if (my === R.seq) onData(chunk); },
        onEnd: function (reason) {
          over = true;
          if (my === R.seq) onEnd(reason);
          else if (h) h.abort();
        }
      });
      if (over) return;
      R.stream = h;
      rec.via = h.via;
    }

    function onData(chunk) {
      var rec = R.rec, dec = R.dec, t0 = perf(), at = now(), lines = dec.stats.lines, buf = chunk;
      R.fails = 0;
      if (rec.firstByteMs === null) rec.firstByteMs = at - rec.at;
      rec.bytes += chunk.length;
      rec.chunks += 1;
      // the network cuts where it likes, the decoder takes whole packets
      if (R.rest) {
        buf = new Uint8Array(R.rest.length + chunk.length);
        buf.set(R.rest);
        buf.set(chunk, R.rest.length);
      }
      var whole = buf.length - buf.length % TS;
      R.rest = whole < buf.length ? buf.slice(whole) : null;
      dec.now = at;
      dec.pushTs(buf.subarray(0, whole), R.pid);
      measure(rec, at, perf() - t0, dec.stats.lines - lines);
      if (R.state === 'wait' && dec.stats.lines > lines) setState('on');
      else changed();
    }

    // decodeMs: all of it; lastSec: { ms, lines, chunks } of the last whole second; maxSecMs
    // and maxChunkMs: the worst second and the worst single chunk
    function measure(rec, at, ms, lines) {
      rec.decodeMs += ms;
      rec.lines += lines;
      if (ms > rec.maxChunkMs) rec.maxChunkMs = ms;
      var s = rec.sec;
      if (s && at - s.at >= 1000) {
        rec.lastSec = { ms: s.ms * 1000 / (at - s.at), lines: Math.round(s.lines * 1000 / (at - s.at)), chunks: s.chunks };
        if (rec.lastSec.ms > rec.maxSecMs) rec.maxSecMs = rec.lastSec.ms;
        s = null;
      }
      if (!s) s = rec.sec = { at: at, ms: 0, lines: 0, chunks: 0 };
      s.ms += ms; s.lines += lines; s.chunks += 1;
    }

    // The stream ended by itself: again after a moment, a few times in a row at most. (The end
    // of a tune comes through end(), which closes the stream first.)
    function onEnd(reason) {
      var h = R.stream, rec = R.rec;
      R.stream = null;
      if (h) h.abort();              // after an error in onData the response is still open
      // the XMLHttpRequest fallback starts a new response now and then, by design
      if (reason === 'recycle') { rec.recycles += 1; open(); return; }
      R.fails += 1;
      rec.errors.push({ at: now() - rec.at, reason: String(reason).slice(0, 200) });
      if (rec.errors.length > 10) rec.errors.shift();
      log('teletext: stream ended (' + reason + ')');
      if (R.subs !== null && deps.onBreak) deps.onBreak();
      if (R.fails > cfg.teletextRetries) {
        endSubs('not readable', String(reason));
        if (R.state !== 'off') setState('error', String(reason).slice(0, 200));
        return;
      }
      if (R.state === 'on') setState('wait');
      R.retry = setT(function () { R.retry = null; start(); }, cfg.teletextRetryMs);
    }

    function close() {
      R.seq += 1;
      if (R.retry) { clearT(R.retry); R.retry = null; }
      if (R.notify) { clearT(R.notify); R.notify = null; }
      var h = R.stream;
      R.stream = null;
      R.rest = null;
      if (h) h.abort();
    }

    // Reads as soon as the service has answered the tune and its streams are known.
    function start() {
      var t = R.t;
      if (!reading() || R.stream || R.retry || R.state === 'error' || t.tuneId === null || !t.facts) return;
      var pid = pidOf(t.facts);
      if (pid < 0) { if (R.state !== 'none') setState('none'); return; }
      R.pid = R.rec.pid = pid;
      if (R.state === 'none') setState('wait');
      open();
    }

    // ---- requests

    function ask(t, page) {
      if (R.asked && R.t === t && R.state !== 'error') { say(); return; }
      if (!t || t.ended) {
        if (R.state === 'off') say(); else end('nothing plays');
        return;
      }
      if (R.t !== t) end('another tune');
      var running = R.subs !== null && R.state !== 'error';      // read already, for the subtitles
      archive('asked again');
      R.asked = true;
      take(t);
      if (!ttx) { setState('error', 'js/teletext/ttx.js is not loaded'); return; }
      begin(/^[1-8][0-9][0-9]$/.test(page) ? page : '100');
      if (running) { say(); return; }
      setState('wait');
      start();
    }

    // What the store takes in: every page for the screen, else the subtitle page alone.
    function scope() { if (R.dec) R.dec.only = R.asked ? null : R.subs; }

    function take(t) {
      R.t = t;
      R.channelId = t.channelId;
      R.fails = 0;
    }

    // The store, and the figures of a new request; page: the one it is for.
    function begin(page) {
      var t = R.t;
      if (!R.dec) {
        R.dec = new ttx.Decoder();
        R.dec.onpage = function (pg) {
          noteTimes(pg);
          if (pg.no === R.subs && deps.onPage) deps.onPage(pg);
        };
      }
      scope();
      var rec = R.rec = { at: now(), channelId: t.channelId, tuneId: t.tuneId, wanted: page, pid: R.stream ? R.pid : null, via: R.stream ? R.stream.via : null, ended: null, ms: null,
        opens: 0, recycles: 0, bytes: 0, chunks: 0, lines: 0, messages: 0, errors: [],
        decodeMs: 0, maxChunkMs: 0, maxSecMs: 0, lastSec: null, sec: null,
        firstByteMs: null, firstPageMs: null, page100Ms: null, wantedMs: R.dec.pages[page] ? 0 : null };
      if (R.dec.pages['100']) rec.page100Ms = 0;       // still there from the request before
      if (R.dec.list.length) rec.firstPageMs = 0;
    }

    function noteTimes(pg) {
      var rec = R.rec;
      if (!rec || (rec.firstPageMs !== null && rec.page100Ms !== null && rec.wantedMs !== null)) return;
      if (!/^[1-8][0-9][0-9]$/.test(pg.no)) return;
      var ms = now() - rec.at;
      if (rec.firstPageMs === null) rec.firstPageMs = ms;
      if (pg.no === '100' && rec.page100Ms === null) rec.page100Ms = ms;
      if (pg.no === rec.wanted && rec.wantedMs === null) rec.wantedMs = ms;
    }

    function subs(t, page) {
      if (page === null) {
        if (R.subs === null) return false;
        R.subs = null;
        if (!R.asked) rest('subtitles off');
        return false;
      }
      if (!t || t.ended || !ttx) return false;
      if (R.t !== t) end('another tune');
      var running = reading() && R.state !== 'error';
      R.subs = page;
      scope();
      if (running) return true;
      archive('asked again');
      take(t);
      begin(page);
      setState('wait');
      start();
      return true;
    }

    // Nobody reads any more.
    function rest(why) {
      close();
      archive(why);
      R.state = 'off';
      R.detail = '';
    }

    // The subtitles end by themselves; the screen, if it is open, goes on.
    function endSubs(why, error) {
      if (R.subs === null) return;
      R.subs = null;
      if (!R.asked) rest(why);
      if (deps.onSubsEnd) deps.onSubsEnd(why, error || '');
    }

    function archive(why) {
      var rec = R.rec;
      if (!rec) return;
      rec.ended = why;
      rec.ms = now() - rec.at;
      R.past.push(figures(rec, R.dec));
      if (R.past.length > 4) R.past.shift();
      R.rec = null;
    }

    function leave(why) {
      if (!R.asked) return;
      R.asked = false;
      if (R.subs === null) rest(why);
      else { archive(why); begin(R.subs); }          // the subtitles read on
      say();
    }

    function end(why) {
      endSubs(why);
      leave(why);
      R.dec = null;
      R.t = null;
      R.channelId = null;
      R.pid = -1;
    }

    function tune(t) {
      if (!reading() || R.t !== t) return;
      R.rec.tuneId = t.tuneId;
      var pid = t.facts ? pidOf(t.facts) : R.pid;
      if (R.stream && pid !== R.pid && pid >= 0) {
        // the channel moved its teletext to another PID; the open stream follows by itself
        R.pid = R.rec.pid = pid;
        R.dec.resync();
      }
      start();
    }

    // ---- diagnostics

    function r2(x) { return Math.round(x * 100) / 100; }
    function figures(rec, dec) {
      var st = dec ? dec.stats : null, subs = 0;
      if (dec) Object.keys(dec.pages).forEach(function (no) { subs += dec.pages[no].nsubs; });
      return {
        at: rec.at, channelId: rec.channelId, tuneId: rec.tuneId, pid: rec.pid, via: rec.via, ended: rec.ended, ms: rec.ms === null ? now() - rec.at : rec.ms,
        opens: rec.opens, recycles: rec.recycles, errors: rec.errors.slice(), bytes: rec.bytes, chunks: rec.chunks, lines: rec.lines, messages: rec.messages,
        firstByteMs: rec.firstByteMs, firstPageMs: rec.firstPageMs, page100Ms: rec.page100Ms, wanted: rec.wanted, wantedMs: rec.wantedMs,
        decodeMs: r2(rec.decodeMs), maxChunkMs: r2(rec.maxChunkMs), maxSecMs: r2(rec.maxSecMs),
        lastSec: rec.lastSec ? { ms: r2(rec.lastSec.ms), lines: rec.lastSec.lines, chunks: rec.lastSec.chunks } : null,
        // the store, since the tune
        store: st ? { pages: dec.list.length, subpages: subs, received: st.pages, lines: st.lines, pes: st.pes, dropped: st.dropped, hamming: st.ham, parity: st.parity } : null
      };
    }

    return {
      ask: ask, leave: leave, end: end, tune: tune, subs: subs,
      view: function () { return { channelId: R.channelId, state: stateNow(), store: R.dec }; },
      snapshot: function () {
        return { state: stateNow(), detail: R.detail, reading: !!R.stream, subtitles: R.subs, current: R.rec ? figures(R.rec, R.dec) : null, past: R.past.slice() };
      }
    };
  };
  FTV.createTeletext.pidOf = pidOf;

  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.createTeletext;
})(typeof self !== 'undefined' ? self : this);
