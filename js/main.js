// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen bootstrap: renderer registry and start of the interface.
//
// Loaded after state.js, keys.js and the engine script(s), before js/ui/*.js. Engine choice:
// chooseEngine() below.
//
// Renderer contract (U4a, U4b):
//
//   FTV.ui.register('list', function init(ctx) {
//     // runs once at boot; look up elements here, never later
//     var root = ctx.byId('ov-list');
//     return function render(state, prev) { ... };   // prev === null on the first call
//   });
//
//   ctx = { store, engine, doc, byId(id) }
//
// main.js owns the single store subscription and calls every render function, in
// registration order, once after boot and then once per animation frame in which the state
// changed: all store changes before the frame (a key press and the engine messages that follow
// it in the same frame) are drawn by one pass, with `prev` = the state of the previous pass
// (not necessarily the store's last `prev`). Renderers compare fields of `state` and `prev`,
// so they work with any older `prev`. Without requestAnimationFrame (Node tests), or with
// `opts.raf === false`, every change renders at once as before. `FTV.app.flush()` renders a
// pending change immediately. A renderer that throws is logged and does not stop the others.
// Renderers do not subscribe to the store themselves.
//
// Boot: automatic on DOMContentLoaded, unless the page URL contains `boot=0` (for a page
// that wants the markup without the app). `FTV.boot(opts)` may also be called by
// hand; it returns `FTV.app = { store, engine, renderers }`.
//
// Logos (js/logos.js, docs/logos.md): the loader is created when the page can draw pictures.
// It loads from the internet, so it works only where that is meant: on the TV, following the
// setting "Senderlogos"; on a PC page (the harness, the test runs) only with `logos=1` in the
// page URL or after `FTV.app.logos.enable()`. `logos=0` keeps it off on the TV too, and so does
// `window.FTV_LOGOS = false`, which the fake TV of the PC runs sets. A PC page cannot read the
// logos' server (the box maker's sends no CORS headers; the TV's app may read it all the same):
// `enable({ mirror })` or `window.FTV_LOGO_MIRROR` names a copy of its files beside the page
// (dev/logos/count.js).
//
// Platform (js/platform.js, optional): registers the Tizen remote keys, supplies `exitApp` to
// the store when running on a TV (undefined in a desktop browser, so the harness keeps its
// "exited" screen), and connects visibility, clock and screensaver to the store.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var ui = FTV.ui = FTV.ui || {};
  var registered = [];

  ui.register = function (name, init) {
    if (typeof name !== 'string' || typeof init !== 'function') {
      throw new Error('FTV.ui.register(name, init)');
    }
    registered.push({ name: name, init: init, render: null });
  };

  ui.names = function () {
    return registered.map(function (r) { return r.name; });
  };

  function logError(what, name, e) {
    if (root.console && root.console.error) root.console.error('FTV ui ' + what + ' [' + name + ']', e);
  }

  // The scheduler for coalesced rendering: requestAnimationFrame of the page, or null.
  function defaultRaf() {
    var raf = root.requestAnimationFrame;
    return typeof raf === 'function' ? function (fn) { return raf.call(root, fn); } : null;
  }

  // The engine: the real one (js/engine.js) on the TV, where tizen and webapis.avplay exist;
  // the mock everywhere else (a PC browser with the repository's files; not in the package). `?engine=mock` or `?engine=real` in the page URL decides instead.
  function chooseEngine() {
    var q = root.location && typeof root.location.search === 'string' ? root.location.search : '';
    var m = /[?&]engine=(mock|real)(&|$)/.exec(q);
    var want = m ? m[1] : null;
    if (FTV.createEngine && (want === 'real' || (want === null && onTv()))) return FTV.createEngine();
    // the package has no mock engine (tools/pack.sh): there the real engine is the only one
    if (!FTV.createMockEngine) return FTV.createEngine();
    return FTV.createMockEngine();
  }

  function onTv() {
    var w = root.webapis;
    return !!(root.tizen && typeof root.tizen === 'object' && w && w.avplay);
  }

  function logosWanted() {
    var q = root.location && typeof root.location.search === 'string' ? root.location.search : '';
    var m = /[?&]logos=(0|1)(&|$)/.exec(q);
    if (m) return m[1] === '1';
    if (typeof root.FTV_LOGOS === 'boolean') return root.FTV_LOGOS;   // set by a test page (dev/fake-tv.js)
    return onTv();
  }

  // The logos of all channels in the order of their numbers, beginning at the current channel:
  // what the loader fetches in the background.
  function logoOrder(state) {
    var list = Object.keys(state.channels || {}).map(function (id) { return state.channels[id]; })
      .filter(function (c) { return !!ui.logoUrls(state, c); })
      .sort(function (a, b) { return a.num - b.num; });
    var at = 0;
    for (var i = 0; i < list.length; i++) if (list[i].id === state.cur) { at = i; break; }
    return list.slice(at).concat(list.slice(0, at)).map(function (c) { return ui.logoUrls(state, c); });
  }

  // What the store keeps between runs (js/store.js, docs/ui-store.md): the page's localStorage,
  // when the page is the real document. `?storage=memory` in the URL keeps everything in memory
  // (a run of the harness that must not read or leave anything); a page without usable
  // localStorage gets the memory fallback of FTV.store.create by itself.
  function chooseStorage(doc) {
    if (!FTV.store || !root.document || doc !== root.document) return undefined;
    var q = root.location && typeof root.location.search === 'string' ? root.location.search : '';
    var backend = /[?&]storage=memory(&|$)/.test(q) ? null : FTV.store.defaultBackend(root);
    return FTV.store.create({
      backend: backend,
      onError: function (msg, key) { if (root.console && root.console.warn) root.console.warn('FTV store: ' + msg + (key ? ' [' + key + ']' : '')); }
    });
  }

  // opts: { doc, engine, store, storeDeps, attachKeys (default true), start (default true),
  //         platform (default FTV.platform; false = none, or an object with the same functions),
  //         logos (default: on the TV, or as the page URL says; true/false = load logos or not),
  //         raf (default requestAnimationFrame when present; false = render every change at once,
  //              or a function(callback) that schedules the callback) }
  FTV.boot = function (opts) {
    opts = opts || {};
    if (FTV.app) return FTV.app;
    var doc = opts.doc || root.document;
    var engine = opts.engine || chooseEngine();
    var platform = opts.platform === undefined ? FTV.platform : opts.platform;
    if (platform && platform.init) platform.init();   // register the remote keys before anything else
    var deps = { engine: engine };
    var exitApp = platform && platform.getExitApp ? platform.getExitApp() : undefined;
    if (exitApp) deps.exitApp = exitApp;
    var storage = opts.store ? null : chooseStorage(doc);
    if (storage) deps.storage = storage;
    // the settings row "Zurücksetzen" (js/reset.js); the logo loader is made below
    var reset = null;
    deps.reset = function () {
      if (!reset) {
        reset = FTV.createReset ? FTV.createReset({
          win: root, engine: engine, storage: storage, logos: logos,
          log: function (text) { if (root.console && root.console.info) root.console.info('FTV ' + text); }
        }) : function () { return Promise.reject(new Error('js/reset.js is missing')); };
      }
      return reset();
    };
    if (platform && platform.reload) deps.reload = platform.reload;
    var extra = opts.storeDeps || {};
    Object.keys(extra).forEach(function (k) { deps[k] = extra[k]; });
    var store = opts.store || FTV.createStore(deps);
    var ctx = {
      store: store,
      engine: engine,
      doc: doc,
      byId: function (id) { return doc.getElementById(id); }
    };

    // ---- logos
    var logos = null;
    var logosOn = opts.logos === undefined ? logosWanted() : !!opts.logos;
    var pruned = false;
    if (FTV.createLogoLoader && doc === root.document && FTV.createLogoLoader.supported(root)) {
      logos = FTV.createLogoLoader({
        enabled: function () { return logosOn && !!store.getState().set.logos; },
        // the box maker's logos are drawn for a light ground, the picons are taken for a dark one
        drawnFor: function (url) { return FTV.picons && url.indexOf(FTV.picons.base) === 0 ? 'dark' : 'light'; },
        pinning: root.FTV_LOGO_PINNING !== false,      // false: the measurement dev/q1
        onReady: function (patch) { store.setLogos(patch); }
      });
    }
    ui.logos = logos;
    // o (a PC page): { mirror: a path of this page's origin that holds a copy of the server's
    // files }
    function logoSetup(o) {
      if (!logos || !o || !FTV.logoNames) return;
      var base = FTV.logoNames.base;
      // a path of this origin: one "/" at its start, no ".."
      var mirror = typeof o.mirror === 'string' && /^\/(?!\/)[\w./-]*\/$/.test(o.mirror) && o.mirror.indexOf('..') < 0 ? o.mirror : null;
      logos.configure({
        rewrite: mirror ? function (url) { return url.indexOf(base) === 0 ? mirror + url.slice(base.length) : url; } : undefined
      });
    }
    if (typeof root.FTV_LOGO_MIRROR === 'string') logoSetup({ mirror: root.FTV_LOGO_MIRROR });
    function syncLogos(state, prev, delayMs) {
      if (!logos) return;
      if (!logosOn || !state.set.logos) {
        if (prev && prev.set.logos && !state.set.logos) logos.pause();
        return;
      }
      if (prev && state.channels === prev.channels && state.set.logos === prev.set.logos) return;
      var order = logoOrder(state);
      // the other source was chosen: what still waits is not asked for any more
      if (prev && state.set.logos !== prev.set.logos) logos.pause();
      if (!order.length) return;
      if (!pruned && FTV.logoNames) {
        // what was kept for a source that is no longer offered is dropped once
        pruned = true;
        logos.prune([FTV.logoNames.base].concat(FTV.picons ? [FTV.picons.base] : []));
      }
      logos.warm(order, delayMs);
    }

    registered.forEach(function (r) {
      try {
        var fn = r.init(ctx);
        r.render = typeof fn === 'function' ? fn : null;
      } catch (e) { logError('init', r.name, e); }
    });

    var raf = opts.raf === false ? null : (typeof opts.raf === 'function' ? opts.raf : defaultRaf());
    var rendered = null;     // state drawn by the last pass
    var pending = false;     // a pass is scheduled
    var dead = false;        // destroyed: a scheduled pass does nothing

    function renderAll(state, prev) {
      rendered = state;
      for (var i = 0; i < registered.length; i++) {
        var r = registered[i];
        if (!r.render) continue;
        try { r.render(state, prev); } catch (e) { logError('render', r.name, e); }
      }
    }

    function flush() {
      pending = false;
      if (dead) return;
      var s = store.getState();
      if (s !== rendered) renderAll(s, rendered);
    }

    function onChange(state, prev) {
      syncLogos(state, prev);
      if (!raf) { renderAll(state, prev); return; }
      if (pending) return;
      pending = true;
      raf(flush);
    }

    var unsubscribe = store.subscribe(onChange);
    renderAll(store.getState(), null);

    var detachKeys = null;
    if (opts.attachKeys !== false && FTV.keys && FTV.keys.attach) {
      detachKeys = FTV.keys.attach(doc, store);
    }
    var detachPlatform = platform && platform.attach ? platform.attach(store, doc) : null;
    if (opts.start !== false) store.start();

    FTV.app = {
      store: store,
      engine: engine,
      renderers: ui.names(),
      flush: flush,
      // The logo loader: `enable()` lets a PC page load logos after the start (dev/drive.js),
      // `stats()` says what it has done (null: this page has no loader).
      logos: {
        enable: function (o) {
          logoSetup(o);
          logosOn = true;
          syncLogos(store.getState(), null, 0);
        },
        stats: function () { return logos ? logos.stats() : null; },
        lastError: function () { return logos ? logos.lastError() : ''; },
        // pictures kept in memory or not (the measurement dev/q1; js/logos.js) -> Promise
        pinning: function (on) { return logos ? logos.pinning(on) : Promise.resolve(); }
      },
      destroy: function () {
        dead = true;
        if (logos) logos.stop();
        ui.logos = null;
        unsubscribe();
        if (detachKeys) detachKeys();
        if (detachPlatform) detachPlatform();
        store.destroy();
        FTV.app = null;
      }
    };
    return FTV.app;
  };

  if (root.document && root.location && !/[?&]boot=0(&|$)/.test(root.location.search || '')) {
    if (root.document.readyState === 'loading') {
      root.document.addEventListener('DOMContentLoaded', function () { FTV.boot(); });
    } else {
      root.setTimeout(function () { FTV.boot(); }, 0);
    }
  }
})(typeof self !== 'undefined' ? self : this);
