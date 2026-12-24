// SPDX-License-Identifier: GPL-3.0-or-later
// Teletext: decoder, page layout and the state of the teletext screen. No DOM in this file;
// js/teletext/draw.js draws, js/engine/teletext.js feeds the decoder from the relay service.
// Tests: test/teletext.test.js; on the PC with recordings: dev/teletext/index.html.
//
//   FTV.ttx.Decoder   transport stream packets of the teletext PID -> a store of pages
//                     (EN 300 472 carriage; EN 300 706 packets X/0 to X/25, X/26, X/27, 8/30)
//   FTV.ttx.layout    one page -> 25 x 40 cells as a level 1.5 decoder shows them
//   FTV.ttx.items     the places on a page that lead somewhere: page numbers in the text and
//                     the four colour-key links of row 24
//   FTV.ttx.Viewer    which page is shown and where the focus is, driven by key names; every
//                     function with up, down, left, right, ok and back
//
// What the streams of the FRITZ!Box carry: docs/fritzbox.md section 8. The code was compared
// with EN 300 706 V1.2.1 clause by clause. Where it leaves the text on purpose:
//   - black letters and mosaics (codes 0x00, 0x10) are obeyed, though the text reserves them
//     for level 2.5: the services use them (KiKA, black on green);
//   - row 24 is always shown, also without the link packet's "row 24 displayed" bit: pages
//     on air carry text for the viewer there without it.
// Not handled: X/26 beyond single characters, X/28 and X/29 (the higher presentation levels),
// double width, the reveal of concealed text. TOP tables: js/teletext/top.js.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var Top = FTV.TtxTop || (typeof module !== 'undefined' && module.exports && typeof require === 'function' ? require('./top.js') : null);

  // ---------------------------------------------------------------- bit tables
  // The bytes of a teletext line travel with their bits in reverse order.
  var REV = new Uint8Array(256);
  var PARITY_OK = new Uint8Array(256);
  var HAM = new Int8Array(256);      // Hamming 8/4 -> 0..15, single errors corrected, -1: two errors
  var HAM_CODES;                     // 0..15 -> Hamming 8/4 (for the tests' encoder)
  (function () {
    var i, b, d, e, bit;
    for (i = 0; i < 256; i++) {
      b = ((i & 0xF0) >> 4) | ((i & 0x0F) << 4);
      b = ((b & 0xCC) >> 2) | ((b & 0x33) << 2);
      REV[i] = ((b & 0xAA) >> 1) | ((b & 0x55) << 1);
      e = i ^ (i >> 4); e ^= e >> 2; e ^= e >> 1;
      PARITY_OK[i] = e & 1;          // odd parity
      HAM[i] = -1;
    }
    var codes = [];
    for (d = 0; d < 16; d++) {
      var d1 = d & 1, d2 = (d >> 1) & 1, d3 = (d >> 2) & 1, d4 = (d >> 3) & 1;
      var p1 = 1 ^ d1 ^ d3 ^ d4, p2 = 1 ^ d1 ^ d2 ^ d4, p3 = 1 ^ d1 ^ d2 ^ d3;
      var p4 = 1 ^ p1 ^ d1 ^ p2 ^ d2 ^ p3 ^ d3 ^ d4;
      codes[d] = p1 | (d1 << 1) | (p2 << 2) | (d2 << 3) | (p3 << 4) | (d3 << 5) | (p4 << 6) | (d4 << 7);
      HAM[codes[d]] = d;
    }
    for (d = 0; d < 16; d++) for (bit = 0; bit < 8; bit++) HAM[codes[d] ^ (1 << bit)] = d;
    HAM_CODES = codes;
  })();

  // ---------------------------------------------------------------- characters
  // The 13 places of the Latin G0 set that differ by national option (EN 300 706, table 36),
  // indexed by the header's C12 C13 C14 with C12 as the high bit. German, English and French
  // were seen on air and compared with the pages; the others are from the table only.
  var NAT_AT = [0x23, 0x24, 0x40, 0x5B, 0x5C, 0x5D, 0x5E, 0x5F, 0x60, 0x7B, 0x7C, 0x7D, 0x7E];
  var NAT = [
    '£$@←½→↑#—¼‖¾÷',     // 0 English
    '#$§ÄÖÜ^_°äöüß',     // 1 German
    '#¤ÉÄÖÅÜ_éäöåü',     // 2 Swedish, Finnish, Hungarian
    '£$é°ç→↑#ùàòèì',     // 3 Italian
    'éïàëêùî#èâôûç',     // 4 French
    'ç$¡áéíóú¿üñèà',     // 5 Portuguese, Spanish
    '#ůčťžýířéáěúš',     // 6 Czech, Slovak
    '#$§ÄÖÜ^_°äöüß'      // 7 (reserved): as German
  ];
  var G0 = [];
  (function () {
    for (var n = 0; n < 8; n++) {
      var t = new Uint16Array(128);
      for (var c = 0; c < 128; c++) t[c] = c < 0x20 ? 0x20 : c;
      for (var k = 0; k < 13; k++) t[NAT_AT[k]] = NAT[n].charCodeAt(k);
      t[0x7F] = 0x25A0;
      G0[n] = t;
    }
  })();
  // the set without a national option, for the characters of packet X/26
  var G0_PLAIN = new Uint16Array(128);
  (function () {
    for (var c = 0; c < 128; c++) G0_PLAIN[c] = c < 0x20 ? 0 : c;
    G0_PLAIN[0x24] = 0xA4; G0_PLAIN[0x7F] = 0x25A0;
  })();

  // Packet X/26 replaces single characters (EN 300 706 clause 12.3): one of the G2 set below
  // (table 37), a G0 letter with an accent, or the @. '\0' marks places without a character.
  var G2 = (
    ' ¡¢£$¥#§¤‘“«←↑→↓' +
    '°±²³×µ¶·÷’”»¼½¾¿' +
    ' \0\0\0\0\0\0\0\0\0\0\0\0\0\0\0' +
    '―¹®©™♪€‰α\0\0\0⅛⅜⅝⅞' +
    'ΩÆĐªĦ\0ĲĿŁØŒºÞŦŊŉ' +
    'ĸæđðħıĳŀłøœßþŧŋ■');
  // the accents of G2 column 4, as combining marks
  var ACCENT = ['', '\u0300', '\u0301', '\u0302', '\u0303', '\u0304', '\u0306', '\u0307', '\u0308',
    '\u0323', '\u030A', '\u0327', '\u0332', '\u030B', '\u0328', '\u030C'];

  // Hamming 24/18 (clause 8.3): three bytes -> 18 bits, one wrong bit corrected, -1: more.
  // Bits 1, 2, 4, 8 and 16 make the groups of positions with that bit in their number odd,
  // bit 24 the whole word.
  function ham24(b, at) {
    var v = b[at] | (b[at + 1] << 8) | (b[at + 2] << 16), bad = 0, all = 0, i, pos, n;
    for (pos = 1; pos <= 24; pos++) all ^= (v >> (pos - 1)) & 1;
    for (i = 0; i < 5; i++) {
      n = 0;
      for (pos = 1; pos <= 23; pos++) if ((pos >> i) & 1) n ^= (v >> (pos - 1)) & 1;
      if (!n) bad |= 1 << i;
    }
    if (bad) {
      if (all || bad > 23) return -1;        // groups fail though the whole is odd: two errors
      v ^= 1 << (bad - 1);
    }
    return ((v >> 2) & 1) | ((v >> 3) & 0x0E) | ((v >> 4) & 0x7F0) | ((v >> 5) & 0x3F800);
  }

  // One packet X/26 of a page: 13 triplets of address, mode and data. Only what level 1.5
  // has is taken: the row an entry is for, and single characters.
  function x26(pg, b) {
    if (HAM[b[2]] < 0) return;
    if (!pg.over) pg.over = [];
    if (pg.oend) return;
    for (var i = 0; i < 13; i++) {
      var t = ham24(b, 3 + 3 * i);
      if (t < 0) continue;
      var ad = t & 63, mode = (t >> 6) & 31, data = t >> 11, ch = 0;
      if (ad >= 40) {
        if (mode === 31) { pg.oend = true; break; }            // termination marker
        if (mode === 4 || mode === 1) pg.orow = ad === 40 ? 24 : ad - 40;
        else if (mode === 7) pg.orow = 0;
        continue;
      }
      if (mode === 0x0F) ch = data >= 0x20 ? G2.charCodeAt(data - 0x20) : 0;
      else if (mode === 0x10) ch = data === 0x2A ? 0x40 : G0_PLAIN[data];   // '*' stands for '@'
      else if (mode > 0x10) {
        var both = (String.fromCharCode(G0_PLAIN[data]) + ACCENT[mode - 16]).normalize('NFC');
        ch = both.length === 1 ? both.charCodeAt(0) : G0_PLAIN[data];
      }
      if (ch >= 0x20 && pg.over.length < MAX_OVER) pg.over.push(pg.orow * 40 + ad, ch);
    }
    pg.rev++;
  }

  // ---------------------------------------------------------------- decoder
  var MAX_SUBS = 40;                 // subpages kept per page
  var MAX_OVER = 416;                // numbers kept of a page's X/26 packets: 16 packets of 13 triplets, a place and a character each
  var PEND_MS = 1000;                // a page still under reception after this is taken as received

  function Decoder() {
    this.pages = {};                 // '100' -> { no, subs: { subcode: page }, last: page, seen }
    this.list = [];                  // the displayable page numbers received, ascending (100..899)
    this.open = [null, null, null, null, null, null, null, null, null];   // per magazine 1..8
    this.top = new Top(HAM, PARITY_OK, function (nat) { return G0[nat & 7]; });   // the TOP tables
    this.table = [null, null, null, null, null, null, null, null, null];  // per magazine: the TOP page under reception, { no, nat }
    this.header = new Uint8Array(32);       // the text of the newest header (the rolling header)
    this.clock = null;               // the last 8 places of the newest header that has a time
    this.headerNo = '';
    this.service = null;             // { initial, status } from packet 8/30
    this.stats = { lines: 0, headers: 0, pages: 0, ham: 0, parity: 0, pes: 0, dropped: 0 };
    this.onpage = null;              // function (page): a page was received completely
    this.onheader = null;            // function (): a header arrived (the clock moved)
    this.only = null;                // a page number: no other page is stored from now on; null: all are
    this.now = 0;                    // set by the caller before pushing: stamps pages (ms)
    this.pts = null;                 // the time stamp of the PES being read (ms), null: it has none
    this._pes = null; this._have = 0; this._cc = -1;
  }

  // Packets are missing, perhaps a page header: the rows that follow may belong to another
  // page than the one under reception.
  function lose(dec) {
    dec._pes = null; dec.stats.dropped++;
    for (var m = 1; m <= 8; m++) dec.open[m] = dec.table[m] = null;
  }

  // Whole TS packets (a multiple of 188 bytes); packets of other PIDs are skipped.
  Decoder.prototype.pushTs = function (buf, pid) {
    for (var o = 0; o + 188 <= buf.length; o += 188) {
      if (buf[o] !== 0x47) continue;
      if ((((buf[o + 1] & 0x1F) << 8) | buf[o + 2]) !== pid) continue;
      // marked as damaged (transport_error_indicator): nothing in it counts, not even its counter
      if (buf[o + 1] & 0x80) { lose(this); this._cc = -1; continue; }
      var afc = (buf[o + 3] >> 4) & 3;
      if (!(afc & 1)) continue;
      var cc = buf[o + 3] & 15;
      if (cc === this._cc) continue;                 // a packet sent twice
      if (this._cc >= 0 && cc !== ((this._cc + 1) & 15)) lose(this);
      this._cc = cc;
      var p = o + 4;
      if (afc & 2) p += 1 + buf[p];
      if (p >= o + 188) continue;
      if (buf[o + 1] & 0x40) {
        // a new PES: its length field says how much to collect
        if (o + 188 - p < 6 || buf[p] !== 0 || buf[p + 1] !== 0 || buf[p + 2] !== 1) { this._pes = null; continue; }
        var len = ((buf[p + 4] << 8) | buf[p + 5]) + 6;
        if (len <= 6 || len > 8192) { this._pes = null; continue; }
        this._pes = new Uint8Array(len);
        this._have = 0;
      }
      if (!this._pes) continue;
      var n = Math.min(o + 188 - p, this._pes.length - this._have);
      this._pes.set(buf.subarray(p, p + n), this._have);
      this._have += n;
      if (this._have === this._pes.length) {
        this.pushPes(this._pes);
        this._pes = null;
      }
    }
    // A page ends at the next header, which a service with few pages sends late: a page
    // under reception for longer than that is taken as it is. Looked at after the data, so
    // that rows which came late with this very data are in it.
    for (var g = 1; g <= 8; g++) {
      var late = this.open[g];
      if (late && !late.told && this.now - late.t >= PEND_MS) received(this, late);
    }
  };

  // One PES packet: the data field holds data units of 46 bytes.
  Decoder.prototype.pushPes = function (pes) {
    if (pes.length < 10 || pes[3] !== 0xBD) return;
    var i = 9 + pes[8];
    if (i >= pes.length || pes[i] < 0x10 || pes[i] > 0x1F) return;       // data_identifier: EBU teletext
    this.stats.pes++;
    this.pts = (pes[7] & 0x80) && pes[8] >= 5
      ? ((pes[9] & 0x0E) * 536870912 + ((pes[10] << 22) | ((pes[11] & 0xFE) << 14) | (pes[12] << 7) | (pes[13] >> 1))) / 90 : null;
    i++;
    var line = this._line || (this._line = new Uint8Array(42));
    while (i + 2 <= pes.length) {
      var id = pes[i], ul = pes[i + 1];
      if ((id === 0x02 || id === 0x03) && ul === 0x2C && i + 46 <= pes.length) {
        for (var k = 0; k < 42; k++) line[k] = REV[pes[i + 4 + k]];
        this.pushLine(line);
      }
      i += 2 + ul;
    }
  };

  // A page received from its header on (a new subpage, or a copy that erases the old one)
  // takes its place in the store: until then the store shows the last complete copy.
  function commit(dec, pg) {
    var entry = dec.pages[pg.no];
    pg.pend = false;
    if (!entry) return;
    if (!entry.subs[pg.sub]) {
      if (entry.nsubs >= MAX_SUBS) {                                     // forget the oldest subpage
        var oldest = null, key;
        for (key in entry.subs) if (!oldest || entry.subs[key].t < oldest.t) oldest = entry.subs[key];
        delete entry.subs[oldest.sub];
        entry.nsubs--;
      }
      entry.nsubs++;
    }
    entry.subs[pg.sub] = pg;
    entry.last = pg;
  }

  function received(dec, pg) {
    if (pg.pend) commit(dec, pg);
    // told once more when rows came after it was taken as received
    if (pg.told && pg.toldRev === pg.rev) return;
    if (!pg.told) dec.stats.pages++;
    pg.told = true;
    pg.toldRev = pg.rev;
    if (dec.onpage) dec.onpage(pg);
  }

  function closePage(dec, mag) {
    var pg = dec.open[mag];
    dec.table[mag] = null;
    if (!pg) return;
    dec.open[mag] = null;
    received(dec, pg);
  }

  function strip(dec, src, from, n) {
    var out = new Uint8Array(n);
    for (var i = 0; i < n; i++) {
      var b = src[from + i];
      if (PARITY_OK[b]) out[i] = b & 0x7F;
      else { out[i] = 0x20; dec.stats.parity++; }
    }
    return out;
  }

  // One teletext line: 42 bytes, bits already in teletext order (address, then 40 bytes).
  Decoder.prototype.pushLine = function (b) {
    var st = this.stats;
    st.lines++;
    var a1 = HAM[b[0]], a2 = HAM[b[1]];
    if (a1 < 0 || a2 < 0) { st.ham++; return; }
    var mag = (a1 & 7) || 8;
    var y = (a1 >> 3) | (a2 << 1);
    var pg, i;
    if (y === 0) {
      var h = [];
      for (i = 0; i < 8; i++) {
        h[i] = HAM[b[2 + i]];
        if (h[i] < 0) { st.ham++; closePage(this, mag); return; }       // a header all the same: it ends the page before
      }
      st.headers++;
      if (h[7] & 1) { for (i = 1; i <= 8; i++) closePage(this, i); }     // C11: magazines in series
      else closePage(this, mag);
      var text = strip(this, b, 10, 32);
      var no = String(mag) + h[1].toString(16).toUpperCase() + h[0].toString(16).toUpperCase();
      this.header = text;
      this.headerNo = no;
      if (!(h[6] & 4)) {
        // not a header out of sequence (C9), and one whose last 8 places hold a time
        for (i = 24; i < 32; i++) if (text[i] >= 0x30 && text[i] <= 0x39) { this.clock = text.subarray(24); break; }
      }
      if (this.onheader) this.onheader();
      if (h[0] === 15 && h[1] === 15) return;                            // a time filling header
      if (this.only !== null && no !== this.only) return;
      var nat = ((h[7] >> 3) & 1) | (((h[7] >> 2) & 1) << 1) | (((h[7] >> 1) & 1) << 2);
      if (this.top.takes(no)) { this.table[mag] = { no: no, nat: nat }; return; }
      var sub = h[2] | ((h[3] & 7) << 4) | (h[4] << 8) | ((h[5] & 3) << 12);
      var entry = this.pages[no];
      if (!entry) {
        entry = this.pages[no] = { no: no, subs: {}, last: null, nsubs: 0, seen: 0 };
        if (h[0] <= 9 && h[1] <= 9) {
          var num = parseInt(no, 10), lo = 0, hi = this.list.length;
          while (lo < hi) { var mid = (lo + hi) >> 1; if (this.list[mid] < num) lo = mid + 1; else hi = mid; }
          this.list.splice(lo, 0, num);
        }
      }
      pg = entry.subs[sub];
      if (!pg || (h[3] & 8)) {
        // a subpage not in the store, or a copy that erases the one before (C4): collected
        // apart and put into the store when it is complete (commit)
        pg = { no: no, sub: sub, rows: [], flof: null, row24: false, over: null, rev: pg ? pg.rev : 0, pend: true };
      }
      pg.rows[0] = text;
      pg.over = null; pg.orow = 0; pg.oend = false;      // every copy of a page brings its own X/26
      pg.rev++;                      // counts every change, for the viewer
      pg.nat = nat;
      pg.newsflash = !!(h[5] & 4);
      pg.subtitle = !!(h[5] & 8);
      pg.noHeader = !!(h[6] & 1);
      pg.inhibit = !!(h[6] & 8);
      pg.t = this.now;
      pg.pts = this.pts;             // when it is due (subtitles: js/engine/subtitles.js)
      pg.seq = ++entry.seen;
      pg.told = false;
      if (!pg.pend) entry.last = pg;
      this.open[mag] = pg;
      return;
    }
    pg = this.open[mag];
    if (this.table[mag]) {
      if (y <= 25) this.top.line(this.table[mag].no, this.table[mag].nat, y, b);
      if (mag !== 8 || y !== 30) return;
    }
    if (y <= 25) {
      if (pg) { pg.rows[y] = strip(this, b, 2, 40); pg.rev++; }
    } else if (y === 26) {
      if (pg) x26(pg, b);
    } else if (y === 27) {
      if (pg && HAM[b[2]] === 0) {
        // six links: page units, page tens, and the magazine as a difference in the subcode bytes
        var links = [];
        for (i = 0; i < 6; i++) {
          var q = 3 + 6 * i;
          var u = HAM[b[q]], t = HAM[b[q + 1]], s2 = HAM[b[q + 3]], s4 = HAM[b[q + 5]];
          if (u < 0 || t < 0 || s2 < 0 || s4 < 0 || (u === 15 && t === 15)) { links.push(null); continue; }
          var m = (mag & 7) ^ ((s2 >> 3) | ((s4 >> 2) << 1));
          links.push(String(m || 8) + t.toString(16).toUpperCase() + u.toString(16).toUpperCase());
        }
        pg.flof = links;
        var lc = HAM[b[39]];
        pg.row24 = lc >= 0 && !!(lc & 8);
        pg.rev++;
      }
    } else if (y === 30 && mag === 8) {
      var dc = HAM[b[2]];
      if (dc === 0 || dc === 1) {
        var x = [];
        for (i = 0; i < 6; i++) x[i] = HAM[b[3 + i]];
        // page FF: no particular page
        var init = (x[0] < 0 || x[1] < 0 || x[3] < 0 || x[5] < 0 || (x[0] === 15 && x[1] === 15)) ? null
          : String(((x[3] >> 3) | ((x[5] >> 2) << 1)) || 8) + x[1].toString(16).toUpperCase() + x[0].toString(16).toUpperCase();
        var status = strip(this, b, 22, 20), s = '';
        for (i = 0; i < 20; i++) s += String.fromCharCode(status[i] < 0x20 ? 0x20 : status[i]);
        this.service = { initial: init, status: s.replace(/\s+$/, '') };
      }
    }
    // X/28, X/29 and X/31 are not used
  };

  // Ends the pages under reception (at the end of a recording).
  Decoder.prototype.flush = function () {
    for (var i = 1; i <= 8; i++) closePage(this, i);
  };

  // After a gap in the stream: what was half received is dropped, the store stays.
  Decoder.prototype.resync = function () {
    this._pes = null; this._cc = -1;
    for (var i = 1; i <= 8; i++) this.open[i] = this.table[i] = null;
  };

  // The neighbour of a page number, dir +1 or -1, around the ends: among the pages the TOP table
  // names, received or not (subtitles are passed over); where there is none, among those received.
  Decoder.prototype.next = function (no, dir) {
    var list = this.list, n = list.length, num = parseInt(no, 10), lo = 0, hi = n;
    if (this.top.on) {
      for (var k = 1; k < 800; k++) {
        var p = (num - 100 + dir * k + 1600) % 800 + 100, has = this.top.has(p);
        if (has === null ? !!this.pages[p] : has) return String(p);
      }
      return no;
    }
    if (!n) return no;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (list[mid] < num) lo = mid + 1; else hi = mid; }
    var i = dir > 0 ? (list[lo] === num ? lo + 1 : lo) : lo - 1;
    return String(list[(i + n) % n]);
  };

  // The subcodes of a page in the store, ascending.
  Decoder.prototype.subs = function (no) {
    var e = this.pages[no], out = [];
    if (e) for (var k in e.subs) out.push(+k);
    return out.sort(function (a, b) { return a - b; });
  };

  // ---------------------------------------------------------------- layout (level 1)
  // Cell attributes (att[]): bits 0-2 foreground, 3-5 background colour (0 black, 1 red,
  // 2 green, 3 yellow, 4 blue, 5 magenta, 6 cyan, 7 white), then the flags below. chr[] holds
  // a UTF-16 code unit, or for a mosaic its six bits (1 top left, 2 top right, 4 middle left,
  // 8 middle right, 16 bottom left, 32 bottom right).
  var A = {
    MOSAIC: 0x40, SEPARATED: 0x80, DOUBLE: 0x100, LOWER: 0x200, FLASH: 0x400, CONCEAL: 0x800,
    CLEAR: 0x1000                    // nothing drawn here: the picture shows through
  };

  // Fills out.chr and out.att (Uint16Array of 1000, row by row) and returns out. `clock`, if
  // given, replaces the last 8 header places (the newest header's time).
  function layout(pg, out, clock) {
    var chr = out.chr, att = out.att, i, x, y;
    out.flash = false; out.conceal = false;
    for (i = 0; i < 1000; i++) { chr[i] = 0x20; att[i] = 7; }
    if (!pg) return out;
    var ov = null;
    if (pg.over && pg.over.length) {
      ov = {};
      for (i = 0; i < pg.over.length; i += 2) ov[pg.over[i]] = pg.over[i + 1];
    }
    var boxedOnly = pg.subtitle || pg.newsflash;
    var g0 = G0[pg.nat & 7];
    var skip = false;
    for (y = 0; y < 25; y++) {
      var base = y * 40;
      if (skip) { skip = false; continue; }
      if (pg.inhibit && y > 0) break;        // C10 hides the rows below the header
      var row = pg.rows[y];
      if (y === 0 && pg.noHeader) row = null;
      if (!row) {
        if (boxedOnly) for (x = 0; x < 40; x++) att[base + x] |= A.CLEAR;
        continue;
      }
      var fg = 7, bg = 0, mosaic = false, sep = false, hold = false, dbl = false, flash = false;
      var conceal = false, box = false, held = 0, heldSep = false, rowDouble = false;
      var off = y === 0 ? 8 : 0;     // the header's text starts at place 8
      if (y === 0 && boxedOnly) for (x = 0; x < 8; x++) att[x] |= A.CLEAR;
      for (x = off; x < 40; x++) {
        var c = row[x - off];
        if (y === 0 && clock && x >= 32) c = clock[x - 32];
        var ch = 0x20, a, m = -1, cellSep = sep, inBox = box;     // start and end box act from the next place on
        if (c < 0x20) {
          // codes that act from this place on
          if (c === 0x09) flash = false;
          else if (c === 0x0C) { if (dbl) { held = 0; } dbl = false; }
          else if (c === 0x18) conceal = true;
          else if (c === 0x19) sep = false;
          else if (c === 0x1A) sep = true;
          else if (c === 0x1C) bg = 0;
          else if (c === 0x1D) bg = fg;
          else if (c === 0x1E) hold = true;
          if (hold && mosaic && held) { m = held; cellSep = heldSep; }
          a = fg | (bg << 3) | (dbl ? A.DOUBLE : 0) | (flash ? A.FLASH : 0) | (conceal ? A.CONCEAL : 0);
          // codes that act from the next place on
          if (c <= 0x07) { if (mosaic) held = 0; fg = c; mosaic = false; conceal = false; }
          else if (c >= 0x10 && c <= 0x17) { if (!mosaic) held = 0; fg = c - 0x10; mosaic = true; conceal = false; }
          else if (c === 0x08) flash = true;
          else if (c === 0x0A) box = false;
          else if (c === 0x0B) box = true;
          else if (c === 0x0D) { if (!dbl) held = 0; dbl = true; rowDouble = true; }
          else if (c === 0x1F) hold = false;
        } else {
          a = fg | (bg << 3) | (dbl ? A.DOUBLE : 0) | (flash ? A.FLASH : 0) | (conceal ? A.CONCEAL : 0);
          var over = ov ? ov[base + x] : 0;
          if (over) ch = over;
          else if (mosaic && (c < 0x40 || c >= 0x60)) {
            m = (c & 0x1F) | ((c & 0x40) >> 1);
            held = m; heldSep = sep;
          } else ch = g0[c];
        }
        if (m > 0) { ch = m; a |= A.MOSAIC | (cellSep ? A.SEPARATED : 0); }
        if (boxedOnly && !inBox) a |= A.CLEAR;
        if (a & A.FLASH) out.flash = true;
        if (a & A.CONCEAL) out.conceal = true;
        chr[base + x] = ch;
        att[base + x] = a;
      }
      if (rowDouble && y >= 23) {
        // not in the last two rows: row 24 is kept for the links
        for (x = 0; x < 40; x++) att[base + x] &= ~A.DOUBLE;
      } else if (rowDouble) {
        // the row below is not shown: double-height cells continue into it, the others
        // leave their background there
        for (x = 0; x < 40; x++) {
          a = att[base + x];
          if (a & A.DOUBLE) { chr[base + 40 + x] = chr[base + x]; att[base + 40 + x] = a | A.LOWER; }
          else { chr[base + 40 + x] = 0x20; att[base + 40 + x] = (a & (0x3F | A.CLEAR)); }
        }
        skip = true;
      }
    }
    return out;
  }

  function newCells() {
    return { chr: new Uint16Array(1000), att: new Uint16Array(1000), flash: false, conceal: false };
  }

  // ---------------------------------------------------------------- places that lead somewhere
  // Page numbers written on the page (three digits, 100 to 899, not part of a longer number)
  // and, where the page has links for the colour keys and shows its row 24, the coloured
  // words of that row. In reading order: { row, col, len, page, key }.
  var FLOF_OF_COLOUR = { 1: 0, 2: 1, 3: 2, 6: 3 };      // red, green, yellow, cyan
  var KEY_OF_LINK = ['red', 'green', 'yellow', 'blue'];

  function items(pg, cells) {
    var out = [], chr = cells.chr, att = cells.att, x, y;
    if (!pg || pg.subtitle || pg.newsflash) return out;
    function digit(i) {
      var c = chr[i];
      return c >= 0x30 && c <= 0x39 && !(att[i] & (A.MOSAIC | A.CONCEAL | A.LOWER));
    }
    var flofRow = pg.flof && pg.row24 && pg.rows[24] ? 24 : -1;
    for (y = 1; y < 25; y++) {
      var base = y * 40;
      if (y === flofRow) {
        // one item per run of text in one of the four key colours
        x = 0;
        while (x < 40) {
          var col = att[base + x] & 7, link = FLOF_OF_COLOUR[col];
          if (link === undefined || chr[base + x] === 0x20 || (att[base + x] & A.MOSAIC)) { x++; continue; }
          var x0 = x, last = x;
          while (x < 40 && (att[base + x] & 7) === col) { if (chr[base + x] !== 0x20) last = x; x++; }
          if (pg.flof[link]) out.push({ row: y, col: x0, len: last - x0 + 1, page: pg.flof[link], key: KEY_OF_LINK[link] });
        }
        continue;
      }
      for (x = 0; x < 38; x++) {
        if (!digit(base + x) || (x > 0 && digit(base + x - 1))) continue;
        if (!digit(base + x + 1) || !digit(base + x + 2) || (x + 3 < 40 && digit(base + x + 3))) continue;
        // "1.200" and "12,500" are amounts, not pages
        var before = x > 1 ? chr[base + x - 1] : 0;
        if ((before === 0x2E || before === 0x2C) && digit(base + x - 2)) continue;
        var after = x + 4 < 40 ? chr[base + x + 3] : 0;
        if ((after === 0x2E || after === 0x2C) && digit(base + x + 4)) continue;
        var n = (chr[base + x] - 0x30) * 100 + (chr[base + x + 1] - 0x30) * 10 + chr[base + x + 2] - 0x30;
        if (n >= 100 && n <= 899) out.push({ row: y, col: x, len: 3, page: String(n), key: '' });
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- viewer
  // The state of the teletext screen. Below the page there is a bar with five entries, in
  // the focus order after the page's own places: previous page, next page, subpage, index,
  // page number. With the TOP tables of the service (js/teletext/top.js) it has seven: before and
  // after the two pages the previous and the next topic (a block or a group), and in place of the
  // index the overview, a list of all topics (openToc() below). Keys: 'up' 'down' 'left' 'right' 'ok' 'back', and as shortcuts '0'..'9',
  // 'red' 'green' 'yellow' 'blue', 'chup' 'chdown'. key() returns 'close' when back leaves
  // teletext (at once, except out of a number entry), else true when something changed.
  var BAR = ['prev', 'next', 'sub', 'index', 'number'];
  var BAR_TOP = ['tprev', 'prev', 'next', 'tnext', 'sub', 'toc', 'number'];
  var BAR_ROW = 25;

  function Viewer(dec, start) {
    this.dec = dec;
    this.page = start || '100';
    this.sub = -1;                   // -1: show the subpage received last
    this.focus = 0;                  // index into this.items
    this.items = [];
    this.entry = null;               // number entry: { digits: [1, 0, 0], pos, typed }
    this.toc = null;                 // the overview is open: { block: '100', group: '' or '101' }
    this.cells = newCells();
    this.shown = null;               // the page object laid out, null while it is not received
    this.laid = '';                  // the page number laid out last
    this.placed = false;             // the focus was put somewhere on this page number (by a key)
    this.seq = -1;
    this.topRev = -1;                // the TOP tables the bar was made for
  }

  // The subpages of the page shown: { at, n, more }: its place among n (more: at least n); null: it
  // has no others. The numbers are the broadcast's where the table counts and the page is numbered by it.
  function subpages(v) {
    var pg = v.shown, subs = v.dec.subs(v.page), n = v.dec.top.count(v.page);
    if (!pg) return null;
    var no = subNumber(pg.sub), last = subs.length ? subNumber(subs[subs.length - 1]) : 0;
    if (n > 1 && no > 0 && last > 0 && subNumber(subs[0]) > 0) return { at: no, n: Math.max(n, last), more: n === 10 };
    return subs.length > 1 ? { at: subs.indexOf(pg.sub) + 1, n: subs.length, more: false } : null;
  }
  // a subcode as the number it is written with (two decimal digits), 0: none
  function subNumber(sub) { return sub < 0x9A && (sub & 15) < 10 ? (sub >> 4) * 10 + (sub & 15) : 0; }

  // Lays out the current page again if it changed; returns true if it did.
  Viewer.prototype.refresh = function (force) {
    var e = this.dec.pages[this.page];
    var pg = e ? (this.sub >= 0 && e.subs[this.sub] ? e.subs[this.sub] : e.last) : null;
    var stamp = pg ? pg.rev : -1;
    if (!force && pg === this.shown && stamp === this.seq && this.dec.top.rev === this.topRev) return false;
    this.topRev = this.dec.top.rev;
    var keep = this.items[this.focus], samePage = this.laid === this.page;
    // the page arrives and nobody moved the focus meanwhile: it starts at the page's first number
    if (samePage && pg && !this.shown && !this.placed) samePage = false;
    this.shown = pg;
    this.laid = this.page;
    this.seq = stamp;
    layout(pg, this.cells, pg ? this.dec.clock : null);
    if (pg && !pg.subtitle && !pg.newsflash && !pg.noHeader && !pg.inhibit) pageNumber(this.cells, this.page);
    var list = items(pg, this.cells), i;
    var names = this.dec.top.topics().length > 1 ? BAR_TOP : BAR, wide = Math.floor(40 / names.length);
    for (i = 0; i < names.length; i++) {
      if (names[i] === 'sub' && !subpages(this)) continue;
      list.push({ row: BAR_ROW, col: i * wide, len: wide, page: '', key: '', bar: names[i] });
    }
    if (this.toc) this.toc = tocAt(this, this.toc);
    this.items = list;
    if (samePage && keep) {
      // a new copy of the same page: stay on the same place if it is still there
      for (i = 0; i < list.length; i++) {
        if (keep.bar ? sameBar(list[i].bar, keep.bar) : !list[i].bar && list[i].row === keep.row && list[i].col === keep.col) { this.focus = i; return true; }
      }
    }
    if (!samePage || this.focus >= list.length) this.focus = 0;
    return true;
  };

  // the TOP tables put the overview where the index was
  function sameBar(a, b) { return a === b || (a === 'toc' && b === 'index') || (a === 'index' && b === 'toc'); }

  // The first 8 places of the top row are not broadcast: they are the set's own, and it shows
  // the chosen page number there.
  function pageNumber(cells, no) {
    for (var i = 0; i < 3; i++) { cells.chr[1 + i] = no.charCodeAt(i); cells.att[1 + i] = 2; }
  }

  Viewer.prototype.go = function (no) {
    if (no === this.page) return;
    this.page = no;
    this.sub = -1;
    this.focus = 0;
    this.placed = false;
    this.shown = null; this.seq = -1;
    this.refresh(true);
  };

  function move(v, dir) {
    var list = v.items, cur = list[v.focus], i, d, best = -1, bestD = 1e9;
    if (!cur) return false;
    if (dir === 'left' || dir === 'right') {
      i = v.focus + (dir === 'right' ? 1 : -1);
      if (i < 0 || i >= list.length) return false;
      v.focus = i;
      return true;
    }
    // up, down: the nearest row that has a place, and in it the place closest in column
    var want = dir === 'down' ? 1 : -1, row = -1;
    for (i = v.focus + want; i >= 0 && i < list.length; i += want) {
      if (list[i].row === cur.row) continue;
      if (row < 0) row = list[i].row;
      if (list[i].row !== row) break;
      d = Math.abs((list[i].col + list[i].len / 2) - (cur.col + cur.len / 2));
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) {
      // beyond the first or the last row: around to the other end (the bar is one step
      // above the page's first place)
      if (list.length < 2) return false;
      best = dir === 'down' ? 0 : list.length - 1;
      if (list[best].row === cur.row) return false;
      row = list[best].row; bestD = 1e9;
      for (i = 0; i < list.length; i++) {
        if (list[i].row !== row) continue;
        d = Math.abs((list[i].col + list[i].len / 2) - (cur.col + cur.len / 2));
        if (d < bestD) { bestD = d; best = i; }
      }
    }
    if (list[best].row === BAR_ROW && cur.row !== BAR_ROW) {
      // coming from the page, the bar is entered at "next page"
      for (i = 0; i < list.length; i++) if (list[i].bar === 'next') best = i;
    }
    v.focus = best;
    return true;
  }

  function entryKey(v, key) {
    var e = v.entry, d = e.digits;
    if (key >= '0' && key <= '9' && key.length === 1) {
      var n = +key;
      if (e.pos === 0 && (n < 1 || n > 8)) return false;
      d[e.pos] = n;
      if (e.pos < 2) { e.pos++; return true; }
      key = 'ok';
    }
    if (key === 'up' || key === 'down') {
      var step = key === 'up' ? 1 : -1;
      if (e.pos === 0) d[0] = (d[0] - 1 + step + 8) % 8 + 1;
      else d[e.pos] = (d[e.pos] + step + 10) % 10;
      return true;
    }
    if (key === 'left') { if (e.pos > 0) e.pos--; return true; }
    if (key === 'right') { if (e.pos < 2) e.pos++; return true; }
    if (key === 'back') { v.entry = null; return true; }
    if (key === 'ok') {
      v.entry = null;
      v.go('' + d[0] + d[1] + d[2]);
      return true;
    }
    return false;
  }

  // ---- the overview: the blocks on the left, the groups of the block in focus on the right
  // The tables can change between two refreshes. A key acts on what is on the screen, so key() does
  // not refresh first; it and overview() take a topic that is gone meanwhile for what it is.

  function blocksOf(v) { return v.dec.top.topics().filter(function (t) { return t.block; }); }
  function groupsOf(v, block) {
    var l = v.dec.top.topics(), out = [], i = 0;
    while (i < l.length && l[i].no !== block) i++;
    for (i++; i < l.length && !l[i].block; i++) out.push(l[i]);
    return out;
  }
  function at(list, no) {
    for (var i = 0; i < list.length; i++) if (list[i].no === no) return i;
    return -1;
  }
  // The place in the overview after the tables changed: where it was, if that is still there.
  function tocAt(v, toc) {
    var blocks = blocksOf(v);
    if (!blocks.length) return null;
    if (at(blocks, toc.block) < 0) return { block: blocks[0].no, group: '' };
    return { block: toc.block, group: at(groupsOf(v, toc.block), toc.group) < 0 ? '' : toc.group };
  }

  // It opens at the first block, which is the page 100: OK twice leads there, as "Index" does.
  Viewer.prototype.openToc = function () { this.toc = tocAt(this, { block: '', group: '' }); return !!this.toc; };

  function tocKey(v, key) {
    var toc = v.toc, list = toc.group ? groupsOf(v, toc.block) : blocksOf(v), i;
    if (key === 'up' || key === 'down') {
      if (!list.length) { v.toc = tocAt(v, toc); return true; }
      i = (at(list, toc.group || toc.block) + (key === 'down' ? 1 : -1) + list.length) % list.length;
      v.toc = toc.group ? { block: toc.block, group: list[i].no } : { block: list[i].no, group: '' };
      return true;
    }
    if (key === 'right') {
      if (toc.group || !(list = groupsOf(v, toc.block)).length) return false;
      v.toc = { block: toc.block, group: list[0].no };
      return true;
    }
    if (key === 'left') {
      if (!toc.group) return false;
      v.toc = { block: toc.block, group: '' };
      return true;
    }
    if (key === 'back' || key === 'ok') {
      v.toc = null;
      if (key === 'ok') v.go(toc.group || toc.block);
      return true;
    }
    return false;
  }

  var TOC_TOP = 3, TOC_ROWS = 21, TOC_LEFT = 1, TOC_RIGHT = 21, TOC_LEN = 18;

  // The overview as cells, with the place in focus: { chr, att, focus: { row, col, len, plain } }.
  Viewer.prototype.overview = function () {
    var v = this, toc = this.toc, cells = this.tocCells || (this.tocCells = newCells()), i;
    layout({ rows: [this.dec.header], nat: 1 }, cells, null);
    pageNumber(cells, this.page);
    function put(row, col, text, att) {
      for (var k = 0; k < text.length && col + k < 40; k++) cells.chr[row * 40 + col + k] = text.charCodeAt(k);
      if (att !== undefined) for (k = 0; k < Math.max(text.length, TOC_LEN) && col + k < 40; k++) cells.att[row * 40 + col + k] = att;
    }
    function column(list, chosen, col, colour, marked) {
      var n = list.length, sel = at(list, chosen);
      var from = Math.max(0, Math.min(sel - (TOC_ROWS >> 1), n - TOC_ROWS));      // more than fit: around the chosen one
      for (var r = 0; r < TOC_ROWS && from + r < n; r++) {
        var t = list[from + r], own = from + r === sel;
        put(TOC_TOP + r, col, t.no + ' ' + t.title, own && marked ? 7 | (4 << 3) : colour);
        if (own && !marked) cells.focus = { row: TOC_TOP + r, col: col, len: TOC_LEN, plain: true };
      }
      if (from > 0) put(TOC_TOP - 1, col, '\u2191', 6);
      if (from + TOC_ROWS < n) put(TOC_TOP + TOC_ROWS, col, '\u2193', 6);
    }
    var blocks = blocksOf(this), b = blocks[at(blocks, toc.block)] || { no: toc.block, title: '' };
    cells.focus = null;
    for (i = 40; i < 80; i++) cells.att[i] = 7 | (4 << 3);
    put(1, TOC_LEFT, '\u00DCbersicht');
    put(1, TOC_RIGHT, b.title || b.no);
    column(blocks, toc.block, TOC_LEFT, 7, !!toc.group);
    column(groupsOf(v, toc.block), toc.group, TOC_RIGHT, toc.group ? 7 : 6, false);
    return cells;
  };

  Viewer.prototype.key = function (key) {
    var it, i, subs;
    if (this.entry) return entryKey(this, key);
    if (this.toc && !(key.length === 1 && key >= '1' && key <= '8')) return tocKey(this, key);
    if (key.length === 1 && key >= '1' && key <= '8') {
      this.toc = null;
      this.entry = { digits: [+key, 0, 0], pos: 1 };
      return true;
    }
    switch (key) {
      case 'up': case 'down': case 'left': case 'right':
        if (!move(this, key)) return false;
        this.placed = true;
        return true;
      case 'chup': this.go(this.dec.next(this.page, 1)); return true;
      case 'chdown': this.go(this.dec.next(this.page, -1)); return true;
      case 'red': case 'green': case 'yellow': case 'blue':
        for (i = 0; i < this.items.length; i++) if (this.items[i].key === key) { this.go(this.items[i].page); return true; }
        // no coloured word in row 24 to go by: the links are in this order all the same
        it = this.shown && this.shown.flof ? this.shown.flof[KEY_OF_LINK.indexOf(key)] : null;
        if (it && /^[1-8][0-9][0-9]$/.test(it)) { this.go(it); return true; }
        return false;
      case 'back':
        return 'close';
      case 'ok':
        it = this.items[this.focus];
        if (!it) return false;
        if (it.page) { this.go(it.page); return true; }
        if (/^t?(prev|next)$/.test(it.bar)) {
          // stay on the bar entry, so that OK steps on through the pages
          var dir = /next$/.test(it.bar) ? 1 : -1, topic = it.bar.length > 4 ? this.dec.top.topic(this.page, dir) : null;
          if (it.bar.length > 4 && !topic) return this.refresh();
          this.go(topic ? topic.no : this.dec.next(this.page, dir));
          for (i = 0; i < this.items.length; i++) if (this.items[i].bar === it.bar) this.focus = i;
          this.placed = true;
          return true;
        }
        if (it.bar === 'sub') {
          // step through the subpages in the store; after the last one follow the broadcast again
          subs = this.dec.subs(this.page);
          var cur = this.sub >= 0 ? this.sub : (this.shown ? this.shown.sub : -1);
          i = subs.indexOf(cur);
          this.sub = (this.sub >= 0 && i === subs.length - 1) ? -1 : subs[(i + 1) % subs.length];
          this.refresh(true);
          return true;
        }
        if (it.bar === 'toc') return this.openToc();
        if (it.bar === 'index') {
          var home = this.index();
          if (home === this.page) return false;
          this.go(home);
          return true;
        }
        if (it.bar === 'number') {
          this.entry = { digits: [+this.page[0] || 1, +this.page[1] || 0, +this.page[2] || 0], pos: 0 };
          return true;
        }
        return false;
    }
    return false;
  };

  // The page "Index" leads to: the page's own index link (the sixth of packet X/27) when it names another page, else page 100.
  Viewer.prototype.index = function () {
    var no = this.shown && this.shown.flof ? this.shown.flof[5] : null;
    return no && no !== this.page && /^[1-8][0-9][0-9]$/.test(no) ? no : '100';
  };

  // What the bar shows: the neighbours, the index page, the subpage position and whether it is
  // held; topics: with TOP tables the topics before and after the page, { prev, next }, each
  // { no, title }, else null. `index` has no place in the bar then.
  Viewer.prototype.bar = function () {
    var s = subpages(this), top = this.dec.top, it = this.items[this.focus];
    return {
      prev: this.dec.next(this.page, -1), next: this.dec.next(this.page, 1), index: this.index(),
      sub: s ? s.at + '/' + s.n + (s.more ? '+' : '') : '', held: this.sub >= 0,
      topics: top.topics().length > 1 ? { prev: top.topic(this.page, -1), next: top.topic(this.page, 1) } : null,
      focus: it && it.bar || ''
    };
  };

  FTV.ttx = {
    Decoder: Decoder, Viewer: Viewer, layout: layout, items: items, newCells: newCells, pageNumber: pageNumber,
    A: A, REV: REV, HAM: HAM, HAM_CODES: HAM_CODES, G0: G0, BAR_ROW: BAR_ROW
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.ttx;
})(typeof self !== 'undefined' ? self : this);
