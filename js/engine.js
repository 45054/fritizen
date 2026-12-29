// SPDX-License-Identifier: GPL-3.0-or-later
// FTV.createEngine: the real engine (route B'), docs/engine-interface.md. The same object as
// the mock (send/on/off), built from
//   - the relay service in the app package (service/, docs/service-interface.md), which holds
//     the box session and serves the channel's transport stream on 127.0.0.1:8791
//     (js/engine/svc.js: start, watchdog, event stream);
//   - webapis.avplay playing http://127.0.0.1:8791/av.ts on the TV's video plane
//     (js/engine/avplayer.js);
//   - channel_core in a worker (js/engine.worker.js) for the channel list and the programme
//     data read from /tables.ts: of the multiplex being watched on the way, of every other
//     one on request (`sweep`, the picture paused: the box gives one stream per device);
//   - js/engine/keep.js for the programme data kept across starts;
//   - js/engine/teletext.js for the teletext of the playing channel, read from /text.ts and
//     decoded (js/teletext/ttx.js) in the page while the interface asks for it;
//   - js/engine/dvbsubs.js for the DVB subtitles of the channel, read from /subs.ts and decoded
//     (js/dvbsub/dvbsub.js) in the page while one is chosen;
//   - js/engine/subtitles.js for the subtitles chosen with `selectSubs`, a teletext page or DVB
//     subtitles, sent as `subtitle` messages when their picture is on the screen (subtitleDue()
//     below);
//   - the service's radiotext events for the text of a radio channel;
//   - js/engine/tracks.js for track labels, the PMT-to-AVPlay audio mapping and the display
//     method of the picture format.
// Classic script, ES2017. Configuration: FTV.ENGINE_DEFAULTS, overridden by the global
// FTV_ENGINE_CONFIG (dev pages) and deps.config.
//
//   var engine = FTV.createEngine(deps);
//   deps (all optional): config, env ({ fetch, XMLHttpRequest, AbortController, TextDecoder }),
//     now(), setTimeout, clearTimeout, doc, tizen, avplay (object or getter), Worker,
//     raf(fn), onError(e), wasm (the module bytes instead of loading config.wasmUrl)
//   engine.videoPlane === true: the picture is on the TV's video plane, not in #video
//   engine.teletext() -> { channelId, state, store }: the pages of the `teletext` messages
//   engine.real: diagnostics (snapshot(), log(), service, player, config)
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  var DEFAULTS = {
    serviceBase: 'http://127.0.0.1:8791',
    listMaxBytes: 1024 * 1024,             // a channel list larger than this is not taken
    serviceKey: 'auto',                    // 'auto': the app's key on the TV, none elsewhere; a string: that key; null: none
    serviceAppId: 'Fritizen01.Relay',      // config.xml <tizen:service id>
    defaultBox: '192.168.178.1',           // init { box: '' }; the service takes only an IPv4 address of a home network
    listBase: null,                        // dev: where the M3U requests go instead of the box (listUrl)
    // The box found by the app: when the channel list does not come from the address in use,
    // the relay service asks the home network once (POST /find, SSDP), and a FRITZ! device
    // with DVB-C that answers at another address becomes the box (the `box` message). With no
    // address entered the search already starts when the list has not come after findAfterMs.
    findBox: true,
    findAfterMs: 2500,
    // AVPlay buffer in ms for PLAYER_BUFFER_FOR_PLAY and _RESUME: one number for every profile,
    // or one per profile. The one place for it. 1000 to 10000; AVPlay takes whole seconds
    // (unsigned long), see js/engine/avplayer.js for 1500. The interface's setting "Puffer"
    // arrives as init.bufferMs and takes the place of both.
    bufferMs: { fast: 1000, stable: 2000 },
    // Options of POST /tune sent with every tune (docs/service-interface.md): psi 'box' | 'pat' |
    // 'patpmt', latm 'pass' | 'adts' | 'adts2', text 'pass' | 'drop' (teletext and subtitle PIDs
    // left out of the player's stream, which AVPlay does not draw; no gain on the TV, so the
    // service's default 'pass'); null = the service's default (box, pass, pass, off). psi 'pat': the
    // player gets a PAT that names the tuned programme alone. AVPlay finds no programme behind
    // the 32nd of a PAT, and a multiplex of radio stations has 46 (docs/measurements.md §5.4).
    // latm 'adts': radio sound (AAC-LATM) plays through AVPlay only rewrapped ('pass' gives no
    // sound on the TV, 'adts' and 'adts2' play); channels without LATM are not touched.
    // fill 'off' | 'es2' (2 MiB without content ahead of the first picture: AVPlay prepares sooner,
    // with more short holds, docs/measurements.md §3.10) is the setting "Schneller umschalten"
    // (init.quickStart).
    svcTune: { psi: 'pat', latm: 'adts', text: null, fill: null },
    // Retries after AVPlay failed to open or prepare (or never ran): the player is opened again
    // on the open session, asked for with POST /tune reuse 'only' (never a box request).
    retryPrepare: 1,
    // play() this long after AVPlay is prepared (0-3000 ms). 0 in the app; the start-filling run
    // (dev/e3/fill.js) asks whether the filling's short holds go away with a wait.
    playDelayMs: 0,
    // Automatisch (format 0): 'avplay' = PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO (AVPlay follows the
    // stream's DAR/PAR); 'rect' = FULL_SCREEN inside a rect computed from the service's DAR.
    autoDisplay: 'avplay',
    workerUrl: 'js/engine.worker.js',
    wasmUrl: 'wasm/channel_core.wasm',
    useWorker: true,
    tables: true,                          // read the programme data from /tables.ts while a channel plays
    tablesVia: 'worker',                   // 'worker': the worker fetches /tables.ts; 'page': the page reads, the worker parses
    // how long the tables of a multiplex are read after a tune and in a sweep: the box's
    // multiplexes repeat the programmes of the next days about every 10 s (js/engine.worker.js)
    tablesReadMs: 11000,
    // the programme data kept across starts (js/engine/keep.js): read once before the first
    // channel list (later when the database has not answered after keepLoadMs), written
    // when the worker hands a new snapshot out, at most every keepEveryMs
    keep: true,
    keepLoadMs: 1500,
    keepEveryMs: 300000,
    // sweep: a multiplex whose reading has not ended this long after the reading time counts
    // as failed; after sweepMaxFails failed multiplexes in a row the sweep ends early
    sweepSlackMs: 6000,
    sweepMaxFails: 3,
    eventsVia: 'fetch',
    startTimeoutMs: 8000,
    pingMs: 3000,
    eventsSilentMs: 12000,
    tuneTimeoutMs: 15000,
    // Time limits of a tune that neither plays nor fails. Measured on the TV (E3 rounds A and B
    // and the gap run, 2026-12-19, 50 first pictures): zap at most 4.9 s (radio; TV and SD up to
    // 4.6 s), prepareAsync at most 4.5 s, play() to a running clock at most 2.0 s, POST /tune at
    // most 0.3 s. One AVPlay stage (prepare, or play to a running clock) that takes longer
    // counts as failed (the retry rule then applies): 7 s and 4 s, about 1.6 and 2 times the
    // longest measured. tuneLimitMs is the end of every tune that has not played by then,
    // counted from its POST /tune (the tune gap and the service start are not in it): one
    // stuck stage (at most 4.5 + 4 s), the 0.6 s wait for the service's reason and one retry at
    // the measured maxima (0.3 + 4.5 + 2 s) fit in 16 s; nothing after it is silent.
    prepareTimeoutMs: 7000,
    runTimeoutMs: 4000,
    tuneLimitMs: 16000,
    serviceLostFailMs: 15000,
    // a service that ends itself (state idle "shutdown: ..."): a new one is launched once a ping
    // has no answer at least this long after it said so (on the TV it answered on open
    // connections for 0.8 s and was gone 1.1 s after it, round C of 2026-12-19), after
    // serviceEndMaxMs in any case (js/engine/svc.js)
    serviceEndWaitMs: 1500,
    serviceEndMaxMs: 5000,
    // after the page is visible again, the last channel is tuned this much later; 0: right after
    // the visibility handlers of that event (the store's own tune comes first), no timer (the
    // page's timers are late right after the return: 0.4 s took 1.1 s on the TV, round C)
    resumeDelayMs: 0,
    // network loss (docs/architecture.md §6): how often the platform is asked while the network is down, and
    // how long after it is back the last channel is tuned again
    netPollMs: 2000,
    netResumeDelayMs: 1500,
    // at least this long between two tune requests to the service (box protection after the
    // box restart of 2026-12-18; the service keeps a gap of its own). A tune within the gap waits;
    // the newest wins. Values below MIN_TUNE_GAP_MS are raised to it. 2 s: 20 changes 2 s apart
    // ran on the TV with every RTSP request answered (docs/measurements.md §3.6), and 2 s was chosen
    // for daily use (docs/architecture.md §9). Nothing below 2 s is released.
    minTuneGapMs: 2000,
    // launch the relay service when this script loads on the TV, before the page boots
    earlyStart: true,
    epgTickMs: 30000,
    // teletext (js/engine/teletext.js), only while the interface asks for it: at most one
    // `teletext` message in this time; a stream that breaks off is opened again after
    // teletextRetryMs, this many times in a row (the DVB subtitles' stream too)
    teletextNotifyMs: 200,
    teletextRetryMs: 1000,
    teletextRetries: 3,
    // subtitles: added to the time subtitleDue() finds, + later, - earlier (ms); a teletext
    // subtitle that nothing clears goes after subsMaxMs (DVB subtitles bring a time of their own,
    // and have this one after a loss);
    // DVB subtitles come about subsDvbLeadMs before their picture (1.8 to 5.6 s measured), used
    // only while the time stamps do not say it
    subsTrimMs: 0,
    // how far the picture has fallen behind since it began, for subtitleDue(): 'holds' = the
    // player's holds added up, 'clock' = by the player's own clock (pictureLag() below)
    subsLag: 'holds',
    subsMaxMs: 20000,
    subsDvbLeadMs: 3500,
    debug: false
  };
  FTV.ENGINE_DEFAULTS = DEFAULTS;

  var MIN_TUNE_GAP_MS = 2000;
  var PTS_WRAP_MS = 8589934592 / 90;     // the time stamps of a stream start again after 2^33 ticks (26.5 h)
  var BUFFER_MIN_MS = 1000, BUFFER_MAX_MS = 10000;
  var PSI_MODES = ['box', 'pat', 'patpmt'], LATM_MODES = ['pass', 'adts', 'adts2'], TEXT_MODES = ['pass', 'drop'];
  var FILL_MODES = ['off', 'es2'];
  FTV.ENGINE_LIMITS = { minTuneGapMs: MIN_TUNE_GAP_MS, bufferMinMs: BUFFER_MIN_MS, bufferMaxMs: BUFFER_MAX_MS, psi: PSI_MODES, latm: LATM_MODES, text: TEXT_MODES, fill: FILL_MODES };

  var CODES = { TUNERS_BUSY: 1, BOX_UNREACHABLE: 1, NO_DATA: 1, SCRAMBLED: 1, UNSUPPORTED_FORMAT: 1, NETWORK_DOWN: 1 };
  function isCode(code) { return Object.prototype.hasOwnProperty.call(CODES, String(code)); }

  function merge() {
    var out = {};
    for (var i = 0; i < arguments.length; i++) {
      var o = arguments[i];
      if (!o) continue;
      Object.keys(o).forEach(function (k) { out[k] = o[k]; });
    }
    return out;
  }

  function publicChannel(c) {
    return { id: c.id, num: c.num, name: c.name, short: c.short, kind: c.kind, mux: c.mux, enc: !!c.enc, logo: c.logo || [] };
  }

  // The parts are classic scripts on the page (index.html loads them before this file); in
  // Node each is its own module.
  var NODE = typeof module !== 'undefined' && module.exports && typeof require === 'function';
  function lib(name, file, pick) {
    if (FTV[name]) return FTV[name];
    if (!NODE) return null;
    var m = require(file);
    return pick ? m[pick] : m;
  }

  function coreError(code, detail) {
    var e = new Error(code + (detail ? ': ' + detail : ''));
    e.code = code;
    e.detail = detail || '';
    return e;
  }

  FTV.createEngine = function (deps) {
    deps = deps || {};
    var cfg = merge(DEFAULTS, root.FTV_ENGINE_CONFIG, deps.config);
    // the key for the service: on the TV the app's own (FTV.serviceKey), elsewhere none unless given
    if (cfg.serviceKey === 'auto') cfg.serviceKey = root.tizen && typeof root.tizen === 'object' && FTV.serviceKey ? FTV.serviceKey(root) : null;
    var now = deps.now || function () { return Date.now(); };
    // For distances between two moments: a clock that nobody sets. It begins with the time of day
    // of now(), so its values can be read beside the others in snapshot().
    var perf = root.performance && root.performance.now ? root.performance : null;
    var monoBase = perf ? Date.now() - perf.now() : 0;
    var mono = deps.mono || deps.now || (perf ? function () { return Math.round(monoBase + perf.now()); } : now);
    var setT = deps.setTimeout || function (fn, ms) { return setTimeout(fn, ms); };
    var clearT = deps.clearTimeout || function (h) { clearTimeout(h); };
    var env = merge(deps.env, { setTimeout: setT, clearTimeout: clearT });
    var doc = deps.doc !== undefined ? deps.doc : (root.document || null);
    var tz = deps.tizen !== undefined ? deps.tizen : (root.tizen && typeof root.tizen === 'object' ? root.tizen : null);
    var getAv = deps.avplay !== undefined
      ? (typeof deps.avplay === 'function' ? deps.avplay : function () { return deps.avplay; })
      : function () { var w = root.webapis; return w && w.avplay ? w.avplay : null; };
    var WorkerCtor = deps.Worker !== undefined ? deps.Worker : (typeof root.Worker === 'function' ? root.Worker : null);
    var raf = deps.raf !== undefined ? deps.raf
      : (typeof root.requestAnimationFrame === 'function' ? function (fn) { return root.requestAnimationFrame(fn); } : null);
    var onHandlerError = deps.onError || function (e) { if (root.console && root.console.error) root.console.error('FTV engine handler', e); };
    var net = lib('net', './engine/net.js');
    var tracksLib = lib('engineTracks', './engine/tracks.js');
    var createServiceClient = lib('createServiceClient', './engine/svc.js');
    var createAvPlayer = lib('createAvPlayer', './engine/avplayer.js');
    var createChannelWorker = lib('createChannelWorker', './engine.worker.js');
    var loadCore = lib('loadCore', './core.js', 'loadCore');
    var logoNames = lib('logoNames', './logo-names.js');
    var createKeep = lib('createKeep', './engine/keep.js');
    var createTeletext = lib('createTeletext', './engine/teletext.js');
    var createSubtitles = lib('createSubtitles', './engine/subtitles.js');
    var ttxLib = lib('ttx', './teletext/ttx.js');
    var createDvbSubs = lib('createDvbSubs', './engine/dvbsubs.js');
    var dvbLib = lib('dvbsub', './dvbsub/dvbsub.js');
    var keep = deps.keep !== undefined ? deps.keep : (cfg.keep && createKeep ? createKeep({ now: now }) : null);

    // ---- log and emission

    var logs = [];
    function log(text) {
      var line = new Date(now()).toISOString().slice(11, 23) + ' ' + text;
      logs.push(line);
      if (logs.length > 400) logs.shift();
      if (cfg.debug && root.console && root.console.log) root.console.log('[engine] ' + text);
    }

    var handlers = {};
    var queue = [];
    var flushTimer = null;
    var sentLog = [];
    function emit(type, payload) {
      queue.push({ type: type, payload: payload });
      sentLog.push([now(), type, payload && payload.phase ? payload.phase : (payload && payload.code ? payload.code : '')]);
      if (sentLog.length > 80) sentLog.shift();
      if (flushTimer === null) flushTimer = setT(flush, 0);
    }
    function flush() {
      flushTimer = null;
      var q = queue;
      queue = [];
      for (var i = 0; i < q.length; i++) {
        var list = (handlers[q[i].type] || []).slice();
        for (var j = 0; j < list.length; j++) {
          try { list[j](q[i].payload); } catch (e) { onHandlerError(e); }
        }
      }
    }

    // ---- state

    var E = {
      box: '', profile: 'fast', format: 0, roiOk: null,
      channels: [], byId: {}, lists: null, listReq: 0, listInfo: null, find: null,
      cur: null, gen: 0, lastId: null, resumeId: null, hidden: false, visLog: [],
      svcTunes: {}, svcTuneIds: [], hello: null, lastStats: null, lastSignal: null,
      radioText: { channelId: null, text: '', title: '', artist: '' },     // as last sent to the interface
      tables: null, tablesLog: [], tablesFallback: false, selectSubs: null, history: [],
      kept: { loaded: null, saved: null, saves: 0, error: null },
      lostTimer: null, lastTuneSentAt: null, gapTimer: null, limitTimer: null, createdAt: now()
    };

    // the launch made when this script loaded (FTV.engineEarly, below), taken by one engine
    var early = deps.early !== undefined ? deps.early : FTV.engineEarly || null;
    if (deps.early === undefined) FTV.engineEarly = null;
    var svc = createServiceClient({
      config: cfg, env: env, net: net, tizen: tz, log: log, now: now, early: early,
      hidden: function () { return E.hidden; },
      onEvent: onServiceEvent, onLost: onServiceLost, onBack: onServiceBack
    });
    // a service URL as logs and reports may show it: without the page's key
    var player = createAvPlayer({ avplay: getAv, doc: doc, env: env, now: now, mono: mono, log: log, net: net,
      hide: function (u) { return String(u).replace(/([?&]k=)[A-Za-z0-9_-]+/g, '$1…'); } });
    if (getAv()) player.ensureObject();

    // ---- teletext, on request

    function sayTeletext(m) { emit('teletext', m); }
    var nothing = function () {};
    var ttx = createTeletext ? createTeletext({ net: net, ttx: ttxLib, env: env, now: mono, perf: deps.perf, config: cfg, log: log,
      url: function (path) { return svc.url(path); }, emit: sayTeletext,
      onPage: function (pg) { subs.page(pg); }, onBreak: function () { subs.clear(); }, onSubsEnd: function (why, error) { subs.stop(why, error); } })
      // a test page that does not load js/engine/teletext.js
      : { ask: function () { sayTeletext({ channelId: null, state: 'error', pages: 0, clock: '', detail: 'js/engine/teletext.js is not loaded' }); },
        leave: nothing, end: nothing, tune: nothing, subs: function () { return false; }, snapshot: function () { return null; },
        view: function () { return { channelId: null, state: 'off', store: null }; } };

    // What the channel carries beside picture and sound ends with its tune: the teletext, the
    // subtitles and the radio text.
    function endText(why) {
      ttx.end(why);
      dvb.stop(why);
      subs.stop(why);
      radioText(null, null);
    }

    // ---- radio text, sent by the service when it changes

    // t: the tune, r: the service's radiotext event (or the same fields out of its hello).
    // A message only when what is shown changes; without a tune: nothing to show.
    function radioText(t, r) {
      var m = { channelId: t ? t.channelId : E.radioText.channelId, text: r ? String(r.text || '') : '', title: r ? String(r.title || '') : '', artist: r ? String(r.artist || '') : '' };
      var o = E.radioText;
      if (m.text === o.text && m.title === o.title && m.artist === o.artist && (!m.text || m.channelId === o.channelId)) return;
      E.radioText = m;
      emit('radiotext', m);
    }

    // ---- subtitles, from teletext and DVB

    var dvb = createDvbSubs ? createDvbSubs({ net: net, dvbsub: dvbLib, env: env, now: mono, perf: deps.perf, config: cfg, log: log,
      url: function (path) { return svc.url(path); },
      onPicture: function (pic) { subs.picture(pic); }, onLost: function () { subs.lost(); }, onBreak: function () { subs.clear(); }, onEnd: function (why, error) { subs.stop(why, error); } })
      : { start: function () { return false; }, stop: nothing, snapshot: function () { return null; } };
    var subs = createSubtitles ? createSubtitles({ ttx: ttxLib, dvbsub: dvbLib, env: env, now: mono, config: cfg, log: log, due: subtitleDue,
      area: function () { var f = E.cur && E.cur.facts; return tracksLib.pictureArea(E.format, f && f.video ? f.video.dar : null, E.roiOk !== false); },
      clock: function () { return player.currentTime(); }, emit: function (m) { emit('subtitle', m); } })
      : { start: nothing, page: nothing, picture: nothing, lost: nothing, place: nothing, clear: nothing, stop: nothing, snapshot: function () { return null; } };

    // When to show a subtitle: the one place that decides it. `pts`: its time stamp (ms) or null,
    // `at`: when it arrived in the page, `lead`: how long before its picture such a one arrives as a
    // rule. -> { at, by }, times by mono()
    // 'pts': the player's clock began to move at t.runMono, taken as the moment when the keyframe
    // with the time stamp startPts.reader (the first one the service gave the player) came on
    // the screen; from then on the picture runs in real time, except for pictureLag(). So the
    // time on the way through the service, the network and the decoder does not count.
    // 'buffer': that is not known (yet), or the time stamps do not fit (the channel began them
    // anew): the arrival plus that lead, the player's buffer and pictureLag(), a rough value.
    // Whether they fit is asked of the stamps alone: a picture that fell behind says nothing about them.
    // Neither is checked on the TV (docs/known-issues.md, issue 4).
    function subtitleDue(pts, at, lead) {
      var t = E.cur, st = E.lastStats, buffer = t && t.buffer && t.buffer.appliedMs ? t.buffer.appliedMs : 1000;
      var start = t && st && st.tuneId === t.tuneId && st.timing && st.timing.startPts ? st.timing.startPts.reader : null;
      var lag = t && t.running ? pictureLag(t) : 0;
      if (t && t.running && typeof start === 'number' && pts !== null) {
        // the stamps say the distance but for whole wraps, the time since the start says how many
        var d = pts - start;
        d += Math.round((at - t.runMono - d) / PTS_WRAP_MS) * PTS_WRAP_MS;
        var ahead = t.runMono + d - at;
        if (ahead + lag > -2000 && ahead < buffer + 8000 + (lead || 0)) return { at: at + ahead + lag + cfg.subsTrimMs, by: 'pts' };
      }
      return { at: at + (lead || 0) + buffer + lag + cfg.subsTrimMs, by: 'buffer' };
    }

    // How far (ms) the picture is behind a player that never stopped, now: the one place where the
    // two readings of a gap in the stream differ (config.subsLag). When data only came late, both
    // give the time of the holds. When data was lost, the time stamps jump, and it is not known
    // what AVPlay does after its hold (docs/known-issues.md, issue 4):
    // 'holds': it lets the missing time pass as well; the picture stays behind by the whole hold.
    // 'clock': whatever its clock says. If that jumps with the time stamps, the picture is behind by
    // the hold less the jump; if it runs on from where it stood, this comes to the same as 'holds'.
    function pictureLag(t) {
      var c = cfg.subsLag === 'clock' && t.runClock !== null && player.generation() === t.playerGen ? player.currentTime() : null;
      return typeof c === 'number' ? mono() - t.runMono - (c - t.runClock) : holdsOf(t).holdMs || 0;
    }

    // What decides between the two on the TV: once per `stats` event while subtitles are on, a
    // point { ms since the picture began, clock (the player's since then), holdMs, missingMs
    // (skipped by the time stamps of the audio as they arrived) }; kept are the points on both
    // sides of every change of 200 ms or more between two of them.
    function noteClock(t) {
      if (!subs.snapshot() || !subs.snapshot().on || t.runClock === null) return;
      var pids = E.lastStats.timing && E.lastStats.timing.pids || [], c = player.currentTime(), missing = 0;
      if (typeof c !== 'number') return;
      pids.forEach(function (p) { if (p.kind === 'audio' && p.missingMs > missing) missing = p.missingMs; });
      var p = { ms: mono() - t.runMono, clock: Math.round(c - t.runClock), holdMs: holdsOf(t).holdMs, missingMs: Math.round(missing) };
      var o = t.clockLast, list = t.clockPoints;
      t.clockLast = p;
      if (!o) { list.push(p); return; }
      if (Math.abs((p.ms - p.clock) - (o.ms - o.clock)) < 200 && p.holdMs - o.holdMs < 200 && p.missingMs - o.missingMs < 200) return;
      if (list[list.length - 1] !== o) list.push(o);
      list.push(p);
      if (list.length > 40) list.splice(0, list.length - 40);
    }

    function selectSubs(index) {
      var t = E.cur, track = t && !t.ended && index !== null && t.subs[index] || null;
      E.selectSubs = { index: index, page: track ? track.page : null, result: 'off', at: now() };
      if (!track) {
        if (index !== null) E.selectSubs.result = 'no such track';
        ttx.subs(t, null);
        dvb.stop('off');
        subs.stop('off');
        return;
      }
      if (t.subsPage === track.page && subs.snapshot() && subs.snapshot().on) return;
      var isDvb = track.kind === 'dvb';
      if (isDvb) ttx.subs(t, null); else dvb.stop('another one');
      if (isDvb ? dvb.start(t, track) : ttx.subs(t, track.page)) {
        E.selectSubs.result = 'on';
        t.subsPage = track.page;
        subs.start(t.channelId, track.page, isDvb);
      } else {
        E.selectSubs.result = 'not available';
        subs.stop('not available');
      }
    }

    // The subtitles known by now, added to the tune's list; true if there is something new. The DVB
    // ones first: the PMT names them all at once, with their language, and they are what the
    // broadcaster drew.
    function findSubs(t) {
      if (!createSubtitles || !t.facts) return false;
      var on = subs.snapshot() && subs.snapshot().on ? t.subs[tracksLib.indexOfSubs(t.subs, { page: t.subsPage })] : null;
      var news = createDvbSubs && dvbLib ? tracksLib.addDvbSubtitles(t.subs, t.facts.streams) : false;
      if (on && on.kind === 'dvb') followDvb(t, on);
      if (!createTeletext || !ttxLib) return news;
      var pid = createTeletext.pidOf(t.facts);
      return tracksLib.addSubtitles(t.subs, (t.facts.streams || []).filter(function (s) { return s.pid === pid && s.kind === 'teletext'; })[0]) || news;
    }

    // A new PMT: the DVB subtitles that are on may have another PID now, or be gone.
    function followDvb(t, on) {
      var i = tracksLib.indexOfSubs(t.subs, on);
      if (i >= 0) { if (t.subs[i].page !== on.page) selectSubs(i); return; }
      dvb.stop('gone');
      subs.stop('gone', 'PID ' + on.pid + ' is not in the new PMT');
    }

    // ---- worker (channel_core)

    var W = { w: null, local: null, ready: null, seq: 0, pending: {}, mode: null, error: null, initMs: null, crashes: [], gen: 0 };

    // The channel module stopped (a trap in channel_core; the worker says so once): the
    // worker is ended and the module is loaded again by whoever needs it next. What it knew
    // is gone with it, so after a stop while reading programme data the channel list is
    // loaded again by itself, twice in a run at most.
    function workerCrashed(m) {
      if (!W.w && !W.local) return;
      var during = String(m.during || '?'), detail = String(m.detail || '').slice(0, 200);
      W.crashes.push({ at: now(), during: during, detail: detail });
      if (W.crashes.length > 8) W.crashes.shift();
      W.gen += 1;
      W.error = 'channel_core stopped during ' + during + ': ' + detail;
      log(W.error + '; it is loaded again when it is needed');
      if (W.w) { try { W.w.terminate(); } catch (e) { /* gone */ } }
      W.w = null; W.local = null; W.ready = null;
      Object.keys(W.pending).forEach(function (id) {
        var p = W.pending[id];
        delete W.pending[id];
        clearT(p.timer);
        p.reject(coreError('CORE_CRASHED', detail));
      });
      var spontaneous = during === 'feed' || during === 'epg' || during === 'keep' || (during === 'import' && K.late);
      if (spontaneous && E.loadParams && W.crashes.length <= 2) {
        setT(function () { if (!W.w && !W.local && !W.ready && E.loadParams) loadChannels(E.loadParams, { found: null }); }, 500);
      }
    }

    function wpost(m, transfer) {
      if (W.w) { try { W.w.postMessage(m, transfer || []); } catch (e) { log('worker postMessage: ' + net.errText(e)); } }
      else if (W.local) W.local(m);
    }
    function wcall(m, timeoutMs, transfer) {
      return new Promise(function (resolve, reject) {
        var id = ++W.seq;
        m.id = id;
        var timer = setT(function () {
          delete W.pending[id];
          reject(coreError('WORKER_TIMEOUT', m.type + ' not answered within ' + (timeoutMs || 20000) + ' ms'));
        }, timeoutMs || 20000);
        W.pending[id] = { resolve: resolve, reject: reject, timer: timer };
        wpost(m, transfer);
      });
    }
    function onWorkerMessage(m) {
      if (!m || !m.type) return;
      if (m.type === 'reply') {
        var p = W.pending[m.id];
        if (!p) return;
        delete W.pending[m.id];
        clearT(p.timer);
        if (m.ok) p.resolve(m.result);
        else p.reject(coreError(m.error.code, m.error.detail || m.error.message));
        return;
      }
      if (m.type === 'epg') {
        if (E.byId[m.channelId]) emit('epg', { channelId: m.channelId, status: m.status, events: m.events });
        return;
      }
      if (m.type === 'tables') { onTablesEvent(m); return; }
      if (m.type === 'crashed') { workerCrashed(m); return; }
      if (m.type === 'keep') { saveKept(m); return; }
      if (m.type === 'log') log('worker: ' + m.text);
    }

    // ---- the programme data kept across starts (js/engine/keep.js)

    // The stored copy is overwritten only by a snapshot that has it in it (`imported` of the
    // worker's `keep`), or when there is none that can be used (K.free). Another snapshot waits in
    // K.held until one of the two is known; after a late import the worker sends a new one.
    var K = { free: false, held: null, again: false, late: false };

    // Read at the start of the worker, before the first channel list is built: the worker then
    // sends what is still good of it with that list. The start does not wait for a database that
    // takes longer than cfg.keepLoadMs; the data is taken in when it comes.
    function loadKept() {
      if (!keep) return Promise.resolve();
      K = { free: false, held: null, again: false, late: false };
      var my = K;
      var timer = null;
      var late = new Promise(function (resolve) { timer = setT(function () { timer = null; resolve('late'); }, cfg.keepLoadMs); });
      var loaded = loadRecord();
      var taken = takeKept(loaded);
      return Promise.race([loaded, late]).then(function (rec) {
        if (timer) clearT(timer);
        if (rec !== 'late') return taken;
        my.late = true;
        E.kept.error = 'not read within ' + cfg.keepLoadMs + ' ms';
        log('kept programme data: ' + E.kept.error + ', taken in when it comes');
        return null;
      });
    }

    // -> the record, null: none, undefined: the database failed
    function loadRecord() { return keep.load().catch(function () { return undefined; }); }

    function takeKept(loaded) {
      var my = K, t0 = now();
      function free() {
        my.free = true;
        var m = my.held;
        my.held = null;
        if (m) saveKept(m);
      }
      return loaded.then(function (rec) {
        if (my !== K) return null;   // the module was loaded again meanwhile, and the copy with it
        if (rec === undefined && !my.again) {
          // there may be a copy: it is asked for once more before the first is stored
          my.again = true;
          E.kept.error = 'not read';
          log('kept programme data: not read');
          return my.held ? takeKept(loadRecord()) : null;
        }
        if (!rec) { E.kept.loaded = { at: null, bytes: 0, ms: now() - t0 }; log('kept programme data: none'); free(); return null; }
        var size = rec.bytes.byteLength;
        return wcall({ type: 'import', bytes: rec.bytes }, 8000, [rec.bytes]).then(function (r) {
          my.held = null;
          E.kept.loaded = { at: rec.at, bytes: size, ms: now() - t0, channels: r.channels, muxes: r.muxes };
          log('kept programme data: ' + size + ' bytes of ' + new Date(rec.at).toISOString() + ', ' + r.channels + ' channels of ' + r.muxes + ' multiplexes, after ' + (now() - t0) + ' ms');
        });
      }).catch(function (e) {
        E.kept.error = e && e.message ? e.message : String(e);
        log('kept programme data: ' + E.kept.error);
        if (e && e.code === 'CORE_CRASHED') {
          // the kept data stopped the module: it must not do that at every start
          if (W.crashes[W.crashes.length - 1].during !== 'import') return null;
          log('kept programme data: removed');
          return keep.clear().catch(function () { return false; });
        }
        // refused; not answered in time may still be taken in, `imported` tells
        if (!e || e.code !== 'WORKER_TIMEOUT') free();
        return null;
      });
    }

    function saveKept(m) {
      if (!keep || !m.bytes) return;
      if (!m.imported && !K.free) {
        var first = !K.held;
        K.held = m;
        if (first && K.again) takeKept(loadRecord());
        return;
      }
      K.held = null;
      var size = m.bytes.byteLength;
      var t0 = now();
      keep.save(m.bytes, { at: m.at, muxes: m.muxes, read: m.read }).then(function (ok) {
        if (!ok) { E.kept.error = 'not written'; log('kept programme data: not written'); return; }
        // exportMs: the worker making the snapshot; writeMs: the database
        E.kept.saved = { at: m.at, bytes: size, muxes: m.muxes, read: m.read, exportMs: m.ms === undefined ? null : m.ms, writeMs: now() - t0 };
        E.kept.saves += 1;
      }).catch(function (e) { E.kept.error = e && e.message ? e.message : String(e); });
    }
    function useLocalWorker() {
      if (!createChannelWorker || !loadCore) throw coreError('NO_WORKER', 'js/engine.worker.js or js/core.js not loaded');
      W.local = createChannelWorker(function (m) { setT(function () { onWorkerMessage(m); }, 0); },
        { env: env, now: now, epgTickMs: cfg.epgTickMs, net: net, loadCore: loadCore, logoNames: logoNames,
          readMs: cfg.tablesReadMs, keepEveryMs: cfg.keepEveryMs });
      W.mode = 'page';
    }
    function workerStart() {
      if (W.ready) return W.ready;
      var t0 = now(), gen = W.gen;
      var bytesP = deps.wasm ? Promise.resolve(deps.wasm) : net.loadBytes(cfg.wasmUrl, env);
      W.ready = bytesP.then(function (bytes) {
        var copy = bytes.slice(0);
        function initLocal(why) {
          if (W.w) { try { W.w.terminate(); } catch (e) { /* ignore */ } W.w = null; }
          if (why) log('worker: ' + why + '; channel_core runs in the page');
          useLocalWorker();
          return wcall({ type: 'init', wasm: copy, readMs: cfg.tablesReadMs, keepEveryMs: cfg.keepEveryMs }, 20000);
        }
        if (cfg.useWorker && WorkerCtor) {
          try {
            W.w = new WorkerCtor(cfg.workerUrl);
            W.w.onmessage = function (e) { onWorkerMessage(e.data); };
            W.w.onerror = function (e) {
              var msg = e && e.message ? e.message : 'error event';
              W.error = msg;
              log('worker error: ' + msg);
            };
            W.mode = 'worker';
          } catch (e) { W.w = null; W.error = net.errText(e); }
        }
        if (!W.w) return initLocal(W.error ? 'new Worker failed (' + W.error + ')' : null);
        return wcall({ type: 'init', wasm: bytes, readMs: cfg.tablesReadMs, keepEveryMs: cfg.keepEveryMs }, 8000).catch(function (e) { return initLocal('init in the worker failed (' + (e.message || e) + ')'); });
      }).then(function () {
        W.initMs = now() - t0;
        log('channel_core ready in the ' + W.mode + ' after ' + W.initMs + ' ms');
        return loadKept();
      }).then(function () {
        if (W.gen === gen) return true;
        // the module stopped while it was started (the kept programme data): once more, without
        if (W.crashes.length > 3) throw coreError('CORE_CRASHED', 'channel_core stopped ' + W.crashes.length + ' times');
        return workerStart();
      });
      W.ready.catch(function (e) { W.error = e.message || String(e); W.ready = null; log('channel_core failed: ' + W.error); });
      return W.ready;
    }

    // ---- channel lists

    // cfg.listBase (dev): a base URL for the lists of every box address, a map
    // { '<box address>': base, '*': base } (an address without an entry and without '*' is
    // asked itself), or a function (url, boxBase) -> url.
    function listUrl(url, base) {
      var lb = cfg.listBase;
      if (typeof lb === 'function') return lb(url, base);
      if (!lb || !base || url.indexOf(base) !== 0) return url;
      if (typeof lb === 'object') {
        var host = /^[a-z]+:\/\/([^/:]+)/.exec(base);
        lb = (host && lb[host[1]]) || lb['*'];
        if (!lb) return url;
      }
      return String(lb).replace(/\/?$/, '/') + url.slice(base.length).replace(/^\//, '');
    }

    function fetchLists(plan) {
      var data = { tv: null, hd: null, sd: null, radio: null };
      var fetched = [];
      function one(list, url) {
        var u = listUrl(url, plan.base);
        return net.request({ url: u, responseType: 'arraybuffer', timeoutMs: plan.requestTimeoutMs || 15000, env: env }).then(function (r) {
          fetched.push({ list: list, url: u, status: r.status, bytes: r.bytes ? r.bytes.byteLength : 0, ms: r.ms, via: r.via, error: r.error });
          if (r.status === 404) return 404;
          if (!r.ok || !r.bytes) throw coreError('BOX_UNREACHABLE', 'GET ' + u + ': ' + (r.error || 'HTTP ' + r.status));
          // the box's lists have some ten kilobytes; what is far larger is not one of them
          if (r.bytes.byteLength > cfg.listMaxBytes) throw coreError('NO_CHANNEL_LIST', 'GET ' + u + ': ' + r.bytes.byteLength + ' bytes are not a channel list');
          data[list] = r.bytes;
          return 200;
        });
      }
      function seq(items, i) {
        if (i >= items.length) return Promise.resolve();
        var s = items[i];
        return one(s.list, s.url).then(function (code) {
          if (code === 404 && s.on404 && s.on404.length) return seq(s.on404, 0);
          return null;
        }).then(function () { return seq(items, i + 1); });
      }
      return seq(plan.steps || [], 0).then(function () {
        if (!plan.hint || data[plan.hint.list]) return null;
        return one(plan.hint.list, plan.hint.url).catch(function (e) { log('list hint ' + plan.hint.url + ': ' + e.message); return null; });
      }).then(function () { return { data: data, fetched: fetched }; });
    }

    // ---- the box found by the app

    // One search by the relay service (POST /find: one SSDP question for SAT>IP servers,
    // answered by FRITZ! devices with DVB-C). Resolves with the first box found at another
    // address than `box`, or null: none found, none but `box`, no service, search off.
    function findOther(box) {
      return ensureService().then(function (s) {
        if (!s.ok) { log('find: relay service not answering: ' + s.error); return null; }
        return svc.find();
      }).then(function (r) {
        if (!r) return null;
        var j = r.ok && r.json && r.json.ok ? r.json : null;
        if (!j) { log('find: ' + (r.json && r.json.error ? r.json.error.code + ': ' + r.json.error.detail : r.error || 'HTTP ' + r.status)); return null; }
        var found = Array.isArray(j.found) ? j.found : [];
        E.find = { at: now(), box: box, found: found.map(function (f) { return { host: String(f.host), name: String(f.name || '') }; }), ms: j.ms, off: !!j.off };
        log('find: ' + (j.off ? 'off in this service' : found.length + ' box(es)' + (found.length ? ': ' + found.map(function (f) { return f.host; }).join(', ') : '') + ' after ' + j.ms + ' ms'));
        // The box at the address in use answered the search too: it is there, whatever was
        // wrong with its list, and no other device takes its place.
        for (var k = 0; k < found.length; k++) if (found[k] && found[k].host === box) { log('find: the box in use answered the search; nothing changes'); return null; }
        for (var i = 0; i < found.length; i++) {
          var f = found[i];
          if (f && typeof f.host === 'string' && f.host !== box && net.isHomeIpv4(f.host)) return { host: f.host, name: String(f.name || '').replace(/[^\x20-\x7e]/g, '').slice(0, 40) };
        }
        return null;
      }).catch(function (e) { log('find: ' + net.errText(e)); return null; });
    }

    // p: { separate, radio, numbers }. again: this load is the one from a box the search found (no
    // second search).
    function loadChannels(p, again) {
      var my = ++E.listReq;
      E.loadParams = p;
      var settings = { separate: !!p.separate, radio: !!p.radio };
      if (p.numbers) settings.numbers = true;
      var box = E.box || cfg.defaultBox;
      var t0 = now();
      var info = { box: box, settings: settings, at: t0, fetched: null, ms: null, error: null, channels: null, found: again ? again.found : null };
      E.listInfo = info;
      var search = null, slow = null, settled = false;
      function other() { return search || (search = findOther(box)); }
      // the box is at another address: that one from now on, and its list
      function switchTo(f, why) {
        if (my !== E.listReq) return;
        settled = true;
        log('box found at ' + f.host + (f.name ? ' (' + f.name + ')' : '') + ': ' + why + '; the address in use was ' + box);
        E.box = f.host === cfg.defaultBox ? '' : f.host;
        emit('box', { address: f.host, name: f.name, was: box });
        loadChannels(p, { found: { host: f.host, name: f.name, was: box, why: why } });
      }
      // the list did not come: the error, unless a search finds the box elsewhere
      function failed(code, detail) {
        settled = true;
        if (slow) { clearT(slow); slow = null; }
        if (again || !cfg.findBox) { emit('error', { code: code, detail: detail, channelId: null }); return; }
        other().then(function (f) {
          if (my !== E.listReq) return;
          if (f) switchTo(f, code);
          else emit('error', { code: code, detail: detail, channelId: null });
        });
      }
      // No address entered and the list is slow: an address without a host answers nothing for
      // many seconds, so the search starts meanwhile. A list that comes first wins.
      if (!again && cfg.findBox && !E.box && cfg.findAfterMs > 0) {
        slow = setT(function () {
          slow = null;
          if (my !== E.listReq || settled) return;
          other().then(function (f) { if (f && my === E.listReq && !settled) switchTo(f, 'no channel list after ' + (now() - t0) + ' ms'); });
        }, cfg.findAfterMs);
      }
      workerStart().then(function () {
        // only what the address entry and the relay service take too
        if (!net.isHomeIpv4(box)) throw coreError('INVALID_ADDRESS', 'not an IPv4 address of a home network');
        return wcall({ type: 'plan', box: box, settings: settings });
      }).then(function (plan) {
        if (my !== E.listReq) return null;
        return fetchLists(plan);
      }).then(function (lists) {
        if (!lists || my !== E.listReq) return null;
        info.fetched = lists.fetched;
        var payload = {};
        var transfer = [];
        Object.keys(lists.data).forEach(function (k) { payload[k] = lists.data[k]; if (lists.data[k]) transfer.push(lists.data[k]); });
        return wcall({ type: 'build', lists: payload, settings: settings });
      }).then(function (r) {
        if (!r || my !== E.listReq) return;
        info.ms = now() - t0;
        info.channels = r.channels.length;
        E.channels = r.channels;
        E.byId = {};
        r.channels.forEach(function (c) { E.byId[c.id] = c; });
        E.lists = r.lists;
        info.order = r.order;
        log('channels: ' + r.channels.length + ' in ' + info.ms + ' ms (' + r.muxes + ' multiplexes' + (r.order ? '; channel numbers of the network ' + (r.order.applied ? 'used' : 'not used') + ': ' + r.order.numbers + ' known, ' + r.order.unread + ' channels never read' : '') + ')');
        if (!r.channels.length) {
          failed('DVBC_UNAVAILABLE', 'the channel lists of ' + box + ' are empty');
          return;
        }
        settled = true;
        if (slow) { clearT(slow); slow = null; }
        var list = { channels: r.channels.map(publicChannel), lists: r.lists };
        if (r.order) list.order = r.order;
        emit('channels', list);
      }).catch(function (e) {
        if (my !== E.listReq) return;
        info.error = e.code + ': ' + (e.detail || e.message);
        log('loadChannels: ' + info.error);
        var code = e.code === 'NO_CHANNEL_LIST' ? 'NO_CHANNEL_LIST' : 'BOX_UNREACHABLE';
        var detail = e.code === 'INVALID_ADDRESS' ? 'invalid box address "' + box + '": ' + (e.detail || '') : (e.detail || e.message);
        if (e.code === 'WORKER_TIMEOUT' || e.code === 'CORE_CRASHED' || e.code === 'NO_WORKER' || e.code === 'LOAD_FAILED' || /LOAD_FAILED|channel_core/.test(e.message || '')) {
          // the channel module, not the box: a search would not help
          settled = true;
          if (slow) { clearT(slow); slow = null; }
          emit('error', { code: code, detail: String('channel_core: ' + (e.detail || e.message)).slice(0, 300), channelId: null });
          return;
        }
        failed(code, String(detail).slice(0, 300));
      });
    }

    // ---- options (FTV.ENGINE_DEFAULTS; changed at run time by engine.real.configure)

    // AVPlay buffer in ms for the current profile, 1000-10000
    function bufferWanted() {
      var b = cfg.bufferMs;
      var v = typeof b === 'number' ? b : (b && typeof b === 'object' ? (b[E.profile] !== undefined ? b[E.profile] : b.fast) : null);
      v = Number(v);
      if (!isFinite(v) || v <= 0) v = 1000;
      return Math.max(BUFFER_MIN_MS, Math.min(BUFFER_MAX_MS, Math.round(v)));
    }

    // the minimum gap between two tune requests, never below MIN_TUNE_GAP_MS
    function tuneGapMs() {
      var v = Number(cfg.minTuneGapMs);
      if (cfg.minTuneGapMs === null || cfg.minTuneGapMs === undefined || !isFinite(v)) v = DEFAULTS.minTuneGapMs;
      return Math.max(MIN_TUNE_GAP_MS, Math.round(v));
    }

    function prepareRetries() {
      var v = Number(cfg.retryPrepare);
      return isFinite(v) && v > 0 ? Math.min(3, Math.floor(v)) : 0;
    }

    function playDelay() {
      var v = Number(cfg.playDelayMs);
      return isFinite(v) && v > 0 ? Math.min(3000, Math.round(v)) : 0;
    }

    // the POST /tune options of the next tune: only known values; unset = the service's default
    var badOptionLogged = {};
    function svcTuneOpts() {
      var o = cfg.svcTune || {};
      var out = {};
      [['psi', PSI_MODES], ['latm', LATM_MODES], ['text', TEXT_MODES], ['fill', FILL_MODES]].forEach(function (p) {
        var v = o[p[0]];
        if (v === undefined || v === null) return;
        if (p[1].indexOf(v) >= 0) { out[p[0]] = v; return; }
        if (!badOptionLogged[p[0] + v]) { badOptionLogged[p[0] + v] = true; log('svcTune.' + p[0] + ' "' + v + '" is not one of ' + p[1].join(', ') + ': left out'); }
      });
      return out;
    }

    function options() {
      return { bufferMs: bufferWanted(), svcTune: svcTuneOpts(), minTuneGapMs: tuneGapMs(), retryPrepare: prepareRetries(), playDelayMs: playDelay() };
    }

    // patch: { bufferMs, svcTune, minTuneGapMs, retryPrepare, playDelayMs }, each optional; from the next tune on
    function configure(patch) {
      var p = patch || {};
      if (p.bufferMs !== undefined) cfg.bufferMs = p.bufferMs;
      if (p.svcTune !== undefined) cfg.svcTune = p.svcTune === null ? { psi: null, latm: null, text: null, fill: null } : merge(cfg.svcTune, p.svcTune);
      if (p.minTuneGapMs !== undefined) cfg.minTuneGapMs = p.minTuneGapMs;
      if (p.retryPrepare !== undefined) cfg.retryPrepare = p.retryPrepare;
      if (p.playDelayMs !== undefined) cfg.playDelayMs = p.playDelayMs;
      var o = options();
      log('options: buffer ' + o.bufferMs + ' ms, svcTune ' + JSON.stringify(o.svcTune) + ', tune gap ' + o.minTuneGapMs + ' ms, retries ' + o.retryPrepare + ', play delay ' + o.playDelayMs + ' ms');
      return o;
    }

    // ---- tune

    function newTune(ch, prev) {
      return {
        gen: ++E.gen, ch: ch, channelId: ch.id, t0: now(), at: now(), tuneId: null,
        sameMux: !!(prev && prev.running && !prev.ended && prev.ch.mux === ch.mux && prev.ch.id !== ch.id),
        facts: null, tracks: null, tracksSent: false, subs: [], subsPage: null, runMono: null, runClock: null, clockLast: null, clockPoints: [], avTracks: null, prepared: null, running: false, ended: false,
        retries: 0, restarts: 0, timing: null, svcPhase: null,
        phasesSent: {}, stalls: [], holds: 0, marks: {}, display: null, audioWanted: null, audioSel: null, error: null,
        lostService: false, waitService: false, scrambled: false, stopping: false, oldClosed: null, firstFrame: null,
        // the options this tune runs with (configure() changes the next tune, not this one)
        svcOpts: svcTuneOpts(), svcAnswer: null, bufferMs: bufferWanted(), playDelayMs: playDelay(), buffer: null,
        prepRetries: 0, retryLog: []
      };
    }

    function remember(t) {
      E.history.push(t);
      if (E.history.length > 8) E.history.shift();
    }

    function afterPaint(fn) {
      var done = false;
      function run() { if (!done) { done = true; fn(); } }
      if (raf && !E.hidden) { try { raf(function () { setT(run, 0); }); } catch (e) { /* ignore */ } }
      setT(run, raf && !E.hidden ? 120 : 0);
    }

    // stop() of an open AVPlay blocks the page (about 0.2 s on the TV): the messages emitted
    // before this call reach the interface and are drawn first. A player that is not open is
    // stopped at once (nothing blocks; its late callbacks are dropped), and so is everything
    // while the page is hidden (no frames come then). Returns what was done.
    function closePlayerLater(why) {
      if (!player.isOpen() || E.hidden || (doc && doc.hidden === true)) { var r = player.stop(); return { now: true, why: why, result: r.stop }; }
      var g = player.generation();
      afterPaint(function () {
        if (player.generation() !== g || !player.isOpen()) return;
        player.stop();
      });
      return { now: false, why: why, at: now() };
    }

    function tune(channelId) {
      sweepCancel('tune');
      E.resumeId = null;
      NET.resumeId = null;
      var ch = E.byId[channelId];
      if (!ch) {
        emit('error', { code: 'UNKNOWN_CHANNEL', detail: 'channel id not in the current channel list: ' + channelId, channelId: channelId });
        emit('state', { phase: 'error', channelId: channelId });
        halt('unknown channel', true);
        return;
      }
      var prev = E.cur;
      var t = newTune(ch, prev);
      clearTuneLimit();
      E.cur = t;
      E.lastId = ch.id;
      remember(t);
      endText('channel change');
      emit('state', { phase: 'tuning', channelId: ch.id });
      untables();
      sendTune(t);
      // stop() blocks the page (~0.2 s on the TV): close the old player after the interface
      // has drawn the new state
      if (player.isOpen()) {
        var g = player.generation();
        afterPaint(function () {
          if (player.generation() !== g || !player.isOpen()) return;
          t.oldClosed = player.stop();
          t.marks.oldClosed = now() - t.t0;
        });
      }
    }

    function ensureService() {
      if (svc.isReady()) return Promise.resolve({ ok: true });
      return svc.start();
    }

    // The service talks to one box address: 192.168.178.1 until it is told another (POST /box).
    // The address is the host of the channel's URL, as the box's own list names it; the service
    // takes only an IPv4 address of a home network. Asked for only when the service's address,
    // as far as known, is another one.
    function boxHostOf(url) {
      var m = /^rtsp:\/\/([^/:?#@]+)/.exec(String(url || ''));
      return m ? m[1] : null;
    }
    function ensureBox(url) {
      var host = boxHostOf(url);
      if (!host || svc.box() === host) return Promise.resolve({ ok: true });
      return svc.setBox(host).then(function (r) {
        var j = r.json || {};
        if (r.ok && j.ok) {
          log('service: box address ' + host + (j.changed ? ' set' : ' (as before)'));
          return { ok: true };
        }
        var code = j.error && j.error.code ? j.error.code : null;
        var detail = j.error && j.error.detail ? j.error.detail : (r.error || 'HTTP ' + r.status);
        log('service: box address ' + host + ' not set (' + (code || r.status) + ': ' + detail + ')');
        // BAD_BOX: the service will not talk to this address. Anything else (no answer, a
        // service without POST /box): the tune itself tells, and its answer is handled as ever.
        return { ok: code !== 'BAD_BOX', code: code, detail: detail };
      });
    }

    function sendTune(t) {
      var wait = E.lastTuneSentAt === null ? 0 : E.lastTuneSentAt + tuneGapMs() - now();
      if (wait > 0) {
        t.heldMs = (t.heldMs || 0) + wait;
        if (E.gapTimer) clearT(E.gapTimer);
        E.gapTimer = setT(function () {
          E.gapTimer = null;
          if (t === E.cur && !t.ended) sendTune(t);
        }, wait);
        return;
      }
      E.lastTuneSentAt = now();
      t.marks.tuneSent = now() - t.t0;
      ensureService().then(function (s) {
        if (t !== E.cur || t.ended) return null;
        if (!s.ok) { failTune(t, 'BOX_UNREACHABLE', 'relay service not answering: ' + s.error); return null; }
        armTuneLimit(t);
        return ensureBox(t.ch.url).then(function (b) {
          if (t !== E.cur || t.ended) return null;
          if (!b.ok) { failTune(t, 'BOX_UNREACHABLE', b.code + ': ' + b.detail); return null; }
          E.lastTuneSentAt = now();   // the gap counts from here: the service may have taken seconds to start
          return svc.tune(t.ch.url, t.svcOpts).then(function (r) { onTuneAnswer(t, r); });
        });
      }).catch(function (e) { log('tune: ' + net.errText(e)); });
    }

    function methodOf(t) {
      var m = t.timing && t.timing.method ? t.timing.method : 'SETUP + PLAY';
      return m.replace(/ \+ /g, ' → ');
    }

    function onTuneAnswer(t, r) {
      if (t !== E.cur || t.ended) return;
      t.marks.tuneAnswered = now() - t.t0;
      var j = r.json || {};
      if (r.ok && j.ok) {
        t.tuneId = j.tuneId;
        t.timing = j.timing || null;
        t.reused = !!j.reused;
        t.svcAnswer = { psi: j.psi === undefined ? null : j.psi, latm: j.latm === undefined ? null : j.latm, text: j.text === undefined ? null : j.text, textDropped: j.textDropped === undefined ? null : j.textDropped, fill: j.fill === undefined ? null : j.fill, reused: !!j.reused };
        var known = E.svcTunes[j.tuneId];
        if (known && known.facts) t.facts = known.facts;
        forwardPhase(t, known && known.phase ? known.phase : (j.phase || 'waitPsi'));
        if (known && known.fatal) { failTune(t, known.fatal.code, known.fatal.detail); return; }
        openPlayer(t);
        startTables(t);
        ttx.tune(t);
        if (known && known.radioText) radioText(t, known.radioText);
        return;
      }
      var code = j.error && j.error.code ? j.error.code : null;
      var detail = j.error && j.error.detail ? j.error.detail : (r.error || 'HTTP ' + r.status);
      t.marks.tuneStatus = r.status;
      if (r.status === 409 && t.retries < 1) {
        // superseded, but not by a tune of ours (the newest is this one): ask again
        t.retries += 1;
        log('tune ' + t.ch.name + ': 409 for the current tune, asking again');
        sendTune(t);
        return;
      }
      if (r.status === 0 || r.status === 503) {
        t.waitService = true;
        log('tune ' + t.ch.name + ': no answer from the service (' + detail + ')');
        svc.ping(2000).then(function (p) {
          if (t !== E.cur || t.ended) return;
          if (p.ok && t.retries < 1) { t.retries += 1; t.waitService = false; sendTune(t); return; }
          // the watchdog restarts the service; onServiceBack re-tunes. Give up after a while.
          armLostFail(t);
        });
        return;
      }
      if (code === 'BAD_TARGET' && !t.boxAsked) {
        // the service has another box address than assumed (it was started again unnoticed):
        // name the address once more and ask again
        t.boxAsked = true;
        svc.forgetBox();
        log('tune ' + t.ch.name + ': BAD_TARGET (' + detail + '), naming the box address again');
        sendTune(t);
        return;
      }
      var mapped = isCode(code) ? code : 'BOX_UNREACHABLE';
      failTune(t, mapped, (code && code !== mapped ? code + ': ' : '') + detail);
    }

    function forwardPhase(t, phase) {
      if (t.running || t.ended) return;
      var order = ['waitPsi', 'waitKeyframe'];
      var upto = phase === 'waitPsi' ? 1 : (phase === 'waitKeyframe' || phase === 'playing') ? 2 : 0;
      for (var i = 0; i < upto; i++) {
        if (t.phasesSent[order[i]]) continue;
        t.phasesSent[order[i]] = true;
        emit('state', { phase: order[i], channelId: t.channelId });
      }
      if (phase === 'playing' && t.marks.svcPlaying === undefined) t.marks.svcPlaying = now() - t.t0;
    }

    function displayOf(t) {
      var dar = t && t.facts && t.facts.video ? t.facts.video.dar : null;
      return tracksLib.displayFor(E.format, dar, cfg.autoDisplay, E.roiOk !== false);
    }

    function applyDisplay(t) {
      var d = displayOf(t);
      var res = player.setDisplay(d);
      if (res && d.roi && res.roiSupported === false) {
        E.roiOk = false;
        log('display: setVideoRoi not supported (' + (res.results.roi || '') + ')');
        d = displayOf(t);
        res = player.setDisplay(d);
      } else if (res && d.roi && res.roiSupported) E.roiOk = true;
      if (t) t.display = { method: d.method, rect: d.rect, roi: d.roi, why: d.why, results: res ? res.results : null };
      return d;
    }

    function openPlayer(t) {
      var url = svc.url('/av.ts?tune=' + t.tuneId);
      var d = displayOf(t);
      player.setDisplay(d);   // not open: stored for the next open
      t.display = { method: d.method, rect: d.rect, roi: d.roi, why: d.why, results: null };
      if (t.marks.open === undefined) t.marks.open = now() - t.t0;
      t.playerGen = player.start(url, { bufferMs: t.bufferMs, playDelayMs: t.playDelayMs, prepareTimeoutMs: cfg.prepareTimeoutMs, runTimeoutMs: cfg.runTimeoutMs },
        function (kind, data) { onPlayer(t, kind, data); });
      var snap = player.snapshot();
      if (snap && snap.buffer) t.buffer = snap.buffer;
      if (snap && snap.display) {
        t.display.results = snap.display.results;
        if (d.roi && snap.display.roiSupported === false) { E.roiOk = false; applyDisplay(t); }
      }
    }

    function sendTracks(t) {
      if (t.tracksSent) return;
      var tr = tracksLib.tracksFromFacts(t.facts, t.ch, t.avTracks);
      t.tracks = tr;
      t.tracksSent = true;
      t.tracksBlind = !t.facts;
      findSubs(t);
      emit('tracks', tracksMessage(t));
    }
    function tracksMessage(t) {
      var tr = t.tracks;
      return { channelId: tr.channelId, video: tr.video, audio: tr.audio, subs: t.subs.slice(), teletext: tr.teletext, scrambled: tr.scrambled || t.scrambled };
    }

    function onPlayer(t, kind, d) {
      if (t !== E.cur || t.ended) return;
      if (kind === 'prepared') {
        t.prepared = { prepareMs: d.prepareMs };
        t.avTracks = d.tracks;
        t.marks.prepared = now() - t.t0;
        if (t.facts) sendTracks(t);
        return;
      }
      if (kind === 'running') {
        t.running = true;
        t.runMono = d.runMono;
        t.runClock = d.runClock;
        clearTuneLimit();
        t.marks.running = d.runAt - t.t0;
        forwardPhase(t, 'playing');
        sendTracks(t);
        if (t.audioWanted !== null) selectAudio(t.audioWanted);
        var ff = {
          channelId: t.channelId, zapMs: d.runAt - t.t0, sameMux: t.sameMux, method: methodOf(t),
          // diagnostics (not in the mock): where the time went
          tuneMs: t.marks.tuneAnswered === undefined ? null : t.marks.tuneAnswered,
          prepareMs: d.prepareMs, playToRunMs: d.playAt !== null ? d.runAt - d.playAt : null,
          serviceStartMs: t.timing && typeof t.timing.start === 'number' ? t.timing.start : null, by: d.by,
          heldMs: t.heldMs || 0,
          retries: t.prepRetries,
          bufferMs: t.buffer && typeof t.buffer.appliedMs === 'number' ? t.buffer.appliedMs : null
        };
        t.firstFrame = ff;
        emit('firstFrame', ff);
        emit('state', { phase: 'playing', channelId: t.channelId });
        log('playing ' + t.ch.name + ' after ' + ff.zapMs + ' ms (' + d.by + ')');
        return;
      }
      if (kind === 'buffering') {
        if (d.on && t.running) t.holds += 1;
        return;
      }
      if (kind === 'error') {
        t.marks.playerError = now() - t.t0;
        t.playerError = d;
        log('avplay ' + d.stage + ': ' + d.error);
        var gen = t.playerGen;
        // the service may be reporting the reason right now (it ended the stream): wait a moment
        setT(function () {
          if (t !== E.cur || t.ended || t.waitService || t.lostService || t.playerGen !== gen) return;
          var code = d.ran || d.stage === 'stream' ? 'NO_DATA' : 'UNSUPPORTED_FORMAT';
          if (code === 'UNSUPPORTED_FORMAT' && t.tuneId !== null && t.prepRetries < prepareRetries()) { retryPlayer(t, d); return; }
          var tried = t.retryLog.length ? ' (after ' + t.retryLog.length + ' retry)' : '';
          failTune(t, code, 'AVPlay ' + d.stage + ': ' + d.error + tried);
        }, 600);
      }
    }

    // AVPlay did not open, prepare or run: open it once more on the same session. POST /tune with
    // reuse 'only' answers from the open tune and never reaches the box; if the session is gone
    // (409 NOT_OPEN), the tune fails as it would have without the retry. No state message: the
    // interface still shows the tune as waiting.
    function retryPlayer(t, d) {
      t.prepRetries += 1;
      // prepareMs: the failed attempt's (null if it never prepared); the firstFrame's prepareMs is
      // the attempt that ran
      var r = { n: t.prepRetries, at: now() - t.t0, stage: d.stage, error: d.error, prepareMs: t.prepared ? t.prepared.prepareMs : null, answer: null, result: null };
      t.prepared = null;
      t.retryLog.push(r);
      log('tune ' + t.ch.name + ': AVPlay ' + d.stage + ' failed (' + d.error + '), retry ' + r.n + ' on the open session');
      // the failed player is not running: its stop() holds no picture
      if (player.generation() === t.playerGen) r.closed = player.stop();
      svc.tune(t.ch.url, merge(t.svcOpts, { reuse: 'only' })).then(function (res) {
        if (t !== E.cur || t.ended) return;
        var j = res.json || {};
        r.answer = { status: res.status, reused: !!j.reused, tuneId: j.tuneId === undefined ? null : j.tuneId, code: j.error ? j.error.code : null, ms: res.ms };
        r.answeredAt = now() - t.t0;
        if (res.ok && j.ok && j.tuneId === t.tuneId) {
          r.result = 'reopened';
          openPlayer(t);
          return;
        }
        r.result = 'not reopened';
        var why = j.error ? j.error.code + (j.error.detail ? ' ' + j.error.detail : '') : (res.error || 'HTTP ' + res.status);
        failTune(t, 'UNSUPPORTED_FORMAT', 'AVPlay ' + d.stage + ': ' + d.error + '; retry not possible: ' + why);
      });
    }

    // ---- the time limit of a tune (cfg.tuneLimitMs from its first POST /tune)

    function armTuneLimit(t) {
      if (t.limitArmedAt !== undefined) return;   // once per tune: a second ask (409, no answer) keeps it
      t.limitArmedAt = now() - t.t0;
      clearTuneLimit();
      var ms = Number(cfg.tuneLimitMs) > 0 ? Number(cfg.tuneLimitMs) : DEFAULTS.tuneLimitMs;
      E.limitTimer = setT(function () { E.limitTimer = null; tuneExpired(t, ms); }, ms);
    }
    function clearTuneLimit() {
      if (E.limitTimer) { clearT(E.limitTimer); E.limitTimer = null; }
    }

    // The tune has not played within the limit and nothing has ended it (the paths with no
    // timer of their own: a tune request answered by neither the service nor a timeout, a
    // waiting tune whose service answers pings but not the tune, a player that keeps stuck
    // across the retry). It ends now with a message, by the same codes as the stage failures:
    // no answer to the tune: BOX_UNREACHABLE; the service has no picture data from the box yet
    // (no tables, no keyframe): NO_DATA; the service delivers and AVPlay does not run:
    // UNSUPPORTED_FORMAT. No retry at this point: the limit is the end. A tune waiting for a
    // service that is gone is left to the service-lost rule (armLostFail, then BOX_UNREACHABLE).
    function tuneExpired(t, ms) {
      if (t !== E.cur || t.ended || t.running) return;
      var secs = Math.round(ms / 1000);
      var known = t.tuneId !== null ? E.svcTunes[t.tuneId] : null;
      var phase = t.svcPhase || (known ? known.phase : null);
      var ps = t.playerGen !== undefined ? player.snapshot() : null;
      var stage = ps && ps.gen === t.playerGen && player.generation() === t.playerGen ? ps.stage : (t.prepRetries ? 'closed for the retry' : 'not open');
      var tried = t.retryLog.length ? ' (after ' + t.retryLog.length + ' retry)' : '';
      t.expired = { at: now() - t.t0, phase: phase, stage: stage, deferred: false };
      if ((t.lostService || t.waitService) && !svc.isReady()) {
        t.expired.deferred = true;
        log('tune ' + t.ch.name + ': not playing after ' + secs + ' s, the service is gone: its rule ends it');
        if (!E.lostTimer) armLostFail(t);
        return;
      }
      if (t.tuneId === null) { failTune(t, 'BOX_UNREACHABLE', 'no answer to the tune within ' + secs + ' s' + (t.waitService ? ' (the service answers pings)' : '')); return; }
      if (!phase || phase === 'tuning' || phase === 'waitPsi' || phase === 'waitKeyframe') {
        failTune(t, 'NO_DATA', 'no picture data from the box within ' + secs + ' s (service ' + (phase || 'no phase') + ', AVPlay ' + stage + ')' + tried);
        return;
      }
      failTune(t, 'UNSUPPORTED_FORMAT', 'AVPlay ' + stage + ': no running picture within ' + secs + ' s' + tried);
    }

    // The interface hears of the error first, then the session ends, the player last (after
    // the error is drawn: stop() blocks the page).
    function failTune(t, code, detail) {
      if (t !== E.cur || t.ended) return;
      if ((code === 'NO_DATA' || code === 'BOX_UNREACHABLE') && netKnownDown()) {
        detail = code + ' (' + detail + ') and ' + NET.why;
        code = 'NETWORK_DOWN';
      }
      if (code === 'NETWORK_DOWN') { NET.resumeId = t.channelId; armNetPoll(); }
      t.ended = true;
      t.error = { code: code, detail: detail, at: now() - t.t0 };
      clearTuneLimit();
      if (E.lostTimer) { clearT(E.lostTimer); E.lostTimer = null; }
      log('tune ' + t.ch.name + ' failed: ' + code + ' ' + detail);
      if (code === 'SCRAMBLED') {
        t.scrambled = true;
        if (!t.tracksSent) sendTracks(t);
      }
      emit('error', { code: code, detail: String(detail).slice(0, 300), channelId: t.channelId });
      emit('state', { phase: 'error', channelId: t.channelId });
      untables();
      endText('error ' + code);
      if (svc.isReady()) svc.stop('error ' + code);
      if (t.playerGen !== undefined && player.generation() === t.playerGen) t.playerClose = closePlayerLater('error');
    }

    // Stops everything without a message (unknown channel, hide, stop). later: the caller emits
    // a state right after; the player is then stopped after that is drawn (closePlayerLater),
    // except while hidden. Hide and close stop it at once.
    function halt(reason, later) {
      var t = E.cur;
      E.cur = null;
      if (t) { t.ended = true; t.stopping = true; t.stopReason = reason; }
      clearTuneLimit();
      if (E.lostTimer) { clearT(E.lostTimer); E.lostTimer = null; }
      if (E.gapTimer) { clearT(E.gapTimer); E.gapTimer = null; }
      untables();
      // the service first: the request leaves at once, the player's stop() blocks
      var res = { request: null, player: null };
      res.request = svc.stop(reason);   // the service adds "page: "
      endText(reason);
      res.player = later ? closePlayerLater(reason) : player.stop();
      if (t) t.stopped = { at: now() - t.t0, player: res.player };
      return res;
    }

    // the message is queued first, so it is delivered before the player's stop() runs
    function stop(reason) {
      emit('state', { phase: 'idle', channelId: null });
      halt(reason || 'stop', true);
    }

    function selectAudio(index) {
      var t = E.cur;
      if (!t || t.ended) return;
      if (!t.running) { t.audioWanted = index; return; }
      t.audioWanted = null;
      var a = t.tracks && t.tracks.audio ? t.tracks.audio[index] : null;
      if (!a) { t.audioSel = { index: index, result: 'no such track' }; return; }
      if (a.avIndex === null || a.avIndex === undefined) { t.audioSel = { index: index, pid: a.pid, result: 'not available in AVPlay' }; return; }
      var r = player.selectAudio(a.avIndex);
      t.audioSel = { index: index, pid: a.pid, avIndex: a.avIndex, result: r, at: now() - t.t0 };
      log('audio ' + index + ' (PID ' + a.pid + ', AVPlay track ' + a.avIndex + '): ' + r);
    }

    // ---- tables (the programme data of the multiplex of a tune)

    // Reads /tables.ts of the tune `rec.tuneId` into the worker: for a channel's multiplex
    // (target.channelId, while it plays) or for a multiplex by its key (target.mux, the sweep).
    // alive(): the tune is still the one wanted. rec.onError(e): the worker refused.
    var pageTables = null;
    function readTables(rec, target, alive) {
      var ready = W.ready || workerStart();
      ready.then(function () {
        if (!alive()) return;
        var url = svc.url('/tables.ts?tune=' + rec.tuneId);
        var viaPage = cfg.tablesVia === 'page' || E.tablesFallback || !W.w;
        rec.via = viaPage ? (W.w ? 'page' : 'page (no worker)') : 'worker';
        E.tables = rec;
        var msg = { type: 'tables', tuneId: rec.tuneId };
        if (target.mux !== undefined) msg.mux = target.mux; else msg.channelId = target.channelId;
        function refused(e) { rec.result = 'error: ' + e.message; if (rec.onError && E.tables === rec) rec.onError(e); }
        if (!viaPage || !W.w) {
          // the worker (or the in-page copy of it) reads the stream itself
          msg.url = url;
          wcall(msg).then(function (r) { rec.mux = r.mux; }, refused);
          return;
        }
        wcall(msg).then(function (r) {
          rec.mux = r.mux;
          if (E.tables !== rec) return;
          pageTables = net.openStream({
            url: url, mode: 'bytes', env: env, prefer: 'fetch',
            onData: function (chunk) {
              if (E.tables !== rec) return;
              var buf = chunk.buffer.byteLength === chunk.byteLength ? chunk.buffer : chunk.slice().buffer;
              wpost({ type: 'feed', bytes: buf }, [buf]);
            },
            onEnd: function (reason) { if (E.tables === rec) rec.pageEnd = reason; }
          });
          rec.pageVia = pageTables.via;
        }, refused);
      }).catch(function () {});
    }

    function startTables(t) {
      if (!cfg.tables || !t.tuneId) return;
      readTables({ tuneId: t.tuneId, channelId: t.channelId, at: now(), result: null }, { channelId: t.channelId },
        function () { return t === E.cur && !t.ended; });
    }

    function untables() {
      if (pageTables) { pageTables.abort(); pageTables = null; }
      if (E.tables) {
        E.tables = null;
        if (W.w || W.local) wpost({ type: 'untables', reason: 'page' });
      }
    }

    function onTablesEvent(m) {
      E.tablesLog.push(m);
      if (E.tablesLog.length > 12) E.tablesLog.shift();
      if (m.event !== 'end') return;
      if (pageTables && E.tables && E.tables.tuneId === m.tuneId) { pageTables.abort(); pageTables = null; }
      if (E.tables && E.tables.tuneId === m.tuneId) E.tables.result = m.reason;
      var step = SW && SW.cur && SW.cur.tuneId === m.tuneId && !SW.cur.result ? SW.cur : null;
      // the worker could not read the stream: let the page read it from the next tune on
      if (m.bytes === 0 && /^worker/.test(m.via || '') && /^stream (error|http)/.test(m.reason || '') && !E.tablesFallback) {
        E.tablesFallback = true;
        log('tables: the worker cannot read /tables.ts (' + m.reason + '); the page reads it from now on');
        var t = E.cur;
        if (t && !t.ended && t.tuneId === m.tuneId) { E.tables = null; startTables(t); }
        if (step) { E.tables = null; sweepRead(SW, step); return; }
      }
      if (step) sweepReadEnd(SW, step, m);
    }

    // ---- sweep: the programme data of every multiplex that is due, on request
    //
    // The box gives one stream per device, so the picture stops: `state paused`, then per
    // multiplex a tables-only tune (TEARDOWN + SETUP + PLAY by the service, never sooner than
    // the tune gap after the tune before) and cfg.tablesReadMs of reading; channel_core names
    // the next one (the ones never read first, then the ones whose data is old; none that was
    // read in the last minutes). At the end the channel that played is tuned again. A tune, a
    // stop, `sweep stop` and hiding the app end it at once; what was read stays.
    // docs/engine-interface.md has the messages.

    var SW = null;          // the running sweep
    var sweepSeq = 0;
    var sweepLog = [];      // the last sweeps (diagnostics)
    var NOTHING = { index: 0, total: 0, mux: '', reason: 'refresh', done: true };

    function sweepStart() {
      if (SW || E.hidden) return;
      var my = { n: ++sweepSeq, at: now(), prev: null, taken: false, tried: {}, steps: [], index: 0, total: 0, last: null,
        read: 0, failed: 0, failsInRow: 0, cur: null, timer: null, ended: null, ms: null };
      SW = my;
      sweepLog.push(my);
      if (sweepLog.length > 3) sweepLog.shift();
      (W.ready || workerStart()).then(function () {
        return wcall({ type: 'nextScan', retryAt: {} });
      }).then(function (next) {
        if (SW !== my) return;
        if (!next) {
          // nothing is due: the single answer, the picture stays
          SW = null;
          my.ended = 'nothing to do';
          emit('sweepProgress', NOTHING);
          return;
        }
        sweepTake(my);
        sweepStep(my, next);
      }).catch(function (e) {
        if (SW !== my) return;
        SW = null;
        my.ended = 'not started: ' + (e && e.message ? e.message : e);
        log('sweep ' + my.ended);
        emit('sweepProgress', NOTHING);
      });
    }

    // The stream goes to the sweep: the tune that is current ends without a message of its own
    // (`state paused` says it), its box session is replaced by the first tables tune.
    function sweepTake(my) {
      var t = E.cur;
      my.prev = t ? t.channelId : null;
      my.taken = true;
      E.cur = null;
      if (t) { t.ended = true; t.stopping = true; t.stopReason = 'sweep'; }
      clearTuneLimit();
      if (E.lostTimer) { clearT(E.lostTimer); E.lostTimer = null; }
      if (E.gapTimer) { clearT(E.gapTimer); E.gapTimer = null; }
      E.resumeId = null;
      NET.resumeId = null;
      untables();
      endText('sweep');
      emit('state', { phase: 'paused', channelId: my.prev });
      var closed = closePlayerLater('sweep');
      if (t) t.stopped = { at: now() - t.t0, player: closed };
      log('sweep ' + my.n + ' starts' + (t ? ' (' + t.ch.name + ' pauses)' : ''));
    }

    function sweepStep(my, next) {
      if (SW !== my) return;
      my.total = my.index + next.pending;
      my.last = { mux: next.mux, reason: next.reason };
      // once per sweep: a multiplex that brings no tables must not come again and again
      my.tried[next.mux] = now() + 3600000;
      var step = { mux: next.mux, reason: next.reason, at: now() - my.at, tuneId: null, tune: null, tables: null, result: null };
      my.cur = step;
      my.steps.push(step);
      emit('sweepProgress', { index: my.index, total: my.total, mux: next.mux, reason: next.reason, done: false });
      sweepTune(my, step, next.scanUrl);
    }

    function sweepTune(my, step, url) {
      if (SW !== my) return;
      var wait = E.lastTuneSentAt === null ? 0 : E.lastTuneSentAt + tuneGapMs() - now();
      if (wait > 0) {
        my.timer = setT(function () { my.timer = null; sweepTune(my, step, url); }, wait);
        return;
      }
      E.lastTuneSentAt = now();
      var sent = now();
      ensureService().then(function (s) {
        if (SW !== my) return null;
        if (!s.ok) { sweepEndEarly(my, 'relay service not answering: ' + s.error); return null; }
        return ensureBox(url).then(function (b) {
          if (SW !== my) return null;
          if (!b.ok) { sweepEndEarly(my, 'box address: ' + b.code + ': ' + b.detail); return null; }
          E.lastTuneSentAt = now();   // as in sendTune
          return svc.tune(url, { mode: 'tables' }).then(function (r) {
            if (SW !== my) return;
            var j = r.json || {};
            step.tune = { status: r.status, ms: now() - sent, code: j.error && j.error.code ? j.error.code : null };
            if (r.ok && j.ok) { step.tuneId = j.tuneId; sweepRead(my, step); return; }
            var detail = j.error && j.error.detail ? j.error.detail : (r.error || 'HTTP ' + r.status);
            var why = (step.tune.code || 'no answer') + ': ' + detail;
            // the service is gone, or the box refuses (no free receiver, not reachable): the
            // next multiplex would fare no better; the channel's own tune then says what is wrong
            if (r.status === 0 || r.status === 503 || step.tune.code === 'TUNERS_BUSY' || step.tune.code === 'BOX_UNREACHABLE') { step.result = 'tune: ' + why; sweepEndEarly(my, why); return; }
            sweepFailed(my, step, 'tune: ' + why);
          });
        });
      }).catch(function (e) { if (SW === my) sweepEndEarly(my, net.errText(e)); });
    }

    function sweepRead(my, step) {
      if (my.timer) { clearT(my.timer); my.timer = null; }
      var rec = { tuneId: step.tuneId, channelId: null, sweep: my.n, at: now(), result: null,
        onError: function (e) { if (SW === my && my.cur === step && !step.result) sweepFailed(my, step, 'tables: ' + e.message); } };
      readTables(rec, { mux: step.mux }, function () { return SW === my && my.cur === step && !step.result; });
      // the worker ends the reading itself; this is for a worker that does not
      my.timer = setT(function () {
        my.timer = null;
        if (SW !== my || my.cur !== step || step.result) return;
        sweepFailed(my, step, 'no end of the reading after ' + (cfg.tablesReadMs + cfg.sweepSlackMs) + ' ms');
      }, cfg.tablesReadMs + cfg.sweepSlackMs);
    }

    function sweepReadEnd(my, step, m) {
      step.tables = { reason: m.reason, bytes: m.bytes, ms: m.ms, changes: m.changes, read: !!m.read };
      if (!m.read) { sweepFailed(my, step, 'no tables (' + m.reason + ', ' + m.bytes + ' bytes)'); return; }
      step.result = 'read';
      my.read += 1;
      my.failsInRow = 0;
      sweepNext(my);
    }

    function sweepFailed(my, step, why) {
      step.result = why;
      my.failed += 1;
      my.failsInRow += 1;
      log('sweep ' + my.n + ': ' + step.mux + ' ' + why);
      if (my.failsInRow >= cfg.sweepMaxFails) { sweepEndEarly(my, my.failsInRow + ' multiplexes in a row failed, the last: ' + why); return; }
      sweepNext(my);
    }

    function sweepNext(my) {
      if (my.timer) { clearT(my.timer); my.timer = null; }
      untables();
      my.cur = null;
      my.index += 1;
      wcall({ type: 'nextScan', retryAt: my.tried }).then(function (next) {
        if (SW !== my) return;
        if (next) { sweepStep(my, next); return; }
        my.total = my.index;
        sweepOver(my, 'done');
      }, function (e) { if (SW === my) sweepEndEarly(my, e.message); });
    }

    // The sweep is over by itself: the final progress message (index === total when every
    // multiplex that was due had its turn, less when it ended early), then the channel again.
    function sweepOver(my, how) {
      SW = null;
      if (my.timer) { clearT(my.timer); my.timer = null; }
      my.ended = how;
      my.ms = now() - my.at;
      untables();
      wpost({ type: 'keep' });
      log('sweep ' + my.n + ' ' + how + ': ' + my.read + ' multiplexes read, ' + my.failed + ' failed, ' + Math.round(my.ms / 1000) + ' s');
      var last = my.last || { mux: '', reason: 'refresh' };
      emit('sweepProgress', { index: my.index, total: my.total, mux: last.mux, reason: last.reason, done: true });
      sweepResume(my);
    }
    function sweepEndEarly(my, why) {
      if (SW !== my) return;
      if (my.cur && !my.cur.result) my.cur.result = 'ended: ' + why;
      // at least one multiplex is left: index < total tells the interface
      if (my.total <= my.index) my.total = my.index + 1;
      sweepOver(my, 'ended early (' + why + ')');
    }

    // Ended from outside (a tune, a stop, `sweep stop`, the app hidden): no message.
    function sweepCancel(why) {
      var my = SW;
      if (!my) return null;
      SW = null;
      if (my.timer) { clearT(my.timer); my.timer = null; }
      if (my.cur && !my.cur.result) my.cur.result = 'cancelled';
      my.ended = 'cancelled (' + why + ')';
      my.ms = now() - my.at;
      if (my.taken) {
        untables();
        wpost({ type: 'keep' });
        log('sweep ' + my.n + ' ' + my.ended + ': ' + my.read + ' multiplexes read, ' + my.failed + ' failed');
      }
      return my;
    }

    // The channel that played when the sweep took the stream, or the tuner released.
    function sweepResume(my) {
      if (my.prev && E.byId[my.prev] && !E.hidden) { tune(my.prev); return; }
      emit('state', { phase: 'idle', channelId: null });
      svc.stop('sweep over');
    }

    function sweepSnapshot(my) {
      return { n: my.n, at: my.at, prev: my.prev, index: my.index, total: my.total, read: my.read, failed: my.failed,
        ended: my.ended, ms: my.ms, steps: my.steps.slice(-40) };
    }

    // ---- service events

    function svcTune(id) {
      if (id === null || id === undefined) return null;
      var r = E.svcTunes[id];
      if (!r) {
        r = E.svcTunes[id] = { phase: null, facts: null, radioText: null, fatal: null };
        E.svcTuneIds.push(id);
        if (E.svcTuneIds.length > 6) delete E.svcTunes[E.svcTuneIds.shift()];
      }
      return r;
    }

    function current(tuneId) {
      var t = E.cur;
      return t && !t.ended && t.tuneId !== null && t.tuneId === tuneId ? t : null;
    }

    // What the service knows of the tune's stream, new or changed.
    function applyFacts(t, f) {
      var darBefore = t.facts && t.facts.video ? String(t.facts.video.dar) : null, more = null;
      t.facts = f;
      if (t.prepared && !t.tracksSent) sendTracks(t);
      else if (t.tracksSent && t.tracksBlind) {
        // the list went out before any facts were there: the same tune's list, made anew
        t.tracksBlind = false;
        t.tracks = tracksLib.tracksFromFacts(t.facts, t.ch, t.avTracks);
        findSubs(t);
        more = tracksMessage(t);
      } else if (t.tracksSent && findSubs(t)) {
        // a subtitle page the PMT does not name came by, or a first subtitle: the same list, longer or changed
        more = tracksMessage(t);
      }
      if (more) { more.update = true; emit('tracks', more); }
      ttx.tune(t);
      if (player.isOpen() && cfg.autoDisplay === 'rect' && String(f.video ? f.video.dar : null) !== darBefore) applyDisplay(t);
    }
    // The same facts, whether they came as an event (which adds its own fields) or in a hello.
    function sameFacts(a, b) {
      if (!a || !b) return a === b;
      function bare(f) {
        var o = {};
        Object.keys(f).sort().forEach(function (k) { if (k !== 'type' && k !== 'seq' && k !== 't') o[k] = f[k]; });
        return JSON.stringify(o);
      }
      return bare(a) === bare(b);
    }

    function onServiceEvent(ev) {
      var t, k;
      switch (ev.type) {
        case 'hello':
          E.hello = { startedAt: ev.startedAt, version: ev.version, box: ev.box, state: ev.state, at: now() };
          if (ev.state && ev.state.tuneId) { k = svcTune(ev.state.tuneId); k.phase = ev.state.phase; if (ev.facts) k.facts = ev.facts; }
          if (ev.radioText) onRadioText(ev.radioText);
          // facts are sent when they change: those that came while the event stream was away
          // are in the hello alone
          t = ev.state && ev.facts && ev.facts.tuneId === ev.state.tuneId ? current(ev.state.tuneId) : null;
          if (t && !sameFacts(t.facts, ev.facts)) applyFacts(t, ev.facts);
          t = E.cur;
          if (t && !t.ended && t.tuneId !== null && ev.state && ev.state.tuneId !== t.tuneId && (ev.state.phase === 'idle' || ev.state.phase === 'error')) {
            // a service that ends or is being started again: its return tunes again (a hello of
            // the ending service, read on a connection still open, repeats its last state)
            if (t.waitService || t.lostService) return;
            if (/^shutdown/.test(ev.state.reason || '')) { serviceGoing(t, ev.state.reason); return; }
            checkGone(t, 'service ' + ev.state.phase + (ev.state.reason ? ' (' + ev.state.reason + ')' : ''));
          }
          return;
        case 'state':
          k = svcTune(ev.tuneId);
          if (k) k.phase = ev.phase;
          t = current(ev.tuneId);
          if (t) {
            t.svcPhase = ev.phase;
            if (ev.phase === 'playing' && ev.reason === 'data resumed') t.stalls.push({ at: now() - t.t0, resumed: true });
            if (ev.phase === 'playing' && ev.timing) t.timing = ev.timing;
            forwardPhase(t, ev.phase);
            return;
          }
          t = E.cur;
          if (t && !t.ended && t.tuneId !== null && ev.phase === 'idle' && ev.tuneId === null && !/^page/.test(ev.reason || '')) {
            if (t.waitService || t.lostService) return;
            if (/^shutdown/.test(ev.reason || '')) serviceGoing(t, ev.reason);
            else checkGone(t, 'service idle (' + (ev.reason || '') + ')');
          }
          return;
        case 'facts':
          k = svcTune(ev.tuneId);
          if (k) k.facts = ev;
          t = current(ev.tuneId);
          if (t) applyFacts(t, ev);
          return;
        case 'radiotext':
          onRadioText(ev);
          return;
        case 'stats':
          E.lastStats = ev;
          t = current(ev.tuneId);
          if (t && t.running) { emit('stats', statsMessage(t, ev)); noteClock(t); }
          return;
        case 'signal':
          E.lastSignal = ev;
          t = current(ev.tuneId);
          if (t && t.running) emit('signal', { lock: !!ev.lock, level: ev.level, quality: ev.quality });
          return;
        case 'error':
          k = svcTune(ev.tuneId);
          if (k && ev.fatal) k.fatal = { code: ev.code, detail: ev.detail };
          t = current(ev.tuneId);
          if (!t) return;
          // the old service's last word while the engine waits for the new one
          if (t.waitService || t.lostService) { log('service error while waiting for the service: ' + ev.code + ' ' + (ev.detail || '')); return; }
          if (ev.fatal) { failTune(t, isCode(ev.code) ? ev.code : 'NO_DATA', ev.detail || ev.code); return; }
          // a stall while playing: the service keeps the session and says when data is back
          t.stalls.push({ at: now() - t.t0, code: ev.code, detail: ev.detail });
          if (t.stalls.length > 20) t.stalls.shift();
          log('stall: ' + ev.code + ' ' + (ev.detail || ''));
          // no data and the platform says the network is gone: both agree, the overlay comes now
          if (netKnownDown()) failTune(t, 'NETWORK_DOWN', 'no data from the box (' + ev.code + ') and ' + NET.why);
          return;
        default:
      }
    }

    // It may come before the answer to the tune it belongs to (onTuneAnswer).
    function onRadioText(r) {
      var k = svcTune(r.tuneId);
      if (k) k.radioText = r;
      var t = current(r.tuneId);
      if (t) radioText(t, r);
    }

    // AVPlay's holds after the picture ran (buffering start to complete), with an open hold
    // counted up to now. Only the player of this tune counts.
    function holdsOf(t) {
      var s = player.snapshot();
      if (!s || t.playerGen === undefined || s.gen !== t.playerGen) return { holds: t.holds, holdMs: null };
      return { holds: s.nHolds + (s.holdOpen ? 1 : 0), holdMs: Math.round(s.holdMs + (s.holdOpenMs || 0)) };
    }

    // The engine's `stats` message from the service's stats event (docs/engine-interface.md).
    function statsMessage(t, ev) {
      var rtp = ev.rtp || {};
      var h = holdsOf(t);
      function n(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
      return {
        kbps: ev.kbps, rtpLoss: ev.rtpLoss, ccErrors: ev.ccErrors,
        pauses100: rtp.gaps ? n(rtp.gaps.ge100) : null,
        maxPauseMs: n(rtp.maxGapMs),
        holds: h.holds, holdMs: h.holdMs,
        bufferMs: t.buffer ? n(t.buffer.appliedMs) : null,
        svcCpuPct: n(ev.cpuPct),
        svcUp: n(ev.upS),
        restarts: svc.restarts()
      };
    }

    // The service ended our session by itself (clean-up) while we were playing.
    // The event stream and the answer to a tune come on two connections: an event from before
    // the tune (the hello of a service that has just started, still idle) can arrive after the
    // tune's answer. So the service is asked what it does now before the tune is given up.
    function checkGone(t, why) {
      svc.status().then(function (r) {
        if (t !== E.cur || t.ended || t.waitService || t.lostService) return;
        var st = r.ok && r.json ? r.json.state : null;
        if (st && st.tuneId === t.tuneId && st.phase !== 'idle' && st.phase !== 'error') {
          log('late event of the service (' + why + '): tune ' + t.tuneId + ' is ' + st.phase);
          return;
        }
        sessionGone(t, why);
      }).catch(function (e) { log('checkGone: ' + net.errText(e)); });
    }

    function sessionGone(t, why) {
      log('session of ' + t.ch.name + ' ended by the service: ' + why);
      failTune(t, 'NO_DATA', why);
    }

    // The picture of the current tune is gone because the service is (state `tuning` first,
    // then the player); the engine tunes again when the service is back.
    function waitForService(t) {
      untables();
      endText('service lost');
      emit('state', { phase: 'tuning', channelId: t.channelId });
      if (t.playerGen !== undefined && player.generation() === t.playerGen) t.playerClose = closePlayerLater('service');
      armLostFail(t);
    }

    // The service is ending (quit, shutdown by the system): wait for it to come back (the
    // watchdog starts it again), then tune again.
    function serviceGoing(t, why) {
      log('service ends (' + why + ') while ' + t.ch.name + ' was current');
      t.waitService = true;
      waitForService(t);
    }

    function armLostFail(t) {
      if (E.lostTimer) clearT(E.lostTimer);
      E.lostTimer = setT(function () {
        E.lostTimer = null;
        // the service is back: onServiceBack tunes again, or the tune's own limit watches it;
        // after that limit (expired) nothing else would end it
        if (t !== E.cur || t.ended || (svc.isReady() && !t.expired)) return;
        failTune(t, 'BOX_UNREACHABLE', svc.isReady() ? 'no answer to the tune; the relay service answers pings only' : 'relay service not answering for ' + Math.round(cfg.serviceLostFailMs / 1000) + ' s');
      }, cfg.serviceLostFailMs);
    }

    function onServiceLost(why) {
      var t = E.cur;
      if (!t || t.ended) return;
      log('service lost while ' + t.ch.name + ' was current: ' + why);
      if (t.lostService) return;
      t.lostService = true;
      // it said it ends (serviceGoing): the picture is down already; the time limit counts anew
      if (t.waitService) { armLostFail(t); return; }
      waitForService(t);
    }

    function onServiceBack(info) {
      // a new service counts its tunes from 1 again: what is known of the old one's is not of these
      if (info.restarted) { E.svcTunes = {}; E.svcTuneIds = []; }
      var t = E.cur;
      if (!t || t.ended || E.hidden) return;
      if (!(info.restarted || t.lostService || t.waitService)) return;
      if (E.lostTimer) { clearT(E.lostTimer); E.lostTimer = null; }
      if (t.restarts >= 3) { failTune(t, 'BOX_UNREACHABLE', 'relay service restarted ' + t.restarts + ' times'); return; }
      log('service back (' + info.via + (info.restarted ? ', restarted' : '') + '): tuning ' + t.ch.name + ' again');
      t.ended = true;
      clearTuneLimit();
      var n = newTune(t.ch, null);
      n.restarts = t.restarts + 1;
      n.restartOf = t.gen;
      // the same options as the tune it replaces
      n.svcOpts = t.svcOpts;
      n.bufferMs = t.bufferMs;
      n.playDelayMs = t.playDelayMs;
      E.cur = n;
      remember(n);
      endText('service back');
      emit('state', { phase: 'tuning', channelId: n.channelId });
      untables();
      sendTune(n);
      // the old player (if still open) after the state is drawn
      n.oldClosed = closePlayerLater('service back');
    }

    // ---- network loss (docs/architecture.md §6: the overlay, and the last channel again by itself)
    //
    // The platform: Samsung's Network API (webapis.network, privilege network.public, declared in
    // config.xml): isConnectedToGateway() -> boolean, addNetworkStateChangeListener(cb) -> id with
    // cb(state), NetworkState GATEWAY_CONNECTED 4, GATEWAY_DISCONNECTED 5 (Samsung Network API
    // reference, 1.6). Without it navigator.onLine and the online/offline events. Not measured
    // on the TV yet. The engine never stops a stream on the platform's word alone: NETWORK_DOWN
    // comes when the platform says the network is down AND the service says no data (a stall,
    // NO_DATA) or cannot reach the box (BOX_UNREACHABLE); an error box of those two shown when
    // the platform reports the loss is turned into NETWORK_DOWN. While down the platform is
    // asked every netPollMs; netResumeDelayMs after it is back the channel is tuned again,
    // unless a tune or stop came in between or the page is hidden.
    var netApi = deps.network !== undefined ? deps.network : (root.webapis && typeof root.webapis === 'object' && root.webapis.network ? root.webapis.network : null);
    var navObj = deps.navigator !== undefined ? deps.navigator : (root.navigator || null);
    var winObj = deps.win !== undefined ? deps.win : (typeof root.addEventListener === 'function' ? root : null);
    var NET = { up: null, why: '', via: null, listenerId: null, changes: [], resumeId: null, downAt: null, upAt: null, poll: null, resume: null, apiError: null, resumes: 0 };
    var GATEWAY_CONNECTED = 4, GATEWAY_DISCONNECTED = 5;

    // true | false | null (the platform cannot tell)
    function netState() {
      if (netApi && typeof netApi.isConnectedToGateway === 'function') {
        try { NET.via = 'isConnectedToGateway'; return !!netApi.isConnectedToGateway(); } catch (e) { NET.apiError = net.errText(e); }
      }
      if (navObj && typeof navObj.onLine === 'boolean') { NET.via = 'navigator.onLine'; return navObj.onLine; }
      NET.via = null;
      return null;
    }
    function netKnownDown() {
      if (NET.up === false) return true;
      if (netState() !== false) return false;
      netDown('the platform reports no network (' + NET.via + ')');
      return true;
    }
    function noteNet(what) {
      NET.changes.push([now(), what]);
      if (NET.changes.length > 20) NET.changes.shift();
    }
    function netDown(why) {
      if (NET.up === false) return;
      NET.up = false;
      NET.downAt = now();
      NET.why = why;
      noteNet('down: ' + why);
      log('network down: ' + why);
      // an error box of the tune that the loss explains becomes NETWORK_DOWN
      var t = E.cur;
      if (t && t.ended && !t.stopping && t.error && (t.error.code === 'NO_DATA' || t.error.code === 'BOX_UNREACHABLE')) {
        t.error = { code: 'NETWORK_DOWN', detail: t.error.code + ' (' + t.error.detail + ') and ' + why, at: now() - t.t0 };
        NET.resumeId = t.channelId;
        emit('error', { code: 'NETWORK_DOWN', detail: String(t.error.detail).slice(0, 300), channelId: t.channelId });
        emit('state', { phase: 'error', channelId: t.channelId });
      }
      armNetPoll();
    }
    function netUp(why) {
      if (NET.up === true) return;
      var wasDown = NET.up === false;
      NET.up = true;
      NET.upAt = now();
      if (NET.poll) { clearT(NET.poll); NET.poll = null; }
      if (!wasDown) return;
      noteNet('up: ' + why);
      log('network back: ' + why);
      netResume();
    }
    function netResume() {
      var id = NET.resumeId;
      if (!id) return;
      if (NET.resume) clearT(NET.resume);
      NET.resume = setT(function () {
        NET.resume = null;
        if (NET.resumeId !== id || E.hidden || NET.up !== true) return;
        var t = E.cur;
        if (t && !(t.ended && t.channelId === id && t.error && t.error.code === 'NETWORK_DOWN')) return;
        if (!E.byId[id]) return;
        NET.resumes += 1;
        log('network back: tuning ' + E.byId[id].name + ' again');
        tune(id);
      }, cfg.netResumeDelayMs);
    }
    function armNetPoll() {
      if (NET.poll) return;
      NET.poll = setT(function tick() {
        NET.poll = null;
        var up = netState();
        if (up === true) { netUp('the platform reports the network (' + NET.via + ')'); return; }
        if (NET.up === false || NET.resumeId) NET.poll = setT(tick, cfg.netPollMs);
      }, cfg.netPollMs);
    }
    function onNetChange(state, via) {
      var what = via + (state !== undefined && state !== null ? ' ' + state : '');
      noteNet(what);
      var up = state === GATEWAY_DISCONNECTED ? false : state === GATEWAY_CONNECTED ? true : netState();
      if (up === false) netDown(what);
      else if (up === true) netUp(what);
    }
    if (netApi && typeof netApi.addNetworkStateChangeListener === 'function') {
      try { NET.listenerId = netApi.addNetworkStateChangeListener(function (state) { onNetChange(state, 'network state'); }); } catch (e) { NET.apiError = net.errText(e); }
    }
    var onOffline = function () { onNetChange(null, 'offline event'); };
    var onOnline = function () { onNetChange(null, 'online event'); };
    if (winObj) { try { winObj.addEventListener('offline', onOffline); winObj.addEventListener('online', onOnline); } catch (e) { /* ignore */ } }

    // ---- visibility (the store also stops and re-tunes; this covers an engine used without it)

    // Hidden: the stop goes to the service first, in this handler (no timer: a hidden page's
    // timers do not run), then the player is stopped. Visible: the last channel again, right
    // after the handlers of this event (resumeDelayMs 0; the store tunes in its own handler).
    // E.visLog: [at, 'hidden' | 'visible', what, ms the handler took]
    function visNote(what, detail, ms) {
      E.visLog.push([now(), what, detail, ms]);
      if (E.visLog.length > 12) E.visLog.shift();
    }
    function onVisibility() {
      var v0 = now();
      if (doc.hidden) {
        E.hidden = true;
        var sw = sweepCancel('hidden');
        if (sw && sw.taken) {
          // as for a channel: the tuner is released now, the channel comes back with the app
          halt('hidden');
          E.resumeId = sw.prev;
          emit('state', { phase: 'idle', channelId: null });
          visNote('hidden', 'sweep ended, stop sent', now() - v0);
          return;
        }
        var t = E.cur;
        if (t && !t.ended) {
          var id = t.channelId;
          halt('hidden');
          E.resumeId = id;
          emit('state', { phase: 'idle', channelId: null });
          visNote('hidden', 'stop sent, player stopped', now() - v0);
        } else if (player.isOpen()) {
          // a close after paint still pending (stop just before): no frames come now
          log('hidden: player closed at once');
          player.stop();
          visNote('hidden', 'player closed', now() - v0);
        } else visNote('hidden', 'nothing current', now() - v0);
        // the TV may be switched off next: what was read since the last copy is stored now
        if (keep && (W.w || W.local)) wpost({ type: 'keep' });
        return;
      }
      E.hidden = false;
      svc.wake();
      if (NET.resumeId && NET.up === true) netResume();
      var resume = E.resumeId;
      visNote('visible', resume ? 'tune again' : 'nothing to tune', now() - v0);
      if (!resume) return;
      var again = function () {
        if (E.resumeId !== resume || E.hidden || E.cur) return;
        E.resumeId = null;
        if (E.byId[resume]) { log('visible again: tuning ' + E.byId[resume].name); tune(resume); }
      };
      if (Number(cfg.resumeDelayMs) > 0) setT(again, cfg.resumeDelayMs);
      else Promise.resolve().then(again);
    }
    if (doc && typeof doc.addEventListener === 'function' && cfg.ownVisibility !== false) {
      doc.addEventListener('visibilitychange', onVisibility);
      E.hidden = !!doc.hidden;
    }

    // ---- public object

    function send(type, payload) {
      payload = payload || {};
      switch (type) {
        case 'init':
          E.box = typeof payload.box === 'string' ? payload.box.trim() : '';
          E.profile = payload.profile === 'stable' ? 'stable' : 'fast';
          // the setting "Puffer" (the limits of bufferWanted() apply); from the next tune on
          if (typeof payload.bufferMs === 'number' && isFinite(payload.bufferMs)) cfg.bufferMs = payload.bufferMs;
          // the setting "Schneller umschalten"
          if (typeof payload.quickStart === 'boolean') cfg.svcTune = merge(cfg.svcTune, { fill: payload.quickStart ? 'es2' : null });
          if (!svc.isReady()) svc.start();
          workerStart().catch(function () {});
          return;
        case 'loadChannels':
          loadChannels(payload);
          return;
        case 'tune':
          if (typeof payload.channelId !== 'string') throw new TypeError('tune: channelId must be a string');
          tune(payload.channelId);
          return;
        case 'stop':
          sweepCancel('stop');
          E.resumeId = null;
          NET.resumeId = null;
          stop('stop');
          return;
        case 'selectAudio':
          if (typeof payload.index === 'number') selectAudio(payload.index);
          return;
        case 'selectSubs':
          selectSubs(typeof payload.index === 'number' ? payload.index : null);
          return;
        case 'teletext':
          if (typeof payload.on !== 'boolean') throw new TypeError('teletext: on must be true or false');
          if (payload.on) ttx.ask(E.cur, payload.page);
          else ttx.leave('off');
          return;
        case 'sweep':
          if (payload.action === 'start') sweepStart();
          else if (payload.action === 'stop') {
            var ended = sweepCancel('sweep stop');
            if (ended && ended.taken) sweepResume(ended);
          } else throw new TypeError('sweep: action must be "start" or "stop"');
          return;
        case 'setFormat':
          E.format = payload.format === 1 || payload.format === 2 ? payload.format : 0;
          if (player.isOpen()) applyDisplay(E.cur);
          else player.setDisplay(displayOf(E.cur));
          subs.place();
          return;
        default:
          log('unknown engine message ignored: ' + type);
      }
    }

    function on(type, handler) { (handlers[type] = handlers[type] || []).push(handler); }
    function off(type, handler) {
      var list = handlers[type];
      if (!list) return;
      var i = list.indexOf(handler);
      if (i >= 0) list.splice(i, 1);
    }

    function tuneSnapshot(t) {
      if (!t) return null;
      return {
        gen: t.gen, channelId: t.channelId, name: t.ch.name, kind: t.ch.kind, mux: t.ch.mux, at: t.at, tuneId: t.tuneId,
        sameMux: t.sameMux, running: t.running, ended: t.ended, error: t.error, marks: t.marks, timing: t.timing,
        svcPhase: t.svcPhase, firstFrame: t.firstFrame, retries: t.retries, restarts: t.restarts, stalls: t.stalls.slice(),
        holds: t.holds, heldMs: t.heldMs || 0, display: t.display, audioSel: t.audioSel, oldClosed: t.oldClosed, stopped: t.stopped || null,
        stopReason: t.stopReason || null, playerError: t.playerError || null, playerClose: t.playerClose || null,
        svcOpts: t.svcOpts, svcAnswer: t.svcAnswer, bufferMs: t.bufferMs, playDelayMs: t.playDelayMs, buffer: t.buffer,
        prepRetries: t.prepRetries, retryLog: t.retryLog.slice(), restartOf: t.restartOf === undefined ? null : t.restartOf,
        limitArmedAt: t.limitArmedAt === undefined ? null : t.limitArmedAt, expired: t.expired || null,
        tracks: t.tracks ? { audio: t.tracks.audio, video: t.tracks.video, diag: t.tracks.diag } : null,
        avTracks: t.avTracks ? tracksLib.parseAvTracks(t.avTracks).raw : null,
        facts: t.facts ? { video: t.facts.video, streams: t.facts.streams, ca: t.facts.ca || null } : null
      };
    }

    // The worker, the listeners and the timers that would start something by themselves.
    function release() {
      if (W.w) { try { W.w.terminate(); } catch (e) { /* ignore */ } W.w = null; }
      W.local = null;
      if (doc && typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', onVisibility);
      if (NET.poll) { clearT(NET.poll); NET.poll = null; }
      if (NET.resume) { clearT(NET.resume); NET.resume = null; }
      if (NET.listenerId !== null && netApi && typeof netApi.removeNetworkStateChangeListener === 'function') { try { netApi.removeNetworkStateChangeListener(NET.listenerId); } catch (e) { /* ignore */ } }
      if (winObj) { try { winObj.removeEventListener('offline', onOffline); winObj.removeEventListener('online', onOnline); } catch (e) { /* ignore */ } }
    }

    // The reset to the delivery state (js/reset.js): the stream ends as with `stop` (TEARDOWN),
    // everything that could start or store something ends, the kept programme data goes, and the
    // service forgets what it holds. The engine is of no use afterwards: `send` does nothing.
    var resetting = null;
    function reset() {
      if (resetting) return resetting;
      sweepCancel('reset');
      E.resumeId = null;
      NET.resumeId = null;
      E.loadParams = null;
      halt('reset', true);
      release();
      var wiped = keep && keep.wipe ? keep.wipe().catch(function () { return false; }) : Promise.resolve(false);
      resetting = Promise.all([wiped, svc.reset()]).then(function (r) {
        player.stop();   // it was to be closed after the next frame; not while the page is hidden
        return { keep: r[0], service: r[1].ok, detail: r[1].how + (r[1].error ? ': ' + r[1].error : '') };
      });
      return resetting;
    }

    var engine = {
      send: function (type, payload) { if (!resetting) send(type, payload); }, on: on, off: off, reset: reset,
      videoPlane: true,
      teletext: ttx.view,
      real: {
        config: cfg,
        service: svc,
        player: player,
        // tests: a message as the channel worker would send it
        workerMessage: onWorkerMessage,
        // test pages: buffer, service tune options, tune gap, retries from the next tune on
        configure: configure,
        options: options,
        log: function () { return logs.slice(); },
        // ends everything (tests, dev pages): stop, watchdog, event stream, worker
        close: function () {
          sweepCancel('close');
          halt('close');
          svc.close();
          release();
        },
        channels: function () { return E.channels.slice(); },
        current: function () { return tuneSnapshot(E.cur); },
        // the service's last `stats` event as it came (docs/service-interface.md), or null
        lastStats: function () { return E.lastStats; },
        snapshot: function () {
          return {
            box: E.box || cfg.defaultBox, profile: E.profile, format: E.format, roiOk: E.roiOk, hidden: E.hidden, visibility: E.visLog.slice(),
            channels: E.channels.length, list: E.listInfo, find: E.find, options: options(), autoDisplay: cfg.autoDisplay,
            createdAt: E.createdAt,
            worker: { mode: W.mode, error: W.error, initMs: W.initMs, crashes: W.crashes.slice() },
            current: tuneSnapshot(E.cur), history: E.history.map(tuneSnapshot),
            service: svc.snapshot(), hello: E.hello, lastStats: E.lastStats, lastSignal: E.lastSignal,
            tables: E.tables ? { tuneId: E.tables.tuneId, channelId: E.tables.channelId, sweep: E.tables.sweep || null, via: E.tables.via, at: E.tables.at, mux: E.tables.mux, result: E.tables.result, pageEnd: E.tables.pageEnd, pageVia: E.tables.pageVia } : null,
            tablesLog: E.tablesLog.slice(), tablesFallback: E.tablesFallback,
            kept: { on: !!keep, loaded: E.kept.loaded, saved: E.kept.saved, saves: E.kept.saves, error: E.kept.error, store: keep && keep.info ? keep.info() : null },
            teletext: ttx.snapshot(), subtitles: subs.snapshot(), dvbSubtitles: dvb.snapshot(), subtitleClock: E.cur ? { lag: cfg.subsLag, points: E.cur.clockPoints.slice() } : null, radioText: E.radioText,
            sweep: SW ? sweepSnapshot(SW) : null, sweeps: sweepLog.map(sweepSnapshot),
            player: player.snapshot(), playerDisplay: player.display(), selectSubs: E.selectSubs,
            sent: sentLog.slice(-40),
            network: { up: NET.up, why: NET.why, via: NET.via, api: !!netApi, apiError: NET.apiError, downAt: NET.downAt, upAt: NET.upAt, resumeId: NET.resumeId, resumes: NET.resumes, changes: NET.changes.slice() }
          };
        }
      }
    };

    // start the service now: it needs 1.3-2.2 s on the TV before it answers (it was launched
    // when this script loaded, if it could be; start() takes that launch)
    if (!svc.isReady()) svc.start();
    return engine;
  };

  // The relay service is launched when this script loads on the TV (tizen.application and
  // webapis.avplay present, not ?engine=mock, earlyStart not false), before the page boots and
  // asks for the engine: FTV.engineEarly = { at, launch } is taken by the first createEngine.
  function earlyStart() {
    try {
      var c = merge(DEFAULTS, root.FTV_ENGINE_CONFIG);
      if (c.earlyStart === false || typeof FTV.launchService !== 'function') return null;
      var tz = root.tizen, w = root.webapis;
      if (!tz || typeof tz !== 'object' || !tz.application || typeof tz.application.launchAppControl !== 'function') return null;
      if (!w || !w.avplay) return null;
      var q = root.location && typeof root.location.search === 'string' ? root.location.search : '';
      if (/[?&]engine=mock(&|$)/.test(q)) return null;
      return { at: Date.now(), launch: FTV.launchService(tz, c.serviceAppId) };
    } catch (e) { return null; }
  }
  FTV.engineEarly = earlyStart();

  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.createEngine;
})(typeof self !== 'undefined' ? self : this);
