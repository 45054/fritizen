// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderer "readalong" (#ov-read, #ov-readprog): "Mitlesen", the subtitles as a running
// text beside a smaller picture, like a teleprompter: what was said above, what is said now in the
// light at a fixed height, and pale below it the next one, which has arrived ahead of its picture.
// Under the picture: the programme. What it shows: FTV.selectors.readView (js/state.js), the text:
// js/readalong.js. Contract: js/main.js (FTV.ui.register), docs/ui-dom.md. The one place of the
// interface whose elements are made while it runs: one per subtitle, as many as the store keeps.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var ui = FTV.ui = FTV.ui || {};

  var SIZES = [28, 34, 40, 48];                 // px, the letters (set.readSize)
  var PICTURE = [0.5, 0.6, 0.72, 0.85];         // DVB subtitles, against their size over the picture
  var PAD = 24;                                 // beside a subtitle (css: .read-cue)
  var LINE_AT = 0.62;                           // where in the view what is said now stands
  var DEPS = ['read', 'said', 'soon', 'set', 'phase', 'tracks', 'opts', 'tuned', 'channels', 'exited', 'error', 'osd', 'overlay', 'epg', 'now', 'logos'];

  ui.register('readalong', function (ctx) {
    var sel = FTV.selectors, doc = ctx.doc;
    var rootEl = ctx.byId('ov-read'), view = ctx.byId('read-view'), track = ctx.byId('read-track');
    var none = ctx.byId('read-none'), when = ctx.byId('read-when'), okText = ctx.byId('read-ok');
    var prog = ctx.byId('ov-readprog'), tile = ctx.byId('read-badge'), fill = ctx.byId('read-fill');
    var title = ctx.byId('read-title'), chan = ctx.byId('read-chan');
    var items = {}, order = [], size = -1;      // id -> { el, cue, pics }; the ids from top to bottom

    function make(cue) {
      var el = doc.createElement('div'), it = { el: el, cue: null, pics: null };
      el.className = 'read-cue';
      fillIn(it, cue);
      return it;
    }
    function fillIn(it, cue) {
      while (it.el.firstChild) it.el.removeChild(it.el.firstChild);
      it.cue = cue;
      it.pics = null;
      if (cue.picture) {
        it.pics = doc.createElement('canvas');
        ui.drawSubsPicture(it.pics, cue.picture);
        it.el.appendChild(it.pics);
        scale(it);
        return;
      }
      FTV.readalong.paragraphs(cue.lines).forEach(function (p) {
        var line = doc.createElement('div');
        line.className = 'read-c' + p.c;
        line.textContent = p.text;
        it.el.appendChild(line);
      });
    }
    function scale(it) {
      if (!it.pics) return;
      var w = it.pics.width * (1920 / it.cue.picture.width) * PICTURE[size], wide = (track.clientWidth || 0) - 2 * PAD;
      it.pics.style.width = Math.round(wide > 0 ? Math.min(w, wide) : w) + 'px';
    }
    function drop(id) {
      var el = items[id].el;
      if (el.parentNode) el.parentNode.removeChild(el);
      delete items[id];
    }

    // Moves the text so that `id` stands at its height. `gone`: some above it were taken away, which
    // must not be seen: that far the text is moved without the transition.
    function moveTo(id, gone) {
      var it = items[id];
      if (!it) return;
      var middle = (it.el.offsetTop || 0) + (it.el.offsetHeight || 0) / 2;
      var y = Math.round((view.clientHeight || 0) * LINE_AT - middle);
      if (gone) ui.setClass(track, 'is-still', true);
      ui.setTransform(track, 'translateY(' + y + 'px)');
      if (gone) {
        track.offsetTop;                        // lays it out before the transition is back
        ui.setClass(track, 'is-still', false);
      }
    }

    function text(v) {
      var cues = v.soon ? v.cues.concat(v.soon) : v.cues, ids = cues.map(function (c) { return c.id; }), gone = false;
      if (v.size !== size) {
        size = v.size;
        track.style.fontSize = SIZES[size] + 'px';
        order.forEach(function (id) { scale(items[id]); });
      }
      order.forEach(function (id) {
        if (ids.indexOf(id) >= 0) return;
        if (id !== order[order.length - 1]) gone = true;
        drop(id);
      });
      cues.forEach(function (c) {
        if (!items[c.id]) items[c.id] = make(c);
        else if (items[c.id].cue.lines !== c.lines) fillIn(items[c.id], c);
      });
      // in the order of `cues`; what is there already stays where it is
      cues.forEach(function (c, i) {
        var el = items[c.id].el, at = track.children[i];
        if (at !== el) track.insertBefore(el, at || null);
      });
      order = ids;
      var last = v.cues.length - 1;
      cues.forEach(function (c, i) {
        var el = items[c.id].el;
        ui.setClass(el, 'is-next', i > last);
        ui.setClass(el, 'is-now', c.id === v.now);
        ui.setClass(el, 'is-gone', i === last && c.id !== v.now);
        ui.setClass(el, 'is-focus', c.id === v.focus);
      });
      if (cues.length) moveTo(v.focus || (last >= 0 ? v.cues[last].id : cues[0].id), gone);
    }

    function programme(s) {
      var c = s.channels[s.tuned], p = sel.programmes(s, c, 1)[0];
      ui.setTile(tile, s, c);
      ui.setText(title, p ? p.title : c.name);
      ui.setText(chan, p ? c.name + ' · bis ' + FTV.fmtTime(p.end) : '');
      var part = p ? Math.min(1, Math.max(0, (s.now - p.start) / (p.end - p.start))) : 0;
      ui.setTransform(fill, 'scaleX(' + part.toFixed(4) + ')');
    }

    return function render(s, p) {
      if (p) {
        var i = 0;
        while (i < DEPS.length && s[DEPS[i]] === p[DEPS[i]]) i++;
        if (i === DEPS.length) return;
      }
      var on = sel.reading(s);
      ui.show(rootEl, on);
      ui.show(prog, on);
      if (!s.read) { order.forEach(drop); order = []; return; }
      if (!on) return;
      var v = sel.readView(s), under = !!s.osd || !!s.overlay;
      // the infobar and the menus lie over the lower part
      ui.setClass(rootEl, 'is-under', under);
      ui.setClass(prog, 'is-under', under);
      ui.setClass(rootEl, 'is-idle', !!v.none && !v.cues.length && v.none.indexOf('Hier') !== 0);
      ui.setText(when, v.when);
      ui.setClass(when, 'is-back', v.isBack);
      ui.setText(okText, v.isBack ? 'Zu jetzt' : v.ahead ? 'Vorschau aus' : 'Vorschau an');
      ui.setText(none, v.none);
      text(v);
      programme(s);
    };
  });
})(typeof self !== 'undefined' ? self : this);
