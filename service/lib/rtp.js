// SPDX-License-Identifier: GPL-3.0-or-later
//
// UDP sockets for RTP/RTCP and the RTCP signal report. The RTP header itself is
// read inline in the session's receive path (session.js) to avoid an object per
// packet.
'use strict';

const dgram = require('dgram');
const { errText } = require('./util.js');

// Binds an even RTP port and RTP+1 for RTCP on 0.0.0.0 and asks for a large
// receive buffer on the RTP socket (Wi-Fi delivers in bursts after pauses of
// up to about 360 ms, docs/fritzbox.md §9). cb(err, { rtp, rtcp, port, rcvbuf }).
function bindUdpPair(rcvbuf, cb) {
  let tries = 0;
  function attempt() {
    tries += 1;
    if (tries > 40) { cb(new Error('no free UDP port pair after 40 tries')); return; }
    let rtp;
    try { rtp = dgram.createSocket('udp4'); } catch (e) { cb(e); return; }
    rtp.once('error', function (e) {
      try { rtp.close(); } catch (x) { /* ignore */ }
      if (tries < 3) attempt(); else cb(e);
    });
    rtp.bind(0, '0.0.0.0', function () {
      rtp.removeAllListeners('error');
      const port = rtp.address().port;
      if (port % 2 || port >= 65534) { try { rtp.close(); } catch (x) { /* ignore */ } attempt(); return; }
      const rtcp = dgram.createSocket('udp4');
      rtcp.once('error', function () {
        try { rtcp.close(); } catch (x) { /* ignore */ }
        try { rtp.close(); } catch (x) { /* ignore */ }
        attempt();
      });
      rtcp.bind(port + 1, '0.0.0.0', function () {
        rtcp.removeAllListeners('error');
        let granted = null;
        let bufErr = null;
        const requested = rcvbuf || 0;
        if (requested && typeof rtp.setRecvBufferSize === 'function') {
          try { rtp.setRecvBufferSize(requested); } catch (e) { bufErr = errText(e); }
        }
        if (typeof rtp.getRecvBufferSize === 'function') {
          try { granted = rtp.getRecvBufferSize(); } catch (e) { bufErr = bufErr || errText(e); }
        }
        cb(null, { rtp: rtp, rtcp: rtcp, port: port, tries: tries, rcvbuf: { requested: requested, granted: granted, error: bufErr } });
      });
    });
  }
  attempt();
}

// SAT>IP APP packet "SES1" in a compound RTCP packet:
// "ver=1.2;src=1;tuner=<fe>,<level>,<lock>,<quality>,<freq>,…;pids=…"
function rtcpAppText(b) {
  let off = 0;
  while (off + 4 <= b.length) {
    const pt = b[off + 1];
    const len = (b.readUInt16BE(off + 2) + 1) * 4;
    if (pt === 204 && off + 12 <= b.length && b.toString('latin1', off + 8, off + 12) === 'SES1') {
      const slen = off + 16 <= b.length ? b.readUInt16BE(off + 14) : 0;
      return b.toString('latin1', off + 16, Math.min(off + 16 + slen, off + len, b.length));
    }
    if (len <= 0) break;
    off += len;
  }
  return null;
}

// -> { frontend, levelRaw (0–255), lock, qualityRaw (0–15), freq } or null.
function parseSes1(text) {
  const m = /(?:^|;)tuner=(\d*),(\d*),(\d*),(\d*),([0-9.]*)/.exec(String(text || ''));
  if (!m) return null;
  return {
    frontend: m[1] === '' ? null : parseInt(m[1], 10),
    levelRaw: m[2] === '' ? null : parseInt(m[2], 10),
    lock: m[3] === '1',
    qualityRaw: m[4] === '' ? null : parseInt(m[4], 10),
    freq: m[5] === '' ? null : parseFloat(m[5])
  };
}

module.exports = { bindUdpPair, rtcpAppText, parseSes1 };
