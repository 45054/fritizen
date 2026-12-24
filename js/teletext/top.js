// SPDX-License-Identifier: GPL-3.0-or-later
// Teletext: the TOP tables of a service (Table Of Pages), which say what pages there are, how
// many subpages each has, and which pages begin a block or a group, with their titles. No DOM.
// js/teletext/ttx.js feeds the lines and uses the tables. Tests: test/teletext.top.test.js.
//
// The format was learned from the reading of libzvbi's decoder (LGPL, no code taken) and
// checked against recordings (docs/fritzbox.md section 8 says what they confirm). All numbers
// are Hamming 8/4 coded, one digit per byte:
//   page 1F0   BTT, the basic table. Rows 1-20: a code for each of the pages 100 to 899, 40 in a
//              row. Rows 21-23: five links of 8 digits each: page (3), subcode (4), what that
//              page is (1 MPT, 2 AIT)
//   MPT        rows 1-20: the number of subpages for each of the pages 100 to 899, 10: more than 9
//   AIT        rows 1-23: two entries of a link (8 digits) and a title of 12 characters
// Codes of the BTT: 0 no page, 1 subtitles, 2 and 3 programme, 4 and 5 block, 6 and 7 group, 8 to
// 11 any other page. The second one of each pair is a page with subpages.
// Not read: the table for pages with more than 9 subpages (3 in the links): no recording has it.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var PAGES = 800, UNKNOWN = 255, LINKS = 15, TITLE = 12;
  var MPT = 1, AIT = 2;

  // ham: Hamming 8/4 -> 0..15, below 0: not readable; chars(nat): the letters of a national
  // option, by code; parityOk: 256 flags
  function Top(ham, parityOk, chars) {
    this.ham = ham; this.parityOk = parityOk; this.chars = chars;
    this.on = false;                               // the BTT was read and names another table
    this.rev = 0;                                  // counts the changes
    this.btt = new Uint8Array(PAGES).fill(UNKNOWN);   // by page number - 100
    this.mpt = new Uint8Array(PAGES).fill(UNKNOWN);
    this.titles = {};                              // '170' -> 'Wetter'
    this.links = [];                               // { no, fn } or null by place in rows 21-23
    this.held = {};                                // pages 1F1 to 1FF from before the first BTT: { nat, rows }
    this._list = null; this._listRev = -1;
  }

  // Is this page one of the tables (its lines go to line() and are not kept as a page)?
  Top.prototype.takes = function (no) { return /^1F/.test(no) || this.fn(no) > 0; };
  Top.prototype.fn = function (no) {
    for (var i = 0; i < LINKS; i++) if (this.links[i] && this.links[i].no === no) return this.links[i].fn;
    return 0;
  };

  // One row of such a page: b the line of 42 bytes, y 1 to 25, nat the national option of the page.
  Top.prototype.line = function (no, nat, y, b) {
    if (no === '1F0') {
      if (y <= 20) this.numbers(this.btt, y, b, 2);
      else if (y <= 23) this.readLinks(y, b);
      return;
    }
    if (y > 23) return;
    var fn = this.fn(no);
    if (fn) this.table(fn, nat, y, b, 2);
    else if (!this.on) {
      var h = this.held[no] || (this.held[no] = { nat: nat, rows: [] });
      h.nat = nat;
      h.rows[y] = b.slice(2, 42);
    }
  };

  Top.prototype.table = function (fn, nat, y, b, at) {
    if (fn === MPT) { if (y <= 20) this.numbers(this.mpt, y, b, at); }
    else if (fn === AIT) { this.title(nat, b, at); this.title(nat, b, at + 20); }
  };

  // 40 digits for 40 pages; one that cannot be read leaves what was known
  Top.prototype.numbers = function (table, y, b, at) {
    for (var i = 0, p = (y - 1) * 40; i < 40; i++, p++) {
      var v = this.ham[b[at + i]];
      if (v >= 0 && table[p] !== v) { table[p] = v; this.rev++; }
    }
  };

  // A link: { no, fn }, null when it cannot be read; no: '' when it names no page (E and F fill the rest)
  Top.prototype.link = function (b, at) {
    var d = [];
    for (var i = 0; i < 8; i++) { d[i] = this.ham[b[at + i]]; if (d[i] < 0) return null; }
    if (d[0] < 1 || d[0] > 8) return { no: '', fn: 0 };
    return { no: (d[0] * 256 + d[1] * 16 + d[2]).toString(16).toUpperCase(), fn: d[7] };
  };

  // A table is on a page that nobody can enter: with a hexadecimal digit. A link to any other would
  // take that page from the viewer.
  Top.prototype.readLinks = function (y, b) {
    for (var i = 0; i < 5; i++) {
      var l = this.link(b, 2 + 8 * i), at = (y - 21) * 5 + i;
      if (!l) continue;
      if ((l.fn === MPT || l.fn === AIT) && l.no !== '1F0' && /[A-F]/.test(l.no)) this.links[at] = l;
      else if (this.links[at]) this.links[at] = null;           // no longer in use
    }
    if (this.on || !this.links.length) return;
    this.on = true;
    this.rev++;
    for (var no in this.held) {
      var h = this.held[no], fn = this.fn(no);
      for (var r = 1; fn && r <= 23; r++) if (h.rows[r]) this.table(fn, h.nat, r, h.rows[r], 0);
    }
    this.held = {};
  };

  Top.prototype.title = function (nat, b, at) {
    var l = this.link(b, at), set = this.chars(nat), s = '', whole = true;
    if (!l || !/^[1-8][0-9][0-9]$/.test(l.no)) return;
    for (var i = 0; i < TITLE; i++) {
      var c = b[at + 8 + i];
      if (this.parityOk[c]) s += String.fromCharCode(set[c & 0x7F]);
      else { s += ' '; whole = false; }
    }
    s = s.trim();
    if (!/[0-9A-Za-z\u00C0-\u024F]/.test(s)) s = '';            // a row of blanks or a dot: no title
    var old = this.titles[l.no] || '';
    if (s === old || (!whole && old)) return;
    this.titles[l.no] = s;
    this.rev++;
  };

  // Does the service have this page, as one to leaf to? null: the table does not say.
  Top.prototype.has = function (num) {
    var c = this.on ? this.btt[num - 100] : UNKNOWN;
    return c === UNKNOWN ? null : c >= 2 && c <= 11;
  };

  // The number of subpages: 0 not known, 10 stands for ten or more.
  Top.prototype.count = function (no) {
    var n = this.on ? this.mpt[no - 100] : UNKNOWN;
    return n <= 10 ? n : 0;
  };

  // The blocks and groups in the order of their numbers: [{ no, title, block }]; empty until a
  // title was read. A programme page counts as a group. Groups before the first block: the first
  // of them stands in for one.
  Top.prototype.topics = function () {
    if (this._list && this._listRev === this.rev) return this._list;
    var out = [], titled = false;
    for (var p = 0; this.on && p < PAGES; p++) {
      var c = this.btt[p];
      if (c < 2 || c > 7) continue;
      var no = String(p + 100), t = this.titles[no] || '';
      if (t) titled = true;
      out.push({ no: no, title: t, block: c === 4 || c === 5 || !out.length });
    }
    this._listRev = this.rev;
    return (this._list = titled ? out : []);
  };

  // The nearest topic before or after a page (dir -1, +1), around the ends; null: there is no other.
  Top.prototype.topic = function (no, dir) {
    var l = this.topics(), n = l.length, i;
    if (n < 2) return null;
    if (dir > 0) { for (i = 0; i < n; i++) if (l[i].no > no) return l[i]; return l[0]; }
    for (i = n - 1; i >= 0; i--) if (l[i].no < no) return l[i];
    return l[n - 1];
  };

  FTV.TtxTop = Top;
  if (typeof module !== 'undefined' && module.exports) module.exports = Top;
})(typeof self !== 'undefined' ? self : this);
