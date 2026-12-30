// SPDX-License-Identifier: GPL-3.0-or-later
// E3 "Mitlesen" run on the TV (dev only; the page of the package tools/tv-e3.sh readalong builds,
// never part of the app). It answers what the mockup dev/mock/readalong.html leaves open:
//   part p  does AVPlay show the TV picture smaller, beside a column of text? The picture goes
//           small and full again while it plays, then a channel is opened small. The viewer
//           says what is to be seen, the page records the calls, the holds of the player's
//           clock and the page's longest frame;
//   part v  how long before its picture is a subtitle there? Up to four channels, on each the
//           DVB subtitles and the teletext subtitles, shown as the app shows them. The figures
//           are the engine's own (js/engine/subtitles.js, snapshot().last). They hold as far
//           as its reckoning of the picture's time does (docs/known-issues.md, issue 4), so the viewer
//           says whether the subtitles come with the words.
// Keys: ▲ ▼ choose an answer, OK takes it. A question without an answer ends by itself. Back ends
// the run; OK outside a question does nothing (a second press must not end it).
// The rules for the box are those of the other pages: tunes 4.5 s apart, and the run ends on the first
// RTSP request without an answer. Fields and how to read them: dev/e3/RUN.md.
// window.FTV_E3 = { report, timeScale }. ES2017, classic script.
(function () {
  'use strict';
  var FTV = window.FTV;
  var U = window.FTV_E3U;
  var run = U.run({ kind: 'fritizen-e3-readalong', name: 'Mitlesen', storeKey: 'ftv.e3.readalong', limitMs: 35 * 60000, parts: ['p', 'v'] });
  var R = run.R, T = run.T, brief = U.brief, errText = U.errText;
  var GAP_MS = 4500;                        // between two tunes: never scaled
  var PLAY_WAIT_MS = 20000;
  var NO_ANSWER_MS = 3000;
  var BOX_WAIT_MS = T(60000);
  var ASK_MS = T(45000);
  var LOOK_MS = T(4000);                    // a picture stands this long before it changes
  var SETTLE_MS = 2500;                     // after a change of size: holds and frames counted
  var LIST_WAIT_MS = T(60000);              // for the kind to appear among the channel's subtitles
  var MIN_MS = T(45000), MAX_MS = T(150000), ENOUGH = 12;   // a stretch of part v
  var FULL = [0, 0, 1920, 1080];
  var SMALL = [56, 150, 1096, 616];         // as in dev/mock/readalong.css
  R.rules = { gapMs: GAP_MS, playWaitMs: PLAY_WAIT_MS, noAnswerMs: NO_ANSWER_MS, askMs: ASK_MS, settleMs: SETTLE_MS, listWaitMs: LIST_WAIT_MS, minMs: MIN_MS, maxMs: MAX_MS, enough: ENOUGH, small: SMALL };

  var el = function (id) { return document.getElementById(id); };
  var stopWatch = null, found = null;

  // ---- subtitles, drawn by the app's own renderer (js/ui/subtitles.js, loaded after this file)

  var renderers = {}, drawSubs = null;
  FTV.ui = FTV.ui || {};
  FTV.ui.register = function (name, init) { renderers[name] = init; };
  FTV.selectors = { subtitle: function (view) { return view; } };
  function showSubtitle(m) {
    if (!drawSubs) drawSubs = renderers.subtitles({ doc: document, byId: el });
    var pic = m && m.picture ? m.picture : null;
    drawSubs(pic && pic.regions ? pic : m && m.cells ? m.cells : null);
  }

  // ---- the size of the picture

  // The engine asks tracks.displayFor for every player it opens and on `setFormat`: with this in
  // its way a channel is opened small as the app would open it, before AVPlay prepares.
  var rect = FULL;
  var displayFor = FTV.engineTracks.displayFor;
  FTV.engineTracks.displayFor = function () {
    var d = displayFor.apply(this, arguments);
    return rect === FULL ? d : { method: d.method, rect: rect.slice(), roi: null, why: 'small (' + rect.join(',') + ')' };
  };
  var withObject = false;                   // the <object> of the player gets the same place
  function placeObject() {
    var o = el('av-player').style, r = withObject ? rect : FULL;
    o.left = r[0] + 'px'; o.top = r[1] + 'px'; o.width = r[2] + 'px'; o.height = r[3] + 'px';
  }
  function frame(on) {
    var f = el('frame');
    f.style.left = (SMALL[0] - 6) + 'px'; f.style.top = (SMALL[1] - 6) + 'px';
    f.style.width = SMALL[2] + 'px'; f.style.height = SMALL[3] + 'px';
    f.classList.toggle('is-on', !!on);
  }

  function holds() {
    var s = run.eng.real.player.snapshot();
    return s ? { n: s.nHolds, ms: s.holdMs, errors: (s.errors || []).length } : { n: 0, ms: 0, errors: 0 };
  }
  // the page's longest wait for a frame until the returned function is called
  function frames() {
    var last = performance.now(), max = 0, on = true;
    requestAnimationFrame(function step() {
      var t = performance.now();
      if (t - last > max) max = t - last;
      last = t;
      if (on) requestAnimationFrame(step);
    });
    return function () { on = false; return Math.round(max); };
  }
  function clock() { return run.eng.real.player.currentTime(); }

  // the size while a channel plays; -> the record of the change
  async function resize(to) {
    rect = to;
    placeObject();
    frame(to !== FULL);
    var before = holds(), stop = frames(), c0 = clock(), t0 = performance.now();
    run.eng.send('setFormat', { format: 0 });
    var callMs = Math.round((performance.now() - t0) * 10) / 10;
    var d = run.eng.real.player.display();
    var maxFrame;
    try { await run.sleep(SETTLE_MS); } finally { maxFrame = stop(); }
    var after = holds(), c1 = clock();
    return {
      to: to === FULL ? 'full' : 'small', rect: to.slice(), object: withObject, results: d.applied ? d.applied.results : null, callMs: callMs,
      holds: after.n - before.n, holdMs: after.ms - before.ms, errors: after.errors - before.errors, maxFrameMs: maxFrame,
      // how far the player's clock fell behind the time that passed
      clockBehindMs: typeof c0 === 'number' && typeof c1 === 'number' ? Math.round(performance.now() - t0 - (c1 - c0)) : null
    };
  }

  // ---- questions

  var asking = null;                        // { q, options, focus, take }
  run.onKey = function (code) {
    if (code === 13 && !asking) return true;
    if (!asking || (code !== 38 && code !== 40 && code !== 13)) return false;
    if (code === 13) { if (asking.focus >= 0) asking.take(asking.options[asking.focus][0], 'key'); return true; }
    var n = asking.options.length;
    asking.focus = asking.focus < 0 ? (code === 40 ? 0 : n - 1) : (asking.focus + (code === 40 ? 1 : n - 1)) % n;
    paint();
    return true;
  };
  function paint() {
    var rows = el('ask-list').children;
    for (var i = 0; i < rows.length; i++) rows[i].classList.toggle('is-focus', i === asking.focus);
  }
  // options: [[id, German text]]; nothing is chosen beforehand. -> { q, answer (id or null), by, ms }
  async function ask(q, text, options) {
    var t0 = Date.now(), got = null;
    asking = { q: q, options: options, focus: -1, take: function (id, by) { got = { q: q, answer: id, by: by, ms: Date.now() - t0 }; } };
    el('ask-q').textContent = text;
    el('ask-foot').textContent = '▲ ▼ wählen, OK bestätigt. Ohne Antwort geht es nach ' + Math.round(ASK_MS / 1000) + ' Sekunden weiter.';
    el('ask-list').textContent = '';
    options.forEach(function (o) {
      var d = document.createElement('div');
      d.className = 'ask-row';
      d.textContent = o[1];
      el('ask-list').appendChild(d);
    });
    el('ask').classList.add('is-on');
    run.setPhase('ask');
    try { await run.waitFor(function () { return got; }, ASK_MS, 50); }
    finally { asking = null; el('ask').classList.remove('is-on'); if (!run.ended) run.setPhase('running'); }
    got = got || { q: q, answer: null, by: 'time', ms: Date.now() - t0 };
    run.progress('Antwort ' + q + ': ' + (got.answer || '(keine Taste)'), got);
    return got;
  }
  var state = window.FTV_E3_STATE;
  window.FTV_E3_STATE = function () { var s = state(); s.q = asking ? asking.q : null; return s; };

  function say(text) { run.line(text + ' Zurück beendet die Messung.', true); }

  async function tune(ch, label) {
    run.line(ch.name + ' wird eingeschaltet …', rect !== FULL);
    var rec = await run.tune(ch, { gapMs: GAP_MS, waitMs: PLAY_WAIT_MS, label: label, beforeSend: async function () { await run.noPending(NO_ANSWER_MS); } });
    run.facts(rec);
    return rec;
  }
  // what a report needs of a tune
  function short(rec) {
    var e = rec.engine || {};
    return { label: rec.label, channel: rec.channel, result: rec.result, zapMs: rec.firstFrame ? rec.firstFrame.zapMs : null, error: rec.error, display: e.display || null, buffer: e.buffer || null, holds: e.holds };
  }

  // ---- part p: the picture smaller

  var PLACE = [['fits', 'Genau im blauen Rahmen'], ['off', 'Im Rahmen, aber verzerrt oder abgeschnitten'], ['wrong', 'Nicht im Rahmen: zu groß oder verschoben'], ['none', 'Kein Bild zu sehen']];
  function askPlace(q) { return ask(q, 'Wo ist das TV-Bild?', PLACE); }

  async function partP(P) {
    P.switches = []; P.answers = []; P.tunes = [];
    var first = found.erste || found.list[0], second = found.list.filter(function (c) { return c.id !== first.id; })[0] || null;
    if (!first) { P.skipped = 'no TV channel'; return; }
    rect = FULL;
    var rec = await tune(first, 'full');
    P.tunes.push(short(rec));
    if (rec.result !== 'playing') { P.skipped = first.name + ' did not play'; return; }

    async function twice() {
      say('Bitte auf das Bild achten: Es wird gleich dreimal kleiner und wieder groß.');
      await run.sleep(LOOK_MS);
      for (var i = 0; i < 3; i++) {
        P.switches.push(await resize(SMALL));
        await run.sleep(LOOK_MS / 2);
        if (i < 2) { P.switches.push(await resize(FULL)); await run.sleep(LOOK_MS / 2); }
      }
    }
    await twice();
    say('Das Bild soll jetzt im blauen Rahmen stehen.');
    var a = await askPlace('place');
    P.answers.push(a);
    if (a.answer && a.answer !== 'fits') {
      // the player's element at the same place: does the TV go by that?
      withObject = true;
      P.switches.push(await resize(SMALL));
      say('Zweiter Versuch: Das Bild soll jetzt im blauen Rahmen stehen.');
      a = await askPlace('place-object');
      P.answers.push(a);
      if (a.answer !== 'fits' && a.answer !== 'off') { withObject = false; placeObject(); }
    }
    for (var again = 0; again < 3; again++) {
      a = await ask('switch', 'Was war beim Verkleinern und Vergrößern zu sehen?', [['clean', 'Sauberer Wechsel'], ['black', 'Kurz schwarz'], ['jerk', 'Bild ruckelte, stand oder flackerte'], ['sound', 'Der Ton setzte aus'], ['again', 'Noch einmal zeigen']]);
      P.answers.push(a);
      if (a.answer !== 'again' || again === 2) break;
      if (rect !== FULL) P.switches.push(await resize(FULL));
      await twice();
    }
    if (second) {
      // the player is opened small
      say('Jetzt kommt ein Senderwechsel mit kleinem Bild.');
      await run.sleep(LOOK_MS);
      rect = SMALL; placeObject(); frame(true);
      rec = await tune(second, 'opened small');
      P.tunes.push(short(rec));
      if (rec.result === 'playing') {
        say(second.name + ' wurde mit kleinem Bild gestartet.');
        await run.sleep(LOOK_MS);
        P.answers.push(await askPlace('place-opened'));
        P.answers.push(await ask('opened', 'Wie kam das Bild nach dem Senderwechsel?', [['small', 'Gleich klein'], ['big', 'Erst groß, dann klein'], ['stayed', 'Es blieb groß']]));
      }
    }
    if (run.tunedId) {
      P.switches.push(await resize(FULL));
      say('Das Bild soll jetzt wieder den ganzen Bildschirm füllen.');
      P.answers.push(await ask('full', 'Füllt das Bild den ganzen Bildschirm?', [['yes', 'Ja'], ['no', 'Nein']]));
    }
    P.summary = summaryP(P);
  }
  function summaryP(P) {
    var out = { answers: {}, switches: P.switches.length, refused: 0, holds: 0, holdMs: 0, maxCallMs: 0, maxFrameMs: 0, maxClockBehindMs: null };
    P.answers.forEach(function (a) { out.answers[a.q] = a.answer; });
    P.switches.forEach(function (s) {
      if (!s.results || s.results.rect !== 'ok') out.refused += 1;
      out.holds += s.holds; out.holdMs += s.holdMs;
      out.maxCallMs = Math.max(out.maxCallMs, s.callMs); out.maxFrameMs = Math.max(out.maxFrameMs, s.maxFrameMs);
      if (s.clockBehindMs !== null) out.maxClockBehindMs = Math.max(out.maxClockBehindMs === null ? -Infinity : out.maxClockBehindMs, s.clockBehindMs);
    });
    return out;
  }

  // ---- part v: how far ahead subtitles arrive

  // the index of the channel's first subtitles of this kind that had text, else the first of the kind
  function subsIndex(ch, mark, kind) {
    var t = run.lastOf('tracks', ch.id, mark), first = -1;
    var list = t && t.subs ? t.subs : [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].kind !== kind) continue;
      if (list[i].text) return i;
      if (first < 0) first = i;
    }
    return first;
  }

  // One kind on the channel that plays. The engine keeps the last 20 subtitles: they are
  // collected once a second.
  async function stretch(ch, rec, kind) {
    var S = { channel: brief(ch), kind: kind, label: null, page: null, result: null, seconds: 0, cues: [], summary: null, answer: null, error: null };
    var name = kind === 'dvb' ? 'DVB-Untertitel' : 'Teletext-Untertitel';
    say(ch.name + ': ' + name + ' werden gesucht.');
    var has = await run.waitFor(function () { return subsIndex(ch, rec.mark, kind) >= 0; }, LIST_WAIT_MS, 200);
    if (!has) { S.result = 'none offered'; return S; }
    var index = subsIndex(ch, rec.mark, kind), track = run.lastOf('tracks', ch.id, rec.mark).subs[index];
    S.label = track.label; S.page = track.page;
    run.eng.send('selectSubs', { index: index });
    var began = Date.now(), seen = {}, texts = 0, h0 = holds();
    function collect() {
      var s = run.eng.real.snapshot().subtitles;
      if (!s || s.page !== S.page) return;
      s.last.forEach(function (c) {
        var key = c.at + '/' + c.shownAt;
        if (seen[key]) return;
        seen[key] = true;
        S.cues.push(c);
        if (c.text) texts += 1;
      });
      S.counts = { copies: s.copies, shown: s.shown, cleared: s.cleared, expired: s.expired, maxLateMs: s.maxLateMs };
    }
    say(ch.name + ': ' + name + ' werden gemessen. Passen sie zum Ton?');
    try {
      while (Date.now() - began < MAX_MS) {
        await run.sleep(1000);
        collect();
        if (run.phaseSince(rec.mark, ch.id) === 'error') { S.error = run.lastOf('error', ch.id, rec.mark); break; }
        if (texts >= ENOUGH && Date.now() - began >= MIN_MS) break;
      }
      S.result = S.error ? 'error' : texts ? 'measured' : 'nothing shown';
      if (texts) {
        S.answer = await ask('sync', 'Kamen die Untertitel passend zum Ton?', [['fits', 'Ja, passend'], ['early', 'Zu früh'], ['late', 'Zu spät'], ['live', 'Livesendung oder nicht zu beurteilen']]);
        collect();
      }
    } finally {
      S.seconds = Math.round((Date.now() - began) / 1000);
      var h1 = holds();
      S.holds = h1.n - h0.n; S.holdMs = h1.ms - h0.ms;
      S.summary = leads(S.cues);
      run.eng.send('selectSubs', { index: null });
      showSubtitle(null);
    }
    return S;
  }

  function spread(xs) {
    if (!xs.length) return null;
    var v = xs.slice().sort(function (a, b) { return a - b; });
    function at(p) { return v[Math.min(v.length - 1, Math.floor(p * v.length))]; }
    return { n: v.length, min: v[0], p10: at(0.1), median: at(0.5), p90: at(0.9), max: v[v.length - 1] };
  }
  // aheadMs: from the moment the subtitle was complete in the page to its time on the screen; the
  // mockup's preview can show it for that long. Only 'pts' is reckoned from time stamps; 'buffer' is the
  // engine's rough value and says nothing about the broadcaster. nextThere: how many subtitles had
  // the next one waiting already when they came on the screen.
  function leads(cues) {
    var texts = cues.filter(function (c) { return c.text; });
    var ahead = function (by) { return texts.filter(function (c) { return c.by === by; }).map(function (c) { return c.delayMs - c.completeMs; }); };
    var there = 0;
    for (var i = 0; i + 1 < texts.length; i++) if (texts[i + 1].at + texts[i + 1].completeMs <= texts[i].shownAt) there += 1;
    return { texts: texts.length, aheadMs: spread(ahead('pts')), roughMs: spread(ahead('buffer')), nextThere: there, nextOf: Math.max(0, texts.length - 1) };
  }

  async function partV(P) {
    P.tunes = []; P.stretches = [];
    rect = FULL; withObject = false; placeObject(); frame(false);
    if (!found.list.length) { P.skipped = 'no TV channel'; return; }
    for (var i = 0; i < found.list.length; i++) {
      var ch = found.list[i];
      var rec = await tune(ch, 'subtitles');
      P.tunes.push(short(rec));
      if (rec.result !== 'playing') continue;
      for (var k = 0; k < 2; k++) {
        var kind = k ? 'teletext' : 'dvb';
        // the PMT names the DVB subtitles at once: without an entry there is nothing to wait for
        if (kind === 'dvb' && subsIndex(ch, rec.mark, 'dvb') < 0) { P.stretches.push({ channel: brief(ch), kind: kind, result: 'none offered', cues: [], summary: null }); continue; }
        var S = await stretch(ch, rec, kind);
        P.stretches.push(S);
        run.save();
        run.progress(ch.name + ', ' + kind + ': ' + S.result + (S.summary && S.summary.aheadMs ? ', Vorlauf ' + S.summary.aheadMs.median + ' ms (' + S.summary.aheadMs.min + ' bis ' + S.summary.aheadMs.max + ')' : ''), { summary: S.summary, answer: S.answer });
        if (S.result === 'error') break;
      }
    }
    P.summary = P.stretches.filter(function (s) { return s.summary; }).map(function (s) {
      return { channel: s.channel.name, kind: s.kind, aheadMs: s.summary.aheadMs, nextThere: s.summary.nextThere, nextOf: s.summary.nextOf, sync: s.answer ? s.answer.answer : null };
    });
  }

  // ---- the run

  var PARTS = { p: partP, v: partV };
  var PART_NAMES = { p: 'TV-Bild verkleinern', v: 'Vorlauf der Untertitel' };

  async function boxEnd() {
    var e = run.ended;
    if (stopWatch) stopWatch();
    tidy();
    run.setPhase('ending');
    run.line('Messung wird beendet: Die FRITZ!Box antwortet nicht. Bitte etwa eine Minute warten.', false);
    var u = run.rtsp ? run.rtsp.unanswered(NO_ANSWER_MS) : null;
    R.box = { reason: e.detail, at: e.at, part: e.part, firstUnanswered: u ? { t: u.t - run.t0, method: u.method, uri: u.uri } : null };
    // one stop, then nothing towards the box
    try { run.eng.send('stop', {}); } catch (x) { /* ignore */ }
    run.tunedId = null;
    await U.sleep(BOX_WAIT_MS);
    R.box.status = run.statusBrief(await run.svcGet('/status', 4000));
    R.error = 'the box stopped answering: ' + String(e.detail);
    await run.close({ reason: 'box', line: 'Messung beendet: Die FRITZ!Box hat nicht geantwortet.' });
  }
  function tidy() { showSubtitle(null); frame(false); }

  async function normalEnd(reason) {
    if (stopWatch) stopWatch();
    tidy();
    run.setPhase('ending');
    run.line('Messung wird beendet …', false);
    await run.stopEngine();
    await U.sleep(1500);
    var st = await run.svcGet('/status', 4000);
    await run.close({ reason: reason, status: run.statusBrief(st), logTail: true, line: reason === 'service' ? 'Messung beendet: Der Dienst der App antwortet nicht.' : 'Messung beendet.' });
  }

  async function main() {
    var saved = run.begin();
    run.line('Messung wird vorbereitet …', false);
    run.createEngine();
    run.eng.on('subtitle', showSubtitle);
    run.progress(saved ? 'Mitlesen-Messung geht weiter (fertig: ' + R.done.join(', ') + ')' : 'Mitlesen-Messung gestartet', { build: run.BUILD, ua: R.ua, resumed: !!saved });
    run.setPhase('running');
    run.line('Messung zu „Mitlesen“, etwa 15 bis 25 Minuten. Es kommen Fragen auf den Bildschirm. Zurück beendet sie.', false);
    var ok = await run.loadList();
    if (!ok) { run.end('box', 'channel list fetch failed: ' + JSON.stringify(R.list)); run.check(); }
    found = { erste: run.byName(/^das erste hd$/i, 'tv'), list: [] };
    [found.erste, run.byName(/^zdf hd$/i, 'tv'), run.byName(/^prosieben$/i, 'tv'), run.byName(/^rtl( television)?$/i, 'tv')].forEach(function (c) { if (c) found.list.push(c); });
    R.channels = found.list.map(brief);
    run.progress('Sender: ' + (found.list.map(function (c) { return c.name + ' (' + c.mux + ')'; }).join(', ') || '-'), R.channels);
    if (!(await run.boxCheck(NO_ANSWER_MS))) run.check();
    stopWatch = run.watchBox(1000, NO_ANSWER_MS);
    for (var i = 0; i < R.plan.length; i++) {
      var id = R.plan[i];
      if (R.done.indexOf(id) >= 0) continue;
      run.part = id;
      var P = R.parts[id] = { id: id, name: PART_NAMES[id], startedAt: new Date().toISOString(), startedAtRel: run.rel(), ok: false, error: null };
      run.progress('Teil ' + id + ' (' + PART_NAMES[id] + ') beginnt');
      try {
        await PARTS[id](P);
        P.ok = !P.skipped;
      } catch (e) {
        if (e === run.ENDED) { P.error = 'ended: ' + run.ended.reason; P.endedAt = run.rel(); run.save(); throw e; }
        P.error = errText(e) + ' ' + String(e && e.stack || '').slice(0, 400);
        R.errors.push([run.rel(), 'part ' + id + ': ' + P.error]);
      }
      P.endedAt = run.rel();
      R.done.push(id);
      run.save();
      await run.progress('Teil ' + id + ' fertig' + (P.error ? ' mit Fehler: ' + P.error : '') + (P.skipped ? ' (übersprungen: ' + P.skipped + ')' : ''), { part: id, summary: P.summary || null });
    }
    run.part = null;
    await normalEnd('all parts');
  }

  function boot() {
    main().catch(function (e) {
      if (e !== run.ENDED) {
        R.errors.push([run.rel(), 'run: ' + errText(e) + ' ' + String(e && e.stack || '').slice(0, 600)]);
        R.error = 'run failed: ' + errText(e);
        if (!run.ended) run.end('failure', R.error);
      }
      var why = run.ended ? run.ended.reason : 'failure';
      var p = why === 'box' ? boxEnd() : why === 'hidden' ? run.interrupted() : normalEnd(why);
      p.catch(function (x) { R.errors.push([run.rel(), 'end: ' + errText(x)]); });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
