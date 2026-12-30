// SPDX-License-Identifier: GPL-3.0-or-later
// Mockup of "Mitlesen": a layer over the real app running against the mock engine, to try how it
// looks and handles before it is built into the app. The subtitles run through a panel at the
// right like a teleprompter: what was said above, what is said now in the light, and below it
// what has arrived ahead of its picture. Dev only, not packaged.
//
// It runs inside the app's document (dev/mock/boot.js loads it) and leaves the app's files alone;
// it wraps two selectors (`chanRows`, `subtitle`) and `store.press`.
//
// Way in:  channel menu, row "Mitlesen" (a channel with subtitles).
// Keys while the panel is open and nothing lies over it:
//   ▲ ▼     read back and forward, one subtitle a step; after IDLE_MS without a key it is live again
//   OK      live: the lines to come on or off; reading back: to now
//   ◄ ►     smaller and larger letters
//   Back    close
// All others do what they do in the TV picture. The panel stays open over a channel change.
//
// What is made up: the subtitles (SAMPLES), and how long they arrive before their picture (KINDS).
// An engine of the app gives neither the text of the past nor what waits: today it sends a
// subtitle when it is due (js/engine/subtitles.js).
//
// FTV.readMock.set(name, value), .get(): what the page around it switches:
//   open   the panel
//   kind   'text': teletext subtitles; 'picture': DVB subtitles, which are pictures;
//          'live': a live programme, whose subtitles are typed while people speak
//   beside the TV picture smaller, beside the panel, instead of under it
//   ahead  the lines to come
(function (root) {
  'use strict';
  var FTV = root.FTV, doc = root.document, ui = FTV.ui, sel = FTV.selectors;
  var store = FTV.app.store;

  var IDLE_MS = 15000;                 // reading back ends by itself
  var KEEP = 80;                       // subtitles kept
  var SIZES = [28, 34, 40, 48];        // px, the letters
  var PICTURE_SCALE = [1.15, 1.35, 1.6, 1.85];
  // ahead: how long before its picture a subtitle is there (ms), between the channels measured on
  // the TV (docs/measurements.md §5.5: teletext 1.1 to 1.8 s, DVB subtitles 1.0 and 2.4 s).
  var KINDS = { text: { ahead: 1500, of: 'film' }, picture: { ahead: 1700, of: 'film' }, live: { ahead: 0, of: 'news' } };

  // [pause before it, how long it stands (ms), colour of the speaker, lines]
  var SAMPLES = {
    film: [
      [600, 2600, 'w', ['(Regen, entfernte Sirene)']],
      [500, 2400, 'y', ['Sie kommen spät,', 'Frau Kommissarin.']],
      [200, 2600, 'w', ['Die Brücke ist gesperrt.', 'Ich bin gelaufen.']],
      [300, 2300, 'y', ['Bei dem Wetter?']],
      [200, 2100, 'w', ['Was haben wir?']],
      [400, 3200, 'y', ['Einen Koffer, einen Schirm', 'und niemanden, dem sie gehören.']],
      [900, 2200, 'w', ['(Koffer klickt auf)']],
      [500, 2600, 'w', ['Der ist ja voller', 'Fahrpläne.']],
      [200, 2900, 'y', ['Von 1987. Alle für dieselbe', 'Strecke.']],
      [700, 2300, 'c', ['Entschuldigung?']],
      [300, 3000, 'c', ['Der Schirm …', 'der gehört meinem Großvater.']],
      [600, 2000, 'w', ['Und wo ist er?']],
      [900, 2700, 'c', ['Das wollte ich', 'eigentlich Sie fragen.']],
      [500, 2400, 'w', ['* Leise Klaviermusik *']],
      [600, 2800, 'y', ['Er fährt jeden Abend mit', 'dem letzten Zug.']],
      [200, 2700, 'w', ['Hier fährt seit dreißig Jahren', 'kein Zug mehr.']],
      [1000, 2200, 'c', ['Sagen Sie ihm das.']],
      [700, 2500, 'w', ['(Zug pfeift in der Ferne)']],
      [800, 2000, 'y', ['Haben Sie das gehört?']],
      [300, 2600, 'w', ['Holen Sie den Wagen.', 'Sofort.']]
    ],
    news: [
      [600, 3000, 'w', ['Guten Abend,', 'meine Damen und Herren.']],
      [200, 3400, 'w', ['Nach drei Jahren Bauzeit ist die', 'neue Brücke heute eröffnet worden.']],
      [200, 3300, 'w', ['Schon am Morgen rollten die', 'ersten Busse über den Fluss.']],
      [300, 3500, 'w', ['Die Stadt rechnet mit zwanzig', 'Minuten weniger Fahrzeit.']],
      [400, 2800, 'w', ['Vor Ort ist jetzt', 'mein Kollege.']],
      [900, 3200, 'y', ['Ja, hier wird seit Stunden', 'gefeiert.']],
      [200, 3400, 'y', ['Viele sind zu Fuß gekommen,', 'manche mit dem Rad.']],
      [300, 2400, 'w', ['Und das Wetter hält?']],
      [700, 2900, 'y', ['Bis jetzt ja. Der Regen', 'soll erst nachts kommen.']],
      [300, 2600, 'w', ['Vielen Dank', 'für die Eindrücke.']]
    ]
  };
  Object.keys(SAMPLES).forEach(function (name) {
    var t = 0;
    var list = SAMPLES[name].map(function (c) {
      var cue = { at: t + c[0], end: t + c[0] + c[1], colour: c[2], lines: c[3] };
      t = cue.end;
      return cue;
    });
    list.span = t + 1200;
    SAMPLES[name] = list;
  });

  var set = { open: false, kind: 'text', beside: false, ahead: true };
  var size = 1;
  var watchers = [];

  // ---- what runs on the channel -------------------------------------------------------------
  // The first channel has played for a while when the mockup starts; after a channel change the
  // text begins with the channel, as it would in the app.
  var SEEN_MS = 31000;
  var run = null;        // { id, zero (the clock at the start of the sample), next, cues: [{ n, at, end, colour, lines, el }] }
  var back = null;       // reading back: { n (the cue in focus), key (the clock at the last key) }

  function clock() { return root.performance.now(); }
  function begin(id, seen, into) {
    if (run) run.cues.forEach(drop);
    back = null;
    run = { id: id, zero: clock() - into, next: 0, cues: [] };
    // what was over before the channel was tuned is not there
    var from = into - seen;
    while (cueAt(run.next).at < from) run.next += 1;
  }
  function cueAt(n) {
    var list = SAMPLES[KINDS[set.kind].of], c = list[n % list.length], t = Math.floor(n / list.length) * list.span;
    return { n: n, at: c.at + t, end: c.end + t, colour: c.colour, lines: c.lines, el: null };
  }
  function drop(c) { if (c.el && c.el.parentNode) c.el.parentNode.removeChild(c.el); c.el = null; }

  // ---- the panel ----------------------------------------------------------------------------
  function add(parent, id, cls) {
    var el = doc.createElement('div');
    if (id) el.id = id;
    if (cls) el.className = cls;
    parent.appendChild(el);
    return el;
  }
  var stage = doc.getElementById('stage'), scene = doc.getElementById('mk-scene'), video = doc.getElementById('video');
  var after = doc.getElementById('ov-subs').nextSibling;       // under the infobar and every menu

  var below = add(stage, 'mk-ra-below', 'ov');
  below.innerHTML = '<div class="badge badge-md"></div><div id="mk-ra-prog"><div id="mk-ra-title"></div><div id="mk-ra-chan"></div></div><div class="track"><div class="fill"></div></div>';
  stage.insertBefore(below, after);
  var panel = add(stage, 'mk-ra', 'ov');
  panel.innerHTML = '<div id="mk-ra-head"><span>Mitlesen</span><span id="mk-ra-when"></span></div>' +
    '<div id="mk-ra-view"><div id="mk-ra-track"></div><div id="mk-ra-none"></div></div>' +
    '<div id="mk-ra-foot" class="foot"><span><b>▲ ▼</b><i></i></span><span><b>◄ ►</b><i></i></span><span><b>OK</b><i></i></span><span><b>Zurück</b><i></i></span></div>';
  stage.insertBefore(panel, after);
  var view = doc.getElementById('mk-ra-view'), track = doc.getElementById('mk-ra-track'), none = doc.getElementById('mk-ra-none');
  var when = doc.getElementById('mk-ra-when');
  var hints = Array.prototype.slice.call(panel.querySelectorAll('.foot i'));
  var tile = below.querySelector('.badge'), fill = below.querySelector('.fill');
  var title = doc.getElementById('mk-ra-title'), chan = doc.getElementById('mk-ra-chan');

  // the sixth row of the channel menu, which has five in index.html
  var menuRows = doc.getElementById('chan-rows'), sixth = doc.getElementById('chan-row-4').cloneNode(true);
  sixth.id = 'mk-ra-row';
  menuRows.appendChild(sixth);

  var PICTURE_INK = { w: '#ffffff', y: '#ffff00', c: '#00ffff', g: '#00ff00' };
  // A DVB subtitle: a line is a picture of 28 px in 1280 x 720, with its edge around the letters.
  function picture(text, ink) {
    var el = doc.createElement('canvas'), g = el.getContext('2d'), font = '600 23px Arial, "Liberation Sans", sans-serif';
    g.font = font;
    el.width = Math.ceil(g.measureText(text).width) + 8;
    el.height = 28;
    g.font = font;
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = 4;
    g.strokeStyle = '#000';
    g.strokeText(text, 4, 14);
    g.fillStyle = PICTURE_INK[ink];
    g.fillText(text, 4, 14);
    return el;
  }
  function build(c) {
    var el = doc.createElement('div');
    el.className = 'mk-ra-cue is-' + c.colour;
    if (set.kind === 'picture') c.lines.forEach(function (l) { el.appendChild(picture(l, c.colour)); });
    else el.textContent = c.lines.join(' ');               // the panel breaks the lines anew
    c.el = el;
    track.appendChild(el);
  }
  function resize() {
    track.style.fontSize = SIZES[size] + 'px';
    var wide = track.clientWidth - 48;                      // the padding of a cue
    Array.prototype.forEach.call(track.querySelectorAll('canvas'), function (el) {
      el.style.width = Math.round(Math.min(el.width * PICTURE_SCALE[size], wide)) + 'px';
    });
  }

  // ---- drawing ------------------------------------------------------------------------------
  function hasSubs(s) {
    var tr = s.tracks && s.tracks.channelId === s.cur ? s.tracks : null;
    return tr ? tr.subs.length > 0 : null;
  }
  function ago(ms) {
    var s = Math.max(1, Math.round(ms / 1000));
    if (s < 60) return s === 1 ? 'vor 1 Sekunde' : 'vor ' + s + ' Sekunden';
    var m = Math.floor(s / 60), r = s % 60;
    return 'vor ' + m + ':' + (r < 10 ? '0' : '') + r + ' Minuten';
  }
  function setNone(text) { ui.setText(none, text); ui.setClass(panel, 'is-none', !!text); }

  function tick() {
    var s = store.getState(), playing = s.phase === 'playing' && !s.exited;
    if (playing && (!run || run.id !== s.tuned)) begin(s.tuned, run ? 0 : SEEN_MS, run ? 9000 : SEEN_MS);
    if (!playing && run && run.cues.length) { run.cues.forEach(drop); run.cues = []; }

    var on = set.open && !s.exited && !s.error, beside = on && set.beside;
    ui.show(panel, on);
    ui.show(below, beside && playing);
    ui.setClass(panel, 'is-beside', beside);
    [video, scene].forEach(function (el) { if (el) ui.setClass(el, 'mk-ra-small', beside); });
    // the infobar and the channel menu lie over the lower part of the panel
    ui.setClass(panel, 'is-under', !!s.osd || !!s.overlay);
    ui.setClass(below, 'is-under', !!s.osd || !!s.overlay);
    if (!on) return;
    if (beside) renderBelow(s);
    hints[0].textContent = 'Zurücklesen';
    hints[1].textContent = 'Schrift';
    hints[2].textContent = back ? 'Zu jetzt' : set.ahead ? 'Vorschau aus' : 'Vorschau an';
    hints[3].textContent = 'Schließen';

    var subs = hasSubs(s);
    ui.setClass(panel, 'is-idle', !playing || subs === false);
    if (!playing || subs === false) {
      ui.setText(when, '');
      setNone(playing ? 'Dieser Sender sendet keine Untertitel.' : 'Schaltet um …');
      ui.setClass(track, 'is-off', true);
      return;
    }
    ui.setClass(track, 'is-off', false);

    // what has arrived by now
    var t = clock() - run.zero, ahead = KINDS[set.kind].ahead, fresh = false, i;
    for (var c = cueAt(run.next); c.at - ahead <= t; c = cueAt(run.next)) {
      build(c); run.cues.push(c); run.next += 1; fresh = true;
    }
    if (fresh) resize();
    if (back && clock() - back.key > IDLE_MS) back = null;

    var nowAt = -1;
    for (i = 0; i < run.cues.length; i++) if (run.cues[i].at <= t) nowAt = i;
    var focus = nowAt;
    if (back) for (i = 0; i <= nowAt; i++) if (run.cues[i].n === back.n) focus = i;
    run.cues.forEach(function (cue, k) {
      ui.setClass(cue.el, 'is-past', k < nowAt || (k === nowAt && t > cue.end + 1500));
      ui.setClass(cue.el, 'is-now', k === nowAt && t <= cue.end + 1500);
      ui.setClass(cue.el, 'is-next', k > nowAt);
      ui.setClass(cue.el, 'is-hid', k > nowAt && !set.ahead);
      ui.setClass(cue.el, 'is-focus', !!back && k === focus);
    });
    setNone(nowAt < 0 && !(set.ahead && run.cues.length) ? 'Hier läuft der Text mit, sobald gesprochen wird.' : '');
    ui.setClass(when, 'is-back', !!back);
    ui.setText(when, back ? ago(t - run.cues[focus].at) : 'läuft mit');

    // The line that is said now stands at a fixed height; what is read back comes to the same place.
    var cur = run.cues[Math.max(0, focus)];
    if (!cur) return;
    var y = Math.round(view.clientHeight * 0.62 - cur.el.offsetTop - cur.el.offsetHeight / 2);
    // the oldest go; what stays must not move with it
    if (!back && run.cues.length > KEEP) {
      var h = cur.el.offsetTop;
      drop(run.cues.shift());
      ui.setClass(track, 'is-still', true);
      y += h - cur.el.offsetTop;
      ui.setTransform(track, 'translateY(' + y + 'px)');
      track.offsetTop;                                       // lays it out without the transition
      ui.setClass(track, 'is-still', false);
      return;
    }
    ui.setTransform(track, 'translateY(' + y + 'px)');
  }

  function renderBelow(s) {
    var c = s.channels[s.tuned];
    if (!c) return;
    var p = sel.programmes(s, c, 1)[0];
    ui.setTile(tile, s, c);
    ui.setText(title, p ? p.title : c.name);
    ui.setText(chan, p ? c.name + ' · bis ' + FTV.fmtTime(p.end) : '');
    ui.setTransform(fill, 'scaleX(' + (p ? Math.min(1, Math.max(0, (s.now - p.start) / (p.end - p.start))) : 0).toFixed(3) + ')');
  }

  // ---- the app's side: the menu row, the keys, no second subtitle over the picture ----------
  var chanRows = sel.chanRows, subtitle = sel.subtitle, press = store.press;
  sel.chanRows = function (state) {
    var rows = chanRows(state), tr = state.tracks && state.tracks.channelId === state.cur ? state.tracks : null;
    if (!tr || !tr.subs.length) return rows;
    var at = 0;
    rows.forEach(function (r, i) { if (r.key === 'subs' || (r.key === 'ttx' && !at)) at = i + 1; });
    rows.splice(at, 0, { key: 'read', label: 'Mitlesen', values: null, at: 0, opts: null });
    return rows;
  };
  sel.subtitle = function (state) { return set.open ? null : subtitle(state); };
  function renderSixth(s) {
    var row = s.overlay === 'chan' ? sel.chanRows(s)[5] : null;
    ui.setClass(sixth, 'is-off', !row);
    if (!row) return;
    ui.setText(sixth.querySelector('.opt-label'), row.label);
    ui.setText(sixth.querySelector('.opt-val'), row.values ? row.values[row.at] : '');
    ui.setClass(sixth, 'is-go', !row.values);
    ui.setClass(sixth, 'is-sel', sel.chanIndex(s) === 5);
  }

  function move(key) {
    if (!run) return;
    var t = clock() - run.zero, said = run.cues.filter(function (c) { return c.at <= t; }), at = said.length - 1;
    if (at < 0) return;
    if (back) said.forEach(function (c, i) { if (c.n === back.n) at = i; });
    else if (key === 'down') return;
    at += key === 'up' ? -1 : 1;
    back = at >= said.length - 1 && key === 'down' ? null : { n: said[Math.max(0, at)].n, key: clock() };
  }
  // true: the panel took the key
  function take(key) {
    var s = store.getState();
    if (s.exited || s.reset) return false;
    if (s.overlay === 'chan') {
      var row = sel.chanRows(s)[sel.chanIndex(s)];
      if (key !== 'ok' || !row || row.key !== 'read') return false;
      press('back');
      change('open', true);
      return true;
    }
    if (!set.open || s.digits || s.browse || sel.screen(s) !== 'tv') return false;
    if (key === 'up' || key === 'down') move(key);
    else if (key === 'left' || key === 'right') { size = Math.max(0, Math.min(SIZES.length - 1, size + (key === 'right' ? 1 : -1))); resize(); if (back) back.key = clock(); }
    else if (key === 'ok') { if (back) back = null; else change('ahead', !set.ahead); }
    else if (key === 'back') change('open', false);
    else return false;
    return true;
  }
  store.press = function (key, held) { if (take(key)) tick(); else press(key, held); };

  function change(name, value) {
    if (set[name] === value) return;
    set[name] = value;
    if (name === 'open') back = null;
    if (name === 'kind' && run) begin(run.id, SEEN_MS, SEEN_MS);
    watchers.forEach(function (fn) { fn(); });
  }
  FTV.readMock = {
    set: function (name, value) { change(name, value); tick(); },
    get: function () { return Object.assign({}, set); },
    watch: function (fn) { watchers.push(fn); }
  };

  ui.setClass(track, 'is-off', true);
  store.subscribe(function (s) { renderSixth(s); tick(); });
  renderSixth(store.getState());
  tick();
  root.setInterval(tick, 100);
})(typeof self !== 'undefined' ? self : this);
