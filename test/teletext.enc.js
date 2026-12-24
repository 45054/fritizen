// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Helper of test/teletext.test.js, test/teletext.top.test.js, test/engine.teletext.test.js and test/subtitles.test.js (no tests here): an encoder
// for teletext pages, from texts to the TS packets a broadcast has (EN 300 706, EN 300 472).
const assert = require('node:assert');
const ttx = require('../js/teletext/ttx.js');

const PID = 0x123;

const ham = (v) => ttx.HAM_CODES[v & 15];
function parity(c) {
  let b = c & 0x7F, ones = 0;
  for (let i = 0; i < 7; i++) ones += (b >> i) & 1;
  return ones % 2 ? b : b | 0x80;
}
// A row's text: a string whose characters below 0x20 are the spacing attributes.
function chars(s, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(parity(i < s.length ? s.charCodeAt(i) : 0x20));
  return out;
}
function address(mag, y) { return [ham((mag & 7) | ((y & 1) << 3)), ham(y >> 1)]; }

// o: { sub, erase, newsflash, subtitle, noHeader, inhibit, serial, nat, text }
function header(no, o) {
  o = o || {};
  const mag = parseInt(no[0], 10), sub = o.sub || 0, nat = o.nat === undefined ? 1 : o.nat;
  return address(mag, 0).concat([
    ham(parseInt(no[2], 16)), ham(parseInt(no[1], 16)),
    ham(sub & 15), ham(((sub >> 4) & 7) | (o.erase ? 8 : 0)),
    ham((sub >> 8) & 15), ham(((sub >> 12) & 3) | (o.newsflash ? 4 : 0) | (o.subtitle ? 8 : 0)),
    ham((o.noHeader ? 1 : 0) | (o.inhibit ? 8 : 0)),
    ham((o.serial ? 1 : 0) | ((nat & 4) ? 2 : 0) | ((nat & 2) ? 4 : 0) | ((nat & 1) ? 8 : 0)),
  ], chars(o.text === undefined ? no + ' Test    12:00:00' : o.text, 32));
}
function row(no, y, s) { return address(parseInt(no[0], 10), y).concat(chars(s, 40)); }
// Rows of the TOP tables (js/teletext/top.js): digits, each Hamming coded; two titles.
function digits(no, y, s) { return address(parseInt(no[0], 10), y).concat(s.padEnd(40, '0').split('').map((d) => ham(parseInt(d, 16)))); }
function titles(no, y, a, b) {
  const one = (t) => (t ? (t[0] + '00000').split('').map((d) => ham(parseInt(d, 16))).concat(chars(t[1], 12)) : new Array(8).fill(ham(15)).concat(chars('', 12)));
  return address(parseInt(no[0], 10), y).concat(one(a), one(b));
}
// Whole tables. codes: { 100: '4', ... } of the BTT; subs: { 170: 3 } of the MPT; names: { 100: 'Start' }.
function btt(codes, links, o) { return numbers('1F0', codes, o).concat([digits('1F0', 21, links || '1f1000011f200002e0000000e0000000f0000000')]); }
function mpt(subs, o) { return numbers('1F1', subs, o); }
function numbers(no, of, o) {
  const out = [header(no, o)];
  for (let y = 0; y < 20; y++) out.push(digits(no, y + 1, Array.from({ length: 40 }, (_, i) => (of[100 + y * 40 + i] || 0).toString(16)).join('')));
  return out;
}
function ait(names, o, no) {
  const out = [header(no || '1F2', o)], l = Object.entries(names);
  for (let i = 0; i < l.length; i += 2) out.push(titles(no || '1F2', i / 2 + 1, l[i], l[i + 1]));
  return out;
}
// The six links of packet 27 (red, green, yellow, blue, one unused, index), null for none.
function links(no, pages, showRow24) {
  const mag = parseInt(no[0], 10), out = address(mag, 27).concat([ham(0)]);
  for (let i = 0; i < 6; i++) {
    const to = pages[i];
    if (!to) { out.push(ham(15), ham(15), ham(15), ham(7), ham(15), ham(3)); continue; }
    const x = (parseInt(to[0], 10) & 7) ^ (mag & 7);
    out.push(ham(parseInt(to[2], 16)), ham(parseInt(to[1], 16)), ham(15), ham(7 | ((x & 1) << 3)),
      ham(15), ham(3 | ((x >> 1) << 2)));
  }
  out.push(ham(showRow24 ? 8 : 0), 0, 0);
  return out;
}
function service(initial, status) {
  const m = parseInt(initial[0], 10) & 7;
  return address(8, 30).concat([ham(0), ham(parseInt(initial[2], 16)), ham(parseInt(initial[1], 16)),
    ham(15), ham(7 | ((m & 1) << 3)), ham(15), ham(3 | ((m >> 1) << 2))],
  new Array(13).fill(0), chars(status, 20));
}

// Hamming 24/18: 18 bits -> three bytes.
function ham24(d) {
  const bit = new Array(25).fill(0);
  const at = [3, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 17, 18, 19, 20, 21, 22, 23];
  at.forEach((pos, i) => { bit[pos] = (d >> i) & 1; });
  for (const p of [1, 2, 4, 8, 16]) {
    let n = 1;
    for (let pos = 1; pos <= 23; pos++) if (pos !== p && (pos & p)) n ^= bit[pos];
    bit[p] = n;
  }
  let all = 1;
  for (let pos = 1; pos <= 23; pos++) all ^= bit[pos];
  bit[24] = all;
  const out = [0, 0, 0];
  for (let pos = 1; pos <= 24; pos++) out[(pos - 1) >> 3] |= bit[pos] << ((pos - 1) & 7);
  return out;
}
// Packet 26 of a page: up to 13 triplets [address, mode, data]; the rest ends the list.
function enhance(no, designation, triplets) {
  let out = address(parseInt(no[0], 10), 26).concat([ham(designation)]);
  for (let i = 0; i < 13; i++) {
    const t = triplets[i] || [63, 31, 0];
    out = out.concat(ham24(t[0] | (t[1] << 6) | (t[2] << 11)));
  }
  return out;
}

function ptsBytes(v) {
  const at = (shift, n) => Math.floor(v / Math.pow(2, shift)) % Math.pow(2, n);
  return [0x21 | (at(30, 3) << 1), at(22, 8), 1 | (at(15, 7) << 1), at(7, 8), 1 | (at(0, 7) << 1)];
}
// Lines -> PES packets of at most `per` lines -> TS packets of `pid`; pts: the time stamp of
// all of them (90 kHz), none if left out.
let cc = 0;
function ts(lines, per, pid, pts) {
  if (pid === undefined) pid = PID;
  const out = [];
  for (let at = 0; at < lines.length; at += per || 7) {
    const part = lines.slice(at, at + (per || 7));
    let units = part.length;
    while ((units + 1) % 4) units++;                    // stuffing: the PES fills whole TS packets
    const pes = Buffer.alloc((units + 1) * 46, 0xFF);
    pes.set([0, 0, 1, 0xBD, (pes.length - 6) >> 8, (pes.length - 6) & 255, 0x84, pts === undefined ? 0 : 0x80, 36], 0);
    pes[45] = 0x10;
    if (pts !== undefined) pes.set(ptsBytes(pts), 9);
    for (let u = 0; u < units; u++) {
      const o = 46 + u * 46;
      pes[o] = u < part.length ? 0x02 : 0xFF;
      pes[o + 1] = 0x2C;
      if (u >= part.length) continue;
      pes[o + 2] = 0xE7; pes[o + 3] = 0xE4;
      assert.strictEqual(part[u].length, 42);
      for (let k = 0; k < 42; k++) pes[o + 4 + k] = ttx.REV[part[u][k]];
    }
    for (let o = 0; o < pes.length; o += 184) {
      const pkt = Buffer.alloc(188);
      pkt.set([0x47, (o ? 0 : 0x40) | (pid >> 8), pid & 255, 0x10 | (cc++ & 15)], 0);
      pes.copy(pkt, 4, o, o + 184);
      out.push(pkt);
    }
  }
  return Buffer.concat(out);
}
function page(no, rows, o) {
  const out = [header(no, o)];
  Object.keys(rows || {}).forEach((y) => out.push(row(no, +y, rows[y])));
  return out;
}

module.exports = { digits, titles, btt, mpt, ait, PID, ham, parity, chars, address, header, row, links, service, ham24, enhance, ts, page };
