// SPDX-License-Identifier: GPL-3.0-or-later
// FTV.createKeep: the programme data kept across starts. One record in IndexedDB (database
// "fritizen-epg"): channel_core's snapshot as the worker hands it out (js/engine.worker.js,
// message `keep`), read once at the start and written when the worker sends a new one.
// Classic script, ES2017, also loadable in Node (no IndexedDB there: nothing is kept).
//
//   var keep = FTV.createKeep(deps)     deps (optional): { indexedDB, now() }
//   keep.load()            -> Promise<{ bytes: ArrayBuffer, at, muxes, read } | null | undefined>
//                             null: nothing (usable) is stored, undefined: the database failed
//   keep.save(bytes, info) -> Promise<boolean>     info: { at, muxes, read }
//   keep.clear()           -> Promise<boolean>
//   keep.wipe()            -> Promise<boolean>     the reset: empties the store and closes the
//                             database for good; nothing is read or written afterwards
//   keep.info()            -> { available, loaded, saved, error }   (diagnostics)
//
// No function rejects: without the database load() gives null and save() false, and the app reads its programme data from the stream as it always did. The record:
// { k: 'programmes', v: 1, t: written at (ms), at: the snapshot's time (ms), muxes, read,
//   b: ArrayBuffer (UTF-8 JSON) }. What a snapshot holds and what of it is still good when it
// is read (programmes that have ended are dropped) is channel_core's matter.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  var DB_NAME = 'fritizen-epg';
  var DB_VERSION = 1;
  var DB_STORE = 'kept';
  var KEY = 'programmes';
  var RECORD_VERSION = 1;
  // a snapshot larger than this is not written (five multiplexes came to 1.1 MiB, so all of
  // a cable network to some MiB, docs/programme-data.md; this is a guard, not a budget)
  var MAX_BYTES = 16 * 1024 * 1024;

  FTV.createKeep = function (deps) {
    deps = deps || {};
    var now = deps.now || function () { return Date.now(); };
    var idb = null;
    try { idb = deps.indexedDB !== undefined ? deps.indexedDB : (root.indexedDB || null); } catch (e) { idb = null; }
    var I = { available: !!idb, loaded: null, saved: null, error: null };
    var opening = null;
    var closed = false;   // wipe() was called

    function fail(what, e) {
      I.error = what + (e && e.message ? ': ' + e.message : (e && e.name ? ': ' + e.name : ''));
    }

    function open() {
      if (opening) return opening;
      opening = new Promise(function (resolve) {
        if (!idb) { resolve(null); return; }
        var req;
        try { req = idb.open(DB_NAME, DB_VERSION); } catch (e) { fail('open', e); resolve(null); return; }
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE, { keyPath: 'k' });
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { fail('open', req.error); resolve(null); };
        req.onblocked = function () { fail('open', { message: 'blocked' }); resolve(null); };
      });
      return opening;
    }

    // fn(store, set): `set(value)` names the result; resolves it when the transaction is
    // complete, undefined when anything fails
    function run(mode, what, fn, last) {
      return open().then(function (db) {
        if (!db || (closed && !last)) return undefined;
        return new Promise(function (resolve) {
          var out;
          try {
            var tx = db.transaction(DB_STORE, mode);
            tx.oncomplete = function () { resolve(out); };
            tx.onerror = tx.onabort = function () { fail(what, tx.error); resolve(undefined); };
            fn(tx.objectStore(DB_STORE), function (v) { out = v; });
          } catch (e) { fail(what, e); resolve(undefined); }
        });
      });
    }

    function load() {
      return run('readonly', 'load', function (st, set) {
        var r = st.get(KEY);
        r.onsuccess = function () { set(r.result || null); };
      }).then(function (rec) {
        if (rec === undefined && idb) return undefined;
        if (!rec || rec.v !== RECORD_VERSION || !(rec.b instanceof ArrayBuffer) || !rec.b.byteLength) {
          I.loaded = { at: null, bytes: 0 };
          return null;
        }
        I.loaded = { at: rec.at, bytes: rec.b.byteLength };
        return { bytes: rec.b, at: rec.at, muxes: rec.muxes, read: rec.read };
      });
    }

    function save(bytes, info) {
      info = info || {};
      if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > MAX_BYTES) {
        fail('save', { message: 'not a snapshot of 1 to ' + MAX_BYTES + ' bytes' });
        return Promise.resolve(false);
      }
      var rec = { k: KEY, v: RECORD_VERSION, t: now(), at: typeof info.at === 'number' ? info.at : now(),
        muxes: typeof info.muxes === 'number' ? info.muxes : null, read: typeof info.read === 'number' ? info.read : null, b: bytes };
      return run('readwrite', 'save', function (st, set) { st.put(rec); set(true); }).then(function (ok) {
        if (ok) I.saved = { at: rec.at, bytes: bytes.byteLength, t: rec.t };
        return !!ok;
      });
    }

    function clear() {
      return run('readwrite', 'clear', function (st, set) { st.clear(); set(true); }).then(function (ok) { return !!ok; });
    }

    // What was asked for before is done before it (transactions of one store run in order), what
    // is asked for after it is refused.
    function wipe() {
      closed = true;
      return run('readwrite', 'wipe', function (st, set) { st.clear(); set(true); }, true).then(function (ok) {
        return open().then(function (db) {
          if (db) { try { db.close(); } catch (e) { fail('close', e); } }
          return !!ok;
        });
      });
    }

    return {
      load: load, save: save, clear: clear, wipe: wipe,
      info: function () { return { available: I.available, loaded: I.loaded, saved: I.saved, error: I.error }; }
    };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.createKeep;
})(typeof self !== 'undefined' ? self : this);
