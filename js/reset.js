// SPDX-License-Identifier: GPL-3.0-or-later
// FTV.createReset: brings the app back to its delivery state (settings row "Zurücksetzen").
// What is removed is the list FTV.store.KEPT (js/store.js); what is kept where, and why the page
// is loaded again afterwards: docs/architecture.md, "What is stored".
//
//   var reset = FTV.createReset({ win, engine, storage, logos, setTimeout, clearTimeout, limits, log });
//   reset() -> Promise<{ failed: [id] }>     id: 'settings' | 'epg' | 'logos' | 'service'
//
// The caller (js/state.js) has stopped the interface before: no key, no engine message and no
// timer changes anything while it runs. Afterwards the caller loads the page again, also after
// a failure: what could not be removed is still whole, the rest starts from its defaults.
//
// Order: (1) the interface's storage takes no more writes; (2) the engine ends the stream
// (TEARDOWN), closes the player and the worker, and has the relay service forget what it holds;
// (3) the databases; (4) localStorage. Each step has a time limit and none stops the others.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var P = FTV.store || (typeof module !== 'undefined' && module.exports && typeof require === 'function' ? require('./store.js') : null);

  // engine: the TEARDOWN of an unreachable box (7 s) and the service's own reset after it
  // dropEmpty: a database that is empty already is not waited for as long
  var LIMITS = { engine: 20000, wipe: 3000, drop: 3000, dropEmpty: 800 };

  FTV.createReset = function (deps) {
    var win = deps.win || root;
    var setT = deps.setTimeout || function (fn, ms) { return setTimeout(fn, ms); };
    var clearT = deps.clearTimeout || function (h) { clearTimeout(h); };
    var limits = Object.assign({}, LIMITS, deps.limits || {});
    var log = deps.log || function () {};
    var running = null;

    // The promise fn() returns; `fallback` when it throws, rejects or takes longer than ms.
    function within(ms, fallback, what, fn) {
      return new Promise(function (resolve) {
        var timer = setT(function () { timer = null; log('reset: ' + what + ' took longer than ' + ms + ' ms'); resolve(fallback); }, ms);
        function done(v) { if (timer !== null) { clearT(timer); timer = null; resolve(v); } }
        function bad(e) { log('reset: ' + what + ': ' + (e && e.message ? e.message : e)); done(fallback); }
        try { Promise.resolve(fn()).then(done, bad); } catch (e) { bad(e); }
      });
    }

    function idb() { try { return win.indexedDB || null; } catch (e) { return null; } }

    // Deletes a database. A connection that is still open holds the deletion up (`blocked`); it
    // is done when that one closes, at the latest with the page.
    function drop(name, ms) {
      var db = idb();
      if (!db) return Promise.resolve(true);   // no IndexedDB: nothing can be kept there
      return within(ms, false, 'deleting ' + name, function () {
        return new Promise(function (resolve, reject) {
          var r = db.deleteDatabase(name);
          r.onsuccess = function () { resolve(true); };
          r.onerror = function () { reject(r.error || new Error('not deleted')); };
        });
      });
    }

    // One database: emptied by the code that uses it, then deleted. Either is enough for the
    // data to be gone.
    function database(name, wipe) {
      return within(limits.wipe, false, 'emptying ' + name, wipe || function () { return false; }).then(function (emptied) {
        return drop(name, emptied === true ? limits.dropEmpty : limits.drop).then(function (dropped) { return emptied === true || dropped; });
      });
    }

    // Every localStorage key of the app, but `except`. -> true when none is left.
    function clearKeys(except) {
      var ls;
      try { ls = win.localStorage; } catch (e) { return true; }   // storage switched off: nothing is kept
      if (!ls) return true;
      function mine() {
        var out = [];
        for (var i = 0; i < ls.length; i++) {
          var k = ls.key(i);
          if (k !== except && P.KEPT.prefixes.some(function (p) { return k.indexOf(p) === 0; })) out.push(k);
        }
        return out;
      }
      try {
        mine().forEach(function (k) { try { ls.removeItem(k); } catch (e) { log('reset: ' + k + ' not removed: ' + e); } });
        return mine().length === 0;
      } catch (e) { log('reset: localStorage: ' + e); return false; }
    }

    return function reset() {
      if (running) return running;
      if (deps.storage && deps.storage.close) deps.storage.close();
      var logos = deps.logos, engine = deps.engine;
      // the loader is stopped at once, not after the engine
      if (logos && logos.stop) logos.stop();
      var none = { keep: false, service: false };
      running = within(limits.engine, none, 'the engine', function () { return engine && engine.reset ? engine.reset() : none; }).then(function (e) {
        e = e || none;
        var names = P.KEPT.databases;
        var jobs = Object.keys(names).map(function (id) {
          var wipe = id === 'logos' && logos && logos.wipe ? function () { return logos.wipe(); } : null;
          return database(names[id], wipe).then(function (ok) { return ok || (id === 'epg' && e.keep === true) ? null : id; });
        });
        return Promise.all(jobs).then(function (failed) {
          failed = failed.filter(function (x) { return x !== null; });
          // A service that still holds the page's key refuses every other one: the key stays
          // then, or the app could not play until the service ends itself (15 minutes).
          if (!clearKeys(e.service === true ? null : P.KEPT.relayKey)) failed.unshift('settings');
          if (e.service !== true) failed.push('service');
          log('reset: done' + (failed.length ? ', not removed: ' + failed.join(', ') : ''));
          return { failed: failed };
        });
      });
      return running;
    };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.createReset;
})(typeof self !== 'undefined' ? self : this);
