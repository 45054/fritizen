// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Teletext (js/teletext/ttx.js): decoder, level 1 layout, the places that lead somewhere, and
// the viewer's keys. The pages are made by a small encoder (test/teletext.enc.js); the last
// test reads a recording and is skipped without one:
//
//   TELETEXT_TS=fixtures/streams/s-daserste-text-1.ts node --test test/teletext.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ttx = require('../js/teletext/ttx.js');
const { PID, ham, parity, address, header, row, links, service, enhance, ts, page } = require('./teletext.enc.js');
const { checkJs } = require('../tools/check-compat.js');

const A = ttx.A;

function decode(lines, per) {
  const dec = new ttx.Decoder();
  dec.pushTs(new Uint8Array(ts(lines, per)), PID);
  dec.flush();
  return dec;
}
function text(cells, y) {
  let s = '';
  for (let x = 0; x < 40; x++) s += (cells.att[y * 40 + x] & A.MOSAIC) ? '#' : String.fromCharCode(cells.chr[y * 40 + x]);
  return s.replace(/\s+$/, '');
}
function show(pg) { return ttx.layout(pg, ttx.newCells(), null); }

// ---------------------------------------------------------------- tables
test('Hamming 8/4: every value decodes, one wrong bit is corrected, two are an error', () => {
  for (let v = 0; v < 16; v++) {
    const c = ttx.HAM_CODES[v];
    assert.strictEqual(ttx.HAM[c], v);
    for (let b = 0; b < 8; b++) {
      assert.strictEqual(ttx.HAM[c ^ (1 << b)], v);
      for (let b2 = b + 1; b2 < 8; b2++) assert.strictEqual(ttx.HAM[c ^ (1 << b) ^ (1 << b2)], -1);
    }
  }
});

test('the code runs on the TV: ES2017 only', () => {
  for (const f of ['ttx.js', 'top.js', 'draw.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'teletext', f), 'utf8');
    assert.deepStrictEqual(checkJs(src), [], f);
  }
});

// ---------------------------------------------------------------- decoder
test('decoder: pages, their rows, the list of page numbers', () => {
  const dec = decode([].concat(
    page('100', { 1: 'Erste Zeile', 23: 'Letzte Zeile' }),
    page('101', { 5: 'Seite 101' }),
    page('1F0', { 1: 'a table, not a page' }),
    page('899', { 2: 'Ende' }),
    page('1FF', {}, { text: 'time filling' })));
  assert.deepStrictEqual(dec.list, [100, 101, 899]);
  assert.ok(!dec.pages['1F0'], 'the TOP tables are not kept as pages');
  assert.ok(!dec.pages['1FF']);
  assert.strictEqual(dec.stats.headers, 5);
  assert.strictEqual(dec.stats.ham + dec.stats.parity + dec.stats.dropped, 0);
  const cells = show(dec.pages['100'].last);
  assert.strictEqual(text(cells, 0), '        100 Test    12:00:00');
  assert.strictEqual(text(cells, 1), 'Erste Zeile');
  assert.strictEqual(text(cells, 23), 'Letzte Zeile');
  assert.strictEqual(dec.next('100', 1), '101');
  assert.strictEqual(dec.next('101', 1), '899');
  assert.strictEqual(dec.next('899', 1), '100');
  assert.strictEqual(dec.next('100', -1), '899');
  assert.strictEqual(dec.next('500', 1), '899');
  assert.strictEqual(dec.next('500', -1), '101');
});

test('decoder: a page is complete at the next header of its magazine, or of any with C11', () => {
  const dec = new ttx.Decoder(), done = [];
  dec.onpage = (pg) => done.push(pg.no);
  const push = (lines) => dec.pushTs(new Uint8Array(ts(lines)), PID);
  push(page('100', { 1: 'a' }));
  push(page('200', { 1: 'b' }));
  assert.deepStrictEqual(done, []);
  push(page('101', { 1: 'c' }));
  assert.deepStrictEqual(done, ['100']);
  push(page('300', { 1: 'd' }, { serial: true }));
  assert.deepStrictEqual(done, ['100', '101', '200']);
  dec.flush();
  assert.deepStrictEqual(done, ['100', '101', '200', '300']);
});

test('decoder: a page under reception for a second is told with the rows that came with the same data, and again when more came', () => {
  const dec = new ttx.Decoder(), told = [];
  dec.onpage = (pg) => told.push(pg.no + ': ' + Object.keys(pg.rows).join(','));
  const push = (lines) => dec.pushTs(new Uint8Array(ts(lines)), PID);
  dec.now = 0;
  push([header('150', { subtitle: true })]);
  assert.deepStrictEqual(told, []);
  dec.now = 1200;                              // the delivery paused between the header and its rows
  push([row('150', 20, 'late')]);
  assert.deepStrictEqual(told, ['150: 0,20']);
  dec.now = 1300;
  push([row('150', 22, 'later still')]);
  assert.deepStrictEqual(told, ['150: 0,20']);
  push([header('151')]);                       // the page ends: told once more, with what came after
  assert.deepStrictEqual(told, ['150: 0,20', '150: 0,20,22']);
  push([header('152')]);
  assert.deepStrictEqual(told, ['150: 0,20', '150: 0,20,22', '151: 0']);
  assert.strictEqual(dec.stats.pages, 2);
});

test('decoder: the characters of X/26 packets are kept up to a limit', () => {
  const lines = [header('100')];
  for (let i = 0; i < 40; i++) {
    const triplets = i ? [] : [[43, 4, 0]];
    while (triplets.length < 13) triplets.push([triplets.length, 0x0F, 0x79]);
    lines.push(enhance('100', i % 16, triplets));
  }
  const dec = decode(lines);
  assert.strictEqual(dec.pages['100'].last.over.length, 416);
});

test('decoder: rows of two magazines sent in parallel go to their own page', () => {
  const dec = decode([header('100'), header('200'), row('100', 1, 'eins'), row('200', 1, 'zwei'),
    row('100', 2, 'eins b')]);
  assert.strictEqual(text(show(dec.pages['100'].last), 1), 'eins');
  assert.strictEqual(text(show(dec.pages['100'].last), 2), 'eins b');
  assert.strictEqual(text(show(dec.pages['200'].last), 1), 'zwei');
});

test('decoder: subpages are kept apart; erase empties a page, without it rows stay', () => {
  const dec = decode([].concat(
    page('130', { 1: 'eins', 2: 'bleibt' }, { sub: 1 }),
    page('130', { 1: 'zwei' }, { sub: 2 }),
    page('130', { 1: 'eins neu' }, { sub: 1 }),
    page('140', { 1: 'alt', 2: 'alt' }),
    page('140', { 1: 'neu' }, { erase: true })));
  assert.deepStrictEqual(dec.subs('130'), [1, 2]);
  assert.strictEqual(dec.pages['130'].last.sub, 1);
  assert.strictEqual(text(show(dec.pages['130'].subs[1]), 1), 'eins neu');
  assert.strictEqual(text(show(dec.pages['130'].subs[1]), 2), 'bleibt');
  assert.strictEqual(text(show(dec.pages['130'].subs[2]), 1), 'zwei');
  assert.strictEqual(text(show(dec.pages['140'].last), 1), 'neu');
  assert.strictEqual(text(show(dec.pages['140'].last), 2), '');
});

test('decoder: no more than 40 subpages of a page are kept, the oldest goes', () => {
  const dec = new ttx.Decoder();
  for (let s = 1; s <= 45; s++) {
    dec.now = s;
    dec.pushTs(new Uint8Array(ts(page('150', { 1: 'Nr. ' + s }, { sub: s }))), PID);
  }
  dec.flush();
  assert.strictEqual(dec.subs('150').length, 40);
  assert.deepStrictEqual(dec.subs('150').slice(0, 2), [6, 7]);
  assert.strictEqual(dec.pages['150'].nsubs, 40);
});

test('decoder: a wrong parity bit gives a space, a broken address drops the line', () => {
  const lines = page('100', { 1: 'ABC', 2: 'DEF' });
  lines[1][3] ^= 0x80;            // the B of row 1
  lines[2][0] ^= 0x03;            // row 2: two wrong bits in the address
  const dec = decode(lines);
  const cells = show(dec.pages['100'].last);
  assert.strictEqual(text(cells, 1), 'A C');
  assert.strictEqual(text(cells, 2), '');
  assert.strictEqual(dec.stats.parity, 1);
  assert.strictEqual(dec.stats.ham, 1);
});

test('decoder: a PES over several TS packets; a lost packet drops that PES only', () => {
  const a = page('100', { 1: 'a1', 2: 'a2', 3: 'a3', 4: 'a4', 5: 'a5', 6: 'a6' });
  const b = page('101', { 1: 'b1' });
  const stream = ts(a.concat(b), 7);          // PES 1: the seven lines of 100, PES 2: page 101
  assert.strictEqual(stream.length, 3 * 188);
  const whole = new ttx.Decoder();
  for (let o = 0; o < stream.length; o += 188) whole.pushTs(new Uint8Array(stream.subarray(o, o + 188)), PID);
  whole.flush();
  assert.strictEqual(text(show(whole.pages['100'].last), 6), 'a6');
  const gap = new ttx.Decoder();
  gap.pushTs(new Uint8Array(stream.subarray(0, 188)), PID);
  gap.pushTs(new Uint8Array(stream.subarray(376)), PID);
  gap.flush();
  assert.strictEqual(gap.stats.dropped, 1);
  assert.ok(!gap.pages['100']);
  assert.strictEqual(text(show(gap.pages['101'].last), 1), 'b1');
});

test('decoder: other PIDs, other PES and other data are skipped', () => {
  const dec = new ttx.Decoder();
  const stream = ts(page('100', { 1: 'x' }));
  dec.pushTs(new Uint8Array(stream), PID + 1);
  assert.strictEqual(dec.stats.lines, 0);
  const other = Buffer.from(stream);
  other[4 + 3] = 0xC0;                        // an audio stream id
  dec.pushTs(new Uint8Array(other), PID);
  other[4 + 3] = 0xBD; other[4 + 45] = 0x20;  // DVB subtitles' data identifier
  dec.resync();
  dec.pushTs(new Uint8Array(other), PID);
  assert.strictEqual(dec.stats.lines, 0);
});

test('decoder: packet 8/30 names the service and its first page', () => {
  const dec = decode([service('100', 'Testsender')].concat(page('100', {})));
  assert.deepStrictEqual(dec.service, { initial: '100', status: 'Testsender' });
  assert.deepStrictEqual(decode([service('810', 'Acht')]).service, { initial: '810', status: 'Acht' });
  assert.deepStrictEqual(decode([service('1FF', 'Keine')]).service, { initial: null, status: 'Keine' });
});

test('decoder: packet X/26 replaces single characters (accents, the G2 set, the @)', () => {
  const lines = page('100', { 3: 'Hoiby, El Nino, info*ard.de', 24: 'Cesaria' }).concat([
    enhance('100', 0, [
      [43, 4, 0],                 // row 3
      [1, 0x0F, 0x79],            // G2: ø
      [12, 0x14, 0x6E],           // n with tilde
      [20, 0x10, 0x2A],           // the @
      [40, 4, 0],                 // address 40: row 24
      [3, 0x12, 0x61],            // a with acute
    ]),
  ]);
  const dec = decode(lines);
  const c = show(dec.pages['100'].last);
  assert.strictEqual(text(c, 3), 'Høiby, El Niño, info@ard.de');
  assert.strictEqual(text(c, 24), 'Cesária');
  // one wrong bit in a triplet is corrected, two drop that triplet only
  const one = lines.map((l) => l.slice()), two = lines.map((l) => l.slice());
  one[3][6] ^= 0x10;
  two[3][6] ^= 0x11;
  assert.strictEqual(text(show(decode(one).pages['100'].last), 3), 'Høiby, El Niño, info@ard.de');
  assert.strictEqual(text(show(decode(two).pages['100'].last), 3), 'Hoiby, El Niño, info@ard.de');
  // every copy of the page brings its own; a copy without any has none
  const again = decode(lines.concat(page('100', { 3: 'Hoiby' }), page('101', {})));
  assert.strictEqual(text(show(again.pages['100'].last), 3), 'Hoiby');
});

test('decoder: the clock comes from headers in sequence that show a time', () => {
  const dec = new ttx.Decoder();
  const push = (lines) => dec.pushTs(new Uint8Array(ts(lines)), PID);
  assert.strictEqual(dec.clock, null);
  push([header('100', { text: 'Sender'.padEnd(24) + '12:00:01' })]);
  push([header('777', { text: '', subtitle: true })]);              // an empty header
  assert.strictEqual(String.fromCharCode.apply(null, dec.clock), '12:00:01');
  assert.strictEqual(String.fromCharCode.apply(null, dec.header.subarray(24)), '        ');
});

test('decoder: the newest header is kept for the clock, also of pages not stored', () => {
  const dec = new ttx.Decoder();
  let n = 0;
  dec.onheader = () => n++;
  dec.pushTs(new Uint8Array(ts([header('100'), header('1FF', { text: 'Rolling header'.padEnd(24) + '12:00:01' })])), PID);
  assert.strictEqual(n, 2);
  assert.strictEqual(dec.headerNo, '1FF');
  assert.strictEqual(String.fromCharCode.apply(null, dec.header.subarray(24)), '12:00:01');
});

// ---------------------------------------------------------------- layout
function one(rows, o) { return show(decode(page('100', rows, o)).pages['100'].last); }

test('layout: colours act after their place, a new background at its place', () => {
  const c = one({ 1: '\x01Rot\x02Gruen', 2: '\x04\x1D\x07Text\x1CEnde' });
  assert.strictEqual(text(c, 1), ' Rot Gruen');
  assert.strictEqual(c.att[40] & 0x3F, 7);
  assert.strictEqual(c.att[41] & 0x3F, 1);
  assert.strictEqual(c.att[44] & 0x3F, 1);            // the place of the green code is still red
  assert.strictEqual(c.att[45] & 0x3F, 2);
  assert.strictEqual(c.att[80] & 0x3F, 7);            // before the new background: black
  assert.strictEqual(c.att[81] & 0x3F, 4 | (4 << 3));
  assert.strictEqual(c.att[83] & 0x3F, 7 | (4 << 3));
  assert.strictEqual(c.att[87] & 0x3F, 7);            // black background at its place
  assert.strictEqual(c.att[80 + 39] & 0x3F, 7);
});

test('layout: the national characters of the page (German, English, French)', () => {
  assert.strictEqual(text(one({ 1: '[\\]{|}~@#$' }), 1), 'ÄÖÜäöüß§#$');
  assert.strictEqual(text(one({ 1: '[\\]{|}~@#$' }, { nat: 0 }), 1), '←½→¼‖¾÷@£$');
  assert.strictEqual(text(one({ 1: '{|}~#@' }, { nat: 4 }), 1), 'âôûçéà');
});

test('layout: mosaics, separated mosaics, capital letters among them, held mosaics', () => {
  const c = one({ 1: '\x11\x7F5A\x1A\x23', 2: '\x11\x7F\x1E\x02A\x16\x1F\x02B' });
  assert.strictEqual(c.att[41] & A.MOSAIC, A.MOSAIC);
  assert.strictEqual(c.chr[41], 0x3F);                // all six blocks
  assert.strictEqual(c.chr[42], 0x15);                // '5': top left, middle left, bottom left
  assert.strictEqual(c.att[43] & A.MOSAIC, 0);        // 'A' stays a letter
  assert.strictEqual(c.chr[43], 0x41);
  assert.strictEqual(c.att[45] & (A.MOSAIC | A.SEPARATED), A.MOSAIC | A.SEPARATED);
  assert.strictEqual(c.att[41] & A.SEPARATED, 0);
  // row 2: hold shows the last mosaic at the places of the codes that follow
  assert.strictEqual(c.chr[80 + 2], 0x3F);
  assert.strictEqual(c.att[80 + 2] & (A.MOSAIC | 7), A.MOSAIC | 1);
  assert.strictEqual(c.chr[80 + 3], 0x3F);            // the code for green letters, still held
  assert.strictEqual(c.chr[80 + 4], 0x41);
  assert.strictEqual(c.att[80 + 4] & (A.MOSAIC | 7), 2);
  assert.strictEqual(c.chr[80 + 5], 0x20);            // nothing held after letters
  assert.strictEqual(c.chr[80 + 7], 0x20);            // release, and no mosaic since
});

test('layout: double height takes the row below', () => {
  const c = one({ 3: 'ab\x0DGROSS\x0Ccd', 4: 'unsichtbar', 5: 'normal' });
  assert.strictEqual(text(c, 3), 'ab GROSS cd');
  assert.strictEqual(c.att[120 + 1] & A.DOUBLE, 0);
  assert.strictEqual(c.att[120 + 3] & (A.DOUBLE | A.LOWER), A.DOUBLE);
  assert.strictEqual(c.att[160 + 3] & (A.DOUBLE | A.LOWER), A.DOUBLE | A.LOWER);
  assert.strictEqual(c.chr[160 + 3], 0x47);
  assert.strictEqual(c.chr[160], 0x20);               // below a normal place: nothing
  assert.strictEqual(text(c, 5), 'normal');
});

test('layout: no double height in row 23, row 24 stays', () => {
  const c = one({ 23: '\x0DGROSS', 24: 'Links' });
  assert.strictEqual(c.att[23 * 40 + 1] & A.DOUBLE, 0);
  assert.strictEqual(text(c, 24), 'Links');
});

test('layout: flash and conceal are marked', () => {
  const c = one({ 1: '\x08blinkt\x09 \x18geheim' });
  assert.strictEqual(c.flash, true);
  assert.strictEqual(c.conceal, true);
  assert.strictEqual(c.att[41] & A.FLASH, A.FLASH);
  assert.strictEqual(c.att[49] & A.FLASH, 0);
  assert.strictEqual(c.att[50] & A.CONCEAL, A.CONCEAL);
  assert.strictEqual(one({ 1: 'ruhig' }).flash, false);
});

test('layout: a subtitle page shows its boxes only, between the doubled codes', () => {
  const c = one({ 20: '   \x0B\x0BHallo\x0A\x0A  ' }, { subtitle: true });
  const clear = (i) => !!(c.att[i] & A.CLEAR);
  assert.ok(clear(0) && clear(39) && clear(40) && clear(999));     // header and empty rows too
  assert.ok(clear(800 + 2) && clear(800 + 3));
  assert.ok(!clear(800 + 4));                         // the second start code: inside
  assert.ok(!clear(800 + 5) && !clear(800 + 9));
  assert.ok(!clear(800 + 10));                        // the first end code: inside
  assert.ok(clear(800 + 11) && clear(800 + 12));
  assert.strictEqual(text(c, 20), '     Hallo');
  assert.deepStrictEqual(ttx.items(decode(page('100', { 20: '\x0B\x0BSeite 200\x0A\x0A' }, { subtitle: true })).pages['100'].last, c), []);
});

test('layout: a page without header, an inhibited page, no page', () => {
  assert.strictEqual(text(one({ 1: 'x' }, { noHeader: true }), 0), '');
  assert.strictEqual(text(one({ 1: 'x' }, { inhibit: true }), 1), '');
  assert.strictEqual(text(one({ 1: 'x' }, { inhibit: true }), 0), '        100 Test    12:00:00');   // C10 leaves the header
  assert.strictEqual(text(show(null), 0), '');
});

test('layout: the clock of the newest header replaces the page\'s own', () => {
  const dec = decode(page('100', {}).concat([header('1FF', { text: 'Rolling header'.padEnd(24) + '12:00:59' })]));
  const c = ttx.layout(dec.pages['100'].last, ttx.newCells(), dec.header.subarray(24));
  assert.strictEqual(text(c, 0), '        100 Test    12:00:00    12:00:59');
});

// ---------------------------------------------------------------- places that lead somewhere
function places(rows, more) {
  const dec = decode(page('100', rows).concat(more || []));
  const pg = dec.pages['100'].last;
  return ttx.items(pg, show(pg)).map((i) => i.page + '@' + i.row + ',' + i.col + (i.key ? '/' + i.key : ''));
}

test('items: three-digit page numbers in the text, in reading order', () => {
  assert.deepStrictEqual(places({
    2: 'Nachrichten ... 110   Sport ... 200',
    3: 'Programm 301-308 und 369/740',
  }), ['110@2,16', '200@2,32', '301@3,9', '308@3,13', '369@3,21', '740@3,25']);
});

test('items: years, amounts, times and numbers outside 100 to 899 are no pages', () => {
  assert.deepStrictEqual(places({
    1: 'Kalender 2027, 1.200 Euro, 12,500 kg',
    2: 'um 20.15 Uhr, Seite 099, Seite 900',
    3: 'Tel. 0800 1234567',
    4: '100',
    5: '                                     899',
  }), ['100@4,0', '899@5,37']);
});

test('items: mosaics and the lower half of double height are no digits', () => {
  assert.deepStrictEqual(places({ 1: '\x11123', 3: '\x0D456', 4: '789' }), ['456@3,1']);
});

test('items: row 24 gives the four colour keys when the page has links and shows the row', () => {
  const row24 = { 2: 'Text 300', 24: '\x01zur\x7Fck  \x02vor\x03Programm 300 \x06Sport' };
  const with27 = [links('100', ['899', '101', '300', '200', null, '100'], true)];
  assert.deepStrictEqual(places(row24, with27),
    ['300@2,5', '899@24,1/red', '101@24,10/green', '300@24,14/yellow', '200@24,28/blue']);
  // without links the row is ordinary text; with links but a hidden row 24 as well
  assert.deepStrictEqual(places(row24), ['300@2,5', '300@24,23']);
  assert.deepStrictEqual(places(row24, [links('100', ['899', '101', '300', '200'], false)]), ['300@2,5', '300@24,23']);
});

test('items: links into another magazine, and links that are not set', () => {
  const row24 = { 24: '\x01A \x02B \x03C \x06D' };
  assert.deepStrictEqual(places(row24, [links('100', ['800', null, '3A0', '777'], true)]),
    ['800@24,1/red', '3A0@24,7/yellow', '777@24,10/blue']);
});

// ---------------------------------------------------------------- viewer
function world() {
  return decode([].concat(
    page('100', { 2: 'Nachrichten 110        Sport 200', 4: 'Wetter 170', 6: 'Programm 300     Text 555' }),
    page('110', { 3: 'zur Seite 100' }),
    page('170', { 1: 'Wetter 1/2' }, { sub: 1 }),
    page('170', { 1: 'Wetter 2/2' }, { sub: 2 }),
    page('200', { 3: 'Sport' }),
    page('300', { 24: '\x01rot \x02gruen' }).concat([links('300', ['100', '200', null, null], true)])));
}
function viewer(start) {
  const v = new ttx.Viewer(world(), start);
  v.refresh(true);
  return v;
}
function at(v) { const i = v.items[v.focus]; return i.bar || i.page; }
function keys(v, list) {
  let r;
  list.split(' ').forEach((k) => { r = v.key(k); v.refresh(); });
  return r;
}

test('viewer: the focus starts on the first number and moves by rows and along them', () => {
  const v = viewer();
  assert.deepStrictEqual(v.items.map((i) => i.bar || i.page), ['110', '200', '170', '300', '555', 'prev', 'next', 'index', 'number']);
  assert.strictEqual(at(v), '110');
  keys(v, 'right'); assert.strictEqual(at(v), '200');
  keys(v, 'down'); assert.strictEqual(at(v), '170');            // the only place of that row
  keys(v, 'down'); assert.strictEqual(at(v), '300');
  keys(v, 'right'); assert.strictEqual(at(v), '555');
  keys(v, 'up'); assert.strictEqual(at(v), '170');
  keys(v, 'up'); assert.strictEqual(at(v), '110');              // the nearest in column
  keys(v, 'right down down'); assert.strictEqual(at(v), '300'); // by way of 170: no memory of the column
  keys(v, 'left left left'); assert.strictEqual(at(v), '110');
  assert.strictEqual(v.key('left'), false);
});

test('viewer: down from the last row enters the bar at "next", and on around to the top', () => {
  const v = viewer();
  keys(v, 'down down down'); assert.strictEqual(at(v), 'next');
  keys(v, 'left'); assert.strictEqual(at(v), 'prev');
  keys(v, 'right right'); assert.strictEqual(at(v), 'index');
  keys(v, 'right'); assert.strictEqual(at(v), 'number');
  assert.strictEqual(v.key('right'), false);
  keys(v, 'down'); assert.strictEqual(v.items[v.focus].row, 2);
  keys(v, 'up'); assert.strictEqual(at(v), 'next');
});

test('viewer: OK follows a number, back closes at once from any page', () => {
  const v = viewer();
  keys(v, 'down'); assert.strictEqual(at(v), '170');
  keys(v, 'ok'); assert.strictEqual(v.page, '170');
  assert.strictEqual(text(v.cells, 0), ' 170    170 Test    12:00:00');      // the first 8 places are the set's own
  assert.strictEqual(text(v.cells, 1), 'Wetter 2/2');
  assert.strictEqual(v.key('back'), 'close');
  assert.strictEqual(v.page, '170');
});

test('viewer: "Index" leads to the page\'s own index link, else to page 100', () => {
  const dec = decode([].concat(
    page('100', { 2: 'Seite 200' }),
    page('200', { 2: 'eigene' }), [links('200', ['100', null, null, null, null, '300'], false)],
    page('300', { 2: 'zeigt auf sich' }), [links('300', [null, null, null, null, null, '300'], false)],
    page('400', { 2: 'keine Seite' }), [links('400', [null, null, null, null, null, '1F0'], false)]));
  const v = new ttx.Viewer(dec, '200');
  v.refresh(true);
  assert.strictEqual(v.bar().index, '300');
  while (at(v) !== 'index') assert.ok(v.key('right'));
  keys(v, 'ok'); assert.strictEqual(v.page, '300');
  assert.strictEqual(v.bar().index, '100', 'a link to the page itself leads nowhere');
  while (at(v) !== 'index') assert.ok(v.key('right'));
  keys(v, 'ok'); assert.strictEqual(v.page, '100');
  while (at(v) !== 'index') assert.ok(v.key('right'));
  assert.strictEqual(v.key('ok'), false, 'there already');
  v.go('400'); assert.strictEqual(v.bar().index, '100');
  v.go('899'); assert.strictEqual(v.bar().index, '100', 'also while a page is searched');
});

test('viewer: OK on "next" and "previous" steps through the received pages and stays there', () => {
  const v = viewer();
  keys(v, 'up'); assert.strictEqual(at(v), 'next');
  keys(v, 'ok'); assert.strictEqual(v.page, '110'); assert.strictEqual(at(v), 'next');
  keys(v, 'ok ok'); assert.strictEqual(v.page, '200');
  keys(v, 'left'); assert.strictEqual(at(v), 'prev');
  keys(v, 'ok'); assert.strictEqual(v.page, '170'); assert.strictEqual(at(v), 'prev');
  assert.deepStrictEqual([v.bar().prev, v.bar().next], ['110', '200']);
  keys(v, 'chup'); assert.strictEqual(v.page, '200');
  keys(v, 'chdown chdown'); assert.strictEqual(v.page, '110');
});

test('viewer: the subpage entry is there for pages with several, and holds one', () => {
  const v = viewer('170');
  assert.deepStrictEqual(v.items.map((i) => i.bar), ['prev', 'next', 'sub', 'index', 'number']);
  assert.deepStrictEqual([v.bar().sub, v.bar().held], ['2/2', false]);
  keys(v, 'right right'); assert.strictEqual(at(v), 'sub');
  keys(v, 'ok');
  assert.deepStrictEqual([v.bar().sub, v.bar().held], ['1/2', true]);
  assert.strictEqual(text(v.cells, 1), 'Wetter 1/2');
  // a newer copy of the other subpage does not replace the held one
  v.dec.pushTs(new Uint8Array(ts(page('170', { 1: 'Wetter 2/2 neu' }, { sub: 2 }).concat(page('100', {})))), PID);
  v.refresh();
  assert.strictEqual(text(v.cells, 1), 'Wetter 1/2');
  keys(v, 'ok');
  assert.deepStrictEqual([v.bar().sub, v.bar().held], ['2/2', true]);
  keys(v, 'ok');                                      // after the last one: follow the broadcast
  assert.deepStrictEqual([v.bar().sub, v.bar().held], ['2/2', false]);
  assert.strictEqual(text(v.cells, 1), 'Wetter 2/2 neu');
});

test('viewer: the page number is set with the six base keys', () => {
  const v = viewer();
  keys(v, 'up right right'); assert.strictEqual(at(v), 'number');
  keys(v, 'ok');
  assert.deepStrictEqual(v.entry, { digits: [1, 0, 0], pos: 0 });
  keys(v, 'up');                                      // 2 0 0
  keys(v, 'right down');                              // 2 9 0
  keys(v, 'left down down');                          // 8 9 0: the first place runs 1 to 8
  assert.deepStrictEqual(v.entry.digits, [8, 9, 0]);
  keys(v, 'up up up right up right');                 // 3 0 0
  assert.deepStrictEqual(v.entry, { digits: [3, 0, 0], pos: 2 });
  keys(v, 'ok');
  assert.strictEqual(v.entry, null);
  assert.strictEqual(v.page, '300');
  keys(v, 'up right right ok up back');                     // back leaves the entry, not the page
  assert.strictEqual(v.entry, null);
  assert.strictEqual(v.page, '300');
});

test('viewer: digits and colour keys are shortcuts', () => {
  const v = viewer();
  keys(v, '2'); assert.deepStrictEqual(v.entry, { digits: [2, 0, 0], pos: 1 });
  keys(v, '0 0'); assert.strictEqual(v.page, '200');
  assert.strictEqual(v.key('9'), false);              // no page starts with 9 or 0
  assert.strictEqual(v.key('0'), false);
  keys(v, '3 0 0');
  assert.deepStrictEqual(v.items.filter((i) => i.key).map((i) => i.key + ':' + i.page), ['red:100', 'green:200']);
  assert.strictEqual(v.key('yellow'), false);
  keys(v, 'green'); assert.strictEqual(v.page, '200');
  v.go('300'); keys(v, 'red'); assert.strictEqual(v.page, '100');
});

test('viewer: colour keys follow the links also where row 24 has no coloured word', () => {
  const dec = decode([].concat(
    page('100', { 24: '\x01\x1D\x07weiss auf rot' }), [links('100', ['200', null, null, '1F0'], true)],
    page('200', {}), [links('200', ['100', '300'], false)], page('300', {})));
  const v = new ttx.Viewer(dec, '100');
  v.refresh(true);
  assert.deepStrictEqual(v.items.filter((i) => i.key), []);
  assert.strictEqual(v.key('blue'), false);           // a link to a page that is no text page
  keys(v, 'red'); assert.strictEqual(v.page, '200');
  keys(v, 'green'); assert.strictEqual(v.page, '300');
});

test('viewer: a row replaced without erase is shown', () => {
  const v = viewer();
  const push = (lines) => v.dec.pushTs(new Uint8Array(ts(lines)), PID);
  push([header('100')]);
  assert.strictEqual(v.refresh(), true);
  push([row('100', 4, 'Wetter 171')]);
  assert.strictEqual(v.refresh(), true);
  assert.strictEqual(text(v.cells, 4), 'Wetter 171');
  assert.strictEqual(v.refresh(), false);
});

test('viewer: a page not received shows nothing yet and appears when it arrives', () => {
  const v = viewer();
  keys(v, 'down down right'); assert.strictEqual(at(v), '555');
  keys(v, 'ok');
  assert.strictEqual(v.page, '555');
  assert.strictEqual(v.shown, null);
  assert.deepStrictEqual(v.items.map((i) => i.bar), ['prev', 'next', 'index', 'number']);
  assert.deepStrictEqual([v.bar().prev, v.bar().next], ['300', '100']);
  v.dec.pushTs(new Uint8Array(ts(page('555', { 1: 'da' }).concat([header('5FF')]))), PID);
  assert.strictEqual(v.refresh(), true);
  assert.strictEqual(text(v.cells, 1), 'da');
  assert.strictEqual(v.refresh(), false);
});

test('viewer: a new copy of the page keeps the focus where it was', () => {
  const v = viewer();
  keys(v, 'down'); assert.strictEqual(at(v), '170');
  v.dec.pushTs(new Uint8Array(ts(page('100', { 2: 'Nachrichten 110        Sport 200', 4: 'Wetter 171' }, { erase: true })
    .concat(page('110', {})))), PID);
  assert.strictEqual(v.refresh(), true);
  assert.strictEqual(at(v), '171');
});

test('viewer: the focus stays while a page is searched, and starts on the page when it arrives untouched', () => {
  const v = viewer();
  keys(v, 'down down right ok');                 // 555, not sent yet
  assert.deepStrictEqual([v.page, v.shown, at(v)], ['555', null, 'prev']);
  keys(v, 'right right right'); assert.strictEqual(at(v), 'number');
  v.refresh(true); v.refresh(true);              // the clock ticks
  assert.strictEqual(at(v), 'number');
  v.dec.pushTs(new Uint8Array(ts(page('555', { 1: 'Text 100' }).concat([header('5FF')]))), PID);
  assert.strictEqual(v.refresh(), true);
  assert.strictEqual(at(v), 'number');           // put there by a key: it stays
  v.go('556');
  v.refresh(true);
  assert.strictEqual(at(v), 'prev');
  v.dec.pushTs(new Uint8Array(ts(page('556', { 1: 'Text 100' }).concat([header('5FF')]))), PID);
  v.refresh();
  assert.strictEqual(at(v), '100');              // nobody moved it: the page's first number
});

test('decoder: a new subpage and a copy that erases enter the store when they are complete', () => {
  const v = viewer();
  const dec = v.dec, push = (lines) => dec.pushTs(new Uint8Array(ts(lines, 1)), PID);
  keys(v, 'down'); assert.strictEqual(at(v), '170');
  const old = dec.pages['100'].last, pages = dec.stats.pages;
  const copy = page('100', { 2: 'Nachrichten 110        Sport 200', 4: 'Wetter 170', 6: 'neu' }, { erase: true });
  push(copy.slice(0, 2));                        // the header and one row
  assert.strictEqual(dec.pages['100'].last, old);
  assert.strictEqual(v.refresh(), false);
  assert.strictEqual(text(v.cells, 4), 'Wetter 170');
  push(copy.slice(2).concat([header('1FF')]));
  assert.notStrictEqual(dec.pages['100'].last, old);
  assert.strictEqual(dec.stats.pages, pages + 1);
  assert.strictEqual(v.refresh(), true);
  assert.deepStrictEqual([text(v.cells, 6), at(v)], ['neu', '170']);
  // a subpage not in the store
  const sub = page('170', { 1: 'Wetter 3/3' }, { sub: 3 });
  push(sub.slice(0, 1));
  assert.deepStrictEqual([dec.subs('170'), dec.pages['170'].nsubs, dec.pages['170'].last.sub], [[1, 2], 2, 2]);
  push(sub.slice(1).concat([header('1FF')]));
  assert.deepStrictEqual([dec.subs('170'), dec.pages['170'].nsubs, dec.pages['170'].last.sub], [[1, 2, 3], 3, 3]);
  // no header follows: after a second the page is taken as it is, and counted once
  const n = dec.stats.pages, told = [];
  dec.onpage = (pg) => told.push(pg.no);
  dec.now = 5000;
  push(page('400', { 1: 'allein' }));
  assert.ok(!dec.pages['400'].last);
  dec.now = 5900; push([row('800', 30, '')]);
  assert.ok(!dec.pages['400'].last);
  dec.now = 6000; push([row('800', 30, '')]);
  assert.strictEqual(text(show(dec.pages['400'].last), 1), 'allein');
  push([header('4FF')]);
  assert.deepStrictEqual([dec.stats.pages, told], [n + 1, ['400']]);
});

test('decoder: after a lost packet the rows that follow go to no page; a packet sent twice is skipped', () => {
  const dec = new ttx.Decoder();
  const o = { serial: true };
  const lines = [].concat(page('100', { 2: 'hundert' }, o), page('101', { 5: 'fuenf', 7: 'sieben' }, o), [header('1FF', o)]);
  dec.pushTs(new Uint8Array(ts(lines, 1)), PID);
  const b = ts(lines, 1);                        // a packet a line: 100, its row, 101, two rows, the end
  assert.strictEqual(b.length, 6 * 188);
  dec.pushTs(new Uint8Array(b.subarray(0, 2 * 188)), PID);
  dec.pushTs(new Uint8Array(b.subarray(3 * 188)), PID);          // the header of 101 is lost
  assert.strictEqual(dec.stats.dropped, 1);
  assert.deepStrictEqual(Object.keys(dec.pages['100'].last.rows), ['0', '2']);
  assert.strictEqual(text(show(dec.pages['101'].last), 5), 'fuenf');
  const again = ts(page('100', { 2: 'hundert', 3: 'drei' }, o).concat([header('1FF', o)]), 1), n = dec.stats.lines;
  dec.pushTs(new Uint8Array(again.subarray(0, 188)), PID);
  dec.pushTs(new Uint8Array(again.subarray(0, 188)), PID);       // the same packet again
  dec.pushTs(new Uint8Array(again.subarray(188)), PID);
  assert.deepStrictEqual([dec.stats.dropped, dec.stats.lines - n], [1, 4]);
  assert.strictEqual(text(show(dec.pages['100'].last), 3), 'drei');
});

test('decoder: a packet marked as damaged counts as lost, whatever is in it', () => {
  const o = { serial: true };
  const b = ts([].concat(page('100', { 2: 'hundert' }, o), page('101', { 5: 'fuenf' }, o), page('102', { 6: 'sechs' }, o), [header('1FF', o)]), 1);
  const dec = new ttx.Decoder();
  b[2 * 188 + 1] |= 0x80;                        // the header of 101
  b[2 * 188 + 3] ^= 0x05;                        // its counter may be wrong too
  dec.pushTs(new Uint8Array(b), PID);
  // 100 was under reception, 101 has no header: neither is in the store with a page
  assert.deepStrictEqual([dec.list.filter((no) => dec.pages[no].last), dec.stats.dropped], [[102], 1]);
  assert.strictEqual(text(show(dec.pages['102'].last), 6), 'sechs');
});

test('decoder: with `only` no other page is stored; the clock and what is stored already stay', () => {
  const dec = new ttx.Decoder(), told = [];
  const o = (clock) => ({ serial: true, text: 'Test                    ' + clock });
  const all = (clock) => [].concat(page('100', { 2: 'hundert' }, o(clock)), page('150', { 22: 'Hallo ' + clock }, o(clock)), page('200', { 2: 'neu ' + clock }, o(clock)), [header('1FF', o(clock))]);
  dec.pushTs(new Uint8Array(ts(page('100', { 2: 'hundert' }, o('10:00:00')).concat([header('1FF', o('10:00:00'))]))), PID);
  dec.onpage = (pg) => told.push(pg.no);
  dec.only = '150';
  dec.pushTs(new Uint8Array(ts(all('10:00:01'))), PID);
  assert.deepStrictEqual([dec.list, told, String.fromCharCode(...dec.clock)], [[100, 150], ['150'], '10:00:01']);
  assert.strictEqual(text(show(dec.pages['150'].last), 22), 'Hallo 10:00:01');
  dec.only = null;
  dec.pushTs(new Uint8Array(ts(all('10:00:02'))), PID);
  assert.deepStrictEqual([dec.list, told], [[100, 150, 200], ['150', '100', '150', '200']]);
});

// ---------------------------------------------------------------- a recording
const TS = process.env.TELETEXT_TS || '';
test('a recording: every line decodes, the first page is there', {
  skip: !TS ? 'set TELETEXT_TS to a recording with teletext (fixtures/README.md)'
    : (!fs.existsSync(TS) ? 'no such file: ' + TS : false),
}, () => {
  const buf = new Uint8Array(fs.readFileSync(TS));
  // the PID with the most PES of private stream 1 that start with a teletext data field
  const votes = {};
  for (let o = 0; o + 188 <= buf.length; o += 188) {
    if (buf[o] !== 0x47 || !(buf[o + 1] & 0x40) || (buf[o + 3] & 0x30) !== 0x10) continue;
    if (buf[o + 4] || buf[o + 5] || buf[o + 6] !== 1 || buf[o + 7] !== 0xBD) continue;
    const d = o + 13 + buf[o + 12];
    if (d + 3 > o + 188 || buf[d] < 0x10 || buf[d] > 0x1F || buf[d + 2] !== 0x2C) continue;
    const pid = ((buf[o + 1] & 0x1F) << 8) | buf[o + 2];
    votes[pid] = (votes[pid] || 0) + 1;
  }
  const pid = +Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0];
  assert.ok(pid > 0, 'no teletext in ' + TS);
  const dec = new ttx.Decoder();
  const t0 = process.hrtime.bigint();
  dec.pushTs(buf, pid);
  dec.flush();
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log('PID ' + pid + ': ' + JSON.stringify(dec.stats) + ', ' + dec.list.length + ' pages, ' +
    ms.toFixed(1) + ' ms, service ' + JSON.stringify(dec.service));
  assert.ok(dec.stats.lines > 1000);
  assert.ok(dec.stats.ham * 1000 < dec.stats.lines, 'Hamming errors');
  assert.ok(dec.list.length > 10);
  const v = new ttx.Viewer(dec, dec.service && /^[1-8]\d\d$/.test(dec.service.initial) ? dec.service.initial : String(dec.list[0]));
  assert.strictEqual(v.refresh(true), true);
  assert.ok(v.shown, 'page ' + v.page + ' not received');
  for (let y = 0; y < 25; y++) console.log('  ' + text(v.cells, y));
  assert.ok(v.items.length > 3);
});
