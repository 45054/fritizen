// SPDX-License-Identifier: GPL-3.0-or-later
// FTV.loadCore – JavaScript glue for wasm/channel_core.wasm (built by channel_core/build.sh).
//
// Classic script (namespace FTV) for a page or a worker, and a CommonJS module for Node.
// ES2017, no DOM. The wasm module has no imports; its C interface is documented in
// channel_core/src/abi.rs and channel_core/README.md.
//
//   FTV.loadCore(bytesOrUrl) -> Promise<Core>
//
// All times are milliseconds since the Unix epoch; an omitted time means Date.now().
// Errors are thrown as Error objects with `code` (e.g. 'NO_CHANNEL_LIST') and `detail`.
(function (root) {
  'use strict';

  var FTV = root.FTV = root.FTV || {};
  var ABI_VERSION = 1;
  // bytes per cc_feed call: 348 TS packets
  var FEED_CHUNK = 188 * 348;
  var EMPTY = Object.freeze([]);
  var encoder = new TextEncoder();
  var decoder = new TextDecoder('utf-8');

  function CoreError(code, detail) {
    var error = new Error(code + (detail ? ': ' + detail : ''));
    error.name = 'CoreError';
    error.code = code;
    error.detail = detail || '';
    return error;
  }

  function now(ms) {
    return typeof ms === 'number' ? ms : Date.now();
  }

  function toBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (typeof data === 'string') return encoder.encode(data);
    throw new TypeError('expected bytes or a string');
  }

  function isNode() {
    return typeof process !== 'undefined' && process.versions != null && process.versions.node != null &&
      typeof require === 'function';
  }

  // Loads the bytes of the module: XMLHttpRequest works for file:// URLs in Tizen apps and
  // in workers; fetch is the fallback; in Node a string is a file path.
  function loadBytes(url) {
    if (isNode() && !/^[a-z]+:\/\//i.test(url)) {
      return new Promise(function (resolve, reject) {
        require('fs').readFile(url, function (error, data) {
          if (error) reject(error); else resolve(data);
        });
      });
    }
    if (typeof XMLHttpRequest !== 'undefined') {
      return new Promise(function (resolve, reject) {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', url);
        xhr.responseType = 'arraybuffer';
        xhr.onload = function () {
          // status 0: file:// URL
          if ((xhr.status === 0 || (xhr.status >= 200 && xhr.status < 300)) && xhr.response) {
            resolve(xhr.response);
          } else {
            reject(CoreError('LOAD_FAILED', url + ': HTTP ' + xhr.status));
          }
        };
        xhr.onerror = function () { reject(CoreError('LOAD_FAILED', url)); };
        xhr.send();
      });
    }
    return fetch(url).then(function (response) {
      if (!response.ok) throw CoreError('LOAD_FAILED', url + ': HTTP ' + response.status);
      return response.arrayBuffer();
    });
  }

  function Core(instance) {
    this._x = instance.exports;
    this._u8 = new Uint8Array(this._x.memory.buffer);
    this._ptr = 0;
    this._cap = 0;
    this._dead = false;
  }

  // A view of the whole memory, renewed after the memory grew.
  Core.prototype._mem = function () {
    var buffer = this._x.memory.buffer;
    if (this._u8.buffer !== buffer) this._u8 = new Uint8Array(buffer);
    return this._u8;
  };

  // Copies bytes into the reusable input buffer and returns its address.
  Core.prototype._put = function (bytes) {
    if (bytes.length > this._cap) {
      if (this._ptr) this._x.cc_free(this._ptr, this._cap);
      var cap = Math.max(bytes.length, this._cap * 2, 4096);
      var ptr = this._x.cc_alloc(cap);
      if (!ptr) {
        this._ptr = 0;
        this._cap = 0;
        throw CoreError('OUT_OF_MEMORY', String(cap));
      }
      this._ptr = ptr;
      this._cap = cap;
    }
    this._mem().set(bytes, this._ptr);
    return this._ptr;
  };

  // Calls an export; a trap leaves the module unusable.
  Core.prototype._call = function (name, args) {
    if (this._dead) throw CoreError('CORE_CRASHED', 'the module stopped after an earlier error');
    try {
      return this._x[name].apply(null, args);
    } catch (e) {
      if (e instanceof WebAssembly.RuntimeError) {
        this._dead = true;
        throw CoreError('CORE_CRASHED', e.message);
      }
      throw e;
    }
  };

  // Reads the JSON result of a call (negative length: error object).
  Core.prototype._result = function (n) {
    var len = n < 0 ? -n : n;
    var ptr = this._x.cc_out_ptr();
    var value = JSON.parse(decoder.decode(this._mem().subarray(ptr, ptr + len)));
    if (n < 0) throw CoreError(value.code, value.detail);
    return value;
  };

  Core.prototype._text = function (n) {
    var ptr = this._x.cc_out_ptr();
    return decoder.decode(this._mem().subarray(ptr, ptr + n));
  };

  // Calls `name(ptr, len, ...rest)` with `bytes` as input and returns the parsed result.
  Core.prototype._with = function (name, bytes, rest) {
    var ptr = this._put(bytes);
    return this._result(this._call(name, [ptr, bytes.length].concat(rest || [])));
  };

  // ---- lists and channels ----

  // Decodes and parses one downloaded list (bytes or text) -> [{ name, url }].
  // Throws NO_CHANNEL_LIST if it is not a playlist (e.g. the login page of the box).
  Core.prototype.parseM3u = function (data) {
    return this._with('cc_parse_m3u', toBytes(data)).channels;
  };

  // -> { base, steps: [{ list, url, on404: [{ list, url }] }], hint, connectTimeoutMs,
  //      requestTimeoutMs }. Throws INVALID_ADDRESS.
  Core.prototype.planLists = function (box, settings) {
    var s = settings || {};
    var input = JSON.stringify({ box: box || '', separate: !!s.separate, radio: s.radio !== false });
    return this._with('cc_plan_lists', encoder.encode(input));
  };

  // lists: { tv, hd, sd, radio }, each raw bytes/text of the M3U, an array of
  // { name, url }, or null/undefined if missing (404). settings: { separate, radio, numbers }.
  // -> { channels, lists: { all, hd, sd, radio }, muxes, duplicates, order? }.
  // numbers: in the order of the operator's channel numbers, once enough of them are known;
  // `order` = { applied, numbers, unread } says whether they are.
  // The channels become the current list of the core. A running session goes on with it,
  // unless its multiplex is not in the list.
  Core.prototype.buildChannels = function (lists, settings, nowMs) {
    var s = settings || {};
    var parsed = {};
    var names = ['tv', 'hd', 'sd', 'radio'];
    for (var i = 0; i < names.length; i++) {
      var value = lists ? lists[names[i]] : null;
      if (value == null) {
        parsed[names[i]] = null;
      } else if (Array.isArray(value)) {
        parsed[names[i]] = value;
      } else {
        try {
          parsed[names[i]] = this.parseM3u(value);
        } catch (e) {
          if (e.code === 'NO_CHANNEL_LIST') e.detail = names[i] + ': ' + e.detail;
          throw e;
        }
      }
    }
    var input = { lists: parsed, separate: !!s.separate, radio: s.radio !== false, numbers: !!s.numbers };
    return this._with('cc_build_channels', encoder.encode(JSON.stringify(input)), [now(nowMs)]);
  };

  // ---- SI feed ----

  // Starts reading the SI of a multiplex: a channel id or a multiplex key. -> { mux }
  Core.prototype.tune = function (target, nowMs) {
    return this._with('cc_tune', encoder.encode(String(target)), [now(nowMs)]);
  };

  // Ends the session; the multiplex counts as scanned now.
  Core.prototype.untune = function (nowMs) {
    this._result(this._call('cc_untune', [now(nowMs)]));
  };

  // Feeds 188-byte TS packets of the PIDs 0, 16, 17, 18, 20 (other PIDs are ignored).
  // Returns the changes (an empty frozen array if nothing changed):
  //   { type: 'service', channelId, onid, tsid, sid, scrambled, sdtName }
  //   { type: 'epg', channelId, status }        -> query epgFor(channelId)
  //   { type: 'mux', mux, tsid, onid, complete }
  //   { type: 'numbers', count }                -> the operator's channel numbers are new
  //   { type: 'time', utc, source, offsetMin, nextChange, nextOffsetMin }
  Core.prototype.feed = function (data, nowMs) {
    var bytes = toBytes(data);
    var t = now(nowMs);
    var pending = 0;
    for (var start = 0; start < bytes.length; start += FEED_CHUNK) {
      var chunk = bytes.subarray(start, Math.min(start + FEED_CHUNK, bytes.length));
      var ptr = this._put(chunk);
      pending = this._call('cc_feed', [ptr, chunk.length, t]);
    }
    return pending > 0 ? this.takeChanges(t) : EMPTY;
  };

  Core.prototype.takeChanges = function (nowMs) {
    return this._result(this._call('cc_changes', [now(nowMs)]));
  };

  // ---- queries ----

  // -> { channelId, status: 'none'|'pf'|'full', events: [{ id, start, end, title, desc, sub, marks? }] }
  //    marks: { subs?, ad?, surround?: true, age?: years, genre?: content descriptor byte }
  Core.prototype.epgFor = function (channelId, nowMs, max) {
    return this._with('cc_epg', encoder.encode(String(channelId)),
      [now(nowMs), typeof max === 'number' ? max : 8]);
  };

  // -> { now: Programme|null, next: Programme|null }
  Core.prototype.nowNext = function (channelId, nowMs) {
    return this._with('cc_now_next', encoder.encode(String(channelId)), [now(nowMs)]);
  };

  // -> { channelId, status, service: { onid, tsid, sid }|null, scrambled, mux, lastScan }
  Core.prototype.status = function (channelId, nowMs) {
    return this._with('cc_status', encoder.encode(String(channelId)), [now(nowMs)]);
  };

  // -> [{ key, scanUrl, fallbackUrl, channels, lastScan, urgency, tuned, complete, deadline }]
  Core.prototype.muxStatus = function (nowMs) {
    return this._result(this._call('cc_mux_status', [now(nowMs)]));
  };

  // retryAt: { '<mux key>': ms } of multiplexes that failed.
  // -> { mux, scanUrl, fallbackUrl, reason: 'missing'|'refresh', pending } or null
  Core.prototype.nextScan = function (nowMs, retryAt) {
    var input = encoder.encode(JSON.stringify({ retryAt: retryAt || {} }));
    return this._with('cc_next_scan', input, [now(nowMs)]);
  };

  // The tables of the running session (diagnostics), or null.
  Core.prototype.session = function () {
    return this._result(this._call('cc_session', []));
  };

  // The programmes of a service, also of services without a channel (diagnostics).
  Core.prototype.serviceEvents = function (onid, tsid, sid, nowMs) {
    return this._result(this._call('cc_service_events', [onid, tsid, sid, now(nowMs)]));
  };

  // ---- persistence ----

  // -> JSON text of the EPG store (for IndexedDB).
  Core.prototype.exportStore = function () {
    return this._text(this._call('cc_export', []));
  };

  // -> the same snapshot as bytes (UTF-8 JSON), a copy the caller owns.
  Core.prototype.exportBytes = function () {
    var n = this._call('cc_export', []);
    var ptr = this._x.cc_out_ptr();
    return this._mem().slice(ptr, ptr + n);
  };

  // data: the text of exportStore(), its bytes or the parsed object.
  // Adds to the store: what was read since the start stays, a running session goes on.
  // -> { services, channels, muxes }. Throws BAD_SNAPSHOT (the store is as before).
  Core.prototype.importStore = function (data, nowMs) {
    var bytes = (typeof data === 'string' || data instanceof ArrayBuffer || ArrayBuffer.isView(data))
      ? toBytes(data) : encoder.encode(JSON.stringify(data));
    return this._with('cc_import', bytes, [now(nowMs)]);
  };

  // Removes ended programmes.
  Core.prototype.prune = function (nowMs) {
    this._result(this._call('cc_prune', [now(nowMs)]));
  };

  // src: the module bytes (ArrayBuffer, typed array), a WebAssembly.Module, or a URL
  // (in Node: a file path).
  function loadCore(src) {
    var bytes;
    if (typeof src === 'string') {
      bytes = loadBytes(src);
    } else if (src instanceof WebAssembly.Module) {
      bytes = Promise.resolve(src);
    } else {
      bytes = Promise.resolve(toBytes(src));
    }
    return bytes.then(function (data) {
      return WebAssembly.instantiate(data, {});
    }).then(function (result) {
      var core = new Core(result.instance || result);
      var version = core._x.cc_abi_version();
      if (version !== ABI_VERSION) {
        throw CoreError('ABI_MISMATCH', 'module ' + version + ', glue ' + ABI_VERSION);
      }
      return core;
    });
  }

  FTV.loadCore = loadCore;
  FTV.CoreError = CoreError;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { loadCore: loadCore, CoreError: CoreError };
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this));
