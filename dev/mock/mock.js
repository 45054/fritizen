// SPDX-License-Identifier: GPL-3.0-or-later
// Mockup of the radio text: a layer over the real app running against the mock engine, to try
// how it looks before it is built into the app. It runs inside the app's document
// (dev/mock/boot.js loads it) and leaves the app's code and keys alone. Dev only, not packaged.
//
// What is different from the app: on the radio screen, under the station's name, stands what
// the station sends with the sound: title and artist where it sends RadioText Plus, one line
// otherwise (RADIO_TEXT, samples).
(function (root) {
  'use strict';
  var FTV = root.FTV, doc = root.document;
  var store = FTV.app.store;

  // samples of what stations send; the other radio channels send none here
  var RADIO_TEXT = {
    'BAYERN 3': { title: 'Dance Monkey', artist: 'Tones And I' },
    '1LIVE': { title: 'Blinding Lights', artist: 'The Weeknd' },
    'NDR 2 NDS': { text: 'NDR 2 - ndr.de/ndr2' },
    'Dlf': { text: 'Informationen am Abend' }
  };

  var box = doc.createElement('div');
  box.id = 'mk-rt';
  box.innerHTML = '<div id="mk-rt-title"></div><div id="mk-rt-sub"></div>';
  var line = doc.getElementById('radio-line');
  line.parentNode.insertBefore(box, line.nextSibling);
  var radio = doc.getElementById('ov-radio');
  var title = doc.getElementById('mk-rt-title'), sub = doc.getElementById('mk-rt-sub');

  function render() {
    var s = store.getState();
    var c = s.tuned && s.channels ? s.channels[s.tuned] : null;
    var rt = c && c.kind === 'radio' ? RADIO_TEXT[c.name] : null;
    radio.classList.toggle('mk-has-rt', !!rt);
    if (!rt) return;
    box.classList.toggle('is-plain', !rt.title);
    title.textContent = rt.title || '';
    sub.textContent = rt.title ? rt.artist || '' : rt.text;
  }

  store.subscribe(render);
  render();
})(typeof self !== 'undefined' ? self : this);
