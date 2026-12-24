// SPDX-License-Identifier: GPL-3.0-or-later
// E3 round A on the TV (dev only; the page of the package tools/tv-e3.sh round-a builds, never
// part of the app). The real engine (js/engine.js) without the app's interface plays a fixed
// list of cases; after each one the screen asks the user, who answers with ▲ ▼ and OK only:
//   1. Bayern 1 (AAC-LATM) three times: svcTune.latm 'pass', 'adts', 'adts2' (sound?)
//   2. a second radio channel with the variant the first three suggest (all three again when
//      none was rated audible)
//   3. wedotv Movies HD (ADTS AAC, a control case for ADTS sound)
//   4. QVC HD with a 1 s and with a 2 s AVPlay buffer, about 60 s each (drop-outs, interlace
//      artefacts, proportions; the service's /timing)
//   5. Lilo.TV (interlace artefacts, proportions, sound)
// Every question can be answered, the case played again or skipped; with no key press it moves
// on after a time limit and records "no answer". The run ends with a "Fertig" screen and the
// tuner released. At least 4 s between tunes (the engine keeps 4 s too); a channel change is
// the service's TEARDOWN + SETUP + PLAY, the same channel again is a stop and a new tune.
//
// Records per case: answers, options (svcTune, bufferMs, tune gap), firstFrame, the engine's
// and the service's stats over the case, /timing (QVC), AVPlay's track list, any error. POSTs
// text/plain JSON to the receiver on the dev PC (tools/recv-run.py): /progress after each step,
// /report at the end (3 attempts). Finished cases are kept in localStorage: when the app is
// closed and opened again within 30 minutes, the run continues with the next case.
//
// window.FTV_E3 = { report, timeScale (desktop runs: shorter waits), limitMs, demo };
// window.FTV_BUILD = { commit, builtAt }. window.FTV_E3_STATE() tells a desktop key robot
// (dev/e3/demo.js) what is on the screen. ES2017, classic script.
(function () {
  'use strict';
  var C = window.FTV_E3 || {};
  var REPORT = String(C.report || '').replace(/\/$/, '');    // set by tools/tv-e3.sh; no default
  var BUILD = window.FTV_BUILD || C.build || null;
  var SCALE = typeof C.timeScale === 'number' && C.timeScale > 0 ? C.timeScale : 1;
  var LIMIT_MS = C.limitMs || 20 * 60000;
  var STORE_KEY = 'ftv.e3.a';
  var RESUME_MS = 30 * 60000;
  var TUNE_GAP_MS = 4500;          // box rule (at least 4 s) with a margin; never scaled
  var TUNE_WAIT_MS = 25000;        // tune to playing or error
  function T(ms) { return Math.max(400, Math.round(ms * SCALE)); }
  var INTRO_MS = T(30000), RESUME_INTRO_MS = T(12000), ASK_MS = T(25000), ERROR_MS = T(20000), BLANK_MS = T(10000);
  var OK_GUARD_MS = 400;           // an OK this soon after a new screen is not taken
  var MAX_ATTEMPTS = 3;            // per case (repeat, retry after an error)

  var t0 = Date.now();
  function rel() { return Date.now() - t0; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function errText(e) { return e && e.name ? e.name + ': ' + e.message : String(e); }
  function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
  function waitFor(cond, ms) {
    var start = Date.now();
    return new Promise(function (resolve) {
      (function poll() {
        var v = null;
        try { v = cond(); } catch (e) { v = null; }
        if (v) { resolve(v); return; }
        if (Date.now() - start > ms) { resolve(null); return; }
        setTimeout(poll, 100);
      }());
    });
  }

  // ---- the report

  var R = {
    kind: 'fritizen-e3-a', version: 1, ok: false, error: null, finished: false,
    build: BUILD, runId: null, startedAt: null, finishedAt: null, wallMs: null,
    ua: navigator.userAgent, href: String(location.href).slice(0, 160), timeScale: SCALE,
    rules: { tuneGapMs: TUNE_GAP_MS, tuneWaitMs: TUNE_WAIT_MS, askMs: ASK_MS, introMs: INTRO_MS, limitMs: LIMIT_MS },
    loads: [], channels: null, list: null, cases: [], summary: null,
    visibility: [], keys: [], errors: [], engine: null, service: null, reportPosts: []
  };
  var RUN = { startedAtMs: null, queue: null, r2: null };

  if (!REPORT) R.errors.push([0, 'no report URL configured (the package builder sets it from REPORT_BASE)']);
  window.addEventListener('error', function (e) { R.errors.push([rel(), String(e.message).slice(0, 300), String(e.filename).slice(-60) + ':' + e.lineno]); });
  window.addEventListener('unhandledrejection', function (e) { R.errors.push([rel(), 'unhandled rejection: ' + String(e.reason && e.reason.message || e.reason).slice(0, 300)]); });

  function post(path, obj) {
    return new Promise(function (resolve) {
      try {
        if (!REPORT) { resolve(0); return; }
        var x = new XMLHttpRequest();
        x.open('POST', REPORT + path, true);
        x.timeout = 15000;
        x.setRequestHeader('Content-Type', 'text/plain');
        x.onload = function () { resolve(x.status); };
        x.onerror = function () { resolve(0); };
        x.ontimeout = function () { resolve(0); };
        x.send(JSON.stringify(obj));
      } catch (e) { resolve(0); }
    });
  }
  function progress(text, data) {
    var p = { t: rel(), runId: R.runId, say: text };
    if (data !== undefined) p.data = data;
    return post('/progress', p);
  }

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        runId: R.runId, startedAt: R.startedAt, startedAtMs: RUN.startedAtMs, savedAt: Date.now(),
        finished: R.finished, queue: RUN.queue, r2: RUN.r2, cases: R.cases, loads: R.loads, lastTuneAt: lastTuneAt
      }));
    } catch (e) { R.errors.push([rel(), 'localStorage: ' + errText(e)]); }
  }
  function loadSaved() {
    try {
      var s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (!s || s.finished || !s.savedAt || Date.now() - s.savedAt > RESUME_MS || !s.queue) return null;
      return s;
    } catch (e) { return null; }
  }

  // ---- screen

  var el = {};
  ['stage', 'strip', 'strip-what', 'strip-keys', 'panel', 'step', 'playing', 'ask', 'note', 'items-main', 'items-extra', 'keys', 'timer', 'corner'].forEach(function (id) {
    el[id] = document.getElementById(id);
  });
  var SCREEN = { name: 'loading', seq: 0 };
  function setText(e, t) { if (e && e.textContent !== t) e.textContent = t; }
  function show(e, on) { if (e) e.classList.toggle('off', !on); }
  function plane(on) {
    document.body.classList.toggle('is-plane', !!on);
    document.body.classList.toggle('is-dark', !on);
  }
  function screen(name, extra) {
    SCREEN = Object.assign({ name: name, seq: SCREEN.seq + 1, at: Date.now() }, extra || {});
  }
  function panel(o) {
    show(el.strip, false);
    show(el.panel, true);
    setText(el.step, o.step || '');
    setText(el.playing, o.playing || '');
    setText(el.ask, o.ask || '');
    setText(el.note, o.note || '');
    setText(el.keys, o.keys || '');
    setText(el.timer, o.timer || '');
    renderItems(o.items || [], o.sel === undefined ? -1 : o.sel);
  }
  // the answers in #items-main, the extra entries (again, skip, picture) in #items-extra: one
  // list for ▲ ▼; over a picture the two stand side by side (round-a.css)
  function renderItems(items, sel) {
    [el['items-main'], el['items-extra']].forEach(function (box) { while (box.firstChild) box.removeChild(box.firstChild); });
    items.forEach(function (it, i) {
      var d = document.createElement('div');
      d.className = 'item' + (it.extra ? ' extra' : '') + (i === sel ? ' sel' : '');
      d.textContent = it.label;
      (it.extra ? el['items-extra'] : el['items-main']).appendChild(d);
    });
  }
  function strip(what, keys) {
    show(el.panel, false);
    show(el.strip, true);
    setText(el['strip-what'], what);
    setText(el['strip-keys'], keys);
  }
  function blank() { show(el.panel, false); show(el.strip, false); }
  function secs(ms) { return Math.max(0, Math.ceil(ms / 1000)); }
  setText(el.corner, 'Fritizen E3 Runde A' + (BUILD && BUILD.commit ? ' · ' + BUILD.commit : ''));

  window.FTV_E3_STATE = function () {
    var s = Object.assign({}, SCREEN);
    if (s.getSel) { s.sel = s.getSel(); delete s.getSel; }
    if (s.okAt) s.okInMs = Math.max(0, s.okAt - Date.now());
    return s;
  };

  // ---- keys: ▲ ▼ move, OK chooses; Back is never needed (except to close the app at the end)

  var KEY = { 38: 'up', 40: 'down', 37: 'left', 39: 'right', 13: 'ok', 10009: 'back' };
  var keyHandler = null;
  document.addEventListener('keydown', function (e) {
    var k = KEY[e.keyCode] || null;
    if (R.keys.length < 600) R.keys.push([rel(), e.keyCode, SCREEN.name + (SCREEN.caseId ? ':' + SCREEN.caseId : '') + (SCREEN.q ? ':' + SCREEN.q : ''), e.repeat ? 1 : 0]);
    if (!k) return;
    e.preventDefault();
    if (keyHandler) keyHandler(k, e);
  });
  document.addEventListener('visibilitychange', function () {
    R.visibility.push([rel(), document.hidden ? 'hidden' : 'visible', SCREEN.name]);
    progress(document.hidden ? 'App verborgen' : 'App wieder sichtbar');
  });

  // A question: items [{ value, label, extra }]. No item is selected at first (▲ or ▼ selects),
  // so a stray OK does not answer. Resolves { value, label, by: 'key' | 'timeout', ms, moves }.
  function choose(o) {
    return new Promise(function (resolve) {
      var sel = typeof o.preselect === 'number' ? o.preselect : -1, moves = 0, done = false;
      var shownAt = Date.now(), lastKey = Date.now();
      var hint = '';
      var limit = o.timeoutMs || ASK_MS;
      screen(o.screen || 'ask', { caseId: o.caseId || null, attempt: o.attempt || null, q: o.q || null, items: o.items.map(function (it) { return it.value; }), getSel: function () { return sel; } });
      var mySeq = SCREEN.seq;
      function render() {
        panel({
          step: o.step, playing: o.playing, ask: o.ask, note: hint || o.note, items: o.items, sel: sel,
          keys: o.keys || '▲ ▼ Antwort wählen · OK bestätigen',
          timer: o.timerText ? o.timerText(limit - (Date.now() - lastKey)) : 'Ohne Tastendruck geht es in ' + secs(limit - (Date.now() - lastKey)) + ' s von selbst weiter.'
        });
      }
      function finish(it, by) {
        if (done) return;
        done = true;
        clearInterval(tick);
        if (keyHandler === onKey) keyHandler = null;
        resolve({ value: it ? it.value : null, label: it ? it.label : null, by: by, ms: Date.now() - shownAt, moves: moves });
      }
      function onKey(k) {
        if (done || SCREEN.seq !== mySeq) return;
        lastKey = Date.now();
        if (k === 'up' || k === 'down') {
          moves += 1;
          if (sel < 0) sel = k === 'down' ? 0 : o.items.length - 1;
          else sel = k === 'down' ? Math.min(o.items.length - 1, sel + 1) : Math.max(0, sel - 1);
          hint = '';
          render();
        } else if (k === 'ok') {
          if (Date.now() - shownAt < OK_GUARD_MS) return;
          if (sel < 0) { hint = 'Bitte zuerst mit ▲ oder ▼ eine Antwort wählen, dann OK.'; render(); return; }
          finish(o.items[sel], 'key');
        } else if (k === 'back') {
          hint = 'Die Taste Zurück wird hier nicht gebraucht: bitte ▲ ▼ und OK.';
          render();
        }
      }
      keyHandler = onKey;
      var tick = setInterval(function () {
        if (done) return;
        if (Date.now() - lastKey >= limit) { finish(null, 'timeout'); return; }
        setText(el.timer, o.timerText ? o.timerText(limit - (Date.now() - lastKey)) : 'Ohne Tastendruck geht es in ' + secs(limit - (Date.now() - lastKey)) + ' s von selbst weiter.');
      }, 250);
      render();
    });
  }

  // The channel plays: a small strip says what to judge. Resolves 'time', or 'ok' (OK after minMs).
  function watch(o) {
    return new Promise(function (resolve) {
      var start = Date.now(), done = false, hint = '';
      screen('watch', { caseId: o.caseId, attempt: o.attempt, okAt: start + o.minMs, endAt: start + o.ms });
      var mySeq = SCREEN.seq;
      function render() {
        var left = o.ms - (Date.now() - start);
        var okIn = o.minMs - (Date.now() - start);
        strip(o.what, hint || (okIn > 0
          ? 'Noch ' + secs(left) + ' s. Danach kommt die Frage. (OK geht in ' + secs(okIn) + ' s.)'
          : 'Noch ' + secs(left) + ' s. OK: gleich zur Frage.'));
      }
      function finish(by) {
        if (done) return;
        done = true;
        clearInterval(tick);
        if (keyHandler === onKey) keyHandler = null;
        resolve(by);
      }
      function onKey(k) {
        if (done || SCREEN.seq !== mySeq) return;
        if (k === 'ok' && Date.now() - start >= o.minMs) { finish('ok'); return; }
        if (k === 'back') hint = 'Zurück wird nicht gebraucht. Bitte einfach zuhören und zusehen.';
        else if (k === 'ok') hint = 'Bitte noch etwas zuhören und zusehen: OK geht in ' + secs(o.minMs - (Date.now() - start)) + ' s.';
        render();
        setTimeout(function () { hint = ''; }, 2500);
      }
      keyHandler = onKey;
      var tick = setInterval(function () {
        if (done) return;
        if (Date.now() - start >= o.ms) { finish('time'); return; }
        render();
      }, 250);
      render();
    });
  }

  // ---- the engine

  var eng = null;
  var msgs = [];         // [rel, type, payload] since the current case's tune
  var allState = [];     // every state message of the run: [rel, phase, channelId]
  var channels = null;   // the last `channels` payload
  var listError = null;
  function createEngine() {
    eng = FTV.createEngine({ onError: function (e) { R.errors.push([rel(), 'handler: ' + String(e && e.stack || e).slice(0, 400)]); } });
    ['channels', 'state', 'tracks', 'firstFrame', 'stats', 'signal', 'error', 'epg', 'sweepProgress'].forEach(function (type) {
      eng.on(type, function (p) {
        if (type === 'channels') { channels = p; return; }
        if (type === 'epg') return;
        if (type === 'error' && !p.channelId) listError = p;
        if (type === 'state') allState.push([rel(), p.phase, p.channelId]);
        if (msgs.length < 1500) msgs.push([rel(), type, p]);
      });
    });
  }
  function lastOf(type, id) {
    for (var i = msgs.length - 1; i >= 0; i--) {
      var m = msgs[i];
      if (m[1] === type && (!id || !m[2] || m[2].channelId === undefined || m[2].channelId === id)) return m[2];
    }
    return null;
  }

  async function loadList() {
    for (var attempt = 1; attempt <= 3; attempt++) {
      channels = null; listError = null;
      eng.send('init', { box: '', profile: 'fast' });
      eng.send('setFormat', { format: 0 });
      eng.send('loadChannels', { separate: false, radio: true });
      var got = await waitFor(function () { return channels || listError; }, 30000);
      R.list = { attempt: attempt, ok: !!channels, error: listError, count: channels ? channels.channels.length : 0, at: rel() };
      if (channels) return true;
      progress('Senderliste: ' + (listError ? listError.code : 'keine Antwort') + ', Versuch ' + attempt, R.list);
      if (got === null && attempt === 3) break;
      await sleep(5000);
    }
    return false;
  }

  function brief(c) { return c ? { id: c.id, num: c.num, name: c.name, kind: c.kind, mux: c.mux } : null; }

  // The channels of the run, by name in the box's list.
  function pickChannels() {
    var all = channels.channels;
    function byName(re, kind) {
      for (var i = 0; i < all.length; i++) if (re.test(all[i].name) && (!kind || (kind === 'radio') === (all[i].kind === 'radio'))) return all[i];
      return null;
    }
    var radio1 = byName(/^bayern\s*1$/i, 'radio');
    var radio2 = null;
    var radios = all.filter(function (c) { return c.kind === 'radio' && (!radio1 || c.id !== radio1.id); });
    if (radio1) {
      // on the same multiplex as Bayern 1 (the same broadcaster's AAC-LATM), Bayern 2 first
      var same = radios.filter(function (c) { return c.mux === radio1.mux; });
      radio2 = same.filter(function (c) { return /^bayern\s*2$/i.test(c.name); })[0] || same.filter(function (c) { return /^bayern|^br[\s-]|^b5/i.test(c.name); })[0] || same[0] || null;
    }
    if (!radio2) radio2 = radios[0] || null;
    var found = {
      radio1: radio1, radio2: radio2,
      wedotv: byName(/^wedotv\s*movies\s*hd$/i, 'tv'),
      qvc: byName(/^qvc\s*hd$/i, 'tv'),
      lilo: byName(/^lilo\.?\s*tv$/i, 'tv')
    };
    R.channels = {};
    Object.keys(found).forEach(function (k) { R.channels[k] = brief(found[k]); });
    return found;
  }

  // ---- the cases

  var LATM_VARIANTS = ['pass', 'adts', 'adts2'];
  var EXTRA = {
    repeat: { value: 'repeat', label: 'Nochmal abspielen', extra: true },
    skip: { value: 'skip', label: 'Diesen Teil überspringen', extra: true },
    blank: { value: 'blank', label: 'Bild 10 Sekunden ohne Text zeigen', extra: true }
  };
  var SOUND = [['good', 'Ja, der Ton ist gut'], ['faulty', 'Ja, aber mit Aussetzern, Knacken oder Rauschen'], ['none', 'Nein, kein Ton']];
  var Q = {
    sound: { ask: 'Ist Ton zu hören?', note: 'Bitte nur nach dem Ton gehen.', items: SOUND },
    soundTv: { ask: 'Ist Ton zu hören?', items: SOUND },
    pictureOk: { ask: 'Wie läuft das Bild?', items: [['ok', 'Flüssig'], ['jerky', 'Es ruckelt oder bleibt stehen'], ['none', 'Kein Bild']], picture: true },
    dropouts: { ask: 'Gab es Aussetzer?', note: 'Aussetzer: Das Bild bleibt kurz stehen oder der Ton setzt aus.', items: [['none', 'Nein, keine Aussetzer'], ['rare', 'Ja, selten (ein- oder zweimal)'], ['often', 'Ja, oft (alle paar Sekunden)']] },
    compare: { ask: 'Verglichen mit dem ersten Durchgang eben:', note: 'Gleicher Sender, andere Einstellung.', items: [['better', 'Besser (weniger Aussetzer)'], ['same', 'Gleich'], ['worse', 'Schlechter (mehr Aussetzer)']] },
    interlace: { ask: 'Sieht man an bewegten Kanten feine waagerechte Streifen, wie bei einem Kamm?', items: [['yes', 'Ja, Kamm-Streifen zu sehen'], ['no', 'Nein, die Kanten sind sauber'], ['unsure', 'Kann ich nicht sagen']], picture: true },
    proportions: { ask: 'Stimmen die Proportionen (Gesichter, runde Dinge, Schrift)?', items: [['right', 'Ja, sieht richtig aus'], ['squeezed', 'Nein, zu schmal (gestaucht)'], ['stretched', 'Nein, zu breit (gestreckt)'], ['unsure', 'Kann ich nicht sagen']], picture: true }
  };

  function caseDef(id) {
    var m = /^(r1|r2)-(pass|adts|adts2)$/.exec(id);
    if (m) {
      var variant = LATM_VARIANTS.indexOf(m[2]) + 1;
      var r2all = m[1] === 'r2' && RUN.r2 && RUN.r2.length > 1;
      return {
        id: id, pick: m[1] === 'r1' ? 'radio1' : 'radio2', latm: m[2], bufferMs: 1000, radio: true,
        watchMs: 15000, minWatchMs: 6000, questions: ['sound'],
        label: function (ch) { return ch.name + (m[1] === 'r1' || r2all ? ', Variante ' + variant + ' von 3' : ''); },
        what: function (ch) { return ch.name + ' läuft' + (m[1] === 'r1' || r2all ? ' (Variante ' + variant + ' von 3)' : '') + '.\nBitte zuhören: Ist Ton da, und klingt er sauber?'; }
      };
    }
    if (id === 'wedotv') {
      return { id: id, pick: 'wedotv', bufferMs: 1000, watchMs: 20000, minWatchMs: 8000, questions: ['soundTv', 'pictureOk'],
        label: function (ch) { return ch.name; },
        what: function (ch) { return ch.name + ' läuft. Bitte auf Ton und Bild achten.'; } };
    }
    if (id === 'qvc-1s' || id === 'qvc-2s') {
      var first = id === 'qvc-1s';
      return { id: id, pick: 'qvc', bufferMs: first ? 1000 : 2000, watchMs: 60000, minWatchMs: 45000, timing: true,
        questions: first ? ['dropouts', 'interlace', 'proportions'] : ['dropouts', 'compare'],
        label: function (ch) { return ch.name + ', Durchgang ' + (first ? 1 : 2) + ' von 2'; },
        what: function (ch) {
          return ch.name + ' läuft, Durchgang ' + (first ? '1' : '2') + ' von 2 (etwa eine Minute' + (first ? '' : ', andere Einstellung') + ').\n' +
            'Bitte auf Aussetzer achten: Das Bild bleibt kurz stehen oder der Ton setzt aus.' +
            (first ? '\nAuch auf Kamm-Streifen an bewegten Kanten und auf die Proportionen achten.' : '');
        } };
    }
    if (id === 'lilo') {
      return { id: id, pick: 'lilo', bufferMs: 1000, watchMs: 20000, minWatchMs: 8000, questions: ['interlace', 'proportions', 'soundTv'],
        label: function (ch) { return ch.name; },
        what: function (ch) { return ch.name + ' läuft.\nBitte auf Kamm-Streifen an bewegten Kanten, auf die Proportionen und auf den Ton achten.'; } };
    }
    return null;
  }
  var PLAN = ['r1-pass', 'r1-adts', 'r1-adts2', 'r2', 'wedotv', 'qvc-1s', 'qvc-2s', 'lilo'];

  var SCORE = { good: 2, faulty: 1, none: 0 };
  function answerOf(rec, q) {
    var a = (rec.answers || []).filter(function (x) { return x.q === q && x.answer !== 'blank'; });
    return a.length ? a[a.length - 1].answer : null;
  }
  // the last finished record of a case id (a repeat replaces the earlier attempts)
  function recordOf(id) {
    var list = R.cases.filter(function (c) { return c.id === id && c.final; });
    return list.length ? list[list.length - 1] : null;
  }
  function latmScores(prefix) {
    var s = {};
    LATM_VARIANTS.forEach(function (v) {
      var r = recordOf(prefix + '-' + v);
      var a = r ? answerOf(r, 'sound') : null;
      s[v] = a && SCORE[a] !== undefined ? SCORE[a] : r ? 0 : null;
    });
    return s;
  }
  // the second radio: the best variant of Bayern 1 (ties: pass, then adts), or all three
  // when none was rated audible
  function r2Variants() {
    var s = latmScores('r1');
    var best = null;
    LATM_VARIANTS.forEach(function (v) { if (s[v] !== null && s[v] >= 1 && (best === null || s[v] > s[best])) best = v; });
    return best ? [best] : LATM_VARIANTS.slice();
  }

  var CODE_TEXT = {
    UNSUPPORTED_FORMAT: 'Format nicht unterstützt', NO_DATA: 'Keine Daten vom Sender', TUNERS_BUSY: 'Alle Empfänger der FRITZ!Box sind belegt',
    BOX_UNREACHABLE: 'FRITZ!Box oder Dienst nicht erreichbar', SCRAMBLED: 'Sender verschlüsselt', UNKNOWN_CHANNEL: 'Sender nicht in der Liste',
    NETWORK_DOWN: 'Kein Netzwerk', timeout: 'Keine Antwort innerhalb von 25 Sekunden'
  };

  var lastTuneAt = 0;
  var tunedId = null;    // channel the engine is on (playing or tuning), null after stop/error

  function partText(id) {
    var doneIds = {};
    R.cases.forEach(function (c) { if (c.final) doneIds[c.id] = true; });
    var n = Object.keys(doneIds).length;
    var left = RUN.queue.filter(function (q) { return !doneIds[q]; }).length;
    return 'Teil ' + Math.min(n + 1, n + left) + ' von ' + (n + left);
  }

  async function stopEngine(why) {
    if (!tunedId) return;
    var from = allState.length;
    eng.send('stop', {});
    tunedId = null;
    await waitFor(function () { return allState.slice(from).some(function (s) { return s[1] === 'idle'; }); }, 3000);
    progress('gestoppt (' + why + ')');
  }

  async function tune(def, ch, rec) {
    // the same channel again (other options, a repeat): stop first, so the tune is new at the box
    if (tunedId === ch.id) await stopEngine('same channel again');
    var wait = lastTuneAt + TUNE_GAP_MS - Date.now();
    plane(false);
    screen('tuning', { caseId: def.id, attempt: rec.attempt });
    keyHandler = null;
    panel({ step: rec.part, playing: 'Schalte um auf ' + def.label(ch) + ' …', ask: '', note: 'Bitte einen Moment warten.', keys: '', timer: '' });
    if (wait > 0) await sleep(wait);
    rec.options = eng.real.configure({ bufferMs: def.bufferMs, svcTune: { psi: null, latm: def.latm || null }, minTuneGapMs: 4000 });
    msgs = [];
    lastTuneAt = Date.now();
    rec.requestedAt = rel();
    eng.send('tune', { channelId: ch.id });
    tunedId = ch.id;
    var end = await waitFor(function () {
      for (var i = 0; i < msgs.length; i++) {
        var m = msgs[i];
        if (m[1] === 'state' && m[2].channelId === ch.id && (m[2].phase === 'playing' || m[2].phase === 'error')) return m[2].phase;
      }
      return null;
    }, TUNE_WAIT_MS);
    rec.result = end || 'timeout';
    rec.afterMs = rel() - rec.requestedAt;
    rec.phases = msgs.filter(function (m) { return m[1] === 'state'; }).map(function (m) { return [m[0] - rec.requestedAt, m[2].phase]; });
    rec.firstFrame = lastOf('firstFrame', ch.id);
    rec.tracks = lastOf('tracks', ch.id);
    rec.error = lastOf('error', ch.id);
    if (rec.result !== 'playing') tunedId = rec.result === 'error' ? null : tunedId;
    return rec.result;
  }

  function engineFacts(rec) {
    var cur = eng.real.current();
    if (!cur) return;
    rec.engine = {
      gen: cur.gen, tuneId: cur.tuneId, marks: cur.marks, timing: cur.timing, svcOpts: cur.svcOpts, svcAnswer: cur.svcAnswer,
      bufferMs: cur.bufferMs, buffer: cur.buffer, prepRetries: cur.prepRetries, retryLog: cur.retryLog, retries: cur.retries,
      restarts: cur.restarts, stalls: cur.stalls, holds: cur.holds, display: cur.display, playerError: cur.playerError,
      audioSel: cur.audioSel
    };
    rec.avTracks = cur.avTracks;
    rec.facts = cur.facts;
    rec.pmtVsAv = cur.tracks && cur.tracks.diag ? cur.tracks.diag : null;
    try { rec.streamInfo = eng.real.player.streamInfo(); } catch (e) { rec.streamInfo = { error: errText(e) }; }
  }

  function slimSvcStats(s) {
    if (!s) return null;
    return {
      tuneId: s.tuneId, kbps: s.kbps, rtpLoss: s.rtpLoss, ccErrors: s.ccErrors, ccAv: s.ccAv, upS: s.upS, cpuPct: s.cpuPct,
      datagrams: s.datagrams, packets: s.packets, latm: s.latm, tablesPaused: s.tablesPaused,
      rtp: s.rtp ? { packets: s.rtp.packets, lost: s.rtp.lost, maxGapMs: s.rtp.maxGapMs, gaps: s.rtp.gaps } : null,
      skewMs: s.timing ? s.timing.skewMs : null
    };
  }

  // the engine's stats messages of the case, compact, and what they add up to
  function statsOf(rec) {
    var list = msgs.filter(function (m) { return m[1] === 'stats'; });
    var series = list.map(function (m) {
      var p = m[2];
      return [m[0] - rec.requestedAt, p.kbps, p.rtpLoss, p.ccErrors, p.pauses100, p.maxPauseMs, p.holds, p.holdMs, p.svcCpuPct, p.bufferMs];
    });
    var last = list.length ? list[list.length - 1][2] : null;
    var cpu = list.map(function (m) { return m[2].svcCpuPct; }).filter(function (v) { return num(v) !== null; });
    var kbps = list.map(function (m) { return m[2].kbps; }).filter(function (v) { return num(v) !== null; });
    var svc = eng.real.lastStats();
    var mine = svc && rec.engine && svc.tuneId === rec.engine.tuneId ? svc : null;
    return {
      columns: ['tMs', 'kbps', 'rtpLoss', 'ccErrors', 'pauses100', 'maxPauseMs', 'holds', 'holdMs', 'svcCpuPct', 'bufferMs'],
      series: series,
      summary: {
        n: list.length,
        seconds: series.length ? Math.round((series[series.length - 1][0] - series[0][0]) / 1000) : 0,
        kbpsMean: kbps.length ? Math.round(kbps.reduce(function (a, b) { return a + b; }, 0) / kbps.length) : null,
        rtpLoss: last ? last.rtpLoss : null, ccErrors: last ? last.ccErrors : null, ccAv: mine ? num(mine.ccAv) : null,
        pauses100: last ? last.pauses100 : null, maxPauseMs: last ? last.maxPauseMs : null,
        holds: last ? last.holds : null, holdMs: last ? last.holdMs : null, bufferMs: last ? last.bufferMs : null,
        svcCpuPctMean: cpu.length ? Math.round(cpu.reduce(function (a, b) { return a + b; }, 0) / cpu.length * 10) / 10 : null,
        svcCpuPctMax: cpu.length ? Math.max.apply(null, cpu) : null,
        svcUp: last ? last.svcUp : null, restarts: last ? last.restarts : null
      },
      svcLast: mine ? slimSvcStats(mine) : null,
      signal: lastOf('signal')
    };
  }

  async function errorScreen(def, ch, rec) {
    var code = rec.error ? rec.error.code : rec.result === 'timeout' ? 'timeout' : 'unknown';
    plane(false);
    var a = await choose({
      screen: 'error', caseId: def.id, attempt: rec.attempt, q: 'error', step: rec.part,
      playing: def.label(ch) + ' ließ sich nicht abspielen.',
      ask: 'Meldung: ' + (CODE_TEXT[code] || code),
      note: 'Das wird mitgeschrieben. Nochmal versuchen oder weiter?',
      items: (rec.attempt < MAX_ATTEMPTS ? [{ value: 'retry', label: 'Nochmal versuchen' }] : []).concat([{ value: 'next', label: 'Weiter mit dem nächsten Teil' }]),
      timeoutMs: ERROR_MS
    });
    rec.answers.push({ q: 'error', answer: a.value || 'noAnswer', label: a.label, by: a.by, ms: a.ms, at: rel() });
    return a.value === 'retry' && rec.attempt < MAX_ATTEMPTS ? 'retry' : 'next';
  }

  // Plays one case (one attempt). Returns 'done', 'repeat' or 'retry'.
  async function runCase(def, ch, attempt) {
    var rec = {
      id: def.id, attempt: attempt, part: partText(def.id), channel: brief(ch), want: { latm: def.latm || null, bufferMs: def.bufferMs },
      startedAt: rel(), options: null, requestedAt: null, result: null, afterMs: null, phases: null, firstFrame: null,
      tracks: null, error: null, engine: null, avTracks: null, streamInfo: null, facts: null, stats: null, timing: null,
      watch: null, answers: [], actions: [], outcome: null, final: false
    };
    R.cases.push(rec);
    progress(def.id + ' (' + rec.part + ', Versuch ' + attempt + '): ' + ch.name + ' latm ' + (def.latm || '-') + ', Puffer ' + def.bufferMs + ' ms');
    var res = await tune(def, ch, rec);
    engineFacts(rec);
    if (res !== 'playing') {
      rec.stats = statsOf(rec);
      var next = await errorScreen(def, ch, rec);
      rec.outcome = next === 'retry' ? 'error, tried again' : 'error';
      rec.final = next !== 'retry';
      rec.endedAt = rel();
      await endCase(rec, def);
      return next === 'retry' ? 'retry' : 'done';
    }
    var tv = !!(rec.tracks && rec.tracks.video) || ch.kind !== 'radio';
    plane(tv);
    var w0 = Date.now();
    var by = await watch({ caseId: def.id, attempt: attempt, what: def.what(ch), ms: T(def.watchMs), minMs: T(def.minWatchMs) });
    rec.watch = { ms: Date.now() - w0, by: by };
    engineFacts(rec);
    if (def.timing) {
      var tm = await eng.real.service.timing();
      rec.timing = tm && tm.json ? tm.json : { error: tm ? tm.error || ('HTTP ' + tm.status) : 'no answer' };
    }
    var outcome = 'answered';
    for (var qi = 0; qi < def.questions.length; qi++) {
      var qid = def.questions[qi], q = Q[qid];
      var items = q.items.map(function (x) { return { value: x[0], label: x[1] }; });
      if (attempt < MAX_ATTEMPTS) items.push(EXTRA.repeat);
      items.push(EXTRA.skip);
      if (q.picture && tv) items.push(EXTRA.blank);
      var a = await choose({
        screen: 'ask', caseId: def.id, attempt: attempt, q: qid,
        step: rec.part + ' · Frage ' + (qi + 1) + ' von ' + def.questions.length,
        playing: 'Läuft: ' + def.label(ch), ask: q.ask, note: q.note || '', items: items
      });
      var ans = { q: qid, answer: a.value || 'noAnswer', label: a.label, by: a.by, ms: a.ms, moves: a.moves, at: rel() };
      rec.answers.push(ans);
      progress(def.id + ' ' + qid + ': ' + ans.answer + (a.by === 'timeout' ? ' (keine Taste)' : ''));
      if (a.value === 'blank') {
        rec.actions.push(['blank', rel()]);
        screen('blank', { caseId: def.id, attempt: attempt, q: qid, until: Date.now() + BLANK_MS });
        keyHandler = null;
        blank();
        await sleep(BLANK_MS);
        qi -= 1;           // the same question again
        continue;
      }
      if (a.value === 'repeat') { outcome = 'repeat'; break; }
      if (a.value === 'skip') { outcome = 'skipped'; break; }
    }
    // 'answered' needs one answer by key; only timeouts: 'no answer'
    if (outcome === 'answered' && !rec.answers.some(function (x) { return x.by === 'key'; })) outcome = 'no answer';
    rec.outcome = outcome;
    rec.final = outcome !== 'repeat';
    // an error after the picture came (the service ended the session, AVPlay stopped)
    var late = lastOf('error', ch.id);
    if (late && late !== rec.error) rec.lateError = late;
    rec.phasesAll = msgs.filter(function (m) { return m[1] === 'state'; }).map(function (m) { return [m[0] - rec.requestedAt, m[2].phase, m[2].channelId === ch.id ? null : m[2].channelId]; });
    engineFacts(rec);
    rec.stats = statsOf(rec);
    rec.endedAt = rel();
    await endCase(rec, def);
    return outcome === 'repeat' ? 'repeat' : 'done';
  }

  async function endCase(rec, def) {
    var s = rec.stats ? rec.stats.summary : {};
    save();
    await progress(def.id + ' fertig: ' + rec.result + (rec.firstFrame ? ' ' + rec.firstFrame.zapMs + ' ms' : '') +
      (rec.error ? ' ' + rec.error.code : '') + ', Antworten ' + rec.answers.map(function (a) { return a.q + '=' + a.answer; }).join(' ') +
      ', Verlust ' + s.rtpLoss + ', Pausen ' + s.pauses100 + ' (max ' + s.maxPauseMs + ' ms), Aussetzer ' + s.holds + ' (' + s.holdMs + ' ms), ccAv ' + s.ccAv +
      ', Dienst-CPU ' + s.svcCpuPctMean + '/' + s.svcCpuPctMax + ' %', rec);
  }

  function skipCase(def, why) {
    var rec = { id: def.id, attempt: 1, part: partText(def.id), channel: null, result: 'missing', outcome: 'skipped: ' + why, answers: [], final: true, startedAt: rel(), endedAt: rel() };
    R.cases.push(rec);
    save();
    return progress(def.id + ' übersprungen: ' + why, rec);
  }

  // ---- summary: which outcome suggests which default (dev/e3/RUN.md)

  var DROP = { none: 0, rare: 1, often: 2 };
  function summarize() {
    var r1 = latmScores('r1'), r2 = latmScores('r2');
    var total = {};
    LATM_VARIANTS.forEach(function (v) { total[v] = r1[v] === null && r2[v] === null ? null : (r1[v] || 0) + (r2[v] || 0); });
    var latm = null, latmWhy;
    var good1 = LATM_VARIANTS.filter(function (v) { return r1[v] === 2; });
    if (r1.pass === 2) { latm = 'pass'; latmWhy = 'Bayern 1 as the box sends it (pass) was rated good: no rewrap needed'; }
    else if (good1.length) {
      good1.sort(function (a, b) { return (total[b] || 0) - (total[a] || 0) || LATM_VARIANTS.indexOf(a) - LATM_VARIANTS.indexOf(b); });
      latm = good1[0]; latmWhy = latm + ' rated good on Bayern 1' + (r2[latm] !== null ? ' (second radio: ' + r2[latm] + ')' : '');
    } else {
      var faulty = LATM_VARIANTS.filter(function (v) { return r1[v] === 1 || r2[v] === 1; });
      latmWhy = faulty.length ? 'no variant rated good; with faults: ' + faulty.join(', ') : 'no variant rated audible (or no answers)';
    }
    var q1 = recordOf('qvc-1s'), q2 = recordOf('qvc-2s');
    var d1 = q1 ? answerOf(q1, 'dropouts') : null, d2 = q2 ? answerOf(q2, 'dropouts') : null, cmp = q2 ? answerOf(q2, 'compare') : null;
    var buf = null, bufWhy;
    if (d1 === 'none') { buf = 1000; bufWhy = 'no drop-outs with 1 s'; }
    else if (DROP[d1] !== undefined && (cmp === 'better' || (DROP[d2] !== undefined && DROP[d2] < DROP[d1]))) { buf = 2000; bufWhy = 'drop-outs with 1 s (' + d1 + '), fewer with 2 s (' + (d2 || '-') + ', compare ' + (cmp || '-') + ')'; }
    else if (DROP[d1] !== undefined && DROP[d2] !== undefined) { buf = 1000; bufWhy = 'drop-outs with 1 s (' + d1 + ') not fewer with 2 s (' + d2 + ', compare ' + (cmp || '-') + '): the buffer does not cure them'; }
    else bufWhy = 'not enough answers';
    function stat(r) { var s = r && r.stats ? r.stats.summary : null; return s ? { holds: s.holds, holdMs: s.holdMs, pauses100: s.pauses100, maxPauseMs: s.maxPauseMs, rtpLoss: s.rtpLoss, ccAv: s.ccAv, seconds: s.seconds } : null; }
    var picture = {};
    ['qvc-1s', 'lilo'].forEach(function (id) {
      var r = recordOf(id);
      picture[id] = r ? { interlace: answerOf(r, 'interlace'), proportions: answerOf(r, 'proportions'), video: r.tracks && r.tracks.video ? r.tracks.video : null } : null;
    });
    var answers = 0, none = 0;
    R.cases.forEach(function (c) { (c.answers || []).forEach(function (a) { if (a.answer === 'noAnswer') none += 1; else answers += 1; }); });
    var w = recordOf('wedotv');
    var lilo = recordOf('lilo');
    return {
      latm: { scoresBayern1: r1, scoresRadio2: r2, total: total, radio2: R.channels && R.channels.radio2 ? R.channels.radio2.name : null, radio2Variants: RUN.r2, suggestion: latm, why: latmWhy },
      buffer: { dropouts1s: d1, dropouts2s: d2, compare: cmp, measured1s: stat(q1), measured2s: stat(q2), suggestion: buf, why: bufWhy },
      picture: picture,
      wedotv: w ? { sound: answerOf(w, 'soundTv'), picture: answerOf(w, 'pictureOk'), result: w.result, audio: w.tracks ? w.tracks.audio : null } : null,
      liloSound: lilo ? answerOf(lilo, 'soundTv') : null,
      answers: answers, noAnswer: none,
      skipped: R.cases.filter(function (c) { return /^skipped/.test(c.outcome || ''); }).map(function (c) { return c.id; }),
      repeats: R.cases.filter(function (c) { return c.outcome === 'repeat'; }).map(function (c) { return c.id + '#' + c.attempt; }),
      errors: R.cases.filter(function (c) { return c.error; }).map(function (c) { return c.id + '#' + c.attempt + ' ' + c.error.code; }),
      retriesAfterPrepare: R.cases.filter(function (c) { return c.engine && c.engine.prepRetries; }).map(function (c) { return c.id + '#' + c.attempt + ' ' + JSON.stringify(c.engine.retryLog); })
    };
  }

  // German lines for the Fertig screen (in case the report does not arrive)
  function doneLines() {
    var out = [];
    R.cases.filter(function (c) { return c.final; }).forEach(function (c) {
      var name = c.channel ? c.channel.name : c.id;
      var m = /^(r1|r2)-(\w+)$/.exec(c.id);
      if (m && c.channel) name += ' V' + (LATM_VARIANTS.indexOf(m[2]) + 1);
      if (/^qvc/.test(c.id)) name += c.id === 'qvc-1s' ? ' (1)' : ' (2)';
      var a = (c.answers || []).filter(function (x) { return x.q !== 'error' && x.answer !== 'blank'; }).map(function (x) { return x.answer === 'noAnswer' ? '–' : x.label; });
      out.push(name + ': ' + (c.result === 'playing' ? (a.join(' · ') || '–') : c.result === 'missing' ? 'nicht in der Liste' : 'Fehler ' + (c.error ? c.error.code : c.result)));
    });
    return out;
  }

  // ---- the run

  async function finish(reason) {
    R.finishReason = reason;
    keyHandler = null;
    plane(false);
    screen('ending');
    panel({ step: '', playing: 'Fast fertig …', ask: '', note: 'Der Empfänger wird freigegeben und der Bericht gesendet.', keys: '', timer: '' });
    var from = allState.length;
    eng.send('stop', {});
    tunedId = null;
    await waitFor(function () { return allState.slice(from).some(function (s) { return s[1] === 'idle'; }); }, 4000);
    await sleep(1500);
    var st = await eng.real.service.status();
    var j = st && st.json ? st.json : null;
    R.service = {
      status: j ? { version: j.version, node: j.node, uptimeMs: j.uptimeMs, state: j.state, lastTeardown: j.lastTeardown, lastError: j.lastError, memory: j.memory, internalErrors: j.internalErrors } : { error: st ? st.error : 'no answer' }
    };
    var lg = await FTV.net.request({ url: eng.real.service.url('/log'), timeoutMs: 5000 });
    R.service.log = lg && lg.json && lg.json.lines ? lg.json.lines.slice(-200) : { error: lg ? lg.error || ('HTTP ' + lg.status) : 'no answer' };
    var snap = eng.real.snapshot();
    R.engine = {
      options: eng.real.options(), createdAt: snap.createdAt, service: snap.service, worker: snap.worker, list: snap.list,
      history: snap.history.map(function (h) { return { gen: h.gen, name: h.name, tuneId: h.tuneId, error: h.error, prepRetries: h.prepRetries, buffer: h.buffer, svcAnswer: h.svcAnswer, stopReason: h.stopReason, firstFrame: h.firstFrame }; }),
      log: eng.real.log().slice(-250)
    };
    R.summary = summarize();
    R.finished = true;
    R.ok = true;
    R.finishedAt = new Date().toISOString();
    R.wallMs = RUN.startedAtMs ? Date.now() - RUN.startedAtMs : null;
    save();
    var code = 0;
    for (var i = 1; i <= 3 && code !== 200; i++) {
      code = await post('/report', R);
      R.reportPosts.push([rel(), code]);
      if (code !== 200 && i < 3) await sleep(3000);
    }
    try { eng.real.close(); } catch (e) { /* ignore */ }
    var lines = doneLines();
    screen('done', { report: code });
    panel({
      step: '', playing: 'Fertig – vielen Dank!',
      ask: 'Der Test ist beendet, der Empfänger der FRITZ!Box ist wieder frei.',
      note: (code === 200 ? 'Der Bericht ist beim PC angekommen.' : 'Der Bericht kam beim PC nicht an. Bitte ein Foto von diesem Bild machen.') + '\n' + lines.join('\n'),
      keys: 'OK (oder Zurück) schließt die App.', timer: ''
    });
    keyHandler = function (k) {
      if (k !== 'ok' && k !== 'back') return;
      keyHandler = null;
      progress('App wird beendet (' + (k === 'ok' ? 'OK' : 'Zurück') + ')').then(function () {
        try { tizen.application.getCurrentApplication().exit(); } catch (e) { document.title = 'exit'; }
      });
    };
    progress('Fertig (' + reason + '), Bericht ' + code);
  }

  async function intro(resumed) {
    var limit = resumed ? RESUME_INTRO_MS : INTRO_MS;
    var a = await choose({
      screen: 'intro', q: 'start', step: '',
      playing: resumed ? 'Der Test geht weiter.' : 'Gleich spielt Fritizen nacheinander einige Sender.',
      ask: resumed ? 'Es geht mit dem nächsten Teil weiter.' : 'Nach jedem Sender kommt eine kurze Frage zu Ton oder Bild.',
      note: resumed ? '' : 'Bitte die Lautstärke vorher passend einstellen. Dauer: etwa 10 Minuten.\n' +
        'Bedienung: ▲ ▼ wählen, OK bestätigen. Weitere Tasten braucht es nicht.\n' +
        'Wer nichts drückt: Nach 25 Sekunden geht es von selbst weiter.',
      items: [{ value: 'start', label: 'Test starten' }],
      preselect: 0,
      keys: 'OK: starten',
      timeoutMs: limit,
      timerText: function (left) { return 'Startet von selbst in ' + secs(left) + ' s.'; }
    });
    R.loads[R.loads.length - 1].start = { by: a.by, ms: a.ms };
  }

  async function main() {
    var saved = loadSaved();
    if (saved) {
      R.runId = saved.runId; R.startedAt = saved.startedAt; RUN.startedAtMs = saved.startedAtMs;
      RUN.queue = saved.queue; RUN.r2 = saved.r2; R.cases = saved.cases || []; R.loads = saved.loads || [];
      // the box's 4 s also hold across a restart of the app
      lastTuneAt = typeof saved.lastTuneAt === 'number' ? saved.lastTuneAt : 0;
    } else {
      RUN.startedAtMs = Date.now();
      R.runId = 'e3a-' + RUN.startedAtMs.toString(36);
      R.startedAt = new Date(RUN.startedAtMs).toISOString();
      RUN.queue = PLAN.slice();
    }
    R.loads.push({ at: new Date().toISOString(), resumed: !!saved, done: R.cases.filter(function (c) { return c.final; }).map(function (c) { return c.id; }) });
    plane(false);
    panel({ playing: 'Fritizen wird vorbereitet …', ask: '', note: '', keys: '', timer: '' });
    createEngine();
    progress(saved ? 'Runde A geht weiter (' + RUN.queue.length + ' Teile übrig)' : 'Runde A gestartet', { build: BUILD, ua: R.ua, resumed: !!saved, queue: RUN.queue });
    var listing = loadList();
    await intro(!!saved);
    var ok = await listing;
    if (!ok) { R.error = 'no channel list: ' + JSON.stringify(R.list); await finish('no channel list'); return; }
    var found = pickChannels();
    progress('Sender: ' + Object.keys(R.channels).map(function (k) { return k + '=' + (R.channels[k] ? R.channels[k].name : '-'); }).join(', '), R.channels);
    save();
    while (RUN.queue.length) {
      if (Date.now() - RUN.startedAtMs > LIMIT_MS) { R.error = 'time limit ' + LIMIT_MS + ' ms'; break; }
      var id = RUN.queue[0];
      if (id === 'r2') {
        RUN.r2 = r2Variants();
        RUN.queue = RUN.r2.map(function (v) { return 'r2-' + v; }).concat(RUN.queue.slice(1));
        progress('zweiter Radiosender: ' + (found.radio2 ? found.radio2.name : '-') + ' mit ' + RUN.r2.join(', '), { r2: RUN.r2, scores: latmScores('r1') });
        save();
        continue;
      }
      // finished before the app was closed (the queue was not saved after it)
      if (recordOf(id)) { RUN.queue.shift(); save(); continue; }
      var def = caseDef(id);
      var ch = found[def.pick];
      if (!ch) { await skipCase(def, 'channel not in the list (' + def.pick + ')'); RUN.queue.shift(); save(); continue; }
      var attempt = R.cases.filter(function (c) { return c.id === id; }).length + 1;
      var r = await runCase(def, ch, attempt);
      if (r === 'done') { RUN.queue.shift(); save(); }
    }
    await finish(RUN.queue.length ? 'limit' : 'all cases');
  }

  function boot() {
    main().catch(function (e) {
      R.errors.push([rel(), 'run: ' + errText(e) + ' ' + String(e && e.stack || '').slice(0, 600)]);
      R.error = 'run failed: ' + errText(e);
      finish('failure').catch(function () { /* nothing left */ });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
