// SPDX-License-Identifier: GPL-3.0-or-later
// Key robot of the desktop run of E3 round A (dev/e3/desktop.js; never packaged for the TV).
// Reads window.FTV_E3_STATE() of dev/e3/tv-run.js and presses ▲ ▼ OK (keydown on document,
// as the TV delivers them) like a person would: starts, cuts the listening short where OK is
// allowed, answers by the script below, plays one case again (r1-adts), shows the picture
// without text once (wedotv), skips one case (lilo), presses Back and an early OK once (both
// ignored), and closes the app on "Fertig". Loaded only when FTV_E3.demo === 'keys'. With
// FTV_E3.demoReload = '<case id>' it reloads the page once while that case plays (the app
// closed and opened again: the run must go on with the case).
(function () {
  'use strict';
  if (!window.FTV_E3 || window.FTV_E3.demo !== 'keys') return;
  var SCRIPT = {
    'r1-pass#1': { sound: 'none' },
    'r1-adts#1': { sound: 'repeat' },
    'r1-adts#2': { sound: 'good' },
    'r1-adts2#1': { sound: 'faulty' },
    'r2-adts#1': { sound: 'good' },
    'wedotv#1': { soundTv: 'good', pictureOk: ['blank', 'ok'] },
    'qvc-1s#1': { dropouts: 'rare', interlace: 'no', proportions: 'right' },
    'qvc-2s#1': { dropouts: 'none', compare: 'better' },
    'lilo#1': { interlace: 'skip' }
  };
  var asked = {};       // case#attempt:q -> times shown; '#'+seq -> which time this screen is
  var seen = {};        // screen seq -> handled
  var extras = { back: false, earlyOk: false };
  var pressed = [];
  function key(code) {
    pressed.push([Date.now(), code]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Unidentified', keyCode: code, which: code, bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Unidentified', keyCode: code, which: code, bubbles: true, cancelable: true }));
  }
  window.FTV_E3_DEMO = { pressed: pressed };

  function step() {
    var s = window.FTV_E3_STATE ? window.FTV_E3_STATE() : null;
    if (!s) return;
    var age = Date.now() - (s.at || 0);
    if (s.name === 'intro') {
      if (age > 600 && !seen[s.seq]) { seen[s.seq] = true; key(13); }
      return;
    }
    if (s.name === 'watch') {
      var reload = window.FTV_E3.demoReload;
      if (reload && s.caseId === reload && age > 300) {
        var done = false;
        try { done = sessionStorage.getItem('ftv.e3.demo.reloaded') === '1'; sessionStorage.setItem('ftv.e3.demo.reloaded', '1'); } catch (e) { done = true; }
        if (!done) { location.reload(); return; }
      }
      if (!extras.back && age > 300) { extras.back = true; key(10009); return; }
      if (!extras.earlyOk && age > 500 && s.okInMs > 300) { extras.earlyOk = true; key(13); return; }
      if (s.okInMs === 0 && !seen[s.seq] && age > 200) { seen[s.seq] = true; key(13); }
      return;
    }
    if (s.name === 'ask' || s.name === 'error') {
      if (age < 500 || seen[s.seq]) return;
      var want;
      if (s.name === 'error') want = 'next';
      else {
        var k = s.caseId + '#' + s.attempt;
        var spec = (SCRIPT[k] || {})[s.q];
        var qk = k + ':' + s.q;
        if (asked['#' + s.seq] === undefined) { asked[qk] = (asked[qk] || 0) + 1; asked['#' + s.seq] = asked[qk]; }
        var n = asked['#' + s.seq];
        want = Array.isArray(spec) ? spec[Math.min(n - 1, spec.length - 1)] : spec || s.items[0];
      }
      var target = s.items.indexOf(want);
      if (target < 0) target = 0;
      if (s.sel === target) { seen[s.seq] = true; key(13); return; }
      key(s.sel < 0 || s.sel < target ? 40 : 38);
      return;
    }
    if (s.name === 'done') {
      if (s.report !== undefined && age > 1500 && !seen[s.seq]) { seen[s.seq] = true; key(13); }
    }
  }
  window.addEventListener('load', function () { setInterval(step, 120); });
})();
