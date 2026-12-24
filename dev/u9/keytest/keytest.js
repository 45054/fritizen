// SPDX-License-Identifier: GPL-3.0-or-later
// U9 key test for the TV (dev only; its own package, built by `tools/u9-tv.sh keytest`, never
// part of the app). Measures what the user's remote really sends to a web app:
//   part 1  every key of the remote, once short and once held;
//   part 2  the TV's own on-screen pad (key "123" / the key with the dots): every digit, the
//           four colours and every other entry.
// Each part ends with ◄ ► ◄ ► (four alternating presses cannot come from a held key) or after
// 25 s (part 1) / 45 s (part 2) without a key, 90 s when no key arrived in the part at all. Back is not used for
// anything: it is one of the keys under test.
//
// It registers EVERY key that tizen.tvinputdevice.getSupportedKeys() lists (Samsung TV
// docs, TVInputDevice API: getSupportedKeys() leaves out the mandatory keys ArrowLeft/Up/
// Right/Down, Enter and Back, which reach every app without registration; registerKey(name)
// throws WebAPIException on failure) and records which registrations succeeded. At the end it
// unregisters them again (unregisterKey), so that EXIT and the volume keys work as usual.
//
// Records per press: key name (from getSupportedKeys by code), e.key, keyCode, short or held,
// flagged repeats (e.repeat), repeats without the flag, repeats delivered as keydown/keyup
// pairs, first repeat delay, repeat gap, keydown -> keyup time; plus the raw event list,
// visibility changes, tizenhwkey events and what the app's js/keys.js makes of each key.
//
// Reports to the dev PC (tools/recv-run.py), POST text/plain JSON: /progress after every press
// and part change, /report at the end (3 attempts). The screen shows the same tables, so the
// user can read them out if the report does not arrive. Progress is kept in localStorage: if
// the app is closed (a held Back may do that), opening Fritizen again continues the test.
// No engine, no box access. ES2017, classic script.
(function () {
  'use strict';
  var query = {};
  try {
    var params = new URLSearchParams(location.search);
    params.forEach(function (v, k) { query[k] = v; });
  } catch (e) { /* no query */ }
  var CFG = window.FTV_KEYTEST || {};
  var REPORT = String(query.report || CFG.report || '').replace(/\/$/, '');    // set by tools/u9-tv.sh; no default
  var BUILD = CFG.build || null;

  var IDLE_MS = [0, 25000, 45000];   // part 1 / part 2 ends after this long without a key
                                     // (part 2 is longer: moving around the TV's pad sends nothing)
  var FIRST_KEY_MS = 90000;   // ... or this long when no key arrived in the part at all
  var LIMIT_MS = 6 * 60000;   // the whole test from the start of part 1
  var COMBO = [37, 39, 37, 39];
  var COMBO_MS = 4000;
  var LONG_MS = 700;          // a press this long (or with a repeat) counts as held
  var PAIR_MS = 150;          // keydown this soon after the keyup of the same key = repeat pair
  var STUCK_MS = 6000;        // a press without keyup and without events this long is closed
  var STORE_KEY = 'ftv.u9.keytest';
  var RESUME_MS = 20 * 60000;
  var RAW_CAP = 2500;

  var MANDATORY = { 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown', 13: 'Enter', 10009: 'Back' };
  var LABELS = {
    ArrowLeft: '◄ links', ArrowUp: '▲ hoch', ArrowRight: '► rechts', ArrowDown: '▼ runter',
    Enter: 'OK', Back: 'Zurück', Exit: 'EXIT', ChannelUp: 'CH ▲', ChannelDown: 'CH ▼',
    VolumeUp: 'Lautstärke +', VolumeDown: 'Lautstärke −', VolumeMute: 'Stumm',
    ColorF0Red: 'Rot', ColorF1Green: 'Grün', ColorF2Yellow: 'Gelb', ColorF3Blue: 'Blau',
    MediaPlayPause: 'Play/Pause', MediaPlay: 'Play', MediaPause: 'Pause', MediaStop: 'Stopp',
    MediaRewind: 'Zurückspulen', MediaFastForward: 'Vorspulen', MediaRecord: 'Aufnahme',
    MediaTrackPrevious: 'Titel zurück', MediaTrackNext: 'Titel vor',
    Info: 'INFO', Guide: 'GUIDE', ChannelList: 'CH LIST', PreviousChannel: 'PRE-CH',
    Teletext: 'TTX', Caption: 'Untertitel', MTS: 'Audio (MTS)', Menu: 'Menü', Tools: 'Tools',
    Minus: 'Minus', Source: 'Quelle', PictureSize: 'Bildformat', Search: 'Suche',
    'E-Manual': 'e-Manual', Extra: 'Extra', Soccer: 'Fußball', '3D': '3D'
  };

  var el = {};
  ['step', 'banner', 'say', 'note', 'col0', 'col1', 'recent', 'end', 'count', 'status'].forEach(function (id) {
    el[id] = document.getElementById(id);
  });

  function round(x) { return Math.round(x); }
  function errText(e) {
    if (e && typeof e === 'object') return (e.name || '') + (e.message ? ': ' + e.message : '') || 'error';
    return String(e);
  }
  function setText(node, text) { if (node && node.textContent !== text) node.textContent = text; }

  // ---- run state (kept in localStorage) ----
  var run = null;       // { v, runId, runT0, phase, parts: [...], raw: [...], loads: [...], vis: [...], hw: [...], reportOk }
  var codeName = {};    // keyCode -> key name (getSupportedKeys and the mandatory keys)
  var reg = null;       // registration of this page load
  var open = {};        // keyCode -> press while down
  var lastClosed = {};  // keyCode -> { press, upAt } for repeat pairs
  var recentStarts = [];
  var lastEventAt = 0;  // performance.now() of the last key event
  var partStartPerf = 0;
  var seq = 0;
  var sending = false;
  var reportState = '';
  var fresh = null;     // name of the row to highlight

  function nowT() { return Date.now() - run.runT0; }   // ms since the run started

  function newRun() {
    return {
      v: 1, runId: String(Date.now()), runT0: Date.now(), build: BUILD, phase: 'intro',
      parts: [
        { name: 'start', presses: [], startT: 0, endT: null, endedBy: null },
        { name: 'p1', presses: [], startT: null, endT: null, endedBy: null },
        { name: 'p2', presses: [], startT: null, endT: null, endedBy: null }
      ],
      raw: [], loads: [], vis: [], hw: [], reportOk: false, reportAttempts: 0, endT: null
    };
  }
  function save() {
    try {
      run.savedAt = Date.now();
      localStorage.setItem(STORE_KEY, JSON.stringify(run));
    } catch (e) { /* storage full or missing: the progress posts still carry everything */ }
  }
  function load() {
    try {
      var s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (!s || s.v !== 1 || !s.parts) return null;
      if (Date.now() - (s.savedAt || 0) > RESUME_MS) return null;
      if (s.phase === 'done' && s.reportOk) return null;   // finished and delivered: new run
      return s;
    } catch (e) { return null; }
  }

  function partIndex() { return run.phase === 'p1' ? 1 : run.phase === 'p2' ? 2 : run.phase === 'intro' ? 0 : -1; }

  // ---- key names ----
  function nameOf(code, key) {
    if (codeName[code]) return codeName[code];
    if (MANDATORY[code]) return MANDATORY[code];
    return key && key !== 'Unidentified' ? 'key:' + key : 'code:' + code;
  }
  function labelOf(name) {
    if (LABELS[name]) return LABELS[name];
    if (/^[0-9]$/.test(name)) return 'Ziffer ' + name;
    if (name.indexOf('key:') === 0) return name.slice(4);
    if (name.indexOf('code:') === 0) return 'Code ' + name.slice(5);
    return name;
  }
  // What the app (js/keys.js) makes of this event today, for the audit.
  function appKey(e) {
    try { return window.FTV && FTV.keys ? FTV.keys.fromEvent({ key: e.key, keyCode: e.keyCode }) : null; } catch (x) { return null; }
  }

  // ---- registration ----
  function registerAll() {
    var out = { t: nowT(), available: false, supported: [], registered: [], failed: [], error: null, ms: null, perKeyMs: {} };
    var dev = window.tizen && window.tizen.tvinputdevice;
    if (!dev || typeof dev.getSupportedKeys !== 'function') return out;
    out.available = true;
    var t0 = performance.now(), list;
    try { list = dev.getSupportedKeys() || []; } catch (e) { out.error = 'getSupportedKeys: ' + errText(e); return out; }
    list.forEach(function (k) {
      if (!k || typeof k.name !== 'string') return;
      out.supported.push({ name: k.name, code: k.code });
      codeName[k.code] = k.name;
    });
    out.supported.forEach(function (k) {
      var t1 = performance.now();
      try { dev.registerKey(k.name); out.registered.push(k.name); } catch (e) { out.failed.push(k.name + ' (' + errText(e) + ')'); }
      out.perKeyMs[k.name] = Math.round((performance.now() - t1) * 10) / 10;
    });
    out.ms = Math.round(performance.now() - t0);
    return out;
  }
  function unregisterAll() {
    var dev = window.tizen && window.tizen.tvinputdevice, n = 0, failed = [];
    if (!dev || !reg) return { n: 0, failed: [] };
    reg.registered.forEach(function (name) {
      try { dev.unregisterKey(name); n++; } catch (e) { failed.push(name + ' (' + errText(e) + ')'); }
    });
    return { n: n, failed: failed };
  }

  // ---- network ----
  function post(path, obj, cb) {
    if (!REPORT) { if (cb) cb(0); return; }
    try {
      var x = new XMLHttpRequest();
      x.open('POST', REPORT + path, true);
      x.timeout = 10000;
      x.setRequestHeader('Content-Type', 'text/plain');
      x.onload = function () { if (cb) cb(x.status); };
      x.onerror = function () { if (cb) cb(0); };
      x.ontimeout = function () { if (cb) cb(0); };
      x.send(JSON.stringify(obj));
    } catch (e) { if (cb) cb(0); }
  }
  function progress(say, extra) {
    var o = { t: nowT(), seq: ++seq, phase: run.phase, say: say };
    if (extra) Object.keys(extra).forEach(function (k) { o[k] = extra[k]; });
    post('/progress', o);
  }
  function pressText(p) {
    var r = p.repeats + p.unflagged + p.pairs;
    return labelOf(p.name) + ' ' + p.code + ' ' + (p.upOnly ? 'nur keyup' : p.kind + ' ' + (p.heldMs === null ? 'ohne keyup' : p.heldMs + ' ms')) +
      (r ? ', ' + r + ' Wdh.' + (p.unflagged ? ' (' + p.unflagged + ' ohne repeat-Flag)' : '') + (p.pairs ? ' (' + p.pairs + ' als Paare)' : '') : '') +
      (p.appKey ? ' -> ' + p.appKey : '');
  }

  // ---- presses ----
  function newPress(e, now) {
    var name = nameOf(e.keyCode, e.key);
    return {
      t: nowT(), part: partIndex(), code: e.keyCode, key: e.key, name: name, appKey: appKey(e),
      firstRepeat: !!e.repeat, downAt: now, heldMs: null, repeats: 0, unflagged: 0, pairs: 0,
      firstRepeatMs: null, gaps: [], lastRepAt: null, kind: 'kurz', noKeyup: false, combo: false, done: false
    };
  }
  function noteRepeat(p, now) {
    if (p.firstRepeatMs === null) p.firstRepeatMs = round(now - p.downAt);
    else if (p.gaps.length < 60) p.gaps.push(round(now - p.lastRepAt));
    p.lastRepAt = now;
  }
  // 'offen': no keyup and no repeat, so short or held cannot be told
  function classify(p) {
    var r = p.repeats + p.unflagged + p.pairs;
    if (p.noKeyup && !r) p.kind = 'offen';
    else p.kind = (p.heldMs !== null && p.heldMs >= LONG_MS) || r > 0 ? 'lang' : 'kurz';
  }
  function finalize(p) {
    if (p.done) return;
    p.done = true;
    classify(p);
    if (p.gaps.length) {
      var g = p.gaps.slice().sort(function (a, b) { return a - b; });
      p.gapMedian = g[Math.floor(g.length / 2)];
    }
    delete p.downAt; delete p.lastRepAt;
    progress(pressText(p), { press: p });
    save();
    render();
  }

  function raw(type, e) {
    if (run.raw.length >= RAW_CAP) return;
    run.raw.push([nowT(), type, e.keyCode, e.key, e.repeat ? 1 : 0, partIndex()]);
  }

  function onDown(e) {
    if (e.preventDefault) e.preventDefault();
    var now = performance.now(), code = e.keyCode;
    lastEventAt = now;
    raw('d', e);
    if (run.phase === 'done') { if (code === 10009 && !open[code]) quit(); return; }
    var p = open[code];
    if (p) {   // the key is still down: a repeat, with or without the flag
      if (e.repeat) p.repeats++; else p.unflagged++;
      noteRepeat(p, now);
      return renderSoon();
    }
    var lc = lastClosed[code];
    if (lc && now - lc.upAt < PAIR_MS && !lc.press.done) {   // keydown/keyup pairs while held
      p = lc.press;
      p.pairs++;
      p.heldMs = null;
      noteRepeat(p, now);
      open[code] = p;
      delete lastClosed[code];
      return renderSoon();
    }
    p = newPress(e, now);
    open[code] = p;
    var part = run.parts[p.part];
    if (part) part.presses.push(p);
    fresh = p.name;
    if (run.phase === 'intro') startPart1();   // the start key itself stays in part 0
    else { save(); checkCombo(p); }            // saved at once: Back or EXIT may end the app
    renderSoon();
  }
  function onUp(e) {
    if (e.preventDefault) e.preventDefault();
    var now = performance.now(), code = e.keyCode;
    lastEventAt = now;
    raw('u', e);
    var p = open[code];
    if (!p) {   // keyup without keydown (the keydown went elsewhere, e.g. to the TV's pad)
      if (run.phase === 'done') return;
      p = newPress(e, now);
      p.upOnly = true;
      p.heldMs = 0;
      var part = run.parts[p.part];
      if (part) part.presses.push(p);
      fresh = p.name;
      return finalize(p);
    }
    delete open[code];
    p.heldMs = round(now - p.downAt);
    lastClosed[code] = { press: p, upAt: now };
    setTimeout(function () {
      if (!open[code] || open[code] !== p) finalize(p);
    }, PAIR_MS + 20);
    renderSoon();
  }
  // Presses that never got a keyup (the app was left, or the TV swallowed it).
  function closeStuck(force) {
    var now = performance.now();
    Object.keys(open).forEach(function (code) {
      var p = open[code];
      var last = p.lastRepAt || p.downAt;
      if (force || now - last > STUCK_MS) {
        delete open[code];
        p.noKeyup = true;
        p.heldMs = null;
        p.openMs = round(now - p.downAt);
        finalize(p);
      }
    });
  }

  function checkCombo(p) {
    recentStarts.push({ code: p.code, at: performance.now(), p: p });
    if (recentStarts.length > COMBO.length) recentStarts.shift();
    if (recentStarts.length < COMBO.length) return;
    for (var i = 0; i < COMBO.length; i++) if (recentStarts[i].code !== COMBO[i]) return;
    if (recentStarts[COMBO.length - 1].at - recentStarts[0].at > COMBO_MS) return;
    recentStarts.forEach(function (r) { r.p.combo = true; });
    recentStarts = [];
    endPart('combo');
  }

  // ---- parts ----
  function startPart1() {
    run.phase = 'p1';
    run.parts[1].startT = nowT();
    partStartPerf = performance.now();
    lastEventAt = 0;
    recentStarts = [];
    progress('Teil 1 beginnt');
    save();
    render();
  }
  function endPart(reason) {
    var i = partIndex();
    if (i < 1) return;
    run.parts[i].endT = nowT();
    run.parts[i].endedBy = reason;
    recentStarts = [];
    if (i === 1) {
      run.phase = 'p2';
      run.parts[2].startT = nowT();
      partStartPerf = performance.now();
      lastEventAt = 0;
      progress('Teil 1 Ende (' + reason + '), Teil 2 beginnt', { summary: summary(1) });
      save();
      render();
      return;
    }
    finish(reason);
  }
  // Keys still down (the last ► of the combination) get their keyup recorded until the report
  // goes out 0.8 s later.
  function finish(reason) {
    closeStuck(false);
    run.phase = 'done';
    run.endT = nowT();
    run.endedBy = run.endedBy || reason;
    run.unregistered = unregisterAll();
    progress('Teil 2 Ende (' + reason + '), Test fertig', { summary: summary(2) });
    save();
    render();
    setTimeout(function () { closeStuck(true); sendReport(1); }, 800);
  }
  function sendReport(attempt) {
    if (sending) return;
    sending = true;
    run.reportAttempts = attempt;
    reportState = 'Bericht wird gesendet (Versuch ' + attempt + ' von 3) …';
    render();
    post('/report', report(), function (status) {
      sending = false;
      if (status === 200) {
        run.reportOk = true;
        reportState = 'Bericht ist beim PC angekommen.';
      } else if (attempt < 3) {
        reportState = 'Bericht nicht angekommen, neuer Versuch …';
        setTimeout(function () { sendReport(attempt + 1); }, 2500);
      } else {
        reportState = (REPORT ? 'Bericht NICHT angekommen' : 'Kein Berichtsziel eingestellt (Paket ohne REPORT_BASE gebaut)') + ' – bitte die Tabelle vorlesen oder fotografieren.';
      }
      save();
      render();
    });
  }

  // Per key name: counts of a part (combo presses left out of the counts, but counted apart).
  function summary(i) {
    var rows = {}, order = [];
    run.parts[i].presses.forEach(function (p) {
      var r = rows[p.name];
      if (!r) {
        r = rows[p.name] = { name: p.name, code: p.code, key: p.key, appKey: p.appKey, short: 0, long: 0, combo: 0, maxRep: 0, maxMs: null, lastMs: null, noKeyup: 0, upOnly: 0, unflagged: 0, pairs: 0, firstRepeatMs: null, gapMedian: null };
        order.push(p.name);
      }
      if (!p.done) return;      // still down: shown, counted once released
      if (p.combo) r.combo++;   // still counted below: it is a real short press
      if (p.upOnly) r.upOnly++;
      if (p.noKeyup) r.noKeyup++;
      if (p.kind === 'lang') r.long++; else if (p.kind === 'kurz' && !p.upOnly) r.short++;
      var rep = p.repeats + p.unflagged + p.pairs;
      if (rep > r.maxRep) r.maxRep = rep;
      r.unflagged += p.unflagged;
      r.pairs += p.pairs;
      if (p.firstRepeatMs !== null && r.firstRepeatMs === null) r.firstRepeatMs = p.firstRepeatMs;
      if (p.gapMedian !== undefined && r.gapMedian === null) r.gapMedian = p.gapMedian;
      if (p.heldMs !== null) {
        r.lastMs = p.heldMs;
        if (r.maxMs === null || p.heldMs > r.maxMs) r.maxMs = p.heldMs;
      }
    });
    return order.map(function (n) { return rows[n]; });
  }

  function report() {
    return {
      kind: 'fritizen-u9-keytest', ok: run.phase === 'done', runId: run.runId, build: run.build,
      startedAt: new Date(run.runT0).toISOString(), durationMs: nowT(), ua: navigator.userAgent,
      endedBy: { p1: run.parts[1].endedBy, p2: run.parts[2].endedBy, run: run.endedBy || null },
      config: { idleMs: IDLE_MS.slice(1), firstKeyMs: FIRST_KEY_MS, limitMs: LIMIT_MS, longMs: LONG_MS, pairMs: PAIR_MS, combo: COMBO },
      loads: run.loads, unregistered: run.unregistered || null,
      summary: { p1: summary(1), p2: summary(2) },
      presses: { start: run.parts[0].presses, p1: run.parts[1].presses, p2: run.parts[2].presses },
      parts: run.parts.map(function (p) { return { name: p.name, startT: p.startT, endT: p.endT, endedBy: p.endedBy, n: p.presses.length }; }),
      raw: run.raw, rawFormat: '[t ms, d|u, keyCode, key, repeat, part]', vis: run.vis, hw: run.hw
    };
  }

  function quit() {
    try { window.tizen.application.getCurrentApplication().exit(); } catch (e) { setText(el.status, 'Beenden nicht möglich: ' + errText(e)); }
  }

  // ---- screen ----
  var renderPending = false;
  function renderSoon() {
    if (renderPending) return;
    renderPending = true;
    (window.requestAnimationFrame || setTimeout)(function () { renderPending = false; render(); });
  }
  function cell(cls, text) { var d = document.createElement('div'); d.className = cls; d.textContent = text; return d; }
  function row(cells, cls) {
    var r = document.createElement('div');
    r.className = 'row' + (cls ? ' ' + cls : '');
    cells.forEach(function (c) { r.appendChild(c); });
    return r;
  }
  function headRow() {
    return row([cell('c-name', 'Taste'), cell('c-code', 'Code'), cell('c-short', 'kurz'), cell('c-long', 'lang'), cell('c-rep', 'Wdh.'), cell('c-ms', 'gedrückt')], 'head');
  }
  function keyRow(r) {
    var ms = r.lastMs === null ? '' : r.lastMs + ' ms' + (r.maxMs !== r.lastMs ? ' (max ' + r.maxMs + ')' : '');
    if (r.upOnly && r.lastMs === 0 && !r.short && !r.long) ms = 'nur Loslassen';
    if (r.noKeyup) ms += (ms ? ' · ' : '') + r.noKeyup + '× ohne Loslassen';
    return row([
      cell('c-name', labelOf(r.name)), cell('c-code', String(r.code)), cell('c-short', String(r.short)),
      cell('c-long', String(r.long)), cell('c-rep', String(r.maxRep)), cell('c-ms', ms)
    ], r.name === fresh ? 'fresh' : '');
  }
  // Live rows of the open presses of the current part merged into the summary rows.
  function liveRows(i) {
    var rows = summary(i);
    Object.keys(open).forEach(function (code) {
      var p = open[code];
      if (p.part !== i) return;
      var r = rows.filter(function (x) { return x.name === p.name; })[0];
      if (r) r.maxRep = Math.max(r.maxRep, p.repeats + p.unflagged + p.pairs);
    });
    return rows;
  }
  // blocks: [{ title, rows }]; dense: smaller rows (result screen with both parts)
  function fillColumns(blocks, dense) {
    var perCol = dense ? 21 : 15;
    el.col0.parentNode.className = dense ? 'dense' : '';
    var lines = [];
    blocks.forEach(function (b) {
      if (b.title) lines.push({ title: b.title });
      lines.push({ head: true });
      if (!b.rows.length) lines.push({ empty: true });
      b.rows.forEach(function (r) { lines.push({ r: r }); });
    });
    var cols = [el.col0, el.col1];
    cols.forEach(function (c) { while (c.firstChild) c.removeChild(c.firstChild); });
    var max = perCol * 2;
    if (lines.length > max) lines = lines.slice(0, max - 1).concat([{ more: lines.length - max + 1 }]);
    lines.forEach(function (l, n) {
      var c = cols[n < perCol ? 0 : 1];
      if (l.title) c.appendChild(row([cell('c-wide', l.title)], 'part'));
      else if (l.head) c.appendChild(headRow());
      else if (l.empty) c.appendChild(row([cell('c-wide', 'noch keine Taste angekommen')]));
      else if (l.more) c.appendChild(row([cell('c-wide', '… ' + l.more + ' weitere Zeilen im Bericht')]));
      else c.appendChild(keyRow(l.r));
    });
  }
  function recentText() {
    var out = [], n = 0;
    for (var i = run.raw.length - 1; i >= 0 && n < 8; i--, n++) {
      var r = run.raw[i];
      out.push((r[1] === 'd' ? '↓' : '↑') + labelOf(nameOf(r[2], r[3])) + (r[4] ? '·rep' : ''));
    }
    return out.length ? 'Zuletzt: ' + out.join('   ') : '';
  }
  function regText() {
    if (!reg) return '';
    if (!reg.available) return 'Tastenregistrierung: tizen.tvinputdevice fehlt (kein Fernseher?)';
    return 'Registriert: ' + reg.registered.length + ' von ' + reg.supported.length + ' Tasten' +
      (reg.failed.length ? ' · fehlgeschlagen: ' + reg.failed.join(', ') : '') + (reg.error ? ' · ' + reg.error : '');
  }

  var END_TEXT = 'Weiter: ◄ ► ◄ ► (links, rechts, links, rechts)';
  function render() {
    var ph = run.phase;
    var resumed = run.loads.length > 1;
    el.banner.className = resumed && ph !== 'done' ? '' : 'hidden';
    setText(el.banner, resumed ? 'Die App wurde neu geöffnet – der Test geht hier weiter (' + (run.loads.length - 1) + '. Neustart).' : '');
    setText(el.recent, ph === 'intro' ? '' : recentText());
    if (ph === 'intro') {
      setText(el.step, 'Start');
      setText(el.say, 'Dieser Test prüft, welche Tasten der Fernbedienung bei einer App ankommen.\nEr hat zwei Teile und dauert etwa drei Minuten.');
      setText(el.note, 'Teil 1: jede Taste einmal kurz drücken, dann jede einmal lange halten.\n' +
        'Teil 2: die Einblendung „123“ des Fernsehers.\n' +
        'Die Lautstärke lässt sich während des Tests nicht verstellen.');
      fillColumns([]);
      setText(el.end, 'Zum Start: OK drücken');
      setText(el.count, '');
    } else if (ph === 'p1') {
      setText(el.step, 'Teil 1 von 2 · alle Tasten');
      setText(el.say, 'Bitte jede Taste der Fernbedienung einmal kurz drücken, dann jede einmal lange halten (etwa 2 Sekunden).');
      setText(el.note, 'Die Wippen CH und Lautstärke nach oben, nach unten und auch einmal mittig drücken.\n' +
        'Auch Zurück kurz und lange halten. Schließt sich die App dabei, Fritizen einfach wieder öffnen.\n' +
        'Bitte auslassen: Ein/Aus, Home, Mikrofon, die App-Tasten (Netflix, Prime Video …) und 123 (kommt in Teil 2).');
      fillColumns([{ rows: liveRows(1) }]);
      setText(el.end, END_TEXT);
    } else if (ph === 'p2') {
      setText(el.step, 'Teil 2 von 2 · Einblendung 123');
      setText(el.say, 'Jetzt die Taste 123 (oder die Taste mit den Punkten/Farben) drücken und in der Einblendung des Fernsehers nacheinander antippen: jede Ziffer, die vier Farben und alle weiteren Einträge.');
      setText(el.note, 'Zeigt erneutes Drücken von 123 eine andere Einblendung, auch diese durchgehen. Zum Schluss 123 einmal lange halten.\n' +
        'Danach die Einblendung schließen und ◄ ► ◄ ► drücken.');
      fillColumns([{ rows: liveRows(2) }]);
      setText(el.end, 'Fertig: Einblendung schließen, dann ◄ ► ◄ ►');
    } else {
      setText(el.step, 'Fertig');
      setText(el.say, 'Vielen Dank! Der Test ist beendet.');
      setText(el.note, reportState + '\nZurück schließt die App. Die Lautstärke geht wieder.');
      fillColumns([{ title: 'Teil 1 · alle Tasten', rows: summary(1) }, { title: 'Teil 2 · Einblendung 123', rows: summary(2) }], true);
      setText(el.end, '');
      setText(el.count, '');
    }
    setText(el.status, regText() + (run.build ? ' · ' + run.build : ''));
    countdown();
  }
  function countdown() {
    var ph = run.phase;
    if (ph !== 'p1' && ph !== 'p2') return;
    var now = performance.now(), part = run.parts[partIndex()];
    var any = part.presses.length > 0;
    var idle = IDLE_MS[partIndex()];
    var due = any ? Math.max(lastEventAt, partStartPerf) + idle : partStartPerf + FIRST_KEY_MS;
    var held = Object.keys(open).length > 0;
    var left = Math.ceil((due - now) / 1000);
    setText(el.count, held ? '' : (left <= 15 ? 'oder ' + Math.max(0, left) + ' s keine Taste: automatisch weiter' : 'oder ' + (any ? idle / 1000 : FIRST_KEY_MS / 1000) + ' s keine Taste: automatisch weiter'));
    if (!held && now >= due) endPart(any ? 'idle' : 'nokey');
  }

  // ---- start ----
  function boot() {
    var resumed = load();
    run = resumed || newRun();
    if (resumed) {   // presses whose keyup never came before the app was closed
      run.parts.forEach(function (part) {
        part.presses.forEach(function (p) { if (!p.done) { p.done = true; p.noKeyup = true; p.heldMs = null; delete p.downAt; delete p.lastRepAt; } });
      });
    }
    reg = registerAll();
    run.loads.push({ t: nowT(), at: new Date().toISOString(), phase: run.phase, reg: reg });
    // a resumed part restarts its timers from now
    partStartPerf = performance.now();
    lastEventAt = 0;
    if (run.phase === 'p1' || run.phase === 'p2') {
      var part = run.parts[partIndex()];
      if (part.presses.length) lastEventAt = performance.now();
    }
    document.addEventListener('keydown', onDown, true);
    document.addEventListener('keyup', onUp, true);
    document.addEventListener('tizenhwkey', function (e) { run.hw.push([nowT(), e && e.keyName]); save(); }, true);
    document.addEventListener('visibilitychange', function () {
      run.vis.push([nowT(), document.hidden ? 'hidden' : 'visible']);
      if (document.hidden) { closeStuck(true); save(); progress('App verborgen'); } else progress('App wieder sichtbar');
    });
    window.addEventListener('pagehide', function () { run.vis.push([nowT(), 'pagehide']); save(); });
    window.addEventListener('blur', function () { run.vis.push([nowT(), 'blur']); });
    window.addEventListener('focus', function () { run.vis.push([nowT(), 'focus']); });
    setInterval(function () {
      if (!run) return;
      closeStuck(false);
      countdown();
      if ((run.phase === 'p1' || run.phase === 'p2') && run.parts[1].startT !== null && nowT() - run.parts[1].startT > LIMIT_MS) finish('limit');
    }, 250);
    save();
    progress(resumed ? 'App neu geöffnet, Test geht weiter (' + run.phase + ')' : 'Tastentest gestartet',
      { reg: { available: reg.available, supported: reg.supported.length, registered: reg.registered.length, failed: reg.failed, error: reg.error, ms: reg.ms } });
    render();
    if (run.phase === 'done' && !run.reportOk) sendReport(1);
    window.FTV_KEYTEST_STATE = function () { return run; };
  }
  boot();
})();
