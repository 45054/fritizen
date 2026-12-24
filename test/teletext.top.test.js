// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// The TOP tables of a teletext service (js/teletext/top.js) and what the viewer makes of them
// (js/teletext/ttx.js): the pages to leaf to, the topics, the overview, the number of subpages.
// The screen: test/ui.teletext.test.js. The last tests read the recordings in
// fixtures/streams/ (never in the repository) and skip without them.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ttx = require('../js/teletext/ttx.js');
const { ts, page, header, digits, btt, mpt, ait, PID } = require('./teletext.enc.js');

const push = (dec, lines) => { lines.forEach((l) => dec.pushLine(new Uint8Array(l))); dec.flush(); return dec; };
const decode = (lines) => push(new ttx.Decoder(), lines);
const row = (cells, y) => String.fromCharCode(...cells.chr.slice(y * 40, y * 40 + 40)).trimEnd();

const CODES = { 100: 4, 101: 8, 110: 6, 111: 10, 112: 1, 120: 7, 200: 5, 201: 8, 210: 6, 899: 4 };
const NAMES = { 100: 'Start', 110: 'Inland', 120: '\\sterreich', 200: 'Fu~ball', 210: 'Ligen', 899: 'Ende' };
const SERVICE = () => [].concat(btt(CODES), mpt({ 111: 3, 120: 12 > 9 ? 10 : 0, 200: 2 }), ait(NAMES),
  page('100', { 3: 'Seite 110' }), page('111', { 2: 'zwei' }, { sub: 2 }), page('200', { 2: 'eins' }, { sub: 1 }));

test('TOP: the tables are read, and are no pages of the store', () => {
  const dec = decode(SERVICE()), t = dec.top;
  assert.ok(t.on);
  assert.deepStrictEqual(Object.keys(dec.pages), ['100', '111', '200']);
  assert.deepStrictEqual([t.has(100), t.has(101), t.has(112), t.has(102)], [true, true, false, false], '112: subtitles');
  assert.deepStrictEqual([t.count('111'), t.count('120'), t.count('101')], [3, 10, 0]);
  assert.deepStrictEqual(t.topics().map((x) => (x.block ? '' : ' ') + x.no + ' ' + x.title),
    ['100 Start', ' 110 Inland', ' 120 Österreich', '200 Fußball', ' 210 Ligen', '899 Ende']);
});

test('TOP: tables that come before the basic one wait for it', () => {
  const lines = [].concat(ait(NAMES), mpt({ 111: 3 }), page('1FE', { 1: 'something else' }));
  const dec = decode(lines);
  assert.deepStrictEqual([dec.top.on, dec.top.topics(), dec.top.count('111')], [false, [], 0]);
  push(dec, btt(CODES));
  assert.deepStrictEqual([dec.top.topics().length, dec.top.count('111'), Object.keys(dec.top.held)], [6, 3, []]);
});

test('TOP: the links say which page holds which table; titles over two pages', () => {
  const links = '2f1000021f7000013e200002e0000000f0000000';
  const dec = decode([].concat(btt(CODES, links), ait({ 100: 'Eins' }, null, '2F1'), ait({ 200: 'Zwei' }, null, '3E2'), ait({ 110: 'falsch' })));
  assert.deepStrictEqual(dec.top.titles, { 100: 'Eins', 200: 'Zwei' }, '1F2 is not named: not read');
});

test('TOP: a link to a page that can be entered is none; one no longer in use gives its page back', () => {
  const dec = decode(SERVICE());
  push(dec, btt(CODES, '1f1000011f200002100000011110000200000000').concat(page('100', { 1: 'neu' })));
  assert.deepStrictEqual([dec.top.takes('100'), dec.top.takes('111'), dec.top.fn('1F1'), dec.pages['100'].last.rows[1].length > 0], [false, false, 1, true]);
  push(dec, btt(CODES, '1f1000011f2000022e100002e0000000f0000000'));
  assert.strictEqual(dec.top.takes('2E1'), true);
  const b = btt(CODES, '1f1000011f200002e0000000e0000000f0000000'), hit = b[21][18];
  b[21][18] ^= 0x03;                                         // damaged: it says nothing
  push(dec, b);
  assert.strictEqual(dec.top.takes('2E1'), true);
  b[21][18] = hit;
  push(dec, b);
  assert.deepStrictEqual([dec.top.takes('2E1'), dec.top.on, dec.top.topics().length], [false, true, 6]);
});

test('TOP: a page 1F0 that names no other table is not taken for one', () => {
  const dec = decode([].concat(btt({ 100: 8, 300: 8 }, 'e0000000e0000000e0000000e0000000f0000000'), page('100', {}), page('200', {})));
  assert.strictEqual(dec.top.on, false);
  assert.strictEqual(dec.next('100', 1), '200', 'as without TOP: the pages received');
});

test('TOP: damaged digits and letters leave what was known; noise breaks nothing', () => {
  const dec = decode(SERVICE()), before = JSON.stringify([dec.top.topics(), Array.from(dec.top.btt), dec.top.links]), rev = dec.top.rev;
  const two = (l, i) => { l[i] ^= 0x03; return l; };          // two bits: Hamming finds, but cannot mend it
  const b = btt(Object.assign({}, CODES, { 100: 0 })), a = ait(NAMES);
  two(b[1], 2); two(b[21], 3);
  a[1][11] ^= 0x01;                                          // a letter of "Start"
  push(dec, b.concat(a));
  assert.strictEqual(JSON.stringify([dec.top.topics(), Array.from(dec.top.btt), dec.top.links]), before);
  assert.strictEqual(dec.top.rev, rev);
  let x = 1;
  const noise = () => (x = (x * 1103515245 + 12345) & 0x7FFFFFFF) >> 16 & 255;
  for (const no of ['1F0', '1F1', '1F2']) for (let n = 0; n < 40; n++) push(dec, [header(no)].concat(Array.from({ length: 25 }, (_, y) => digits(no, y + 1, '').map((c, i) => (i < 2 ? c : noise())))));
  const v = new ttx.Viewer(dec, '100');
  v.refresh(true);
  v.bar(); v.openToc();
  for (const k of ['down', 'right', 'down', 'left', 'up', 'ok', 'up', 'ok']) { v.key(k); v.refresh(); if (v.toc) v.overview(); }
  assert.ok(Object.keys(dec.top.titles).length <= 800 && dec.top.links.length <= 15);
  assert.ok(dec.top.topics().every((t) => t.no >= '100' && t.no <= '899' && t.title.length <= 12));
});

test('TOP: a table that comes in halves is used as far as it is there', () => {
  const b = btt(CODES);
  // rows 1 and 21 only: 100 to 139 are known, for the others what was received counts
  const dec = decode([b[0], b[1], b[21]].concat(page('300', {}), page('135', {})));
  assert.deepStrictEqual([dec.next('120', 1), dec.next('300', 1), dec.top.has(300)], ['300', '100', null]);
});

test('TOP: a lost packet ends the table under reception', () => {
  const dec = new ttx.Decoder(), b = ts(btt(CODES, undefined, { serial: true }).concat(page('100', {}, { serial: true }), [header('1FF', { serial: true })]), 3);
  dec.pushTs(new Uint8Array(Buffer.concat([b.subarray(0, 188), b.subarray(3 * 188)])), PID);
  assert.strictEqual(dec.top.on, false);
  assert.deepStrictEqual(dec.list, [100]);
});

test('TOP: with `only` (subtitles) nothing of it is read', () => {
  const dec = new ttx.Decoder();
  dec.only = '150';
  push(dec, SERVICE());
  assert.deepStrictEqual([dec.top.on, dec.top.rev, dec.list], [false, 0, []]);
});

test('viewer: next and previous go by the table, also to a page not received yet', () => {
  const v = new ttx.Viewer(decode(SERVICE()), '100');
  v.refresh(true);
  const seen = [];
  for (let i = 0; i < 10; i++) { v.key('chup'); seen.push(v.page); }
  assert.deepStrictEqual(seen, ['101', '110', '111', '120', '200', '201', '210', '899', '100', '101']);
  assert.strictEqual(v.shown, null);
  v.go('105');                                   // a number the service does not have
  assert.deepStrictEqual([v.bar().prev, v.bar().next], ['101', '110']);
});

test('viewer: seven fields, the topics around the page with their titles; OK steps on', () => {
  const v = new ttx.Viewer(decode(SERVICE()), '100');
  v.refresh(true);
  assert.deepStrictEqual(v.items.filter((i) => i.bar).map((i) => i.bar), ['tprev', 'prev', 'next', 'tnext', 'toc', 'number']);
  const b = v.bar();
  assert.deepStrictEqual([b.topics.prev.title, b.topics.next.title], ['Ende', 'Inland']);
  v.key('up');
  assert.strictEqual(v.bar().focus, 'next');
  v.key('right'); v.key('ok'); v.key('ok');
  assert.deepStrictEqual([v.page, v.bar().focus], ['120', 'tnext']);
  v.go('111');                                   // inside a topic: back leads to its beginning
  assert.deepStrictEqual([v.bar().topics.prev.no, v.bar().topics.next.no], ['110', '120']);
});

test('viewer: the number of subpages is the table\'s where the page is numbered by it', () => {
  const dec = decode(SERVICE()), v = new ttx.Viewer(dec, '111');
  v.refresh(true);
  assert.strictEqual(v.bar().sub, '2/3', 'one of three received');
  while (v.bar().focus !== 'sub') v.key('right');
  v.key('ok');
  assert.deepStrictEqual([v.bar().sub, v.bar().held], ['2/3', true]);
  push(dec, page('111', {}, { sub: 1 }).concat(page('120', {}, { sub: 0x12 }), page('101', {}), page('201', {}, { sub: 5 })));
  v.refresh();
  v.key('ok');
  assert.deepStrictEqual([v.bar().sub, v.bar().held], ['1/3', false], 'after the last one: the broadcast again');
  v.go('120');
  assert.strictEqual(v.bar().sub, '12/12+', 'more than nine');
  v.go('101');
  assert.strictEqual(v.bar().sub, '');
  push(dec, mpt({ 101: 3 }));
  v.refresh();
  assert.strictEqual(v.bar().sub, '', 'contents that change under the subcode 0 are no subpages');
});

test('viewer: the overview: blocks, the groups of one, OK opens, Zurück goes back', () => {
  const v = new ttx.Viewer(decode(SERVICE()), '111');
  v.refresh(true);
  while (v.bar().focus !== 'toc') v.key('right');
  assert.strictEqual(v.key('ok'), true);
  assert.deepStrictEqual(v.toc, { block: '100', group: '' });
  let c = v.overview();
  assert.deepStrictEqual([row(c, 1), row(c, 3), row(c, 4), row(c, 5), row(c, 6)],
    [' Übersicht           Start', ' 100 Start           110 Inland', ' 200 Fußball         120 Österreich', ' 899 Ende', '']);
  assert.deepStrictEqual([c.focus.row, c.focus.col], [3, 1]);
  assert.strictEqual(v.key('left'), false);
  assert.strictEqual(v.key('chup'), false);
  v.key('up');
  assert.deepStrictEqual(v.toc, { block: '899', group: '' }, 'around the end');
  assert.strictEqual(v.key('right'), false, 'a block without groups');
  v.key('down'); v.key('right'); v.key('down');
  assert.deepStrictEqual(v.toc, { block: '100', group: '120' });
  c = v.overview();
  assert.deepStrictEqual([c.focus.row, c.focus.col], [4, 21]);
  v.key('left');
  assert.deepStrictEqual(v.toc, { block: '100', group: '' });
  assert.deepStrictEqual([v.key('back'), v.toc, v.page, v.bar().focus], [true, null, '111', 'toc']);
  v.key('ok'); v.key('ok');
  assert.deepStrictEqual([v.page, v.toc], ['100', null], 'OK twice: page 100, as "Index"');
  v.openToc(); v.key('2');
  assert.deepStrictEqual([v.toc, v.entry && v.entry.digits], [null, [2, 0, 0]]);
});

test('viewer: more blocks than rows: the list moves with the focus', () => {
  const codes = {}, names = {};
  for (let i = 0; i < 40; i++) { codes[100 + i * 10] = 4; names[100 + i * 10] = 'Block ' + i; }
  const v = new ttx.Viewer(decode(btt(codes).concat(ait(names))), '100');
  v.refresh(true); v.openToc();
  for (let i = 0; i < 40; i++) {
    const c = v.overview();
    assert.strictEqual(row(c, c.focus.row), ' ' + v.toc.block + ' Block ' + i);
    assert.deepStrictEqual([row(c, 2).trim(), row(c, 24).trim()], [c.focus.row > 13 || i > 10 ? '↑' : '', i < 29 ? '↓' : ''], 'at ' + i);
    v.key('down');
  }
  assert.strictEqual(v.toc.block, '100');
});

test('viewer: the tables arrive, change and go while the bar has the focus', () => {
  const dec = decode(page('100', { 3: '110' }).concat(page('200', {}))), v = new ttx.Viewer(dec, '100');
  v.refresh(true);
  assert.deepStrictEqual([v.bar().topics, v.bar().next, v.items.map((i) => i.bar || '')], [null, '200', ['', 'prev', 'next', 'index', 'number']]);
  v.key('up'); v.key('right');
  assert.strictEqual(v.bar().focus, 'index');
  push(dec, btt(CODES).concat(ait(NAMES)));
  assert.strictEqual(v.refresh(), true, 'noticed without a new copy of the page');
  assert.strictEqual(v.bar().focus, 'toc', 'the overview stands where the index was');
  v.key('ok'); v.key('right'); v.key('down');
  assert.strictEqual(v.toc.group, '120');
  push(dec, btt(Object.assign({}, CODES, { 120: 8 })));
  v.refresh();
  assert.deepStrictEqual(v.toc, { block: '100', group: '' });
  push(dec, btt({ 100: 8, 200: 8 }));
  v.refresh();
  assert.deepStrictEqual([v.toc, v.bar().focus, v.bar().topics], [null, 'index', null]);
});

test('viewer: a key or a drawing after the tables changed and before the next refresh', () => {
  const open = (go) => { const dec = decode(SERVICE()), v = new ttx.Viewer(dec, '100'); v.refresh(true); go(v); return { dec, v }; };
  const none = btt({ 100: 8, 110: 8, 200: 8 });
  for (const field of ['tprev', 'tnext']) {
    const { dec, v } = open((x) => { while (x.bar().focus !== field) x.key(field === 'tnext' ? 'right' : x.bar().focus ? 'left' : 'down'); });
    push(dec, none);
    assert.deepStrictEqual([v.key('ok'), v.page, v.bar().topics, v.items.some((i) => i.bar === field)], [true, '100', null, false], field);
  }
  for (const key of ['up', 'down', 'left', 'right', 'ok', 'back']) for (const inGroup of [false, true]) for (const codes of [none, btt({ 100: 4, 110: 8, 200: 5 }), btt({ 100: 8, 120: 6, 200: 8, 899: 4 })]) {
    const { dec, v } = open((x) => { x.openToc(); if (inGroup) x.key('right'); });
    push(dec, codes);
    assert.strictEqual(row(v.overview(), 1).startsWith(' Übersicht'), true);
    v.key(key);
    if (v.toc) v.overview();
    v.bar(); v.refresh(); v.bar();
    if (v.toc) assert.ok(dec.top.topics().some((t) => t.no === v.toc.block && t.block), key);
    assert.match(v.page, /^[1-8][0-9][0-9]$/);
  }
  // OK opens what the screen shows
  const { dec, v } = open((x) => { x.openToc(); x.key('down'); });
  push(dec, btt(Object.assign({}, CODES, { 200: 8 })));
  v.key('ok');
  assert.strictEqual(v.page, '200');
});

test('viewer: a table without titles (DMAX): only the pages and the subpages are its', () => {
  const v = new ttx.Viewer(decode(btt({ 100: 8, 101: 10, 300: 8 }).concat(mpt({ 101: 4 }), page('100', {}))), '100');
  v.refresh(true);
  assert.deepStrictEqual([v.bar().topics, v.bar().next, v.items.map((i) => i.bar)], [null, '101', ['prev', 'next', 'index', 'number']]);
});

// ---------------------------------------------------------------- recordings
const DIR = path.join(__dirname, '..', 'fixtures', 'streams');
const RECORDED = [
  // file, PID, topics, blocks, a title, pages the table names that did not come
  ['s-daserste-text-0.ts', 5104, 54, 18, ['250', 'Fußball 1'], 0],
  ['s-zdf-hd.ts', 6130, 55, 10, ['173', 'Städtewetter'], 0],
  ['s-arte-hd.ts', 5114, 14, 3, ['105', 'NACHRICHTEN'], 0],
  ['s-dmax.ts', 155, 0, 0, null, 111],
  ['s-kika-hd.ts', 6630, -1], ['s-phoenix-hd.ts', 5264, -1], ['s-rtl-television.ts', 105, -1]
];
for (const [file, pid, topics, blocks, title, missing] of RECORDED) {
  const f = path.join(DIR, file);
  test('TOP in a recording: ' + file, { skip: fs.existsSync(f) ? false : 'no recording (fixtures/README.md)' }, () => {
    const dec = new ttx.Decoder();
    dec.pushTs(new Uint8Array(fs.readFileSync(f)), pid);
    dec.flush();
    const t = dec.top;
    assert.strictEqual(t.on, topics >= 0);
    if (!t.on) return;
    assert.deepStrictEqual([t.topics().length, t.topics().filter((x) => x.block).length, t.topics().filter((x) => !x.title).length], [topics, blocks, 0]);
    if (title) assert.strictEqual(t.titles[title[0]], title[1]);
    // the pages of the table are those sent, but for subtitles; none has more subpages than it says
    let absent = 0;
    for (let n = 100; n < 900; n++) {
      if (t.btt[n - 100] && !dec.pages[n]) absent++;
      if (dec.pages[n] && !t.btt[n - 100]) assert.ok(dec.pages[n].last.subtitle, n + ' is not in the table');
      const c = t.count(String(n));
      if (c > 0 && c < 10) assert.ok(dec.pages[n] === undefined || dec.pages[n].nsubs <= c, n + ': subpages');
    }
    assert.strictEqual(absent, missing);
  });
}
