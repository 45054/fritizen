// SPDX-License-Identifier: GPL-3.0-or-later
// FTV.createSubtitles: the subtitles chosen with `selectSubs`, from their reader to the
// `subtitle` messages of docs/engine-interface.md, sent when the picture they belong to is on
// the screen. The readers: js/engine/teletext.js for a teletext page, each complete copy of
// which is laid out as it is at that moment, and js/engine/dvbsubs.js for DVB subtitles, which
// come as pictures. Classic script, ES2017, also loadable in Node.
//
//   var subs = FTV.createSubtitles({ ttx, dvbsub, emit(message), next(message), due(pts, at, lead), area(), clock(), log, now, config, env });
//   subs.start(channelId, page)   from now on this one, `page` of its entry in `tracks.subs`;
//                                 a third argument true: DVB subtitles
//   subs.page(pg)                 the teletext reader has a complete copy of the page
//   subs.picture(pic)             the DVB reader has the next picture
//   subs.lost()                   the DVB reader missed something: it may have been the clearing one
//   subs.place()                  the picture format changed: area() may be another
//   subs.clear()                  nothing on the screen, nothing waiting (the stream broke off)
//   subs.stop(why, error)         the end; error: the stream cannot be read (goes into the message)
//   subs.snapshot()               figures and the last subtitles with their times (JSON)
//
// `emit` gets the `subtitle` messages, `next` the `subtitleNext` ones (optional).
// `due(pts, at, lead)` is the engine's: when (by its own clock) to show what carries the time
// stamp `pts` and arrived at `at`, as a rule `lead` ms before its picture: { at, by }. It is
// asked again until the time has come, because a hold of the player moves the picture and a
// rough value may become an exact one. `now` is a clock that nobody sets (the engine's mono()).
// `area()`: where on the stage the TV picture is. `clock()` is the player's, for the figures only.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var WAITING = 50;                  // copies waiting for their time, at most
  var WAITING_BYTES = 4 * 1024 * 1024;   // and the pixels of pictures among them
  var KEPT = 20;                     // the last subtitles in snapshot()
  var ASK_MS = 500;                  // `due` is asked again at least this often: it may also come to an earlier time

  FTV.createSubtitles = function (deps) {
    var cfg = deps.config || {};
    var env = deps.env || {};
    var now = deps.now;
    var ttx = deps.ttx || FTV.ttx || null;
    var dvbsub = deps.dvbsub || FTV.dvbsub || null;
    var log = deps.log || function () {};
    var setT = env.setTimeout || function (fn, ms) { return setTimeout(fn, ms); };
    var clearT = env.clearTimeout || function (h) { clearTimeout(h); };

    // A `view` is what the screen shows: the cells of a teletext page or a picture; null: nothing.
    // queue: [{ n, view, pts, at, got, limit, lead, bytes, again }], again: the newest copy that repeats
    // it; last: what the newest copy looks like, shown: what the interface has, area: where it was put;
    // limit: the timer of the time limit, which ends at `until` and is `span` long;
    // count: numbers what has something in it, shownN: the number of what is shown, told: of what the interface knows to be next (0: nothing)
    var S = { page: null, dvb: false, channelId: null, queue: [], timer: null, limit: null, until: 0, span: 0, last: null, shown: null, area: null, rec: null, bytes: 0, count: 0, shownN: 0, told: 0 };

    // The cells of a copy, or null when it shows nothing: a page without rows clears the
    // subtitle. A copy that is not a subtitle at the moment (without C6 it would cover the whole
    // picture) or that asks not to be displayed (C10) shows nothing either.
    function cellsOf(pg) {
      if (!pg.subtitle || pg.inhibit) return null;
      var c = ttx.layout(pg, ttx.newCells(), null), i;
      for (i = 0; i < c.att.length; i++) if (!(c.att[i] & ttx.A.CLEAR)) return { chr: c.chr, att: c.att };
      return null;
    }
    function same(a, b) {
      if (!a || !b) return a === b;
      if (S.dvb) return dvbsub.same(a, b);
      for (var i = 0; i < a.chr.length; i++) if (a.chr[i] !== b.chr[i] || a.att[i] !== b.att[i]) return false;
      return true;
    }

    function messageOf(view, n, area) {
      var m = { channelId: S.channelId, page: S.page, cells: S.dvb ? null : view };
      if (S.dvb) m.picture = view ? { width: view.width, height: view.height, area: area, regions: view.regions } : null;
      if (view) m.n = n;
      return m;
    }
    function say(view, error) {
      S.shown = view;
      S.area = S.dvb && view && deps.area ? deps.area() : null;
      var m = messageOf(view, S.shownN, S.area);
      if (error) m.error = String(error).slice(0, 200);
      deps.emit(m);
    }

    // The first of those waiting that has something in it, whenever that is another one.
    function sayNext() {
      if (!deps.next) return;
      var q = null, i;
      for (i = 0; i < S.queue.length && !q; i++) if (S.queue[i].view) q = S.queue[i];
      if ((q ? q.n : 0) === S.told) return;
      S.told = q ? q.n : 0;
      deps.next(messageOf(q ? q.view : null, S.told, S.dvb && deps.area ? deps.area() : null));
    }

    function page(pg) {
      if (S.page === null || S.dvb || pg.no !== S.page) return;
      take({ view: cellsOf(pg), pts: pg.pts === undefined ? null : pg.pts, at: pg.t, got: now(), limit: cfg.subsMaxMs, lead: 0, bytes: 0 });
    }

    // The page time-out is how long the broadcaster lets a picture stand that nothing follows.
    function picture(pic) {
      if (S.page === null || !S.dvb) return;
      var bytes = 0;
      pic.regions.forEach(function (r) { bytes += r.pix.length; });
      take({ view: pic.regions.length ? pic : null, pts: pic.pts, at: pic.t, got: now(), limit: pic.timeout ? pic.timeout * 1000 : cfg.subsMaxMs, lead: cfg.subsDvbLeadMs, bytes: bytes });
    }

    function take(q) {
      S.rec.copies += 1;
      if (same(q.view, S.last)) {
        // sent again: it stays, and its time limit starts anew
        if (S.queue.length) S.queue[S.queue.length - 1].again = { pts: q.pts, at: q.at, lead: q.lead, limit: q.limit };
        else if (q.view) stay(q);
        return;
      }
      S.last = q.view;
      if (q.view) q.n = S.count += 1;
      S.bytes += q.bytes;
      while (S.queue.length && (S.queue.length >= WAITING || S.bytes > WAITING_BYTES)) S.bytes -= S.queue.shift().bytes;
      S.queue.push(q);
      if (!S.timer) next(); else sayNext();
    }

    function next() {
      while (S.queue.length) {
        var q = S.queue[0], due = deps.due(q.pts, q.at, q.lead), wait = due.at - now();
        if (wait >= 1) {
          S.timer = setT(function () { S.timer = null; next(); }, Math.min(wait, ASK_MS));
          sayNext();
          return;
        }
        S.queue.shift();
        S.bytes -= q.bytes;
        show(q, due);
      }
      sayNext();
    }

    function show(q, due) {
      var rec = S.rec, t = now(), late = Math.round(t - due.at);
      if (q.view) rec.shown += 1; else rec.cleared += 1;
      if (late > rec.maxLateMs) rec.maxLateMs = late;
      rec.last.push({ text: !!q.view, pts: q.pts === null ? null : Math.round(q.pts), at: q.at, completeMs: q.got - q.at,
        delayMs: Math.round(due.at - q.at), by: due.by, lateMs: late, shownAt: t, clock: deps.clock ? deps.clock() : null });
      if (rec.last.length > KEPT) rec.last.shift();
      if (!q.view) armLimit(0); else if (q.again) stay(q.again); else armLimit(q.limit);
      if (q.view) S.shownN = q.n;
      if (!same(q.view, S.shown)) say(q.view);
      else S.shown = q.view;
    }

    // The limit of what is shown, by its newest copy: a picture's counts from when that one is due.
    function stay(q) { armLimit(q.limit, S.dvb ? Math.max(0, deps.due(q.pts, q.at, q.lead).at - now()) : 0); }

    // The copy that clears a subtitle can be lost on the way, and some channels send no other
    // until the next subtitle. ms: how long what is shown may stay, 0: nothing is; from: in so many ms.
    function armLimit(ms, from) {
      if (S.limit) { clearT(S.limit); S.limit = null; }
      if (!ms) return;
      S.span = ms;
      ms += from || 0;
      S.until = now() + ms;
      S.limit = setT(function () {
        S.limit = null;
        S.rec.expired += 1;
        if (!S.queue.length) S.last = null;          // else it is the newest of those waiting
        say(null);
      }, ms);
    }

    // The page time-out is for a picture that the broadcaster means to stand (65 s on some channels),
    // so it holds while nothing is missing. After a loss the clearing set may be what is missing: the
    // newest picture, which it would have cleared, gets the limit of all subtitles, counted as its own.
    // It is not taken away at once: mostly it has just appeared or still waits, and what was lost may
    // have been anything.
    function lost() {
      if (S.page === null || !S.dvb) return;
      var q = S.queue[S.queue.length - 1], over = S.span - cfg.subsMaxMs;
      if (q) { q.limit = Math.min(q.limit, cfg.subsMaxMs); if (q.again) q.again.limit = Math.min(q.again.limit, cfg.subsMaxMs); }
      else if (S.limit && over > 0) { armLimit(Math.max(1, S.until - over - now())); S.span = cfg.subsMaxMs; }
    }

    function place() {
      if (S.page === null || !S.dvb || !S.shown || !deps.area || String(deps.area()) === String(S.area)) return;
      say(S.shown);
    }

    function clear() {
      if (S.page === null) return;
      if (S.timer) { clearT(S.timer); S.timer = null; }
      armLimit(0);
      S.queue = [];
      S.bytes = 0;
      S.last = null;
      if (S.shown) say(null);
      sayNext();
    }

    function start(channelId, no, dvb) {
      stop('another page');
      S.page = no;
      S.dvb = !!dvb;
      S.channelId = channelId;
      S.rec = { at: now(), channelId: channelId, page: no, ended: null, copies: 0, shown: 0, cleared: 0, expired: 0, maxLateMs: 0, last: [] };
    }

    function stop(why, error) {
      if (S.page === null) return;
      clear();
      if (error) { log('subtitles: page ' + S.page + ' ended (' + error + ')'); say(null, error); }
      S.rec.ended = why;
      S.page = null;
      S.channelId = null;
    }

    return {
      start: start, page: page, picture: picture, lost: lost, place: place, clear: clear, stop: stop,
      // the running or the last use: copies received, subtitles shown, cleared, taken away by the
      // time limit; last[]: { text (false: a clearing copy), pts, at (arrival in the page),
      // completeMs (until the page was complete), delayMs (arrival to due) and by what it was
      // reckoned, lateMs (due to shown), shownAt, clock (the player's at that moment) }
      snapshot: function () { return S.rec ? Object.assign({}, S.rec, { on: S.page !== null, waiting: S.queue.length, last: S.rec.last.slice() }) : null; }
    };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.createSubtitles;
})(typeof self !== 'undefined' ? self : this);
