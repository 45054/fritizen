// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderers "menu" and "pick" (work package U9): the main menu (#ov-menu, Back in the
// plain TV picture) and the channel number chosen with the arrow keys (#ov-pick).
// Contract: js/main.js (FTV.ui.register), docs/ui-dom.md, docs/ui-store.md.
//
// Menu: 11 pre-built rows; the labels and the one value come from FTV.selectors.menuRows and
// are written only when they change (opening the menu, a switch). A step moves the focus bar
// (transform) and the `is-sel` class of two rows, nothing else.
// Picker: three digits; a step changes one digit's text or moves the focus box (transform).
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var ui = FTV.ui = FTV.ui || {};

  var ROWS = 11, PITCH = 64;
  var MENU_DATA = ['tuned', 'channels', 'favs', 'set', 'epg', 'now', 'logos'];
  var PICK_PITCH = 84;
  var PICK_DATA = ['pick', 'channels', 'lists', 'set'];

  function same(a, b, keys) {
    for (var i = 0; i < keys.length; i++) if (a[keys[i]] !== b[keys[i]]) return false;
    return true;
  }

  ui.register('menu', function (ctx) {
    var sel = FTV.selectors;
    var rootEl = ctx.byId('ov-menu');
    var focusEl = ctx.byId('menu-focus');
    var badgeEl = ctx.byId('menu-badge'), chanEl = ctx.byId('menu-chan'), nowEl = ctx.byId('menu-now');
    var rows = [];
    for (var i = 0; i < ROWS; i++) {
      var el = ctx.byId('menu-row-' + i);
      rows.push({ el: el, use: el.querySelector('use'), key: '', label: el.querySelector('.menu-label'), val: el.querySelector('.menu-val') });
    }

    // the head: what plays now
    function fillHead(state) {
      var c = state.tuned && state.channels ? state.channels[state.tuned] : null;
      ui.setTile(badgeEl, state, c, true);
      ui.setText(chanEl, c ? c.name : 'Fritizen');
      var q = c ? sel.programmes(state, c, 1)[0] : null;
      ui.setText(nowEl, q ? q.title : '');
      ui.setClass(rootEl, 'is-fav', !!(c && state.favs[c.id]));
    }

    return function render(state, prev) {
      if (state.overlay !== 'menu' || state.exited) { ui.show(rootEl, false); return; }
      var wasOpen = prev !== null && prev.overlay === 'menu' && !prev.exited;
      if (wasOpen && same(state, prev, MENU_DATA) && state.menuRow === prev.menuRow) return;
      if (!wasOpen || !same(state, prev, MENU_DATA)) {
        var data = sel.menuRows(state);
        fillHead(state);
        for (var j = 0; j < ROWS; j++) {
          var d = data[j];
          ui.setClass(rows[j].el, 'is-off', !d);
          if (!d) continue;
          if (rows[j].key !== d.icon) { rows[j].key = d.icon; rows[j].use.setAttribute('href', '#m-' + d.icon); }
          ui.setClass(rows[j].el, 'is-group', !!d.group);
          ui.setText(rows[j].label, d.label);
          ui.setText(rows[j].val, d.value);
        }
      }
      for (var k = 0; k < ROWS; k++) ui.setClass(rows[k].el, 'is-sel', k === state.menuRow);
      ui.setTransform(focusEl, 'translateY(' + state.menuRow * PITCH + 'px)');
      ui.show(rootEl, true);
    };
  });

  ui.register('pick', function (ctx) {
    var sel = FTV.selectors;
    var rootEl = ctx.byId('ov-pick');
    var focusEl = ctx.byId('pick-focus');
    var nameEl = ctx.byId('pick-name');
    var digitEls = [ctx.byId('pick-d0'), ctx.byId('pick-d1'), ctx.byId('pick-d2')];

    return function render(state, prev) {
      var p = state.pick;
      if (state.overlay !== 'pick' || !p || state.exited) { ui.show(rootEl, false); return; }
      if (prev !== null && prev.overlay === 'pick' && same(state, prev, PICK_DATA)) return;
      for (var i = 0; i < 3; i++) {
        ui.setText(digitEls[i], p.digits.charAt(i));
        ui.setClass(digitEls[i], 'is-sel', i === p.pos);
      }
      ui.setTransform(focusEl, 'translateX(' + p.pos * PICK_PITCH + 'px)');
      var c = sel.pickMatch(state);
      ui.setText(nameEl, c ? c.name : 'Kein Sender mit Nummer ' + sel.pickNumber(state));
      ui.setClass(nameEl, 'is-warn', !c);
      ui.show(rootEl, true);
    };
  });
})(typeof self !== 'undefined' ? self : this);
