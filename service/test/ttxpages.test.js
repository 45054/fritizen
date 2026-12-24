// SPDX-License-Identifier: GPL-3.0-or-later
//
// The subtitle pages the facts name (lib/ttxpages.js): found in the page
// headers of the teletext, with their character set and whether they have carried
// text, without a reader, whatever `text` says; and the time
// stamp of the picture a reader of /av.ts started with (timing.startPts.reader),
// which the app needs to show a subtitle with its picture.
'use strict';

const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const fx = require('./lib/fixtures.js');
const { Pipeline } = require('../lib/pipeline.js');
const { StreamOut } = require('../lib/output.js');
const { SubtitlePages } = require('../lib/ttxpages.js');

const TS = 188;
const TTX = 0x104;
const CH = synth.channel({ video: 'h264', v: { width: 1280, height: 720, sar: '1:1', fps: 50 }, gop: 25, seconds: 2, teletext: true });

// Hamming 8/4 (EN 300 706 clause 8.2), as sent: least significant bit first.
const HAM = [0x15, 0x02, 0x49, 0x5e, 0x64, 0x73, 0x38, 0x2f, 0xd0, 0xc7, 0x8c, 0x9b, 0xa1, 0xb6, 0xfd, 0xea];
function rev(v) { let r = 0; for (let i = 0; i < 8; i++) r |= ((v >> i) & 1) << (7 - i); return r; }
function ham(v) { return rev(HAM[v & 15]); }

function parity(v) { let n = 0; for (let i = 0; i < 7; i++) n ^= (v >> i) & 1; return n ? v : v | 0x80; }

// A data unit: the header of page `no` ('150', '7EE'); o: { sub: C6, serial: C11, nat, row: not a header, text: in a box }
function unit(no, o) {
  const u = Buffer.alloc(46, rev(0x20));
  const mag = Number(no[0]) & 7;
  u.set([o.id || 0x03, 0x2c, 0xe7, 0xe4, ham(mag | (o.row & 1 ? 8 : 0)), ham((o.row || 0) >> 1), ham(parseInt(no[2], 16)), ham(parseInt(no[1], 16)),
    ham(0), ham(8), ham(0), ham(o.sub ? 8 : 0), ham(0), ham((o.serial ? 1 : 0) | ((o.nat & 1) << 3) | ((o.nat & 2) << 1) | ((o.nat & 4) >> 1))]);
  if (o.row) u.set(Buffer.from((o.text || '').split('').map(function (c) { return rev(parity(c.charCodeAt(0))); })).subarray(0, 40), 6);
  return u;
}
// A TS packet: the start of a PES with three units, or four units in the middle of one.
let cc = 0;
function packet(units, start) {
  const b = Buffer.alloc(TS, 0xff);
  b.set([0x47, (start ? 0x40 : 0) | (TTX >> 8), TTX & 0xff, 0x10 | (cc++ & 15)]);
  let at = 4;
  if (start) { b.fill(0, at, at + 46); b.set([0, 0, 1, 0xbd, 0, 178, 0x84, 0, 36], at); b[at + 45] = 0x10; at += 46; }
  units.forEach(function (u) { u.copy(b, at); at += 46; });
  return b;
}
function scan(pkt, found) { return found.push(pkt, 0); }
function nos(found) { return found.list.map(function (p) { return p.no; }); }
function filled(found) { return found.list.filter(function (p) { return p.text; }).map(function (p) { return p.no; }); }
const BOX = '\x0b\x0b';

test('subtitle pages: headers with C6, in both kinds of packets; each once', function () {
  const found = new SubtitlePages(16);
  assert.equal(scan(packet([unit('100', {}), unit('150', { sub: true }), unit('200', {})], true), found), true);
  assert.deepEqual(nos(found), [150]);
  assert.equal(scan(packet([unit('150', { sub: true }), unit('151', {}), unit('777', { sub: true, id: 0x02 }), unit('888', { sub: true })], false), found), true);
  assert.deepEqual(nos(found), [150, 777, 888]);
  assert.equal(scan(packet([unit('777', { sub: true })], true), found), false);
  assert.deepEqual(nos(found), [150, 777, 888]);
});

test('subtitle pages: no rows, no filler pages, no damaged headers, no scrambled packets, and not more than the limit', function () {
  const found = new SubtitlePages(16);
  const bad = unit('150', { sub: true });
  bad[7] ^= 1;
  assert.equal(scan(packet([unit('150', { sub: true, row: 1 }), unit('150', { sub: true, row: 20 }), unit('7EE', { sub: true }), bad], false), found), false);
  const other = unit('150', { sub: true });
  other[1] = 0x20;                                  // not a teletext unit
  assert.equal(scan(packet([other, unit('150', { sub: true, id: 0xff })], false), found), false);
  const scrambled = packet([unit('150', { sub: true })], false);
  scrambled[3] |= 0x80;
  assert.equal(scan(scrambled, found), false);
  const field = packet([unit('150', { sub: true })], false);
  field[3] |= 0x20;                                 // an adaptation field: not on the grid
  assert.equal(scan(field, found), false);
  assert.deepEqual(nos(found), []);
  const two = new SubtitlePages(2);
  assert.equal(scan(packet([unit('151', { sub: true }), unit('152', { sub: true }), unit('153', { sub: true })], true), two), true);
  assert.deepEqual(nos(two), [151, 152]);
});

test('subtitle pages: the first letter in a box is the text of the page under reception, and is reported once', function () {
  const found = new SubtitlePages(16);
  // empty: a row without a box, one with nothing but spaces in it, one of another magazine
  assert.equal(scan(packet([unit('150', { sub: true }), unit('100', { row: 20, text: 'Text' }), unit('100', { row: 22, text: BOX + '   ' }), unit('200', { row: 22, text: BOX + 'x' })], false), found), true);
  assert.deepEqual(found.list, [{ no: 150, nat: 0, text: false }]);
  assert.equal(scan(packet([unit('100', { row: 26, text: BOX + 'x' }), unit('100', { row: 22, text: '\x06' + BOX + 'Ja.' })], false), found), true);
  assert.deepEqual(filled(found), [150]);
  assert.equal(scan(packet([unit('150', { sub: true }), unit('100', { row: 22, text: BOX + 'Nein.' })], false), found), false);
});

test('subtitle pages: a row belongs to the last header of its magazine; magazines in series and lost packets end the page', function () {
  const row = function (mag) { return unit(mag + '00', { row: 20, text: BOX + 'Ja.' }); };
  const end = function (units, lost) {
    const found = new SubtitlePages(16);
    scan(packet([unit('150', { sub: true })], true), found);
    if (lost) found.lost();
    scan(packet(units.concat([row(1)]), false), found);
    return filled(found);
  };
  assert.deepEqual(end([]), [150]);
  assert.deepEqual(end([unit('200', {})]), [150], 'in parallel another magazine changes nothing');
  assert.deepEqual(end([unit('200', { serial: true })]), []);
  assert.deepEqual(end([unit('151', {})]), []);
  assert.deepEqual(end([unit('151', { sub: true })]), [151]);
  assert.deepEqual(end([], true), []);
});

test('subtitle pages: a packet marked as damaged names no page and ends the one under reception', function () {
  const found = new SubtitlePages(16);
  const damaged = function (units) { const b = packet(units, true); b[1] |= 0x80; return b; };
  assert.equal(scan(damaged([unit('150', { sub: true })]), found), false);
  assert.deepEqual(nos(found), []);
  scan(packet([unit('150', { sub: true })], true), found);
  scan(damaged([unit('151', { sub: true })]), found);
  scan(packet([unit('100', { row: 20, text: BOX + 'Ja.' })], false), found);
  assert.deepEqual([nos(found), filled(found)], [[150], []]);
});

test('subtitle pages: the character set of the header (C12 to C14)', function () {
  const found = new SubtitlePages(16);
  scan(packet([unit('150', { sub: true, nat: 1 }), unit('888', { sub: true, nat: 4 }), unit('777', { sub: true, nat: 6 })], true), found);
  assert.deepEqual(found.list.map(function (p) { return [p.no, p.nat]; }), [[150, 1], [888, 4], [777, 6]]);
});

function run(extra) {
  const facts = [];
  const av = new StreamOut({ name: 'av', startPolicy: 'mark', maxBytes: 64 * 1024 * 1024 });
  const p = new Pipeline(Object.assign({ mode: 'av', urlPids: fx.pidsOf(CH.data), av: av, tables: null, onFacts: function (f) { facts.push(f); } }, extra || {}));
  return { p: p, av: av, facts: facts,
    pages: function () { const s = facts[facts.length - 1].streams.filter(function (x) { return x.pid === TTX; })[0]; return s.subtitlePages && s.subtitlePages.map(function (x) { return [x.page, x.nat, x.text]; }); } };
}
function feed(p, b, from, to) { for (let o = from; o < to; o += TS * 7) p.feed(b, o, Math.min(o + TS * 7, to)); }

test('facts: subtitle pages are named without a reader of the teletext, also with text drop; new facts only for a new page or a first text', function () {
  for (const extra of [{}, { text: 'drop' }, { teletext: new StreamOut({ name: 'teletext', startPolicy: 'live' }) }]) {
    const r = run(extra);
    feed(r.p, CH.data, 0, CH.data.length);
    assert.equal(r.p.phase, 'playing');
    assert.equal(r.pages(), undefined, 'none seen, none named');
    const n = r.facts.length;
    const a = packet([unit('150', { sub: true })], true);
    r.p.feed(a, 0, TS);
    assert.equal(r.facts.length, n + 1);
    assert.deepEqual(r.pages(), [[150, 0, false]]);
    r.p.feed(a, 0, TS);
    assert.equal(r.facts.length, n + 1, 'known already');
    const b = packet([unit('777', { sub: true })], true);
    r.p.feed(b, 0, TS);
    assert.deepEqual(r.pages(), [[150, 0, false], [777, 0, false]]);
    // the first text of a page is news as well; not if a packet before it is missing
    r.p.feed(packet([unit('150', { sub: true }), unit('100', { row: 22, text: BOX + 'Ja.' })], true), 0, TS);
    assert.equal(r.facts.length, n + 3);
    assert.deepEqual(r.pages(), [[150, 0, true], [777, 0, false]]);
    r.p.feed(b, 0, TS);
    cc += 1;
    r.p.feed(packet([unit('700', { row: 22, text: BOX + 'Ja.' })], false), 0, TS);
    assert.deepEqual(r.pages()[1], [777, 0, false]);
    assert.equal(r.facts.length, n + 3);
    r.av.close('end');
  }
});

test('facts: a page seen before the start is in the first facts, and brings no facts of its own', function () {
  const r = run();
  // the PMT, then the page, then the first keyframe
  let at = 0;
  while (!r.p.pmt) { feed(r.p, CH.data, at, at + TS); at += TS; }
  assert.notEqual(r.p.phase, 'playing');
  const n = r.facts.length;
  r.p.feed(packet([unit('150', { sub: true })], true), 0, TS);
  assert.equal(r.facts.length, n);
  feed(r.p, CH.data, at, CH.data.length);
  assert.equal(r.p.phase, 'playing');
  assert.deepEqual(r.pages(), [[150, 0, false]]);
  r.av.close('end');
});

test('timing: startPts.reader is the time stamp of the keyframe the newest reader of /av.ts started with', function () {
  const r = run();
  assert.equal(r.p.timing().startPts.reader, null);
  const half = Math.floor(CH.data.length / TS / 14) * 7 * TS;
  feed(r.p, CH.data, 0, half);
  assert.equal(r.p.timing().startPts.reader, null, 'nobody reads');
  const got = [];
  r.av.addReader(fx.fakeRes(got));
  r.av.flush();
  // keyframes every 500 ms from 1000 ms on; the reader got the last one before it came
  const video = [];
  const b = Buffer.concat(got);
  for (let o = 0; o + TS <= b.length; o += TS) {
    if ((((b[o + 1] & 0x1f) << 8) | b[o + 2]) !== CH.pids.video || !(b[o + 1] & 0x40)) continue;
    const e = o + 4 + (b[o + 3] & 0x20 ? 1 + b[o + 4] : 0);
    const x = e + 9;
    video.push(((b[x] & 0x0e) * 536870912 + ((b[x + 1] << 22) | ((b[x + 2] & 0xfe) << 14) | (b[x + 3] << 7) | (b[x + 4] >> 1))) / 90);
  }
  assert.equal(r.p.timing().startPts.reader, Math.round(video[0]));
  assert.ok(video[0] > 1000 && (video[0] - 1000) % 500 === 0, String(video[0]));
  assert.equal(r.p.timing().startPts.video, 1000);
  r.av.close('end');
});
