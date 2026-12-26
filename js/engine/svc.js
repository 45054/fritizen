// SPDX-License-Identifier: GPL-3.0-or-later
// FTV.createServiceClient: the page side of the relay service (service/, docs/service-interface.md
// sections 9 and 10). Starts the service, waits until it answers, reads its event stream, and
// watches it: two failed pings in a row or an event stream silent for 12 s count as a dead
// service, which is then launched again. Classic script, ES2017, also loadable in Node.
//
//   var svc = FTV.createServiceClient({ config, env, tizen, log, onEvent, onLost, onBack, now, hidden, early });
//       onLost(why): the service stopped answering (it is being started again)
//       onBack({ restarted, startedAt, via }): it answers again, or it was restarted underneath
//       early: { at, launch: Promise<launch result> } of FTV.launchService at page load (the
//              first start() takes it instead of launching again)
//   svc.start()                  -> Promise<{ ok, afterMs, launched, startedAt, error }>
//   svc.tune(url, opts)          opts (optional): { mode, psi, latm, text, fill, reuse } of POST /tune
//   svc.setBox(host)             POST /box; svc.box() is the address the service last named
//                                (null: not known), svc.forgetBox() makes the next tune name it again
//   svc.find()                   POST /find: the FRITZ! devices with DVB-C that answer a search
//   svc.stop(reason) / svc.quit(reason)     -> Promise<FTV.net.request result>
//   svc.status() / svc.describe() / svc.facts() / svc.timing() / svc.ping()
//   svc.wake()                   the page is visible again: ping now, reset the silence clock
//   svc.ending()                 { at, why } while a service that said it ends is not replaced yet
//   svc.close()                  stop the watchdog and the event stream
//   svc.reset()                  closes the client for good and has the service forget what it
//                                holds (POST /reset) -> Promise<{ ok, how: 'reset' | 'absent' | 'failed', error }>;
//                                no request leaves after it: one with the page's key would hand
//                                the service that key again
//   svc.snapshot()               what happened so far (diagnostics, JSON)
//   FTV.launchService(tizen, appId) -> Promise<[{ how, ok, error, ms, at }, ...]>   one launch
//       (launchAppControl, and tizen.application.launch only when that failed), no polling
//
// A service that ends itself (POST /quit, its idle exit, onExit/onStop) says so first on its event
// stream: state idle with the reason "shutdown: ...". Measured on the TV (round C, 2026-12-19): it
// ended its streams at once but went on answering on the connections already open for about
// 0.8 s (Node 12 keeps them after the server is closed: /ping and /status with the old start
// time, a new /events with a hello in state idle), and those connections were reset 1.1 s after
// the shutdown. So from that state on (S.going) no event stream is opened to it, an answer with
// its start time does not count as an answer, and once it is gone (a ping without an answer at
// least serviceEndWaitMs after the shutdown, or serviceEndMaxMs in any case) it counts as lost:
// a new one is launched at once (no second failed ping needed) and onBack reports it.
//
// Service start (measured on the TV, spike S4): launchAppControl with the operation
// http://tizen.org/appcontrol/operation/service and the service's application id succeeds in
// about 0.16 s; the service answers on 127.0.0.1 1.3-1.6 s after that. `tizen.application.launch`
// is the fallback. http://tizen.org/feature/web.service reports false on that TV although the
// service runs, so nothing here asks for it. Launching a running service again is harmless: its
// onRequest only logs (service/main.js).
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  function errOf(e) {
    if (FTV.net && FTV.net.errText) return FTV.net.errText(e);
    return e && e.message ? String(e.message) : String(e);
  }

  // One launch of the service application: launchAppControl with the service operation, and
  // tizen.application.launch when that fails. Never rejects.
  function launchService(tizen, appId, how, timers) {
    var setT = (timers && timers.setTimeout) || function (fn, ms) { return setTimeout(fn, ms); };
    var nowFn = (timers && timers.now) || function () { return Date.now(); };
    function one(kind) {
      return new Promise(function (resolve) {
        var t = nowFn();
        var done = false;
        function cb(ok, e) {
          if (done) return;
          done = true;
          resolve({ how: kind, ok: ok, error: e ? errOf(e) : null, ms: nowFn() - t, at: t });
        }
        setT(function () { cb(false, 'no callback within 6000 ms'); }, 6000);
        try {
          if (kind === 'appcontrol') {
            tizen.application.launchAppControl(new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/service'),
              appId, function () { cb(true); }, function (e) { cb(false, e); });
          } else {
            tizen.application.launch(appId, function () { cb(true); }, function (e) { cb(false, e); });
          }
        } catch (e) { cb(false, e); }
      });
    }
    if (how) return one(how);
    return one('appcontrol').then(function (r) {
      if (r.ok) return [r];
      return one('launch').then(function (r2) { return [r, r2]; });
    });
  }
  FTV.launchService = function (tizen, appId, timers) { return launchService(tizen, appId, null, timers); };

  // The page's key for the relay service (docs/service-interface.md, "Who may ask"): the
  // service on the TV answers only requests that carry it, and takes the first one it sees.
  // It is made once and kept in the app's localStorage, so that a page started again finds a
  // service that is still running. Without usable storage it lives as long as the page.
  var KEY_NAME = 'ftv.relay.key';
  var KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
  function randomKey(root) {
    var a = [], i;
    try {
      var u = new Uint8Array(24);
      root.crypto.getRandomValues(u);
      for (i = 0; i < u.length; i++) a.push(u[i]);
    } catch (e) {
      for (i = 0; i < 24; i++) a.push(Math.floor(Math.random() * 256));
    }
    return a.map(function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
  }
  FTV.serviceKey = function (root) {
    var v = null;
    try { v = root.localStorage.getItem(KEY_NAME); } catch (e) { v = null; }
    if (typeof v === 'string' && KEY_RE.test(v)) return v;
    v = randomKey(root);
    try { root.localStorage.setItem(KEY_NAME, v); } catch (e) { /* kept for this page only */ }
    return v;
  };

  FTV.createServiceClient = function (deps) {
    var cfg = deps.config;
    var env = deps.env || null;
    var net = deps.net || FTV.net;
    var now = deps.now || function () { return Date.now(); };
    var setT = (env && env.setTimeout) || function (fn, ms) { return setTimeout(fn, ms); };
    var clearT = (env && env.clearTimeout) || function (h) { clearTimeout(h); };
    var log = deps.log || function () {};
    var onEvent = deps.onEvent || function () {};
    var onLost = deps.onLost || function () {};
    var onBack = deps.onBack || function () {};
    var tizen = deps.tizen || null;
    var hidden = deps.hidden || function () { return false; };
    var base = cfg.serviceBase;
    var key = typeof cfg.serviceKey === 'string' && KEY_RE.test(cfg.serviceKey) ? cfg.serviceKey : null;
    // A service URL: base + path (which may have a query), with the page's key when there is one.
    function url(path) { return base + path + (key ? (path.indexOf('?') < 0 ? '?' : '&') + 'k=' + key : ''); }

    var S = {
      ready: false, startedAt: null, starting: null, closed: false, backPending: false, backRestarted: false,
      launches: [], starts: [], restarts: 0, lost: [], early: deps.early || null, earlyInfo: null,
      ping: { ok: 0, failed: 0, inRow: 0, last: null, lastError: null },
      ev: { h: null, via: null, opens: 0, lines: 0, badLines: 0, lastAt: null, firstAt: null, ends: [], retry: null },
      watchdog: null, lastRequest: null, lastStepAt: null, inFlight: 0, silenced: false,
      // the service said it ends: { at, startedAt, why, checks, timer, oldAnswers, lastError }
      going: null, endings: [], endedStartedAt: null,
      // the box address the service uses, as it last said (ping, hello, POST /box); null: not known
      box: null
    };
    var END_WAIT_MS = typeof cfg.serviceEndWaitMs === 'number' ? cfg.serviceEndWaitMs : 1500;
    var END_MAX_MS = typeof cfg.serviceEndMaxMs === 'number' ? cfg.serviceEndMaxMs : 5000;
    var END_POLL_MS = 250;

    function req(method, path, body, timeoutMs) {
      if (S.silenced && path !== '/reset') return Promise.resolve({ ok: false, status: 0, json: null, text: null, bytes: null, error: 'the client is closed (reset)', ms: 0, via: 'none' });
      S.lastRequest = { method: method, path: path, at: now() };
      S.inFlight += 1;
      return net.request({ method: method, url: url(path), body: body === undefined ? null : JSON.stringify(body), timeoutMs: timeoutMs || 4000, env: env }).then(function (r) {
        S.inFlight -= 1;
        return r;
      });
    }

    function sleep(ms) { return new Promise(function (r) { setT(r, ms); }); }

    // ---- start

    function launch(how) { return launchService(tizen, cfg.serviceAppId, how, { setTimeout: setT, now: now }); }

    function canLaunch() { return !!(tizen && tizen.application && typeof tizen.application.launchAppControl === 'function'); }

    // The launch made at page load (js/engine.js), taken by the first start() only: that start
    // waits for its callback and then polls, without a ping before and without a second launch.
    function takeEarly() {
      var e = S.early;
      S.early = null;
      if (!e || !e.launch || typeof e.launch.then !== 'function') return null;
      S.earlyInfo = { at: e.at, takenAt: now(), sinceLoadMs: typeof e.at === 'number' ? now() - e.at : null, result: null };
      return e.launch.then(function (list) {
        list = list && list.length ? list : [];
        S.earlyInfo.result = list;
        for (var i = 0; i < list.length; i++) { var r = list[i]; r.early = true; S.launches.push(r); }
        return list.length ? list[list.length - 1] : { how: 'early', ok: false, error: 'no launch result', ms: 0 };
      });
    }

    function noteStartedAt(startedAt, via) {
      if (typeof startedAt !== 'number') return;
      var before = S.startedAt;
      S.startedAt = startedAt;
      if (before !== null && before !== startedAt) {
        S.restarts += 1;
        S.box = null;   // a new service has its default address again; the caller of this function reads it
        log('service: restarted (startedAt ' + before + ' -> ' + startedAt + ', seen in ' + via + ')');
        S.endedStartedAt = null;
        if (S.going) {
          endGoing('a new service answers');
          // not lost meanwhile (still ready): the stream to the new one
          if (S.ready && !S.ev.h && !S.closed) openEvents();
        }
        // while lost() runs, start() reports the return once
        if (S.backPending) S.backRestarted = true;
        else onBack({ restarted: true, startedAt: startedAt, via: via });
      }
    }

    function start() {
      if (S.starting) return S.starting;
      var t0 = now();
      var rec = { at: t0, launched: null, ok: false, afterMs: null, startedAt: null, error: null, pings: 0 };
      S.starts.push(rec);
      if (S.starts.length > 10) S.starts.shift();
      var wasKnown = S.startedAt;
      var early = takeEarly();
      if (early) rec.early = true;
      S.starting = (function () {
        return (early ? Promise.resolve({ ok: false, error: 'launched at page load' }) : ping(700)).then(function (p) {
          if (!early) rec.pings += 1;
          if (p.ok) return p;
          var l = Promise.resolve(null);
          if (early) {
            l = early.then(function (r) {
              if (r.ok || !canLaunch()) return r;
              return launch('launch').then(function (r2) { S.launches.push(r2); return r2; });
            });
          } else if (canLaunch()) {
            l = launch('appcontrol').then(function (r) {
              S.launches.push(r);
              if (r.ok) return r;
              return launch('launch').then(function (r2) { S.launches.push(r2); return r2; });
            });
          }
          return l.then(function (lr) {
            rec.launched = lr;
            var limit = cfg.startTimeoutMs || 8000;
            function poll() {
              if (now() - t0 > limit || S.closed) return Promise.resolve({ ok: false, error: 'no answer within ' + limit + ' ms' });
              return sleep(200).then(function () { return ping(800); }).then(function (q) {
                rec.pings += 1;
                return q.ok ? q : poll();
              });
            }
            return poll();
          });
        }).then(function (p) {
          S.starting = null;
          rec.afterMs = now() - t0;
          if (!p.ok) {
            rec.error = p.error || 'no answer';
            log('service: not answering (' + rec.error + ')');
            return { ok: false, afterMs: rec.afterMs, launched: rec.launched, startedAt: null, error: rec.error };
          }
          rec.ok = true;
          rec.startedAt = S.startedAt;
          S.ready = true;
          log('service: answers after ' + rec.afterMs + ' ms' + (rec.launched ? ' (launched: ' + (rec.launched.ok ? 'ok' : rec.launched.error) + ')' : ' (was running)'));
          openEvents();
          armWatchdog();
          if (S.backPending) {
            var restarted = S.backRestarted || (wasKnown !== null && wasKnown !== S.startedAt);
            S.backPending = false;
            S.backRestarted = false;
            onBack({ restarted: restarted, startedAt: S.startedAt, via: 'watchdog' });
          }
          return { ok: true, afterMs: rec.afterMs, launched: rec.launched, startedAt: S.startedAt, error: null };
        });
      }());
      return S.starting;
    }

    // ---- ping and watchdog

    function ping(timeoutMs) {
      return req('GET', '/ping', undefined, timeoutMs || 2000).then(function (r) {
        S.ping.last = now();
        var ours = r.ok && r.json && r.json.ok && r.json.service === 'fritizen-relay';
        // the service that said it ends, still answering on an open connection: not an answer
        // (until one with another start time answers)
        if (ours && S.endedStartedAt !== null && r.json.startedAt === S.endedStartedAt) {
          if (S.going) S.going.oldAnswers += 1;
          return { ok: false, ending: true, error: 'the service is ending (answered with its old start time)', ms: r.ms };
        }
        if (ours) {
          S.ping.ok += 1;
          S.ping.inRow = 0;
          noteStartedAt(r.json.startedAt, 'ping');
          if (typeof r.json.box === 'string') S.box = r.json.box;
          return { ok: true, json: r.json, ms: r.ms };
        }
        S.ping.failed += 1;
        S.ping.inRow += 1;
        // another program on the port (an old spike relay used 8791 too) is not our service
        S.ping.lastError = r.error || (r.ok ? 'not the Fritizen relay on this port: ' + String(r.text || '').slice(0, 80) : 'HTTP ' + r.status);
        return { ok: false, error: S.ping.lastError, ms: r.ms };
      });
    }

    function armWatchdog() {
      if (S.watchdog || S.closed) return;
      S.watchdog = setT(function tick() {
        S.watchdog = null;
        if (S.closed) return;
        watchdogStep().then(function () { if (!S.closed) S.watchdog = setT(tick, cfg.pingMs || 3000); });
      }, cfg.pingMs || 3000);
    }

    function watchdogStep() {
      var t = now();
      var paused = S.lastStepAt !== null && t - S.lastStepAt > (cfg.pingMs || 3000) * 2.5;
      S.lastStepAt = t;
      // hidden, or the page's timers were held (hidden app): the silence is ours, not the service's
      if (hidden() || paused) { S.ev.lastAt = t; S.ping.inRow = 0; if (hidden()) return Promise.resolve(); }
      if (!S.ready) return S.starting || start().then(function () {});
      // the service said it ends: goingCheck decides (also after the page's timers were held)
      if (S.going) { if (!S.going.timer) goingCheck(); return Promise.resolve(); }
      var silent = S.ev.h && S.ev.lastAt !== null && now() - S.ev.lastAt > (cfg.eventsSilentMs || 12000);
      return ping(2000).then(function (p) {
        if (!p.ok && S.ping.inRow >= 2) { lost('ping failed twice: ' + p.error); return; }
        if (p.ok && silent) { lost('event stream silent for ' + Math.round((now() - S.ev.lastAt) / 1000) + ' s'); return; }
        if (p.ok && !S.ev.h && !S.ev.retry) openEvents();
      });
    }

    // ---- a service that ends itself (see the head of this file)

    function isShutdownState(st) {
      return !!(st && st.phase === 'idle' && (st.tuneId === null || st.tuneId === undefined) && /^shutdown/.test(String(st.reason || '')));
    }
    function noteGoing(why) {
      if (S.going || S.closed || !S.ready) return;
      S.going = { at: now(), startedAt: S.startedAt, why: String(why || 'shutdown').slice(0, 120), checks: 0, timer: null, oldAnswers: 0, lastError: null };
      S.endedStartedAt = S.startedAt;
      S.endings.push({ at: S.going.at, why: S.going.why, startedAt: S.going.startedAt, goneAfterMs: null, how: null, checks: 0, oldAnswers: 0 });
      if (S.endings.length > 6) S.endings.shift();
      log('service: ending (' + S.going.why + '); a new one is started once it is gone');
      // no stream to the ending service: it would only repeat its last state
      closeEvents();
      S.going.timer = setT(goingCheck, END_POLL_MS);
    }
    function endGoing(how) {
      var g = S.going;
      if (!g) return;
      if (g.timer) { clearT(g.timer); g.timer = null; }
      S.going = null;
      var e = S.endings[S.endings.length - 1];
      if (e && e.at === g.at) { e.goneAfterMs = now() - g.at; e.how = how; e.checks = g.checks; e.oldAnswers = g.oldAnswers; }
    }
    function goingCheck() {
      var g = S.going;
      if (!g || S.closed) return;
      g.timer = null;
      ping(600).then(function (p) {
        if (S.going !== g) return;
        g.checks += 1;
        if (!p.ok) g.lastError = p.error;
        var since = now() - g.at;
        if ((!p.ok && since >= END_WAIT_MS) || since >= END_MAX_MS) {
          var how = p.ok ? 'still answering after ' + since + ' ms' : 'gone (' + p.error + ') ' + since + ' ms after it said so';
          endGoing(how);
          lost('the service ended (' + g.why + '): ' + how);
          return;
        }
        if (!S.closed) g.timer = setT(goingCheck, END_POLL_MS);
      });
    }

    function lost(why) {
      if (!S.ready || S.closed) return;
      S.ready = false;
      S.lost.push({ at: now(), why: why });
      if (S.lost.length > 10) S.lost.shift();
      log('service: lost (' + why + '), starting it again');
      closeEvents();
      S.backPending = true;
      try { onLost(why); } catch (e) { log('onLost threw ' + net.errText(e)); }
      start();
    }

    // ---- event stream

    function openEvents() {
      if (S.ev.h || S.closed) return;
      if (S.ev.retry) { clearT(S.ev.retry); S.ev.retry = null; }
      S.ev.opens += 1;
      S.ev.lastAt = now();
      var onLine = function (line) {
        var ev;
        try { ev = JSON.parse(line); } catch (e) { S.ev.badLines += 1; return; }
        S.ev.lines += 1;
        S.ev.lastAt = now();
        if (S.ev.firstAt === null) S.ev.firstAt = S.ev.lastAt;
        if (ev.type === 'hello') {
          noteStartedAt(ev.startedAt, 'hello');
          if (typeof ev.box === 'string' && ev.startedAt === S.startedAt) S.box = ev.box;
        }
        // the service ends itself (its state event, or the hello of a stream opened meanwhile)
        if (ev.type === 'state' && isShutdownState(ev)) noteGoing(ev.reason);
        else if (ev.type === 'hello' && ev.startedAt === S.startedAt && isShutdownState(ev.state)) noteGoing(ev.state.reason);
        try { onEvent(ev); } catch (e) { log('onEvent threw ' + net.errText(e)); }
      };
      var h = net.openStream({
        url: url('/events'), mode: 'text', env: env, prefer: cfg.eventsVia || 'fetch',
        onData: net.lines(onLine),
        onEnd: function (reason) {
          if (S.ev.h !== h) return;
          S.ev.h = null;
          S.ev.ends.push({ at: now(), reason: reason, via: h.via, bytes: h.info.bytes });
          if (S.ev.ends.length > 10) S.ev.ends.shift();
          if (S.closed || reason === 'aborted') return;
          log('service: event stream ended (' + reason + ', via ' + h.via + ')');
          S.ev.retry = setT(function () { S.ev.retry = null; if (S.ready && !S.going) openEvents(); }, reason === 'recycle' ? 0 : 500);
        }
      });
      S.ev.h = h;
      S.ev.via = h.via;
    }

    function closeEvents() {
      if (S.ev.retry) { clearT(S.ev.retry); S.ev.retry = null; }
      var h = S.ev.h;
      S.ev.h = null;
      if (h) h.abort();
    }

    function close() {
      S.closed = true;
      if (S.watchdog) { clearT(S.watchdog); S.watchdog = null; }
      if (S.going && S.going.timer) { clearT(S.going.timer); S.going.timer = null; }
      closeEvents();
    }

    // ---- the reset (js/reset.js)

    function reset() {
      close();
      S.silenced = true;
      // what is under way (the stop with its TEARDOWN, a ping) carries the key: it is waited for
      function settled() { return S.inFlight === 0 ? Promise.resolve() : sleep(50).then(settled); }
      function ask(again) {
        return req('POST', '/reset', {}, 9000).then(function (r) {
          if (r.ok && r.json && r.json.ok) return { ok: true, how: 'reset', error: null };
          // nobody listens on the port: there is no service that could hold anything
          var absent = r.status === 0 && !/^timeout/.test(String(r.error || ''));
          if (absent && !again) return sleep(300).then(function () { return ask(true); });
          return { ok: absent, how: absent ? 'absent' : 'failed', error: r.error || (r.json && r.json.error && r.json.error.code) || 'HTTP ' + r.status };
        });
      }
      return settled().then(function () { return ask(false); }).then(function (r) {
        log('service: ' + (r.how === 'reset' ? 'holds nothing any more' : r.how === 'absent' ? 'not running, nothing to forget' : 'not reset (' + r.error + ')'));
        return r;
      });
    }

    // ---- public

    return {
      start: start,
      ping: ping,
      // opts: { mode, psi, latm, text, fill, reuse } (POST /tune); unset and null fields are left out (service defaults)
      tune: function (url, opts) {
        var body = { url: url };
        if (opts) ['mode', 'psi', 'latm', 'text', 'fill', 'reuse'].forEach(function (k) { if (opts[k] !== undefined && opts[k] !== null) body[k] = opts[k]; });
        return req('POST', '/tune', body, cfg.tuneTimeoutMs || 15000);
      },
      // The box address the service talks to (POST /box): an IPv4 address of a home network. A
      // change ends the open session at the old address first, hence the long limit.
      setBox: function (host) {
        return req('POST', '/box', { box: host }, 9000).then(function (r) {
          if (r.ok && r.json && r.json.ok && typeof r.json.box === 'string') S.box = r.json.box;
          return r;
        });
      },
      box: function () { return S.box; },
      forgetBox: function () { S.box = null; },
      // One search for the box in the home network (POST /find): the service waits up to
      // 1.5 s for answers.
      find: function () { return req('POST', '/find', {}, 8000); },
      url: url,
      timing: function () { return req('GET', '/timing', undefined, 4000); },
      stop: function (reason) { return req('POST', '/stop', { reason: String(reason || 'stop').slice(0, 100) }, 7000); },
      quit: function (reason) { return req('POST', '/quit', { reason: String(reason || 'quit').slice(0, 80) }, 3000); },
      status: function () { return req('GET', '/status', undefined, 4000); },
      facts: function () { return req('GET', '/facts', undefined, 3000); },
      describe: function () { return req('GET', '/describe', undefined, 6000); },
      wake: function () {
        if (S.closed) return;
        S.ev.lastAt = now();
        S.ping.inRow = 0;
        if (S.going) { if (!S.going.timer) goingCheck(); return; }
        if (S.ready) ping(2000).then(function (p) { if (p.ok && !S.ev.h && !S.going) openEvents(); });
      },
      close: close,
      reset: reset,
      // the service said it ends (state idle "shutdown: ..."): { at, why } or null
      ending: function () { return S.going ? { at: S.going.at, why: S.going.why } : null; },
      isReady: function () { return S.ready; },
      startedAt: function () { return S.startedAt; },
      restarts: function () { return S.restarts; },
      snapshot: function () {
        return {
          base: base, appId: cfg.serviceAppId, ready: S.ready, startedAt: S.startedAt, restarts: S.restarts, box: S.box,
          launches: S.launches.slice(-6), starts: S.starts.slice(-6), lost: S.lost.slice(), early: S.earlyInfo,
          going: S.going ? { at: S.going.at, why: S.going.why, checks: S.going.checks, oldAnswers: S.going.oldAnswers, lastError: S.going.lastError } : null,
          endings: S.endings.slice(),
          ping: { ok: S.ping.ok, failed: S.ping.failed, inRow: S.ping.inRow, last: S.ping.last, lastError: S.ping.lastError },
          events: { open: !!S.ev.h, via: S.ev.h ? S.ev.h.via : S.ev.via, opens: S.ev.opens, lines: S.ev.lines, badLines: S.ev.badLines,
            firstAt: S.ev.firstAt, lastAt: S.ev.lastAt, ends: S.ev.ends.slice(), info: S.ev.h ? S.ev.h.info : null }
        };
      }
    };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.createServiceClient;
})(typeof self !== 'undefined' ? self : this);
