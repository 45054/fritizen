// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderer "epg" (work package U4b): programme guide overlay #ov-epg.
// Contract: js/main.js (FTV.ui.register), docs/ui-dom.md, docs/ui-store.md.
//
// Head: the list switch (the guide's own list, `epgTab`).
// Left: 11 channel rows (name and the running programme), window start = clamp(cur - 5, 0,
// n - 11). The rows form a ring like the channel list (js/ui/list.js): row k shows the entry
// i with i % 11 === k at translateY((i - start) * 76px), so scrolling by one entry refills
// one row.
// Right: up to 8 programmes of the channel under the cursor, the detail card (with the marks of
// the programme, js/ui/marks.js), or the "no data" box. The light focus bar is on the channel, or with `epgPane` (root class `is-pane`)
// on a programme; the channel then keeps a quiet tint.
// Text is refilled through the helpers of js/ui/util.js
// (unchanged values are not written).
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var ui = FTV.ui = FTV.ui || {};

  var CH_ROWS = 11, CH_PITCH = 76, GP_ROWS = 8, GP_PITCH = 66, TABS = 4;
  // State fields the channel rows (and everything derived from the list) depend on.
  var DATA = ['epgTab', 'set', 'lists', 'channels', 'favs', 'epg', 'now', 'logos'];

  function same(a, b, keys) {
    for (var i = 0; i < keys.length; i++) if (a[keys[i]] !== b[keys[i]]) return false;
    return true;
  }

  ui.register('epg', function (ctx) {
    var sel = FTV.selectors;
    var rootEl = ctx.byId('ov-epg');
    var emptyEl = ctx.byId('epg-empty');
    var tabEls = [];
    var clockEl = ctx.byId('epg-clock');
    var sweepTextEl = ctx.byId('epg-sweep-text');
    var sweepFillEl = ctx.byId('epg-sweep-fill');
    var chanFocus = ctx.byId('epg-chan-focus');
    var progFocus = ctx.byId('epg-prog-focus');
    var dTitle = ctx.byId('epg-d-title');
    var dMeta = ctx.byId('epg-d-meta');
    var dMarks = ctx.byId('epg-d-marks');
    var dDesc = ctx.byId('epg-d-desc');
    var noneText = ctx.byId('epg-none-text');
    var chans = [];
    var progs = [];
    var i;
    for (i = 0; i < TABS; i++) tabEls.push(ctx.byId('epg-tab-' + i));
    for (i = 0; i < CH_ROWS; i++) {
      var ce = ctx.byId('gc-row-' + i);
      chans.push({
        el: ce,
        num: ce.querySelector('.gc-num'),
        badge: ce.querySelector('.badge'),
        name: ce.querySelector('.gc-name'),
        status: ce.querySelector('.gc-status'),
        entry: -1          // list index the row was filled for (-1: not filled for this data)
      });
    }
    for (i = 0; i < GP_ROWS; i++) {
      var pe = ctx.byId('gp-row-' + i);
      progs.push({
        el: pe,
        time: pe.querySelector('.gp-time'),
        title: pe.querySelector('.gp-title')
      });
    }

    var el = [];         // channels of the guide list

    function minutes(q) { return Math.round((q.end - q.start) / 60000); }

    function fillChan(state, r, c) {
      ui.setClass(r.el, 'is-off', !c);
      if (!c) return;
      var now = c.enc ? null : sel.programmes(state, c, 1)[0];
      ui.setText(r.num, c.num);
      ui.setTile(r.badge, state, c, true);
      ui.setText(r.name, c.name);
      ui.setText(r.status, c.enc ? 'Verschlüsselt' : (now ? now.title : 'Keine Programmdaten'));
      ui.setClass(r.status, 'is-warn', !now);
    }

    // Ring placement (see the file comment); refills only rows whose entry changed.
    function placeChans(state, start, cur) {
      for (var j = 0; j < CH_ROWS; j++) {
        var r = chans[j], e = start + ((j - start) % CH_ROWS + CH_ROWS) % CH_ROWS;
        if (r.entry !== e) { fillChan(state, r, el[e]); r.entry = e; }
        ui.setTransform(r.el, 'translateY(' + (e - start) * CH_PITCH + 'px)');
        ui.setClass(r.el, 'is-sel', el.length > 0 && e === cur);
      }
    }

    function fillHead(state) {
      var tabs = sel.tabs(state.set);
      for (var t = 0; t < TABS; t++) {
        ui.setText(tabEls[t], tabs[t] ? sel.tabLabel(tabs[t]) : '');
        ui.setClass(tabEls[t], 'is-active', tabs[t] === state.epgTab);
        // a list without channels is passed over by ◄
        ui.setClass(tabEls[t], 'is-none', !!tabs[t] && tabs[t] !== state.epgTab && sel.listFor(state, tabs[t]).length === 0);
      }
      ui.setText(clockEl, FTV.fmtTime(state.now));
      ui.setClass(rootEl, 'is-empty', el.length === 0);
      ui.setText(emptyEl, state.epgTab === 'fav' ? 'Noch keine Favoriten.' : 'Keine Sender in dieser Liste.');
    }

    function fillProgs(state, ec) {
      var eps = ec ? sel.programmes(state, ec, GP_ROWS) : [];
      var ei = Math.min(state.epgProg, Math.max(0, eps.length - 1));
      var sp = eps[ei];
      ui.setClass(rootEl, 'is-nodata', eps.length === 0);
      for (var j = 0; j < GP_ROWS; j++) {
        var r = progs[j], q = eps[j];
        ui.setClass(r.el, 'is-off', !q);
        if (!q) { ui.setClass(r.el, 'is-sel', false); ui.setClass(r.el, 'is-running', false); continue; }
        ui.setText(r.time, FTV.fmtTime(q.start) + ' – ' + FTV.fmtTime(q.end));
        ui.setText(r.title, q.title);
        ui.setClass(r.el, 'is-sel', j === ei);
        ui.setClass(r.el, 'is-running', q.start <= state.now);
      }
      ui.setTransform(progFocus, 'translateY(' + ei * GP_PITCH + 'px)');
      if (sp) {
        ui.setText(dTitle, sp.title);
        ui.setText(dMeta, FTV.fmtTime(sp.start) + ' – ' + FTV.fmtTime(sp.end) + ' · ' + minutes(sp) +
          ' Min · ' + ec.name);
        ui.setMarks(dMarks, sp);
        ui.setText(dDesc, sp.desc);
      } else {
        ui.setText(dTitle, '');
        ui.setText(dMeta, '');
        ui.setMarks(dMarks, null);
        ui.setText(dDesc, '');
      }
      // The "no data" text is only visible (and only filled) when there are no programmes.
      if (!eps.length) {
        ui.setText(noneText, ec ? 'Für ' + ec.name + ' liegen noch keine Programmdaten vor. ' +
          'Sie kommen mit dem Sender, sobald er läuft – oder für alle Sender auf einmal: im Menü „Programmdaten laden“.' : '');
      }
    }

    function fillSweep(sw) {
      ui.setClass(rootEl, 'is-sweep', !!sw);
      if (!sw) return;
      var frac = sw.total > 0 ? Math.max(0, Math.min(1, sw.index / sw.total)) : 0;
      ui.setText(sweepTextEl, 'Programmdaten ' + (sw.index + 1) + '/' + sw.total);
      ui.setTransform(sweepFillEl, 'scaleX(' + frac.toFixed(3) + ')');
    }

    return function render(state, prev) {
      if (state.overlay !== 'epg') { ui.show(rootEl, false); return; }
      var wasOpen = prev !== null && prev.overlay === 'epg';
      var listSame = wasOpen && same(state, prev, DATA);
      var curSame = wasOpen && state.epgCur === prev.epgCur;
      var progSame = wasOpen && state.epgProg === prev.epgProg;
      var sweepSame = wasOpen && state.sweep === prev.sweep;
      var paneSame = wasOpen && state.epgPane === prev.epgPane;
      if (listSame && curSame && progSame && sweepSame && paneSame) return;

      if (!listSame) {
        el = sel.epgList(state);
        fillHead(state);
        for (var k = 0; k < CH_ROWS; k++) chans[k].entry = -1;
      }
      var n = el.length;
      var cur = n ? Math.max(0, Math.min(state.epgCur, n - 1)) : 0;
      var start = Math.max(0, Math.min(cur - 5, n - CH_ROWS));
      placeChans(state, start, cur);
      ui.setTransform(chanFocus, 'translateY(' + (cur - start) * CH_PITCH + 'px)');
      if (!listSame || !curSame || !progSame) fillProgs(state, el[cur]);
      if (!sweepSame) fillSweep(state.sweep);
      ui.setClass(rootEl, 'is-pane', !!state.epgPane);
      ui.show(rootEl, true);
    };
  });
})(typeof self !== 'undefined' ? self : this);
