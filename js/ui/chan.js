// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderer "chan": the channel menu (#ov-chan) above the infobar: teletext, subtitles,
// "Mitlesen", sound, picture format, favourite. Contract: js/main.js (FTV.ui.register), docs/ui-dom.md,
// docs/ui-store.md. The infobar itself, which stays on the screen under it, is js/ui/osd.js.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var ui = FTV.ui = FTV.ui || {};

  var ROWS = 6, PITCH = 72;
  var DATA = ['chanRow', 'opts', 'tracks', 'cur', 'channels', 'favs', 'phase', 'read'];

  function same(a, b, keys) {
    for (var i = 0; i < keys.length; i++) if (a[keys[i]] !== b[keys[i]]) return false;
    return true;
  }

  ui.register('chan', function (ctx) {
    var sel = FTV.selectors;
    var rootEl = ctx.byId('ov-chan');
    var focusEl = ctx.byId('chan-focus');
    var rows = [];
    for (var i = 0; i < ROWS; i++) {
      var el = ctx.byId('chan-row-' + i);
      rows.push({ el: el, label: el.querySelector('.opt-label'), val: el.querySelector('.opt-val') });
    }

    return function render(state, prev) {
      if (state.overlay !== 'chan' || state.exited) { ui.show(rootEl, false); return; }
      if (prev !== null && prev.overlay === 'chan' && !prev.exited && same(state, prev, DATA)) return;

      var data = sel.chanRows(state), at = sel.chanIndex(state);
      for (var j = 0; j < ROWS; j++) {
        var d = data[j];
        ui.setClass(rows[j].el, 'is-off', !d);
        if (!d) continue;
        ui.setText(rows[j].label, d.label);
        ui.setText(rows[j].val, !d.values ? '' : d.values[d.at] === undefined ? d.values[0] : d.values[d.at]);
        ui.setClass(rows[j].el, 'is-go', !d.values);
        ui.setClass(rows[j].el, 'is-sel', j === at);
      }
      ui.setTransform(focusEl, 'translateY(' + at * PITCH + 'px)');
      ui.show(rootEl, true);
    };
  });
})(typeof self !== 'undefined' ? self : this);
