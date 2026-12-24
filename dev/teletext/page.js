// SPDX-License-Identifier: GPL-3.0-or-later
// The app's teletext on the PC: plays a recording into FTV.ttx.Decoder as the box would
// send it and shows FTV.ttx.Viewer. Serve the repository (tools/serve.sh) and open
//   dev/teletext/index.html?ts=/fixtures/streams/s-daserste-text-1.ts
// Parameters:
//   ts=<url>      the recording (a transport stream; its teletext PID is found by its content)
//   secs=30       how long the recording is; its teletext is played evenly over that time and
//                 then again from the start
//   speed=1       0: all at once (for pictures); 4: four times as fast
//   upto=0.5      with speed=0: only that part of the recording, from its start
//   page=100      the page to start with
//   keys=a,b,c    keys pressed after the start (down, ok, back, 1, red, chup, …), then `wait`
//                 entries of 100 ms each
//   mix=1         no black behind the page (the picture shows through)
// Keyboard: arrows, Enter (ok), Backspace or Escape (back), digits, r g y b (colour keys),
// PageUp and PageDown (CH rocker).
(function () {
  'use strict';
  var ttx = FTV.ttx;
  var q = {};
  location.search.slice(1).split('&').forEach(function (kv) {
    var i = kv.indexOf('=');
    if (kv) q[decodeURIComponent(i < 0 ? kv : kv.slice(0, i))] = i < 0 ? '1' : decodeURIComponent(kv.slice(i + 1));
  });
  function byId(id) { return document.getElementById(id); }
  var stage = byId('stage'), canvas = byId('ttx-page'), ctx = canvas.getContext('2d');
  var draw = { cw: 30, ch: 36, ox: 12, oy: 12, family: '"JetBrains Mono", monospace', flashOff: false, focus: null };
  var dec = new ttx.Decoder(), view = new ttx.Viewer(dec, q.page || '100');
  var searching = ttx.newCells(), lastClock = '', dirty = true, started = 0;

  function fit() {
    var k = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    stage.style.transform = 'scale(' + k + ')';
  }
  window.addEventListener('resize', fit);
  fit();
  if (q.mix) byId('ttx').classList.add('is-mix');

  // ---- the recording: the packets of the teletext PID, then played by the clock
  function teletextPid(buf) {
    // the PID whose PES packets are private stream 1 with an EBU teletext data field
    var votes = {};
    for (var o = 0; o + 188 <= buf.length && o < 188 * 60000; o += 188) {
      if (buf[o] !== 0x47 || !(buf[o + 1] & 0x40) || !(buf[o + 3] & 0x10)) continue;
      var p = o + 4;
      if (buf[o + 3] & 0x20) p += 1 + buf[p];
      if (p + 12 > o + 188 || buf[p] !== 0 || buf[p + 1] !== 0 || buf[p + 2] !== 1 || buf[p + 3] !== 0xBD) continue;
      var d = p + 9 + buf[p + 8];
      if (d + 3 > o + 188 || buf[d] < 0x10 || buf[d] > 0x1F || buf[d + 2] !== 0x2C) continue;
      var pid = ((buf[o + 1] & 0x1F) << 8) | buf[o + 2];
      votes[pid] = (votes[pid] || 0) + 1;
    }
    var best = -1;
    for (var k in votes) if (best < 0 || votes[k] > votes[best]) best = +k;
    return best;
  }

  function only(buf, pid) {
    var n = 0, o;
    for (o = 0; o + 188 <= buf.length; o += 188) if (buf[o] === 0x47 && ((((buf[o + 1] & 0x1F) << 8) | buf[o + 2]) === pid)) n++;
    var out = new Uint8Array(n * 188), w = 0;
    for (o = 0; o + 188 <= buf.length; o += 188) {
      if (buf[o] === 0x47 && ((((buf[o + 1] & 0x1F) << 8) | buf[o + 2]) === pid)) { out.set(buf.subarray(o, o + 188), w); w += 188; }
    }
    return out;
  }

  var data = null, pid = -1, fed = 0, turns = 0;
  var secs = +(q.secs || 30), speed = q.speed === undefined ? 1 : +q.speed;

  function feed() {
    if (!data) return;
    var packets = data.length / 188;
    if (!speed) {
      if (!fed) {
        fed = q.upto ? Math.floor(packets * +q.upto) : packets;
        dec.pushTs(data.subarray(0, fed * 188), pid);
        dec.flush();
      }
      return;
    }
    var t = (performance.now() - started) / 1000 * speed;
    var turn = Math.floor(t / secs), want = Math.floor((t - turn * secs) / secs * packets);
    if (turn !== turns) {
      dec.pushTs(data.subarray(fed * 188), pid);
      dec.resync();                 // the recording starts again: a gap in the stream
      turns = turn; fed = 0;
    }
    if (want > fed) {
      dec.now = t;
      dec.pushTs(data.subarray(fed * 188, want * 188), pid);
      fed = want;
    }
  }

  // ---- drawing
  function put(cells, row, col, text, fg) {
    for (var i = 0; i < text.length && col + i < 40; i++) {
      cells.chr[row * 40 + col + i] = text.charCodeAt(i);
      cells.att[row * 40 + col + i] = fg;
    }
  }

  function render() {
    var bar = view.bar(), e = view.entry, it = view.items[view.focus];
    draw.focus = (it && !it.bar && !e) ? it : null;
    if (view.toc) {
      var toc = view.overview();
      draw.focus = toc.focus;
      FTV.ttxDraw(ctx, toc, draw);
    } else if (view.shown) {
      FTV.ttxDraw(ctx, view.cells, draw);
    } else {
      // not received yet: the rolling header and a line that says so
      ttx.layout({ rows: [dec.header], nat: 1 }, searching, null);
      ttx.pageNumber(searching, view.page);
      put(searching, 11, 8, 'Seite ' + view.page + ' wird gesucht', 7);
      if (dec.list.length) put(searching, 13, 8, dec.list.length + ' Seiten empfangen', 6);
      draw.focus = null;
      FTV.ttxDraw(ctx, searching, draw);
    }
    var ids = ['tprev', 'prev', 'next', 'tnext', 'sub', 'index', 'toc', 'number'];
    for (var i = 0; i < ids.length; i++) byId('ttx-' + ids[i]).classList.toggle('is-sel', bar.focus === ids[i] && !e && !view.toc);
    var topics = bar.topics;
    ['tprev', 'tnext', 'toc'].forEach(function (id) { byId('ttx-' + id).classList.toggle('is-off', !topics); });
    byId('ttx-index').classList.toggle('is-off', !!topics);
    if (topics) {
      byId('ttx-tprev-no').textContent = '« ' + (topics.prev.title || topics.prev.no);
      byId('ttx-tnext-no').textContent = (topics.next.title || topics.next.no) + ' »';
    }
    byId('ttx-prev-no').textContent = bar.prev;
    byId('ttx-next-no').textContent = bar.next;
    byId('ttx-index-no').textContent = bar.index;
    byId('ttx-sub').classList.toggle('is-off', !bar.sub);
    byId('ttx-sub-no').textContent = bar.sub + (bar.held ? ' · hält' : '');
    var digits = e ? e.digits : [view.page[0], view.page[1], view.page[2]];
    for (i = 0; i < 3; i++) {
      byId('ttx-d' + i).textContent = digits[i];
      byId('ttx-d' + i).classList.toggle('is-sel', !!e && e.pos === i);
    }
    byId('ttx-number').classList.toggle('is-entry', !!e);
    byId('ttx-hint').textContent = e ? '▲▼ Ziffer   ◄► Stelle   OK anzeigen   Zurück abbrechen' : '';
    byId('ttx-note').textContent = 'PID ' + pid + ' · ' + dec.list.length + ' Seiten · ' + dec.stats.lines + ' Zeilen' +
      (dec.service ? ' · ' + dec.service.status : '');
  }

  function clock() {
    return dec.clock ? String.fromCharCode.apply(null, dec.clock) : '';
  }

  function tick() {
    feed();
    var c = clock();
    if (c !== lastClock) { lastClock = c; dirty = view.refresh(true) || dirty; }
    if (view.refresh()) dirty = true;
    var off = view.cells.flash && (performance.now() % 1000) > 650;
    if (off !== draw.flashOff) { draw.flashOff = off; dirty = true; }
    if (dirty) { dirty = false; render(); }
  }

  // ---- keys
  var KEYS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'ok',
    Backspace: 'back', Escape: 'back', PageUp: 'chup', PageDown: 'chdown', r: 'red', g: 'green', y: 'yellow', b: 'blue' };
  function press(key) {
    var r = view.key(key);
    if (r === 'close') byId('ttx-hint').textContent = 'Zurück: hier schlösse der Teletext';
    else if (r) dirty = true;
  }
  document.addEventListener('keydown', function (ev) {
    var key = KEYS[ev.key] || (/^[0-9]$/.test(ev.key) ? ev.key : '');
    if (!key) return;
    ev.preventDefault();
    press(key);
    tick();
  });

  // ---- start
  function begin(buf) {
    pid = teletextPid(buf);
    data = pid < 0 ? new Uint8Array(0) : only(buf, pid);
    started = performance.now();
    tick();
    var keys = (q.keys || '').split(',').filter(Boolean), at = 0;
    (function next() {
      if (at >= keys.length) return;
      var k = keys[at++];
      if (k !== 'wait') { press(k); tick(); }
      setTimeout(next, k === 'wait' ? 100 : 0);
    })();
    setInterval(tick, 40);
  }

  var ready = document.fonts && document.fonts.load ? Promise.all([
    document.fonts.load('500 30px "JetBrains Mono"'), document.fonts.load('600 28px Inter')]) : Promise.resolve();
  ready.then(function () {
    if (!q.ts) { byId('ttx-hint').textContent = 'Parameter ts=<Aufnahme> fehlt (siehe page.js)'; return null; }
    return fetch(q.ts).then(function (r) { return r.arrayBuffer(); }).then(function (ab) { begin(new Uint8Array(ab)); });
  }).catch(function (err) { byId('ttx-hint').textContent = 'Fehler: ' + err; });
})();
