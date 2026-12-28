// SPDX-License-Identifier: GPL-3.0-or-later
//
// The Fritizen relay service (route B′, docs/architecture.md §1): tunes the FRITZ!Box by RTSP,
// receives RTP over UDP and offers the channel as a transport stream on
// http://127.0.0.1 to the TV's player, with a control interface for the page
// (docs/service-interface.md). Portable core: the Tizen entry (main.js) and
// the PC tool (cli.js) are thin wrappers around createService().
//
// Box safety (docs/fritzbox.md, the rules a client must keep): a channel change is TEARDOWN + SETUP + PLAY; at least
// 1.5 s lie between two tunes (requests that come earlier are coalesced, the
// last one wins); re-tuning by PLAY exists only behind retuneByPlay (off).
'use strict';

const http = require('http');
const { parseTarget, isIpv4, checkBoxAddress } = require('./target.js');
const { BoxSession, tuneError } = require('./session.js');
const { StateFile } = require('./statefile.js');
const { RtspConn, describeBox } = require('./rtsp.js');
const { errText, clamp, mono, LogRing } = require('./util.js');
const httpapi = require('./httpapi.js');
const { findBoxes } = require('./find.js');
const { PSI_MODES, LATM_MODES, TEXT_MODES } = require('./pipeline.js');
const { FILL_MODES } = require('./fill.js');

const VERSION = '1.1.1';
const DEFAULT_PORT = 8791;
const MIN_TUNE_GAP_MS = 1500;

// Radio text that changed less than this ago waits for the next look: stations
// withdraw the marks for title and artist and send the new ones about 0.1 s later.
const RADIO_TEXT_SETTLE_MS = 300;

const DEFAULTS = {
  box: '192.168.178.1',          // the box address at start (any IPv4 literal); POST /box changes it (private ranges only)
  rtspPort: 554,
  connect: null,                 // { host, port }: where RTSP TCP goes instead of the box (fake box in tests)
  find: null,                    // the search for the box (POST /find): null: off (PC tool, tests: nothing leaves this host);
                                 // 'ssdp': the SSDP multicast address (the TV, main.js); { host, port }: a responder in tests
  findWaitMs: 1500,              // how long a search waits for answers (300..5000)
  findKeepMs: 3000,              // a search that ended less than this ago answers the next request too
  listen: [{ host: '127.0.0.1', port: DEFAULT_PORT }],
  allowRemote: false,            // listeners on other addresses also accept other hosts (PC tool only)
  allowOrigins: ['null', 'file://'],
  key: null,                     // the page's key (httpapi.js keyOk): null: none (PC tool, tests); 'claim': the first
                                 // request carrying a key sets it (the TV, main.js); another string: that key
  maxConnections: 32,            // open connections per listener
  stateDir: null,                // directory of the persisted session file; null: none
  rcvbuf: 2 * 1024 * 1024,
  connectTimeoutMs: 3000,
  rtspTimeoutMs: 3000,           // at least 2000 (TEARDOWN took up to 135 ms on the TV's Wi-Fi, S2)
  keepaliveMs: 25000,            // 1000..30000 (box timeout 60 s)
  minTuneGapMs: MIN_TUNE_GAP_MS, // never less than 1500
  retuneByPlay: false,
  noDataMs: 3000,
  emptyMs: 1500,
  psiTimeoutMs: 3000,
  keyframeTimeoutMs: 5000,
  stallTeardownMs: 10000,
  scrambledMinPackets: 20,
  readerWaitMs: 10000,
  readerGoneMs: 4000,
  pageSilentMs: 10000,           // 0: off
  idleExitMs: 0,                 // 0: off
  flushMs: 40,
  textFlushMs: 100,              // the teletext and the subtitle stream: a write (and a wake-up of the page) every 100 ms is enough
  avRingBytes: 8 * 1024 * 1024,
  tablesRingBytes: 1024 * 1024,
  maxBacklog: 16 * 1024 * 1024,
  maxReaders: 4,
  maxEventClients: 4,
  statsMs: 1000,
  psi: 'box',                    // default AV tables per tune (POST /tune psi): 'box' | 'pat' | 'patpmt'
  latm: 'pass',                  // default for AAC-LATM per tune (POST /tune latm): 'adts' | 'adts2' | 'pass';
                                 // the app's engine asks for 'adts' with every tune: AVPlay plays LATM only rewrapped
  text: 'pass',                  // default for teletext and DVB subtitles per tune (POST /tune text): 'pass' | 'drop';
                                 // leaving them out gained nothing on the TV (docs/measurements.md, section 6.4)
  fill: 'off',                   // default for bytes without content ahead of the first picture per tune (POST /tune fill, fill.js)
  tablesIdleMs: 15000,           // AV tunes: stop copying the tables stream that long after its last reader; 0: never
  tickMs: 5000,
  checkMs: 500,
  logToConsole: false,
  onEvent: null,                 // function (event): every event as sent on /events (PC tool, tests)
  onQuit: null
};

function result(ok, extra) {
  const o = { ok: ok };
  const k = Object.keys(extra || {});
  for (let i = 0; i < k.length; i++) o[k[i]] = extra[k[i]];
  return o;
}

function fail(status, code, detail, extra) {
  const o = result(false, extra);
  o.status = status;
  o.error = { code: code, detail: detail };
  return o;
}

// The PIDs the tune's text option leaves out of /av.ts: [] with 'pass' (and
// for tables tunes), null while the PMT is not known. s: the tune's session or null.
function textDropped(tune, s) {
  if (tune.text !== 'drop' || tune.mode !== 'av') return [];
  const i = s && s.pipeline ? s.pipeline.textInfo() : null;
  return i ? i.pids : null;
}

class Service {
  constructor(opts) {
    const o = {};
    const k = Object.keys(DEFAULTS);
    for (let i = 0; i < k.length; i++) o[k[i]] = opts && opts[k[i]] !== undefined ? opts[k[i]] : DEFAULTS[k[i]];
    if (!isIpv4(o.box)) throw new Error('box must be an IPv4 literal, not ' + o.box);
    o.minTuneGapMs = Math.max(MIN_TUNE_GAP_MS, o.minTuneGapMs | 0);
    o.rtspTimeoutMs = Math.max(2000, o.rtspTimeoutMs | 0);
    o.keepaliveMs = clamp(o.keepaliveMs | 0, 1000, 30000);
    o.flushMs = clamp(o.flushMs | 0, 5, 200);
    o.textFlushMs = clamp(o.textFlushMs | 0, 5, 1000);
    this.opt = o;
    this.version = VERSION;
    this.box = { host: o.box, port: o.rtspPort };   // replaced (not changed in place) by setBox
    this.connectTo = o.connect || this.box;
    this.boxChange = null;       // { to, queue: [{ req, cb } | { box, cb }] } while a change of the box address runs
    this.finding = null;         // callbacks waiting for the running search (find)
    this.lastFind = null;        // { at, result } of the last search
    this.logRing = new LogRing(400, o.logToConsole);
    this.persist = new StateFile(o.stateDir);
    this.startedAt = Date.now();
    this.servers = [];
    this.listenResults = [];
    this.ready = false;
    this.stale = [];
    this.session = null;
    this.want = null;
    this.busy = false;
    this.gapTimer = null;
    this.lastTuneAt = 0;
    this.tuneSeq = 0;
    this.current = null;         // the tune the page asked for last (also while pending)
    this.phase = 'idle';
    this.phaseReason = null;
    this.phaseSince = Date.now();
    this.facts = null;
    this.radioText = null;       // the last radiotext event's fields, null: none on this tune
    this.lastError = null;
    this.lastTeardown = null;
    this.lastPageAt = Date.now();
    this.eventSeq = 0;
    this.eventClients = [];
    this.checkTimer = null;
    this.statsTimer = null;
    this.slowTimer = null;
    this.shuttingDown = false;
    this.history = [];
    this.internalErrors = 0;
    this.key = null;               // the key in force (option `key`)
    this.refusedTotal = 0;
    this.refusedAt = 0;
    this.refusedNow = 0;
  }

  log(line) { this.logRing.add(line); }

  // A refused request or answer: counted, and logged five times a minute at most, so that
  // a series of them does not push everything else out of the log.
  refused(what) {
    const now = Date.now();
    this.refusedTotal += 1;
    if (now - this.refusedAt > 60000) { this.refusedAt = now; this.refusedNow = 0; }
    this.refusedNow += 1;
    if (this.refusedNow <= 5) this.log('refused ' + what);
    else if (this.refusedNow === 6) this.log('refused more (not logged for a minute; ' + this.refusedTotal + ' in all)');
  }

  // Starts the HTTP listeners and tears down sessions a previous run left
  // open. cb(err) once the listeners are up (tunes wait for the clean-up).
  start(cb) {
    const self = this;
    let left = this.opt.listen.length;
    this.log('fritizen-relay ' + VERSION + ' starting on node ' + process.version);
    this.opt.listen.forEach(function (l) {
      const srv = http.createServer(function (req, res) { httpapi.handle(self, req, res, l); });
      srv.timeout = 0;
      srv.keepAliveTimeout = 5000;
      srv.maxConnections = self.opt.maxConnections;
      const r = { host: l.host, port: l.port, ok: false, error: null };
      self.listenResults.push(r);
      srv.on('error', function (e) {
        r.error = errText(e);
        self.log('listen ' + l.host + ':' + l.port + ' failed: ' + r.error);
        if (!r.done) { r.done = true; if (--left === 0) after(); }
      });
      srv.listen(l.port, l.host, function () {
        r.ok = true;
        r.done = true;
        try { r.port = srv.address().port; } catch (e) { /* keep the asked port */ }
        self.log('listening on http://' + l.host + ':' + r.port + '/');
        if (--left === 0) after();
      });
      self.servers.push(srv);
    });
    this.slowTimer = setInterval(function () { self._slow(); }, this.opt.tickMs);
    if (this.slowTimer.unref) this.slowTimer.unref();
    const stale = this.persist.load();
    // The 1.5 s between tunes also hold across a restart (crash, kill, page reload).
    const age = Date.now() - this.persist.lastTuneAt;
    if (this.persist.lastTuneAt && age >= 0 && age < this.opt.minTuneGapMs) {
      this.lastTuneAt = mono() - age;
      this.log('the last tune of an earlier run was ' + age + ' ms ago');
    }
    this._cleanupStale(stale, function () {
      self.ready = true;
      self._pump();
    });
    function after() {
      if (cb) cb(self.listenResults.some(function (x) { return x.ok; }) ? null : new Error('no listener: ' + JSON.stringify(self.listenResults)));
    }
  }

  // TEARDOWN of the sessions at the box address in use that are persisted but
  // not open in this run: left by an earlier run (crash, kill), or by this run
  // at an address that was in use before (TEARDOWN not answered). At start, and
  // when the box address changes (setBox).
  _cleanupStale(all, cb) {
    const self = this;
    const box = this.box;
    const ct = this.connectTo;
    const list = all.filter(function (e) { return e.host === box.host; });
    if (!list.length) { cb(); return; }
    let i = 0;
    function next() {
      if (i >= list.length) { cb(); return; }
      const e = list[i++];
      const c = new RtspConn(ct.host, ct.port, self.log.bind(self));
      const rec = { host: e.host, session: e.session, streamId: e.streamId, ageMs: Date.now() - e.t, result: null };
      self.stale.push(rec);
      if (self.stale.length > 20) self.stale.shift();
      self.log('session ' + e.session + ' at ' + e.host + ' left open ' + Math.round(rec.ageMs / 1000) + ' s ago: TEARDOWN');
      c.connect(2000, function (err) {
        if (err) { rec.result = 'connect: ' + errText(err); next(); return; }
        c.request('TEARDOWN', 'rtsp://' + box.host + ':' + box.port + '/stream=' + e.streamId, { Session: e.session }, 2000, function (e2, r) {
          rec.result = e2 ? errText(e2) : r.code;
          self.log('stale TEARDOWN -> ' + rec.result);
          c.destroy();
          if (!e2) self.persist.remove(e.session, e.host);
          next();
        });
      });
    }
    next();
  }

  // ---------------------------------------------------------------- box address

  // POST /find: asks the home network once for SAT>IP servers (lib/find.js)
  // and answers with the FRITZ! devices that replied: { found: [{ host, name }],
  // ms, sent, answers, refused, box, cached }. Nothing is changed: the caller
  // names the address it wants with POST /box. Requests that come while a
  // search runs get its result; so does one that comes within findKeepMs of
  // its end (cached: true), so a page cannot make the TV ask in a loop.
  // Without the option `find` nothing is sent: an empty list with off: true.
  find(cb) {
    const self = this;
    if (!this.opt.find) { cb(result(true, { found: [], ms: 0, sent: 0, answers: 0, refused: 0, box: this.box.host, cached: false, off: true })); return; }
    const last = this.lastFind;
    if (last && Date.now() - last.at < this.opt.findKeepMs) { cb(Object.assign({}, last.result, { box: this.box.host, cached: true })); return; }
    if (this.finding) { this.finding.push(cb); return; }
    this.finding = [cb];
    findBoxes({ waitMs: this.opt.findWaitMs, target: this.opt.find === 'ssdp' ? null : this.opt.find, log: this.log.bind(this) }, function (r) {
      const waiting = self.finding || [];
      self.finding = null;
      const res = r.ok
        ? result(true, { found: r.found, ms: r.ms, sent: r.sent, answers: r.answers, refused: r.refused })
        : fail(502, 'FIND_FAILED', 'the search could not be sent: ' + r.error, { ms: r.ms });
      if (r.ok) self.lastFind = { at: Date.now(), result: res };
      self.log('find: ' + (r.ok ? r.found.length + ' box(es) in ' + r.ms + ' ms' + (r.found.length ? ': ' + r.found.map(function (f) { return f.host; }).join(', ') : '') +
        ' (' + r.answers + ' answers, ' + r.refused + ' not taken)' : 'failed: ' + r.error));
      for (let i = 0; i < waiting.length; i++) {
        try { waiting[i](Object.assign({}, res, { box: self.box.host, cached: false })); } catch (e) { self._internalError('find callback', e); }
      }
    });
  }

  // POST /box: the box address becomes addr (an IPv4 literal in a private
  // range; not persisted). cb(result) with { box, changed }.
  //
  // A change ends everything of the old box first, by the same path as a stop
  // (a waiting tune gets 409 SUPERSEDED, an open session its TEARDOWN at the
  // old address). Then the address is switched, the sessions persisted for the
  // new address are torn down (_cleanupStale, as at start), and only then the
  // answer goes out. Tunes and box requests that come while a change runs wait
  // and are taken afterwards in their order: a tune is then checked against the
  // new address. lastTuneAt is not touched, so the 1.5 s between tunes also
  // hold across the change.
  setBox(addr, cb) {
    const self = this;
    if (this.shuttingDown) { cb(fail(503, 'SHUTTING_DOWN', 'the service is ending')); return; }
    const chk = checkBoxAddress(addr);
    if (!chk.ok) { cb(fail(400, 'BAD_BOX', chk.detail)); return; }
    if (this.boxChange) { this.boxChange.queue.push({ box: addr, cb: cb }); return; }
    if (addr === this.box.host) { cb(result(true, { box: addr, changed: false })); return; }
    const from = this.box.host;
    const change = { to: addr, queue: [] };
    this.boxChange = change;
    this.stop('box address changed', function () {
      // Nothing of the old box is open now (its TEARDOWN is answered, or failed and kept in the session file).
      if (self.shuttingDown) { self._boxChanged(change, cb, fail(503, 'SHUTTING_DOWN', 'the service is ending')); return; }
      self.box = { host: addr, port: self.opt.rtspPort };
      self.connectTo = self.opt.connect || self.box;
      self.log('box address changed: ' + from + ' -> ' + addr);
      self._cleanupStale(self.persist.alive(), function () {
        self._boxChanged(change, cb, self.shuttingDown ? fail(503, 'SHUTTING_DOWN', 'the service is ending')
          : result(true, { box: addr, changed: true }));
      });
    });
  }

  // POST /reset: the page gives the app back its delivery state. The session ends (TEARDOWN),
  // the box address is the default again, and what the service holds of the page and of what it
  // played is forgotten, its key included (with the option `key: 'claim'` the next key is taken
  // like the first one). Two things stay, for the box's sake: the time of the last tune, so that
  // the gap holds across the reset, and the session file with the sessions whose TEARDOWN was
  // not answered.
  reset(cb) {
    const self = this;
    if (this.shuttingDown) { cb(fail(503, 'SHUTTING_DOWN', 'the service is ending')); return; }
    const superseded = function () { cb(fail(409, 'SUPERSEDED', 'a newer request came before the reset was done')); };
    this.stop('page: reset', function () {
      if (self.want || self.session) { superseded(); return; }
      const home = self.opt.box;
      if (self.box.host === home) { self._forget(); cb(result(true, { box: home })); return; }
      self.setBox(home, function (r) {
        if (!r.ok) { cb(r); return; }
        if (self.want || self.session) { superseded(); return; }
        self._forget();
        cb(result(true, { box: home }));
      });
    });
  }

  _forget() {
    const cl = this.eventClients.slice();
    for (let i = 0; i < cl.length; i++) httpapi.eventEnd(this, cl[i]);
    this.current = null;
    this.facts = null;
    this.radioText = null;
    this.lastError = null;
    this.lastTeardown = null;
    this.lastFind = null;
    this.stale = [];
    this.history = [];
    this.phase = 'idle';
    this.phaseReason = null;
    this.phaseSince = Date.now();
    this.logRing.lines.length = 0;
    this.refusedTotal = 0;
    this.key = null;
    this.log('reset: nothing is held any more');
  }

  // The change is done: its answer, then what came meanwhile, in its order.
  // The tunes among them coalesce as usual (the last one wins): nothing goes
  // to the box until all are in.
  _boxChanged(change, cb, res) {
    this.boxChange = null;
    this._answer([cb], res);
    const ready = this.ready;
    this.ready = false;
    try {
      for (let i = 0; i < change.queue.length; i++) {
        const q = change.queue[i];
        if (q.req) this.tune(q.req, q.cb); else this.setBox(q.box, q.cb);
      }
    } finally { this.ready = ready; }
    this._pump();
  }

  // ---------------------------------------------------------------- tuning

  // req: { url, mode: 'av' | 'tables', force, psi, latm, text, fill, reuse: 'only' }. cb(result).
  // reuse 'only': answer with the open session if it is this tune, else 409
  // NOT_OPEN; never a request to the box (the engine's retry after a player
  // failure). While the box address changes, the request waits and is checked
  // against the new address afterwards (setBox).
  tune(req, cb) {
    if (this.shuttingDown) { cb(fail(503, 'SHUTTING_DOWN', 'the service is ending')); return; }
    if (this.boxChange) { this.boxChange.queue.push({ req: req, cb: cb }); return; }
    const t = parseTarget(req.url, this.box, { mode: req.mode });
    if (!t.ok) { cb(fail(400, 'BAD_TARGET', t.detail)); return; }
    const psi = req.psi === undefined || req.psi === null ? this.opt.psi : req.psi;
    const latm = req.latm === undefined || req.latm === null ? this.opt.latm : req.latm;
    const text = req.text === undefined || req.text === null ? this.opt.text : req.text;
    const fill = req.fill === undefined || req.fill === null ? this.opt.fill : req.fill;
    if (PSI_MODES.indexOf(psi) < 0) { cb(fail(400, 'BAD_REQUEST', 'psi must be one of ' + PSI_MODES.join(', '))); return; }
    if (LATM_MODES.indexOf(latm) < 0) { cb(fail(400, 'BAD_REQUEST', 'latm must be one of ' + LATM_MODES.join(', '))); return; }
    if (TEXT_MODES.indexOf(text) < 0) { cb(fail(400, 'BAD_REQUEST', 'text must be one of ' + TEXT_MODES.join(', '))); return; }
    if (FILL_MODES.indexOf(fill) < 0) { cb(fail(400, 'BAD_REQUEST', 'fill must be one of ' + FILL_MODES.join(', '))); return; }
    const s = this.session;
    const same = !this.want && s && s.state === 'open' && s.tune.target.url === t.url && s.tune.mode === t.mode &&
      s.tune.psi === psi && s.tune.latm === latm && s.tune.text === text && s.tune.fill === fill && this.phase !== 'error' && !s.failed;
    if (same && (!req.force || req.reuse === 'only')) {
      cb(result(true, { tuneId: s.tune.id, reused: true, mode: t.mode, url: t.url, phase: this.phase, psi: psi, latm: latm,
        text: text, textDropped: textDropped(s.tune, s), fill: fill }));
      return;
    }
    if (req.reuse === 'only') {
      cb(fail(409, 'NOT_OPEN', 'this tune is not open (reuse only: nothing sent to the box)', { phase: this.phase }));
      return;
    }
    const tune = { id: ++this.tuneSeq, target: t, mode: t.mode, psi: psi, latm: latm, text: text, fill: fill, requestAt: Date.now(), monoAt: mono(), t: {}, waiters: [cb] };
    this._supersede('tune ' + tune.id);
    this.want = { kind: 'tune', tune: tune };
    this.current = tune;
    this.facts = null;
    this.radioText = null;
    this._setPhase('tuning', null);
    this._pump();
  }

  // cb(result) after the TEARDOWN (or at once when nothing is open).
  stop(reason, cb, errorPhase) {
    reason = String(reason || 'stop').slice(0, 120);
    const w = this.want;
    if (w && w.kind === 'stop') {
      if (cb) w.waiters.push(cb);
      if (errorPhase) w.errorPhase = true;
      return;
    }
    this._supersede('stop');
    this.want = { kind: 'stop', reason: reason, errorPhase: !!errorPhase, waiters: cb ? [cb] : [] };
    this._pump();
  }

  _supersede(by) {
    const w = this.want;
    if (!w) return;
    if (w.kind === 'tune') {
      this._answer(w.tune.waiters, fail(409, 'SUPERSEDED', 'replaced by a newer request (' + by + ') before it was sent to the box', { tuneId: w.tune.id }));
    } else {
      this._answer(w.waiters, result(true, { superseded: true, detail: 'replaced by ' + by }));
    }
    this.want = null;
  }

  _answer(waiters, res) {
    for (let i = 0; i < waiters.length; i++) {
      try { waiters[i](res); } catch (e) { this._internalError('answer', e); }
    }
    waiters.length = 0;
  }

  // Called right before a SETUP or PLAY is sent. The state file is written first, so that a
  // crash from here on knows of the tune; the time counts from after that write, which can
  // take long: the request leaves only now. The write that follows the answer stores it.
  _tuneSent() {
    this.persist.tuned();
    this.lastTuneAt = mono();
    this.persist.lastTuneAt = Date.now();
  }

  _pump() {
    if (this.gapTimer) { clearTimeout(this.gapTimer); this.gapTimer = null; this.busy = false; }
    if (this.busy || !this.ready) return;
    this.busy = true;
    this._step();
  }

  // The one place that talks to the box for tunes; runs one step at a time.
  _step() {
    const self = this;
    const w = this.want;
    const s = this.session;
    if (s) {
      if (!w) { this.busy = false; return; }
      if (w.kind === 'tune' && this.opt.retuneByPlay && s.state === 'open' && s.tune.mode === 'av' && w.tune.mode === 'av') {
        if (this._gapWait()) return;
        this.want = null;
        const tune = w.tune;
        tune.t.method = 'PLAY on the open session';
        s.retune(tune, function (err) { self._opened(s, tune, err); });
        return;
      }
      const why = w.kind === 'stop' ? w.reason : 'channel change (tune ' + w.tune.id + ')';
      const t0 = mono();
      s.teardown(why, function (res) {
        self.lastTeardown = res;
        if (w.kind === 'tune') w.tune.t.teardownPrevMs = Math.round(mono() - t0);
        else w.teardown = res;
        self._ended(s, res);
        self._step();
      });
      return;
    }
    if (!w) { this.busy = false; return; }
    if (w.kind === 'stop') {
      this.want = null;
      if (!w.errorPhase) this.current = null;
      this._setPhase(w.errorPhase ? 'error' : 'idle', w.reason);
      this._answer(w.waiters, result(true, { teardown: w.teardown || null }));
      this._step();
      return;
    }
    if (this._gapWait()) return;
    this.want = null;
    const tune = w.tune;
    tune.t.method = 'TEARDOWN + SETUP + PLAY';
    const ns = new BoxSession(this, tune);
    this.session = ns;
    this._startChecks();
    ns.open(function (err) { self._opened(ns, tune, err); });
  }

  // True (and a timer set) while the 1.5 s since the last tune have not passed.
  _gapWait() {
    const self = this;
    const wait = this.lastTuneAt ? this.lastTuneAt + this.opt.minTuneGapMs - mono() : 0;
    if (wait <= 0) return false;
    const w = this.want;
    if (w && w.kind === 'tune') w.tune.t.gapWaitMs = Math.round((w.tune.t.gapWaitMs || 0) + wait);
    this.log('next tune held back ' + Math.round(wait) + ' ms (at least ' + this.opt.minTuneGapMs + ' ms between tunes)');
    this.gapTimer = setTimeout(function () { self.gapTimer = null; self._step(); }, Math.ceil(wait));
    return true;
  }

  _opened(s, tune, err) {
    const newer = this.want !== null;
    if (err) {
      if (newer || err.code === 'SUPERSEDED') {
        this._answer(tune.waiters, fail(409, 'SUPERSEDED', 'replaced by a newer request while the tune was on the wire', { tuneId: tune.id }));
      } else {
        // The stop goes in first: a waiter that calls stop() or tune() joins or replaces it.
        this.want = { kind: 'stop', reason: 'tune failed: ' + err.code, errorPhase: true, waiters: [] };
        this._error(tune, err.code, err.detail, true);
        this._answer(tune.waiters, fail(502, err.code, err.detail, { tuneId: tune.id, timing: tune.t }));
      }
      this._step();
      return;
    }
    if (newer) {
      this._answer(tune.waiters, fail(409, 'SUPERSEDED', 'replaced by a newer request while the tune was on the wire', { tuneId: tune.id }));
    } else {
      this.current = tune;
      // RTP may have come before the PLAY answer was read: take the pipeline's phase.
      const pp = s.pipeline ? s.pipeline.phase : 'waitPsi';
      this._setPhase(pp, null);
      if (pp === 'playing' && s.pipeline.facts()) this._sessionFacts(s, s.pipeline.facts());
      this._answer(tune.waiters, result(true, {
        tuneId: tune.id, mode: tune.mode, url: tune.target.url, sessionId: s.sessionId, streamId: s.streamId,
        phase: this.phase, timing: tune.t, psi: tune.psi, latm: tune.latm, text: tune.text, textDropped: textDropped(tune, s),
        fill: tune.fill
      }));
    }
    this._step();
  }

  _ended(s, res) {
    const sum = s.summary();
    sum.tuneId = s.tune.id;
    sum.url = s.tune.target.url;
    sum.timing = s.tune.t;
    sum.teardown = res;
    this.history.push(sum);
    if (this.history.length > 10) this.history.shift();
    this.session = null;
    this.facts = null;
    this.radioText = null;
    this._stopChecks();
  }

  // ---------------------------------------------------------------- events

  _isCurrent(s) { return this.session === s && !this.want && s.state === 'open'; }

  _sessionPhase(s, p, why) {
    if (!this._isCurrent(s)) return;
    this._setPhase(p, why);
  }

  _sessionFacts(s, f) {
    if (!this._isCurrent(s)) return;
    f.tuneId = s.tune.id;
    f.mux = s.tune.target.mux;
    this.facts = f;
    this._emit('facts', f);
  }

  // The radio text, when it changed: looked at once per statsMs, so a station
  // cannot make more events than that.
  _radioText(s) {
    const r = s.pipeline ? s.pipeline.radioText() : null;
    const had = this.radioText;
    if (!r && !had) return;
    if (r && mono() - r.changedAt < RADIO_TEXT_SETTLE_MS) return;
    const now = { tuneId: s.tune.id, text: r ? r.text : '', title: r ? r.title : '', artist: r ? r.artist : '', station: r ? r.station : '' };
    if (had ? had.text === now.text && had.title === now.title && had.artist === now.artist : !now.text) return;
    this.radioText = now;
    this._emit('radiotext', now);
  }

  _setPhase(phase, reason) {
    this.phase = phase;
    this.phaseReason = reason || null;
    this.phaseSince = Date.now();
    const st = this.stateObject();
    this.log('state ' + phase + (reason ? ' (' + reason + ')' : '') + (st.tuneId ? ' tune ' + st.tuneId : ''));
    this._emit('state', st);
  }

  stateObject() {
    const t = this.current;
    const o = {
      phase: this.phase,
      tuneId: t ? t.id : null,
      mode: t ? t.mode : null,
      url: t ? t.target.url : null,
      reason: this.phaseReason,
      since: this.phaseSince
    };
    if (this.phase === 'playing' && t) o.timing = t.t;
    return o;
  }

  _error(tune, code, detail, fatal) {
    this.lastError = { code: code, detail: detail, tuneId: tune ? tune.id : null, fatal: !!fatal, at: Date.now() };
    this.log('error ' + code + ': ' + detail + (fatal ? ' (session ends)' : ''));
    this._emit('error', { code: code, detail: detail, tuneId: tune ? tune.id : null, fatal: !!fatal });
  }

  // A fatal problem of the running session: error, TEARDOWN, state error.
  _fail(s, code, detail) {
    if (s.failed || this.session !== s) return;
    s.failed = true;
    this._error(s.tune, code, detail, true);
    this.stop('error ' + code, null, true);
  }

  _sessionLost(s, detail) { if (this._isCurrent(s)) this._fail(s, 'NO_DATA', detail); }

  _internalError(where, e) {
    this.internalErrors += 1;
    if (this.internalErrors <= 20) this.log('internal error in ' + where + ': ' + (e && e.stack ? String(e.stack).slice(0, 600) : errText(e)));
  }

  _emit(type, fields) {
    const ev = { type: type, seq: ++this.eventSeq, t: Date.now() };
    const k = Object.keys(fields || {});
    for (let i = 0; i < k.length; i++) if (ev[k[i]] === undefined) ev[k[i]] = fields[k[i]];
    if (this.opt.onEvent) { try { this.opt.onEvent(ev); } catch (e) { this._internalError('onEvent', e); } }
    if (!this.eventClients.length) return;
    let line;
    try { line = JSON.stringify(ev) + '\n'; } catch (e) { this._internalError('emit', e); return; }
    const cl = this.eventClients.slice();
    for (let i = 0; i < cl.length; i++) httpapi.eventWrite(this, cl[i], line);
  }

  // ---------------------------------------------------------------- checks

  _startChecks() {
    const self = this;
    if (!this.checkTimer) {
      this.checkTimer = setInterval(function () {
        try { self._check(); } catch (e) { self._internalError('check', e); }
      }, this.opt.checkMs);
      if (this.checkTimer.unref) this.checkTimer.unref();
    }
    if (!this.statsTimer) {
      this.statsTimer = setInterval(function () {
        try { self._stats(); } catch (e) { self._internalError('stats', e); }
      }, this.opt.statsMs);
      if (this.statsTimer.unref) this.statsTimer.unref();
    }
  }

  _stopChecks() {
    if (this.checkTimer) { clearInterval(this.checkTimer); this.checkTimer = null; }
    if (this.statsTimer) { clearInterval(this.statsTimer); this.statsTimer = null; }
  }

  // Detection and self clean-up, every checkMs while a session is open.
  _check() {
    const s = this.session;
    if (!s || !this._isCurrent(s) || s.failed) return;
    const o = this.opt;
    const now = Date.now();
    // Self clean-up: the page has not been heard from, or the reader is gone.
    if (o.pageSilentMs && now - this.lastPageAt > o.pageSilentMs) {
      this.stop('page silent for ' + Math.round((now - this.lastPageAt) / 1000) + ' s');
      return;
    }
    const out = s.tune.mode === 'av' ? s.av : s.tables;
    if (out && !out.readers.length) {
      if (out.everHadReader && o.readerGoneMs && now - out.lastReaderGoneAt > o.readerGoneMs) {
        this.stop('reader gone for ' + Math.round((now - out.lastReaderGoneAt) / 100) / 10 + ' s');
        return;
      }
      if (!out.everHadReader && o.readerWaitMs && now - s.openAt > o.readerWaitMs) {
        this.stop('no reader within ' + Math.round(o.readerWaitMs / 1000) + ' s');
        return;
      }
    }
    // Nobody reads the tables of an AV tune (the engine reads them for some
    // seconds after the tune): stop copying them (E3, processor load).
    const tb = s.tables;
    if (tb && s.tune.mode === 'av' && o.tablesIdleMs && !tb.paused && !tb.readers.length &&
        now - s.openAt > o.tablesIdleMs && (!tb.everHadReader || now - tb.lastReaderGoneAt > o.tablesIdleMs)) {
      tb.pause();
    }
    // Detection.
    const r = s.rtp;
    const p = s.pipeline;
    if (!p) return;
    if (p.mainNotAsked && s.tune.mode === 'av') {
      this._fail(s, 'NO_DATA', 'the ' + (p.mainNotAsked === 'video' ? 'picture' : 'sound') + ' of this channel is on PID ' + p.mainPid +
        ', which its entry in the channel list does not ask for: the box\'s channel list is out of date');
      return;
    }
    const lastAny = r.lastAt || s.playAt;
    const lastPayload = r.lastPayloadAt || s.playAt;
    const noRtp = now - lastAny > o.noDataMs;
    const onlyEmpty = !noRtp && r.lastAt > 0 && now - lastPayload > o.emptyMs;
    const sig = s.rtcp.signal;
    const lockText = sig ? ' (RTCP: lock ' + (sig.lock ? 1 : 0) + ', level ' + sig.levelRaw + ', quality ' + sig.qualityRaw + ')' : ' (no RTCP)';
    const dataText = noRtp ? 'no RTP packets for ' + Math.round((now - lastAny) / 100) / 10 + ' s'
      : 'only empty RTP packets for ' + Math.round((now - lastPayload) / 100) / 10 + ' s' + lockText;
    if (p.phase !== 'playing') {
      if (noRtp || onlyEmpty) { this._fail(s, 'NO_DATA', dataText + ' after PLAY'); return; }
      if (p.phase === 'waitPsi' && now - s.playAt > o.psiTimeoutMs) {
        this._fail(s, 'NO_DATA', p.pat ? 'no PMT with the requested PIDs within ' + o.psiTimeoutMs + ' ms (PAT has ' + p.pat.programs.length + ' programs)'
          : 'no PAT within ' + o.psiTimeoutMs + ' ms');
        return;
      }
      if (p.phase === 'waitKeyframe' && now - s.playAt > o.keyframeTimeoutMs && !s.forced) {
        s.forced = true;
        this.log('no keyframe within ' + o.keyframeTimeoutMs + ' ms: the stream starts at the next video PES');
        p.startWithoutKeyframe();
      }
    } else {
      const stalled = noRtp || onlyEmpty;
      if (stalled && !s.stalledAt) {
        s.stalledAt = now;
        this._error(s.tune, 'NO_DATA', dataText + ' while playing', false);
      } else if (!stalled && s.stalledAt) {
        s.stalledAt = 0;
        this._setPhase('playing', 'data resumed');
      } else if (stalled && now - s.stalledAt > o.stallTeardownMs) {
        this._fail(s, 'NO_DATA', dataText + '; no recovery within ' + Math.round(o.stallTeardownMs / 1000) + ' s');
        return;
      }
    }
    const dMain = p.mainPackets - (s.lastMain || 0);
    const dScr = p.mainScrambled - (s.lastMainScr || 0);
    if (dMain >= o.scrambledMinPackets) {
      s.lastMain = p.mainPackets;
      s.lastMainScr = p.mainScrambled;
      if (dScr * 2 > dMain) {
        this._fail(s, 'SCRAMBLED', dScr + ' of ' + dMain + ' packets on PID ' + p.mainPid + ' have transport_scrambling_control set' +
          (p.pmt && p.pmt.ca ? '; the PMT has a CA descriptor' : ''));
      }
    }
  }

  _stats() {
    const s = this.session;
    if (!s || !this._isCurrent(s)) return;
    const now = Date.now();
    const r = s.rtp;
    const p = s.pipeline;
    const dt = s.statsAt ? now - s.statsAt : 0;
    const kbps = dt > 0 ? Math.round((r.payloadBytes - (s.statsBytes || 0)) * 8 / dt) : 0;
    s.statsAt = now;
    s.statsBytes = r.payloadBytes;
    const cpu = this._cpu();
    const cpuPct = s.statsCpu && dt > 0 ? Math.round((cpu - s.statsCpu) * 1000 / dt) / 10 : null;
    s.statsCpu = cpu;
    this._radioText(s);
    if (dt <= 0) return;
    const so = this.statsObject(s, kbps, true);
    so.cpuPct = cpuPct;
    this._emit('stats', so);
    const sig = s.rtcp.signal;
    if (sig && now - sig.at < 3000) this._emit('signal', this.signalObject(s));
  }

  // Process CPU time in ms (user + system), or 0 where unknown.
  _cpu() {
    try { const c = process.cpuUsage(); return (c.user + c.system) / 1000; } catch (e) { return 0; }
  }

  // interval: the per-interval parts (lead ranges) are taken and reset (the stats event).
  statsObject(s, kbps, interval) {
    const r = s.rtp;
    const p = s.pipeline;
    return {
      tuneId: s.tune.id,
      kbps: kbps === undefined ? null : kbps,
      rtpLoss: r.lost,
      ccErrors: p ? p.ccErrors : 0,
      ccAv: p ? p.ccAv : 0,
      upS: Math.round((Date.now() - this.startedAt) / 1000),
      cpuPct: null,
      datagrams: p ? { all: p.datagrams, noAv: p.dgNoAv } : null,
      packets: p ? { av: p.pkAv, si: p.pkSi, other: p.pkOther } : null,
      timing: p ? p.timing(!!interval) : null,
      latm: p ? p.latmInfo() : null,
      text: p ? p.textInfo() : null,
      filled: s.av ? s.av.filled : 0,
      radio: p ? p.radioInfo() : null,
      tablesPaused: s.tables ? s.tables.paused : false,
      rtp: {
        packets: r.packets, empty: r.empty, lost: r.lost, lossEvents: r.lossEvents,
        bursts: { one: r.burst1, twoToFive: r.burst2to5, sixPlus: r.burst6plus },
        duplicates: r.duplicates, reordered: r.reordered, bad: r.bad + r.badPt,
        maxGapMs: r.maxGapMs, gaps: { ge100: r.gaps100, ge200: r.gaps200, ge500: r.gaps500, ge1000: r.gaps1000 }
      },
      ts: p ? { packets: p.tsPackets, syncErrors: p.syncErrors, scrambled: p.scrambled, keyframes: p.keyframes } : null,
      readers: { av: s.av ? s.av.readers.length : 0, tables: s.tables ? s.tables.readers.length : 0, teletext: s.teletext ? s.teletext.readers.length : 0,
        subtitles: s.subtitles ? s.subtitles.readers.length : 0 },
      bytesOut: (s.av ? s.av.bytesOut : 0) + (s.tables ? s.tables.bytesOut : 0) + (s.teletext ? s.teletext.bytesOut : 0) +
        (s.subtitles ? s.subtitles.bytesOut : 0)
    };
  }

  signalObject(s) {
    const g = s.rtcp.signal;
    if (!g) return null;
    return {
      tuneId: s.tune.id,
      lock: g.lock,
      level: g.levelRaw === null ? null : Math.round(g.levelRaw * 100 / 255),
      quality: g.qualityRaw === null ? null : Math.round(g.qualityRaw * 100 / 15),
      levelRaw: g.levelRaw,
      qualityRaw: g.qualityRaw,
      frontend: g.frontend,
      at: g.at
    };
  }

  _slow() {
    const now = Date.now();
    for (let i = 0; i < this.eventClients.length; i++) httpapi.eventWrite(this, this.eventClients[i], JSON.stringify({ type: 'tick', t: now }) + '\n');
    if (this.opt.idleExitMs && !this.session && !this.want && now - this.lastPageAt > this.opt.idleExitMs) {
      this.shutdown('no request from the page for ' + Math.round(this.opt.idleExitMs / 1000) + ' s');
    }
  }

  // ---------------------------------------------------------------- status

  heard() { this.lastPageAt = Date.now(); }

  status() {
    const s = this.session;
    const t = this.current;
    return {
      ok: true,
      service: 'fritizen-relay',
      version: VERSION,
      node: process.version,
      startedAt: this.startedAt,
      now: Date.now(),
      uptimeMs: Date.now() - this.startedAt,
      ready: this.ready,
      box: this.box.host,
      state: this.stateObject(),
      tune: t ? {
        id: t.id, url: t.target.url, mode: t.mode, mux: t.target.mux, timing: t.t, psi: t.psi, latm: t.latm,
        text: t.text, textDropped: textDropped(t, s && s.tune === t ? s : null), fill: t.fill,
        session: s && s.tune === t ? s.summary() : null
      } : null,
      facts: this.facts,
      radioText: this.radioText,
      signal: s ? this.signalObject(s) : null,
      stats: s ? this.statsObject(s) : null,
      lastError: this.lastError,
      lastTeardown: this.lastTeardown,
      staleSessions: this.stale,
      stateFile: this.persist.info(),
      events: { clients: this.eventClients.length, seq: this.eventSeq },
      listen: this.listenResults.map(function (x) { return { host: x.host, port: x.port, ok: x.ok, error: x.error }; }),
      config: {
        minTuneGapMs: this.opt.minTuneGapMs, retuneByPlay: this.opt.retuneByPlay, keepaliveMs: this.opt.keepaliveMs,
        rtspTimeoutMs: this.opt.rtspTimeoutMs, noDataMs: this.opt.noDataMs, emptyMs: this.opt.emptyMs,
        psiTimeoutMs: this.opt.psiTimeoutMs, keyframeTimeoutMs: this.opt.keyframeTimeoutMs, stallTeardownMs: this.opt.stallTeardownMs,
        readerWaitMs: this.opt.readerWaitMs, readerGoneMs: this.opt.readerGoneMs, pageSilentMs: this.opt.pageSilentMs,
        idleExitMs: this.opt.idleExitMs, rcvbuf: this.opt.rcvbuf, psi: this.opt.psi, latm: this.opt.latm, text: this.opt.text, fill: this.opt.fill,
        tablesIdleMs: this.opt.tablesIdleMs
      },
      internalErrors: this.internalErrors,
      cpuMs: Math.round(this._cpu()),
      memory: (function () { try { const m = process.memoryUsage(); return { rss: m.rss, heapUsed: m.heapUsed, external: m.external }; } catch (e) { return null; } }())
    };
  }

  // GET /timing: the pipeline's timing since the tune and the arrival ring of
  // the main audio PID (E3 measurements).
  timingObject() {
    const s = this.session;
    const p = s ? s.pipeline : null;
    if (!p) return { ok: true, tuneId: null, timing: null, audio: null };
    return { ok: true, tuneId: s.tune.id, now: Date.now(), timing: p.timing(false), audio: p.audioRing() };
  }

  describe(cb) { describeBox(this.connectTo, this.box, this.log.bind(this), cb); }

  // Ends the session (TEARDOWN), the listeners and the event streams, then
  // calls opts.onQuit(reason). Never process.exit(): on the TV the service
  // shares its process with others.
  shutdown(reason, cb) {
    const self = this;
    if (this.shuttingDown) { if (cb) this.stop('shutdown', function () { cb(); }); return; }
    this.shuttingDown = true;
    this.log('shutdown: ' + reason);
    this.ready = true;
    this.stop('shutdown: ' + reason, function () {
      if (self.slowTimer) { clearInterval(self.slowTimer); self.slowTimer = null; }
      self._stopChecks();
      const cl = self.eventClients.slice();
      for (let i = 0; i < cl.length; i++) httpapi.eventEnd(self, cl[i]);
      for (let j = 0; j < self.servers.length; j++) { try { self.servers[j].close(); } catch (e) { /* ignore */ } }
      if (self.opt.onQuit) { try { self.opt.onQuit(reason); } catch (e) { self.log('onQuit failed: ' + errText(e)); } }
      if (cb) cb();
    });
  }
}

function createService(opts) { return new Service(opts); }

module.exports = { createService, Service, VERSION, DEFAULT_PORT, MIN_TUNE_GAP_MS, DEFAULTS, tuneError };
