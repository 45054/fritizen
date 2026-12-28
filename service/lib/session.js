// SPDX-License-Identifier: GPL-3.0-or-later
//
// One box session: UDP sockets, SETUP + PLAY, keep-alive, TEARDOWN, and the
// RTP/RTCP receive path.
//
// Sequence as measured (docs/fritzbox.md §2, §4): SETUP <m3u URL> with client_port=p-p+1, PLAY
// rtsp://box:554/stream=<id>, OPTIONS with the Session header as keep-alive,
// TEARDOWN on every way out (on a new TCP connection if the old one is gone;
// a session survives its connection). Response timeouts are at least 2 s.
'use strict';

const { RtspConn, parseSessionHeader } = require('./rtsp.js');
const { bindUdpPair, rtcpAppText, parseSes1 } = require('./rtp.js');
const { Pipeline } = require('./pipeline.js');
const { StreamOut } = require('./output.js');
const { fillBytes } = require('./fill.js');
const { errText, round1, mono } = require('./util.js');

function tuneError(code, detail) { return { code: code, detail: String(detail).slice(0, 300) }; }

function newRtpStats() {
  return {
    packets: 0, bytes: 0, payloadPackets: 0, payloadBytes: 0, empty: 0, bad: 0, badPt: 0, foreign: 0,
    duplicates: 0, reordered: 0, lost: 0, lossEvents: 0, burst1: 0, burst2to5: 0, burst6plus: 0,
    ssrc: null, ssrcChanges: 0, lastSeq: -1, firstAt: 0, lastAt: 0, lastPayloadAt: 0,
    maxGapMs: 0, gaps100: 0, gaps200: 0, gaps500: 0, gaps1000: 0, pauses: []
  };
}

class BoxSession {
  // svc: the Service (options, box address, persistence, log); tune: { id,
  // target, mode, requestAt, monoAt, t }.
  constructor(svc, tune) {
    this.svc = svc;
    this.tune = tune;
    this.state = 'new';           // opening, open, closing, closed
    this.sessionId = null;
    this.streamId = null;
    this.timeoutS = null;
    this.transport = null;
    this.conn = null;
    this.pair = null;
    this.clientPort = null;
    this.rcvbuf = null;
    this.rtp = newRtpStats();
    this.rtcp = { packets: 0, signal: null, firstLockAt: 0, text: null };
    this.keep = { timer: null, sent: 0, ok: 0, failed: 0, last: null };
    this.pipeline = null;
    this.av = null;
    this.tables = null;
    this.teletext = null;
    this.subtitles = null;
    this.playAt = 0;
    this.openAt = 0;
    this.teardownResult = null;
    this.retunes = 0;
  }

  mark(k) {
    if (this.tune.t[k] === undefined) this.tune.t[k] = round1(mono() - this.tune.monoAt);
  }

  log(line) { this.svc.log('[' + this.tune.id + '] ' + line); }

  _outputs(tune) {
    const svc = this.svc;
    const o = svc.opt;
    const log = svc.log.bind(svc);
    const self = this;
    this.av = tune.mode === 'av'
      ? new StreamOut({ name: 'av', flushMs: o.flushMs, maxBytes: o.avRingBytes, startPolicy: 'mark', maxBacklog: o.maxBacklog, log: log,
        fill: fillBytes(tune.fill), onFirstByte: function () { self.mark('firstServed'); } })
      : null;
    this.tables = new StreamOut({ name: 'tables', flushMs: o.flushMs, maxBytes: o.tablesRingBytes, startPolicy: 'all', maxBacklog: o.maxBacklog, log: log });
    this.teletext = tune.mode === 'av'
      ? new StreamOut({ name: 'teletext', flushMs: o.textFlushMs, startPolicy: 'live', maxBacklog: o.maxBacklog, log: log })
      : null;
    this.subtitles = tune.mode === 'av'
      ? new StreamOut({ name: 'subtitles', flushMs: o.textFlushMs, startPolicy: 'live', maxBacklog: o.maxBacklog, log: log })
      : null;
  }

  _pipeline(tune, guardMs) {
    const self = this;
    this.pipeline = new Pipeline({
      mode: tune.mode,
      urlPids: tune.target.pids,
      av: this.av,
      tables: this.tables,
      teletext: this.teletext,
      subtitles: this.subtitles,
      guardMs: guardMs || 0,
      psi: tune.psi,
      latm: tune.latm,
      text: tune.text,
      keepHead: fillBytes(tune.fill) > 0,
      log: function (l) { self.log(l); },
      onPhase: function (p, why) {
        if (p === 'playing') self.mark('start');
        else if (p === 'waitKeyframe') self.mark('pmt');
        self.svc._sessionPhase(self, p, why);
      },
      onFacts: function (f) { self.svc._sessionFacts(self, f); }
    });
  }

  // cb(err) with err = { code, detail } (engine-interface error codes) or null.
  open(cb) {
    const self = this;
    const svc = this.svc;
    const t = this.tune.target;
    let done = false;
    function finish(err) {
      if (done) return;
      done = true;
      if (err) self.log('tune failed: ' + err.code + ' ' + err.detail);
      cb(err);
    }
    this.state = 'opening';
    this._outputs(this.tune);
    this._pipeline(this.tune, 0);
    bindUdpPair(svc.opt.rcvbuf, function (err, pair) {
      if (err) { finish(tuneError('BOX_UNREACHABLE', 'udp bind: ' + errText(err))); return; }
      self.mark('udpBound');
      self.pair = pair;
      self.clientPort = pair.port;
      self.rcvbuf = pair.rcvbuf;
      // Only datagrams from the box count (the sockets listen on all addresses).
      const from = svc.connectTo.host;
      pair.rtp.on('message', function (msg, rinfo) {
        if (rinfo.address !== from) { self.rtp.foreign += 1; return; }
        try { self._onRtp(msg); } catch (e) { self.svc._internalError('rtp', e); }
      });
      pair.rtcp.on('message', function (msg, rinfo) {
        if (rinfo.address !== from) { self.rtp.foreign += 1; return; }
        try { self._onRtcp(msg); } catch (e) { self.svc._internalError('rtcp', e); }
      });
      pair.rtp.on('error', function (e) { self.log('rtp socket error ' + errText(e)); });
      pair.rtcp.on('error', function (e) { self.log('rtcp socket error ' + errText(e)); });
      if (self.state !== 'opening') { finish(tuneError('SUPERSEDED', 'stopped before SETUP')); return; }
      const ct = svc.connectTo;
      const c = new RtspConn(ct.host, ct.port, svc.log.bind(svc));
      self.conn = c;
      c.connect(svc.opt.connectTimeoutMs, function (e2) {
        if (e2) { finish(tuneError('BOX_UNREACHABLE', 'RTSP connect ' + ct.host + ':' + ct.port + ': ' + errText(e2))); return; }
        self.mark('tcpConnected');
        if (self.state !== 'opening') { finish(tuneError('SUPERSEDED', 'stopped before SETUP')); return; }
        svc._tuneSent();
        self.mark('setupSent');
        c.request('SETUP', t.url, { Transport: 'RTP/AVP;unicast;client_port=' + pair.port + '-' + (pair.port + 1) },
          svc.opt.rtspTimeoutMs, function (e3, r) {
            if (e3) { finish(tuneError('BOX_UNREACHABLE', 'SETUP: ' + errText(e3))); return; }
            self.mark('setupDone');
            if (r.code === 503) { finish(tuneError('TUNERS_BUSY', 'SETUP 503 ' + r.reason)); return; }
            if (r.code !== 200) { finish(tuneError('NO_DATA', 'SETUP ' + r.code + ' ' + r.reason)); return; }
            const sess = parseSessionHeader(r.headers.session);
            const sid = sess.id && /^[0-9A-Za-z]{1,32}$/.test(sess.id) ? sess.id : null;
            const stream = (r.headers['com.ses.streamid'] || '').trim();
            self.timeoutS = sess.timeoutS;
            self.transport = r.headers.transport || null;
            if (!sid || !/^[0-9]{1,6}$/.test(stream)) {
              finish(tuneError('BOX_UNREACHABLE', 'SETUP answer without a usable Session or com.ses.streamID'));
              return;
            }
            self.sessionId = sid;
            self.streamId = stream;
            svc.persist.add({ host: t.host, port: t.port, session: sid, streamId: stream });
            if (self.state !== 'opening' || svc.want) { finish(tuneError('SUPERSEDED', 'a newer request came during SETUP')); return; }
            svc._tuneSent();
            self.mark('playSent');
            c.request('PLAY', 'rtsp://' + t.host + ':' + t.port + '/stream=' + self.streamId,
              { Session: self.sessionId, Range: 'npt=0.000-' }, svc.opt.rtspTimeoutMs, function (e4, r2) {
                if (e4) { finish(tuneError('BOX_UNREACHABLE', 'PLAY: ' + errText(e4))); return; }
                self.mark('playDone');
                if (r2.code === 503) { finish(tuneError('TUNERS_BUSY', 'PLAY 503 ' + r2.reason)); return; }
                if (r2.code !== 200) { finish(tuneError('NO_DATA', 'PLAY ' + r2.code + ' ' + r2.reason)); return; }
                self.state = 'open';
                self.playAt = Date.now();
                self.openAt = self.playAt;
                svc.persist.touch(self.sessionId, t.host);
                self._startKeepalive();
                self.log('tuned: session ' + self.sessionId + ' stream ' + self.streamId + ', client_port ' + self.clientPort +
                  ', rcvbuf ' + (self.rcvbuf && self.rcvbuf.granted));
                finish(null);
              });
          });
      });
    });
  }

  // Hot path, once per RTP datagram (normally 1328 bytes = 12 + 7 x 188).
  _onRtp(msg) {
    if (this.state === 'closed') return;
    const st = this.rtp;
    const t = Date.now();
    st.packets += 1;
    st.bytes += msg.length;
    if (st.lastAt) {
      const gap = t - st.lastAt;
      if (gap >= 100) {
        st.gaps100 += 1;
        if (gap >= 200) st.gaps200 += 1;
        if (gap >= 500) st.gaps500 += 1;
        if (gap >= 1000) st.gaps1000 += 1;
        if (st.pauses.length >= 20) st.pauses.shift();
        st.pauses.push({ at: t - this.playAt, ms: gap });
      }
      if (gap > st.maxGapMs) st.maxGapMs = gap;
    } else {
      st.firstAt = t;
      this.mark('firstRtp');
    }
    st.lastAt = t;
    const len = msg.length;
    if (len < 12 || (msg[0] & 0xc0) !== 0x80) { st.bad += 1; return; }
    if ((msg[1] & 0x7f) !== 33) { st.badPt += 1; return; }
    let start = 12 + 4 * (msg[0] & 0x0f);
    if (msg[0] & 0x10) {
      if (len < start + 4) { st.bad += 1; return; }
      start += 4 + 4 * ((msg[start + 2] << 8) | msg[start + 3]);
    }
    let end = len;
    if (msg[0] & 0x20) end -= msg[len - 1];
    if (end < start) { st.bad += 1; return; }
    const ssrc = msg.readUInt32BE(8);
    if (st.ssrc === null) st.ssrc = ssrc;
    else if (ssrc !== st.ssrc) { st.ssrcChanges += 1; st.ssrc = ssrc; st.lastSeq = -1; }
    const seq = (msg[2] << 8) | msg[3];
    if (st.lastSeq >= 0) {
      const d = (seq - st.lastSeq) & 0xffff;
      if (d === 0) { st.duplicates += 1; return; }
      if (d >= 0x8000) { st.reordered += 1; return; }   // late: its place in the stream is gone
      if (d > 1) {
        const lost = d - 1;
        st.lost += lost;
        st.lossEvents += 1;
        if (lost === 1) st.burst1 += 1;
        else if (lost <= 5) st.burst2to5 += 1;
        else st.burst6plus += 1;
      }
    }
    st.lastSeq = seq;
    if (end === start) { st.empty += 1; return; }
    st.payloadPackets += 1;
    st.payloadBytes += end - start;
    if (!st.lastPayloadAt) this.mark('firstPayload');
    st.lastPayloadAt = t;
    if (this.pipeline) this.pipeline.feed(msg, start, end - ((end - start) % 188));
  }

  _onRtcp(msg) {
    this.rtcp.packets += 1;
    const text = rtcpAppText(msg);
    if (!text) return;
    const s = parseSes1(text);
    if (!s) return;
    s.at = Date.now();
    this.rtcp.signal = s;
    this.rtcp.text = text.slice(0, 200);
    if (s.lock && !this.rtcp.firstLockAt) this.rtcp.firstLockAt = s.at;
  }

  _startKeepalive() {
    const self = this;
    this.keep.timer = setInterval(function () { self._keepalive(); }, this.svc.opt.keepaliveMs);
  }

  _keepalive() {
    const self = this;
    if (this.state !== 'open') return;
    const t = this.tune.target;
    this.keep.sent += 1;
    this._onSession('OPTIONS', 'rtsp://' + t.host + ':' + t.port + '/', this.svc.opt.rtspTimeoutMs, function (err, r) {
      self.keep.last = { at: Date.now(), result: err ? errText(err) : r.code };
      if (!err && r.code === 200) {
        self.keep.ok += 1;
        self.svc.persist.touch(self.sessionId, t.host);
        return;
      }
      self.keep.failed += 1;
      self.log('keep-alive failed: ' + self.keep.last.result);
      if (!err && r.code === 454) self.svc._sessionLost(self, 'keep-alive OPTIONS answered 454: the box no longer knows the session');
    });
  }

  // A request with the Session header, on the session's connection if it is
  // still usable, otherwise on a new one.
  _onSession(method, uri, timeoutMs, cb) {
    const self = this;
    const svc = this.svc;
    function onNew() {
      const ct = svc.connectTo;
      const c = new RtspConn(ct.host, ct.port, svc.log.bind(svc));
      if (self.conn && self.conn !== c) self.conn.destroy();
      self.conn = c;
      c.connect(Math.min(svc.opt.connectTimeoutMs, 2000), function (err) {
        if (err) { cb(err); return; }
        c.request(method, uri, { Session: self.sessionId }, timeoutMs, cb);
      });
    }
    if (this.conn && this.conn.usable()) {
      this.conn.request(method, uri, { Session: this.sessionId }, timeoutMs, function (err, r) {
        if (err && method === 'TEARDOWN') {
          self.log('TEARDOWN on the open connection failed (' + errText(err) + '), once more on a new one');
          onNew();
          return;
        }
        cb(err, r);
      });
    } else onNew();
  }

  // Channel change on the open session by PLAY with the new query (off by
  // default: docs/fritzbox.md §5, the box restart of 2026-12-18). Readers of the old
  // channel are ended, nothing is kept until 40 ms after the answer and the
  // next PAT (packets of the old multiplex can come for about 25 ms).
  retune(tune, cb) {
    const self = this;
    const svc = this.svc;
    const old = this.tune;
    if (this.av) this.av.close('re-tune');
    if (this.tables) this.tables.close('re-tune');
    if (this.teletext) this.teletext.close('re-tune');
    if (this.subtitles) this.subtitles.close('re-tune');
    this.pipeline = null;
    this.tune = tune;
    this._outputs(tune);
    svc._tuneSent();
    this.mark('playSent');
    this.retunes += 1;
    this._onSession('PLAY', 'rtsp://' + tune.target.host + ':' + tune.target.port + '/stream=' + this.streamId + '?' + tune.target.query,
      svc.opt.rtspTimeoutMs, function (err, r) {
        if (err || r.code !== 200) {
          cb(tuneError(err ? 'BOX_UNREACHABLE' : r.code === 503 ? 'TUNERS_BUSY' : 'NO_DATA', 'PLAY re-tune: ' + (err ? errText(err) : r.code + ' ' + r.reason)));
          return;
        }
        self.mark('playDone');
        self._pipeline(tune, 40);
        self.playAt = Date.now();
        self.openAt = self.playAt;
        self.rtp.lastPayloadAt = 0;
        self.log('re-tuned by PLAY from tune ' + old.id + ' (' + r.rttMs + ' ms)');
        cb(null);
      });
  }

  // TEARDOWN (if a session id exists), sockets closed, readers ended.
  // cb({ result: 200 | <code> | '<error text>' | null, rttMs }).
  teardown(reason, cb) {
    const self = this;
    if (this.state === 'closed') { cb(this.teardownResult || { result: null, rttMs: null }); return; }
    this.state = 'closing';
    if (this.keep.timer) { clearInterval(this.keep.timer); this.keep.timer = null; }
    if (this.av) this.av.close('session ended (' + reason + ')');
    if (this.tables) this.tables.close('session ended (' + reason + ')');
    if (this.teletext) this.teletext.close('session ended (' + reason + ')');
    if (this.subtitles) this.subtitles.close('session ended (' + reason + ')');
    this.log('stop: ' + reason);
    const t = this.tune.target;
    function closeAll(res) {
      self.state = 'closed';
      self.teardownResult = res;
      if (self.pair) {
        try { self.pair.rtp.close(); } catch (e) { /* ignore */ }
        try { self.pair.rtcp.close(); } catch (e) { /* ignore */ }
      }
      if (self.conn) self.conn.destroy();
      cb(res);
    }
    if (!this.sessionId) { closeAll({ result: null, rttMs: null, reason: reason }); return; }
    const t0 = mono();
    this._onSession('TEARDOWN', 'rtsp://' + t.host + ':' + t.port + '/stream=' + this.streamId, Math.max(2000, Math.min(this.svc.opt.rtspTimeoutMs, 3000)), function (err, r) {
      const res = { result: err ? errText(err) : r.code, rttMs: r ? r.rttMs : null, ms: round1(mono() - t0), reason: reason };
      self.log('TEARDOWN -> ' + res.result);
      if (!err) self.svc.persist.remove(self.sessionId, t.host);
      closeAll(res);
    });
  }

  summary() {
    const r = this.rtp;
    const dur = r.firstAt ? ((r.lastAt || r.firstAt) - r.firstAt) / 1000 : 0;
    return {
      sessionId: this.sessionId, streamId: this.streamId, timeoutS: this.timeoutS, clientPort: this.clientPort,
      rcvbuf: this.rcvbuf, state: this.state, playAt: this.playAt || null, retunes: this.retunes,
      rtp: {
        packets: r.packets, payloadPackets: r.payloadPackets, empty: r.empty, bad: r.bad + r.badPt, foreign: r.foreign,
        lost: r.lost, lossPct: r.packets ? Math.round(10000 * r.lost / (r.packets + r.lost)) / 100 : 0,
        lossEvents: r.lossEvents, bursts: { one: r.burst1, twoToFive: r.burst2to5, sixPlus: r.burst6plus },
        duplicates: r.duplicates, reordered: r.reordered, ssrcChanges: r.ssrcChanges,
        maxGapMs: r.maxGapMs, gaps: { ge100: r.gaps100, ge200: r.gaps200, ge500: r.gaps500, ge1000: r.gaps1000 },
        pauses: r.pauses.slice(),
        mbps: dur > 0 ? Math.round(r.bytes * 8 / dur / 1e4) / 100 : null
      },
      ts: this.pipeline ? { packets: this.pipeline.tsPackets, syncErrors: this.pipeline.syncErrors, ccErrors: this.pipeline.ccErrors,
        scrambled: this.pipeline.scrambled, keyframes: this.pipeline.keyframes, startBy: this.pipeline.startBy } : null,
      rtcp: { packets: this.rtcp.packets, signal: this.rtcp.signal, firstLockMs: this.rtcp.firstLockAt && this.playAt ? this.rtcp.firstLockAt - this.playAt : null },
      keepalive: { sent: this.keep.sent, ok: this.keep.ok, failed: this.keep.failed, last: this.keep.last },
      output: { av: this.av ? this.av.info() : null, tables: this.tables ? this.tables.info() : null,
        teletext: this.teletext ? this.teletext.info() : null, subtitles: this.subtitles ? this.subtitles.info() : null },
      teardown: this.teardownResult
    };
  }
}

module.exports = { BoxSession, tuneError };
