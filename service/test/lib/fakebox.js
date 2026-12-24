// SPDX-License-Identifier: GPL-3.0-or-later
//
// A fake FRITZ!Box SAT>IP server for testing the relay service on the PC
// without tuning the real box. It answers OPTIONS, DESCRIBE, SETUP, PLAY and
// TEARDOWN the way the real box was recorded (docs/fritzbox.md §2, §4):
// Session "<n>;timeout=60", com.ses.streamID, RTP payload
// type 33 with timestamp 0 and 7 TS packets per packet, RTCP APP "SES1" every
// 200 ms on client_port+1, 454 for an unknown session, and no answer at all
// to GET_PARAMETER. Every request is logged; tests read the log.
//
// Added for the service tests: sources per freq= (a TS buffer, or 'empty':
// only 12-byte RTP packets and lock 0, 'silent': PLAY 200 and nothing,
// 'busy': SETUP 503), deterministic packet loss, pauses (packets held back and
// then sent in a burst, like the Wi-Fi link), stalls, a box that stops
// answering, a forgotten session (box restart), and the session timeout.
'use strict';

const net = require('net');
const dgram = require('dgram');

const TS = 188;
const UNIT = 7 * TS;

// Sends data (whole TS packets) in UNIT-sized pieces at bps, looping.
class Pacer {
  constructor(data, bps, send) {
    this.data = data;
    this.bps = bps;
    this.send = send;
    this.off = 0;
    this.sent = 0;
    this.timer = null;
    this.holdUntil = 0;
  }
  start() {
    const self = this;
    this.t0 = Date.now();
    this.timer = setInterval(function () { self.tick(); }, 5);
    this.tick();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  tick() {
    const now = Date.now();
    if (now < this.holdUntil) return;
    const due = (now - this.t0) * this.bps / 8000;
    while (this.sent + UNIT <= due && this.timer) {
      let end = this.off + UNIT;
      if (end > this.data.length) end = this.data.length - ((this.data.length - this.off) % TS);
      const piece = this.data.subarray(this.off, end);
      this.off = end >= this.data.length ? 0 : end;
      this.sent += piece.length || UNIT;
      if (piece.length) this.send(piece);
    }
  }
}

class FakeBox {
  // opts: { sources: { <freq>: { data, bps } | 'empty' | 'silent' | 'busy', default: ... },
  //   drop(n): true to lose the n-th RTP packet of a session, sessionTimeoutMs (60000),
  //   setupDelayMs, nextSession, host }
  constructor(opts) {
    this.opts = opts || {};
    this.host = this.opts.host || '127.0.0.1';
    this.port = 0;
    this.sources = this.opts.sources || {};
    this.sessions = new Map();
    this.nextSession = this.opts.nextSession || 500;
    this.nextStream = 1;
    this.requests = [];
    this.socks = new Set();
    this.mute = {};               // method -> true: no answer (the connection stays open)
    this.udp = dgram.createSocket('udp4');
    this.server = net.createServer((sock) => this.onConn(sock));
  }

  start() {
    return new Promise((resolve) => {
      this.udp.bind(0, '127.0.0.1', () => this.server.listen(0, this.host, () => {
        this.port = this.server.address().port;
        resolve(this);
      }));
    });
  }

  close() {
    for (const s of this.sessions.values()) this.stopStream(s);
    this.server.close();
    for (const sock of this.socks) sock.destroy();
    try { this.udp.close(); } catch (e) { /* closed */ }
    return new Promise((resolve) => setImmediate(resolve));
  }

  // Requests by method (or all).
  log(method) { return method ? this.requests.filter((r) => r.method === method) : this.requests.slice(); }

  // Box restart: every session is gone (keep-alive then gets 454).
  forgetSessions() { for (const s of this.sessions.values()) this.stopStream(s); this.sessions.clear(); }

  // The box stops answering (all methods) or only some.
  stopAnswering(methods) { for (const m of methods || ['OPTIONS', 'DESCRIBE', 'SETUP', 'PLAY', 'TEARDOWN']) this.mute[m] = true; }

  // A Wi-Fi pause: nothing for ms, then the held-back packets in a burst.
  pause(ms) { for (const s of this.sessions.values()) if (s.pacer) s.pacer.holdUntil = Date.now() + ms; }

  // No RTP until resume() (packets of that time are not sent at all).
  stall() { for (const s of this.sessions.values()) s.stalled = true; }
  resume() {
    for (const s of this.sessions.values()) {
      s.stalled = false;
      if (s.pacer) { s.pacer.t0 = Date.now(); s.pacer.sent = 0; }
    }
  }

  openSessions() { return Array.from(this.sessions.keys()); }

  onConn(sock) {
    let buf = '';
    this.socks.add(sock);
    sock.on('close', () => this.socks.delete(sock));
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      let end;
      while ((end = buf.indexOf('\r\n\r\n')) >= 0) {
        const head = buf.slice(0, end);
        buf = buf.slice(end + 4);
        this.onRequest(sock, head);
      }
    });
    sock.on('error', () => {});
  }

  onRequest(sock, head) {
    const lines = head.split('\r\n');
    const first = lines[0].split(' ');
    const method = first[0];
    const uri = first[1];
    const h = {};
    for (const l of lines.slice(1)) {
      const c = l.indexOf(':');
      if (c > 0) h[l.slice(0, c).trim().toLowerCase()] = l.slice(c + 1).trim();
    }
    this.requests.push({ t: Date.now(), method, uri, session: h.session || null, transport: h.transport || null, cseq: h.cseq, ua: h['user-agent'] || null });
    if (this.mute[method]) return;
    const reply = (code, reason, extra, body) => {
      let out = 'RTSP/1.0 ' + code + ' ' + reason + '\r\nCSeq: ' + h.cseq + '\r\n';
      for (const k of Object.keys(extra || {})) out += k + ': ' + extra[k] + '\r\n';
      if (body) out += 'Content-Type: application/sdp\r\nContent-Length: ' + Buffer.byteLength(body) + '\r\n';
      sock.write(out + '\r\n' + (body || ''));
    };
    const sess = h.session ? this.sessions.get(h.session.split(';')[0]) : null;
    switch (method) {
      case 'OPTIONS':
        if (h.session && !sess) { reply(454, 'Session Not Found'); break; }
        if (sess) sess.lastRequest = Date.now();
        reply(200, 'OK', Object.assign({ Public: 'OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN' }, h.session ? { Session: h.session } : {}));
        break;
      case 'DESCRIBE': {
        let sdp = 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=SatIPServer:1 0,0,4\r\nt=0 0\r\n';
        for (const s of this.sessions.values()) {
          sdp += 'm=video 0 RTP/AVP 33\r\nc=IN IP4 0.0.0.0\r\na=control:stream=' + s.streamId + '\r\n' +
            'a=fmtp:33 ver=1.2;src=1;tuner=1,155,1,14,' + s.freq + '.00,8,dvbc,256qam,6900000,,,,0;pids=' + s.pids + '\r\n' +
            'a=' + (s.pacer ? 'sendonly' : 'inactive') + '\r\n';
        }
        reply(200, 'OK', {}, sdp);
        break;
      }
      case 'SETUP': {
        const m = /client_port=(\d+)-(\d+)/.exec(h.transport || '');
        if (!m) { reply(461, 'Unsupported Transport'); break; }
        const fq = /[?&]freq=(\d+)/.exec(uri || '');
        const pq = /[?&]pids=([0-9,]+)/.exec(uri || '');
        const src = (fq && this.sources[fq[1]]) || this.sources.default || 'silent';
        if (src === 'busy') { reply(503, 'Service Unavailable'); break; }
        const id = String(this.nextSession++);
        const s = {
          src, id, freq: fq ? fq[1] : '0', pids: pq ? pq[1] : '', streamId: this.nextStream++,
          ip: sock.remoteAddress.replace(/^::ffff:/, ''), rtpPort: +m[1], rtcpPort: +m[2], seq: (+id * 7) & 0xffff, n: 0,
          pacer: null, rtcpTimer: null, emptyTimer: null, lastRequest: Date.now(), stalled: false
        };
        this.sessions.set(id, s);
        const answer = () => reply(200, 'OK', {
          Session: id + ';timeout=60',
          Transport: 'RTP/AVP;unicast;destination=' + s.ip + ';client_port=' + m[1] + '-' + m[2],
          'com.ses.streamID': String(s.streamId)
        });
        if (this.opts.setupDelayMs) setTimeout(answer, this.opts.setupDelayMs); else answer();
        break;
      }
      case 'PLAY': {
        if (!sess) { reply(454, 'Session Not Found'); break; }
        sess.lastRequest = Date.now();
        const q = (uri || '').indexOf('?') >= 0 ? uri.slice(uri.indexOf('?')) : '';
        const fq = /[?&]freq=(\d+)/.exec(q);
        if (fq) {
          this.stopStream(sess);
          sess.src = this.sources[fq[1]] || this.sources.default || 'silent';
          sess.freq = fq[1];
          sess.retunes = (sess.retunes || 0) + 1;
        }
        reply(200, 'OK', { Session: sess.id, 'RTP-Info': 'url=rtsp://127.0.0.1/stream=' + sess.streamId });
        this.startStream(sess);
        break;
      }
      case 'TEARDOWN':
        if (!sess) { reply(454, 'Session Not Found'); break; }
        this.stopStream(sess);
        this.sessions.delete(sess.id);
        reply(200, 'OK', { Session: sess.id });
        break;
      case 'GET_PARAMETER':
        // The real box never answers and wedges the connection (docs/fritzbox.md §4).
        break;
      default:
        reply(501, 'Not Implemented');
    }
  }

  _rtp(s, payload) {
    const hdr = Buffer.alloc(12);
    hdr[0] = 0x80;
    hdr[1] = 33;
    hdr.writeUInt16BE(s.seq, 2);
    hdr.writeUInt32BE(0, 4);
    hdr.writeUInt32BE(0x1234abcd, 8);
    s.seq = (s.seq + 1) & 0xffff;
    s.n += 1;
    if (this.opts.drop && this.opts.drop(s.n)) { s.dropped = (s.dropped || 0) + 1; return; }   // lost on the way
    this.udp.send(payload ? Buffer.concat([hdr, payload]) : hdr, s.rtpPort, s.ip);
  }

  startStream(s) {
    if (s.pacer || s.emptyTimer || s.rtcpTimer) return;
    const src = s.src;
    const lock = typeof src === 'object';
    if (lock) {
      // The data loops; continuity counters are rewritten so the loop point
      // is seamless, as the box's stream is (opts.keepCc: leave them).
      const cc = new Uint8Array(8192).fill(0xff);
      s.pacer = new Pacer(src.data, src.bps, (piece) => {
        if (s.stalled) return;
        if (!this.opts.keepCc) {
          piece = Buffer.from(piece);
          for (let o = 0; o + TS <= piece.length; o += TS) {
            if (!(piece[o + 3] & 0x10)) continue;
            const pid = ((piece[o + 1] & 0x1f) << 8) | piece[o + 2];
            const c = cc[pid] === 0xff ? piece[o + 3] & 15 : (cc[pid] + 1) & 15;
            cc[pid] = c;
            piece[o + 3] = (piece[o + 3] & 0xf0) | c;
          }
        }
        this._rtp(s, piece);
      });
      s.pacer.start();
    } else if (src === 'empty') {
      s.emptyTimer = setInterval(() => this._rtp(s, null), 20);
    }
    if (src === 'silent') return;
    s.rtcpTimer = setInterval(() => {
      const text = 'ver=1.2;src=1;tuner=1,' + (lock ? '196,1,15,' : '0,0,0,') + s.freq + '.00,8,dvbc,256qam,6900000,,,,0;pids=' + s.pids;
      const tl = Buffer.byteLength(text);
      const len = 16 + tl + ((4 - (tl % 4)) % 4);
      const b = Buffer.alloc(len);
      b[0] = 0x80; b[1] = 204; b.writeUInt16BE(len / 4 - 1, 2); b.writeUInt32BE(0x1234abcd, 4);
      b.write('SES1', 8, 'latin1'); b.writeUInt16BE(0, 12); b.writeUInt16BE(tl, 14); b.write(text, 16, 'latin1');
      this.udp.send(b, s.rtcpPort, s.ip);
      // Session timeout of the real box: 60 s without a request with the Session header.
      if (Date.now() - s.lastRequest > (this.opts.sessionTimeoutMs || 60000)) {
        this.stopStream(s);
        this.sessions.delete(s.id);
        this.requests.push({ t: Date.now(), method: '(timeout)', session: s.id });
      }
    }, 200);
  }

  stopStream(s) {
    if (s.pacer) s.pacer.stop();
    if (s.rtcpTimer) clearInterval(s.rtcpTimer);
    if (s.emptyTimer) clearInterval(s.emptyTimer);
    s.pacer = null;
    s.rtcpTimer = null;
    s.emptyTimer = null;
  }
}

module.exports = { FakeBox, Pacer };
