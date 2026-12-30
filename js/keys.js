// SPDX-License-Identifier: GPL-3.0-or-later
// Maps DOM key events (desktop keyboard and Tizen remote key codes) to the store's key names
// and implements the mockup's key repeat rules. Touches only the event and target it is given.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  // Desktop keyboard, exactly the mockup's `onKey` map (plus the Tizen key names as `e.key`).
  var KEY_MAP = {
    ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
    Enter: 'ok', Escape: 'back', Backspace: 'back', PageUp: 'chup', PageDown: 'chdown',
    '+': 'chup', '-': 'chdown',
    i: 'info', I: 'info', e: 'guide', E: 'guide', l: 'list', L: 'list',
    r: 'red', R: 'red', g: 'green', G: 'green', y: 'yellow', Y: 'yellow',
    b: 'blue', B: 'blue', p: 'prech', P: 'prech',
    d: 'diag', D: 'diag',   // technical information page (not in the mockup)
    XF86Back: 'back'
  };

  // Tizen remote key codes (spike/results/tv-platform-report.json, `keys`). What the user's
  // Samsung Smart Remote (Frame 2023) sends, with the key test of 2026-12-19
  // (build/tv/u9/results/keytest*.json) and the user's reports:
  //   measured: OK 13, ◄ 37, ► 39; through the TV's 123 pad: digits 48-57, colours 403-406,
  //             Info 457 (nothing else came from the pad)
  //   reported: ▲ ▼, Back, CH up/down (427/428), the CH rocker pressed = Guide (458); a held
  //             Back ends the app at once (Samsung: a long press of Back/Exit is Exit and
  //             forces the app to terminate, see js/platform.js)
  //   other remotes only: ChannelList, PreviousChannel, MTS, Caption, Teletext, a separate EXIT
  // The functions per key and screen are the key table in js/state.js (KEYMAP).
  var KEY_CODES = {
    37: 'left', 38: 'up', 39: 'right', 40: 'down', 13: 'ok', 10009: 'back',
    427: 'chup', 428: 'chdown',
    403: 'red', 404: 'green', 405: 'yellow', 406: 'blue',
    457: 'info', 458: 'guide', 10073: 'list', 10190: 'prech',
    10200: 'diag',     // Teletext: switches the technical information page on and off
    10195: 'green',    // MTS
    10221: 'yellow',   // Caption
    10182: 'exit'      // Exit: opens the exit dialog (if the TV lets the app see the key at all)
  };
  var i;
  for (i = 0; i <= 9; i++) KEY_CODES[48 + i] = 'd' + i;

  // Key names to register with tizen.tvinputdevice.registerKey (arrows, Enter and Back need none;
  // js/platform.js registers only names that getSupportedKeys() lists, all 24 on the user's TV).
  // Not registered on purpose, so they stay with the TV: the volume keys, Menu, Tools, Source,
  // the media keys including Play/Pause (live TV cannot pause), Search, E-Manual and the app keys.
  // `Exit` is registered so that a separate EXIT key of another remote asks first; the held
  // Back of the Smart Remote ends the app through the TV regardless (js/platform.js).
  var TIZEN_KEYS = [
    // on the user's remote or its 123 pad
    'ChannelUp', 'ChannelDown', 'Guide',
    'ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue', 'Info',
    '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
    // other Samsung remotes
    'ChannelList', 'PreviousChannel', 'MTS', 'Caption', 'Teletext', 'Exit'
  ];

  // Returns the store key name for a keyboard event, or null.
  function fromEvent(e) {
    if (!e || e.ctrlKey || e.altKey || e.metaKey) return null;
    var key = KEY_MAP[e.key];
    if (!key && typeof e.key === 'string' && /^[0-9]$/.test(e.key)) key = 'd' + e.key;
    if (!key && typeof e.keyCode === 'number' && KEY_CODES[e.keyCode]) key = KEY_CODES[e.keyCode];
    return key || null;
  }

  function isMove(key) { return key === 'up' || key === 'down'; }
  function isSide(key) { return key === 'left' || key === 'right'; }
  function isPage(key) { return key === 'chup' || key === 'chdown'; }

  // INFO held this long (auto-repeat keydowns) in the plain TV view acts as the `diag` key; also
  // when its first keydown has opened the channel menu, which the `diag` key closes.
  var HOLD_MS = 1500;

  // Adds keydown/keyup listeners to `target` that drive `store`; returns a detach function.
  // opts.now: clock for the long press (default Date.now).
  function attach(target, store, opts) {
    var clock = (opts && opts.now) || function () { return Date.now(); };
    var hold = null;   // { t0, done } while INFO is held
    function onKeyDown(e) {
      var key = fromEvent(e);
      if (!key) return;
      if (key === 'ok' && e.target && e.target.tagName === 'BUTTON') return;
      e.preventDefault();
      var s = store.getState();
      if (key === 'info') {
        if (!e.repeat || !hold) hold = { t0: clock(), done: false };
        else if (!hold.done && (!s.overlay || s.overlay === 'chan') && clock() - hold.t0 >= HOLD_MS) {
          hold.done = true;
          return store.press('diag');
        }
      }
      var zapKey = isPage(key) || (isMove(key) && !s.overlay && s.set.arrowZap);
      if (e.repeat) {
        if (isMove(key) && s.read && store.screen() === 'read') return store.press(key);   // "Mitlesen": back through the text
        if (zapKey && !s.overlay) return store.press(key, true);   // held zap key: browse, tune on release
        if (s.overlay && (isMove(key) || isPage(key))) return store.press(key);   // focus moves at the repeat rate
        if (s.overlay === 'ttx' && isSide(key)) return store.press(key);   // and so it does along a teletext page
        return;
      }
      store.press(key);
    }
    function onKeyUp(e) {
      var key = fromEvent(e);
      if (key === 'info') hold = null;
      if (key) store.keyUp(key);
    }
    target.addEventListener('keydown', onKeyDown);
    target.addEventListener('keyup', onKeyUp);
    return function detach() {
      target.removeEventListener('keydown', onKeyDown);
      target.removeEventListener('keyup', onKeyUp);
    };
  }

  var keys = { fromEvent: fromEvent, attach: attach, TIZEN_KEYS: TIZEN_KEYS, KEY_MAP: KEY_MAP, KEY_CODES: KEY_CODES, HOLD_MS: HOLD_MS };
  FTV.keys = keys;

  if (typeof module !== 'undefined' && module.exports) module.exports = keys;
})(typeof self !== 'undefined' ? self : this);
