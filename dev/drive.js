// SPDX-License-Identifier: GPL-3.0-or-later
// Scripted run of the interface against the mock engine, for screenshots and checks.
// Dev only, not packaged.
//
//   drive.html?keys=<script>&step=<ms>&start=<ms>&mutations=1
//
// keys   comma-separated steps, run in order after the first channel plays:
//          <key>          a store key name (docs/ui-store.md): list, down, ok, d1, blue, ...
//          <key>*<n>      the key n times
//          hold:<key>*<n> n auto-repeat presses (press(key, true)), then keyUp
//          wait:<ms>      pause
//          mark           forget the mutations recorded so far (report only what follows)
//          sc:<name>      mock scenario: busy, nodata, format, gone, net, list, enc, loss (enc = zap to the first
//                         encrypted channel through the store, as the mockup does)
//          tune:<num>     store.zapTo() of the channel with this number
//          sys:<cpu>/<mb> a fake tizen.systeminfo in the app: TV processor load in percent and
//                         free memory in MB (what the technical page reads on a TV)
// step   pause after each key in ms (default 150)
// start  longest wait for the first `playing` in ms (default 4000)
// mutations=1  record DOM mutations of the app document while the script runs
// scene  URL of a still picture shown behind the overlays while a TV channel plays (the mock
//        engine's picture is black); for screenshots that show the panels over a picture
// cls    class names (comma-separated) added to the app's <html> element before the script runs
// fade=0 switches the app's transitions and animations off, so that a screenshot never
//        catches a panel half-way
// hold=1 keeps the infobar on the screen once it is shown (its timers become ten minutes), for
//        a picture taken some time after the last key
// logos=1 (the box maker's) or 2 (picons) sets "Senderlogos", loads the logos (off on a PC page
//        otherwise) and waits, at most 25 s, until every logo of the channel list is there
//        before the keys run. A PC page cannot read the box maker's server: mirror=/build/logos/mirror/ names a copy of its files
//        (node dev/logos/count.js --mock --save build/logos/mirror).
//
// When finished: document.title = 'drive:done', window.driveDone = true, and
// #drive-report holds JSON { ok, steps, errors, state: { phase, overlay, cur, tuned },
// mutations: [{ type, target, attr, count }] }. With headless Chromium read it with
// `--dump-dom`; take pictures with tools/screenshot.sh (SHOT_BUDGET must cover the script).
'use strict';
(function () {
  var q = new URLSearchParams(location.search);
  var frame = document.getElementById('app');
  var step = parseInt(q.get('step') || '150', 10);
  var startMax = parseInt(q.get('start') || '4000', 10);
  var wantMut = q.get('mutations') === '1';
  var errors = [];
  var muts = {};
  var observer = null;

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function describe(node) {
    var el = node.nodeType === 1 ? node : node.parentNode;
    if (!el) return '?';
    var s = el.tagName ? el.tagName.toLowerCase() : '?';
    if (el.id) s += '#' + el.id;
    else if (el.className && typeof el.className === 'string') s += '.' + el.className.split(/\s+/)[0];
    return s;
  }

  function record(list) {
    list.forEach(function (m) {
      var key = m.type + '|' + describe(m.target) + '|' + (m.attributeName || '');
      muts[key] = (muts[key] || 0) + 1;
    });
  }

  function parse(text) {
    var out = [];
    (text || '').split(',').forEach(function (tok) {
      tok = tok.trim();
      if (!tok) return;
      var hold = false;
      if (tok.indexOf('hold:') === 0) { hold = true; tok = tok.slice(5); }
      var m = /^(.*?)\*(\d+)$/.exec(tok);
      var n = m ? parseInt(m[2], 10) : 1;
      if (m) tok = m[1];
      out.push({ tok: tok, n: n, hold: hold });
    });
    return out;
  }

  async function run() {
    var w = frame.contentWindow;
    var t0 = Date.now();
    while (!(w.FTV && w.FTV.app) && Date.now() - t0 < 5000) await sleep(20);
    if (!(w.FTV && w.FTV.app)) throw new Error('FTV.app did not appear');
    var app = w.FTV.app;
    w.addEventListener('error', function (e) { errors.push(String(e.message)); });
    t0 = Date.now();
    while (app.store.getState().phase !== 'playing' && Date.now() - t0 < startMax) await sleep(20);

    if (q.get('hold') === '1') {
      var tm = w.FTV.createStore.TIMINGS;
      tm.OSD = tm.OSD_BROWSE = tm.OSD_EXT = 600000;
    }
    var source = Number(q.get('logos'));
    if (source === 1 || source === 2) {
      // the setting by the keys a user has
      app.store.press('blue'); app.store.keyUp('blue');
      while (app.store.setRows()[app.store.getState().setRow].key !== 'logos') { app.store.press('down'); app.store.keyUp('down'); }
      while (app.store.getState().set.logos !== source) { app.store.press('right'); app.store.keyUp('right'); }
      app.store.press('back'); app.store.keyUp('back');
      app.logos.enable({ mirror: q.get('mirror') });
      t0 = Date.now();
      await sleep(300);
      for (;;) {
        var ls = app.logos.stats();
        if (!ls || (ls.running === 0 && ls.waiting === 0) || Date.now() - t0 > 25000) break;
        await sleep(100);
      }
      await sleep(900);     // the loader hands a batch to the store a moment after the last logo
    }

    if (wantMut) {
      observer = new w.MutationObserver(record);
      observer.observe(w.document.body, {
        subtree: true, childList: true, attributes: true, characterData: true
      });
    }

    var steps = parse(q.get('keys'));
    for (var i = 0; i < steps.length; i++) {
      var s = steps[i];
      var c = s.tok.indexOf(':');
      var kind = c > 0 ? s.tok.slice(0, c) : '';
      var arg = c > 0 ? s.tok.slice(c + 1) : '';
      if (kind === 'wait') { await sleep(parseInt(arg, 10)); continue; }
      if (s.tok === 'mark') { if (observer) observer.takeRecords(); muts = {}; continue; }
      if (kind === 'sc' && arg === 'enc') {
        // The mock's own `enc` scenario tunes behind the store's back, and the store drops
        // messages for a channel it did not tune. Do what the mockup does: zap there.
        var se = app.store.getState();
        var encId = Object.keys(se.channels).filter(function (k) { return se.channels[k].enc; })[0];
        if (!encId) throw new Error('no encrypted channel in the list');
        if (app.store.getState().overlay) { app.store.press('back'); app.store.keyUp('back'); }
        app.store.zapTo(encId);
        await sleep(step);
        continue;
      }
      if (kind === 'sc') { app.engine.mock.scenario(arg); await sleep(step); continue; }
      if (kind === 'sys') {
        var sv = arg.split('/');
        w.tizen = { systeminfo: {
          getPropertyValue: function (name, ok) { ok({ load: parseInt(sv[0], 10) / 100 }); },
          getAvailableMemory: function () { return parseInt(sv[1], 10) * 1e6; }
        } };
        continue;
      }
      if (kind === 'tune') {
        var st = app.store.getState();
        var id = Object.keys(st.channels).filter(function (k) {
          return st.channels[k].num === parseInt(arg, 10);
        })[0];
        if (!id) throw new Error('no channel with number ' + arg);
        app.store.zapTo(id);
        await sleep(step);
        continue;
      }
      for (var k = 0; k < s.n; k++) {
        app.store.press(s.tok, s.hold);
        if (!s.hold) { app.store.keyUp(s.tok); await sleep(step); } else await sleep(60);
      }
      if (s.hold) { app.store.keyUp(s.tok); await sleep(step); }
    }
    if (observer) { record(observer.takeRecords()); observer.disconnect(); }
    return { steps: steps.length, state: app.store.getState() };
  }

  function finish(ok, res, err) {
    var st = res && res.state;
    var report = {
      ok: ok,
      steps: res ? res.steps : 0,
      errors: err ? errors.concat([String(err && err.message || err)]) : errors,
      state: st ? { phase: st.phase, overlay: st.overlay, cur: st.cur, tuned: st.tuned } : null,
      mutations: Object.keys(muts).sort().map(function (k) {
        var p = k.split('|');
        return { type: p[0], target: p[1], attr: p[2], count: muts[k] };
      })
    };
    document.getElementById('drive-report').textContent = JSON.stringify(report, null, 1);
    window.driveDone = true;
    document.title = 'drive:done';
  }

  // The optional still picture, classes and the transition switch (see the head of this file).
  function dress() {
    var doc = frame.contentDocument;
    var css = [];
    var scene = q.get('scene');
    if (scene) {
      var div = doc.createElement('div');
      div.id = 'drive-scene';
      var video = doc.getElementById('video');
      video.parentNode.insertBefore(div, video.nextSibling);
      css.push('#drive-scene { position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; ' +
        'background: #000 url("' + new URL(scene, location.href).href.replace(/"/g, '%22') + '") center / cover no-repeat; }',
        '#video.is-off + #drive-scene { visibility: hidden; }');
    }
    if (q.get('fade') === '0') css.push('*, *::before, *::after { transition: none !important; animation: none !important; }');
    // into the app's own style sheet: its Content-Security-Policy takes no <style> element
    var sheet = doc.styleSheets[doc.styleSheets.length - 1];
    css.forEach(function (rule) { sheet.insertRule(rule, sheet.cssRules.length); });
    (q.get('cls') || '').split(',').forEach(function (c) {
      if (c.trim()) doc.documentElement.classList.add(c.trim());
    });
  }

  frame.addEventListener('load', function () {
    try { dress(); } catch (e) { errors.push('dress: ' + String(e && e.message || e)); }
    run().then(function (res) { finish(errors.length === 0, res, null); },
      function (e) { finish(false, null, e); });
  });
})();
