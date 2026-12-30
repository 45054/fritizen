// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderer "backdrop" (work package U4a): the video element, the radio screen, the
// paused screen and the exited screen. Contract: js/main.js (FTV.ui.register),
// docs/ui-dom.md, docs/ui-store.md. Rules of the mockup (renderVals): the picture shows for
// `playing` of a TV channel, the radio screen for `playing` of a radio channel, the paused
// screen for `paused`; every other phase (tuning, waitPsi, waitKeyframe, error, idle, off)
// leaves the stage black.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  var STAGE_W = 1920, STAGE_H = 1080;
  var ZOOM_MIN = 4 / 3;   // "Zoom" removes the black bars of a 4:3 picture sent inside 16:9

  function differs(s, p, keys) {
    if (!p) return true;
    for (var i = 0; i < keys.length; i++) if (s[keys[i]] !== p[keys[i]]) return true;
    return false;
  }

  // Transform of the <video> element for the picture format (opts.format: 0 Automatisch,
  // 1 16:9, 2 Zoom). The element letterboxes the picture itself (object-fit: contain), so a
  // picture of aspect `ar` occupies w x h of the stage; the formats scale from that.
  // Automatisch: nothing. 16:9: stretch to fill the stage. Zoom: crop to fill, at least 4/3.
  // Only for an engine that draws into this <video> element (the mock's black frame). The real
  // engine plays through webapis.avplay on the TV's video plane, where a CSS transform does
  // nothing; it gets the format as the `setFormat` message instead (see the renderer below).
  function formatTransform(format, ar) {
    if (format !== 1 && format !== 2) return '';
    var w = Math.min(STAGE_W, STAGE_H * ar), h = Math.min(STAGE_H, STAGE_W / ar);
    var sx = STAGE_W / w, sy = STAGE_H / h;
    if (format === 1) {
      return (sx - 1 > 0.001 || sy - 1 > 0.001) ? 'scale(' + sx.toFixed(4) + ', ' + sy.toFixed(4) + ')' : '';
    }
    var z = Math.max(sx, sy, ZOOM_MIN);
    return 'scale(' + z.toFixed(4) + ')';
  }

  // The same element in a part of the stage (beside "Mitlesen"). It scales from its middle.
  function placeTransform(r) {
    if (!r) return '';
    return 'translate(' + (r[0] + r[2] / 2 - STAGE_W / 2) + 'px, ' + (r[1] + r[3] / 2 - STAGE_H / 2) + 'px) scale(' + (r[2] / STAGE_W).toFixed(4) + ') ';
  }

  function aspectOf(video) {
    var w = video.videoWidth, h = video.videoHeight;   // 0 until the first frame is known
    return w > 0 && h > 0 ? w / h : 16 / 9;
  }

  FTV.ui.register('backdrop', function (ctx) {
    var ui = FTV.ui, sel = FTV.selectors;
    // Real engine (js/engine.js, `videoPlane: true`): AVPlay draws on the TV's video plane below
    // the page. While a TV channel plays, html gets `is-plane` (css/app.css makes the page
    // transparent and hides #video), and the picture format goes to the engine as `setFormat`
    // (docs/engine-interface.md) instead of a CSS transform. The mock path is unchanged.
    var engine = ctx.engine || null;
    var plane = !!(engine && engine.videoPlane);
    var htmlEl = plane && ctx.doc && ctx.doc.documentElement ? ctx.doc.documentElement : null;
    var sentFormat = null, sentPlace = null;
    var video = ctx.byId('video');
    var radio = ctx.byId('ov-radio');
    var paused = ctx.byId('ov-paused');
    var exited = ctx.byId('ov-exited');
    var radioBadge = ctx.byId('radio-badge');
    var radioGlow = ctx.byId('radio-glow');
    var radioName = ctx.byId('radio-name');
    var radioLine = ctx.byId('radio-line');
    var radioTitle = ctx.byId('radio-text-title');
    var radioText = ctx.byId('radio-text-line');

    var DEPS = ['phase', 'tuned', 'channels', 'exited', 'opts', 'tracks', 'epg', 'now', 'set', 'logos', 'overlay', 'radiotext', 'read', 'error'];

    return function render(s, p) {
      if (!differs(s, p, DEPS)) return;
      var ch = s.tuned && s.channels ? s.channels[s.tuned] || null : null;
      var isRadio = !!ch && ch.kind === 'radio';
      var playing = s.phase === 'playing' && !s.exited;
      var showRadio = playing && isRadio;
      var showTv = playing && !isRadio;

      // The picture. #video is not an overlay (no `is-on`); `is-off` hides it (visibility,
      // layout stays) so the last frame does not stay visible while tuning.
      var place = sel.place(s);
      ui.setClass(video, 'is-off', !showTv);
      if (plane) {
        if (htmlEl) ui.setClass(htmlEl, 'is-plane', showTv);
        var format = s.opts && (s.opts.format === 1 || s.opts.format === 2) ? s.opts.format : 0;
        if (format !== sentFormat || place !== sentPlace) {
          sentFormat = format;
          sentPlace = place;
          engine.send('setFormat', place ? { format: format, place: place } : { format: format });
        }
      } else {
        ui.setTransform(video, showTv ? placeTransform(place) + formatTransform(s.opts ? s.opts.format : 0, aspectOf(video)) : '');
      }

      ui.show(paused, s.phase === 'paused' && !s.exited);
      // its text would show through a panel opened over it (the panels are translucent)
      ui.setClass(paused, 'is-under', !!s.overlay);
      ui.show(exited, !!s.exited);
      ui.show(radio, showRadio);

      if (isRadio) {
        ui.setTile(radioBadge, s, ch);
        ui.setBadge(radioGlow, ch);
        ui.setText(radioName, ch.name);
        var q = sel.programmes(s, ch, 1)[0];
        ui.setText(radioLine, q ? q.title : 'Radio');
        // what the station sends with the sound: a title with its artist, or the text as it is
        var rt = s.radiotext, song = !!(rt && rt.title);
        ui.setClass(radio, 'has-text', !!rt);
        ui.setClass(radio, 'is-song', song);
        ui.setText(radioTitle, song ? rt.title : '');
        ui.setText(radioText, !rt ? '' : song ? rt.artist : rt.text);
      }
    };
  });
})(typeof self !== 'undefined' ? self : this);
