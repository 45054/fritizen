// SPDX-License-Identifier: GPL-3.0-or-later
// Driver of the desktop run (dev/engine-run.js): runs inside the real app page (index.html with
// the real engine, ?engine=real) in desktop Chromium, next to the fake AVPlay of
// dev/fake-tv.js. Uses the store as the remote would: the app tunes the first channel by
// itself, teletext is asked for and read for a while, then one zap to a channel on another
// multiplex (which ends teletext), then the app is "hidden"
// (store.setVisible(false), which sends `stop`). Posts a JSON report to FTV_RUN.report.
// Not part of the app package.
(function () {
  'use strict';
  var R = window.FTV_RUN || {};
  var t0 = Date.now();
  var msgs = [];
  var steps = [];
  var errors = [];
  function rel() { return Date.now() - t0; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function wait(cond, ms, what) {
    var start = Date.now();
    return new Promise(function (resolve, reject) {
      (function poll() {
        var v;
        try { v = cond(); } catch (e) { v = null; }
        if (v) { resolve(v); return; }
        if (Date.now() - start > ms) { reject(new Error('timeout waiting for ' + what)); return; }
        setTimeout(poll, 25);
      }());
    });
  }
  function step(name, data) { steps.push({ t: rel(), step: name, data: data === undefined ? null : data }); }
  window.addEventListener('error', function (e) { errors.push(String(e.message) + ' @' + e.filename + ':' + e.lineno); });

  function summary(type, p) {
    if (!p) return p;
    if (type === 'channels') return { n: p.channels.length, first: p.channels.slice(0, 6).map(function (c) { return c.num + ' ' + c.name + ' ' + c.kind; }) };
    if (type === 'tracks') return { video: p.video, audio: p.audio.map(function (a) { return a.label + ' pid ' + a.pid + ' av ' + a.avIndex; }), teletext: p.teletext, scrambled: p.scrambled };
    if (type === 'epg') return { channelId: String(p.channelId).slice(0, 24), status: p.status, titles: p.events.map(function (e) { return e.title; }).slice(0, 3) };
    if (type === 'state') return p.phase + ' ' + String(p.channelId).slice(0, 24);
    return p;
  }

  function bg(el) { return el ? getComputedStyle(el).backgroundColor : null; }
  function look() {
    var av = window.webapis && window.webapis.avplay && window.webapis.avplay.describe ? window.webapis.avplay.describe() : null;
    return {
      isPlane: document.documentElement.classList.contains('is-plane'),
      bodyBg: bg(document.body), stageBg: bg(document.getElementById('stage')),
      videoVisibility: getComputedStyle(document.getElementById('video')).visibility,
      avObject: !!document.getElementById('av-player'),
      av: av ? { url: av.url, state: av.state, method: av.method, rect: av.rect, buffering: av.buffering, selected: av.selected } : null
    };
  }

  function chanByName(store, re) {
    var s = store.getState();
    var ids = Object.keys(s.channels);
    for (var i = 0; i < ids.length; i++) if (re.test(s.channels[ids[i]].name)) return s.channels[ids[i]];
    return null;
  }

  function run() {
    var app = window.FTV.app;
    var eng = app.engine, store = app.store;
    ['channels', 'state', 'tracks', 'firstFrame', 'epg', 'stats', 'signal', 'error', 'sweepProgress', 'teletext', 'radiotext'].forEach(function (type) {
      eng.on(type, function (p) { msgs.push([rel(), type, summary(type, p)]); });
    });
    step('boot', { real: !!eng.real, videoPlane: !!eng.videoPlane });
    var first, second;
    // teletext of the first channel, as the interface will use it: asked for, a page shown by a
    // Viewer that is refreshed on the engine's messages. The answer of a channel without teletext
    // is state `none`.
    function teletext(s) {
      if (!s.tracks) throw new Error('no tracks');
      var shown = 0, off;
      eng.send('teletext', { on: true, page: '100' });
      var store0 = eng.teletext().store;
      var view = store0 ? new window.FTV.ttx.Viewer(store0, '100') : null;
      off = eng.on('teletext', function () { if (view && view.refresh(true) && view.shown) shown++; });
      return sleep(R.textMs || 4000).then(function () {
        if (typeof off === 'function') off();
        var x = eng.real.snapshot().teletext, c = x.current || {};
        step('teletext', { has: s.tracks.teletext, state: x.state, detail: x.detail, lines: c.lines, pages: c.store ? c.store.pages : 0, bytes: c.bytes, chunks: c.chunks,
          firstByteMs: c.firstByteMs, firstPageMs: c.firstPageMs, wantedMs: c.wantedMs, ms: c.ms, decodeMs: c.decodeMs, maxChunkMs: c.maxChunkMs, maxSecMs: c.maxSecMs,
          errors: c.errors, redraws: shown, shown: view && view.shown ? view.shown.subno : null });
      });
    }
    return wait(function () { var s = store.getState(); return s.phase === 'playing' && s.tuned ? s : null; }, 20000, 'first channel playing').then(function (s) {
      first = s.channels[s.tuned];
      step('playing', { channel: first.num + ' ' + first.name, zap: s.zap, look: look() });
      return sleep(3000);
    }).then(function () {
      var s = store.getState();
      step('after 3 s', { stats: s.stats, epgOfFirst: s.epg[first.id] || null });
      return teletext(s);
    }).then(function () {
      second = chanByName(store, R.zapTo ? new RegExp(R.zapTo) : /ProSieben|Test SD/);
      if (!second) throw new Error('no channel to zap to');
      store.zapTo(second.id);
      step('zap', { to: second.num + ' ' + second.name });
      return wait(function () { var x = store.getState(); return x.phase === 'playing' && x.tuned === second.id ? x : null; }, 20000, 'second channel playing');
    }).then(function (s) {
      step('teletext after the zap', { state: eng.teletext().state, store: !!eng.teletext().store });
      step('playing', { channel: second.num + ' ' + second.name, zap: s.zap, tracks: s.tracks ? s.tracks.audio.map(function (a) { return a.label; }) : null, look: look() });
      eng.send('setFormat', { format: 1 });
      var wide = look().av.method;
      eng.send('setFormat', { format: 0 });
      step('format', { '16:9': wide, Automatisch: look().av.method });
      return sleep(1500);
    }).then(function () {
      store.setVisible(false);
      step('hidden (store.setVisible(false))', { phase: store.getState().phase, look: look() });
      return wait(function () { return msgs.some(function (m) { return m[1] === 'state' && /^idle/.test(m[2]); }) ? true : null; }, 5000, 'engine idle');
    }).then(function () {
      // the engine closes the player after the interface has drawn `state idle` (stop() blocks
      // the page on the TV); the document is not hidden here, so that is after a frame
      return sleep(300).then(function () { step('after hide, drawn', { phase: store.getState().phase, look: look() }); });
    }).then(function () {
      return sleep(500).then(function () { return eng.real.service.status(); });
    }).then(function (st) {
      var j = st.json || {};
      step('service after stop', { phase: j.state ? j.state.phase : null, reason: j.state ? j.state.reason : null, lastTeardown: j.lastTeardown || null });
      return { ok: true };
    }).catch(function (e) {
      step('FAILED', String(e && e.message || e));
      return { ok: false, error: String(e && e.message || e) };
    }).then(function (res) {
      var snap = eng.real ? eng.real.snapshot() : null;
      var report = { ok: res.ok, error: res.error || null, ms: rel(), steps: steps, msgs: msgs, errors: errors,
        engineLog: eng.real ? eng.real.log() : null, snapshot: snap };
      return fetch(R.report, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(report) });
    });
  }

  wait(function () { return window.FTV && window.FTV.app; }, 10000, 'FTV.app').then(run, function (e) {
    fetch(R.report, { method: 'POST', body: JSON.stringify({ ok: false, error: e.message, errors: errors }) });
  });
}());
