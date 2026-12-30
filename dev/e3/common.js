// SPDX-License-Identifier: GPL-3.0-or-later
// Shared part of the unattended E3 TV pages (dev only; packaged by tools/tv-e3.sh round-b and
// gap, never part of the app): dev/e3/round-b.js and dev/e3/gap.js. FTV_E3U.run(opts) gives
// the run object:
//   - the report and its posts: text/plain JSON to the receiver on the dev PC
//     (tools/recv-run.py): /progress after each step, /report once at the end (3 attempts);
//   - waits (run.sleep, run.waitFor) that end with run.ENDED as soon as the run is ended: OK or
//     Back ('user'), the app hidden ('hidden'), a stop rule ('box'), the time limit ('limit'),
//     the service gone for good ('service');
//   - the one German line on the screen (run.line), dark or over the picture;
//   - the saved state for a resume after the app was closed (localStorage, 30 minutes): the
//     parts done, their records, the time of the last tune;
//   - the engine (FTV.createEngine) with its messages kept (run.msgs), the channel list, tunes
//     with the page's own tune gap, stops, the engine's facts of a tune, the stats of a stretch;
//   - run.rtsp (FTV_E3U.rtspLog): the service's own log (GET /log) read into RTSP requests
//     (method, time) and their answers (status, round trip): the stop rules ("an RTSP request
//     without an answer within 3 s") and the record of what went to the box;
//   - run.watchBox(everyMs): polls that log and ends the run ('box') on the first RTSP request
//     without an answer within 3 s or the first BOX_UNREACHABLE the box caused;
//   - the service is not the box: a failed request to the service, a service the engine reports
//     lost or ending, or a BOX_UNREACHABLE the engine gives because its relay service did not
//     answer never ends the run as the box's. run.serviceTrouble waits for the service (as the
//     engine sees it: not lost, not ending, and a /ping of the page answered), at most 30 s; then
//     the run goes on, or it ends ('service').
// window.FTV_E3 = { report, timeScale, limitMs, ... (page specific) }, window.FTV_BUILD.
// ES2017, classic script.
(function () {
  'use strict';
  var U = window.FTV_E3U = {};

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, Math.max(0, ms)); }); }
  function errText(e) { return e && e.name ? e.name + ': ' + e.message : String(e); }
  function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
  function mean(xs) {
    var v = xs.filter(function (x) { return num(x) !== null; });
    return v.length ? Math.round(v.reduce(function (a, b) { return a + b; }, 0) / v.length * 10) / 10 : null;
  }
  // a wait the end of the run does not cut short (for the end itself)
  function waitPlain(cond, ms, every) {
    var start = Date.now();
    return new Promise(function (resolve) {
      (function poll() {
        var v = null;
        try { v = cond(); } catch (e) { v = null; }
        if (v) { resolve(v); return; }
        if (Date.now() - start > ms) { resolve(null); return; }
        setTimeout(poll, every || 100);
      }());
    });
  }
  function brief(c) { return c ? { id: c.id, num: c.num, name: c.name, kind: c.kind, mux: c.mux } : null; }
  U.sleep = sleep; U.errText = errText; U.num = num; U.mean = mean; U.waitPlain = waitPlain; U.brief = brief;

  // ---- the service's log, read into RTSP requests

  // The lines start with the UTC time of day (HH:MM:SS.mmm, service/lib/util.js LogRing); the
  // page and the service run on the same device, with the same clock.
  function epochOf(h, m, s, ms, nowMs) {
    var d = new Date(nowMs);
    var t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + ((h * 60 + m) * 60 + s) * 1000 + ms;
    if (t - nowMs > 43200000) t -= 86400000;
    else if (nowMs - t > 43200000) t += 86400000;
    return t;
  }

  // get(path, timeoutMs) -> Promise of an FTV.net.request answer. since: requests logged before
  // this time (ms) are kept apart (`before`), the rules look at the later ones only.
  // graceMs (optional): how long after the start a service that never answered is still starting
  U.rtspLog = function (get, since, graceMs) {
    var L = {
      since: since, reqs: [], before: 0, events: [], orphans: [], polls: 0, failed: 0, firstFailure: null,
      lastOkAt: null, lastPollMs: null, overflows: 0, lines: null, startRetries: 0, firstOkAfterMs: null, lostWithService: []
    };
    var prev = null, flight = null, created = Date.now();
    // the lines that came since the last poll: the last line seen (and up to 4 before it) is
    // looked for from the end; not found = more lines came than the ring holds
    function fresh(lines) {
      if (!prev || !prev.length) return lines;
      var last = prev[prev.length - 1];
      for (var i = lines.length - 1; i >= 0; i--) {
        if (lines[i] !== last) continue;
        var ok = true;
        for (var k = 1; k <= 4 && i - k >= 0 && prev.length - 1 - k >= 0; k++) {
          if (lines[i - k] !== prev[prev.length - 1 - k]) { ok = false; break; }
        }
        if (ok) return lines.slice(i + 1);
      }
      // not found: more lines came than the ring holds; take the ones the last poll did not
      // have (never a request twice: a copy would count as one without an answer)
      L.overflows += 1;
      var seen = {};
      prev.forEach(function (l) { seen[l] = true; });
      return lines.filter(function (l) { return !seen[l]; });
    }
    function take(line, nowMs) {
      var m = /^(\d\d):(\d\d):(\d\d)\.(\d\d\d) (.*)$/.exec(line);
      if (!m) return;
      var t = epochOf(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), nowMs);
      var text = m[5];
      var q = /^rtsp >>> (\S+) (\S+)(?: \(Session ([^)]*)\))?$/.exec(text);
      if (q) {
        var r = { t: t, method: q[1], uri: q[2].slice(0, 160), session: q[3] || null, code: null, reason: null, rttMs: null, answeredAt: null };
        if (since && t < since) { r.before = true; L.before += 1; }
        L.reqs.push(r);
        if (L.reqs.length > 1500) L.reqs.shift();
        return;
      }
      var a = /^rtsp <<< (\d{3}) (.*) \(([A-Z_]+), ([\d.]+) ms\)$/.exec(text);
      if (a) {
        // the request this answers: same method, unanswered, sent closest to answer - round trip
        var sentAt = t - Number(a[4]), best = null, bestD = 1e9;
        for (var i = L.reqs.length - 1; i >= 0; i--) {
          var x = L.reqs[i];
          if (x.code !== null || x.method !== a[3]) continue;
          var dd = Math.abs(x.t - sentAt);
          if (dd < bestD) { best = x; bestD = dd; }
        }
        if (best && bestD <= 1500) {
          best.code = Number(a[1]); best.reason = a[2].slice(0, 60); best.rttMs = Number(a[4]); best.answeredAt = t;
        } else L.orphans.push([t, text.slice(0, 120)]);
        return;
      }
      if (/^rtsp|TEARDOWN|tune failed|held back|^error |^state |^(\[\d+\] )?stop: |^tuned: |stale|lifecycle|shutdown/.test(text)) {
        L.events.push([t, text.slice(0, 220)]);
        if (L.events.length > 800) L.events.shift();
      }
    }
    // resolves true when the log came (everything the service logged before the request was
    // sent is in it), false otherwise. While the service has never answered and graceMs since
    // the start have not passed, a failed request is not a failure: the service is still
    // starting (on the TV it answers 1-2 s after the page asked for it; round B
    // ended itself on its first look at 0.9 s). It is asked again every 300 ms.
    function failed(asked, error, timeoutMs) {
      L.lastPollMs = Date.now() - asked;
      if (L.lastOkAt === null && graceMs && Date.now() - created < graceMs) {
        L.startRetries += 1;
        return sleep(300).then(function () { return attempt(timeoutMs); });
      }
      L.failed += 1;
      if (!L.firstFailure) L.firstFailure = { at: asked, error: error, ms: L.lastPollMs };
      return false;
    }
    function attempt(timeoutMs) {
      var asked = Date.now();
      return get('/log', timeoutMs || 2500).then(function (r) {
        L.polls += 1;
        var lines = r && r.json ? r.json.lines : null;
        if (!r || !r.ok || !Array.isArray(lines)) return failed(asked, r ? (r.error || 'HTTP ' + r.status) : 'no answer', timeoutMs);
        L.lastPollMs = Date.now() - asked;
        var nowMs = Date.now();
        fresh(lines).forEach(function (l) { take(l, nowMs); });
        prev = lines;
        L.lines = lines;
        if (L.lastOkAt === null) L.firstOkAfterMs = Date.now() - created;
        L.lastOkAt = asked;
        return true;
      }, function (e) { return failed(asked, errText(e), timeoutMs); });
    }
    L.poll = function (timeoutMs) {
      if (flight) return flight;
      flight = attempt(timeoutMs).then(function (ok) { flight = null; return ok; }, function (e) { flight = null; throw e; });
      return flight;
    };
    // the first request of the run with no answer although a poll asked at least ms after it
    L.unanswered = function (ms) {
      if (L.lastOkAt === null) return null;
      for (var i = 0; i < L.reqs.length; i++) {
        var r = L.reqs[i];
        if (!r.before && !r.lost && r.code === null && L.lastOkAt - r.t >= ms) return r;
      }
      return null;
    };
    // requests of the run still without an answer (any age)
    L.pending = function () { return L.reqs.filter(function (r) { return !r.before && !r.lost && r.code === null; }); };
    // a new service answers (started at startedAtMs, the same clock): the old one's log is gone
    // with it. The old one's requests still without an answer in what was read cannot get one
    // any more; they are kept apart (lostWithService), not counted as unanswered by the box.
    // (The service waits for the box's answer, or its own RTSP time limit, before it ends; the
    // page reads the log every 250 ms.) The new log is read as one that ran over (fresh()).
    L.serviceReplaced = function (startedAtMs) {
      var n = 0;
      L.reqs.forEach(function (r) {
        if (!r.before && !r.lost && r.code === null && r.t < startedAtMs) { r.lost = true; n += 1; L.lostWithService.push([r.t, r.method]); }
      });
      return n;
    };
    L.of = function (method, fromMs) { return L.reqs.filter(function (r) { return !r.before && r.method === method && (fromMs === undefined || r.t >= fromMs); }); };
    // the report's form: times relative to t0
    L.out = function (t0) {
      return {
        polls: L.polls, failed: L.failed, startRetries: L.startRetries, firstOkAfterMs: L.firstOkAfterMs, firstFailure: L.firstFailure ? { at: L.firstFailure.at - t0, error: L.firstFailure.error, ms: L.firstFailure.ms } : null,
        overflows: L.overflows, before: L.before, orphans: L.orphans.map(function (o) { return [o[0] - t0, o[1]]; }),
        columns: ['tMs', 'method', 'code', 'rttMs', 'session', 'uri'],
        requests: L.reqs.filter(function (r) { return !r.before; }).map(function (r) { return [r.t - t0, r.method, r.code, r.rttMs, r.session, r.uri]; }),
        lostWithService: L.lostWithService.map(function (x) { return [x[0] - t0, x[1]]; }),
        events: L.events.filter(function (e) { return !since || e[0] >= since; }).map(function (e) { return [e[0] - t0, e[1]]; })
      };
    };
    return L;
  };

  // ---- the run

  // opts: { kind, name (German, for the progress lines), storeKey, resumeMs, limitMs, parts: [ids] }
  // ---- measurements: the service probe (dev/e3/service-probe.js, the service entry of the
  // package, on 127.0.0.1:8799), tizen.systeminfo and AVPlay's media clock. Shared by round B
  // (part d) and round C.
  // U.meter(run, { probe, appId, appComm }) -> { probeGet, cpuLoad, sample, clockWatch, stats,
  //   perCore, procs, procDelta, appPid, appReading, threadList, threadDelta, svcCounters, phase }
  U.meter = function (run, o) {
    var errText = U.errText;
    var PROBE = String(o.probe || 'http://127.0.0.1:8799').replace(/\/$/, '');
    var APP_ID = o.appId || 'Fritizen01.Fritizen';
    var C = { appComm: o.appComm };
    function probeGet(path, ms) {
      return FTV.net.request({ url: PROBE + path, timeoutMs: ms || 3000 }).then(function (r) {
        return r.ok && r.json ? { ok: true, json: r.json } : { ok: false, error: r.error || ('HTTP ' + r.status) };
      });
    }
    function cpuLoad() {
      return new Promise(function (resolve) {
        var done = false;
        setTimeout(function () { if (!done) { done = true; resolve({ error: 'no callback within 2 s' }); } }, 2000);
        try {
          tizen.systeminfo.getPropertyValue('CPU', function (v) { if (!done) { done = true; resolve({ load: v.load }); } },
            function (e) { if (!done) { done = true; resolve({ error: errText(e) }); } });
        } catch (e) { done = true; resolve({ error: errText(e) }); }
      });
    }
    // one reading; withApp: also the app process's CPU ticks and resident pages (/procs)
    async function sample(withApp) {
      var t = Date.now();
      var cpu = await cpuLoad();
      var p = await probeGet('/probe', 3000);
      var s = await run.svcGet('/status', 3000);
      if (!s || s.status === 0) {
        // the service's, not the box's: wait for it (bounded), then read once more
        if (!(await run.serviceTrouble('service /status without an answer: ' + (s ? s.error : '')))) run.check();
        s = await run.svcGet('/status', 3000);
        if (!s || s.status === 0) { run.end('service', 'service /status without an answer after the service answered again: ' + (s ? s.error : '')); run.check(); }
      }
      var j = s.json || {};
      var sess = j.tune && j.tune.session ? j.tune.session : null;
      var mem = null;
      try { mem = tizen.systeminfo.getAvailableMemory(); } catch (e) { mem = null; }
      var pm = p.ok && p.json.mem ? p.json.mem : null;
      return {
        t: t, tvLoad: cpu.load === undefined ? null : cpu.load, tvLoadError: cpu.error || null,
        svcCpu: p.ok ? p.json.cpu : null, probeError: p.ok ? null : p.error,
        svcMem: pm ? { rss: pm.rss, heapUsed: pm.heapUsed, external: pm.external, maxRssKB: pm.maxRssKB, via: pm.via, errors: pm.errors } : null,
        cpus: p.ok ? p.json.cpus : null, loadavg: p.ok ? p.json.loadavg : null,
        rtpPackets: sess && sess.rtp ? sess.rtp.packets : null, rtpLost: sess && sess.rtp ? sess.rtp.lost : null,
        kbps: sess && sess.rtp && typeof sess.rtp.mbps === 'number' ? Math.round(sess.rtp.mbps * 1000) : null, phase: j.state ? j.state.phase : null, freeMem: mem,
        app: withApp ? await appReading() : null
      };
    }
    // the media clock while a channel plays: getCurrentTime every 200 ms against the wall clock;
    // a step whose media advance falls behind the wall time by >= 150 ms counts as a hold
    function clockWatch() {
      var W = { every: 200, n: 0, errors: 0, holds: 0, holdMs: 0, jumps: 0, list: [], wallMs: 0, mediaMs: 0, maxBehindMs: 0, stopped: false };
      var last = null;
      function step() {
        if (W.stopped) return;
        var m = null;
        try { m = webapis.avplay.getCurrentTime(); } catch (e) { W.errors += 1; }
        var t = Date.now();
        if (typeof m === 'number' && last) {
          var dw = t - last.t, dm = m - last.m;
          W.n += 1; W.wallMs += dw; W.mediaMs += dm;
          if (dw - dm >= 150) { W.holds += 1; W.holdMs += dw - dm; if (W.list.length < 60) W.list.push([run.rel(), 'hold', dw, dm]); }
          else if (dm - dw >= 150) { W.jumps += 1; if (W.list.length < 60) W.list.push([run.rel(), 'jump', dw, dm]); }
          if (dw - dm > W.maxBehindMs) W.maxBehindMs = dw - dm;
        }
        if (typeof m === 'number') last = { t: t, m: m };
        setTimeout(step, W.every);
      }
      step();
      W.stop = function () { W.stopped = true; var out = {}; Object.keys(W).forEach(function (k) { if (k !== 'stop') out[k] = W[k]; }); return out; };
      return W;
    }
    function stats(xs) {
      var v = xs.filter(function (x) { return typeof x === 'number' && isFinite(x); });
      if (!v.length) return null;
      var sum = v.reduce(function (a, b) { return a + b; }, 0);
      return { n: v.length, mean: Math.round(sum / v.length * 1000) / 1000, max: Math.round(Math.max.apply(null, v) * 1000) / 1000, min: Math.round(Math.min.apply(null, v) * 1000) / 1000 };
    }
    function perCore(S) {
      var cores = [];
      for (var i = 1; i < S.length; i++) {
        var a = S[i - 1].cpus, b = S[i].cpus;
        if (!a || !b || !a.perCore || !b.perCore) continue;
        for (var c = 0; c < b.perCore.length && c < a.perCore.length; c++) {
          var busy = b.perCore[c][0] - a.perCore[c][0], idle = b.perCore[c][1] - a.perCore[c][1];
          if (!cores[c]) cores[c] = [];
          if (busy + idle > 0) cores[c].push(busy / (busy + idle) * 100);
        }
      }
      return cores.map(function (v) { return stats(v); });
    }
    async function procs() { var r = await probeGet('/procs', 5000); return r.ok ? r.json : { error: r.error }; }
    function procDelta(a, b, ms) {
      if (!a || !b || !a.list || !b.list) return null;
      var before = {};
      a.list.forEach(function (p) { before[p.pid] = p; });
      var out = [];
      b.list.forEach(function (p) {
        var q = before[p.pid];
        if (!q) return;
        var ticks = (p.utime + p.stime) - (q.utime + q.stime);
        if (ticks > 0) out.push({ pid: p.pid, comm: p.comm, pct: Math.round(ticks / (b.hz || 100) / (ms / 1000) * 1000) / 10, rssPages: p.rss });
      });
      out.sort(function (x, y) { return y.pct - x.pct; });
      return out.slice(0, 10);
    }
    // the app's own process: the busiest process whose name starts with the app id (truncated to
    // 15 characters by the kernel)
    function appPid(list) {
      var name = (C.appComm || APP_ID).slice(0, 15), best = null;
      ((list && list.list) || []).forEach(function (p) {
        if (p.comm.indexOf(name) === 0 && (!best || p.utime + p.stime > best.utime + best.stime)) best = p;
      });
      return best ? best.pid : null;
    }
    async function threadList(pid) {
      if (!pid) return null;
      var r = await probeGet('/threads?pid=' + pid, 5000);
      return r.ok ? r.json : { error: r.error };
    }
    function threadDelta(a, b, ms) {
      if (!a || !b || !a.list || !b.list) return { error: (b && b.error) || (a && a.error) || 'no thread lists' };
      var before = {}, byName = {}, total = 0;
      a.list.forEach(function (t) { before[t.tid] = t; });
      b.list.forEach(function (t) {
        var q = before[t.tid];
        var ticks = (t.utime + t.stime) - (q ? q.utime + q.stime : 0);
        if (ticks <= 0) return;
        total += ticks;
        var k = t.comm;
        if (!byName[k]) byName[k] = { comm: k, threads: 0, ticks: 0, newThreads: 0 };
        byName[k].threads += 1;
        byName[k].ticks += ticks;
        if (!q) byName[k].newThreads += 1;
      });
      var hz = b.hz || 100, sec = ms / 1000;
      var out = Object.keys(byName).map(function (k) { var x = byName[k]; x.pct = Math.round(x.ticks / hz / sec * 1000) / 10; delete x.ticks; return x; });
      out.sort(function (x, y) { return y.pct - x.pct; });
      return { pid: b.pid, threadsNow: b.list.length, totalPct: Math.round(total / hz / sec * 1000) / 10, top: out.slice(0, 25) };
    }
    function svcCounters(j) {
      var sess = j && j.tune && j.tune.session ? j.tune.session : null;
      if (!sess) return null;
      return {
        rtp: sess.rtp ? { packets: sess.rtp.packets, lost: sess.rtp.lost, maxGapMs: sess.rtp.maxGapMs, gaps: sess.rtp.gaps, pauses: (sess.rtp.pauses || []).slice(-10) } : null,
        ts: sess.ts ? { ccErrors: sess.ts.ccErrors, syncErrors: sess.ts.syncErrors, scrambled: sess.ts.scrambled } : null
      };
    }
    // the app process (appPid) in one /procs reading: { pid, ticks, rssPages, hz } or { error }
    async function appReading() {
      var l = await procs();
      if (!l || l.error) return { error: l ? l.error : 'no answer' };
      var pid = appPid(l);
      var p = (l.list || []).filter(function (x) { return x.pid === pid; })[0];
      return p ? { pid: pid, ticks: p.utime + p.stime, rssPages: p.rss, hz: l.hz || 100 } : { error: 'app process not found' };
    }
    // a stretch of samples every everyMs; o.appEach: the app process in every sample (its CPU
    // and memory over time, for long runs)
    async function phase(name, ms, everyMs, o) {
      o = o || {};
      var P = { name: name, startedAt: run.rel(), samples: [] };
      var pa = await procs();
      var pid = appPid(pa);
      P.appPid = pid;
      var ta = await threadList(pid);
      var player0 = run.eng.real.player.snapshot();
      var svc0 = svcCounters((await run.svcGet('/status', 3000)).json);
      var cur0 = run.eng.real.current();
      var holds0 = cur0 ? cur0.holds : null;
      var clock = clockWatch();
      var start = Date.now();
      try {
        while (Date.now() - start < ms) {
          P.samples.push(await sample(!!o.appEach));
          var left = everyMs - (Date.now() - P.samples[P.samples.length - 1].t);
          if (left > 0) await run.sleep(Math.min(left, ms - (Date.now() - start)));
        }
      } finally { P.clock = clock.stop(); }
      var tb = await threadList(pid);
      var pb = await procs();
      P.ms = Date.now() - start;
      P.appThreads = threadDelta(ta, tb, P.ms);
      var player1 = run.eng.real.player.snapshot();
      var cur1 = run.eng.real.current();
      var svc1 = svcCounters((await run.svcGet('/status', 3000)).json);
      P.playback = {
        avplay: player1 ? {
          sameStart: player0 && player0.gen === player1.gen, bufferingStarts: player1.nBuffering - (player0 ? player0.nBuffering : 0),
          holds: player1.nHolds - (player0 ? player0.nHolds : 0), holdMs: player1.holdMs - (player0 ? player0.holdMs : 0),
          holdsList: player1.holds.slice(-20), errors: player1.errors, stage: player1.stage, state: run.eng.real.player.state()
        } : null,
        engineHolds: cur1 && holds0 !== null ? cur1.holds - holds0 : null, engineStalls: cur1 ? cur1.stalls : null,
        service: { start: svc0, end: svc1 }
      };
      var S = P.samples;
      var tvLoad = S.map(function (x) { return x.tvLoad === null ? null : x.tvLoad * 100; });
      var sysBusy = [], svcPct = [], perPacket = [];
      for (var i = 1; i < S.length; i++) {
        var a = S[i - 1], b = S[i], dt = b.t - a.t;
        if (a.cpus && b.cpus && !a.cpus.error) {
          var busy = (b.cpus.user + b.cpus.nice + b.cpus.sys + b.cpus.irq) - (a.cpus.user + a.cpus.nice + a.cpus.sys + a.cpus.irq);
          var idle = b.cpus.idle - a.cpus.idle;
          if (busy + idle > 0) sysBusy.push(busy / (busy + idle) * 100);
        }
        if (a.svcCpu && b.svcCpu && dt > 0) {
          var us = (b.svcCpu.user + b.svcCpu.system) - (a.svcCpu.user + a.svcCpu.system);
          svcPct.push(us / 1000 / dt * 100);
          if (a.rtpPackets !== null && b.rtpPackets !== null && b.rtpPackets > a.rtpPackets) perPacket.push(us / (b.rtpPackets - a.rtpPackets));
        }
      }
      var first = S[0], last = S[S.length - 1];
      var wholeUs = first && last && first.svcCpu && last.svcCpu ? (last.svcCpu.user + last.svcCpu.system) - (first.svcCpu.user + first.svcCpu.system) : null;
      var wholePk = first && last && first.rtpPackets !== null && last.rtpPackets !== null ? last.rtpPackets - first.rtpPackets : null;
      P.summary = {
        tvCpuLoadPct: stats(tvLoad), tvLoadErrors: S.filter(function (x) { return x.tvLoadError; }).length,
        systemBusyPctFromOsCpus: stats(sysBusy), cores: first && first.cpus ? first.cpus.cores : null,
        serviceCpuPctOfOneCore: stats(svcPct),
        serviceCpuUsPerRtpPacket: wholeUs !== null && wholePk ? Math.round(wholeUs / wholePk * 10) / 10 : null,
        serviceCpuUsPerRtpPacketSamples: stats(perPacket),
        serviceRssMB: stats(S.map(function (x) { return x.svcMem ? x.svcMem.rss / 1e6 : null; })),
        serviceHeapMB: stats(S.map(function (x) { return x.svcMem ? x.svcMem.heapUsed / 1e6 : null; })),
        serviceMaxRssMB: stats(S.map(function (x) { return x.svcMem && typeof x.svcMem.maxRssKB === 'number' ? x.svcMem.maxRssKB / 1000 : null; })),
        serviceMemVia: last && last.svcMem ? { via: last.svcMem.via, errors: last.svcMem.errors } : null,
        perCoreBusyPct: perCore(S),
        tvFreeMemMB: stats(S.map(function (x) { return typeof x.freeMem === 'number' ? x.freeMem / 1e6 : null; })),
        rtpPackets: wholePk, rtpLost: last && first && last.rtpLost !== null && first.rtpLost !== null ? last.rtpLost - first.rtpLost : null,
        kbps: stats(S.map(function (x) { return x.kbps; })),
        topProcesses: procDelta(pa, pb, P.ms), procsError: pb && pb.error ? pb.error : null,
        probeErrors: S.filter(function (x) { return x.probeError; }).length,
        appProcessPctSamples: (function () {
          var v = [];
          for (var k = 1; k < S.length; k++) {
            var a = S[k - 1].app, b = S[k].app;
            if (a && b && !a.error && !b.error && a.pid === b.pid && S[k].t > S[k - 1].t) v.push((b.ticks - a.ticks) / b.hz / ((S[k].t - S[k - 1].t) / 1000) * 100);
          }
          return stats(v);
        }()),
        appRssMB: stats(S.map(function (x) { return x.app && !x.app.error ? x.app.rssPages * 4096 / 1e6 : null; })),
        appProcessPct: (function () { var d = procDelta(pa, pb, P.ms) || []; var m = d.filter(function (x) { return x.pid === pid; })[0]; return m ? m.pct : null; }())
      };
      P.samples = S.map(function (x) {
        return [x.t - run.t0, x.tvLoad, x.svcCpu ? x.svcCpu.user + x.svcCpu.system : null, x.svcMem ? x.svcMem.rss : null, x.rtpPackets, x.kbps, x.cpus ? [x.cpus.user + x.cpus.nice + x.cpus.sys + x.cpus.irq, x.cpus.idle] : null,
          typeof x.freeMem === 'number' ? x.freeMem : null, x.svcMem ? x.svcMem.heapUsed : null, x.app && !x.app.error ? x.app.ticks : null, x.app && !x.app.error ? x.app.rssPages : null];
      });
      P.sampleColumns = ['tMs', 'tvLoad', 'svcCpuUs', 'svcRss', 'rtpPackets', 'kbps', 'osCpusBusyIdleMs', 'tvFreeMem', 'svcHeapUsed', 'appTicks', 'appRssPages'];
      return P;
    }
    return {
      probeGet: probeGet, cpuLoad: cpuLoad, sample: sample, clockWatch: clockWatch, stats: stats, perCore: perCore, procs: procs, procDelta: procDelta,
      appPid: appPid, appReading: appReading, threadList: threadList, threadDelta: threadDelta, svcCounters: svcCounters, phase: phase
    };
  };

  U.run = function (opts) {
    var C = window.FTV_E3 || {};
    var t0 = Date.now();
    var run = { t0: t0, C: C };
    run.REPORT = String(C.report || '').replace(/\/$/, '');    // set by tools/tv-e3.sh; no default
    run.BUILD = window.FTV_BUILD || C.build || null;
    run.SCALE = typeof C.timeScale === 'number' && C.timeScale > 0 ? C.timeScale : 1;
    run.T = function (ms) { return Math.max(400, Math.round(ms * run.SCALE)); };
    run.rel = function () { return Date.now() - t0; };
    run.ENDED = { ended: true };
    var cfgCopy = {};
    Object.keys(C).forEach(function (k) { if (k !== 'report') cfgCopy[k] = C[k]; });
    var R = run.R = {
      kind: opts.kind, version: 1, ok: false, finished: false, finishReason: null, ended: null, error: null,
      build: run.BUILD, runId: null, startedAt: null, finishedAt: null, wallMs: null,
      ua: navigator.userAgent, href: String(location.href).slice(0, 160), timeScale: run.SCALE, config: cfgCopy,
      rules: opts.rules || {}, loads: [], list: null, channels: null, plan: opts.parts.slice(), done: [], parts: {}, interrupted: [],
      visibility: [], keys: [], errors: [], screen: [], engine: null, service: null, rtsp: null, reportPosts: []
    };
    run.LIMIT_MS = C.limitMs || opts.limitMs || 30 * 60000;
    run.startedAtMs = null;
    run.lastTuneAt = 0;       // page time of the last tune request (kept across a resume)
    run.tunedId = null;       // the channel the engine is on (tuning or playing), null after a stop
    run.phase = 'loading';
    run.part = null;

    if (!run.REPORT) R.errors.push([0, 'no report URL configured (the package builder sets it from REPORT_BASE)']);
    window.addEventListener('error', function (e) { R.errors.push([run.rel(), String(e.message).slice(0, 300), String(e.filename).slice(-60) + ':' + e.lineno]); });
    window.addEventListener('unhandledrejection', function (e) {
      if (e.reason === run.ENDED) return;
      R.errors.push([run.rel(), 'unhandled rejection: ' + String(e.reason && e.reason.message || e.reason).slice(0, 300)]);
    });

    // -- ending: every run.sleep / run.waitFor rejects with run.ENDED

    var waiters = [];
    run.ended = null;
    run.end = function (reason, detail) {
      if (run.ended) return false;
      run.ended = { reason: reason, detail: detail || null, at: run.rel(), part: run.part };
      R.ended = run.ended;
      if (reason === 'service' && !R.error) R.error = 'the service did not come back: ' + (detail || '');
      var w = waiters;
      waiters = [];
      w.forEach(function (f) { try { f(); } catch (e) { /* ignore */ } });
      return true;
    };
    function waiter(reject, cleanup) {
      var f = function () { cleanup(); reject(run.ENDED); };
      waiters.push(f);
      return function () { var i = waiters.indexOf(f); if (i >= 0) waiters.splice(i, 1); };
    }
    run.sleep = function (ms) {
      return new Promise(function (resolve, reject) {
        if (run.ended) { reject(run.ENDED); return; }
        var h = null;
        var off = waiter(reject, function () { clearTimeout(h); });
        h = setTimeout(function () { off(); resolve(); }, Math.max(0, ms));
      });
    };
    run.waitFor = function (cond, ms, every) {
      return new Promise(function (resolve, reject) {
        if (run.ended) { reject(run.ENDED); return; }
        var start = Date.now(), h = null;
        var off = waiter(reject, function () { clearTimeout(h); });
        (function poll() {
          var v = null;
          try { v = cond(); } catch (e) { v = null; }
          if (v) { off(); resolve(v); return; }
          if (Date.now() - start > ms) { off(); resolve(null); return; }
          h = setTimeout(poll, every || 100);
        }());
      });
    };
    run.check = function () { if (run.ended) throw run.ENDED; };

    // -- posts

    function post(path, obj) {
      return new Promise(function (resolve) {
        try {
          if (!run.REPORT) { resolve(0); return; }
          var x = new XMLHttpRequest();
          x.open('POST', run.REPORT + path, true);
          x.timeout = 15000;
          x.setRequestHeader('Content-Type', 'text/plain');
          x.onload = function () { resolve(x.status); };
          x.onerror = function () { resolve(0); };
          x.ontimeout = function () { resolve(0); };
          x.send(JSON.stringify(obj));
        } catch (e) { resolve(0); }
      });
    }
    run.progress = function (text, data) {
      var p = { t: run.rel(), runId: R.runId, part: run.part, say: text };
      if (data !== undefined) p.data = data;
      return post('/progress', p);
    };
    run.sendReport = async function () {
      var code = 0;
      for (var i = 1; i <= 3 && code !== 200; i++) {
        code = await post('/report', R);
        R.reportPosts.push([run.rel(), code]);
        if (code !== 200 && i < 3) await sleep(3000);
      }
      return code;
    };

    // -- saved state (a resume after the app was closed)

    var STORE = opts.storeKey, RESUME_MS = opts.resumeMs || 30 * 60000;
    run.save = function () {
      try {
        localStorage.setItem(STORE, JSON.stringify({
          runId: R.runId, startedAt: R.startedAt, startedAtMs: run.startedAtMs, savedAt: Date.now(), finished: R.finished,
          done: R.done, parts: R.parts, loads: R.loads, interrupted: R.interrupted, lastTuneAt: run.lastTuneAt, list: R.list, channels: R.channels
        }));
      } catch (e) { R.errors.push([run.rel(), 'localStorage: ' + errText(e)]); }
    };
    run.loadSaved = function () {
      try {
        var s = JSON.parse(localStorage.getItem(STORE) || 'null');
        if (!s || s.finished || !s.savedAt || Date.now() - s.savedAt > RESUME_MS || !Array.isArray(s.done)) return null;
        return s;
      } catch (e) { return null; }
    };
    // a fresh run or the saved one; returns the saved state or null
    run.begin = function () {
      var saved = run.loadSaved();
      if (saved) {
        R.runId = saved.runId; R.startedAt = saved.startedAt; run.startedAtMs = saved.startedAtMs;
        R.done = saved.done; R.parts = saved.parts || {}; R.loads = saved.loads || []; R.interrupted = saved.interrupted || [];
        run.lastTuneAt = typeof saved.lastTuneAt === 'number' ? saved.lastTuneAt : 0;
      } else {
        run.startedAtMs = Date.now();
        R.runId = opts.kind.replace(/^fritizen-/, '') + '-' + run.startedAtMs.toString(36);
        R.startedAt = new Date(run.startedAtMs).toISOString();
      }
      R.loads.push({ at: new Date().toISOString(), resumed: !!saved, done: R.done.slice() });
      var left = run.LIMIT_MS - (Date.now() - run.startedAtMs);
      setTimeout(function () { run.end('limit', 'time limit ' + run.LIMIT_MS + ' ms'); }, Math.max(0, left));
      return saved;
    };

    // -- screen: one line

    var lineEl = document.getElementById('line');
    var cornerEl = document.getElementById('corner');
    run.line = function (text, overPicture) {
      document.body.classList.toggle('is-plane', !!overPicture);
      document.body.classList.toggle('is-dark', !overPicture);
      if (lineEl && lineEl.textContent !== text) lineEl.textContent = text;
      if (run.lineText !== text && R.screen.length < 120) R.screen.push([run.rel(), text]);
      run.lineText = text;
    };
    if (cornerEl) cornerEl.textContent = 'Fritizen E3 ' + opts.name + (run.BUILD && run.BUILD.commit ? ' · ' + run.BUILD.commit : '');
    window.FTV_E3_STATE = function () {
      return { name: run.phase, part: run.part, line: run.lineText || '', ended: run.ended, finished: R.finished, at: run.phaseAt || 0 };
    };
    run.setPhase = function (name) { run.phase = name; run.phaseAt = Date.now(); };

    // -- keys: OK or Back ends the run; on the last screen they close the app

    var KEY = { 13: 'OK', 10009: 'Zurück' };
    run.closing = false;
    run.exitApp = function (how) {
      run.progress('App wird beendet (' + how + ')').then(function () {
        try { tizen.application.getCurrentApplication().exit(); } catch (e) { document.title = 'exit'; }
      });
    };
    // run.onKey (a page that asks the viewer): function (keyCode) -> true: the key is the page's
    run.onKey = null;
    document.addEventListener('keydown', function (e) {
      if (R.keys.length < 200) R.keys.push([run.rel(), e.keyCode, run.phase]);
      if (run.onKey && !run.closing && !run.ended && run.onKey(e.keyCode)) { e.preventDefault(); return; }
      var k = KEY[e.keyCode];
      if (!k) return;
      e.preventDefault();
      if (run.closing) { run.closing = false; run.exitApp(k); return; }
      if (!run.ended && run.phase !== 'ending') run.end('user', k);
    });

    // -- hidden: the stream is stopped at once; when the page is shown again it starts anew and
    // goes on with the next part (the saved state); a fresh start of the app does the same

    run.reloadOnVisible = false;
    // run.expectHidden (a page that hides itself to measure the engine's own handling): the
    // change is only recorded (run.onVisibility gets it); the engine stops and tunes again itself
    run.expectHidden = false;
    run.onVisibility = null;
    document.addEventListener('visibilitychange', function () {
      R.visibility.push([run.rel(), document.hidden ? 'hidden' : 'visible', run.phase]);
      if (run.expectHidden) {
        if (run.onVisibility) { try { run.onVisibility(!!document.hidden); } catch (e) { R.errors.push([run.rel(), 'onVisibility: ' + errText(e)]); } }
        return;
      }
      if (document.hidden) {
        if (run.eng) { try { run.eng.send('stop', {}); } catch (e) { /* ignore */ } run.tunedId = null; }
        if (!run.ended) run.end('hidden', 'the app went to the background');
        run.progress('App verborgen');
      } else {
        run.progress('App wieder sichtbar');
        if (run.reloadOnVisible) setTimeout(function () { location.reload(); }, 300);
      }
    });

    // -- the engine

    run.msgs = [];            // [rel, type, payload] of this page load
    run.channels = null;
    run.listError = null;
    run.boxErrors = [];       // BOX_UNREACHABLE messages the box caused
    run.serviceErrors = [];   // BOX_UNREACHABLE messages the engine gave because its relay service did not answer
    run.onMessage = null;
    run.createEngine = function () {
      var eng = run.eng = FTV.createEngine({ onError: function (e) { R.errors.push([run.rel(), 'handler: ' + String(e && e.stack || e).slice(0, 400)]); } });
      ['channels', 'state', 'tracks', 'firstFrame', 'stats', 'signal', 'error'].forEach(function (type) {
        eng.on(type, function (p) {
          if (type === 'channels') { run.channels = p; return; }
          if (type === 'error' && !p.channelId) run.listError = p;
          // js/engine.js: "relay service not answering ...", "... the relay service answers pings
          // only", "relay service restarted n times" are the service's, not the box's
          if (type === 'error' && p.code === 'BOX_UNREACHABLE') (/relay service/.test(String(p.detail || '')) ? run.serviceErrors : run.boxErrors).push([run.rel(), p.detail, p.channelId]);
          if (run.msgs.length < 9000) run.msgs.push([run.rel(), type, p]);
          if (run.onMessage) { try { run.onMessage(type, p); } catch (e) { R.errors.push([run.rel(), 'onMessage: ' + errText(e)]); } }
        });
      });
      run.rtsp = U.rtspLog(run.svcGet, t0, 15000);
      return eng;
    };
    run.svcGet = function (path, timeoutMs) {
      // with the page's key, as the engine asks (service-interface.md, "Who may ask")
      return FTV.net.request({ url: run.eng.real.service.url(path), timeoutMs: timeoutMs || 4000 });
    };

    // the channel list; false when it did not come. One attempt by default: a failed list
    // fetch is one of the stop rules (the box does not answer)
    run.loadList = async function (attempts) {
      var n = attempts || 1;
      for (var attempt = 1; attempt <= n; attempt++) {
        run.channels = null; run.listError = null;
        run.eng.send('init', { box: '', profile: 'fast' });
        run.eng.send('setFormat', { format: 0 });
        run.eng.send('loadChannels', { separate: false, radio: true });
        await run.waitFor(function () { return run.channels || run.listError; }, 30000);
        R.list = { attempt: attempt, ok: !!run.channels, error: run.listError, count: run.channels ? run.channels.channels.length : 0, at: run.rel() };
        if (run.channels) return true;
        run.progress('Senderliste: ' + (run.listError ? run.listError.code : 'keine Antwort') + ', Versuch ' + attempt, R.list);
        if (attempt < n) await run.sleep(5000);
      }
      return false;
    };
    run.byName = function (re, kind) {
      var all = run.channels ? run.channels.channels : [];
      for (var i = 0; i < all.length; i++) if (re.test(all[i].name) && (!kind || (kind === 'radio') === (all[i].kind === 'radio'))) return all[i];
      return null;
    };

    // the first state playing/error of the channel since message index `mark`
    run.phaseSince = function (mark, id) {
      for (var i = mark; i < run.msgs.length; i++) {
        var m = run.msgs[i];
        if (m[1] === 'state' && m[2].channelId === id && (m[2].phase === 'playing' || m[2].phase === 'error')) return m[2].phase;
      }
      return null;
    };
    run.lastOf = function (type, id, mark, upto) {
      for (var i = (upto === undefined ? run.msgs.length : upto) - 1; i >= (mark || 0); i--) {
        var m = run.msgs[i];
        if (m[1] === type && (!id || !m[2] || m[2].channelId === undefined || m[2].channelId === id)) return m[2];
      }
      return null;
    };
    run.phasesSince = function (mark, fromRel, upto) {
      return run.msgs.slice(mark, upto === undefined ? run.msgs.length : upto).filter(function (m) { return m[1] === 'state'; })
        .map(function (m) { return [m[0] - fromRel, m[2].phase, m[2].channelId]; });
    };

    run.stopEngine = async function (why) {
      var from = run.msgs.length;
      run.eng.send('stop', {});
      run.tunedId = null;
      await waitPlain(function () { return run.msgs.slice(from).some(function (m) { return m[1] === 'state' && m[2].phase === 'idle'; }); }, 3000);
      if (why) run.progress('gestoppt (' + why + ')');
    };

    // One tune. o: { gapMs (the page's gap since its last tune request), options (configure
    // patch), waitMs (to playing or error; 0 = do not wait), beforeSend (async, the box check),
    // label }. Resolves the record; rejects with run.ENDED when the run ends meanwhile.
    run.tune = async function (ch, o) {
      if (run.tunedId === ch.id) await run.stopEngine('same channel again');
      run.check();
      var wait = run.lastTuneAt + o.gapMs - Date.now();
      if (wait > 0) await run.sleep(wait);
      if (o.beforeSend) await o.beforeSend();
      run.check();
      var rec = { label: o.label || ch.name, channel: brief(ch), options: run.eng.real.configure(o.options || {}), requestedAt: null, result: null, afterMs: null };
      rec.mark = run.msgs.length;
      run.lastTuneAt = Date.now();
      rec.requestedAtMs = run.lastTuneAt;
      rec.requestedAt = run.rel();
      run.eng.send('tune', { channelId: ch.id });
      run.tunedId = ch.id;
      if (o.waitMs) await run.settle(rec, ch, o.waitMs);
      return rec;
    };
    run.settle = async function (rec, ch, ms) {
      var end = await run.waitFor(function () { return run.phaseSince(rec.mark, ch.id); }, ms);
      rec.result = end || 'timeout';
      rec.afterMs = run.rel() - rec.requestedAt;
      if (rec.result === 'error') run.tunedId = null;
      return rec.result;
    };
    // what the engine knows of the current tune (also a failed one) and AVPlay's side
    run.facts = function (rec, upto) {
      var cur = run.eng.real.current();
      rec.phases = run.phasesSince(rec.mark, rec.requestedAt, upto);
      rec.firstFrame = run.lastOf('firstFrame', rec.channel.id, rec.mark, upto);
      rec.tracks = run.lastOf('tracks', rec.channel.id, rec.mark, upto);
      rec.error = run.lastOf('error', rec.channel.id, rec.mark, upto);
      if (cur && cur.channelId === rec.channel.id) {
        rec.engine = {
          gen: cur.gen, tuneId: cur.tuneId, marks: cur.marks, timing: cur.timing, svcOpts: cur.svcOpts, svcAnswer: cur.svcAnswer,
          bufferMs: cur.bufferMs, buffer: cur.buffer, prepRetries: cur.prepRetries, retryLog: cur.retryLog, retries: cur.retries,
          restarts: cur.restarts, stalls: cur.stalls, holds: cur.holds, heldMs: cur.heldMs, display: cur.display, playerError: cur.playerError,
          error: cur.error, stopReason: cur.stopReason
        };
        rec.avTracks = cur.avTracks;
        rec.facts = cur.facts;
      }
      var ps = null;
      try { ps = run.eng.real.player.snapshot(); } catch (e) { ps = { error: errText(e) }; }
      rec.player = ps ? { gen: ps.gen, stage: ps.stage, prepareMs: ps.prepareMs, bufferMs: ps.bufferMs, buffer: ps.buffer, calls: ps.calls, errors: ps.errors, events: (ps.events || []).slice(-15), nHolds: ps.nHolds, holdMs: ps.holdMs, closed: ps.closed, error: ps.error } : null;
      return rec;
    };

    // the engine's stats messages since message index `mark`, compact, and what they add up to
    run.statsOf = function (mark, fromRel, tuneId) {
      var list = run.msgs.slice(mark).filter(function (m) { return m[1] === 'stats'; });
      var series = list.map(function (m) {
        var p = m[2];
        return [m[0] - fromRel, p.kbps, p.rtpLoss, p.ccErrors, p.pauses100, p.maxPauseMs, p.holds, p.holdMs, p.svcCpuPct, p.bufferMs];
      });
      var last = list.length ? list[list.length - 1][2] : null;
      var cpu = list.map(function (m) { return m[2].svcCpuPct; }).filter(function (v) { return num(v) !== null; });
      var svc = run.eng.real.lastStats();
      var mine = svc && tuneId && svc.tuneId === tuneId ? svc : null;
      return {
        columns: ['tMs', 'kbps', 'rtpLoss', 'ccErrors', 'pauses100', 'maxPauseMs', 'holds', 'holdMs', 'svcCpuPct', 'bufferMs'],
        series: series,
        summary: {
          n: list.length, seconds: series.length ? Math.round((series[series.length - 1][0] - series[0][0]) / 1000) : 0,
          kbpsMean: mean(list.map(function (m) { return m[2].kbps; })),
          rtpLoss: last ? last.rtpLoss : null, ccErrors: last ? last.ccErrors : null, ccAv: mine ? num(mine.ccAv) : null,
          pauses100: last ? last.pauses100 : null, maxPauseMs: last ? last.maxPauseMs : null,
          holds: last ? last.holds : null, holdMs: last ? last.holdMs : null, bufferMs: last ? last.bufferMs : null,
          svcCpuPctMean: mean(cpu), svcCpuPctMax: cpu.length ? Math.max.apply(null, cpu) : null,
          svcUp: last ? last.svcUp : null, restarts: last ? last.restarts : null
        },
        svcLast: mine ? {
          tuneId: mine.tuneId, kbps: mine.kbps, rtpLoss: mine.rtpLoss, ccErrors: mine.ccErrors, ccAv: mine.ccAv, cpuPct: mine.cpuPct, latm: mine.latm,
          rtp: mine.rtp ? { packets: mine.rtp.packets, lost: mine.rtp.lost, maxGapMs: mine.rtp.maxGapMs, gaps: mine.rtp.gaps } : null
        } : null
      };
    };

    // -- the service (not the box)

    var SERVICE_WAIT_MS = 30000;   // the engine gives up on a lost service after 15 s; a new one answers 1-2 s after its launch
    R.serviceWaits = [];
    // null while the engine's service client has its service; otherwise why not
    run.serviceAway = function () {
      var s = run.eng && run.eng.real ? run.eng.real.service : null;
      if (!s) return null;
      try {
        var e = s.ending();
        if (e) return 'ending (' + e.why + ')';
        if (!s.isReady()) return s.startedAt() === null ? 'starting (it has not answered yet)' : 'lost (being started again)';
      } catch (x) { return null; }
      return null;
    };
    // waits until the engine has its service and a /ping of the page is answered; never ends the
    // run itself. Resolves { ok, waitedMs, away }
    run.waitService = async function (maxMs) {
      var t = Date.now(), away = null;
      for (;;) {
        away = run.serviceAway();
        if (!away) {
          var p = await run.svcGet('/ping', 1500);
          if (p && p.ok && p.json && p.json.ok) return { ok: true, waitedMs: Date.now() - t, away: null };
          away = 'no answer to /ping (' + (p ? p.error || 'HTTP ' + p.status : 'none') + ')';
        }
        if (Date.now() - t >= maxMs) return { ok: false, waitedMs: Date.now() - t, away: away };
        await run.sleep(250);
      }
    };
    // a failed request to the service, or the engine without its service: wait (bounded). true:
    // it answers again, go on; false: the run ended ('service')
    run.serviceTrouble = async function (what) {
      var at = run.rel(), away0 = run.serviceAway();
      var w = await run.waitService(SERVICE_WAIT_MS);
      var rec = { kind: 'wait', at: at, part: run.part, what: String(what).slice(0, 200), engineSaid: away0, ok: w.ok, waitedMs: w.waitedMs, last: w.away };
      if (R.serviceWaits.length < 40) R.serviceWaits.push(rec);
      run.progress('Dienst: ' + (w.ok ? 'antwortet wieder nach ' + w.waitedMs + ' ms' : 'kommt nicht wieder') + ' (' + rec.what + ')', rec);
      if (!w.ok) { run.end('service', rec.what + '; no answer again within ' + SERVICE_WAIT_MS + ' ms (' + w.away + ')'); return false; }
      noteReplaced();
      return true;
    };
    // before a part (or a run's first status check): at once when the engine has its service and
    // it answers /ping, else run.serviceTrouble. Resolves { ok: true, waitedMs }; throws
    // run.ENDED when the service does not come back
    run.serviceFirst = async function (label) {
      if (!run.serviceAway()) {
        var p = await run.svcGet('/ping', 1500);
        if (p && p.ok && p.json && p.json.ok) return { ok: true, waitedMs: 0 };
      }
      var t = Date.now();
      if (!(await run.serviceTrouble(label + ': the service is away (' + (run.serviceAway() || 'no answer to /ping') + ')'))) run.check();
      return { ok: true, waitedMs: Date.now() - t };
    };
    // a status check (a run's start, between series): the answer; a failed one is the service's
    // (run.serviceTrouble, then once more); a service that does not come back ends the run
    run.statusCheck = async function (label) {
      var st = await run.svcGet('/status', 3000);
      if (st && st.ok) return st;
      var why = st ? st.error || ('HTTP ' + st.status) : 'no answer';
      if (!(await run.serviceTrouble(label + ': service /status failed (' + why + ')'))) run.check();
      st = await run.svcGet('/status', 3000);
      if (!st || !st.ok) { run.end('service', label + ': service /status failed although the service answers /ping (' + (st ? st.error || ('HTTP ' + st.status) : 'no answer') + ')'); run.check(); }
      return st;
    };
    // what the page knows of the service when it sends a tune; svcChangedSince(mark): it went
    // away or was replaced since (a SETUP missing from the log is then not the box's)
    run.svcMark = function () {
      var s = run.eng.real.service;
      return { restarts: s.restarts(), waits: R.serviceWaits.length };
    };
    run.svcChangedSince = function (mark) {
      if (!mark) return false;
      return !!(run.serviceAway() || run.eng.real.service.restarts() !== mark.restarts || R.serviceWaits.length !== mark.waits);
    };
    // the engine's service has another start time than when the page last looked: the old log is
    // gone (rtspLog.serviceReplaced)
    var seenStartedAt = null;
    function noteReplaced() {
      var s = run.eng && run.eng.real ? run.eng.real.service : null;
      var cur = s ? s.startedAt() : null;
      if (cur === null) return;
      if (seenStartedAt !== null && cur !== seenStartedAt && run.rtsp) {
        var n = run.rtsp.serviceReplaced(cur);
        if (R.serviceWaits.length < 40) R.serviceWaits.push({ kind: 'replaced', at: run.rel(), part: run.part, what: 'a new service (start time ' + seenStartedAt + ' -> ' + cur + ')', requestsLostWithTheOld: n });
      }
      seenStartedAt = cur;
    }

    // -- the box: the stop rules on the service's own log

    // one look: the run ends ('box') on an RTSP request of this run without an answer for
    // noAnswerMs or a BOX_UNREACHABLE the box caused. A failed /log request or a service the
    // engine reports lost or ending: run.serviceTrouble (wait for the service, then look again;
    // 'service' when it does not come back). Resolves true when all is well.
    run.boxCheck = async function (noAnswerMs) {
      if (run.ended) return false;
      if (run.boxErrors.length) { var b = run.boxErrors[0]; run.end('box', 'BOX_UNREACHABLE: ' + b[1]); return false; }
      var away = run.serviceAway();
      if (away && !(await run.serviceTrouble('the engine reports its service ' + away))) return false;
      var ok = await run.rtsp.poll(2500);
      if (run.ended) return false;
      if (!ok) {
        var first = run.rtsp.firstFailure ? run.rtsp.firstFailure.error : '?';
        if (!(await run.serviceTrouble('service /log without an answer (' + first + ')'))) return false;
        ok = await run.rtsp.poll(2500);
        if (run.ended) return false;
        if (!ok) { run.end('service', 'service /log without an answer although the service answers /ping'); return false; }
      }
      noteReplaced();
      var u = run.rtsp.unanswered(noAnswerMs || 3000);
      if (u) { run.end('box', 'RTSP ' + u.method + ' without an answer for ' + Math.round((noAnswerMs || 3000) / 1000) + ' s', u); return false; }
      if (run.boxErrors.length) { var b2 = run.boxErrors[0]; run.end('box', 'BOX_UNREACHABLE: ' + b2[1]); return false; }
      return true;
    };
    // waits until no RTSP request of the run is without an answer (a fresh look at the log
    // each time): a tune is never queued at the service behind a request the box may not
    // answer; a request unanswered for noAnswerMs ends the run (boxCheck). Resolves the ms waited.
    run.noPending = async function (noAnswerMs) {
      var t = Date.now();
      for (;;) {
        if (!(await run.boxCheck(noAnswerMs))) run.check();
        if (!run.rtsp.pending().length) return Date.now() - t;
        await run.sleep(100);
      }
    };
    run.boxRule = null;      // extra rule of the page: function () -> reason or null
    // polls every everyMs until the returned function is called or the run ends
    run.watchBox = function (everyMs, noAnswerMs) {
      var on = true;
      (async function loop() {
        while (on && !run.ended) {
          var t = Date.now();
          var ok = await run.boxCheck(noAnswerMs);
          if (!ok) return;
          if (run.boxRule) {
            var why = run.boxRule();
            if (why) { run.end('box', why); return; }
          }
          await sleep(Math.max(20, everyMs - (Date.now() - t)));
        }
      }()).catch(function (e) { R.errors.push([run.rel(), 'watchBox: ' + errText(e)]); });
      return function () { on = false; };
    };

    // -- the end

    // the service's status in short
    run.statusBrief = function (st) {
      var j = st && st.json ? st.json : null;
      if (!j) return { error: st ? st.error || ('HTTP ' + st.status) : 'no answer', ms: st ? st.ms : null };
      return { version: j.version, node: j.node, uptimeMs: j.uptimeMs, state: j.state, tune: j.tune ? { id: j.tune.id, url: j.tune.url, session: j.tune.session ? { sessionId: j.tune.session.sessionId, state: j.tune.session.state } : null } : null,
        lastTeardown: j.lastTeardown, lastError: j.lastError, memory: j.memory, internalErrors: j.internalErrors, cpuMs: j.cpuMs, config: j.config ? { minTuneGapMs: j.config.minTuneGapMs, rtspTimeoutMs: j.config.rtspTimeoutMs, keepaliveMs: j.config.keepaliveMs } : null };
    };
    run.engineSummary = function () {
      var snap = run.eng.real.snapshot();
      return {
        options: run.eng.real.options(), createdAt: snap.createdAt, service: snap.service, worker: snap.worker, list: snap.list,
        history: snap.history.map(function (h) { return { gen: h.gen, name: h.name, tuneId: h.tuneId, error: h.error, prepRetries: h.prepRetries, retryLog: h.retryLog, buffer: h.buffer, svcAnswer: h.svcAnswer, stopReason: h.stopReason, firstFrame: h.firstFrame }; }),
        log: run.eng.real.log().slice(-250)
      };
    };
    // the report and the last line. how: { reason, line (German, the first part), statusCheck,
    // logTail (read the service's /log once more), keepEngine }
    run.close = async function (how) {
      R.finishReason = how.reason;
      if (run.rtsp) R.rtsp = run.rtsp.out(t0);
      if (how.status !== undefined) R.service = Object.assign({}, R.service || {}, { status: how.status });
      if (how.logTail) {
        var lg = await run.svcGet('/log', 4000);
        R.service = Object.assign({}, R.service || {}, { log: lg && lg.json && lg.json.lines ? lg.json.lines.slice(-200) : { error: lg ? lg.error || ('HTTP ' + lg.status) : 'no answer' } });
        if (run.rtsp) R.rtsp = run.rtsp.out(t0);
      }
      try { R.engine = run.engineSummary(); } catch (e) { R.engine = { error: errText(e) }; }
      R.finished = true;
      R.ok = !R.error;
      R.finishedAt = new Date().toISOString();
      R.wallMs = run.startedAtMs ? Date.now() - run.startedAtMs : null;
      run.save();
      run.setPhase('reporting');
      var code = await run.sendReport();
      try { run.eng.real.close(); } catch (e) { /* ignore */ }
      run.setPhase('done');
      run.line(how.line + ' ' + (code === 200 ? 'Der Bericht ist beim PC angekommen.' : 'Der Bericht kam beim PC nicht an.') + ' OK oder Zurück schließt die App.', false);
      run.closing = true;
      run.progress('Fertig (' + how.reason + '), Bericht ' + code);
      return code;
    };

    // the app was hidden: the stream is stopped (at once, in the visibility handler); the
    // parts done are saved, the next load goes on with the next part
    run.interrupted = async function () {
      run.setPhase('interrupted');
      R.interrupted.push({ part: run.part, at: new Date().toISOString(), reason: run.ended.reason, partial: run.part ? R.parts[run.part] || null : null });
      run.line('Messung unterbrochen. Beim nächsten Start geht sie weiter.', false);
      run.save();
      run.reloadOnVisible = true;
      await run.progress('unterbrochen (' + run.ended.reason + ') in Teil ' + run.part, { done: R.done, parts: R.parts, rtsp: run.rtsp ? run.rtsp.out(t0) : null });
      if (!document.hidden) setTimeout(function () { location.reload(); }, 1000);
    };

    return run;
  };
})();
