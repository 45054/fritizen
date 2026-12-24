// SPDX-License-Identifier: GPL-3.0-or-later
//
// Finds the box in the home network without scanning it: one SSDP question
// (M-SEARCH) for SAT>IP servers, sent to the multicast address every UPnP
// device listens on. A FRITZ!Box with DVB-C answers it with where its SAT>IP
// description is (docs/fritzbox.md, "Finding the box"). The question goes out
// twice (UDP may lose one on Wi-Fi); the answers come back as unicast UDP to
// the socket that asked, so no multicast group is joined.
//
// An answer counts when all of this holds:
//   - a "HTTP/1.1 200" answer whose ST is the SAT>IP server type;
//   - its Server header names AVM or FRITZ! (other SAT>IP servers have no
//     channel lists the app could read);
//   - the address is an IPv4 literal of a private range, taken from the
//     Location header, and it is the address the answer came from. (A device
//     in the home network can still claim to be a box; it cannot point the
//     app at a host elsewhere.)
'use strict';

const dgram = require('dgram');
const { isPrivateIpv4 } = require('./target.js');
const { errText } = require('./util.js');

const SSDP = { host: '239.255.255.250', port: 1900 };
const ST = 'urn:ses-com:device:SatIPServer:1';
const DEFAULT_WAIT_MS = 1500;
const REPEAT_MS = 350;
const SETTLE_MS = 300;   // after the first box: that long for a second one, then the search ends
const MAX_ANSWER = 2048;
const MAX_FOUND = 8;

function question() {
  // MX 1: answers are spread over at most one second
  return Buffer.from(['M-SEARCH * HTTP/1.1', 'HOST: ' + SSDP.host + ':' + SSDP.port, 'MAN: "ssdp:discover"', 'MX: 1', 'ST: ' + ST, '', ''].join('\r\n'), 'latin1');
}

// The header lines of an SSDP answer: { status, headers } (names lower-case)
// or null when it is not an HTTP answer.
function parseAnswer(buf) {
  if (!buf || buf.length > MAX_ANSWER) return null;
  const lines = buf.toString('latin1').split(/\r?\n/);
  const m = /^HTTP\/1\.[01] ([0-9]{3})( |$)/.exec(lines[0] || '');
  if (!m) return null;
  const headers = {};
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].indexOf(':');
    if (c <= 0) continue;
    const k = lines[i].slice(0, c).trim().toLowerCase();
    if (headers[k] === undefined) headers[k] = lines[i].slice(c + 1).trim();
  }
  return { status: +m[1], headers: headers };
}

// "FRITZ!Box 6690 Cable UPnP/1.0 AVM FRITZ!Box 6690 Cable 267.08.51" -> "FRITZ!Box 6690 Cable"
function nameOf(server) {
  const s = String(server || '').replace(/[^\x20-\x7e]/g, '').replace(/\s+UPnP\/.*$/i, '').trim();
  return s.slice(0, 40);
}

// from: the address the answer came from. sameHost false: a test answers from
// loopback in the name of a box address.
// Returns { host, name } or { refused: why }.
function checkAnswer(buf, from, sameHost) {
  const a = parseAnswer(buf);
  if (!a) return { refused: 'not an HTTP answer' };
  if (a.status !== 200) return { refused: 'status ' + a.status };
  if (String(a.headers.st || '').toLowerCase() !== ST.toLowerCase()) return { refused: 'another search target' };
  const server = String(a.headers.server || '');
  if (!/AVM|FRITZ!/i.test(server)) return { refused: 'not a FRITZ! device' };
  const m = /^http:\/\/([0-9.]{7,15})(?::[0-9]{1,5})?\//.exec(String(a.headers.location || ''));
  if (!m) return { refused: 'no Location with an IPv4 address' };
  if (!isPrivateIpv4(m[1])) return { refused: 'address not in a private range' };
  if (sameHost && m[1] !== from) return { refused: 'Location names another host than the sender' };
  return { host: m[1], name: nameOf(server) };
}

// The search ends 300 ms after the first box answered (time for a second one),
// else after waitMs.
// opts: { waitMs (300..5000, default 1500), target: { host, port } (tests: where
// the question goes instead of the multicast address; answers then need not
// come from the address they name), log }.
// cb({ ok: true, found: [{ host, name }], ms, sent, answers, refused }) or
// cb({ ok: false, error }). Never throws; calls cb once.
function findBoxes(opts, cb) {
  const o = opts || {};
  const waitMs = Math.max(300, Math.min(5000, (o.waitMs | 0) || DEFAULT_WAIT_MS));
  const target = o.target || SSDP;
  const sameHost = !o.target;
  const log = o.log || function () {};
  const t0 = Date.now();
  const found = [];
  let answers = 0, refused = 0, sent = 0, done = false, sock = null, timers = [];

  function finish(err) {
    if (done) return;
    done = true;
    for (let i = 0; i < timers.length; i++) clearTimeout(timers[i]);
    timers = [];
    if (sock) { try { sock.close(); } catch (e) { /* closed */ } }
    // not a single question left the TV: an error; no answer to a sent one: nobody is there
    if (err && !sent) { cb({ ok: false, error: errText(err), ms: Date.now() - t0 }); return; }
    found.sort(function (a, b) { return a.host < b.host ? -1 : a.host > b.host ? 1 : 0; });
    cb({ ok: true, found: found, ms: Date.now() - t0, sent: sent, answers: answers, refused: refused });
  }

  function ask() {
    if (done) return;
    const q = question();
    try {
      sock.send(q, 0, q.length, target.port, target.host, function (e) {
        if (e) { log('find: send failed: ' + errText(e)); if (!sent) finish(e); return; }
        sent += 1;
      });
    } catch (e) { log('find: send failed: ' + errText(e)); if (!sent) finish(e); }
  }

  try {
    sock = dgram.createSocket('udp4');
  } catch (e) { finish(e); return; }
  sock.on('error', function (e) { log('find: socket error: ' + errText(e)); finish(e); });
  sock.on('message', function (msg, rinfo) {
    if (done) return;
    answers += 1;
    const r = checkAnswer(msg, rinfo.address, sameHost);
    if (r.refused) { refused += 1; if (refused <= 3) log('find: answer from ' + rinfo.address + ' not taken: ' + r.refused); return; }
    for (let i = 0; i < found.length; i++) if (found[i].host === r.host) return;
    if (found.length < MAX_FOUND) found.push(r);
    if (found.length === 1) timers.push(setTimeout(function () { finish(null); }, SETTLE_MS));
  });
  sock.bind(0, function () {
    if (done) return;
    ask();
    timers.push(setTimeout(ask, REPEAT_MS));
    timers.push(setTimeout(function () { finish(null); }, waitMs));
  });
}

module.exports = { findBoxes, parseAnswer, checkAnswer, nameOf, question, ST, SSDP, DEFAULT_WAIT_MS };
