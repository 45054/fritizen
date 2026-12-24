// SPDX-License-Identifier: GPL-3.0-or-later
// FTV.dvbsub: DVB subtitles (ETSI EN 300 743 V1.6.1), from TS packets to pictures. Written from
// the specification; the clause numbers below are its. No DOM, no timers; classic script,
// ES2017, also loadable in Node.
//
//   var dec = new FTV.dvbsub.Decoder({ page, ancillary });   the page ids of the PMT's descriptor
//   dec.onpicture = function (pic) { ... };
//   dec.onlost = function () { ... };      packets are missing, and it is not known what they were to show
//   dec.now = Date.now();            becomes `t` of what is received next
//   dec.pushTs(bytes, pid);          whole TS packets; those of other PIDs are skipped
//   dec.pushPes(bytes, start, end)   one PES packet, when the caller has it already
//   dec.resync();                    the stream starts anew
//   dec.stats                        counters
//
// A picture is what the screen shows from `pts` on, all of it, and is never changed afterwards:
//   { pts (ms, or null), t, timeout (s), width, height (of the display the numbers refer to),
//     regions: [{ x, y, w, h, pix: Uint8Array(w * h), pal: Uint32Array }] }
// `regions` are cut to what is not transparent; none: the screen is empty. A pixel is an index
// into `pal`, whose entries are the four bytes R, G, B, A of an ImageData read as one number of
// a little-endian machine.
//
// Every length comes from a broadcast over a lossy link: each read is checked against the end of
// its segment, memory for regions, the objects they name and the work per display set are limited (MAX_AREA, MAX_REFS, MAX_WORK), and
// nothing here throws. A display set that is damaged is dropped, its time stamp still ends what
// was on the screen, and decoding goes on with the next one that stands for itself (page state
// "acquisition point" or "mode change").
//
// Left out: objects coded as characters (their table is not public) and progressively coded ones
// (zlib), disparity (3D), the alternative CLUT (BT.2020/HDR).
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  var TS = 188;
  var MAX_PES = 65535 + 6;
  var MAX_AREA = 1920 * 1080;        // pixels of all regions of an epoch
  var MAX_REFS = 4096;               // objects that all regions of an epoch name; subtitles have a few
  var MAX_WORK = 8 * 1024 * 1024;    // pixels and codes per display set; a full HD page filled, drawn and handed on needs three quarters
  var TS_WRAP = 1073741824;          // 2^30

  // ---- colours

  function rgba(r, g, b, a) { return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0; }
  function byte(x) { return x < 0 ? 0 : x > 255 ? 255 : Math.round(x); }
  // Y, Cr, Cb of BT.601 with 16..235 / 16..240; t: 0 opaque, 255 transparent. Y = 0: transparent.
  function ycc(y, cr, cb, t) {
    if (y === 0) return 0;
    var l = 1.164384 * (y - 16), u = cb - 128, v = cr - 128;
    return rgba(byte(l + 1.596027 * v), byte(l - 0.391762 * u - 0.812968 * v), byte(l + 2.017232 * u), 255 - t);
  }

  // The default CLUTs (clause 10), [2 bit, 4 bit, 8 bit].
  var DEFAULTS = (function () {
    var c2 = new Uint32Array(4), c4 = new Uint32Array(16), c8 = new Uint32Array(256), i;
    c2.set([0, rgba(255, 255, 255, 255), rgba(0, 0, 0, 255), rgba(128, 128, 128, 255)]);
    for (i = 1; i < 16; i++) {
      var full = i & 8 ? 128 : 255;
      c4[i] = rgba(i & 1 ? full : 0, i & 2 ? full : 0, i & 4 ? full : 0, 255);
    }
    for (i = 1; i < 256; i++) {
      if (i < 8) { c8[i] = rgba(i & 1 ? 255 : 0, i & 2 ? 255 : 0, i & 4 ? 255 : 0, 64); continue; }
      // two bits per colour: b8 b4 (red), b7 b3 (green), b6 b2 (blue); b1 and b5 choose the range
      var unit = i & 128 ? 255 / 6 : 255 / 3, base = (i & 0x88) === 0x80 ? 127.5 : 0;
      c8[i] = rgba(byte(base + unit * ((i & 1 ? 1 : 0) + (i & 16 ? 2 : 0))), byte(base + unit * ((i & 2 ? 1 : 0) + (i & 32 ? 2 : 0))),
        byte(base + unit * ((i & 4 ? 1 : 0) + (i & 64 ? 2 : 0))), (i & 0x88) === 0x08 ? 128 : 255);
    }
    return [c2, c4, c8];
  })();

  // A CLUT family: the three tables, their own once a segment defines an entry.
  function Clut() { this.t = DEFAULTS.slice(); }
  Clut.prototype.set = function (k, id, v) {
    var size = 4 << (k ? k * (k + 1) : 0);           // 4, 16, 256
    if (id >= size) return;
    if (this.t[k] === DEFAULTS[k]) this.t[k] = DEFAULTS[k].slice();
    this.t[k][id] = v;
  };

  // ---- codes of a string with fewer bits than the region has: the map tables' default
  // contents (clauses 10.4 to 10.6); with more bits: the reductions of clause 9
  var ID4 = new Uint8Array(16), ID8 = new Uint8Array(256), M24 = new Uint8Array([0, 7, 8, 15]), M28 = new Uint8Array([0, 0x77, 0x88, 0xff]),
    M48 = new Uint8Array(16), R42 = new Uint8Array(16), R82 = new Uint8Array(256), R84 = new Uint8Array(256);
  (function () {
    for (var i = 0; i < 256; i++) { ID8[i] = i; R84[i] = i >> 4; R82[i] = (i >> 6 & 2) | (i & 0x70 ? 1 : 0); }
    for (i = 0; i < 16; i++) { ID4[i] = i; M48[i] = i * 17; R42[i] = (i >> 2 & 2) | (i & 7 ? 1 : 0); }
  })();
  // by the region's depth (0: 2 bit, 1: 4 bit, 2: 8 bit): the tables for strings of 2, 4 and 8 bits
  var MAPS = [[ID4, R42, R82], [M24, ID4, R84], [M28, M48, ID8]];

  // ---- the decoder

  function Decoder(opts) {
    opts = opts || {};
    this.page = opts.page === undefined ? null : opts.page;      // null: the page of the first composition seen
    this.ancillary = opts.ancillary === undefined ? this.page : opts.ancillary;
    this.onpicture = null;
    this.onlost = null;
    this.now = 0;
    this.stats = { pes: 0, sets: 0, pictures: 0, dropped: 0, objects: 0, unsupported: 0, waited: 0 };
    this.buf = null;                 // the PES under reception, `len` of `need` bytes
    this.need = 0;
    this.len = 0;
    this.cc = -1;
    this.epoch();
    this.wait = true;                // for a display set that stands for itself
    this.set = null;                 // the display set under reception
    this.width = 720; this.height = 576; this.win = null;
    this.work = 0;
  }

  var P = Decoder.prototype;

  // Everything an epoch holds. The regions' memory stays for the next one.
  P.epoch = function () {
    this.old = this.regions || {};
    this.regions = {};
    this.cluts = {};
    this.comp = [];                  // the page composition: [{ id, x, y }]
    this.timeout = 0;
    this.area = 0;
    this.refs = 0;
  };

  P.resync = function () {
    this.need = 0;
    this.cc = -1;
    this.set = null;
    this.wait = true;
  };

  // ---- transport stream

  P.pushTs = function (b, pid) {
    for (var o = 0; o + TS <= b.length; o += TS) {
      if (b[o] !== 0x47 || (((b[o + 1] & 0x1f) << 8) | b[o + 2]) !== pid) continue;
      var b3 = b[o + 3];
      var cc = b3 & 15, p = o + 4, end = o + TS;
      if (!(b3 & 0x10)) {
        // no payload: the filling between subtitles. It repeats the number of the packet before, so it
        // shows a loss long before the next subtitle does; what to do with the next packet, that decides
        if (this.cc >= 0 && cc !== this.cc && this.onlost) this.onlost();
        continue;
      }
      if (b3 & 0x20) p += 1 + b[p];
      if (cc === this.cc) continue;                  // sent twice
      if (this.cc >= 0 && cc !== ((this.cc + 1) & 15)) this.lost();
      this.cc = cc;
      if ((b[o + 1] & 0x80) || (b3 & 0xc0)) { this.lost(); continue; }
      if (b[o + 1] & 0x40) {
        if (this.need) this.lost();                  // the one before was never complete
        if (p + 9 > end || b[p] || b[p + 1] || b[p + 2] !== 1 || b[p + 3] !== 0xbd) continue;
        this.need = 6 + (b[p + 4] << 8 | b[p + 5]);
        this.len = 0;
        if (this.need < 9) { this.need = 0; continue; }
        if (!this.buf) this.buf = new Uint8Array(MAX_PES);
      } else if (!this.need) continue;
      if (p >= end) continue;
      if (end - p > this.need - this.len) end = p + this.need - this.len;
      this.buf.set(b.subarray(p, end), this.len);
      this.len += end - p;
      if (this.len < this.need) continue;
      this.need = 0;
      this.pushPes(this.buf, 0, this.len);
    }
  };

  // Packets are missing: the PES under reception is incomplete, or one went by unseen.
  P.lost = function () {
    var pts = this.need && this.len >= 14 ? ptsOf(this.buf, 0) : undefined;
    this.need = 0;
    if (pts !== undefined && !this.set) this.begin(pts);
    if (this.set) { this.drop(); return; }
    this.wait = true;
    if (this.onlost) this.onlost();
  };

  function ptsOf(b, s) {
    if (!(b[s + 7] & 0x80) || b[s + 8] < 5) return null;
    return ((b[s + 9] >> 1 & 7) * TS_WRAP + ((b[s + 10] << 22) | ((b[s + 11] >> 1) << 15) | (b[s + 12] << 7) | (b[s + 13] >> 1))) / 90;
  }

  // b[s, e): a PES packet of the subtitle stream (clause 6.2).
  P.pushPes = function (b, s, e) {
    if (s === undefined) { s = 0; e = b.length; }
    if (e - s < 14 || b[s] || b[s + 1] || b[s + 2] !== 1 || b[s + 3] !== 0xbd) return;
    var pts = ptsOf(b, s), p = s + 9 + b[s + 8];
    if (p + 2 > e || b[p] !== 0x20 || b[p + 1] !== 0) return;    // not DVB subtitles
    this.stats.pes += 1;
    // a display set may take several PES packets with one time stamp
    if (this.set && this.set.pts !== pts) this.finish();
    if (!this.set) this.begin(pts);
    p += 2;
    while (p < e && b[p] === 0x0f) {
      if (p + 6 > e) { this.drop(); return; }
      var type = b[p + 1], id = b[p + 2] << 8 | b[p + 3], q = p + 6;
      p = q + (b[p + 4] << 8 | b[p + 5]);
      if (p > e || !this.segment(type, id, b, q, p)) { this.drop(); return; }
    }
    if (p < e && b[p] !== 0xff) { this.drop(); return; }         // neither a segment nor the end marker
    if (this.set.end || !this.missing()) this.finish();
  };

  // ---- display sets

  P.begin = function (pts) {
    this.set = { pts: pts, t: this.now, state: -1, wait: this.wait, drawn: {}, dds: null, end: false, empty: false, any: false };
    this.work = MAX_WORK;
  };

  // The set cannot be used. What it was to replace ends all the same.
  P.drop = function () {
    var s = this.set;
    this.set = null;
    this.wait = true;
    this.stats.dropped += 1;
    this.give(s, []);
  };

  // An object that the regions of this set name has not come (yet)?
  P.missing = function () {
    for (var id in this.regions) {
      var r = this.regions[id];
      if (r.set !== this.set) continue;
      for (var i = 0; i < r.objects.length; i++) if (!this.set.drawn[r.objects[i].id]) return true;
    }
    return false;
  };

  P.finish = function () {
    var s = this.set, list = [], i;
    this.set = null;
    if (!s.any) return;
    this.stats.sets += 1;
    if (s.wait) {
      this.stats.waited += 1;
      if (s.empty) this.give(s, []);                 // an empty page needs no knowledge of the regions
      return;
    }
    this.wait = false;
    if (s.dds) { this.width = s.dds.w; this.height = s.dds.h; this.win = s.dds.win; }
    else if (s.state > 0) { this.width = 720; this.height = 576; this.win = null; }
    for (i = 0; i < this.comp.length; i++) {
      var r = this.regions[this.comp[i].id], v = r ? this.view(r, this.comp[i].x, this.comp[i].y) : null;
      if (this.work < 0) { this.set = s; this.drop(); return; }
      if (v) list.push(v);
    }
    this.give(s, list);
  };

  P.give = function (s, regions) {
    this.stats.pictures += 1;
    if (this.onpicture) this.onpicture({ pts: s.pts, t: s.t, timeout: this.timeout, width: this.width, height: this.height, regions: regions });
  };

  // The visible part of a region at x, y of the page: cut to the window and to its pixels that
  // are not transparent; null: nothing to see, or no work left for it.
  P.view = function (r, x, y) {
    var win = this.win, clut = this.cluts[r.clut], pal = (clut ? clut.t : DEFAULTS)[r.depth], pix = r.pix, w = r.w;
    var maxW = win ? win.w : this.width, maxH = win ? win.h : this.height;
    var right = Math.min(w, maxW - x), bottom = Math.min(r.h, maxH - y);
    var x0 = right, x1 = -1, y0 = -1, y1 = -1, i, k, row;
    if (right > 0 && bottom > 0) this.work -= right * bottom;
    if (this.work < 0) return null;
    for (k = 0; k < bottom; k++) {
      row = k * w;
      for (i = 0; i < right && pal[pix[row + i]] < 0x1000000; i++);
      if (i >= right) continue;
      if (i < x0) x0 = i;
      for (i = right - 1; pal[pix[row + i]] < 0x1000000; i--);
      if (i > x1) x1 = i;
      if (y0 < 0) y0 = k;
      y1 = k;
    }
    if (y0 < 0) return null;
    var cw = x1 - x0 + 1, ch = y1 - y0 + 1, out = new Uint8Array(cw * ch);
    for (k = 0; k < ch; k++) { row = (y0 + k) * w + x0; out.set(pix.subarray(row, row + cw), k * cw); }
    return { x: (win ? win.x : 0) + x + x0, y: (win ? win.y : 0) + y + y0, w: cw, h: ch, pix: out, pal: pal.slice() };
  };

  // ---- segments: b[p, e) is the data field. false: damaged

  P.segment = function (type, id, b, p, e) {
    if (type === 0x10 && this.page === null) { this.page = id; if (this.ancillary === null) this.ancillary = id; }
    var own = id === this.page, s = this.set;
    if (!own && id !== this.ancillary) return true;                 // of another service in this stream
    if (type === 0x80) { s.end = true; s.any = true; return true; }
    if (type === 0x14) return !own || this.displayDefinition(b, p, e);
    if (type === 0x10) return !own || this.pageComposition(b, p, e);
    if (type < 0x11 || type > 0x13) {
      if (type === 0x15 || type === 0x16) this.stats.unsupported += 1;
      return true;
    }
    s.any = true;
    if (s.wait) return true;
    if (type === 0x11) return !own || this.regionComposition(b, p, e);
    if (type === 0x12) return this.clutDefinition(b, p, e);
    return this.objectData(b, p, e);
  };

  // clause 7.2.1
  P.displayDefinition = function (b, p, e) {
    if (e - p < 5) return false;
    var w = (b[p + 1] << 8 | b[p + 2]) + 1, h = (b[p + 3] << 8 | b[p + 4]) + 1, win = null;
    if (w > 4096 || h > 4096) return false;
    if (b[p] & 8) {
      if (e - p < 13) return false;
      var x0 = b[p + 5] << 8 | b[p + 6], x1 = b[p + 7] << 8 | b[p + 8], y0 = b[p + 9] << 8 | b[p + 10], y1 = b[p + 11] << 8 | b[p + 12];
      if (x1 >= w || y1 >= h || x0 > x1 || y0 > y1) return false;
      win = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    }
    this.set.dds = { w: w, h: h, win: win };
    return true;
  };

  // clause 7.2.2
  P.pageComposition = function (b, p, e) {
    if (e - p < 2 || (e - p - 2) % 6) return false;
    var s = this.set, state = b[p + 1] >> 2 & 3;
    s.state = state === 3 ? 0 : state;
    s.any = true;
    s.empty = e - p === 2;
    if (s.state) { this.epoch(); s.wait = false; }
    this.timeout = b[p];
    if (s.wait) return true;
    var seen = {};
    this.comp = [];
    for (p += 2; p < e; p += 6) {
      if (seen[b[p]]) continue;                      // a region is on the page once
      seen[b[p]] = true;
      this.comp.push({ id: b[p], x: b[p + 2] << 8 | b[p + 3], y: b[p + 4] << 8 | b[p + 5] });
    }
    return true;
  };

  // clause 7.2.3
  P.regionComposition = function (b, p, e) {
    if (e - p < 10) return false;
    var id = b[p], fill = b[p + 1] & 8, w = b[p + 2] << 8 | b[p + 3], h = b[p + 4] << 8 | b[p + 5], depth = (b[p + 6] >> 2 & 7) - 1;
    if (!w || !h || depth < 0 || depth > 2) return false;
    var r = this.regions[id], code = depth === 2 ? b[p + 8] : depth === 1 ? b[p + 9] >> 4 : b[p + 9] >> 2 & 3;
    if (!r || r.w !== w || r.h !== h || r.depth !== depth) {
      if (r) { this.area -= r.w * r.h; this.refs -= r.objects.length; }
      this.area += w * h;
      if (this.area > MAX_AREA) return false;
      var old = this.old[id];
      r = this.regions[id] = { w: w, h: h, depth: depth, pix: old && old.pix.length === w * h ? old.pix : new Uint8Array(w * h), clut: 0, objects: [], set: null };
      delete this.old[id];
      fill = true;                                   // new to this decoder: the code is its colour (clause 5.1.5)
    }
    r.clut = b[p + 7];
    r.set = this.set;
    if (fill) {
      this.work -= w * h;
      if (this.work < 0) return false;
      r.pix.fill(code);
    }
    this.refs -= r.objects.length;
    r.objects = [];
    for (p += 10; p < e; p += 6) {
      if (p + 6 > e) return false;
      var type = b[p + 2] >> 6;
      if (type === 1 || type === 2) {                // characters: two more bytes, not drawn
        p += 2;
        if (p + 6 > e) return false;
        this.stats.unsupported += 1;
        continue;
      }
      if (++this.refs > MAX_REFS) return false;
      r.objects.push({ id: b[p] << 8 | b[p + 1], x: (b[p + 2] & 15) << 8 | b[p + 3], y: (b[p + 4] & 15) << 8 | b[p + 5] });
    }
    return true;
  };

  // clause 7.2.4
  P.clutDefinition = function (b, p, e) {
    if (e - p < 2) return false;
    var c = this.cluts[b[p]] || (this.cluts[b[p]] = new Clut());
    for (p += 2; p < e;) {
      if (p + 4 > e) return false;
      var id = b[p], f = b[p + 1], v;
      if (f & 1) {
        if (p + 6 > e) return false;
        v = ycc(b[p + 2], b[p + 3], b[p + 4], b[p + 5]);
        p += 6;
      } else {
        // Y 6 bits, Cr 4, Cb 4, T 2: the high bits of each
        v = ycc(b[p + 2] & 0xfc, (b[p + 2] & 3) << 6 | (b[p + 3] & 0xc0) >> 2, (b[p + 3] & 0x3c) << 2, (b[p + 3] & 3) << 6);
        p += 4;
      }
      if (f & 0x80) c.set(0, id, v);
      if (f & 0x40) c.set(1, id, v);
      if (f & 0x20) c.set(2, id, v);
    }
    return true;
  };

  // clause 7.2.5: drawn into every region that names the object
  P.objectData = function (b, p, e) {
    if (e - p < 3) return false;
    var id = b[p] << 8 | b[p + 1], method = b[p + 2] >> 2 & 3, keep = (b[p + 2] & 2) !== 0;
    this.set.drawn[id] = true;
    this.stats.objects += 1;
    if (method !== 0) { this.stats.unsupported += 1; return true; }
    if (e - p < 7) return false;
    var top = b[p + 3] << 8 | b[p + 4], bottom = b[p + 5] << 8 | b[p + 6], t = p + 7, m = t + top;
    if (m + bottom > e) return false;
    for (var k in this.regions) {
      var r = this.regions[k];
      this.work -= r.objects.length;
      if (this.work < 0) return false;
      for (var i = 0; i < r.objects.length; i++) {
        var o = r.objects[i];
        if (o.id !== id) continue;
        var maps = MAPS[r.depth].slice();            // a map table holds for the rest of the object
        if (!this.field(b, t, m, r, o.x, o.y, maps, keep)) return false;
        if (!(bottom ? this.field(b, m, m + bottom, r, o.x, o.y + 1, maps, keep) : this.field(b, t, m, r, o.x, o.y + 1, maps, keep))) return false;
      }
    }
    return true;
  };

  // One field of an object (clause 7.2.5.1): every second line from y0 on. What reaches over the
  // region's edge is cut; codes that end nowhere are damage.
  P.field = function (b, p, e, r, x0, y0, maps, keep) {
    var pix = r.pix, w = r.w, h = r.h, x = x0, y = y0, work = this.work - 16;
    var type, map, n, c, v, i, stop, to, two = 0, bits = 0;
    while (p < e) {
      if (--work < 0) return false;
      type = b[p++];
      if (type === 0xf0) { x = x0; y += 2; continue; }
      if (type === 0) continue;                      // filling
      if (type === 0x20) {
        if (p + 2 > e) return false;
        // (each table is for regions of one depth: in another its codes would have no colour)
        if (r.depth === 1) maps[0] = new Uint8Array([b[p] >> 4, b[p] & 15, b[p + 1] >> 4, b[p + 1] & 15]);
        p += 2;
        continue;
      }
      if (type === 0x21 || type === 0x22) {
        n = type === 0x21 ? 4 : 16;
        if (p + n > e) return false;
        if (r.depth === 2) maps[n >> 3 ? 1 : 0] = b.slice(p, p + n);
        p += n;
        continue;
      }
      if (type < 0x10 || type > 0x12) return false;
      map = maps[type - 0x10];
      bits = p * 8;                                  // 2-bit strings are read by the bit, 4-bit ones by the nibble
      stop = e * 8;
      for (;;) {
        n = 1; c = 0;
        if (type === 0x12) {
          if (p >= e) return false;
          c = b[p++];
          if (c === 0) {
            if (p >= e) return false;
            n = b[p++];
            if (n === 0) break;
            if (n & 128) { if (p >= e) return false; n &= 127; c = b[p++]; }
          }
        } else if (type === 0x11) {
          if (bits + 4 > stop) return false;
          c = nibble(b, bits); bits += 4;
          if (c === 0) {
            if (bits + 4 > stop) return false;
            v = nibble(b, bits); bits += 4;
            if (v === 0) break;
            if (v < 8) n = v + 2;
            else if (v === 12) n = 1;
            else if (v === 13) n = 2;
            else {
              i = v === 15 ? 12 : v === 14 ? 8 : 4;
              if (bits + i > stop) return false;
              if (v < 12) n = (v & 3) + 4;
              else {
                n = nibble(b, bits); bits += 4;
                if (v === 15) { n = n << 4 | nibble(b, bits); bits += 4; n += 25; } else n += 9;
              }
              c = nibble(b, bits); bits += 4;
            }
          }
        } else {
          if (bits + 2 > stop) return false;
          c = b[bits >> 3] >> (6 - (bits & 7)) & 3; bits += 2;
          if (c === 0) {
            if (bits + 2 > stop) return false;
            two = b[bits >> 3] >> (6 - (bits & 7)) & 3; bits += 2;
            if (two & 2) {                           // 1LLLCC: two of the L bits are to come
              if (bits + 4 > stop) return false;
              v = pairs(b, bits, 2); bits += 4;
              n = 3 + ((two & 1) << 2 | v >> 2);
              c = v & 3;
            } else if (two === 0) {
              if (bits + 2 > stop) return false;
              v = b[bits >> 3] >> (6 - (bits & 7)) & 3; bits += 2;
              if (v === 0) break;
              if (v === 1) n = 2;
              else {
                i = v === 2 ? 3 : 5;
                if (bits + i * 2 > stop) return false;
                n = pairs(b, bits, i); bits += i * 2;
                c = n & 3;
                n = (n >> 2) + (v === 2 ? 12 : 29);
              }
            }
          }
        }
        // n pixels of code c
        c = map[c];
        work -= 1;
        if (x < w && y < h && !(keep && c === 1)) {
          to = x + n < w ? x + n : w;
          work -= to - x;
          for (i = y * w + x, v = y * w + to; i < v; i++) pix[i] = c;
        }
        x += n;
        if (work < 0) return false;
      }
      if (type !== 0x12) p = (bits + 7) >> 3;
    }
    this.work = work;
    return true;
  };

  function nibble(b, bits) { return bits & 4 ? b[bits >> 3] & 15 : b[bits >> 3] >> 4; }
  function pairs(b, bits, n) {
    for (var v = 0; n > 0; n--, bits += 2) v = v << 2 | (b[bits >> 3] >> (6 - (bits & 7)) & 3);
    return v;
  }

  // Do two pictures look the same?
  function same(a, b) {
    if (a.width !== b.width || a.height !== b.height || a.regions.length !== b.regions.length) return false;
    for (var i = 0; i < a.regions.length; i++) {
      var p = a.regions[i], q = b.regions[i];
      if (p.x !== q.x || p.y !== q.y || p.w !== q.w || p.h !== q.h || !equal(p.pal, q.pal) || !equal(p.pix, q.pix)) return false;
    }
    return true;
  }
  function equal(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  FTV.dvbsub = { Decoder: Decoder, same: same, DEFAULTS: DEFAULTS };

  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.dvbsub;
})(typeof self !== 'undefined' ? self : this);
