// SPDX-License-Identifier: GPL-3.0-or-later
// The keys and switches around the TV of dev/mock/readalong.html. Dev only, not packaged.
//
//   readalong.html?set=open:true;beside:true;kind:picture&bare=1
//
// set   what FTV.readMock.set (readalong.js) takes, before the keys of boot.js run
// bare  1: the TV alone, for pictures
'use strict';
(function () {
  var q = new URLSearchParams(location.search);
  if (q.get('bare') === '1') document.body.classList.add('is-bare');

  function app() { return document.getElementById('app').contentWindow.FTV; }
  function value(text) { return text === 'true' ? true : text === 'false' ? false : text; }

  window.addEventListener('mock-ready', function () {
    var FTV = app(), read = FTV.readMock, store = FTV.app.store;
    var knobs = Array.prototype.slice.call(document.querySelectorAll('[data-set]'));
    function show() {
      var set = read.get();
      knobs.forEach(function (b) { b.setAttribute('aria-pressed', String(set[b.dataset.set] === value(b.dataset.value))); });
    }
    (q.get('set') || 'open:true').split(';').forEach(function (pair) {
      var p = pair.split(':');
      if (p.length === 2) read.set(p[0], value(p[1]));
    });
    knobs.forEach(function (b) { b.addEventListener('click', function () { read.set(b.dataset.set, value(b.dataset.value)); }); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-key]'), function (b) {
      b.addEventListener('click', function () { store.press(b.dataset.key); store.keyUp(b.dataset.key); });
    });
    read.watch(show);
    show();
  });
})();
