// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderer "diag" (work package U8): the technical information page (#ov-diag), 26 rows
// of label (static in index.html) and value (#diag-v0 … #diag-v25; #diag-v20, "Senderlogos",
// stands above "App"; the last five are the teletext's, shown once it was opened in this run). Contract: js/main.js
// (FTV.ui.register), docs/ui-dom.md, docs/ui-store.md.
//
// Visible when the setting `diag` is on ("Technische Infos"; off by default), nothing is
// being swept, no error box is shown and no overlay that covers the left side is open (channel
// list, guide, teletext). It shows
// what the interface and engine know: channel, stream, reception, delivery and player figures
// (`tracks`, `signal`, `stats`, `firstFrame`), the relay service, the TV's processor load and
// free memory (js/platform.js, read every 3 s only while the page is visible) and the technical
// detail of the error that is pending ("Meldung"; the error box itself shows it as an extra line
// while the setting is on, js/ui/status.js). A value that is not known is "–".
//
// The TV's player gives the app no audio/video offset, so there is no synchronisation figure:
// "Aussetzer der Wiedergabe" (player holds and their total time) and "Pausen der Lieferung"
// are what exists.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var ui = FTV.ui = FTV.ui || {};

  var ROWS = 26;
  var DASH = '–';
  var DEPS = ['set', 'sweep', 'overlay', 'exited', 'phase', 'tuned', 'channels', 'zap', 'stats',
    'signal', 'tracks', 'error', 'lastError', 'epg', 'opts', 'logos'];
  var EPG_TEXT = { full: 'vollständig', pf: 'nur Jetzt/Danach', none: 'keine' };
  var CODEC = { h264: 'H.264', avc: 'H.264', mpeg2video: 'MPEG-2', mpeg2: 'MPEG-2', hevc: 'H.265', h265: 'H.265' };
  var OVERLAYS_ON_THE_LEFT = { list: true, favedit: true, epg: true, ttx: true };

  function differs(s, p, keys) {
    if (!p) return true;
    for (var i = 0; i < keys.length; i++) if (s[keys[i]] !== p[keys[i]]) return true;
    return false;
  }

  function tuningLike(phase) {
    return phase === 'tuning' || phase === 'waitPsi' || phase === 'waitKeyframe';
  }

  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  // 1234.5 -> "1234,5" (German decimal comma), at most `digits` decimals, none for whole numbers.
  function num(v, digits) {
    var t = v.toFixed(digits);
    if (t.indexOf('.') >= 0) t = t.replace(/0+$/, '').replace(/\.$/, '');
    return t.replace('.', ',');
  }

  function duration(sec) {
    sec = Math.max(0, Math.floor(sec));
    if (sec < 60) return sec + ' s';
    var min = Math.floor(sec / 60);
    if (min < 60) return min + ' min';
    var h = Math.floor(min / 60);
    return h + ' h ' + (min % 60) + ' min';
  }

  function videoText(tracks, id) {
    var v = tracks && tracks.channelId === id ? tracks.video : null;
    if (!v) return DASH;
    var codec = CODEC[String(v.codec).toLowerCase()] || String(v.codec).toUpperCase();
    var t = codec + ' · ' + v.width + '×' + v.height + (v.interlaced ? 'i' : 'p');
    if (isNum(v.fps) && v.fps > 0) t += ' · ' + num(v.fps, 2) + ' Bilder/s';
    return t;
  }

  function audioText(s, id) {
    var tr = s.tracks && s.tracks.channelId === id ? s.tracks : null;
    var a = tr && tr.audio ? tr.audio[s.opts ? s.opts.audio : 0] : null;
    return a ? a.label : DASH;
  }

  function signalText(sig) {
    if (!sig) return DASH;
    return 'Pegel ' + Math.round(sig.level) + ' % · Qualität ' + Math.round(sig.quality) + ' % · ' +
      (sig.lock ? 'verriegelt' : 'nicht verriegelt');
  }

  function pausesText(st) {
    if (!st || !isNum(st.pauses100)) return DASH;
    return st.pauses100 + (isNum(st.maxPauseMs) && st.pauses100 > 0 ? ' · längste ' + Math.round(st.maxPauseMs) + ' ms' : '');
  }

  function holdsText(st) {
    if (!st || !isNum(st.holds)) return DASH;
    return st.holds + (isNum(st.holdMs) && st.holds > 0 ? ' · zusammen ' + Math.round(st.holdMs) + ' ms' : '');
  }

  function bufferText(s) {
    if (s.stats && isNum(s.stats.bufferMs)) return Math.round(s.stats.bufferMs) + ' ms';
    return '–';
  }

  function serviceText(st) {
    var parts = [];
    if (st && isNum(st.svcUp)) parts.push('läuft seit ' + duration(st.svcUp));
    if (st && isNum(st.restarts)) parts.push(st.restarts + (st.restarts === 1 ? ' Neustart' : ' Neustarts'));
    return parts.length ? parts.join(' · ') : DASH;
  }

  function two(n) { return (n < 10 ? '0' : '') + n; }

  // "Fritizen 1.0", and with a build stamp (FTV.BUILD or window.FTV_BUILD = { commit, builtAt },
  // written into packages by tools/tv-e3.sh) "Fritizen 1.0 · a1b2c3d · 19.12.2026 14:05" (local time).
  function appText() {
    var t = (FTV.createStore && FTV.createStore.VERSION) || 'Fritizen';
    var b = FTV.BUILD || root.FTV_BUILD;
    if (!b || typeof b !== 'object') return t;
    if (b.commit) t += ' · ' + String(b.commit).slice(0, 12);
    if (b.builtAt) {
      var d = new Date(b.builtAt);
      t += ' · ' + (isNaN(d.getTime()) ? String(b.builtAt)
        : two(d.getDate()) + '.' + two(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()));
    }
    return t;
  }

  // The logos of the channel list: how many are there, how many of them were loaded from the
  // internet in this run (the others were kept from earlier runs), and how many loads failed.
  // `loader`: stats() of js/logos.js, or null.
  function logosText(s, loader) {
    if (!s.set.logos) return 'aus';
    var seen = {}, total = 0, have = 0;
    Object.keys(s.channels || {}).forEach(function (id) {
      var l = ui.logoUrls(s, s.channels[id]), key = l ? l[0] : null;
      if (!key || seen[key]) return;
      seen[key] = true;
      total++;
      if (s.logos[key] && s.logos[key].u) have++;
    });
    if (!total) return DASH;
    var t = (s.set.logos === 2 ? 'Picons' : 'AVM') + ' · ' + have + ' von ' + total;
    if (loader) t += ' · neu ' + loader.loaded + ' · Fehler ' + loader.failed;
    return t;
  }

  // " · 152 von 180 Sendern": how many channels of the list have programme data (encrypted
  // ones never do).
  function epgAllText(s) {
    var ids = Object.keys(s.channels || {});
    if (!ids.length) return '';
    var have = 0;
    for (var i = 0; i < ids.length; i++) if (FTV.selectors.epgStatus(s, s.channels[ids[i]]) !== 'none') have++;
    return ' · ' + have + ' von ' + ids.length + ' Sendern';
  }

  function ms(v) { return num(v, v < 10 ? 2 : 1) + ' ms'; }
  function seconds(v) { return isNum(v) ? num(v / 1000, 1) + ' s' : DASH; }
  function drawText(d) {
    return d && d.n ? d.n + '× · Mittel ' + ms(d.ms / d.n) + ' · längste ' + ms(d.max) : DASH;
  }
  // The five teletext rows. `tt`: { snap: engine.real.snapshot().teletext or null (the mock has
  // none), draws: ui.ttxDraws }. The figures are those of the open or, after it, of the last
  // reading (a request of the screen); the pages are those since the channel was tuned.
  function teletextValues(tt) {
    var snap = tt && tt.snap, past = snap && snap.past ? snap.past : [];
    var r = snap ? snap.current || past[past.length - 1] || null : null;
    var draws = (tt && tt.draws) || {}, v = [DASH, DASH, DASH, drawText(draws.full), drawText(draws.part)];
    if (!r) return v;
    var errors = r.errors ? r.errors.length : 0;
    v[0] = (r.store ? r.store.pages + ' Seiten · ' : '') + r.lines + ' Zeilen · ' + num(r.bytes / 1e6, 2) + ' MB · Fehler ' + errors +
      (errors ? ' (' + r.errors[errors - 1].reason + ')' : '');
    v[1] = 'erste ' + seconds(r.firstPageMs) + ' · Seite 100 ' + seconds(r.page100Ms);
    // per second of reading, and the worst second
    v[2] = r.ms > 0 ? ms(r.decodeMs * 1000 / r.ms) + '/s · höchstens ' + ms(Math.max(r.maxSecMs, r.lastSec ? r.lastSec.ms : 0)) + '/s' : DASH;
    return v;
  }

  // The 26 values in row order (strings). `sys` is the reading of the TV: { cpuPct, freeMemMB };
  // `tt` what teletextValues() takes, or nothing.
  function techValues(s, sys, tt) {
    var ch = s.tuned && s.channels ? s.channels[s.tuned] || null : null;
    var id = ch ? ch.id : null;
    var st = s.stats, zap = s.zap || {};
    sys = sys || {};
    var v = [];
    v[0] = ch ? ch.num + ' · ' + ch.name : DASH;
    v[1] = ch ? ch.mux : DASH;
    v[2] = ch ? videoText(s.tracks, id) : DASH;
    v[3] = ch ? audioText(s, id) : DASH;
    v[4] = (ch ? EPG_TEXT[FTV.selectors.epgStatus(s, ch)] : DASH) + epgAllText(s);
    v[5] = signalText(s.signal);
    v[6] = st && isNum(st.kbps) ? num(st.kbps / 1000, 1) + ' Mbit/s' : DASH;
    v[7] = st && isNum(st.rtpLoss) ? String(st.rtpLoss) : DASH;
    v[8] = st && isNum(st.ccErrors) ? String(st.ccErrors) : DASH;
    v[9] = pausesText(st);
    v[10] = holdsText(st);
    v[11] = bufferText(s);
    v[12] = !ch ? DASH : tuningLike(s.phase) ? 'läuft …' : !zap.ms ? DASH
      : zap.ms + ' ms · ' + (zap.same ? 'gleicher Multiplex' : 'anderer Multiplex');
    v[13] = ch && !tuningLike(s.phase) && zap.ms && zap.method ? zap.method : DASH;
    v[14] = serviceText(st);
    v[15] = st && isNum(st.svcCpuPct) ? Math.round(st.svcCpuPct) + ' %' : DASH;
    v[16] = isNum(sys.cpuPct) ? sys.cpuPct + ' %' : DASH;
    v[17] = isNum(sys.freeMemMB) ? sys.freeMemMB + ' MB' : DASH;
    v[18] = appText();
    v[19] = s.lastError ? s.lastError.code + (s.lastError.detail ? ': ' + s.lastError.detail : '') : DASH;
    v[20] = logosText(s, ui.logos && ui.logos.stats ? ui.logos.stats() : null);
    return v.concat(teletextValues(tt));
  }

  ui.techValues = techValues;

  ui.register('diag', function (ctx) {
    var box = ctx.byId('ov-diag');
    var vals = [];
    for (var i = 0; i < ROWS; i++) vals.push(ctx.byId('diag-v' + i));
    var sys = { cpuPct: null, freeMemMB: null };   // last reading of the TV
    var stopWatch = null;                          // stops the readings; null = not reading
    var shown = false;
    var ttxSeen = false;                           // the teletext was opened in this run

    // The engine's teletext figures; asked for only when there are some.
    function teletextNow() {
      if (!ttxSeen) return null;
      var real = ctx.engine && ctx.engine.real, snap = null;
      try { snap = real && real.snapshot ? real.snapshot().teletext || null : null; } catch (e) { snap = null; }
      return { snap: snap, draws: ui.ttxDraws };
    }

    function writeSystem() {
      ui.setText(vals[16], isNum(sys.cpuPct) ? sys.cpuPct + ' %' : DASH);
      ui.setText(vals[17], isNum(sys.freeMemMB) ? sys.freeMemMB + ' MB' : DASH);
    }
    function startWatch() {
      var p = FTV.platform;
      if (stopWatch || !p || typeof p.watchSystem !== 'function') return;
      stopWatch = p.watchSystem(function (reading) {
        sys = reading || sys;
        if (shown) writeSystem();
      }) || function () {};
    }
    function endWatch() {
      if (!stopWatch) return;
      stopWatch();
      stopWatch = null;
    }

    return function render(s, p) {
      if (s.ttx) ttxSeen = true;
      if (!differs(s, p, DEPS)) return;
      // not under the error box (it carries the detail line itself) nor the sweep banner
      var on = !!s.set.diag && !s.sweep && !s.exited && !OVERLAYS_ON_THE_LEFT[s.overlay] && !(s.error && !s.overlay);
      shown = on;
      if (on) {
        startWatch();
        var v = techValues(s, sys, teletextNow());
        ui.setClass(box, 'has-ttx', ttxSeen);
        for (var j = 0; j < ROWS; j++) ui.setText(vals[j], v[j]);
      } else {
        endWatch();
      }
      ui.show(box, on);
    };
  });

  if (typeof module !== 'undefined' && module.exports) module.exports = { techValues: techValues };
})(typeof self !== 'undefined' ? self : this);
