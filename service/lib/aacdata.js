// SPDX-License-Identifier: GPL-3.0-or-later
//
// The data stream elements (DSE) of an AAC-LC frame: where DVB radio puts its
// RDS data (docs/fritzbox.md §8, "Radio text"; service/lib/radiotext.js reads
// it). A frame is a row of syntactic elements without lengths, so a DSE is
// only found by walking over the audio element before it, code by code. Only
// the lengths of the codes matter for that, not their values. A walk is right
// when it meets ID_END less than one byte before the frame's end.
//
// Few frames have a DSE, and a walk costs some thousand steps: mayHaveData()
// looks at the frame's end first and rules out nearly all of the others.
//
// The code lengths are those of ISO/IEC 14496-3; they were derived from
// libavcodec/aactab.c of FFmpeg 7.1 (Copyright (c) 2005-2006 Oded Shimon,
// 2006-2007 Maxim Gavrilov; LGPL-2.1-or-later). PC decoder with the same walk:
// dev/streams/rds.py.
'use strict';

// One entry per codebook: scale factors first, then the spectral books 1-11.
// 'NxL' is a run of N codes of L bits in ascending code order (the codes are
// canonical, so this defines them). The digits give, in the same order, what
// follows the code: the number of sign bits, plus 3 for each escape sequence
// (book 11 only). Books without digits carry the sign in the code.
const BOOKS = [
  ['1x1 1x3 3x4 2x5 4x6 3x7 5x8 4x9 6x10 6x11 6x12 5x13 8x14 4x15 7x16 3x17 7x18 46x19', ''],
  ['1x1 8x5 24x7 24x9 8x10 16x11', ''],
  ['1x3 1x4 7x5 24x6 15x7 19x8 14x9', ''],
  ['1x1 4x4 2x5 6x6 3x7 5x8 15x9 15x10 8x11 9x12 3x13 3x14 5x15 2x16',
    '011112222232343311223232331221224334323244332333223243344233333344442233434443233'],
  ['10x4 6x5 9x7 21x8 8x9 14x10 11x11 2x12',
    '433331202222121144443333333333332222222222221111444444333333333433344422222243333'],
  ['1x1 4x4 4x5 4x7 12x8 12x9 12x10 18x11 10x12 4x13', ''],
  ['9x4 16x6 13x7 8x8 23x9 8x10 4x11', ''],
  ['1x1 2x3 1x4 4x6 5x7 10x8 14x9 15x10 8x11 4x12',
    '0112221122211222222221122212122222222211222222222222112222222222'],
  ['1x3 5x4 7x5 10x6 14x7 15x8 8x9 4x10',
    '2212120112222222221122222222221212222222121222222222221212222112'],
  ['1x1 2x3 1x4 4x6 3x7 8x8 11x9 20x10 31x11 38x12 32x13 14x14 4x15',
    '0112221122211222222221122222221212222222212222222212221222212222112222222222222122212222222222222222' +
    '222212212222222122222222222222212212222122222222222222222222222222222'],
  ['3x4 8x5 14x6 17x7 25x8 31x9 41x10 22x11 8x12',
    '2222112222211222202211222222222222121222222222222121222222222222222222122222122222222222222222121222' +
    '222212222221222222222222222221212122222222222222212122212221222222122'],
  ['2x4 6x5 7x6 16x7 59x8 55x9 95x10 43x11 6x12',
    '0281122222212122222221122222222222222255555251215255552222255225552252555252255222155222212552252522' +
    '2222252212222221222222222222221222222222224222222421222222222222222222222222222222122222222222222222' +
    '21222222222222222222222222222112222222222222222222222222212212122212222211222212212112112']
];
// Scale factor bands (the rates of DVB radio); short windows have the same for all three.
const SWB_LONG = [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 88, 96, 108, 120, 132, 144,
  160, 176, 196, 216, 240, 264, 292, 320, 352, 384, 416, 448, 480, 512, 544, 576, 608,
  640, 672, 704, 736, 768, 800, 832, 864, 896, 928];
const SWB = { 48000: SWB_LONG.concat(1024), 44100: SWB_LONG.concat(1024), 32000: SWB_LONG.concat(960, 992, 1024) };
const SWB_SHORT = [0, 4, 8, 12, 16, 20, 28, 36, 44, 56, 68, 80, 96, 112, 128];

const PEEK = 19;                 // the longest code (scale factors)
const MAX_DATA = 64;             // bytes of a DSE that mayHaveData() looks for (12 is the most seen)
const ID_CPE = 1;
const ID_DSE = 4;
const ID_FIL = 6;
const ID_END = 7;

// A codebook as its runs: run k holds the codes below end[k] (codes left-aligned
// in PEEK bits), of len[k] bits, the first of them the at[k]-th of the book.
// after[i]: the sign bits of code i, esc[i]: its escape sequences.
function book(def, withEscapes) {
  const runs = def[0].split(' ');
  const b = { end: [], len: [], at: [], after: null, esc: null };
  let v = 0;
  let n = 0;
  for (let i = 0; i < runs.length; i++) {
    const p = runs[i].split('x');
    b.at.push(n);
    b.len.push(Number(p[1]));
    n += Number(p[0]);
    v += Number(p[0]) << (PEEK - Number(p[1]));
    b.end.push(v);
  }
  if (v !== 1 << PEEK) throw new Error('codebook is not complete');
  if (def[1]) {
    if (def[1].length !== n) throw new Error('codebook has ' + n + ' codes, ' + def[1].length + ' digits');
    b.after = new Uint8Array(n);
    b.esc = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const d = def[1].charCodeAt(i) - 48;
      b.esc[i] = withEscapes ? Math.floor(d / 3) : 0;      // 4, 5: one, 8: two (never more than 2 signs)
      b.after[i] = d - 3 * b.esc[i];
    }
  }
  return b;
}

let books = null;                // made when the first frame is walked
function tables() {
  if (!books) books = BOOKS.map(function (d, i) { return book(d, i === 11); });
  return books;
}

// n (at most 25) bits at bit position pos; zeros after the buffer's end.
function peek(b, pos, n) {
  const i = pos >> 3;
  const v = (b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3];
  return (v << (pos & 7)) >>> (32 - n);
}

class Bits {
  constructor(b, start, end) { this.b = b; this.start = start * 8; this.pos = start * 8; this.end = end * 8; }
  u(n) { const v = peek(this.b, this.pos, n); this.skip(n); return v; }
  skip(n) { this.pos += n; if (this.pos > this.end) throw new Error('read past the end'); }
}

function icsInfo(r, swb) {
  r.skip(1);
  const seq = r.u(2);
  r.skip(1);
  if (seq !== 2) {
    const sfb = r.u(6);
    if (r.u(1)) throw new Error('prediction');
    if (sfb >= swb.length) throw new Error('max_sfb');
    return { short: false, sfb: sfb, groups: [1] };
  }
  const sfb = r.u(4);
  if (sfb >= SWB_SHORT.length) throw new Error('max_sfb');
  const groups = [1];
  const g = r.u(7);
  for (let i = 6; i >= 0; i--) {
    if ((g >> i) & 1) groups[groups.length - 1] += 1;
    else groups.push(1);
  }
  return { short: true, sfb: sfb, groups: groups };
}

// Reads one code of a book. -> its index in the book.
function code(r, t) {
  const v = peek(r.b, r.pos, PEEK);
  let k = 0;
  let from = 0;
  while (v >= t.end[k]) { from = t.end[k]; k += 1; }
  r.skip(t.len[k]);
  return t.at[k] + ((v - from) >> (PEEK - t.len[k]));
}

// individual_channel_stream
function ics(r, common, swb) {
  const t = tables();
  r.skip(8);                       // global_gain
  const info = common || icsInfo(r, swb);
  const w = info.short ? 3 : 5;
  const full = (1 << w) - 1;
  const sections = [];             // [windows in the group, codebook, first band, last band + 1]
  for (let g = 0; g < info.groups.length; g++) {
    let k = 0;
    while (k < info.sfb) {
      const cb = r.u(4);
      let n = 0;
      let x;
      do { x = r.u(w); n += x; } while (x === full);
      if (cb === 12 || n === 0 || k + n > info.sfb) throw new Error('section');
      sections.push([info.groups[g], cb, k, k + n]);
      k += n;
    }
  }
  let noise = false;
  for (let i = 0; i < sections.length; i++) {              // scale_factor_data
    const s = sections[i];
    if (!s[1]) continue;
    for (let k = s[2]; k < s[3]; k++) {
      if (s[1] === 13 && !noise) { noise = true; r.skip(9); } else code(r, t[0]);
    }
  }
  if (r.u(1)) {                    // pulse_data
    if (info.short) throw new Error('pulse data in short blocks');
    const n = r.u(2);
    r.skip(6 + 9 * (n + 1));
  }
  if (r.u(1)) {                    // tns_data
    for (let i = 0; i < (info.short ? 8 : 1); i++) {
      const n = r.u(info.short ? 1 : 2);
      const res = n ? r.u(1) : 0;
      for (let k = 0; k < n; k++) {
        r.skip(info.short ? 4 : 6);
        const order = r.u(info.short ? 3 : 5);
        if (order) { r.skip(1); r.skip(order * (3 + res - r.u(1))); }
      }
    }
  }
  if (r.u(1)) throw new Error('gain control');
  const bands = info.short ? SWB_SHORT : swb;
  for (let i = 0; i < sections.length; i++) {              // spectral_data
    const s = sections[i];
    if (s[1] === 0 || s[1] > 11) continue;
    const c = t[s[1]];
    const n = (bands[s[3]] - bands[s[2]]) * s[0] / (s[1] < 5 ? 4 : 2);
    for (let k = 0; k < n; k++) {
      const x = code(r, c);
      if (!c.after) continue;
      r.skip(c.after[x]);
      for (let e = c.esc[x]; e > 0; e--) {
        let len = 4;
        while (r.u(1)) len += 1;
        if (len > 12) throw new Error('escape');
        r.skip(len);
      }
    }
  }
}

function dse(r) {
  const align = r.u(1);
  let n = r.u(8);
  if (n === 255) n += r.u(8);
  if (align) r.pos = r.start + ((r.pos - r.start + 7) & ~7);
  const d = Buffer.alloc(n);
  for (let i = 0; i < n; i++) d[i] = r.u(8);
  return d;
}

// The DSEs of the frame b[start, end) (without ADTS header) in their order, as
// an array of Buffers. Throws when the frame is not what it can read: other
// than AAC-LC in single channel and channel pair elements, or damaged.
function readData(b, start, end, rate) {
  const swb = SWB[rate];
  if (!swb) throw new Error('no scale factor bands for ' + rate + ' Hz');
  const r = new Bits(b, start, end);
  const out = [];
  for (;;) {
    const el = r.u(3);
    if (el === ID_END) {
      if (r.end - r.pos >= 8) throw new Error('bytes after ID_END');
      return out;
    }
    const tag = r.u(4);
    if (el === 0 || el === 3) ics(r, null, swb);           // SCE, LFE
    else if (el === ID_CPE) {
      let info = null;
      if (r.u(1)) {
        info = icsInfo(r, swb);
        if (r.u(2) === 1) r.skip(info.sfb * info.groups.length);
      }
      ics(r, info, swb);
      ics(r, info, swb);
    } else if (el === ID_DSE) out.push(dse(r));
    else if (el === ID_FIL) r.skip(8 * (tag === 15 ? 14 + r.u(8) : tag));   // its length is where others have the tag
    else throw new Error('element ' + el);                 // coupling channel, program config
  }
}

// Whether the frame's end can be read as 'DSE, perhaps FIL, ID_END, zero bits
// to the byte': false is certain for a DSE of 1 to MAX_DATA bytes that is not
// byte-aligned (as all in the recordings); true needs readData().
function mayHaveData(b, start, end) {
  const last = end > start ? b[end - 1] : 0;
  if (!last) return false;
  let stop = end * 8 - 3;
  while (!(peek(b, stop + 2, 1))) stop -= 1;
  if (stop < start * 8 || peek(b, stop, 3) !== ID_END) return false;
  if (dseBefore(b, start * 8, stop)) return true;
  for (let n = 0; n < 270; n++) {                          // a fill element of n bytes before ID_END
    const at = stop - 8 * n - (n >= 15 ? 15 : 7);
    if (at < start * 8) return false;
    const v = peek(b, at, 15);
    if ((v >> 12) !== ID_FIL) continue;
    const len = (v >> 8) & 15;
    if ((n < 15 ? len === n : len === 15 && (v & 255) + 14 === n) && dseBefore(b, start * 8, at)) return true;
  }
  return false;
}

function dseBefore(b, from, stop) {
  for (let n = 1; n <= MAX_DATA; n++) {
    const at = stop - 8 * n - 16;
    if (at < from) return false;
    const v = peek(b, at, 16);
    if ((v >> 13) === ID_DSE && (v & 0x1ff) === n) return true;   // any tag, no alignment; count
  }
  return false;
}

module.exports = { readData, mayHaveData, BOOKS };
