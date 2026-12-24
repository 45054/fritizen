// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Helper of test/dvbsub.test.js and test/dvbsubs.test.js (no tests here): DVB subtitles by hand,
// from segments to the TS packets a broadcast has (EN 300 743).

const w16 = (v) => [(v >> 8) & 255, v & 255];
const segment = (type, data, page) => [0x0f, type].concat(w16(page === undefined ? 1 : page), w16(data.length), data);

// Strings of bits, '0000 10 11'; filled up to whole bytes.
function bits(s) {
  s = s.replace(/\s/g, '');
  const out = [];
  for (let i = 0; i < s.length; i += 8) out.push(parseInt(s.slice(i, i + 8).padEnd(8, '0'), 2));
  return out;
}

const STATE = { normal: 0, acquisition: 1, change: 2 };
// regions: [[id, x, y]]
const page = (state, regions, o) => segment(0x10, [o && o.timeout !== undefined ? o.timeout : 5, STATE[state] << 2]
  .concat(...regions.map((r) => [r[0], 0].concat(w16(r[1]), w16(r[2])))), o && o.page);
// o: { depth: 2 | 4 | 8, clut, fill (a colour, or none), objects: [[id, x, y]] }
function region(id, w, h, o) {
  const d = { 2: 1, 4: 2, 8: 3 }[o.depth || 4], fill = o.fill;
  return segment(0x11, [id, fill === undefined ? 0 : 8].concat(w16(w), w16(h), [d << 5 | d << 2, o.clut || 0, fill || 0, (fill & 15) << 4 | (fill & 3) << 2],
    ...(o.objects || []).map((x) => w16(x[0]).concat(w16(x[1]), w16(x[2])))), o.page);
}
// entries: [[id, flags, Y, Cr, Cb, T]], flags 0x80/0x40/0x20: of the 2, 4 and 8-bit table
const clut = (id, entries, pageId) => segment(0x12, [id, 0].concat(...entries.map((e) => [e[0], e[1] | 0x1f].concat(e.slice(2)))), pageId);
// top, bottom: the bytes of the pixel-data sub-blocks; o: { keep (non-modifying colour), page }
const object = (id, top, bottom, o) => segment(0x13, w16(id).concat([o && o.keep ? 2 : 0], w16(top.length), w16((bottom || []).length), top, bottom || []), o && o.page);
const display = (w, h, win) => segment(0x14, [win ? 8 : 0].concat(w16(w - 1), w16(h - 1), win ? [].concat(...win.map(w16)) : []));
const end = () => segment(0x80, []);

function ptsBytes(v) {
  const at = (shift, n) => Math.floor(v / Math.pow(2, shift)) % Math.pow(2, n);
  return [0x21 | (at(30, 3) << 1), at(22, 8), 1 | (at(15, 7) << 1), at(7, 8), 1 | (at(0, 7) << 1)];
}
// Segments -> a PES packet; pts in 90 kHz, none if null.
function pes(segments, pts) {
  const none = pts === null || pts === undefined;
  const data = [0x20, 0].concat(...segments, [0xff]);
  const head = [0x84, none ? 0 : 0x80, none ? 0 : 5].concat(none ? [] : ptsBytes(pts));
  return new Uint8Array([0, 0, 1, 0xbd].concat(w16(head.length + data.length), head, data));
}
// -> TS packets; the last one is filled up by its adaptation field, as a broadcast does.
let cc = 0;
function ts(packet, pid) {
  const out = [];
  for (let o = 0; o < packet.length;) {
    const n = Math.min(184, packet.length - o), pad = 184 - n, p = Buffer.alloc(188, 0xff);
    p.set([0x47, (o ? 0 : 0x40) | (pid >> 8), pid & 255, (pad ? 0x30 : 0x10) | (cc++ & 15)], 0);
    if (pad) p[4] = pad - 1;
    if (pad > 1) p[5] = 0;
    p.set(packet.subarray(o, o + n), 4 + pad);
    out.push(p);
    o += n;
  }
  return Buffer.concat(out);
}

// A packet without payload, as broadcasts fill up with: it has the number of the packet before.
function idle(pid) {
  const p = Buffer.alloc(188, 0xff);
  p.set([0x47, pid >> 8, pid & 255, 0x20 | ((cc - 1) & 15), 183, 0], 0);
  return p;
}

// A whole display set: one region of w x h at x, y, filled with colour 1 of its CLUT (white).
function plain(w, h, x, y, o) {
  o = o || {};
  return [display(1280, 720), page(o.state || 'acquisition', [[0, x, y]], o), region(0, w, h, { depth: 4, clut: 0, fill: o.colour || 1 }), end()];
}
const empty = (state, o) => [page(state || 'normal', [], o), end()];

module.exports = { segment, bits, page, region, clut, object, display, end, pes, ts, idle, plain, empty };
