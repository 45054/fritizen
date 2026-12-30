// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderer "subtitles" (#ov-subs): the chosen subtitles over the picture. A teletext page:
// boxes on a canvas that covers the rows with something in them. DVB subtitles: their pictures,
// on a canvas in their own resolution that covers the pictures and is scaled by its style, so
// only what is there is converted and nothing is resampled by script. When it shows:
// FTV.selectors.subtitle (js/state.js). Contract: js/main.js (FTV.ui.register), docs/ui-dom.md;
// the drawing of teletext is js/teletext/draw.js. The canvas has no memory while nothing shows (size 0).
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var ui = FTV.ui = FTV.ui || {};

  var CW = 30, CH = 36;                     // a cell, as on the teletext screen
  var LEFT = 360, TOP = 90;                 // the page's 1200 x 900 px in the middle of the stage
  var MARGIN = 6;                           // letters may reach a little over their row
  var FAMILY = '"JetBrains Mono", monospace';
  var ROWS = 25, COLS = 40;

  // since the page loaded: how often a subtitle was drawn, and the time of the script in it
  ui.subsDraws = { n: 0, ms: 0, max: 0 };

  // The first and the last row with something in them, [first, last].
  ui.subsRows = function (cells) {
    var CLEAR = FTV.ttx.A.CLEAR, first = -1, last = -1;
    for (var i = 0; i < ROWS * COLS; i++) {
      if (cells.att[i] & CLEAR) continue;
      last = Math.floor(i / COLS);
      if (first < 0) first = last;
    }
    return [first, last];
  };

  // What the regions of a picture cover, [x, y, w, h].
  ui.subsBox = function (regions) {
    var x0 = Infinity, y0 = Infinity, x1 = 0, y1 = 0;
    regions.forEach(function (r) {
      x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
      x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h);
    });
    return [x0, y0, x1 - x0, y1 - y0];
  };

  // The regions of a picture on a canvas that has the pixels of the box around them; -> that box.
  var scratch = null;                       // the colours of a region on their way to the canvas
  ui.drawSubsPicture = function (canvas, pic) {
    var box = ui.subsBox(pic.regions), g = canvas.getContext('2d');
    canvas.width = box[2];
    canvas.height = box[3];
    pic.regions.forEach(function (r) {
      var n = r.w * r.h, pix = r.pix, pal = r.pal;
      if (!scratch || scratch.length < n) scratch = new Uint32Array(n);
      for (var i = 0; i < n; i++) scratch[i] = pal[pix[i]];
      g.putImageData(new root.ImageData(new Uint8ClampedArray(scratch.buffer, 0, n * 4), r.w, r.h), r.x - box[0], r.y - box[1]);
    });
    return box;
  };

  ui.register('subtitles', function (ctx) {
    var rootEl = ctx.byId('ov-subs');
    var canvas = ctx.byId('subs-page');
    var g = null, opts = null;              // the 2D context; FTV.ttxDraw's options (it keeps the letter width)
    var want = null, drawn = null;          // cells or a picture
    var fontReady = ui.canvasFont(ctx, Math.round(CH * 0.82), function () { if (want) draw(); });
    var clock = root.performance && root.performance.now ? function () { return root.performance.now(); } : Date.now;

    function draw() {
      if (want === drawn) return;
      var t0 = clock();
      if (!g) g = canvas.getContext('2d');
      if (want.regions) drawPicture(); else drawCells();
      drawn = want;
      var ms = clock() - t0, s = ui.subsDraws;
      s.n += 1; s.ms += ms; if (ms > s.max) s.max = ms;
    }

    function drawCells() {
      var r = ui.subsRows(want);
      if (!opts) opts = { cw: CW, ch: CH, ox: 0, oy: 0, family: FAMILY, flashOff: false, focus: null, rows: null };
      // a new size also wipes the canvas
      canvas.width = COLS * CW;
      canvas.height = (r[1] - r[0] + 1) * CH + 2 * MARGIN;
      ui.setTransform(rootEl, 'translate(' + LEFT + 'px, ' + (TOP + r[0] * CH - MARGIN) + 'px)');
      opts.oy = MARGIN - r[0] * CH;
      FTV.ttxDraw(g, want, opts);
    }

    function drawPicture() {
      var box = ui.drawSubsPicture(canvas, want), area = want.area || [0, 0, 1920, 1080];
      var sx = area[2] / want.width, sy = area[3] / want.height;
      ui.setTransform(rootEl, 'translate(' + (area[0] + box[0] * sx) + 'px, ' + (area[1] + box[1] * sy) + 'px) scale(' + sx + ', ' + sy + ')');
    }

    return function render(state) {
      want = FTV.selectors.subtitle(state);
      if (!want) {
        ui.show(rootEl, false);
        if (drawn) { drawn = null; canvas.width = canvas.height = 0; }
        return;
      }
      if (want.regions || fontReady()) draw();
      ui.show(rootEl, true);
    };
  });
})(typeof self !== 'undefined' ? self : this);
