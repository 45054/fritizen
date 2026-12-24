// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen persistence: a small storage wrapper over localStorage and the pure rules for what is
// stored (settings, favourites, last channel). No DOM access; the storage is injected, so Node
// tests use a fake one. Shapes, keys and the re-mapping rule: docs/ui-store.md, "What is stored".
//
//   var kv = FTV.store.create({ backend: localStorage });   // backend: getItem/setItem/removeItem
//   kv.get('ftv.settings')          -> the value stored last, or null (missing, broken, too big, newer)
//   kv.set('ftv.settings', value)   -> true when written to the backend; never throws
//
// `kv` has the shape the interface store takes as `deps.storage` ({ get, set }).
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  var VERSION = 1;             // version of every stored value; a newer one is left alone
  var MAX_CHARS = 100000;      // longest stored text read or written, per key (about 1000 favourites)
  var MAX_MISSING_STARTS = 30; // a favourite that was not in the list at this many starts is dropped
  var KEYS = { settings: 'ftv.settings', favs: 'ftv.favs', last: 'ftv.last', tab: 'ftv.tab' };
  var PROBE_KEY = 'ftv.probe';
  // Everything the app keeps on the TV, in one place: the reset to the delivery state
  // (js/reset.js) walks this list, and test/reset.guard.test.js fails when the code keeps
  // something under a name that is not here. `keys`: localStorage. `prefixes`: the reset removes
  // every localStorage key that begins so, also those of an older or a newer version and of the
  // measurement packages, which are installed under the app's id. `relayKey`: the page's key for
  // the relay service, removed only when the service has forgotten it too. `databases`: IndexedDB.
  var KEPT = {
    keys: [KEYS.settings, KEYS.favs, KEYS.last, KEYS.tab, PROBE_KEY, 'ftv.relay.key'],
    prefixes: ['ftv.', 'q1.'],
    relayKey: 'ftv.relay.key',
    databases: { epg: 'fritizen-epg', logos: 'fritizen-logos' }
  };

  // ---- the backend ---------------------------------------------------------------------------
  // Accepts a localStorage-like object only if it really stores: reading the property or writing
  // a probe value may throw (storage disabled, quota 0) or silently not keep the value.
  function usable(backend) {
    try {
      if (!backend || typeof backend.getItem !== 'function' || typeof backend.setItem !== 'function' ||
          typeof backend.removeItem !== 'function') return null;
      backend.setItem(PROBE_KEY, '1');
      var ok = backend.getItem(PROBE_KEY) === '1';
      backend.removeItem(PROBE_KEY);
      return ok ? backend : null;
    } catch (e) { return null; }
  }

  // `window.localStorage`, or null: even reading the property can throw when storage is disabled.
  function defaultBackend(win) {
    try { return usable(win && win.localStorage); } catch (e) { return null; }
  }

  // The wrapper. opts: { backend, maxChars, onError(message, key) }.
  // Values are JSON, wrapped as {"v":VERSION,"d":value}. Broken, too long or wrongly shaped
  // content reads as null. A key whose content has a newer version than this app knows is left
  // alone: reads give null and writes are refused (`status().newer` lists such keys). A write
  // that fails (quota, storage turned off) keeps the value in memory for this run, and
  // nothing is thrown. Without a usable backend everything stays in memory.
  function create(opts) {
    opts = opts || {};
    var backend = usable(opts.backend);
    var maxChars = opts.maxChars || MAX_CHARS;
    var onError = typeof opts.onError === 'function' ? opts.onError : null;
    var memory = {};        // key -> text: all values without a backend, values a write failed for
    var written = {};       // key -> text the backend holds as written by this wrapper
    var newer = {};         // key -> true: stored by a newer app version, not touched
    var checked = {};       // key -> true: existing content looked at before the first write
    var errors = 0, lastError = '';
    var closed = false;     // close() was called: nothing is written any more

    function fail(msg, key) {
      errors++;
      lastError = msg + (key ? ' (' + key + ')' : '');
      if (onError) { try { onError(msg, key); } catch (e) { /* the interface never sees it */ } }
    }

    function rawRead(key) {
      if (Object.prototype.hasOwnProperty.call(memory, key)) return memory[key];
      if (!backend) return null;
      try { return backend.getItem(key); } catch (e) { fail('read failed: ' + e, key); return null; }
    }

    // -> { status: 'none' | 'ok' | 'broken' | 'newer', value }
    function parse(key, text) {
      if (text === null || text === undefined) return { status: 'none', value: null };
      if (typeof text !== 'string' || text.length > maxChars) return { status: 'broken', value: null };
      var env;
      try { env = JSON.parse(text); } catch (e) { return { status: 'broken', value: null }; }
      if (!env || typeof env !== 'object' || typeof env.v !== 'number' || env.v !== Math.floor(env.v) || env.v < 1) {
        return { status: 'broken', value: null };
      }
      if (env.v > VERSION) return { status: 'newer', value: null };
      if (!Object.prototype.hasOwnProperty.call(env, 'd')) return { status: 'broken', value: null };
      return { status: 'ok', value: env.d };
    }

    function get(key) {
      var r = parse(key, rawRead(key));
      if (r.status === 'newer') newer[key] = true;
      else if (r.status === 'broken') fail('content ignored', key);
      return r.status === 'ok' ? r.value : null;
    }

    function set(key, value) {
      if (closed) return false;
      try {
        if (!checked[key]) {                       // do not overwrite what a newer version wrote
          checked[key] = true;
          if (parse(key, rawRead(key)).status === 'newer') newer[key] = true;
        }
        if (newer[key]) return false;
        if (value === undefined) return false;
        var text = JSON.stringify({ v: VERSION, d: value });
        if (typeof text !== 'string') return false;   // a function
        if (text.length > maxChars) { fail('value too long: ' + text.length, key); return false; }
        if (written[key] === text) return true;       // unchanged since the last write
        if (!backend) { memory[key] = text; return false; }
        try {
          backend.setItem(key, text);
          written[key] = text;
          delete memory[key];
          return true;
        } catch (e) {
          memory[key] = text;                         // keep it for this run
          delete written[key];
          fail('write failed: ' + e, key);
          return false;
        }
      } catch (e) {
        fail('set failed: ' + e, key);
        return false;
      }
    }

    function remove(key) {
      delete memory[key]; delete written[key];
      if (!backend || newer[key] || closed) return;
      try { backend.removeItem(key); } catch (e) { fail('remove failed: ' + e, key); }
    }

    return {
      get: get, set: set, remove: remove,
      // the reset: from now on nothing is written, so nothing comes back after it
      close: function () { closed = true; },
      status: function () {
        return { persistent: !!backend, errors: errors, lastError: lastError, newer: Object.keys(newer), unsaved: Object.keys(memory) };
      }
    };
  }

  // ---- settings --------------------------------------------------------------------------------
  // schema: { key: { type: 'boolean' } | { type: 'string', max } | { type: 'choice', values } }.
  // Returns only the keys whose stored value fits; everything else is left out, so the default
  // applies. `raw` of the wrong type gives {}.
  function sanitizeSettings(raw, schema) {
    var out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    Object.keys(schema).forEach(function (k) {
      if (!Object.prototype.hasOwnProperty.call(raw, k)) return;
      var v = raw[k], s = schema[k];
      if (s.type === 'boolean' && typeof v === 'boolean') out[k] = v;
      else if (s.type === 'string' && typeof v === 'string' && v.length <= (s.max || 200)) out[k] = v;
      else if (s.type === 'choice' && s.values.indexOf(v) >= 0) out[k] = v;
    });
    return out;
  }

  // ---- channel references ------------------------------------------------------------------------
  // What is stored of a channel (favourites, last channel): enough to find it again after the box
  // scanned anew and the ids (frequency and PIDs) changed.
  //   { id, name, mux, kind, sep?, miss? }
  //   sep:  true when it was seen in the list "HD and SD separate" (SD variants of HD channels
  //         exist only there)
  //   miss: number of starts in a row at which the channel was not in the list
  var KINDS = ['hd', 'sd', 'radio'];

  function str(v, max) { return typeof v === 'string' ? v.slice(0, max) : ''; }

  // A channel (or a stored reference) -> a clean reference, or null. A bare string is an id.
  function cleanRef(raw) {
    if (typeof raw === 'string') raw = { id: raw };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (typeof raw.id !== 'string' || raw.id === '' || raw.id.length > 500) return null;
    var ref = {
      id: raw.id, name: str(raw.name, 200), mux: str(raw.mux, 100),
      kind: KINDS.indexOf(raw.kind) >= 0 ? raw.kind : ''
    };
    if (raw.sep === true) ref.sep = true;
    if (typeof raw.miss === 'number' && raw.miss >= 1 && raw.miss < 1000 && raw.miss === Math.floor(raw.miss)) ref.miss = raw.miss;
    return ref;
  }

  // The stored list of references -> a clean array without duplicate ids, or null when `raw`
  // is not an array (wrong shape: the whole value is ignored).
  function cleanRefs(raw) {
    if (!Array.isArray(raw)) return null;
    var out = [], seen = Object.create(null);
    for (var i = 0; i < raw.length && out.length < 2000; i++) {
      var r = cleanRef(raw[i]);
      if (r && !seen[r.id]) { seen[r.id] = true; out.push(r); }
    }
    return out;
  }

  // A reference to remember a channel of the current list; `sep`: true when it is seen only in
  // the separate list (the interface passes the list mode when a favourite is added).
  function refOf(channel, sep) {
    var r = { id: channel.id, name: str(channel.name, 200), mux: str(channel.mux, 100), kind: KINDS.indexOf(channel.kind) >= 0 ? channel.kind : '' };
    if (sep) r.sep = true;
    return r;
  }

  function normName(s) { return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase(); }

  // Find the channels for stored references in the channels of a list message.
  //   1. the id is in the list: that channel
  //   2. else the channel with the same name and multiplex (when several, the same kind too)
  //   3. else the one channel with that name, if exactly one has it
  // A channel is used for one reference only. The result keeps the references that found nothing
  // (the channel may come back), but not shown; with `ctx.count` each of them gets one more miss
  // and is dropped at MAX_MISSING_STARTS. A reference is not counted when its list was not
  // asked for: radio channels while radio is off, separate-mode variants while the list is not
  // separate.
  //   ctx: { count, radio, separate, maxMissing }
  //   -> { refs, matched: [{ ref (updated), channel, how: 'id'|'name+mux'|'name' }], dropped, changed }
  function resolveRefs(refs, channels, ctx) {
    ctx = ctx || {};
    var maxMissing = ctx.maxMissing || MAX_MISSING_STARTS;
    // maps by channel id and by name: a name like "constructor" is a key like any other
    var byId = Object.create(null), byName = Object.create(null), taken = Object.create(null), matched = [], i;
    for (i = 0; i < channels.length; i++) {
      var c = channels[i];
      byId[c.id] = c;
      var n = normName(c.name);
      if (n) (byName[n] = byName[n] || []).push(c);
    }
    var how = new Array(refs.length), found = new Array(refs.length);
    for (i = 0; i < refs.length; i++) {
      var hit = Object.prototype.hasOwnProperty.call(byId, refs[i].id) ? byId[refs[i].id] : null;
      if (hit && !taken[hit.id]) { taken[hit.id] = true; found[i] = hit; how[i] = 'id'; }
    }
    for (i = 0; i < refs.length; i++) {
      if (found[i]) continue;
      var ref = refs[i], all = byName[normName(ref.name)] || [], pick = null, h = null;
      if (all.length) {
        var sameMux = all.filter(function (x) { return ref.mux && x.mux === ref.mux; });
        if (sameMux.length > 1) sameMux = sameMux.filter(function (x) { return ref.kind && x.kind === ref.kind; });
        if (sameMux.length === 1) { pick = sameMux[0]; h = 'name+mux'; }
        else if (all.length === 1) { pick = all[0]; h = 'name'; }
      }
      if (pick && !taken[pick.id]) { taken[pick.id] = true; found[i] = pick; how[i] = h; }
    }
    var out = [], dropped = [];
    for (i = 0; i < refs.length; i++) {
      if (found[i]) {
        var nr = refOf(found[i], !!ctx.separate && !!refs[i].sep);   // `sep` is cleared when seen in the plain list
        out.push(nr);
        matched.push({ ref: nr, channel: found[i], how: how[i] });
        continue;
      }
      var old = refs[i];
      var counted = ctx.count && !(old.kind === 'radio' && !ctx.radio) && !(old.sep && !ctx.separate);
      if (!counted) { out.push(old); continue; }
      var miss = (old.miss || 0) + 1;
      if (miss >= maxMissing) { dropped.push(old); continue; }
      var kept = {}; Object.keys(old).forEach(function (k) { kept[k] = old[k]; });
      kept.miss = miss;
      out.push(kept);
    }
    return { refs: out, matched: matched, dropped: dropped, changed: JSON.stringify(out) !== JSON.stringify(refs) };
  }

  FTV.store = {
    VERSION: VERSION, MAX_CHARS: MAX_CHARS, MAX_MISSING_STARTS: MAX_MISSING_STARTS, KEYS: KEYS, KEPT: KEPT,
    create: create, defaultBackend: defaultBackend,
    sanitizeSettings: sanitizeSettings, cleanRef: cleanRef, cleanRefs: cleanRefs, refOf: refOf, resolveRefs: resolveRefs
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.store;
})(typeof self !== 'undefined' ? self : this);
