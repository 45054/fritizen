// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderer "help" (work package U9): the key help (#ov-help), one page per screen. The
// pages are FTV.createStore.HELP_PAGES, built from the key table that also drives the key router
// (js/state.js KEYMAP), so the help cannot disagree with what the keys do. Left: the six base
// keys; right: the shortcuts of the user's remote (CH rocker) and of the TV's 123 pad.
// Contract: js/main.js (FTV.ui.register), docs/ui-dom.md, docs/ui-store.md.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var ui = FTV.ui = FTV.ui || {};

  var BASE_ROWS = 6, EXTRA_ROWS = 11;

  ui.register('help', function (ctx) {
    var pages = (FTV.createStore && FTV.createStore.HELP_PAGES) || [];
    var rootEl = ctx.byId('ov-help');
    var pageEl = ctx.byId('help-page');
    var countEl = ctx.byId('help-count');
    function rowsOf(prefix, n) {
      var out = [];
      for (var i = 0; i < n; i++) {
        var el = ctx.byId(prefix + i);
        out.push({ el: el, key: el.querySelector('.help-key'), text: el.querySelector('.help-text') });
      }
      return out;
    }
    var base = rowsOf('help-b-', BASE_ROWS);
    var extra = rowsOf('help-x-', EXTRA_ROWS);

    function fill(rows, data) {
      for (var i = 0; i < rows.length; i++) {
        var d = data[i];
        ui.setClass(rows[i].el, 'is-off', !d);
        if (!d) continue;
        ui.setText(rows[i].key, d.label);
        ui.setText(rows[i].text, d.text);
      }
    }

    return function render(state, prev) {
      if (state.overlay !== 'help' || state.exited || !pages.length) { ui.show(rootEl, false); return; }
      if (prev !== null && prev.overlay === 'help' && !prev.exited && prev.helpPage === state.helpPage) return;
      var i = Math.max(0, Math.min(state.helpPage, pages.length - 1)), pg = pages[i];
      ui.setText(pageEl, pg.title);
      ui.setText(countEl, (i + 1) + ' / ' + pages.length);
      fill(base, pg.base);
      fill(extra, pg.extra);
      ui.setClass(rootEl, 'is-noextra', pg.extra.length === 0);
      ui.show(rootEl, true);
    };
  });
})(typeof self !== 'undefined' ? self : this);
