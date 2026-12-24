// SPDX-License-Identifier: GPL-3.0-or-later
// Draws the cells of a teletext page (FTV.ttx.layout) on a 2D canvas: backgrounds as runs,
// letters with the app's monospace font widened to the cell, mosaics as blocks, double
// height by scaling.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var COLOURS = ['#000000', '#ff0000', '#00ff00', '#ffff00', '#0000ff', '#ff00ff', '#00ffff', '#ffffff'];
  var RING_OUT = '#101114', RING_IN = '#ffffff';

  // o: { cw, ch (cell size in canvas pixels), ox, oy (where the page starts on the canvas: room
  //      for the focus ring), family, flashOff (true in the dark half of a flash),
  //      focus: { row, col, len, plain } or null; plain: without the ring, for places above and
  //      below each other,
  //      rows: 25 flags: draw only these rows again, the rest of the canvas stays; null: all }
  FTV.ttxDraw = function (ctx, cells, o) {
    var A = (FTV.ttx || require('./ttx.js')).A, chr = cells.chr, att = cells.att, cw = o.cw, ch = o.ch, x, y, i, a;
    var ox = o.ox || 0, oy = o.oy || 0;
    var size = Math.round(ch * 0.82);
    var rows = o.rows || null, width = cw * 40 + 2 * ox;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (rows) {
      // everything below is cut to these rows (the first and the last one with the margin beside
      // them), so what reaches over from a neighbour is drawn again exactly as it was
      ctx.save();
      ctx.beginPath();
      for (y = 0; y < 25; y++) {
        if (rows[y]) ctx.rect(0, y ? oy + y * ch : 0, width, ch + (y === 0 || y === 24 ? oy : 0));
      }
      ctx.clip();
    }
    ctx.clearRect(0, 0, width, ch * 25 + 2 * oy);
    ctx.font = '500 ' + size + 'px ' + o.family;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    if (!o._sx || o._font !== ctx.font) {
      // widen the letters so that one fills its cell as on a TV set
      o._font = ctx.font;
      o._sx = Math.min(1.4, (cw * 0.96) / ctx.measureText('M').width);
    }
    var sx = o._sx, base = Math.round(ch * 0.77);
    var f = o.focus, f0 = f ? f.row * 40 + f.col : -1, f1 = f ? f0 + f.len : -1;

    // backgrounds, one rectangle per run of a colour
    for (y = 0; y < 25; y++) {
      if (rows && !rows[y]) continue;
      x = 0;
      while (x < 40) {
        i = y * 40 + x; a = att[i];
        var foc = i >= f0 && i < f1;
        if ((a & A.CLEAR) && !foc) { x++; continue; }
        // the place in focus swaps its two colours
        var bg = foc ? a & 7 : (a >> 3) & 7, x0 = x;
        for (x++; x < 40; x++) {
          var j = y * 40 + x, b = att[j], fj = j >= f0 && j < f1;
          if (fj !== foc || (!fj && (b & A.CLEAR)) || (fj ? b & 7 : (b >> 3) & 7) !== bg) break;
        }
        ctx.fillStyle = COLOURS[bg];
        ctx.fillRect(ox + x0 * cw, oy + y * ch, (x - x0) * cw, ch);
      }
    }
    // letters and mosaics
    var last = '';
    for (y = 0; y < 25; y++) {
      if (rows && !rows[y] && !rows[y - 1] && !rows[y + 1]) continue;
      for (x = 0; x < 40; x++) {
        i = y * 40 + x; a = att[i];
        var c = chr[i];
        if (c === 0x20 || (a & (A.CLEAR | A.LOWER))) continue;
        if ((a & A.CONCEAL) || ((a & A.FLASH) && o.flashOff)) continue;
        var colour = COLOURS[(i >= f0 && i < f1) ? (a >> 3) & 7 : a & 7];
        if (colour !== last) { ctx.fillStyle = colour; last = colour; }
        var h = (a & A.DOUBLE) ? ch * 2 : ch, px = ox + x * cw, py = oy + y * ch;
        if (a & A.MOSAIC) {
          var h0 = Math.round(h * 0.3), h1 = Math.round(h * 0.4), w0 = cw >> 1;
          var gap = (a & A.SEPARATED) ? Math.max(2, cw >> 3) : 0;
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          if (c & 1) ctx.fillRect(px + gap, py, w0 - gap, h0 - gap);
          if (c & 2) ctx.fillRect(px + w0 + gap, py, cw - w0 - gap, h0 - gap);
          if (c & 4) ctx.fillRect(px + gap, py + h0, w0 - gap, h1 - gap);
          if (c & 8) ctx.fillRect(px + w0 + gap, py + h0, cw - w0 - gap, h1 - gap);
          if (c & 16) ctx.fillRect(px + gap, py + h0 + h1, w0 - gap, h - h0 - h1 - gap);
          if (c & 32) ctx.fillRect(px + w0 + gap, py + h0 + h1, cw - w0 - gap, h - h0 - h1 - gap);
        } else if (c === 0x25A0) {
          // code 7/F: a block as high as a capital letter, background around it
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.fillRect(px + 2, py + Math.round(h * 0.18), cw - 4, Math.round(h * 0.6));
        } else {
          var sy = (a & A.DOUBLE) ? 2 : 1;
          ctx.setTransform(sx, 0, 0, sy, px + cw / 2, py + base * sy);
          ctx.fillText(String.fromCharCode(c), 0, 0);
        }
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (f && !f.plain) {
      // and gets a ring that shows on every colour
      var rx = ox + f.col * cw - 5, ry = oy + f.row * ch - 3, rw = f.len * cw + 10, rh = ch + 6;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = RING_OUT; ctx.lineWidth = 8; ctx.strokeRect(rx, ry, rw, rh);
      ctx.strokeStyle = RING_IN; ctx.lineWidth = 4; ctx.strokeRect(rx, ry, rw, rh);
    }
    if (rows) ctx.restore();
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.ttxDraw;
})(typeof self !== 'undefined' ? self : this);
