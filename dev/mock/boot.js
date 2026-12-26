// SPDX-License-Identifier: GPL-3.0-or-later
// Mockup page, the outer part: loads the mockup layer into the app's document, fits the TV-sized
// frame into the window (or into #screen, when the page has one) and can press keys from the
// URL. Dev only, not packaged. The layer is <name>.css and <name>.js, the name from this script's
// `data-layer` ("mock" without one).
//
//   index.html?keys=<script>&step=<ms>&fade=0&scene=<url>
//
// keys    comma-separated steps, run in order after the first channel plays:
//           <key>        a store key name (docs/ui-store.md): right, down, ok, back, d1, ...
//           <key>*<n>    the key n times
//           wait:<ms>    pause
//           tune:<num>   the channel with this number
// events=1  the keys go in as keyboard events on this page (the way a typed key goes),
//         not straight to the store
// step    pause after each key in ms (default 150)
// fade=0  no transitions and animations (for pictures)
// scene   URL of a still picture that stands in for the TV picture (default: a gradient);
//         scene=0: black
//
// When the keys have run: document.title = 'drive:done' and #drive-report holds
// { ok, errors, state: { overlay, tuned } }. Pictures: tools/screenshot.sh.
'use strict';
(function () {
  var q = new URLSearchParams(location.search);
  var layer = document.currentScript.getAttribute('data-layer') || 'mock';
  var frame = document.getElementById('app');
  var scaler = document.getElementById('scaler');
  var step = parseInt(q.get('step') || '150', 10);
  var errors = [];

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function fit() {
    var box = document.getElementById('screen');
    var w = box ? box.clientWidth : window.innerWidth, h = box ? box.clientHeight : window.innerHeight;
    var k = Math.min(w / 1920, h / 1080);
    scaler.style.transform = 'scale(' + k + ')';
    scaler.style.marginLeft = Math.max(0, (w - 1920 * k) / 2) + 'px';
  }
  window.addEventListener('resize', fit);
  fit();

  function load(doc, src) {
    return new Promise(function (resolve, reject) {
      var s = doc.createElement('script');
      s.src = new URL(src, location.href).href;
      s.onload = resolve;
      s.onerror = function () { reject(new Error('cannot load ' + src)); };
      doc.body.appendChild(s);
    });
  }

  // The app's page allows no inline styles (its Content-Security-Policy): rules come as files,
  // single values through the element's style object.
  function sheet(doc, name) {
    var link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL(name, location.href).href;
    doc.head.appendChild(link);
  }
  function dress(doc) {
    sheet(doc, layer + '.css');
    if (q.get('fade') === '0') sheet(doc, 'still.css');
    var scene = q.get('scene');
    if (scene === '0') return;
    var div = doc.createElement('div');
    div.id = 'mk-scene';
    var video = doc.getElementById('video');
    video.parentNode.insertBefore(div, video.nextSibling);
    if (scene) div.style.backgroundImage = 'url("' + new URL(scene, location.href).href.replace(/"/g, '%22') + '")';
  }

  // keys typed while the outer page has the focus go to the app all the same
  function forward(w) {
    ['keydown', 'keyup'].forEach(function (type) {
      window.addEventListener(type, function (e) {
        if (!w.FTV.keys.fromEvent(e)) return;
        e.preventDefault();
        w.document.dispatchEvent(new w.KeyboardEvent(type, {
          key: e.key, code: e.code, keyCode: e.keyCode, which: e.keyCode, repeat: e.repeat,
          bubbles: true, cancelable: true
        }));
      });
    });
  }

  // a store key name as the keyboard's key (js/keys.js)
  var TYPED = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', ok: 'Enter', back: 'Escape',
    chup: 'PageUp', chdown: 'PageDown', info: 'i', red: 'r', green: 'g', yellow: 'y', blue: 'b', guide: 'e' };
  function type(name) {
    var key = /^d[0-9]$/.test(name) ? name.charAt(1) : TYPED[name];
    if (!key) throw new Error('no keyboard key for ' + name);
    ['keydown', 'keyup'].forEach(function (t) {
      window.dispatchEvent(new KeyboardEvent(t, { key: key, bubbles: true, cancelable: true }));
    });
  }

  function parse(text) {
    var out = [];
    (text || '').split(',').forEach(function (tok) {
      tok = tok.trim();
      if (!tok) return;
      var m = /^(.*?)\*(\d+)$/.exec(tok);
      out.push({ tok: m ? m[1] : tok, n: m ? parseInt(m[2], 10) : 1 });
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
    dress(w.document);
    await load(w.document, layer + '.js');
    window.dispatchEvent(new Event('mock-ready'));
    forward(w);

    t0 = Date.now();
    while (app.store.getState().phase !== 'playing' && Date.now() - t0 < 4000) await sleep(20);
    var steps = parse(q.get('keys'));
    for (var i = 0; i < steps.length; i++) {
      var s = steps[i];
      var c = s.tok.indexOf(':');
      var kind = c > 0 ? s.tok.slice(0, c) : '';
      var arg = c > 0 ? s.tok.slice(c + 1) : '';
      if (kind === 'wait') { await sleep(parseInt(arg, 10)); continue; }
      if (kind === 'tune') {
        var st = app.store.getState();
        var id = Object.keys(st.channels).filter(function (k) { return st.channels[k].num === parseInt(arg, 10); })[0];
        if (!id) throw new Error('no channel with number ' + arg);
        app.store.zapTo(id);
        await sleep(step);
        continue;
      }
      for (var k = 0; k < s.n; k++) {
        if (q.get('events') === '1') type(s.tok);
        else { app.store.press(s.tok); app.store.keyUp(s.tok); }
        await sleep(step);
      }
    }
    var end = app.store.getState();
    return { overlay: end.overlay, tuned: end.tuned };
  }

  function finish(ok, state, err) {
    document.getElementById('drive-report').textContent = JSON.stringify({
      ok: ok, errors: err ? errors.concat([String(err && err.message || err)]) : errors, state: state || null
    }, null, 1);
    window.driveDone = true;
    document.title = 'drive:done';
  }

  function start() { run().then(function (st) { finish(errors.length === 0, st); }, function (e) { finish(false, null, e); }); }
  if (frame.contentDocument && frame.contentDocument.readyState === 'complete' && frame.contentWindow.FTV) start();
  else frame.addEventListener('load', start);
})();
