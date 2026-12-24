// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderer "list" (work package U4b, reworked in U7): channel list overlay #ov-list.
// Contract: js/main.js (FTV.ui.register), docs/ui-dom.md, docs/ui-store.md.
// The same overlay is the favourites editor (overlay `favedit`, list `edit`): a title in place
// of the list switch, a star in every row (class `is-edit`).
//
// 11 pre-built rows show the window start = clamp(cur - 5, 0, n - 11) of the current tab.
// The rows form a ring: row k always shows the list entry i with i % 11 === k, placed at
// translateY((i - start) * 76px). Scrolling the window by one entry therefore refills one
// row and moves the others by transform (no new text, no text shaping); a page step (±11)
// refills every row in place. Moving the cursor inside the window changes only `is-sel` and
// the focus bar's transform. Unchanged values are not written (helpers of js/ui/util.js).
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var ui = FTV.ui = FTV.ui || {};

  var ROWS = 11;
  var PITCH = 76;
  var TABS = 4;
  // State fields the row content depends on (besides the cursor and the overlay).
  var DATA = ['listTab', 'set', 'favs', 'tuned', 'channels', 'lists', 'epg', 'now', 'logos'];

  function same(a, b, keys) {
    for (var i = 0; i < keys.length; i++) if (a[keys[i]] !== b[keys[i]]) return false;
    return true;
  }

  // Index of the list entry that row `k` shows for the window starting at `start`.
  function entryOf(k, start) {
    return start + ((k - start) % ROWS + ROWS) % ROWS;
  }

  ui.register('list', function (ctx) {
    var sel = FTV.selectors;
    var rootEl = ctx.byId('ov-list');
    var infoEl = ctx.byId('list-info');
    var emptyEl = ctx.byId('list-empty-text');
    var focusEl = ctx.byId('list-focus');
    var tabEls = [];
    var rows = [];
    var i;
    for (i = 0; i < TABS; i++) tabEls.push(ctx.byId('list-tab-' + i));
    for (i = 0; i < ROWS; i++) {
      var el = ctx.byId('list-row-' + i);
      rows.push({
        el: el,
        num: el.querySelector('.list-num'),
        badge: el.querySelector('.badge'),
        name: el.querySelector('.list-name'),
        now: el.querySelector('.list-now'),
        fill: el.querySelector('.list-prog .fill'),
        entry: -1          // list index the row was filled for (-1: not filled for this data)
      });
    }

    var lst = [];       // channels of the current tab

    // The running programme of a channel: its title and how far it is (0..1), or what is known
    // instead.
    function nowOf(state, c) {
      if (c.enc) return { text: 'Verschlüsselt', frac: -1 };
      var q = sel.programmes(state, c, 1)[0];
      if (!q) return { text: 'Keine Programmdaten', frac: -1 };
      return { text: q.title, frac: Math.min(1, Math.max(0, (state.now - q.start) / (q.end - q.start))) };
    }

    function fillHeader(state) {
      var tabs = sel.tabs(state.set);
      for (var t = 0; t < TABS; t++) {
        ui.setText(tabEls[t], tabs[t] ? sel.tabLabel(tabs[t]) : '');
        ui.setClass(tabEls[t], 'is-active', tabs[t] === state.listTab);
      }
      var edit = state.listTab === 'edit';
      ui.setClass(rootEl, 'is-edit', edit);
      if (edit) {
        var favs = sel.listFor(state, 'fav').length;
        ui.setText(infoEl, favs === 1 ? '1 Favorit' : favs + ' Favoriten');
      } else ui.setText(infoEl, lst.length + ' Sender');
      ui.setClass(rootEl, 'is-empty', lst.length === 0);
      // the empty favourites list offers the editor (OK)
      ui.setClass(rootEl, 'is-empty-fav', lst.length === 0 && state.listTab === 'fav');
      ui.setText(emptyEl, state.listTab === 'fav' ? 'Noch keine Favoriten.' : 'Keine Sender in dieser Liste.');
    }

    function fillRow(state, r, c) {
      ui.setClass(r.el, 'is-off', !c);
      if (!c) return;
      ui.setText(r.num, c.num);
      ui.setTile(r.badge, state, c, true);
      ui.setText(r.name, c.name);
      var now = nowOf(state, c);
      ui.setText(r.now, now.text);
      ui.setClass(r.el, 'is-noprog', now.frac < 0);
      if (now.frac >= 0) ui.setTransform(r.fill, 'scaleX(' + now.frac.toFixed(3) + ')');
      ui.setClass(r.el, 'is-tuned', c.id === state.tuned);
      ui.setClass(r.el, 'is-playing', c.id === state.tuned);
      ui.setClass(r.el, 'is-enc', !!c.enc);
      ui.setClass(r.el, 'is-fav', !!state.favs[c.id]);
    }

    return function render(state, prev) {
      if (state.overlay !== 'list' && state.overlay !== 'favedit') { ui.show(rootEl, false); return; }
      var wasOpen = prev !== null && (prev.overlay === 'list' || prev.overlay === 'favedit');
      var dataSame = wasOpen && same(state, prev, DATA);
      if (dataSame && state.listCur === prev.listCur) return;

      var j;
      if (!dataSame) {
        lst = sel.listFor(state, state.listTab);
        fillHeader(state);
        for (j = 0; j < ROWS; j++) rows[j].entry = -1;
      }
      var n = lst.length;
      var cur = n ? Math.max(0, Math.min(state.listCur, n - 1)) : 0;
      var start = Math.max(0, Math.min(cur - 5, n - ROWS));
      for (j = 0; j < ROWS; j++) {
        var r = rows[j], e = entryOf(j, start);
        if (r.entry !== e) { fillRow(state, r, lst[e]); r.entry = e; }
        ui.setTransform(r.el, 'translateY(' + (e - start) * PITCH + 'px)');
        ui.setClass(r.el, 'is-sel', n > 0 && e === cur);
      }
      ui.setTransform(focusEl, 'translateY(' + (cur - start) * PITCH + 'px)');
      ui.show(rootEl, true);
    };
  });
})(typeof self !== 'undefined' ? self : this);
