// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderer "teletext" (#ov-ttx): the teletext page on a canvas and the bar below it, or
// a message in place of both. Contract: js/main.js (FTV.ui.register), docs/ui-dom.md,
// docs/ui-store.md (`ttx`); the drawing itself is js/teletext/draw.js.
//
// Drawing is kept cheap: the renderer remembers the cells it has drawn and draws only the rows
// that differ (the clock's tick: the two rows at the top; a step of the focus: the rows around the
// old and the new place; a flash: the rows around flashing letters). The canvas has no memory while the
// screen is closed (size 0). `ui.ttxDraws` counts the draws and their time for the technical
// page: the time this script takes to hand the page to the canvas, not what the TV needs
// afterwards to put it on the screen.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var ui = FTV.ui = FTV.ui || {};

  var CW = 30, CH = 36, MARGIN = 12;        // a cell, and the room around the page for the focus ring
  var FAMILY = '"JetBrains Mono", monospace';
  var ROWS = 25, COLS = 40;
  var MOST = 18;                            // more rows than this: draw the page as a whole
  var MESSAGES = {
    none: { title: 'Kein Teletext', text: 'Dieser Sender sendet zurzeit keinen Teletext.', button: 'Schließen' },
    error: { title: 'Teletext nicht lesbar', text: 'Der Teletext dieses Senders kommt gerade nicht an.', button: 'Neu versuchen' }
  };

  // since the page loaded: { full, part }, each { n, ms, max } (whole pages, some rows)
  ui.ttxDraws = { full: { n: 0, ms: 0, max: 0 }, part: { n: 0, ms: 0, max: 0 } };

  // The rows that have to be drawn again: `a` what is on the canvas, `b` what is to be there,
  // each { chr, att, focus: { row, col, len } | null, dark }. Fills `rows` (25 flags) and
  // returns how many are set.
  // A letter may reach a little over its row (the dots of a capital umlaut, the tail of a g), and
  // so does the focus ring: the rows above and below go with a row that differs.
  ui.ttxDirtyRows = function (a, b, rows) {
    var FLASH = FTV.ttx.A.FLASH, n = 0, y, i, end;
    function mark(row) {
      for (var r = Math.max(0, row - 1); r <= row + 1 && r < ROWS; r++) rows[r] = 1;
    }
    rows.fill(0);
    for (y = 0; y < ROWS; y++) {
      for (i = y * COLS, end = i + COLS; i < end; i++) {
        if (a.chr[i] !== b.chr[i] || a.att[i] !== b.att[i] || (a.dark !== b.dark && (b.att[i] & FLASH))) { mark(y); break; }
      }
    }
    var f = a.focus, g = b.focus;
    if (!(f === g || (f && g && f.row === g.row && f.col === g.col && f.len === g.len && f.plain === g.plain))) {
      if (f) mark(f.row);
      if (g) mark(g.row);
    }
    for (y = 0; y < ROWS; y++) n += rows[y];
    return n;
  };

  // A canvas takes the font as it is at that moment: a page waits for it (a file of the package).
  // Returns a function that says whether it is there; the first call loads it, `again` runs then.
  ui.canvasFont = function (ctx, px, again) {
    var font = 0;               // 0 not asked for, 1 loading, 2 there (or given up)
    return function () {
      if (font !== 0) return font === 2;
      var fonts = ctx.doc.fonts;
      font = 2;
      if (fonts && fonts.load) {
        font = 1;
        var done = function () { font = 2; again(); };
        fonts.load('500 ' + px + 'px "JetBrains Mono"').then(done, done);
      }
      return font === 2;
    };
  };

  ui.register('teletext', function (ctx) {
    var rootEl = ctx.byId('ov-ttx');
    var canvas = ctx.byId('ttx-page');
    var e = {
      tprev: ctx.byId('ttx-tprev'), tprevNo: ctx.byId('ttx-tprev-no'), tprevName: ctx.byId('ttx-tprev-name'),
      tnext: ctx.byId('ttx-tnext'), tnextNo: ctx.byId('ttx-tnext-no'), tnextName: ctx.byId('ttx-tnext-name'), toc: ctx.byId('ttx-toc'),
      prev: ctx.byId('ttx-prev'), prevNo: ctx.byId('ttx-prev-no'), next: ctx.byId('ttx-next'), nextNo: ctx.byId('ttx-next-no'),
      sub: ctx.byId('ttx-sub'), subNo: ctx.byId('ttx-sub-no'), index: ctx.byId('ttx-index'), indexNo: ctx.byId('ttx-index-no'), number: ctx.byId('ttx-number'),
      digits: [ctx.byId('ttx-d0'), ctx.byId('ttx-d1'), ctx.byId('ttx-d2')],
      title: ctx.byId('ttx-msg-title'), text: ctx.byId('ttx-msg-text'), btn: ctx.byId('ttx-msg-btn')
    };
    var g = null;               // the canvas's 2D context, from the first opening on
    var opts = null;            // FTV.ttxDraw's options (it keeps the letter width in them)
    var drawn = null;           // what is on the canvas (ui.ttxDirtyRows), null: nothing
    var want = null;            // what is to be there
    var search = null;          // the cells of a page not received yet
    var counted = { n: 0, at: '' };   // how many pages it says have come, and the clock then
    var rows = new Uint8Array(ROWS);
    var fontReady = ui.canvasFont(ctx, Math.round(CH * 0.82), function () { if (want) draw(); });
    var clock = root.performance && root.performance.now ? function () { return root.performance.now(); } : Date.now;

    function newOpts() { return { cw: CW, ch: CH, ox: MARGIN, oy: MARGIN, family: FAMILY, flashOff: false, focus: null, rows: null }; }

    function put(cells, row, text, colour) {
      var at = row * COLS + Math.floor((COLS - text.length) / 2);
      for (var i = 0; i < text.length; i++) { cells.chr[at + i] = text.charCodeAt(i); cells.att[at + i] = colour; }
    }
    // A page not received yet: the rolling header, which shows that something arrives, and what
    // is going on.
    function searching(view) {
      var X = FTV.ttx, n = view.dec.list.length;
      if (!search) search = X.newCells();
      X.layout({ rows: [view.dec.header], nat: 1 }, search, null);
      X.pageNumber(search, view.page);
      put(search, 11, 'Seite ' + view.page + ' wird gesucht', 7);
      // the number once a second, by the clock of the pages: they come faster than anyone reads
      // it, and every change is a drawing while the picture goes on beside it
      var at = view.dec.clock ? String.fromCharCode.apply(null, view.dec.clock) : '';
      if (!counted.n || !at || at !== counted.at) counted = { n: n, at: at };
      n = counted.n;
      if (n) put(search, 13, n === 1 ? '1 Seite empfangen' : n + ' Seiten empfangen', 6);
      return search;
    }

    function draw() {
      if (!g) g = canvas.getContext('2d');
      if (!opts) opts = newOpts();
      if (!drawn) {
        canvas.width = COLS * CW + 2 * MARGIN;
        canvas.height = ROWS * CH + 2 * MARGIN;
      }
      var n = drawn ? ui.ttxDirtyRows(drawn, want, rows) : ROWS;
      if (!n) return;
      var whole = n > MOST;
      opts.rows = whole ? null : rows;
      opts.focus = want.focus;
      opts.flashOff = want.dark;
      var t0 = clock();
      FTV.ttxDraw(g, want, opts);
      var ms = clock() - t0, s = whole ? ui.ttxDraws.full : ui.ttxDraws.part;
      s.n += 1; s.ms += ms; if (ms > s.max) s.max = ms;
      if (!drawn) drawn = { chr: new Uint16Array(ROWS * COLS), att: new Uint16Array(ROWS * COLS), focus: null, dark: false };
      drawn.chr.set(want.chr); drawn.att.set(want.att);
      drawn.focus = want.focus; drawn.dark = want.dark;
    }

    function close() {
      ui.show(rootEl, false);
      if (!want && !drawn) return;
      want = drawn = null;
      counted = { n: 0, at: '' };
      canvas.width = canvas.height = 0;     // gives the memory of the picture back
    }

    function renderBar(x) {
      var sel = x.entry ? '' : x.bar.focus, digits = x.entry ? x.entry.digits : x.page;
      ui.setText(e.prevNo, x.bar.prev);
      ui.setText(e.nextNo, x.bar.next);
      ui.setText(e.subNo, x.bar.sub + (x.bar.held ? ' · hält' : ''));
      ui.setText(e.indexNo, x.bar.index);
      var t = x.bar.topics;
      if (t) {
        ui.setText(e.tprevNo, t.prev.no);
        ui.setText(e.tprevName, t.prev.title);
        ui.setText(e.tnextNo, t.next.no);
        ui.setText(e.tnextName, t.next.title);
      }
      ui.setClass(rootEl, 'is-top', !!t);
      ui.setClass(e.tprev, 'is-sel', sel === 'tprev');
      ui.setClass(e.tnext, 'is-sel', sel === 'tnext');
      ui.setClass(e.toc, 'is-sel', sel === 'toc');
      ui.setClass(e.prev, 'is-sel', sel === 'prev');
      ui.setClass(e.next, 'is-sel', sel === 'next');
      ui.setClass(e.sub, 'is-sel', sel === 'sub');
      ui.setClass(e.index, 'is-sel', sel === 'index');
      ui.setClass(e.number, 'is-sel', sel === 'number');
      ui.setClass(e.sub, 'is-off', !x.bar.sub);
      for (var i = 0; i < 3; i++) {
        ui.setText(e.digits[i], digits.charAt(i));
        ui.setClass(e.digits[i], 'is-sel', !!x.entry && x.entry.pos === i);
      }
      ui.setClass(rootEl, 'is-entry', !!x.entry);
      ui.setClass(rootEl, 'is-toc', !!x.toc);
    }

    return function render(state, prev) {
      var x = state.overlay === 'ttx' && !state.exited ? state.ttx : null;
      if (!x) { close(); return; }
      if (prev !== null && prev.ttx === x && prev.overlay === 'ttx') return;
      var msg = MESSAGES[x.status] || null;
      ui.setClass(rootEl, 'is-msg', !!msg);
      if (msg) {
        ui.setText(e.title, msg.title);
        ui.setText(e.text, msg.text);
        ui.setText(e.btn, msg.button);
      } else {
        renderBar(x);
        var v = x.view, it = v.items[v.focus], cells = x.toc ? v.overview() : x.found ? v.cells : searching(v);
        want = { chr: cells.chr, att: cells.att, dark: x.dark, focus: x.toc ? cells.focus : x.found && it && !it.bar && !x.entry ? { row: it.row, col: it.col, len: it.len } : null };
        if (fontReady()) draw();
      }
      ui.show(rootEl, true);
    };
  });
})(typeof self !== 'undefined' ? self : this);
