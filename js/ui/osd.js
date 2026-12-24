// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderer "osd" (work package U4a): infobar (#ov-infobar), which with the class
// `is-ext` also shows the description of the running programme: under the channel menu
// (js/ui/chan.js), which holds the infobar on the screen, and for a previewed channel.
// Contract: js/main.js (FTV.ui.register), docs/ui-dom.md, docs/ui-store.md.
// Texts and rules follow the mockup's renderVals(): `ib`, `showInfobar`, `showExt`.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  // `favs`, `lists`, `set`: which list the status line names (selectors.zapListTab)
  var DEPS = ['osd', 'osdExt', 'overlay', 'exited', 'browse', 'cur', 'tuned', 'phase', 'zapTab',
    'favs', 'lists', 'set', 'opts', 'channels', 'epg', 'now', 'tracks', 'logos'];

  var NOEPG_ENC = 'Verschlüsselter Sender – keine Wiedergabe möglich.';
  var NOEPG_TEXT = 'Für diesen Sender liegen noch keine Programmdaten vor. Sie kommen kurz nach dem Umschalten.';
  var NO_NEXT = 'noch nicht bekannt';

  function differs(s, p, keys) {
    if (!p) return true;
    for (var i = 0; i < keys.length; i++) if (s[keys[i]] !== p[keys[i]]) return true;
    return false;
  }

  function tuningLike(phase) {
    return phase === 'tuning' || phase === 'waitPsi' || phase === 'waitKeyframe';
  }

  // Chips of the infobar: what a viewer can use, no codec names (those are on the technical
  // page). HD, Radio; UT while subtitles are on; AD while the audio description is the chosen
  // sound. Track based chips are only known for the tuned channel; for a previewed channel
  // they are left out rather than guessed.
  function chipsFor(s, shown) {
    var chips = [];
    if (shown.kind === 'radio') chips.push('Radio');
    else if (shown.kind === 'hd') chips.push('HD');
    var tr = s.tracks && s.tracks.channelId === shown.id ? s.tracks : null;
    if (tr) {
      var a = tr.audio && tr.audio[s.opts.audio];
      if (a && /deskription/i.test(a.label || '')) chips.push('AD');
      if (s.opts.subs) chips.push('UT');
    }
    if (shown.enc || (tr && tr.scrambled)) chips.push('Verschlüsselt');
    return chips;
  }

  // Status line under the name: what is going on (switching, preview), and the list ▲ ▼ go
  // through when it is not "Alle Sender" (the one actually used, see selectors.zapListTab).
  // Empty when there is nothing to say.
  function statusFor(s) {
    var sel = FTV.selectors, tab = sel.zapListTab(s);
    var name = tab === 'all' ? '' : 'Liste: ' + sel.tabLabel(tab);
    var tail = name ? ' · ' + name : '';
    if (s.browse) return { text: 'Vorschau – OK schaltet um' + tail, info: true };
    if (s.cur !== s.tuned || tuningLike(s.phase)) return { text: 'Schaltet um …' + tail, info: true };
    if (s.phase === 'paused') return { text: 'Pausiert – Programmdaten werden geladen', info: false };
    return { text: name, info: false };
  }

  FTV.ui.register('osd', function (ctx) {
    var ui = FTV.ui, sel = FTV.selectors;
    var ib = ctx.byId('ov-infobar');
    var e = {
      num: ctx.byId('ib-num'), badge: ctx.byId('ib-badge'), name: ctx.byId('ib-name'),
      status: ctx.byId('ib-status'), chips: ctx.byId('ib-chips').children, clock: ctx.byId('ib-clock'),
      nowTime: ctx.byId('ib-now-time'), nowTitle: ctx.byId('ib-now-title'),
      nowFill: ctx.byId('ib-now-fill'), nowEnd: ctx.byId('ib-now-end'), marks: ctx.byId('ib-marks'), remain: ctx.byId('ib-remain'),
      nextTime: ctx.byId('ib-next-time'), nextTitle: ctx.byId('ib-next-title'),
      noEpg: ctx.byId('ib-noepg'), desc: ctx.byId('ib-desc')
    };
    var chipEls = [];
    for (var i = 0; i < e.chips.length; i++) chipEls.push(e.chips[i]);

    return function render(s, p) {
      if (!differs(s, p, DEPS)) return;
      var shown = s.channels ? s.channels[s.browse || s.cur] || null : null;
      var menu = s.overlay === 'chan';
      var showIb = !!shown && !s.exited && (menu || (!s.overlay && !!s.osd));

      if (!showIb) {
        ui.show(ib, false);
        return;
      }

      var pr = sel.programmes(s, shown, 2), p0 = pr[0], p1 = pr[1];
      var st = statusFor(s);
      var chips = chipsFor(s, shown);
      var showExt = (menu || !!s.osdExt) && !!p0;

      ui.setText(e.num, shown.num);
      ui.setTile(e.badge, s, shown);
      ui.setText(e.name, shown.name);
      ui.setText(e.status, st.text);
      ui.setClass(e.status, 'is-info', st.info);
      for (var i = 0; i < chipEls.length; i++) ui.setText(chipEls[i], chips[i] || '');
      ui.setText(e.clock, FTV.fmtTime(s.now));
      ui.setClass(ib, 'is-noepg', !p0);
      ui.setClass(ib, 'is-ext', showExt);
      ui.setClass(ib, 'is-menu', menu);
      ui.setClass(ib, 'has-more', !menu && !s.browse);     // ► opens the channel menu

      // Hidden parts keep their old text: a hidden panel is still laid out (visibility), so
      // writing into it would cost layout and text shaping on every zap step for nothing.
      if (!p0) ui.setText(e.noEpg, shown.enc ? NOEPG_ENC : NOEPG_TEXT);
      else {
        var frac = Math.min(1, Math.max(0, (s.now - p0.start) / (p0.end - p0.start)));
        ui.setText(e.nowTime, FTV.fmtTime(p0.start));
        ui.setText(e.nowEnd, FTV.fmtTime(p0.end));
        ui.setText(e.nowTitle, p0.title);
        ui.setMarks(e.marks, p0);
        ui.setTransform(e.nowFill, 'scaleX(' + frac.toFixed(3) + ')');
        ui.setText(e.remain, 'noch ' + Math.max(1, Math.ceil((p0.end - s.now) / 60000)) + ' Min');
        ui.setText(e.nextTime, p1 ? FTV.fmtTime(p1.start) : '');
        ui.setText(e.nextTitle, p1 ? p1.title : NO_NEXT);
      }
      if (showExt) ui.setText(e.desc, p0.desc || 'Zu dieser Sendung gibt es keine Beschreibung.');

      ui.show(ib, true);
    };
  });
})(typeof self !== 'undefined' ? self : this);
