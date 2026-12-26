// SPDX-License-Identifier: GPL-3.0-or-later
//
// HTTP interface of the relay service, exactly as docs/service-interface.md
// describes it: control requests (ping, status, facts, tune, stop, quit, box,
// find, describe, log), one event stream (newline-delimited JSON over a chunked
// response) and the four transport streams (/av.ts, /tables.ts, /text.ts, /subs.ts).
'use strict';

const crypto = require('crypto');
const { errText } = require('./util.js');

const MAX_BODY = 16 * 1024;
const BODY_TIMEOUT_MS = 10000;
const MAX_EVENT_BACKLOG = 1024 * 1024;

// The answer may be read by the origin that asked, and only if it is an allowed one
// (originOk below); a request without Origin gets no such header.
function cors(res) {
  const o = res.ftvOrigin;
  if (o !== undefined) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '600');
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  cors(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function sendError(res, status, code, detail, extra) {
  const o = { ok: false, error: { code: code, detail: detail } };
  const k = Object.keys(extra || {});
  for (let i = 0; i < k.length; i++) o[k[i]] = extra[k[i]];
  sendJson(res, status, o);
}

// A service result ({ ok, status?, ... }) as an HTTP answer.
function sendResult(res, r) {
  const status = r.ok ? 200 : (r.status || 500);
  const o = {};
  const k = Object.keys(r);
  for (let i = 0; i < k.length; i++) if (k[i] !== 'status') o[k[i]] = r[k[i]];
  sendJson(res, status, o);
}

function plainAddr(a) { return String(a || '').replace(/^::ffff:/, ''); }

function isLoopback(a) { return /^127\./.test(a) || a === '::1'; }

// Loopback listeners only see this host. Listeners on another address accept
// only requests from this host too, unless allowRemote (PC tool).
function remoteOk(svc, req, listener) {
  if (isLoopback(listener.host)) return true;
  if (svc.opt.allowRemote) return true;
  const s = req.socket;
  const r = plainAddr(s && s.remoteAddress);
  return isLoopback(r) || r === plainAddr(s && s.localAddress);
}

// Requests from a web page carry Origin. The app's page is file:// (Chromium
// sends "null" or "file://"); AVPlay and the PC tool send none. Other origins
// (a web site in the TV's browser) are refused.
function originOk(svc, req) {
  const o = req.headers.origin;
  if (o === undefined) return true;
  const allow = svc.opt.allowOrigins || [];
  return allow.indexOf('*') >= 0 || allow.indexOf(String(o)) >= 0;
}

// The name in Host must be this host's. A web page that reached the service through a DNS
// name of its own (DNS rebinding) is same-origin for its browser and sends no Origin; its
// Host header gives it away. Not checked for the PC tool's open listeners (allowRemote).
function hostOk(svc, req, listener) {
  if (svc.opt.allowRemote) return true;
  const h = req.headers.host;
  if (h === undefined) return true;
  const name = String(h).toLowerCase().replace(/:\d{1,5}$/, '');
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name === String(listener.host).toLowerCase();
}

// The key of the page (option `key`, docs/service-interface.md "Who may ask"): with
// 'claim' the first request that carries a key sets it and every later request must carry
// the same one; with a string that string is the key; with null there is none.
const KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
function sameKey(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function keyOk(svc, q) {
  if (!svc.opt.key) return true;
  const k = q.get('k');
  if (k === null || !KEY_RE.test(k)) return false;
  if (svc.key === null) {
    if (svc.opt.key !== 'claim') svc.key = String(svc.opt.key);
    else { svc.key = k; svc.log('key: taken from the first request that carried one'); }
  }
  return sameKey(k, svc.key);
}

function readBody(req, cb) {
  let size = 0;
  const chunks = [];
  let done = false;
  // a body that never ends would hold its connection for good
  const timer = setTimeout(function () {
    if (done) return;
    done = true;
    cb(new Error('body not complete after ' + BODY_TIMEOUT_MS + ' ms'));
    req.destroy();
  }, BODY_TIMEOUT_MS);
  req.on('data', function (d) {
    if (done) return;
    size += d.length;
    if (size > MAX_BODY) { done = true; clearTimeout(timer); cb(new Error('body larger than ' + MAX_BODY + ' bytes')); req.destroy(); return; }
    chunks.push(d);
  });
  req.on('end', function () {
    if (done) return;
    done = true;
    clearTimeout(timer);
    const text = Buffer.concat(chunks).toString('utf8').trim();
    if (!text) { cb(null, {}); return; }
    let obj;
    try { obj = JSON.parse(text); } catch (e) { cb(new Error('body is not JSON: ' + errText(e))); return; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { cb(new Error('body must be a JSON object')); return; }
    cb(null, obj);
  });
  req.on('error', function (e) { if (!done) { done = true; clearTimeout(timer); cb(e); } });
}

function handle(svc, req, res, listener) {
  try {
    if (!remoteOk(svc, req, listener)) { sendError(res, 403, 'FORBIDDEN', 'requests from other hosts are not accepted'); return; }
    if (!hostOk(svc, req, listener)) {
      svc.refused('a request with Host ' + String(req.headers.host).replace(/[^\x21-\x7e]/g, '?').slice(0, 80));
      sendError(res, 403, 'FORBIDDEN_HOST', 'this service is asked by its address only');
      return;
    }
    if (!originOk(svc, req)) {
      svc.refused('a request with Origin ' + String(req.headers.origin).replace(/[^\x21-\x7e]/g, '?').slice(0, 80));
      sendError(res, 403, 'FORBIDDEN_ORIGIN', 'origin ' + String(req.headers.origin).replace(/[^\x21-\x7e]/g, '?').slice(0, 80) + ' is not allowed');
      return;
    }
    if (req.headers.origin !== undefined) res.ftvOrigin = String(req.headers.origin);
    if (req.method === 'OPTIONS') { cors(res); res.writeHead(204); res.end(); return; }
    let u;
    try { u = new URL(req.url, 'http://127.0.0.1'); } catch (e) { sendError(res, 400, 'BAD_REQUEST', 'bad URL'); return; }
    const path = u.pathname;
    const q = u.searchParams;
    if (!keyOk(svc, q)) {
      svc.refused('a request without the page\'s key (' + req.method + ' ' + path.slice(0, 40) + ')');
      sendError(res, 403, 'FORBIDDEN_KEY', 'the key of the page is missing or not the one this service was started with');
      return;
    }
    const get = req.method === 'GET' || req.method === 'HEAD';
    const post = req.method === 'POST';
    switch (path) {
      case '/ping':
        if (!get) break;
        svc.heard();
        sendJson(res, 200, { ok: true, service: 'fritizen-relay', version: svc.version,
          startedAt: svc.startedAt, now: Date.now(), phase: svc.phase, tuneId: svc.current ? svc.current.id : null, box: svc.box.host });
        return;
      case '/status':
        if (!get) break;
        svc.heard();
        sendJson(res, 200, svc.status());
        return;
      case '/facts':
        if (!get) break;
        svc.heard();
        sendJson(res, 200, { ok: true, tuneId: svc.current ? svc.current.id : null, facts: svc.facts });
        return;
      case '/log':
        if (!get) break;
        svc.heard();
        sendJson(res, 200, { ok: true, lines: svc.logRing.lines.slice(-300) });
        return;
      case '/timing':
        if (!get) break;
        svc.heard();
        sendJson(res, 200, svc.timingObject());
        return;
      case '/describe':
        if (!get) break;
        svc.heard();
        svc.describe(function (r) { sendJson(res, r.ok ? 200 : 502, r.ok ? r : { ok: false, error: { code: 'BOX_UNREACHABLE', detail: r.error } }); });
        return;
      case '/events':
        if (!get) break;
        events(svc, req, res);
        return;
      case '/av.ts':
        if (!get) break;
        stream(svc, req, res, 'av', q);
        return;
      case '/tables.ts':
        if (!get) break;
        stream(svc, req, res, 'tables', q);
        return;
      case '/text.ts':
        if (!get) break;
        stream(svc, req, res, 'teletext', q);
        return;
      case '/subs.ts':
        if (!get) break;
        stream(svc, req, res, 'subtitles', q);
        return;
      case '/tune':
        if (!post) break;
        svc.heard();
        readBody(req, function (err, body) {
          if (err) { sendError(res, 400, 'BAD_REQUEST', errText(err)); return; }
          if (typeof body.url !== 'string') { sendError(res, 400, 'BAD_REQUEST', 'url (string) missing'); return; }
          if (body.mode !== undefined && body.mode !== 'av' && body.mode !== 'tables') { sendError(res, 400, 'BAD_REQUEST', 'mode must be "av" or "tables"'); return; }
          if (body.psi !== undefined && typeof body.psi !== 'string') { sendError(res, 400, 'BAD_REQUEST', 'psi must be a string'); return; }
          if (body.latm !== undefined && typeof body.latm !== 'string') { sendError(res, 400, 'BAD_REQUEST', 'latm must be a string'); return; }
          if (body.text !== undefined && typeof body.text !== 'string') { sendError(res, 400, 'BAD_REQUEST', 'text must be a string'); return; }
          if (body.fill !== undefined && typeof body.fill !== 'string') { sendError(res, 400, 'BAD_REQUEST', 'fill must be a string'); return; }
          if (body.reuse !== undefined && body.reuse !== 'only') { sendError(res, 400, 'BAD_REQUEST', 'reuse must be "only"'); return; }
          svc.tune({ url: body.url, mode: body.mode, force: body.force === true, psi: body.psi, latm: body.latm, text: body.text, fill: body.fill, reuse: body.reuse },
            function (r) { sendResult(res, r); });
        });
        return;
      case '/stop':
        if (!post) break;
        svc.heard();
        readBody(req, function (err, body) {
          if (err) { sendError(res, 400, 'BAD_REQUEST', errText(err)); return; }
          svc.stop(typeof body.reason === 'string' ? 'page: ' + body.reason : 'page: stop', function (r) { sendResult(res, r); });
        });
        return;
      case '/box':
        if (!post) break;
        svc.heard();
        readBody(req, function (err, body) {
          if (err) { sendError(res, 400, 'BAD_REQUEST', errText(err)); return; }
          if (typeof body.box !== 'string') { sendError(res, 400, 'BAD_REQUEST', 'box (string) missing'); return; }
          svc.setBox(body.box, function (r) { sendResult(res, r); });
        });
        return;
      case '/find':
        if (!post) break;
        svc.heard();
        readBody(req, function (err) {
          if (err) { sendError(res, 400, 'BAD_REQUEST', errText(err)); return; }
          svc.find(function (r) { sendResult(res, r); });
        });
        return;
      case '/reset':
        if (!post) break;
        svc.heard();
        readBody(req, function (err) {
          if (err) { sendError(res, 400, 'BAD_REQUEST', errText(err)); return; }
          svc.reset(function (r) { sendResult(res, r); });
        });
        return;
      case '/quit':
        if (!post) break;
        svc.heard();
        readBody(req, function (err, body) {
          const reason = !err && typeof body.reason === 'string' ? body.reason.slice(0, 80) : 'quit request';
          sendJson(res, 200, { ok: true });
          setTimeout(function () { svc.shutdown('page: ' + reason); }, 20);
        });
        return;
      default:
        sendError(res, 404, 'NOT_FOUND', 'no such endpoint: ' + path.slice(0, 80));
        return;
    }
    sendError(res, 405, 'METHOD_NOT_ALLOWED', req.method + ' is not allowed on ' + path);
  } catch (e) {
    svc._internalError('http ' + String(req.url).split('?')[0].slice(0, 80), e);
    try { sendError(res, 500, 'INTERNAL', errText(e)); } catch (x) { /* ignore */ }
  }
}

// A response that waits behind another one on the same connection (a pipelined request)
// has no socket yet: what is written to it is kept in memory without a limit, and its
// 'close' does not come. Browsers and the player do not do that; such a connection is ended.
function queuedBehind(req, res) {
  if (res.socket || res.connection) return false;
  try { req.socket.destroy(); } catch (e) { /* gone */ }
  return true;
}

function events(svc, req, res) {
  if (req.method === 'HEAD') { cors(res); res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(); return; }
  if (queuedBehind(req, res)) return;
  if (svc.eventClients.length >= svc.opt.maxEventClients) {
    sendError(res, 429, 'TOO_MANY_READERS', 'at most ' + svc.opt.maxEventClients + ' event streams');
    return;
  }
  cors(res);
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  if (req.socket && req.socket.setNoDelay) req.socket.setNoDelay(true);
  const c = { res: res, connectedAt: Date.now(), ended: false };
  svc.eventClients.push(c);
  res.on('close', function () { eventEnd(svc, c); });
  const s = svc.session;
  const hello = {
    type: 'hello', seq: svc.eventSeq, t: Date.now(), service: 'fritizen-relay', version: svc.version,
    startedAt: svc.startedAt, box: svc.box.host, state: svc.stateObject(), facts: svc.facts,
    radioText: svc.radioText, signal: s ? svc.signalObject(s) : null, lastError: svc.lastError
  };
  eventWrite(svc, c, JSON.stringify(hello) + '\n');
}

function eventWrite(svc, c, line) {
  if (c.ended) return;
  try { c.res.write(line); } catch (e) { eventEnd(svc, c); return; }
  const sock = c.res.socket;
  if (sock && typeof sock.writableLength === 'number' && sock.writableLength > MAX_EVENT_BACKLOG) {
    svc.log('event stream dropped: ' + sock.writableLength + ' bytes not read');
    eventEnd(svc, c);
  }
}

function eventEnd(svc, c) {
  if (c.ended) return;
  c.ended = true;
  const i = svc.eventClients.indexOf(c);
  if (i >= 0) svc.eventClients.splice(i, 1);
  try { c.res.end(); } catch (e) { /* ignore */ }
}

function stream(svc, req, res, kind, q) {
  const s = svc.session;
  const asked = q.get('tune');
  const cur = svc.current;
  if (asked !== null && (!cur || String(cur.id) !== asked)) {
    sendError(res, 410, 'GONE', 'tune ' + String(asked).slice(0, 12) + ' is not the current tune (' + (cur ? cur.id : 'none') + ')');
    return;
  }
  if (!s || !svc._isCurrent(s)) {
    sendError(res, 404, 'NO_SESSION', svc.want ? 'a tune is in progress; ask again when it is answered' : 'nothing is tuned');
    return;
  }
  const out = s[kind];   // 'av', 'tables', 'teletext', 'subtitles'
  if (!out) { sendError(res, 404, 'NO_SESSION', 'the current tune is tables-only: no ' + (kind === 'av' ? 'AV' : kind) + ' stream'); return; }
  if (kind === 'teletext' || kind === 'subtitles') {
    const p = s.pipeline;
    if (!p || !p.pmt) { sendError(res, 409, 'NOT_YET', 'the streams of the channel are not known yet; ask again in phase waitKeyframe or playing'); return; }
    if (!(kind === 'teletext' ? p.ttxPids : p.subPids).length) { sendError(res, 404, 'NO_TEXT', 'the channel has no ' + (kind === 'teletext' ? 'teletext' : 'DVB subtitles')); return; }
  }
  if (out.readers.length >= svc.opt.maxReaders) { sendError(res, 429, 'TOO_MANY_READERS', 'at most ' + svc.opt.maxReaders + ' readers'); return; }
  cors(res);
  res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Cache-Control': 'no-store', 'X-Fritizen-Tune': String(s.tune.id) });
  if (req.method === 'HEAD') { res.end(); return; }
  if (queuedBehind(req, res)) return;
  if (req.socket && req.socket.setNoDelay) req.socket.setNoDelay(true);
  const r = out.addReader(res, { ua: String(req.headers['user-agent'] || '').slice(0, 80), range: req.headers.range || null });
  svc.log(kind + ' reader ' + r.id + ' (' + (r.info.ua || '-') + ')' + (r.from < 0 ? ', waits for the first start point' : ''));
}

module.exports = { handle, eventWrite, eventEnd, sendJson };
