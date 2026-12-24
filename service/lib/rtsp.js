// SPDX-License-Identifier: GPL-3.0-or-later
//
// RTSP client for the FRITZ!Box SAT>IP server.
//
// One TCP connection, one request at a time (later requests queue). A
// connection that misses an answer is destroyed and never reused: the box
// wedges a connection after a request it does not answer (GET_PARAMETER,
// docs/fritzbox.md §4), so nothing more may be sent on it. Never send GET_PARAMETER.
'use strict';

const net = require('net');
const { errText, round1, mono } = require('./util.js');

const USER_AGENT = 'Fritizen-relay/1.0';
const MAX_RESPONSE = 64 * 1024;

class RtspConn {
  constructor(host, port, log) {
    this.host = host;
    this.port = port;
    this.log = log || function () {};
    this.sock = null;
    this.buf = '';
    this.cseq = 0;
    this.pending = null;   // { method, t0, cb, timer }
    this.queue = [];
    this.closed = false;
    this.connected = false;
  }

  // cb(err, connectMs). err.kind: 'connect' (refused, unreachable, timeout).
  connect(timeoutMs, cb) {
    const self = this;
    let done = false;
    const t0 = mono();
    function finish(err) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err && !err.kind) err.kind = 'connect';
      cb(err, round1(mono() - t0));
    }
    const timer = setTimeout(function () {
      const e = new Error('connect timeout after ' + timeoutMs + ' ms');
      e.kind = 'connect';
      finish(e);
      self.destroy();
    }, timeoutMs);
    let s;
    try {
      s = net.connect({ host: this.host, port: this.port, family: 4 });
    } catch (e) {
      finish(e);
      return;
    }
    this.sock = s;
    s.setNoDelay(true);
    s.on('connect', function () { self.connected = true; finish(null); });
    s.on('data', function (d) { self._data(d); });
    s.on('error', function (e) {
      self.log('rtsp ' + self.host + ':' + self.port + ' socket error ' + errText(e));
      finish(e);
      self._fail(e);
    });
    s.on('close', function () {
      self.closed = true;
      self.connected = false;
      const e = new Error('connection closed by peer');
      e.kind = 'closed';
      self._fail(e);
    });
  }

  usable() { return !!this.sock && this.connected && !this.closed; }

  destroy() {
    this.closed = true;
    this.connected = false;
    if (this.sock) { try { this.sock.destroy(); } catch (e) { /* ignore */ } }
    const e = new Error('connection destroyed');
    e.kind = 'closed';
    this._fail(e);
  }

  _fail(err) {
    const p = this.pending;
    this.pending = null;
    if (p) { clearTimeout(p.timer); p.cb(err); }
    const q = this.queue;
    this.queue = [];
    for (let i = 0; i < q.length; i++) q[i].cb(err);
  }

  // cb(err, { code, reason, headers: { lowercase: value }, body, rttMs }).
  // err.kind: 'timeout' (no answer in time; the connection is destroyed),
  // 'closed', or a socket error.
  request(method, uri, headers, timeoutMs, cb) {
    const item = { method: method, uri: uri, headers: headers || {}, timeoutMs: timeoutMs || 3000, cb: cb };
    if (this.closed || !this.sock) {
      const e = new Error('not connected');
      e.kind = 'closed';
      cb(e);
      return;
    }
    if (this.pending) { this.queue.push(item); return; }
    this._send(item);
  }

  _send(item) {
    const self = this;
    const keys = Object.keys(item.headers);
    // A line break or a space in the URI, or a line break in a header value, would be a
    // second request to the box (values read from the session file, statefile.js).
    let bad = /[\r\n\s]/.test(String(item.uri)) || /[^A-Z_]/.test(String(item.method));
    for (let i = 0; i < keys.length; i++) if (/[\r\n]/.test(keys[i] + String(item.headers[keys[i]]))) bad = true;
    if (bad) {
      this.log('rtsp: ' + String(item.method).slice(0, 20) + ' not sent: a line break in the request');
      const e = new Error(String(item.method).slice(0, 20) + ' not sent: a line break in the request');
      e.kind = 'request';
      setImmediate(function () {
        try { item.cb(e); } catch (x) { /* the caller's business */ }
        if (!self.pending && self.queue.length && !self.closed) self._send(self.queue.shift());
      });
      return;
    }
    this.cseq += 1;
    const lines = [item.method + ' ' + item.uri + ' RTSP/1.0', 'CSeq: ' + this.cseq, 'User-Agent: ' + USER_AGENT];
    for (let i = 0; i < keys.length; i++) lines.push(keys[i] + ': ' + item.headers[keys[i]]);
    const raw = lines.join('\r\n') + '\r\n\r\n';
    const p = { method: item.method, t0: mono(), cb: item.cb, timer: null };
    p.timer = setTimeout(function () {
      if (self.pending !== p) return;
      self.pending = null;
      const e = new Error(item.method + ' response timeout after ' + item.timeoutMs + ' ms');
      e.kind = 'timeout';
      p.cb(e);
      self.destroy();
    }, item.timeoutMs);
    this.pending = p;
    this.log('rtsp >>> ' + item.method + ' ' + item.uri + (item.headers.Session ? ' (Session ' + item.headers.Session + ')' : ''));
    try {
      this.sock.write(raw);
    } catch (e) {
      if (this.pending === p) {
        this.pending = null;
        clearTimeout(p.timer);
        p.cb(e);
      }
    }
  }

  _data(d) {
    this.buf += d.toString('latin1');
    if (this.buf.length > MAX_RESPONSE) {
      this.log('rtsp: response larger than ' + MAX_RESPONSE + ' bytes, connection dropped');
      this.destroy();
      return;
    }
    for (;;) {
      if (this.closed) return;
      const end = this.buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const head = this.buf.slice(0, end);
      const lines = head.split('\r\n');
      const headers = {};
      for (let i = 1; i < lines.length; i++) {
        const c = lines[i].indexOf(':');
        if (c > 0) headers[lines[i].slice(0, c).trim().toLowerCase()] = lines[i].slice(c + 1).trim();
      }
      // digits only: a negative length would leave the buffer as it is and this loop endless
      const cl = headers['content-length'];
      if (cl !== undefined && !/^[0-9]{1,6}$/.test(cl)) {
        this.log('rtsp: response with a bad Content-Length, connection dropped');
        this.destroy();
        return;
      }
      const len = cl === undefined ? 0 : parseInt(cl, 10);
      if (this.buf.length < end + 4 + len) return;
      const body = this.buf.slice(end + 4, end + 4 + len);
      this.buf = this.buf.slice(end + 4 + len);
      const st = /^RTSP\/\d\.\d\s+(\d{3})\s*(.*)$/.exec(lines[0]);
      const resp = {
        code: st ? parseInt(st[1], 10) : 0,
        reason: (st ? st[2] : lines[0]).replace(/[^\x20-\x7e]/g, '?').slice(0, 80),
        headers: headers,
        body: body,
        rttMs: null
      };
      const p = this.pending;
      this.pending = null;
      if (p) {
        clearTimeout(p.timer);
        resp.rttMs = round1(mono() - p.t0);
        this.log('rtsp <<< ' + resp.code + ' ' + resp.reason + ' (' + p.method + ', ' + resp.rttMs + ' ms)');
        p.cb(null, resp);
      } else {
        this.log('rtsp <<< unexpected response ' + resp.code);
      }
      if (!this.pending && this.queue.length && !this.closed) this._send(this.queue.shift());
    }
  }
}

// "Session: 179;timeout=60" -> { id: '179', timeoutS: 60 }
function parseSessionHeader(v) {
  const parts = String(v || '').split(';');
  const out = { id: parts[0].trim() || null, timeoutS: null };
  for (let i = 1; i < parts.length; i++) {
    const kv = parts[i].trim().split('=');
    if (kv[0].toLowerCase() === 'timeout') out.timeoutS = parseInt(kv[1], 10) || null;
  }
  return out;
}

// SDP of a sessionless DESCRIBE: one entry per stream the box serves.
function parseSdpStreams(sdp) {
  const out = [];
  let cur = null;
  const lines = String(sdp).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (l.indexOf('m=') === 0) { cur = { control: null, tuner: null, pids: null, mode: null }; out.push(cur); }
    else if (!cur) continue;
    else if (l.indexOf('a=control:') === 0) cur.control = l.slice(10);
    else if (l.indexOf('a=fmtp:33 ') === 0) {
      const parts = l.slice(10).split(';');
      for (let j = 0; j < parts.length; j++) {
        if (parts[j].indexOf('tuner=') === 0) cur.tuner = parts[j].slice(6);
        else if (parts[j].indexOf('pids=') === 0) cur.pids = parts[j].slice(5).slice(0, 160);
      }
    } else if (/^a=(sendonly|inactive|recvonly|sendrecv)$/.test(l)) cur.mode = l.slice(2);
  }
  return out;
}

// Sessionless DESCRIBE rtsp://<box>:<port>/: the streams the box serves now,
// with frontend and signal. Tunes nothing. target: where TCP goes (tests may
// point it at a fake box); box: the address used in the request line.
function describeBox(target, box, log, cb) {
  const c = new RtspConn(target.host, target.port, log);
  c.connect(2000, function (err) {
    if (err) { cb({ ok: false, error: errText(err) }); return; }
    c.request('DESCRIBE', 'rtsp://' + box.host + ':' + box.port + '/', { Accept: 'application/sdp' }, 3000, function (e2, r) {
      c.destroy();
      if (e2) { cb({ ok: false, error: errText(e2) }); return; }
      cb({ ok: true, code: r.code, streams: parseSdpStreams(r.body) });
    });
  });
}

module.exports = { RtspConn, parseSessionHeader, parseSdpStreams, describeBox, USER_AGENT };
