// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderers "settings" (work package U4b): the setting rows and the description
// card, #ov-settings; and "addr": the entry of the FRITZ!Box address, #ov-addr, opened from the
// first settings row. Contract: js/main.js (FTV.ui.register), docs/ui-dom.md, docs/ui-store.md.
//
// Address entry: twelve digits in four groups; a step changes one digit's text or moves the
// focus box (transform), and the line below says which address OK would take, or why not.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var ui = FTV.ui = FTV.ui || {};

  var ROWS = 11, PITCH = 64;
  var DATA = ['setRow', 'set', 'order'];
  var ADDR_DIGITS = 12, ADDR_PITCH = 64, ADDR_GROUP = 28;

  function same(a, b, keys) {
    for (var i = 0; i < keys.length; i++) if (a[keys[i]] !== b[keys[i]]) return false;
    return true;
  }

  ui.register('settings', function (ctx) {
    var sel = FTV.selectors;
    var rootEl = ctx.byId('ov-settings');
    var focusEl = ctx.byId('set-focus');
    var descEl = ctx.byId('set-desc');
    var rows = [];
    for (var i = 0; i < ROWS; i++) {
      var el = ctx.byId('set-row-' + i);
      rows.push({ el: el, label: el.querySelector('.set-label'), val: el.querySelector('.set-val') });
    }

    return function render(state, prev) {
      if (state.overlay !== 'settings') { ui.show(rootEl, false); return; }
      if (prev !== null && prev.overlay === 'settings' && same(state, prev, DATA)) return;

      var data = sel.setRows(state);
      for (var j = 0; j < ROWS; j++) {
        var d = data[j];
        ui.setText(rows[j].label, d.label);
        ui.setText(rows[j].val, d.values[sel.setIdx(state, d.key)]);
        ui.setClass(rows[j].el, 'is-sel', j === state.setRow);
        ui.setClass(rows[j].el, 'is-go', d.values.length === 1);   // nothing to step through: OK opens something
      }
      var cur = Math.max(0, Math.min(state.setRow, ROWS - 1));
      ui.setTransform(focusEl, 'translateY(' + cur * PITCH + 'px)');
      ui.setText(descEl, data[cur].desc);
      ui.show(rootEl, true);
    };
  });

  // "Über Fritizen": static text (index.html); only the version is written, once.
  ui.register('about', function (ctx) {
    var rootEl = ctx.byId('ov-about');
    ui.setText(ctx.byId('about-version'), (FTV.createStore && FTV.createStore.VERSION) || 'Fritizen');
    return function render(state, prev) {
      var on = state.overlay === 'about' && !state.exited;
      if (prev !== null && on === (prev.overlay === 'about' && !prev.exited)) return;
      ui.show(rootEl, on);
    };
  });

  ui.register('addr', function (ctx) {
    var sel = FTV.selectors;
    var rootEl = ctx.byId('ov-addr');
    var focusEl = ctx.byId('addr-focus');
    var noteEl = ctx.byId('addr-note');
    var digitEls = [];
    for (var i = 0; i < ADDR_DIGITS; i++) digitEls.push(ctx.byId('addr-d' + i));

    return function render(state, prev) {
      var a = state.addr;
      if (state.overlay !== 'addr' || !a || state.exited) { ui.show(rootEl, false); return; }
      if (prev !== null && prev.overlay === 'addr' && prev.addr === a && !prev.exited) return;
      for (var j = 0; j < ADDR_DIGITS; j++) {
        ui.setText(digitEls[j], a.digits.charAt(j));
        ui.setClass(digitEls[j], 'is-sel', j === a.pos);
      }
      ui.setTransform(focusEl, 'translateX(' + (a.pos * ADDR_PITCH + Math.floor(a.pos / 3) * ADDR_GROUP) + 'px)');
      var c = sel.addrCheck(state);
      ui.setText(noteEl, c.ok ? 'Adresse: ' + c.text : c.why);
      ui.setClass(noteEl, 'is-warn', !c.ok);
      ui.show(rootEl, true);
    };
  });
})(typeof self !== 'undefined' ? self : this);
