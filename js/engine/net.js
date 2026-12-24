// SPDX-License-Identifier: GPL-3.0-or-later
// FTV.net: the HTTP helpers of the real engine (page and worker). Classic script, ES2017,
// also loadable in Node (tests inject fetch).
//
//   FTV.net.request(o)    -> Promise<{ ok, status, json, text, bytes, error, ms, via }>, never rejects
//   FTV.net.openStream(o) -> { abort(), via, info }   endless response read incrementally
//   FTV.net.lines(onLine) -> function (text)          splits NDJSON text into lines
//   FTV.net.loadBytes(url, env) -> Promise<ArrayBuffer>  packaged files (file:// status 0 is ok)
//
// `env` (optional on every call): { fetch, XMLHttpRequest, setTimeout, clearTimeout,
// AbortController, TextDecoder } - the globals by default.
//
// Control requests use XMLHttpRequest where it exists: the spikes S2-S4 used it from the
// app's file:// page on the TV (GET to the service, POST text/plain to the PC). Endless
// responses use fetch with a stream reader (service-interface.md section 9) and fall back to
// XMLHttpRequest with onprogress when the response has no readable body.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var G = typeof globalThis !== 'undefined' ? globalThis : root;

  function g(env, name) {
    if (env && env[name] !== undefined) return env[name];
    return G[name];
  }
  function errText(e) {
    if (e === undefined || e === null) return String(e);
    if (typeof e === 'string') return e;
    var s = (e.name || 'Error') + ': ' + (e.message !== undefined ? e.message : String(e));
    if (e.code !== undefined && e.code !== 0 && typeof e.code !== 'string') s += ' (code ' + e.code + ')';
    return s.slice(0, 400);
  }
  function nowMs() { return Date.now(); }

  function parseJson(text) {
    if (typeof text !== 'string' || !text) return null;
    try { return JSON.parse(text); } catch (e) { return null; }
  }

  // o: { method ('GET'), url, body (string or null; sent as text/plain), timeoutMs (8000),
  //      responseType: 'text' | 'arraybuffer', prefer: 'xhr' | 'fetch', keepalive, env }
  function request(o) {
    var env = o.env || null;
    var Xhr = g(env, 'XMLHttpRequest');
    var useXhr = typeof Xhr === 'function' && o.prefer !== 'fetch';
    if (!useXhr && typeof g(env, 'fetch') !== 'function') {
      return Promise.resolve({ ok: false, status: 0, json: null, text: null, bytes: null, error: 'neither XMLHttpRequest nor fetch', ms: 0, via: 'none' });
    }
    return useXhr ? xhrRequest(o, Xhr) : fetchRequest(o);
  }

  function xhrRequest(o, Xhr) {
    return new Promise(function (resolve) {
      var t0 = nowMs();
      var x = new Xhr();
      var done = false;
      function finish(r) {
        if (done) return;
        done = true;
        r.ms = nowMs() - t0;
        r.via = 'xhr';
        resolve(r);
      }
      try {
        x.open(o.method || 'GET', o.url, true);
        x.timeout = o.timeoutMs || 8000;
        if (o.responseType === 'arraybuffer') x.responseType = 'arraybuffer';
        x.onload = function () {
          var status = x.status;
          if (o.responseType === 'arraybuffer') {
            finish({ ok: (status >= 200 && status < 300) || (status === 0 && !!x.response), status: status, json: null, text: null, bytes: x.response || null, error: null });
            return;
          }
          var text = x.responseText;
          finish({ ok: status >= 200 && status < 300, status: status, json: parseJson(text), text: text, bytes: null, error: null });
        };
        x.onerror = function () { finish({ ok: false, status: x.status || 0, json: null, text: null, bytes: null, error: 'XHR error (status ' + x.status + ')' }); };
        x.ontimeout = function () { finish({ ok: false, status: 0, json: null, text: null, bytes: null, error: 'timeout after ' + (o.timeoutMs || 8000) + ' ms' }); };
        if (o.body !== undefined && o.body !== null) {
          x.setRequestHeader('Content-Type', 'text/plain');
          x.send(o.body);
        } else x.send();
      } catch (e) {
        finish({ ok: false, status: 0, json: null, text: null, bytes: null, error: errText(e) });
      }
    });
  }

  function fetchRequest(o) {
    var env = o.env || null;
    var fetchFn = g(env, 'fetch');
    var setT = g(env, 'setTimeout');
    var clearT = g(env, 'clearTimeout');
    var Ctl = g(env, 'AbortController');
    var t0 = nowMs();
    var ctl = typeof Ctl === 'function' ? new Ctl() : null;
    var timedOut = false;
    var timeoutMs = o.timeoutMs || 8000;
    var timer = setT(function () { timedOut = true; if (ctl) ctl.abort(); }, timeoutMs);
    var init = { method: o.method || 'GET', cache: 'no-store' };
    if (ctl) init.signal = ctl.signal;
    if (o.keepalive) init.keepalive = true;
    if (o.body !== undefined && o.body !== null) {
      init.body = o.body;
      init.headers = { 'Content-Type': 'text/plain' };
    }
    var status = 0;
    var p;
    try { p = fetchFn(o.url, init); } catch (e) { p = Promise.reject(e); }
    return p.then(function (res) {
      status = res.status;
      return o.responseType === 'arraybuffer' ? res.arrayBuffer() : res.text();
    }).then(function (body) {
      clearT(timer);
      var ok = status >= 200 && status < 300;
      if (o.responseType === 'arraybuffer') return { ok: ok, status: status, json: null, text: null, bytes: body, error: null, ms: nowMs() - t0, via: 'fetch' };
      return { ok: ok, status: status, json: parseJson(body), text: body, bytes: null, error: null, ms: nowMs() - t0, via: 'fetch' };
    }, function (e) {
      clearT(timer);
      return { ok: false, status: status, json: null, text: null, bytes: null, error: timedOut ? 'timeout after ' + timeoutMs + ' ms' : errText(e), ms: nowMs() - t0, via: 'fetch' };
    });
  }

  // An endless response, read as it arrives.
  // o: { url, mode: 'text' | 'bytes', onData(chunk), onEnd(reason), onOpen(status),
  //      prefer: 'fetch' | 'xhr', xhrRecycleBytes (8 MiB: the XHR is ended and onEnd('recycle')
  //      called, because responseText grows without bound), env }
  // onEnd is called once, with 'ended', 'aborted', 'recycle', 'http <status>' or 'error: ...'.
  function openStream(o) {
    var env = o.env || null;
    var h = { via: null, info: { status: null, bytes: 0, chunks: 0, firstAt: null, openedAt: nowMs(), fallback: null }, aborted: false };
    var ended = false;
    var abortFn = null;
    function end(reason) {
      if (ended) return;
      ended = true;
      try { o.onEnd(reason); } catch (e) { /* the caller's problem */ }
    }
    function data(chunk, n) {
      if (ended) return;
      h.info.bytes += n;
      h.info.chunks += 1;
      if (h.info.firstAt === null) h.info.firstAt = nowMs();
      o.onData(chunk);
    }
    h.abort = function () {
      if (h.aborted) return;
      h.aborted = true;
      if (abortFn) { try { abortFn(); } catch (e) { /* ignore */ } }
      end('aborted');
    };

    function viaXhr() {
      var Xhr = g(env, 'XMLHttpRequest');
      if (typeof Xhr !== 'function') { end('error: no XMLHttpRequest for the fallback'); return; }
      h.via = 'xhr';
      var x = new Xhr();
      var seen = 0;
      var limit = o.xhrRecycleBytes || 8 * 1024 * 1024;
      abortFn = function () { x.abort(); };
      function pull() {
        var text = x.responseText || '';
        if (text.length <= seen) return;
        var part = text.slice(seen);
        seen = text.length;
        if (o.mode === 'bytes') {
          var b = new Uint8Array(part.length);
          for (var i = 0; i < part.length; i++) b[i] = part.charCodeAt(i) & 0xff;
          data(b, b.length);
        } else data(part, part.length);
        if (seen > limit && !ended) { abortFn = null; try { x.abort(); } catch (e) { /* ignore */ } end('recycle'); }
      }
      try {
        x.open('GET', o.url, true);
        if (o.mode === 'bytes' && x.overrideMimeType) x.overrideMimeType('text/plain; charset=x-user-defined');
        x.onreadystatechange = function () {
          if (x.readyState === 2 && h.info.status === null) {
            h.info.status = x.status;
            if (o.onOpen) { try { o.onOpen(x.status); } catch (e) { /* ignore */ } }
          }
        };
        x.onprogress = pull;
        x.onload = function () { pull(); end(x.status >= 200 && x.status < 300 ? 'ended' : 'http ' + x.status); };
        x.onerror = function () { end('error: XHR error (status ' + x.status + ')'); };
        x.onabort = function () { end('aborted'); };
        x.send();
      } catch (e) { end('error: ' + errText(e)); }
    }

    function viaFetch() {
      var fetchFn = g(env, 'fetch');
      var Ctl = g(env, 'AbortController');
      var Dec = g(env, 'TextDecoder');
      h.via = 'fetch';
      var ctl = typeof Ctl === 'function' ? new Ctl() : null;
      abortFn = function () { if (ctl) ctl.abort(); };
      var init = { cache: 'no-store' };
      if (ctl) init.signal = ctl.signal;
      var p;
      try { p = fetchFn(o.url, init); } catch (e) { p = Promise.reject(e); }
      p.then(function (res) {
        h.info.status = res.status;
        if (o.onOpen) { try { o.onOpen(res.status); } catch (e) { /* ignore */ } }
        if (!(res.status >= 200 && res.status < 300)) {
          try { if (res.body && res.body.cancel) res.body.cancel(); } catch (e) { /* ignore */ }
          end('http ' + res.status);
          return null;
        }
        if (!res.body || typeof res.body.getReader !== 'function') {
          if (ctl) ctl.abort();
          h.info.fallback = 'fetch response has no readable body';
          if (o.prefer !== 'fetch-only') { viaXhr(); return null; }
          end('error: no readable body');
          return null;
        }
        var reader = res.body.getReader();
        var dec = o.mode === 'text' && typeof Dec === 'function' ? new Dec() : null;
        abortFn = function () { try { reader.cancel(); } catch (e) { /* ignore */ } if (ctl) ctl.abort(); };
        // Each read stands alone: a read that returned the promise of the next one would keep
        // every promise of the stream alive until its end, and a stream lasts for hours.
        function pump() {
          reader.read().then(function (r) {
            if (ended) return;
            if (r.done) { end('ended'); return; }
            var v = r.value;
            if (o.mode === 'text') data(dec ? dec.decode(v, { stream: true }) : String.fromCharCode.apply(null, v), v.length);
            else data(v, v.length);
            pump();
          }).catch(fail);
        }
        pump();
        return null;
      }).catch(fail);
      function fail(e) {
        if (h.aborted) { end('aborted'); return; }
        end('error: ' + errText(e));
      }
    }

    if (o.prefer === 'xhr' || typeof g(env, 'fetch') !== 'function') viaXhr();
    else viaFetch();
    return h;
  }

  // Splits text into lines; calls onLine(line) for every non-empty line.
  // A line longer than MAX_LINE is not one of the service's: it is dropped up to its end.
  var MAX_LINE = 256 * 1024;
  function lines(onLine) {
    var buf = '', skip = false;
    return function (text) {
      buf += text;
      var i;
      while ((i = buf.indexOf('\n')) >= 0) {
        var line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (skip) { skip = false; continue; }
        if (line) onLine(line);
      }
      if (buf.length > MAX_LINE) { buf = ''; skip = true; }
    };
  }

  // An IPv4 address of a home network, as the relay service takes one for the box
  // (service/lib/target.js): 10.x, 172.16-31.x, 192.168.x, 169.254.x, written in plain decimals.
  // The interface's store tests what is entered by the same rule (js/state.js, homeIpv4).
  function isHomeIpv4(text) {
    var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(text));
    if (!m) return false;
    var n = [+m[1], +m[2], +m[3], +m[4]];
    for (var i = 0; i < 4; i++) if (n[i] > 255 || String(n[i]) !== m[i + 1]) return false;
    return n[0] === 10 || (n[0] === 172 && n[1] >= 16 && n[1] <= 31) || (n[0] === 192 && n[1] === 168) || (n[0] === 169 && n[1] === 254);
  }

  // Bytes of a packaged file. XMLHttpRequest works for file:// URLs in Tizen apps and in
  // workers (status 0); fetch is the fallback.
  function loadBytes(url, env) {
    return request({ url: url, responseType: 'arraybuffer', timeoutMs: 20000, env: env }).then(function (r) {
      if (!r.ok || !r.bytes) throw new Error('LOAD_FAILED ' + url + ': ' + (r.error || 'HTTP ' + r.status));
      return r.bytes;
    });
  }

  FTV.net = { request: request, openStream: openStream, lines: lines, loadBytes: loadBytes, errText: errText, isHomeIpv4: isHomeIpv4 };

  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.net;
})(typeof self !== 'undefined' ? self : this);
