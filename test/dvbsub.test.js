// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// The decoder of DVB subtitles, js/dvbsub/dvbsub.js, on segments made by hand (test/dvbsub.enc.js)
// and on the recordings, whose pictures are compared with what FFmpeg makes of them. The way of
// the pictures to the screen has test/dvbsubs.test.js.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const E = require('./dvbsub.enc.js');
const D = require('../js/dvbsub/dvbsub.js');

const WHITE = 0xffffffff, PID = 0x106;
// -> { d, pics, put(segments, pts) }
function rig(opts) {
  const d = new D.Decoder(opts || { page: 1, ancillary: 1 }), pics = [];
  d.onpicture = (p) => pics.push(p);
  let pts = 0;
  return { d, pics, put: (segments, at) => { d.pushPes(E.pes(segments, at === undefined ? (pts += 9000) : at)); return pics[pics.length - 1]; } };
}
// The codes of a w x h region that one object was drawn into, as rows of numbers. The region has a
// CLUT in which every colour is visible, so that nothing is cropped; fill: its colour before.
function drawn(depth, w, h, top, bottom, o) {
  o = o || {};
  const r = rig(), all = [], size = 1 << depth;
  for (let i = 0; i < size; i++) all.push([i, { 2: 0x80, 4: 0x40, 8: 0x20 }[depth], 100, 128, 128, 0]);
  const pic = r.put([E.page('acquisition', [[0, 0, 0]]), E.clut(3, all), E.region(0, w, h, { depth, clut: 3, fill: o.fill || 0, objects: o.at || [[7, 0, 0]] }),
    E.object(7, top, bottom, o), E.end()]);
  assert.strictEqual(r.d.stats.dropped, o.dropped || 0);
  if (!pic.regions.length) return null;
  const g = pic.regions[0], rows = [];
  assert.deepStrictEqual([g.x, g.y, g.w, g.h], [0, 0, w, h]);
  for (let y = 0; y < h; y++) rows.push(Array.from(g.pix.subarray(y * w, (y + 1) * w)));
  return rows;
}
const runs = (...l) => [].concat(...l.map(([n, c]) => new Array(n).fill(c)));

// ---------------------------------------------------------------- the coding of the pixels

test('2-bit codes: every form of a run', () => {
  const s = E.bits('01 10 11' + '0001' + '00 1 000 10' + '00 1 111 11' + '00 00 01' + '00 00 10 0000 01' + '00 00 10 1111 10' + '00 00 11 00000000 11' + '00 00 11 00000001 01' + '00 00 00');
  const want = runs([1, 1], [1, 2], [1, 3], [1, 0], [3, 2], [10, 3], [2, 0], [12, 1], [27, 2], [29, 3], [30, 1]);
  assert.deepStrictEqual(drawn(2, want.length, 2, [0x10, ...s])[0], want);
  // the longest: 284
  assert.deepStrictEqual(drawn(2, 284, 2, [0x10, ...E.bits('000011 11111111 10 000000')])[0], runs([284, 2]));
});

test('4-bit codes: every form of a run', () => {
  const s = E.bits('0001 1111' + '0000 1100' + '0000 1101' + '0000 0001' + '0000 0111' + '0000 1000 0101' + '0000 1011 0110' + '0000 1110 0000 0111' + '0000 1110 1111 1000' +
    '0000 1111 00000000 1001' + '0000 1111 00000001 1010' + '0000 0000');
  const want = runs([1, 1], [1, 15], [1, 0], [2, 0], [3, 0], [9, 0], [4, 5], [7, 6], [9, 7], [24, 8], [25, 9], [26, 10]);
  assert.deepStrictEqual(drawn(4, want.length, 2, [0x11, ...s])[0], want);
  assert.deepStrictEqual(drawn(4, 280, 2, [0x11, ...E.bits('0000 1111 11111111 0011 00000000')])[0], runs([280, 3]));
});

test('8-bit codes: every form of a run', () => {
  const s = [0x12, 1, 255, 0, 1, 0, 127, 0, 0x83, 200, 0, 0xff, 201, 0, 0];
  const want = runs([1, 1], [1, 255], [1, 0], [127, 0], [3, 200], [127, 201]);
  assert.deepStrictEqual(drawn(8, want.length, 2, s)[0], want);
});

test('lines: the two fields by turns, 0xf0 ends a line, no bottom field repeats the top one, several strings in a line', () => {
  const line = (c) => [0x11, ...E.bits('0000 1000 ' + c.toString(2).padStart(4, '0') + ' 0000 0000'), 0xf0];
  assert.deepStrictEqual(drawn(4, 4, 4, line(1).concat(line(2)), line(3).concat(line(4))), [runs([4, 1]), runs([4, 3]), runs([4, 2]), runs([4, 4])]);
  assert.deepStrictEqual(drawn(4, 4, 4, line(1).concat(line(2))), [runs([4, 1]), runs([4, 1]), runs([4, 2]), runs([4, 2])]);
  // filling between the strings is skipped, a second string goes on where the first ended
  assert.deepStrictEqual(drawn(4, 8, 2, line(1).slice(0, -1).concat([0, 0], line(2)))[0], runs([4, 1], [4, 2]));
});

test('an object is cut at the edges of its region and drawn at every place that names it', () => {
  const row = [0x11, ...E.bits('0000 1000 0001 0000 0000')];
  assert.deepStrictEqual(drawn(4, 10, 3, row, null, { at: [[7, 1, 0], [7, 8, 1], [7, 50, 0], [7, 0, 90]], fill: 2 }),
    [runs([1, 2], [4, 1], [5, 2]), runs([1, 2], [4, 1], [3, 2], [2, 1]), runs([8, 2], [2, 1])]);
});

test('map tables: the default ones, those of the broadcaster until the object ends, and one that is not for this region', () => {
  const two = [0x10, ...E.bits('01 10 11 000100 0000')], four = [0x11, ...E.bits('0001 1001 0000 0000')];
  assert.deepStrictEqual(drawn(4, 4, 2, two)[0], [7, 8, 15, 0]);
  assert.deepStrictEqual(drawn(8, 4, 2, two)[0], [0x77, 0x88, 0xff, 0]);
  assert.deepStrictEqual(drawn(8, 2, 2, four)[0], [0x11, 0x99]);
  const t24 = [0x20, 0x12, 0x34], t28 = [0x21, 10, 20, 30, 40], t48 = [0x22].concat(Array.from({ length: 16 }, (_, i) => 100 + i));
  assert.deepStrictEqual(drawn(4, 4, 4, t24.concat(two), two), [[2, 3, 4, 1], [2, 3, 4, 1], [0, 0, 0, 0], [0, 0, 0, 0]], 'both fields');
  assert.deepStrictEqual(drawn(8, 4, 2, t28.concat(two))[0], [20, 30, 40, 10]);
  assert.deepStrictEqual(drawn(8, 2, 2, t48.concat(four))[0], [101, 109]);
  assert.deepStrictEqual(drawn(4, 4, 2, t28.concat(t48, two))[0], [7, 8, 15, 0], 'no colour outside the 16');
  assert.deepStrictEqual(drawn(2, 4, 2, t24.concat(two))[0], [1, 2, 3, 0]);
});

test('strings with more bits than the region: the reductions of clause 9', () => {
  assert.deepStrictEqual(drawn(4, 3, 2, [0x12, 0x1f, 0x80, 0xff, 0, 0])[0], [1, 8, 15]);
  assert.deepStrictEqual(drawn(2, 4, 2, [0x11, ...E.bits('0001 1000 1111 0111 0000 0000')])[0], [1, 2, 3, 1]);
  assert.deepStrictEqual(drawn(2, 3, 2, [0x12, 0x10, 0x80, 0xff, 0, 0])[0], [1, 2, 3]);
});

test('the non-modifying colour leaves the pixels as they are', () => {
  const s = [0x11, ...E.bits('0010 0001 0001 0011 0000 0000')];
  assert.deepStrictEqual(drawn(4, 4, 2, s, null, { keep: true, fill: 9 })[0], [2, 9, 9, 3]);
  assert.deepStrictEqual(drawn(4, 4, 2, s, null, { fill: 9 })[0], [2, 1, 1, 3]);
});

// ---------------------------------------------------------------- colours

const rgba = (v) => [v & 255, v >>> 8 & 255, v >>> 16 & 255, v >>> 24];

test('colours: full and reduced range, transparency, Y = 0; an entry goes into the tables its flags name', () => {
  const r = rig();
  const set = (entries) => r.put([E.page('acquisition', [[0, 0, 0]]), E.clut(0, entries), E.region(0, 8, 2, { depth: 4, fill: 2 }), E.end()]);
  const colour = (...e) => { const p = set([[2, ...e]]); return p.regions.length ? rgba(p.regions[0].pal[2]) : null; };
  assert.deepStrictEqual(colour(0x41, 235, 128, 128, 0), [255, 255, 255, 255]);
  assert.deepStrictEqual(colour(0x41, 16, 128, 128, 55), [0, 0, 0, 200]);
  assert.deepStrictEqual(colour(0x41, 81, 240, 90, 0), [254, 0, 0, 255], 'red, BT.601');
  assert.deepStrictEqual(colour(0x41, 41, 110, 240, 0), [0, 0, 255, 255], 'blue');
  assert.strictEqual(colour(0x41, 0, 128, 128, 0), null, 'nothing to see');
  assert.strictEqual(colour(0x41, 235, 128, 128, 255), null);
  assert.deepStrictEqual(colour(0x21, 81, 240, 90, 0), [0, 255, 0, 255], 'another table: the default green stays');
  // reduced: Y 6 bits, Cr 4, Cb 4, T 2: 100000 1000 1000 01
  const p = r.put([E.page('acquisition', [[0, 0, 0]]), E.segment(0x12, [0, 0, 2, 0x40, ...E.bits('100000 1000 1000 01')]), E.region(0, 8, 2, { depth: 4, fill: 2 }), E.end()]);
  assert.deepStrictEqual(rgba(p.regions[0].pal[2]), [130, 130, 130, 191]);
});

test('the default colour tables', () => {
  assert.deepStrictEqual(Array.from(D.DEFAULTS[0], rgba), [[0, 0, 0, 0], [255, 255, 255, 255], [0, 0, 0, 255], [128, 128, 128, 255]]);
  assert.deepStrictEqual([0, 1, 2, 4, 7, 8, 9, 15].map((i) => rgba(D.DEFAULTS[1][i])),
    [[0, 0, 0, 0], [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 255, 255], [0, 0, 0, 255], [128, 0, 0, 255], [128, 128, 128, 255]]);
  const c = D.DEFAULTS[2];
  assert.deepStrictEqual([0, 1, 7, 0x11, 0x77, 0x7f, 0x88, 0xff].map((i) => rgba(c[i])[3]), [0, 64, 64, 255, 255, 128, 255, 255]);
  assert.deepStrictEqual([rgba(c[0x11]), rgba(c[0x77]), rgba(c[0x80])], [[255, 0, 0, 255], [255, 255, 255, 255], [128, 128, 128, 255]]);
});

test('a CLUT changed by a later set changes the picture, and not the one handed on before', () => {
  const r = rig();
  const a = r.put(E.plain(10, 4, 100, 600));
  const before = a.regions[0].pal[1];
  const b = r.put([E.page('normal', [[0, 100, 600]]), E.clut(0, [[1, 0x40, 235, 128, 128, 0]]), E.end()]);
  assert.deepStrictEqual([a.regions[0].pal[1], b.regions[0].pal[1] === WHITE, before !== WHITE], [before, true, true]);
  r.put([E.page('normal', [[0, 100, 600]]), E.clut(0, [[1, 0x40, 81, 240, 90, 0]]), E.end()]);
  assert.strictEqual(b.regions[0].pal[1], WHITE);
});

// ---------------------------------------------------------------- pages, regions, the display

test('a picture has its place on the display, its time stamp and its time-out, and is cut to what is visible', () => {
  const r = rig();
  r.d.now = 4711;
  const line = [0x11, ...E.bits('0000 1000 0001 0000 0000')];
  const p = r.put([E.display(1920, 1080), E.page('change', [[4, 300, 900]], { timeout: 7 }), E.region(4, 200, 40, { depth: 4, fill: 0, objects: [[1, 20, 10]] }), E.object(1, line), E.end()], 8589934591);
  assert.deepStrictEqual([p.t, p.timeout, p.width, p.height, p.regions.length], [4711, 7, 1920, 1080, 1]);
  assert.ok(Math.abs(p.pts - 8589934591 / 90) < 0.001);
  const g = p.regions[0];
  assert.deepStrictEqual([g.x, g.y, g.w, g.h, g.pix.length], [320, 910, 4, 2, 8]);
  assert.strictEqual(r.put(E.plain(4, 4, 0, 0), null).pts, null);
});

test('the display definition: a window moves and cuts; without one the display has 720 x 576; it holds through normal pages', () => {
  const r = rig();
  const reg = E.region(0, 100, 20, { depth: 4, fill: 1 });
  const at = (p) => [p.width, p.height].concat(p.regions.map((g) => [g.x, g.y, g.w, g.h]));
  assert.deepStrictEqual(at(r.put([E.display(1280, 720, [200, 259, 500, 509]), E.page('acquisition', [[0, 10, 4]]), reg, E.end()])), [1280, 720, [210, 504, 50, 6]]);
  assert.deepStrictEqual(at(r.put([E.page('normal', [[0, 0, 0]]), reg, E.end()])), [1280, 720, [200, 500, 60, 10]]);
  assert.deepStrictEqual(at(r.put([E.page('acquisition', [[0, 700, 570]]), reg, E.end()])), [720, 576, [700, 570, 20, 6]]);
  assert.strictEqual(r.put([E.page('acquisition', [[0, 720, 0]]), reg, E.end()]).regions.length, 0, 'outside');
});

test('page states: nothing before an acquisition point; a normal page changes what is there; a region off the page keeps its pixels', () => {
  const r = rig();
  const reg = (fill) => E.region(0, 10, 4, { depth: 4, fill });
  assert.strictEqual(r.put([E.page('normal', [[0, 0, 0]]), reg(1), E.end()]), undefined);
  assert.strictEqual(r.d.stats.waited, 1);
  assert.strictEqual(r.put(E.empty('normal')).regions.length, 0, 'an empty page ends what is there all the same');
  assert.strictEqual(r.put(E.plain(10, 4, 5, 5)).regions.length, 1);
  assert.strictEqual(r.put([E.page('normal', []), E.end()]).regions.length, 0);
  assert.deepStrictEqual([r.put([E.page('normal', [[0, 50, 60]]), E.end()]).regions[0]].map((g) => [g.x, g.y, g.w, g.h, g.pix[0]]), [[50, 60, 10, 4, 1]]);
  assert.strictEqual(r.put([E.page('normal', [[0, 50, 60]]), reg(3), E.end()]).regions[0].pix[0], 3);
  // the next epoch knows nothing of it
  assert.strictEqual(r.put([E.page('change', [[0, 50, 60]]), E.end()]).regions.length, 0);
});

test('a region takes no fill colour of its own without the flag; a new one is filled in any case', () => {
  const r = rig();
  const noFlag = E.region(0, 10, 4, { depth: 4, objects: [[1, 0, 0]] });
  const row = (c) => E.object(1, [0x11, ...E.bits('000' + c + ' 0000 0000')]);
  r.put([E.page('acquisition', [[0, 0, 0]]), E.region(0, 10, 4, { depth: 4, fill: 2 }), E.end()]);
  const p = r.put([E.page('normal', [[0, 0, 0]]), noFlag, row(1), E.end()]);
  assert.deepStrictEqual(Array.from(p.regions[0].pix.subarray(0, 4)), [1, 2, 2, 2]);
  // the memory of the last epoch is used again and holds nothing of it
  const q = r.put([E.page('acquisition', [[0, 0, 0]]), noFlag, row(1), E.end()]);
  assert.deepStrictEqual(q.regions.map((g) => [g.w, g.h]), [[1, 2]]);
});

test('several regions, several depths, a region named twice', () => {
  const p = rig().put([E.page('acquisition', [[1, 0, 0], [2, 0, 100], [3, 0, 200], [1, 300, 300], [9, 0, 0]]), E.region(1, 10, 2, { depth: 2, fill: 1 }), E.region(2, 10, 2, { depth: 4, fill: 1 }), E.region(3, 10, 2, { depth: 8, fill: 0x77 }), E.end()]);
  assert.deepStrictEqual(p.regions.map((g) => [g.y, g.pal.length, rgba(g.pal[g.pix[0]])]), [[0, 4, [255, 255, 255, 255]], [100, 16, [255, 0, 0, 255]], [200, 256, [255, 255, 255, 255]]]);
});

test('a display set in several PES packets with one time stamp; one without the end segment ends with its PES, or with the next one', () => {
  const line = [0x11, ...E.bits('0000 1000 0001 0000 0000')];
  const reg = E.region(0, 20, 4, { depth: 4, objects: [[1, 0, 0]] });
  const r = rig();
  r.put([E.page('acquisition', [[0, 0, 0]]), reg], 90000);
  assert.strictEqual(r.pics.length, 0, 'its object is to come');
  r.put([E.object(1, line)], 90000);
  assert.deepStrictEqual([r.pics.length, r.pics[0].regions[0].w], [1, 4]);
  r.put([E.page('acquisition', [[0, 0, 0]]), reg], 180000);
  r.put(E.empty('normal'), 270000);
  assert.deepStrictEqual(r.pics.map((p) => [Math.round(p.pts), p.regions.length]), [[1000, 1], [2000, 0], [3000, 0]], 'the object never came: drawn without it');
});

test('the service: its page and the ancillary page, nothing of others; without page ids the first page seen', () => {
  const set = (page, y, anc) => [E.page('acquisition', [[0, 0, y]], { page }), E.clut(0, [[1, 0x40, 235, 128, 128, 0]], anc || page), E.region(0, 8, 2, { depth: 4, fill: 1, page }), E.segment(0x80, [], page)];
  const r = rig({ page: 2, ancillary: 9 });
  r.put(set(1, 10)); r.put([E.segment(0xff, [1, 2, 3])]);
  assert.strictEqual(r.pics.length, 0);
  assert.deepStrictEqual(r.put(set(2, 20, 9)).regions.map((g) => [g.y, g.pal[1] === WHITE]), [[20, true]]);
  assert.strictEqual(r.put(set(2, 20, 5)).regions[0].pal[1] === WHITE, false);
  const any = rig({});
  any.put(set(7, 30)); any.put(set(8, 40));
  assert.deepStrictEqual(any.pics.map((p) => p.regions[0].y), [30]);
});

test('not drawn, and no damage: characters, the progressive coding, disparity, the other CLUT, unknown and stuffing segments', () => {
  const r = rig();
  const p = r.put([E.page('acquisition', [[0, 0, 0]]), E.segment(0x11, [0, 8, 0, 8, 0, 2, 2 << 5 | 2 << 2, 0, 0, 0x10, 0, 5, 0x40, 0, 0, 0, 3, 4, 0, 6, 0, 0, 0, 0]),
    E.segment(0x13, [0, 5, 4, 2, 0, 65, 0, 66]), E.segment(0x13, [0, 6, 8, 0, 1, 0, 1, 0, 0]), E.segment(0x15, [1, 2]), E.segment(0x16, [1]), E.segment(0x42, [1]), E.segment(0xff, [0, 0]), E.end()]);
  assert.deepStrictEqual([p.regions.length, p.regions[0].w, r.d.stats.dropped, r.d.stats.unsupported], [1, 8, 0, 5]);
  r.put([E.segment(0xff, new Array(50).fill(0))]);         // only stuffing, as TV5MONDE sends
  assert.deepStrictEqual([r.pics.length, r.d.stats.dropped], [1, 0]);
  assert.strictEqual(r.put([E.page('normal', [[0, 0, 0]]), E.end()]).regions.length, 1, 'and decoding goes on');
});

// ---------------------------------------------------------------- damage

test('a damaged set is dropped, ends what was shown, and the next acquisition point picks up', () => {
  const reg = E.region(0, 20, 4, { depth: 4, fill: 1, objects: [[1, 0, 0]] }), page = E.page('normal', [[0, 0, 0]]);
  const bad = {
    'a segment longer than the PES': [page, [0x0f, 0x11, 0, 1, 0x7f, 0xff, 1, 2]],
    'a page of half a region': [E.segment(0x10, [5, 0, 1, 0, 0])],
    'no page': [E.segment(0x10, [5])],
    'a short region': [page, E.segment(0x11, [0, 8, 0, 8])],
    'a region of no size': [page, E.region(0, 0, 4, { depth: 4 })],
    'a depth that is none': [page, E.segment(0x11, [0, 8, 0, 8, 0, 2, 0, 0, 0, 0])],
    'half an object in a region': [page, reg.slice(0, 5).concat([reg[5] + 3], reg.slice(6), [1, 2, 3])],
    'a short CLUT': [page, E.segment(0x12, [0, 0, 1, 0x41, 1, 2])],
    'a short object': [page, reg, E.segment(0x13, [0, 1, 0, 0])],
    'fields longer than the segment': [page, reg, E.segment(0x13, [0, 1, 0, 0, 90, 0, 90, 0x11])],
    'a string that does not end': [page, reg, E.object(1, [0x11, 0x11, 0x11])],
    '2-bit': [page, reg, E.object(1, [0x10, 0x55])], '8-bit': [page, reg, E.object(1, [0x12, 5, 0])],
    'an unknown kind of string': [page, reg, E.object(1, [0x33, 0])],
    'a short map table': [page, reg, E.object(1, [0x22, 1, 2])],
    'a display of no known size': [E.display(5000, 720), page],
    'a window outside the display': [E.display(1280, 720, [0, 1280, 0, 100]), page],
    'something else than a segment': [page, [0x33, 0x44]]
  };
  for (const why of Object.keys(bad)) {
    const r = rig();
    r.put(E.plain(20, 4, 5, 5));
    const p = r.put(bad[why].concat([E.end()]));
    assert.deepStrictEqual([r.d.stats.dropped, r.pics.length, p.regions.length, Math.round(p.pts)], [1, 2, 0, 200], why);
    assert.strictEqual(r.put([page, reg, E.end()]), p, why + ': waits');
    assert.strictEqual(r.put(E.plain(20, 4, 5, 5)).regions.length, 1, why + ': and back');
  }
});

test('memory and work of one set are limited', () => {
  const r = rig(), big = (id) => E.region(id, 1920, 1080, { depth: 8, fill: 1 });
  assert.strictEqual(r.put([E.display(1920, 1080), E.page('acquisition', [[0, 0, 0]]), big(0), E.end()]).regions[0].pix.length, 1920 * 1080);
  assert.strictEqual(r.put([E.page('acquisition', [[0, 0, 0], [1, 0, 0]]), big(0), big(1), E.end()]).regions.length, 0);
  r.put([E.page('acquisition', [[0, 0, 0]]), ...new Array(5).fill(big(0)), E.end()]);
  assert.strictEqual(r.d.stats.dropped, 2);
  // one object, drawn 5000 times over
  const at = new Array(5000).fill([1, 0, 0]), row = [0x12].concat(...new Array(200).fill([0, 0xff, 1]), [0, 0, 0xf0]);
  const t0 = process.hrtime.bigint();
  r.put([E.page('acquisition', [[0, 0, 0]]), E.region(0, 1920, 100, { depth: 8, objects: at }), E.object(1, [].concat(...new Array(40).fill(row))), E.end()]);
  assert.strictEqual(r.d.stats.dropped, 3);
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 2000);
});

test('the objects that regions name are limited over the regions and sets of an epoch', () => {
  const names = (n) => new Array(n).fill([1, 0, 0]), region = (id, n, w) => E.region(id, w || 8, 8, { objects: names(n) });
  const kept = (d) => Object.values(d.regions).concat(Object.values(d.old)).reduce((n, g) => n + g.objects.length, 0);
  const r = rig();
  for (let i = 0; i < 256; i++) r.put((i ? [] : [E.page('acquisition', [[0, 0, 0]])]).concat([region(i, 1000)]), 9000);
  assert.deepStrictEqual([r.d.stats.dropped > 0, kept(r.d) <= 4096], [true, true], String(kept(r.d)));
  // the same region named anew, also in another size, counts once
  const q = rig();
  q.put([E.page('acquisition', [[0, 0, 0]]), region(0, 3000), E.object(1, []), E.end()]);
  for (let i = 0; i < 5; i++) q.put([E.page('normal', [[0, 0, 0]]), region(0, 3000, 8 + i % 2), E.object(1, []), E.end()]);
  assert.strictEqual(q.d.stats.dropped, 0);
  q.put([E.page('normal', [[0, 0, 0]]), region(1, 1097), E.object(1, []), E.end()]);
  assert.strictEqual(q.d.stats.dropped, 1);
  assert.strictEqual(q.put(E.plain(8, 8, 0, 0)).regions.length, 1, 'and back');
});

test('the search for what is visible counts as work', () => {
  const r = rig(), big = (n) => [E.display(1920, 1080), E.page('acquisition', [[0, 0, 0]]), ...new Array(n).fill(E.region(0, 1920, 1080, { depth: 8, fill: 1 })), E.end()];
  assert.strictEqual(r.put(big(3), 90000).regions.length, 1);
  assert.deepStrictEqual([r.put(big(4), 180000).regions.length, r.d.stats.dropped, r.d.wait], [0, 1, true], 'filled four times over there is none left for it');
  assert.strictEqual(r.put(E.plain(8, 8, 0, 0)).regions.length, 1);
});

test('random damage: nothing is thrown, pictures stay inside the display, and a good set comes through afterwards', () => {
  let seed = 12345;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  const line = [0x11, ...E.bits('0000 1111 00000111 0001 0000 1100 0000 0000'), 0xf0, 0x10, ...E.bits('0110 000010 0101 01 000000'), 0xf0, 0x12, 0, 0x88, 3, 0, 0];
  const good = E.pes([E.display(1280, 720), E.page('acquisition', [[0, 100, 500], [1, 100, 600]]), E.clut(1, [[1, 0x40, 200, 100, 150, 20]]), E.region(0, 300, 40, { depth: 4, clut: 1, fill: 0, objects: [[1, 0, 0]] }),
    E.region(1, 300, 40, { depth: 8, fill: 0, objects: [[1, 5, 5]] }), E.object(1, line, line), E.end()], 90000);
  const d = new D.Decoder({ page: 1, ancillary: 1 });
  let n = 0;
  d.onpicture = (p) => {
    n += 1;
    for (const g of p.regions) {
      assert.ok(g.w > 0 && g.h > 0 && g.x + g.w <= p.width && g.y + g.h <= p.height && g.pix.length === g.w * g.h);
      for (const c of g.pix) assert.ok(c < g.pal.length);
    }
  };
  for (let i = 0; i < 6000; i++) {
    const b = good.slice(0, rnd(4) ? good.length : rnd(good.length));
    for (let k = rnd(6); k >= 0; k--) if (b.length > 14) b[14 + rnd(b.length - 14)] = rnd(256);
    if (rnd(2)) d.pushPes(b); else {
      const t = E.ts(b, PID);
      if (!rnd(3)) t[rnd(t.length)] = rnd(256);
      d.pushTs(t, PID);
    }
  }
  assert.ok(n > 3000 && d.stats.dropped > 500, JSON.stringify(d.stats));
  d.resync();
  let last = null;
  d.onpicture = (p) => { last = p; };
  d.pushPes(good);
  assert.strictEqual(last.regions.length, 2);
  for (const junk of [new Uint8Array(0), new Uint8Array(13), new Uint8Array(5000), new Uint8Array(188 * 3).fill(0x47)]) { d.pushPes(junk); d.pushTs(junk, PID); }
});

// ---------------------------------------------------------------- transport stream

const cat = (...l) => new Uint8Array(Buffer.concat(l));

test('packets: other PIDs, packets without payload, and packets sent twice do not matter', () => {
  const r = rig(), a = E.ts(E.pes([E.segment(0xff, new Array(400).fill(0)), ...E.plain(10, 4, 0, 0)], 90000), PID);
  assert.ok(a.length >= 3 * 188);
  const other = Buffer.from(a.subarray(0, 188)), idle = Buffer.alloc(188, 0xff);
  other[2] = 0x77;
  idle.set([0x47, PID >> 8, PID & 255, 0x20 | (a[3] & 15), 183, 0]);
  r.d.pushTs(cat(a.subarray(0, 188), other, idle, a.subarray(0, 188), a.subarray(188, 376), a.subarray(188, 376), a.subarray(376)), PID);
  assert.deepStrictEqual([r.pics.length, r.d.stats.dropped, r.pics[0].regions.length], [1, 0, 1]);
});

test('a lost packet: the set it belonged to is dropped at its time, and one that was missed altogether is waited out', () => {
  const r = rig(), long = (pts) => E.ts(E.pes([E.segment(0xff, new Array(500).fill(0)), ...E.plain(10, 4, 0, 0)], pts), PID);
  const a = long(90000), b = long(180000), c = long(270000), gone = E.ts(E.pes(E.empty(), 300000), PID);
  const n = E.ts(E.pes([E.page('normal', [[0, 0, 0]]), E.end()], 360000), PID);
  r.d.pushTs(cat(a, b.subarray(0, 188), b.subarray(376)), PID);
  assert.deepStrictEqual(r.pics.map((p) => [Math.round(p.pts), p.regions.length]), [[1000, 1], [2000, 0]]);
  r.d.pushTs(cat(c), PID);
  assert.strictEqual(r.pics.length, 3);
  assert.ok(gone.length);
  r.d.pushTs(cat(n), PID);
  assert.deepStrictEqual([r.pics.length, r.d.stats.waited], [3, 1]);
});

test('a loss that leaves nothing to end is told, at the next packet without payload already', () => {
  const r = rig();
  let lost = 0;
  r.d.onlost = () => { lost += 1; };
  const a = E.ts(E.pes(E.plain(10, 4, 0, 0), 90000), PID), i = E.idle(PID), gone = E.ts(E.pes(E.empty(), 180000), PID), after = E.idle(PID);
  assert.strictEqual(gone.length, 188);
  r.d.pushTs(cat(i, a, i, i), PID);
  assert.strictEqual(lost, 0);
  r.d.pushTs(cat(after), PID);
  assert.deepStrictEqual([lost, r.pics.length], [1, 1]);
  r.d.pushTs(cat(E.ts(E.pes([E.page('normal', [[0, 0, 0]]), E.end()], 270000), PID)), PID);
  assert.deepStrictEqual([lost, r.pics.length, r.d.stats.waited], [2, 1, 1], 'the next set does not stand for itself: awaited, as after any loss');
  // the packets of a set under reception: that set ends the picture by itself
  const b = E.ts(E.pes([E.segment(0xff, new Array(500).fill(0)), ...E.plain(10, 4, 0, 0)], 360000), PID);
  r.d.pushTs(cat(b.subarray(0, 188), b.subarray(376)), PID);
  assert.deepStrictEqual([lost, r.pics.length, r.pics[1].regions.length], [2, 2, 0]);
});

test('same: two pictures are equal when they look the same', () => {
  const r = rig(), a = r.put(E.plain(10, 4, 0, 0)), b = r.put(E.plain(10, 4, 0, 0)), c = r.put(E.plain(10, 4, 0, 1)), d = r.put(E.plain(10, 4, 0, 0, { colour: 2 })), e = r.put(E.plain(10, 5, 0, 0));
  assert.deepStrictEqual([D.same(a, b), D.same(a, c), D.same(a, d), D.same(a, e)], [true, false, false, false]);
});

// ---------------------------------------------------------------- recordings

// [recording, PID, pictures, visible ones, digest]. The digest is over time stamp, number of
// visible pixels and the box around them of each picture, made from the output of FFmpeg n9.1's
// decoder (libavcodec, dvbsub) for the same recording. Its colours were compared once too: the
// same transparency everywhere, and red, green and blue at most 1 of 255 apart (rounding).
const RECORDED = [
  ['s-zdf-hd', 6131, 8, 4, '971921874f2893a9'],
  ['s-daserste-text-0', 5105, 3, 1, 'fb29a1515bc6c6ed'],
  ['s-daserste-text-1', 5105, 10, 5, 'cdfcfb80208de88c'],
  ['s-daserste-text-2', 5105, 13, 6, 'd76c39f3cc0a6843'],
  ['s-tv5monde', 308, 10, 5, 'c81eb8a2c7156cb7'],
  ['s-tv5monde', 309, 10, 5, '08f97d1350cc33ae'],
  ['s-tv5monde', 310, 10, 5, '23a691515b754913'],
  ['s-tv5monde', 311, 10, 5, '3e5de9b17a8428a3'],
  ['s-tv5monde', 312, 10, 5, 'c225b20d5c74ab88'],
  ['s-tv5monde', 313, 10, 5, '56e645272229ceb4']
];
for (const [name, pid, count, visible, digest] of RECORDED) {
  const file = path.join(__dirname, '..', 'fixtures', 'streams', name + '.ts');
  test('a recording, ' + name + ', PID ' + pid + ': the pictures FFmpeg makes', { skip: fs.existsSync(file) ? false : 'no recording (fixtures/README.md)' }, () => {
    const b = fs.readFileSync(file), r = rig(), h = crypto.createHash('sha1');
    let shown = 0;
    for (let o = 0; o < b.length; o += 188 * 1000) r.d.pushTs(new Uint8Array(b.buffer, b.byteOffset + o, Math.min(188 * 1000, b.length - o)), pid);
    for (const p of r.pics) {
      let n = 0, box = [1e9, 1e9, -1, -1];
      for (const g of p.regions) for (let i = 0; i < g.pix.length; i++) if (g.pal[g.pix[i]] >>> 24) {
        const x = g.x + i % g.w, y = g.y + Math.floor(i / g.w);
        n += 1;
        box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
      }
      if (n) shown += 1;
      h.update(Math.round(p.pts * 90) + ' ' + n + ' ' + (n ? box.join() : '-') + ';');
    }
    assert.deepStrictEqual([r.pics.length, shown, r.d.stats.dropped, r.d.stats.unsupported], [count, visible, 0, 0]);
    assert.strictEqual(h.digest('hex').slice(0, 16), digest);
  });
}
