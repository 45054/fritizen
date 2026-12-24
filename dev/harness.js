// SPDX-License-Identifier: GPL-3.0-or-later
// Dev harness: the app in a scaled TV frame, on-screen remote, scenario buttons, state line.
// Dev only, not packaged; desktop Chromium. Serve with tools/serve.sh (same-origin iframe).
//
//   index.html                 the harness
//   index.html?selftest=1      clicks remote and scenario buttons, writes the results as JSON
//                              into <pre id="selftest">, sets document.title = 'selftest:done'
//                              (read with headless Chromium --dump-dom)
'use strict';
(function () {
  var frame = document.getElementById('app');
  var stateEl = document.getElementById('state');
  var noteEl = document.getElementById('note');
  var NOTE = noteEl.textContent;
  var unsubscribe = null;

  var HOLD_DELAY = 450;    // ms before a held remote button starts repeating
  var HOLD_REPEAT = 110;   // ms between repeats (a remote sends about 9 per second)

  // ---- the running app

  function appOf() {
    try {
      var w = frame.contentWindow;
      return (w && w.FTV && w.FTV.app) ? w.FTV.app : null;
    } catch (e) { return null; }   // file://: the iframe is cross-origin
  }

  // ---- fitting the frame to the window

  function fit() {
    var main = document.querySelector('.main');
    var remote = document.getElementById('remote');
    var left = document.querySelector('.left');
    var box = document.getElementById('tv-box');
    var stateBox = document.getElementById('state');
    var scaler = document.getElementById('scaler');
    var bezel = document.getElementById('bezel');
    remote.style.zoom = String(Math.max(0.45, Math.min(1, main.clientHeight / 1112)));
    var sw = 0;
    // two passes: the state line may wrap at the width of the frame, which changes the room left for it
    for (var pass = 0; pass < 2; pass++) {
      var w = left.clientWidth - 32;
      var h = left.clientHeight - stateBox.offsetHeight - 10 - 32;
      var s = Math.max(0.1, Math.min(w / 1920, h / 1080));
      sw = Math.floor(1920 * s);
      var sh = Math.floor(1080 * s);
      scaler.style.width = sw + 'px';
      scaler.style.height = sh + 'px';
      bezel.style.width = (sw + 32) + 'px';
      bezel.style.height = (sh + 32) + 'px';
      stateBox.style.width = (sw + 32) + 'px';
    }
    frame.style.transform = 'scale(' + (sw / 1920) + ')';
    document.body.setAttribute('data-scale', (sw / 1920).toFixed(3));
  }
  window.addEventListener('resize', fit);
  fit();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);

  // ---- state line

  function set(id, text) {
    var el = document.getElementById(id);
    if (el.textContent !== text) el.textContent = text;
  }

  function showState(s) {
    var ch = s.tuned && s.channels && s.channels[s.tuned];
    set('st-phase', s.phase);
    set('st-tuned', ch ? ch.num + ' ' + ch.name : '–');
    set('st-overlay', s.overlay || '–');
    set('st-zap', s.phase === 'tuning' ? 'läuft …'
      : (s.zap && s.zap.ms ? s.zap.ms + ' ms · ' + (s.zap.same ? 'gleicher' : 'anderer') + ' Transponder' : '–'));
    set('st-error', s.error ? s.error.code : '–');
    set('st-loss', s.loss ? String(s.loss) : '0');
    stateEl.classList.toggle('warn', !!s.error);
    var lossBtn = document.querySelector('[data-scenario="loss"]');
    lossBtn.classList.toggle('on', !!s.loss);
  }

  function connect() {
    if (unsubscribe) { try { unsubscribe(); } catch (e) { /* old app is gone */ } unsubscribe = null; }
    var t0 = Date.now();
    (function wait() {
      var app = appOf();
      if (app) {
        noteEl.textContent = NOTE;
        showState(app.store.getState());
        unsubscribe = app.store.subscribe(showState);
        return;
      }
      if (Date.now() - t0 > 5000) {
        noteEl.textContent = 'App nicht erreichbar – Seite über tools/serve.sh öffnen (file:// geht nicht).';
        return;
      }
      setTimeout(wait, 50);
    })();
  }
  frame.addEventListener('load', connect);

  // ---- remote buttons: press on pointer down, auto-repeat while held, keyUp on release

  var active = null;   // { key, button, delay, timer }

  function isMove(key) { return key === 'up' || key === 'down'; }
  function isPage(key) { return key === 'chup' || key === 'chdown'; }

  // Same repeat rules as FTV.keys.attach (js/keys.js) applies to a repeating keyboard key.
  function repeatTick(key) {
    var app = appOf();
    if (!app) return;
    var s = app.store.getState();
    var zapKey = isPage(key) || (isMove(key) && !s.overlay && s.set.arrowZap);
    if (zapKey && !s.overlay) app.store.press(key, true);
    else if (s.overlay && (isMove(key) || isPage(key))) app.store.press(key);
  }

  function release() {
    if (!active) return;
    var a = active;
    active = null;
    clearTimeout(a.delay);
    clearInterval(a.timer);
    a.button.classList.remove('down');
    var app = appOf();
    if (app) app.store.keyUp(a.key);
  }

  function onPointerDown(e) {
    if (e.button !== 0) return;
    var btn = e.currentTarget;
    var key = btn.getAttribute('data-key');
    release();
    var app = appOf();
    if (!app) return;
    try { btn.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events in the self-test */ }
    btn.classList.add('down');
    app.store.press(key);
    active = { key: key, button: btn, delay: null, timer: null };
    var a = active;
    a.delay = setTimeout(function () {
      a.timer = setInterval(function () { repeatTick(key); }, HOLD_REPEAT);
    }, HOLD_DELAY);
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-key]'), function (btn) {
    btn.tabIndex = -1;
    btn.addEventListener('pointerdown', onPointerDown);
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('lostpointercapture', release);
  });
  window.addEventListener('blur', release);

  // Buttons never take focus, so Enter and Space always reach the keyboard forwarding below.
  Array.prototype.forEach.call(document.querySelectorAll('button'), function (btn) {
    btn.addEventListener('mousedown', function (e) { e.preventDefault(); });
  });

  // ---- scenarios and reset

  // The mock's 'enc' scenario tunes the scrambled channel behind the store's back, and the store
  // drops errors for a channel it did not tune. So that scenario goes through the store, as in the
  // mockup (scEnc: zapTo of the scrambled channel); the others are engine.mock.scenario(name).
  function scenario(name) {
    var app = appOf();
    if (!app) return;
    if (name === 'enc') {
      var chans = app.store.getState().channels || {};
      var id = Object.keys(chans).filter(function (k) { return chans[k].enc; })[0];
      if (!id) return;
      if (app.store.getState().overlay) app.store.press('back');   // close an open overlay, as the mockup does (Back on the plain picture opens the menu)
      app.store.zapTo(id);
      return;
    }
    app.engine.mock.scenario(name);
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-scenario]'), function (btn) {
    btn.tabIndex = -1;
    btn.addEventListener('click', function () { scenario(btn.getAttribute('data-scenario')); });
  });

  // Reset = load the app again: new store, new mock engine, nothing left over from a scenario.
  document.getElementById('reset').addEventListener('click', function () {
    release();
    try { frame.contentWindow.location.reload(); } catch (e) { frame.src = frame.src; }
  });

  // ---- keyboard: forward key events from the outer page into the app document, where
  // FTV.keys.attach (js/keys.js) maps and routes them; the key table is not repeated here.

  function forward(e) {
    if (e.defaultPrevented) return;
    var w;
    try { w = frame.contentWindow; if (!w || !w.document || !w.FTV || !w.FTV.app) return; } catch (err) { return; }
    var copy = new w.KeyboardEvent(e.type, {
      key: e.key, code: e.code, keyCode: e.keyCode, which: e.which, repeat: e.repeat,
      ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, shiftKey: e.shiftKey,
      bubbles: true, cancelable: true
    });
    if (!w.document.dispatchEvent(copy)) e.preventDefault();   // the app handled it: no page scroll etc.
  }
  window.addEventListener('keydown', forward);
  window.addEventListener('keyup', forward);

  // ---- self-test: ?selftest=1

  function selftest() {
    var out = [];
    function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
    function btn(sel) {
      var b = document.querySelector(sel);
      if (!b) throw new Error('no button ' + sel);
      return b;
    }
    function pdown(key) {
      btn('[data-key="' + key + '"]').dispatchEvent(new PointerEvent('pointerdown',
        { bubbles: true, button: 0, pointerId: 77, isPrimary: true }));
    }
    function pup(key) {
      btn('[data-key="' + key + '"]').dispatchEvent(new PointerEvent('pointerup',
        { bubbles: true, button: 0, pointerId: 77, isPrimary: true }));
    }
    async function click(key, wait) { pdown(key); pup(key); await sleep(wait === undefined ? 120 : wait); }
    function kbd(type, key) { window.dispatchEvent(new KeyboardEvent(type, { key: key, bubbles: true, cancelable: true })); }
    async function type(key, wait) { kbd('keydown', key); kbd('keyup', key); await sleep(wait === undefined ? 120 : wait); }
    function st() { return appOf().store.getState(); }
    function num(id) { var c = st().channels[id]; return c ? c.num : null; }
    function check(name, ok, detail) { out.push({ name: name, ok: !!ok, detail: detail }); }
    async function until(fn, ms) {
      var t0 = Date.now();
      while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(40); }
      return fn();
    }

    return (async function () {
      if (!(await until(function () { return appOf() && st().phase === 'playing'; }, 6000))) {
        throw new Error('app did not reach phase playing');
      }
      var s = st();
      check('boot', true, { phase: s.phase, tuned: num(s.tuned), scale: document.body.getAttribute('data-scale') });
      var fr = frame.getBoundingClientRect(), tv = document.getElementById('scaler').getBoundingClientRect();
      var remoteRect = document.getElementById('remote').getBoundingClientRect();
      check('frame scales to the window',
        Math.abs(fr.width - tv.width) < 1.5 && Math.abs(fr.width / fr.height - 16 / 9) < 0.01 &&
        tv.right <= remoteRect.left && tv.bottom <= window.innerHeight && remoteRect.bottom <= window.innerHeight,
        { window: window.innerWidth + 'x' + window.innerHeight, frame: Math.round(fr.width) + 'x' + Math.round(fr.height),
          scale: document.body.getAttribute('data-scale'), remote: Math.round(remoteRect.width) + 'x' + Math.round(remoteRect.height) });
      check('state line', document.getElementById('st-phase').textContent === 'playing' &&
        document.getElementById('st-tuned').textContent.indexOf(num(s.tuned) + ' ') === 0,
        { phase: document.getElementById('st-phase').textContent, tuned: document.getElementById('st-tuned').textContent });

      // list: open, move, close
      await click('list');
      check('LISTE opens the list', st().overlay === 'list', { overlay: st().overlay, listCur: st().listCur });
      var cur0 = st().listCur;
      await click('down');
      check('arrow down moves the list cursor', st().listCur === cur0 + 1, { before: cur0, after: st().listCur });
      await click('back');
      check('ZURUECK closes the list', st().overlay === null, { overlay: st().overlay });

      // digits
      await click('d2', 60); await click('d3', 60);
      check('digits are collected', st().digits === '23', { digits: st().digits });
      await until(function () { return num(st().tuned) === 23; }, 4000);
      check('digit entry tunes channel 23', num(st().tuned) === 23, { tuned: num(st().tuned) });
      await until(function () { return st().phase === 'playing'; }, 4000);

      // CH+ / CH- / PRE-CH
      var before = num(st().tuned);
      await click('chup', 0);
      await until(function () { return num(st().tuned) !== before && st().phase === 'playing'; }, 4000);
      var after = num(st().tuned);
      check('CH+ changes tuned', after !== before, { before: before, after: after });
      await click('chdown', 0);
      await until(function () { return num(st().tuned) === before && st().phase === 'playing'; }, 4000);
      check('CH- goes back', num(st().tuned) === before, { tuned: num(st().tuned) });
      await click('prech', 0);
      await until(function () { return num(st().tuned) === after && st().phase === 'playing'; }, 4000);
      check('PRE-CH goes to the previous channel', num(st().tuned) === after, { tuned: num(st().tuned), expected: after });

      // held CH+: the first press steps, repeats browse (tuned stays), release tunes the browsed channel
      var tunedBefore = st().tuned;
      pdown('chup');
      await sleep(HOLD_DELAY + 4 * HOLD_REPEAT);
      var m1 = { tuned: st().tuned, cur: st().cur };
      await sleep(3 * HOLD_REPEAT);
      var m2 = { tuned: st().tuned, cur: st().cur };
      pup('chup');
      check('held CH+ browses: infobar channel runs ahead, tuned stays',
        m1.tuned === m2.tuned && m2.cur !== m2.tuned && m1.cur !== m2.cur,
        { tuned: num(m2.tuned), curAt1: num(m1.cur), curAt2: num(m2.cur) });
      await until(function () { return st().tuned === m2.cur || st().tuned !== m2.tuned; }, 4000);
      var tunedAfter = st().tuned;
      check('releasing the held key tunes the channel shown', tunedAfter !== tunedBefore && st().tuned === st().cur,
        { before: num(tunedBefore), tunedAfter: num(tunedAfter), cur: num(st().cur) });
      await until(function () { return st().phase === 'playing'; }, 4000);

      // info, colour keys
      await click('info');
      check('INFO with the infobar on the screen opens the channel menu', st().overlay === 'chan', { osd: st().osd, overlay: st().overlay });
      await click('guide');
      check('GUIDE opens the guide', st().overlay === 'epg', { overlay: st().overlay });
      await click('back');
      await click('blue');
      check('Setup (blue) opens settings', st().overlay === 'settings', { overlay: st().overlay });
      await click('back');
      await click('ok');
      check('OK opens the list', st().overlay === 'list', { overlay: st().overlay });
      await click('back');

      // keyboard from the outer page
      await type('l');
      check('keyboard L (outer page) opens the list', st().overlay === 'list', { overlay: st().overlay });
      await type('ArrowDown');
      check('keyboard ArrowDown (outer page) moves the cursor', st().listCur >= 1, { listCur: st().listCur });
      await type('Escape');
      check('keyboard Escape closes the list', st().overlay === null, { overlay: st().overlay });
      var k0 = num(st().tuned);
      await type('+', 0);
      await until(function () { return num(st().tuned) !== k0 && st().phase === 'playing'; }, 4000);
      check('keyboard + zaps (CH+)', num(st().tuned) !== k0, { before: k0, after: num(st().tuned) });
      var k1 = num(st().tuned);
      kbd('keydown', 'PageDown');                      // first press steps and tunes at once
      var firstTuned = num(st().tuned);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', repeat: true, bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', repeat: true, bubbles: true, cancelable: true }));
      var heldCur = num(st().cur), heldTuned = num(st().tuned);
      kbd('keyup', 'PageDown');
      await until(function () { return num(st().tuned) !== heldTuned; }, 4000);
      check('keyboard held PageDown browses, tunes on release',
        heldTuned === firstTuned && heldCur !== heldTuned && num(st().tuned) === heldCur,
        { before: k1, tunedAfterFirstPress: firstTuned, curWhileHeld: heldCur, tunedWhileHeld: heldTuned, tunedAfter: num(st().tuned) });
      await until(function () { return st().phase === 'playing' || st().error; }, 4000);

      // scenarios
      {
        await click('back');
        await click('d1', 60);                         // a channel that is not scrambled
        await until(function () { return num(st().tuned) === 1 && st().phase === 'playing'; }, 5000);
        document.querySelector('[data-scenario="busy"]').click();
        await until(function () { return st().error; }, 3000);
        check('scenario "Tuner belegt" shows TUNERS_BUSY', st().error && st().error.code === 'TUNERS_BUSY',
          { code: st().error && st().error.code, phase: st().phase, stateLine: document.getElementById('st-error').textContent });
        await click('back');
        document.querySelector('[data-scenario="net"]').click();
        await until(function () { return st().error; }, 3000);
        check('scenario "Netzwerk getrennt" shows NETWORK_DOWN', st().error && st().error.code === 'NETWORK_DOWN',
          { code: st().error && st().error.code, phase: st().phase });
        await until(function () { return !st().error && st().phase === 'playing'; }, 8000);
        check('network scenario recovers by itself', !st().error && st().phase === 'playing', { phase: st().phase, error: st().error && st().error.code });
        document.querySelector('[data-scenario="list"]').click();
        await until(function () { return st().error; }, 3000);
        check('scenario "Login-Seite" shows NO_CHANNEL_LIST', st().error && st().error.code === 'NO_CHANNEL_LIST',
          { code: st().error && st().error.code, phase: st().phase });
        await click('back');
        document.querySelector('[data-scenario="enc"]').click();
        await until(function () { return st().error && st().error.code === 'SCRAMBLED'; }, 4000);
        check('scenario "Verschluesselter Sender" shows SCRAMBLED', st().error && st().error.code === 'SCRAMBLED',
          { code: st().error && st().error.code, tuned: num(st().tuned) });
        await click('back');
        await click('d1', 60);
        await until(function () { return num(st().tuned) === 1 && st().phase === 'playing'; }, 5000);
        document.querySelector('[data-scenario="loss"]').click();
        await until(function () { return st().loss > 0; }, 6000);
        check('scenario "Paketverluste" turns loss on', st().loss > 0,
          { loss: st().loss, stateLine: document.getElementById('st-loss').textContent,
            button: document.querySelector('[data-scenario="loss"]').className });
      }

      // reset reloads the app
      var oldApp = appOf();
      document.getElementById('reset').click();
      await sleep(200);
      await until(function () { return appOf() && appOf() !== oldApp && st().phase === 'playing'; }, 6000);
      check('reset loads a fresh app', appOf() !== oldApp && st().loss === 0 && !st().error && st().phase === 'playing',
        { phase: st().phase, loss: st().loss, error: st().error, stateLine: document.getElementById('st-phase').textContent });
      // the state line follows the new app
      await click('list');
      check('state line follows the reloaded app', document.getElementById('st-overlay').textContent === 'list',
        { stateLine: document.getElementById('st-overlay').textContent });
    })().then(function () { return null; }, function (e) { return e; }).then(function (err) {
      var failed = out.filter(function (c) { return !c.ok; }).length;
      var report = { ok: !err && failed === 0, failed: failed, error: err ? String(err && err.message || err) : null, checks: out };
      var pre = document.getElementById('selftest');
      pre.textContent = JSON.stringify(report, null, 1);
      pre.hidden = false;
      document.title = 'selftest:done';
    });
  }

  if (/[?&]selftest=1(&|$)/.test(location.search)) {
    if (document.readyState === 'complete') selftest();
    else window.addEventListener('load', selftest);
  }
})();
