// SPDX-License-Identifier: GPL-3.0-or-later
// The channel worker of the real engine: runs channel_core (js/core.js, wasm/channel_core.wasm)
// off the page's thread. Fed with the M3U texts (the page fetches them) and with the table
// packets of the service's /tables.ts (PIDs 0, 16, 17, 18, 20), it builds the channel list and
// the now/next it reads on the way. Classic script, ES2017.
//
// Two ways to run, same code:
//   - as a Worker: `new Worker('js/engine.worker.js')`; the script loads core.js and
//     engine/net.js with importScripts and answers postMessage;
//   - in the page (fallback when a Worker cannot be created, and in tests):
//     `FTV.createChannelWorker(post, deps)` returns `handle(message)`.
//
// Page -> worker (each may carry `id`; the answer is { type: 'reply', id, ok, result, error }):
//   { type: 'init', wasm: ArrayBuffer, readMs, keepEveryMs }  -> reply { abi }
//     (readMs: how long a tables session reads, default 11000; keepEveryMs: the least time
//     between two unasked `keep` messages, default 300000)
//   { type: 'plan', box, settings: { separate, radio } }     -> reply planLists(...)
//   { type: 'build', lists: { tv, hd, sd, radio }, settings } -> reply { channels, lists, muxes, duplicates, order }
//     (settings.numbers: by the operator's channel numbers; order: channel_core's answer to that)
//     (each channel's `logo` = where its logo may be, js/logo-names.js)
//   { type: 'tables', channelId, url, tuneId }   read the tables stream for this channel's multiplex
//   { type: 'tables', mux, url, tuneId }         the same for a multiplex by its key (the sweep)
//   { type: 'feed', bytes: ArrayBuffer }         table packets from the page (when the worker cannot read)
//   { type: 'untables', reason }                 end the tables session now
//   { type: 'epgFor', channelId }                -> reply epgFor(channelId)
//   { type: 'nextScan', retryAt: { '<mux key>': ms } }  -> reply { mux, scanUrl, fallbackUrl, reason, pending } | null
//   { type: 'import', bytes: ArrayBuffer }       a snapshot of `keep`, before the first build or, when
//                                                it came late, at any time: what was read by then stays
//                                                -> reply { services, channels, muxes } (error BAD_SNAPSHOT)
//   { type: 'keep' }                             send `keep` now if programme data changed since the last one
// Worker -> page, unasked:
//   { type: 'epg', channelId, status, events: [{ start, end, title, desc, marks? }] }  (engine-interface `epg`)
//   { type: 'tables', event: 'open' | 'end', tuneId, via, status, reason, bytes, packets, ms, changes, complete, mux, read }
//   { type: 'keep', bytes: ArrayBuffer, at, muxes, read, ms, imported }  the programme data to keep
//     across starts (channel_core's snapshot; `read` of `muxes` multiplexes were read at some time;
//     ms: what making it took; imported: a snapshot was imported before, so this one holds that too):
//     after a tables session that changed something, at most every keepEveryMs, when asked, and
//     again after an import that came later than the first of them
//   { type: 'log', text }
//
// A tables session reads for readMs (11 s), on `untables` less, and ends when the stream ends.
// Why 11 s: the box's multiplexes repeat the programme tables of the next days about every
// 10 s (five recordings, 2026-12-17: every section with a programme of the next 36 hours had
// come after 7.7 to 10.6 s, one late section apart; now/next after 2 to 4 s; gaps of up to 9 s
// between two new sections, so "nothing new for a while" is no end). channel_core's own end of
// a scan (now/next of every channel, 8 s at most) is reported as `complete` and no longer ends
// the session: it would cut the later programmes off.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  var EPG_MAX = 8;
  var READ_MS = 11000;
  var KEEP_EVERY_MS = 300000;

  FTV.createChannelWorker = function (post, deps) {
    deps = deps || {};
    var now = deps.now || function () { return Date.now(); };
    var env = deps.env || null;
    var setT = (env && env.setTimeout) || function (fn, ms) { return setTimeout(fn, ms); };
    var clearT = (env && env.clearTimeout) || function (h) { clearTimeout(h); };
    var loadCore = deps.loadCore || FTV.loadCore;
    var logoNames = deps.logoNames !== undefined ? deps.logoNames : (FTV.logoNames || null);   // js/logo-names.js
    var net = deps.net || FTV.net;
    var epgTickMs = deps.epgTickMs || 30000;

    var core = null;
    var channelIds = [];
    var sent = {};          // channelId -> signature of the last epg message
    var firstEnd = {};      // channelId -> end of the first programme sent
    var T = null;           // tables session
    var tick = null;
    var readMs = deps.readMs || READ_MS;
    var keepEveryMs = deps.keepEveryMs !== undefined ? deps.keepEveryMs : KEEP_EVERY_MS;
    var dirty = false;      // programme data changed since the last `keep`
    var keptAt = null;      // when the last `keep` was sent
    var keepTimer = null;
    var imported = false;   // a snapshot was imported

    function log(text) { post({ type: 'log', text: String(text).slice(0, 300) }); }
    function errOf(e) {
      return { code: e && e.code ? e.code : 'INTERNAL', detail: e && e.detail ? String(e.detail) : '', message: e && e.message ? String(e.message).slice(0, 300) : String(e) };
    }
    function reply(m, result) { if (m.id !== undefined) post({ type: 'reply', id: m.id, ok: true, result: result }); }
    // The module stopped (a trap in channel_core; js/core.js refuses every call from then on):
    // said once, so that the page can load it again.
    var crashed = false;
    function crash(e, during) {
      var x = errOf(e);
      if (x.code !== 'CORE_CRASHED' || crashed) return;
      crashed = true;
      post({ type: 'crashed', during: during, detail: String(x.message || '').slice(0, 200) });
    }
    // the stop is said before the answer: the page ends every open call with it, this one too
    function replyErr(m, e) {
      crash(e, m.type);
      if (m.id !== undefined) post({ type: 'reply', id: m.id, ok: false, error: errOf(e) }); else log(m.type + ': ' + errOf(e).message);
    }
    function needCore() {
      if (!core) { var e = new Error('channel_core not loaded'); e.code = 'NOT_READY'; throw e; }
      return core;
    }

    // ---- epg

    function publish(channelId, t) {
      var r;
      try { r = core.epgFor(channelId, t, EPG_MAX); } catch (e) { crash(e, 'epg'); return; }
      var events = (r.events || []).map(function (e) {
        var p = { start: e.start, end: e.end, title: e.title || '', desc: e.desc || '' };
        if (e.marks) p.marks = e.marks;
        return p;
      });
      var sig = r.status + '|' + events.map(function (e) { return e.start + '-' + e.end + '-' + e.title + (e.marks ? JSON.stringify(e.marks) : ''); }).join(',');
      if (sig === (sent[channelId] || 'none|')) return;
      sent[channelId] = sig;
      firstEnd[channelId] = events.length ? events[0].end : null;
      post({ type: 'epg', channelId: channelId, status: r.status, events: events });
    }

    function publishChanged(changes, t) {
      var seen = Object.create(null);   // by channel id: an id is a key like any other
      for (var i = 0; i < changes.length; i++) {
        var c = changes[i];
        if (c.type === 'epg' && c.channelId && !seen[c.channelId]) { seen[c.channelId] = true; publish(c.channelId, t); }
      }
    }

    // What the core knows of the list's channels already (kept data, a list loaded again).
    function publishKnown(t) {
      for (var i = 0; i < channelIds.length; i++) {
        var st = null;
        try { st = core.epgFor(channelIds[i], t, 1); } catch (e) { st = null; }
        if (st && st.status !== 'none') publish(channelIds[i], t);
      }
    }

    // Programmes end: a channel whose first programme has ended is sent again.
    function armTick() {
      if (tick) return;
      tick = setT(function () {
        tick = null;
        if (!core) return;
        var t = now();
        Object.keys(firstEnd).forEach(function (id) {
          var end = firstEnd[id];
          if (end !== null && end <= t) publish(id, t);
        });
        armTick();
      }, epgTickMs);
      if (tick && typeof tick.unref === 'function') tick.unref();
    }

    // ---- tables session

    function check() {
      if (!T || !core) return;
      if (now() - T.t0 >= readMs) finish('read');
    }

    // ---- the programme data to keep

    // how many multiplexes the list has and how many of them were read at some time
    function counts(t) {
      var st = core.muxStatus(t);
      var read = 0;
      for (var i = 0; i < st.length; i++) if (typeof st[i].lastScan === 'number') read++;
      return { muxes: st.length, read: read };
    }

    function sendKeep() {
      if (keepTimer) { clearT(keepTimer); keepTimer = null; }
      if (!core || !dirty) return;
      var t = now();
      var bytes, c;
      try {
        // the multiplex of a running session counts as read when the session ends; until
        // then the snapshot has its programmes and its last reading's time
        bytes = core.exportBytes();
        c = counts(t);
      } catch (e) { log('keep: ' + errOf(e).message); crash(e, 'keep'); return; }
      dirty = false;
      keptAt = t;
      post({ type: 'keep', bytes: bytes.buffer, at: t, muxes: c.muxes, read: c.read, ms: now() - t, imported: imported }, [bytes.buffer]);
    }

    function keepSoon() {
      if (!dirty || keepTimer) return;
      var wait = keptAt === null ? 0 : keptAt + keepEveryMs - now();
      if (wait <= 0) { sendKeep(); return; }
      keepTimer = setT(function () { keepTimer = null; sendKeep(); }, wait);
      if (keepTimer && typeof keepTimer.unref === 'function') keepTimer.unref();
    }

    function feedBytes(bytes) {
      if (!T || !core) return;
      var t = now();
      var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      // keep whole TS packets; a chunk boundary may split one
      var data = u8;
      if (T.rest && T.rest.length) {
        data = new Uint8Array(T.rest.length + u8.length);
        data.set(T.rest, 0);
        data.set(u8, T.rest.length);
      }
      var whole = data.length - (data.length % 188);
      T.rest = whole < data.length ? data.slice(whole) : null;
      if (!whole) return;
      T.bytes += whole;
      var changes;
      try { changes = core.feed(whole === data.length ? data : data.subarray(0, whole), t); } catch (e) { if (!crashed) log('feed: ' + errOf(e).message); crash(e, 'feed'); return; }
      if (changes.length) {
        T.changes += changes.length;
        publishChanged(changes, t);
        for (var i = 0; i < changes.length; i++) {
          if (changes[i].type === 'mux' && changes[i].complete) T.complete = true;
          if (changes[i].type === 'numbers') log('channel numbers of the network: ' + changes[i].count + ', for the next channel list');
        }
      }
      check();
    }

    function finish(reason) {
      var s = T;
      if (!s) return;
      T = null;
      if (s.timer) clearT(s.timer);
      if (s.h) s.h.abort();
      var t = now();
      try { core.untune(t); } catch (e) { /* no session */ }
      // untune may settle statuses (a multiplex counts as scanned now)
      for (var i = 0; i < s.channels.length; i++) publish(s.channels[i], t);
      // read: channel_core counts the multiplex as read by this session (its tables came and
      // named its services); without that the next sweep takes it again
      var read = false;
      try {
        var st = core.muxStatus(t);
        for (var k = 0; k < st.length; k++) if (st[k].key === s.mux) { read = typeof st[k].lastScan === 'number' && st[k].lastScan >= s.t0 - 1000; break; }
      } catch (e) { read = false; }
      post({ type: 'tables', event: 'end', tuneId: s.tuneId, via: s.via, status: s.status, reason: reason, bytes: s.bytes,
        packets: Math.floor(s.bytes / 188), ms: t - s.t0, changes: s.changes, complete: !!s.complete, mux: s.mux, read: read });
      armTick();
      if (s.changes) { dirty = true; keepSoon(); }
    }

    // The channels of the core's session, null: it has none.
    function tunedChannels(t) {
      try {
        var st = core.muxStatus(t);
        for (var i = 0; i < st.length; i++) if (st[i].tuned) return (st[i].channels || []).map(function (x) { return typeof x === 'string' ? x : x.id; });
      } catch (e) { /* as none */ }
      return null;
    }

    function startTables(m) {
      if (T) finish('replaced');
      var c = needCore();
      var t = now();
      var tuned = c.tune(m.mux !== undefined ? m.mux : m.channelId, t);
      if (m.mux !== undefined && tuned.mux !== m.mux) { try { c.untune(t); } catch (e) { /* no session */ } var bad = new Error('no such multiplex: ' + m.mux); bad.code = 'UNKNOWN_MUX'; throw bad; }
      T = { channelId: m.channelId === undefined ? null : m.channelId, tuneId: m.tuneId, mux: tuned.mux, t0: t, bytes: 0, changes: 0, rest: null, complete: false,
        h: null, via: m.url ? 'worker' : 'page', status: null, timer: null, channels: tunedChannels(t) || [] };
      var s = T;
      (function loop() {
        s.timer = setT(function () { if (T === s) { check(); if (T === s) loop(); } }, 500);
      }());
      if (m.url) {
        s.h = net.openStream({
          url: m.url, mode: 'bytes', env: env, prefer: 'fetch',
          onOpen: function (status) { if (T === s) { s.status = status; post({ type: 'tables', event: 'open', tuneId: s.tuneId, via: s.h ? s.h.via : null, status: status }); } },
          onData: function (chunk) { if (T === s) feedBytes(chunk); },
          onEnd: function (reason) { if (T === s && reason !== 'aborted') finish('stream ' + reason); }
        });
        s.via = 'worker/' + s.h.via;
      }
      return { mux: tuned.mux, channels: s.channels.length };
    }

    // ---- messages

    return function handle(m) {
      if (!m || typeof m.type !== 'string') return;
      try {
        switch (m.type) {
          case 'init':
            if (typeof m.readMs === 'number' && m.readMs > 0) readMs = m.readMs;
            if (typeof m.keepEveryMs === 'number' && m.keepEveryMs >= 0) keepEveryMs = m.keepEveryMs;
            loadCore(m.wasm).then(function (c) { core = c; reply(m, { abi: 1 }); }, function (e) { replyErr(m, e); });
            return;
          case 'plan':
            reply(m, needCore().planLists(m.box, m.settings || {}));
            return;
          case 'build': {
            var r = needCore().buildChannels(m.lists || {}, m.settings || {}, now());
            // Where a channel's logo may be is made from its name here, not in the core.
            for (var n = 0; n < r.channels.length; n++) r.channels[n].logo = logoNames ? logoNames.candidates(r.channels[n].name, r.channels[n].kind) : [];
            channelIds = r.channels.map(function (c) { return c.id; });
            sent = {};
            firstEnd = {};
            reply(m, { channels: r.channels, lists: r.lists, muxes: r.muxes.length, duplicates: r.duplicates, order: r.order || null });
            var t = now();
            // a tables session goes on with the new list, unless its multiplex is not in it
            if (T) {
              var tuned = tunedChannels(t);
              if (tuned) T.channels = tuned; else finish('list');
            }
            publishKnown(t);
            return;
          }
          case 'tables':
            reply(m, startTables(m));
            return;
          case 'feed':
            if (m.bytes) feedBytes(m.bytes);
            return;
          case 'untables':
            finish(m.reason || 'untables');
            reply(m, null);
            return;
          case 'epgFor':
            reply(m, needCore().epgFor(m.channelId, now(), EPG_MAX));
            return;
          case 'nextScan':
            reply(m, needCore().nextScan(now(), m.retryAt || {}));
            return;
          case 'import': {
            var counted = needCore().importStore(m.bytes, now());
            imported = true;
            reply(m, counted);
            publishKnown(now());
            // the page does not store a `keep` from before it: again, with both in it
            if (keptAt !== null) { dirty = true; sendKeep(); }
            return;
          }
          case 'keep':
            sendKeep();
            reply(m, null);
            return;
          case 'session':
            reply(m, { tables: T ? { tuneId: T.tuneId, mux: T.mux, bytes: T.bytes, changes: T.changes, via: T.via } : null, core: core ? core.session() : null });
            return;
          default:
            replyErr(m, { code: 'BAD_MESSAGE', message: 'unknown worker message: ' + m.type });
        }
      } catch (e) { replyErr(m, e); }
    };
  };

  // Worker scope: load the core and the network helpers next to this file and answer messages.
  var inWorker = typeof root.importScripts === 'function' && typeof root.postMessage === 'function' &&
    typeof root.document === 'undefined';
  if (inWorker) {
    root.importScripts('core.js', 'logo-names.js', 'engine/net.js');
    var handle = FTV.createChannelWorker(function (m, transfer) { root.postMessage(m, transfer || []); }, {});
    root.onmessage = function (e) { handle(e.data); };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.createChannelWorker;
})(typeof self !== 'undefined' ? self : this);
