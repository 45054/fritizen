// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderer "numpad" (work package U4a): direct channel number entry (#ov-digits).
// Contract: js/main.js (FTV.ui.register), docs/ui-dom.md, docs/ui-store.md.
// Rules of the mockup's renderVals(): `dg`, `showDigits` (digits typed and no overlay open).
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  var DEPS = ['digits', 'overlay', 'exited', 'channels', 'lists', 'set'];

  function differs(s, p, keys) {
    if (!p) return true;
    for (var i = 0; i < keys.length; i++) if (s[keys[i]] !== p[keys[i]]) return true;
    return false;
  }

  FTV.ui.register('numpad', function (ctx) {
    var ui = FTV.ui, sel = FTV.selectors;
    var box = ctx.byId('ov-digits');
    var text = ctx.byId('dg-text');
    var name = ctx.byId('dg-name');

    return function render(s, p) {
      if (!differs(s, p, DEPS)) return;
      var digits = s.digits || '';
      var open = digits !== '' && !s.overlay && !s.exited;
      if (!open) {
        ui.show(box, false);
        return;
      }
      var match = null, list = sel.visible(s);
      for (var i = 0; i < list.length; i++) {
        if (String(list[i].num) === digits) { match = list[i]; break; }
      }
      // "1 2 –": typed digits, padded with en dashes to three places
      ui.setText(text, (digits + '–––').slice(0, 3).split('').join(' '));
      ui.setText(name, match ? match.name : (digits.length === 3 ? 'Kein Sender' : '…'));
      ui.show(box, true);
    };
  });
})(typeof self !== 'undefined' ? self : this);
