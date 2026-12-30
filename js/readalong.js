// SPDX-License-Identifier: GPL-3.0-or-later
// FTV.readalong: the subtitles as a running text, for "Mitlesen" (js/state.js, js/ui/readalong.js).
// Pure functions, no DOM; classic script, ES2017, also loadable in Node.
//
//   linesOf(cells)      the text of a teletext subtitle: [{ c, text }], c the colour 0..7 of the
//                       letters; a row in two colours gives two of them
//   follow(old, lines)  what `lines` adds to `old`, which was on the screen until it came:
//                       { lines, grown }; grown: the first of them is the last of `old`, longer
//   paragraphs(lines)   the lines of one speaker joined, for a column with breaks of its own
//
// Live subtitles roll or grow: the line below moves up when the next one comes, or a line gets
// word after word. Each step is a subtitle of its own; as a running text each line is there once.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var ROWS = 25, COLS = 40;

  function ttxLib() {
    return FTV.ttx || (typeof module !== 'undefined' && module.exports && typeof require === 'function' ? require('./teletext/ttx.js') : null);
  }

  function linesOf(cells) {
    var A = ttxLib().A, out = [], y, x;
    for (y = 0; y < ROWS; y++) {
      var run = null;
      for (x = 0; x < COLS; x++) {
        var a = cells.att[y * COLS + x], ch = cells.chr[y * COLS + x];
        // the lower half of a double-height row repeats the upper one
        if (a & (A.CLEAR | A.LOWER | A.MOSAIC | A.CONCEAL)) ch = 0x20;
        if (ch === 0x20 || !ch) { if (run) run.text += ' '; continue; }
        if (!run || run.c !== (a & 7)) { run = { c: a & 7, text: '' }; out.push(run); }
        run.text += String.fromCodePoint(ch);
      }
    }
    out.forEach(function (l) { l.text = l.text.replace(/\s+/g, ' ').trim(); });
    return out;
  }

  function sameLine(a, b) { return a.c === b.c && a.text === b.text; }
  function follow(old, lines) {
    for (var k = Math.min(old.length, lines.length); k > 0; k--) {
      var o = old.slice(old.length - k), i = 0;
      while (i < k && sameLine(o[i], lines[i])) i++;
      if (i === k) return { lines: lines.slice(k), grown: false };
      if (i === k - 1 && o[i].c === lines[i].c && lines[i].text.indexOf(o[i].text) === 0) return { lines: lines.slice(i), grown: true };
    }
    return { lines: lines, grown: false };
  }

  // A new paragraph with another colour and with a dash, which begins what another one says. A
  // word divided at the end of a line is put together, "Haupt-" before "und" keeps its hyphen.
  function paragraphs(lines) {
    var out = [];
    lines.forEach(function (l) {
      var p = out[out.length - 1];
      if (!p || p.c !== l.c || /^[-–—]\s?\S/.test(l.text)) { out.push({ c: l.c, text: l.text }); return; }
      if (/[a-zäöüß]-$/.test(p.text) && /^[a-zäöüß]/.test(l.text) && !/^(und|oder|bzw|bis|sowie)\b/.test(l.text)) p.text = p.text.slice(0, -1) + l.text;
      else p.text += ' ' + l.text;
    });
    return out;
  }

  FTV.readalong = { linesOf: linesOf, follow: follow, paragraphs: paragraphs };
  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.readalong;
})(typeof self !== 'undefined' ? self : this);
