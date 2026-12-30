// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// "Mitlesen", the subtitles as a running text beside a smaller picture: the text itself
// (js/readalong.js), the next subtitle ahead of its picture (js/engine/subtitles.js,
// `subtitleNext`), the place of the picture (js/engine/tracks.js), the store (js/state.js) and
// the renderer js/ui/readalong.js on a small stand-in for the DOM.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
global.self = global;
const { FakeClock, setup } = require('./state.helpers.js');
const TRACKS = { channelId: 'h1', video: null, scrambled: false, teletext: true, audio: [{ codec: 'mp2', lang: 'deu', label: 'Deutsch' }], subs: [] };
['js/teletext/ttx.js', 'js/readalong.js', 'js/state.js', 'js/keys.js', 'js/engine/tracks.js', 'js/engine/subtitles.js', 'js/main.js', 'js/ui/util.js', 'js/ui/subtitles.js']
  .forEach((f) => require(path.join('..', f)));
const FTV = global.FTV;
const R = FTV.readalong, A = FTV.ttx.A;
const PLACE = [56, 150, 1096, 616];

// Cells with rows { number: [[colour, text], ...] }, everything else shows the picture.
function cells(rows) {
  const c = { chr: new Uint16Array(1000).fill(0x20), att: new Uint16Array(1000).fill(A.CLEAR) };
  Object.keys(rows).forEach((y) => {
    let x = y * 40 + 2;
    rows[y].forEach(([colour, text]) => {
      for (const ch of text) { c.chr[x] = ch.codePointAt(0); c.att[x] = colour | A.DOUBLE; c.chr[x + 40] = c.chr[x]; c.att[x + 40] = colour | A.DOUBLE | A.LOWER; x++; }
      x++;
    });
  });
  return c;
}
const L = (...l) => l.map((x) => (typeof x === 'string' ? { c: 7, text: x } : { c: x[0], text: x[1] }));

// ---------------------------------------------------------------- the text

test('text: the lines of a page with their colours; the lower half of double height and what is outside a box are not in it', () => {
  assert.deepStrictEqual(R.linesOf(cells({ 20: [[3, 'Ist die  Brücke offen?']], 22: [[6, 'Ja.'], [2, '* Musik *']] })), L([3, 'Ist die Brücke offen?'], [6, 'Ja.'], [2, '* Musik *']));
  assert.deepStrictEqual(R.linesOf(cells({})), []);
});

test('text: what a subtitle adds to the one it takes the place of', () => {
  const f = (a, b) => R.follow(L(...a), L(...b));
  assert.deepStrictEqual(f(['A', 'B'], ['C']), { lines: L('C'), grown: false });
  assert.deepStrictEqual(f(['A', 'B'], ['B', 'C']), { lines: L('C'), grown: false }, 'rolled up');
  assert.deepStrictEqual(f(['A'], ['A', 'B']), { lines: L('B'), grown: false }, 'a line more');
  assert.deepStrictEqual(f(['A', 'Guten'], ['A', 'Guten Abend']), { lines: L('Guten Abend'), grown: true }, 'a word more');
  assert.deepStrictEqual(f(['A', 'Guten'], ['Guten Abend', 'B']), { lines: L('Guten Abend', 'B'), grown: true });
  assert.deepStrictEqual(f(['A', 'B'], ['B']), { lines: [], grown: false }, 'nothing new');
  assert.deepStrictEqual(f(['Ja.'], [[3, 'Ja.']]), { lines: L([3, 'Ja.']), grown: false }, 'another speaker');
});

test('text: paragraphs: one per speaker, divided words put together', () => {
  assert.deepStrictEqual(R.paragraphs(L('Ist die Brücke', 'schon offen?', [3, 'Ja.'])), L('Ist die Brücke schon offen?', [3, 'Ja.']));
  assert.deepStrictEqual(R.paragraphs(L('- Kommst du?', '- Nein.')), L('- Kommst du?', '- Nein.'));
  assert.deepStrictEqual(R.paragraphs(L('Der Donau-', 'dampfer fährt vom Haupt-', 'und Westbahnhof')), L('Der Donaudampfer fährt vom Haupt- und Westbahnhof'));
});

// ---------------------------------------------------------------- the engine's side

test('engine: the first of the waiting subtitles is told ahead, once, with the number of its `subtitle`', () => {
  const clock = new FakeClock(), msgs = [], T = FTV.ttx;
  const subs = FTV.createSubtitles({ ttx: T, now: () => clock.now(), config: { subsMaxMs: 20000 }, due: (pts, at) => ({ at: at + 1000, by: 'test' }),
    emit: (m) => msgs.push(['now', m.n, m.cells]), next: (m) => msgs.push(['next', m.n, m.cells]),
    env: { setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (h) => clock.clearTimeout(h) } });
  const enc = require('./teletext.enc.js');
  const page = (text) => {
    const dec = new T.Decoder();
    enc.page('150', text ? { 22: '\x07\x0B\x0B' + text + '\x0A\x0A' } : {}, { subtitle: true, erase: true, serial: true }).forEach((l) => dec.pushLine(new Uint8Array(l)));
    dec.flush();
    const pg = dec.pages['150'].last;
    pg.pts = null; pg.t = clock.now();
    subs.page(pg);
  };
  const take = () => msgs.splice(0).map((m) => [m[0], m[1], m[2] ? R.linesOf(m[2])[0].text : null]);
  subs.start('c1', '150');
  page('Eins');
  assert.deepStrictEqual(take(), [['next', 1, 'Eins']]);
  page('Eins');
  clock.advance(300); page('');
  clock.advance(300); page('Zwei');
  assert.deepStrictEqual(take(), [], 'it is still the next one');
  clock.advance(400);
  assert.deepStrictEqual(take(), [['now', 1, 'Eins'], ['next', 2, 'Zwei']]);
  clock.advance(300);
  assert.deepStrictEqual(take(), [['now', undefined, null]]);
  subs.clear();
  assert.deepStrictEqual(take(), [['next', undefined, null]], 'the stream broke off');
  clock.advance(5000);
  assert.deepStrictEqual(take(), []);
});

test('engine: every picture format stays inside the place of the picture', () => {
  const d = (format, dar, mode, roi) => { const x = FTV.engineTracks.displayFor(format, dar, mode, roi, PLACE); return [x.method.replace('PLAYER_DISPLAY_MODE_', ''), x.rect]; };
  assert.deepStrictEqual(d(0, [16, 9], 'avplay', true), ['AUTO_ASPECT_RATIO', PLACE]);
  assert.deepStrictEqual(d(1, [4, 3], 'avplay', true), ['FULL_SCREEN', PLACE]);
  assert.deepStrictEqual(d(2, [16, 9], 'avplay', true), ['FULL_SCREEN', PLACE]);
  assert.deepStrictEqual(d(2, [16, 9], 'avplay', false), ['AUTO_ASPECT_RATIO', PLACE]);
  assert.deepStrictEqual(d(0, [4, 3], 'rect', true), ['FULL_SCREEN', [194, 150, 820, 616]]);
  assert.deepStrictEqual(FTV.engineTracks.displayFor(0, [4, 3], 'rect', true).rect, [240, 0, 1440, 1080]);
});

// ---------------------------------------------------------------- the store

const PAGE = { kind: 'teletext', lang: 'deu', langName: 'Deutsch', label: 'Deutsch · Teletext 150', page: '150', text: true };
const DVB = { kind: 'dvb', lang: 'deu', langName: 'Deutsch', label: 'Deutsch', page: '260:1:1', text: true };
function open(subs, o) {
  const t = setup(o);
  let n = 0;
  t.tracks = (list, more) => t.engine.emit('tracks', Object.assign({}, TRACKS, { channelId: t.s().tuned, subs: list }, more || {}));
  t.play = () => t.engine.emit('state', { phase: 'playing', channelId: t.s().tuned });
  t.msg = (type, rows, page) => t.engine.emit(type, { channelId: t.s().tuned, page: page || '150', cells: rows ? cells(rows) : null, n: rows ? n : undefined });
  t.say = (text) => { if (text) n++; t.msg('subtitle', text ? { 22: [[7, text]] } : null); };
  t.rows = (rows) => { n++; t.msg('subtitle', rows); };
  t.next = (text) => { n++; t.msg('subtitleNext', { 22: [[7, text]] }); n--; };
  t.view = () => t.store.readView();
  t.said = () => t.s().said.map((c) => c.lines.map((l) => l.text).join('|'));
  t.selected = () => t.engine.of('selectSubs').map((m) => m.index);
  t.tracks(subs || [PAGE]);
  t.settle();
  t.go = () => { t.press('yellow', 'down', 'ok'); return t; };
  return t;
}

test('store: the menu row opens it, chooses subtitles by itself, and closing puts everything back', () => {
  const t = open([DVB, PAGE]).go();
  assert.deepStrictEqual([t.s().overlay, t.store.screen(), t.store.reading(), t.selected(), t.s().opts.subs], [null, 'read', true, [1], 2]);
  assert.strictEqual(t.view().none, 'Hier läuft der Text mit, sobald gesprochen wird.');
  t.say('Eins');
  assert.ok(t.s().subtitle);
  assert.strictEqual(t.store.subtitle(), null, 'not over the picture as well');
  t.press('back');
  assert.deepStrictEqual([t.store.screen(), t.s().read, t.selected(), t.s().opts.subs, t.s().said], ['tv', null, [1, null], 0, []]);
});

test('store: subtitles that were on stay on, and what they said before is there to read', () => {
  const t = open([DVB, PAGE]);
  t.press('yellow', 'right', 'right', 'back');
  t.say('Eins'); t.say(null); t.say('Zwei');
  t.press('yellow', 'down', 'ok');
  assert.deepStrictEqual([t.said(), t.selected()], [['Eins', 'Zwei'], [0, 1]]);
  t.press('back');
  assert.deepStrictEqual([t.s().opts.subs, t.selected(), !!t.store.subtitle()], [2, [0, 1], true]);
});

test('store: a better choice that turns up later is taken, one of the viewer is not changed', () => {
  const t = open([DVB]).go();
  assert.deepStrictEqual(t.selected(), [0]);
  t.tracks([DVB, Object.assign({}, PAGE, { text: false })], { update: true });
  assert.deepStrictEqual(t.selected(), [0], 'an empty page is no better');
  t.tracks([DVB, PAGE], { update: true });
  assert.deepStrictEqual(t.selected(), [0, 1]);
  t.press('yellow');
  assert.deepStrictEqual(t.store.chanRows()[1].values, ['Deutsch', 'Deutsch · Teletext 150'], 'without "Aus": it is closed in its own way');
  t.press('right', 'back');
  t.tracks([DVB, PAGE], { update: true });
  assert.deepStrictEqual([t.selected(), t.store.screen()], [[0, 1, 0], 'read']);
  t.press('back');
  assert.deepStrictEqual(t.selected(), [0, 1, 0, null]);
});

test('store: with the setting "DVB zuerst" it takes DVB subtitles, also at once when it is changed', () => {
  const t = open([DVB, PAGE], { deps: { settings: { readDvb: true } } }).go();
  assert.deepStrictEqual(t.selected(), [0]);
  t.press('blue');
  while (t.store.setRows()[t.s().setRow].key !== 'readDvb') t.press('down');
  t.press('right');
  assert.deepStrictEqual([t.s().set.readDvb, t.storage.m['ftv.settings'].readDvb, t.selected()], [false, false, [0, 1]]);
  t.press('right');
  assert.deepStrictEqual(t.selected(), [0, 1, 0]);
  // a stream without text gives way to a page with some
  const u = open([Object.assign({}, DVB, { text: false }), PAGE], { deps: { settings: { readDvb: true } } }).go();
  assert.deepStrictEqual(u.selected(), [1]);
});

test('store: the text runs along; a cleared one is past, the same message again is no other', () => {
  const t = open().go();
  t.say('Eins');
  assert.deepStrictEqual([t.view().now, t.view().when], [1, 'läuft mit']);
  t.msg('subtitle', { 22: [[7, 'Eins']] });
  t.say(null);
  assert.deepStrictEqual([t.said(), t.view().now], [['Eins'], 0]);
  t.say('Eins');
  assert.deepStrictEqual(t.said(), ['Eins', 'Eins'], 'said twice');
  t.rows({ 20: [[7, 'Eins']], 22: [[7, 'Zwei']] });
  t.rows({ 20: [[7, 'Zwei']], 22: [[7, 'Drei']] });
  t.rows({ 20: [[7, 'Zwei']], 22: [[7, 'Drei und mehr']] });
  assert.deepStrictEqual(t.said(), ['Eins', 'Eins', 'Zwei', 'Drei und mehr'], 'rolled and grown');
  for (let i = 0; i < 100; i++) t.say('Satz ' + i);
  assert.deepStrictEqual([t.said().length, t.said()[0], t.said()[79]], [80, 'Satz 20', 'Satz 99']);
});

test('store: the next one is shown early unless OK has turned that off, which is stored', () => {
  const t = open().go();
  t.say('Eins'); t.next('Zwei');
  assert.deepStrictEqual([t.view().soon.lines, t.view().soon.id], [L('Zwei'), 2]);
  t.press('ok');
  assert.deepStrictEqual([t.view().soon, t.view().ahead, t.storage.m['ftv.settings'].readAhead], [null, false, false]);
  t.press('ok');
  t.say('Zwei');
  assert.deepStrictEqual([t.view().soon, t.said(), t.s().said[1].id], [null, ['Eins', 'Zwei'], 2]);
  t.next('Drei');
  t.engine.emit('subtitleNext', { channelId: t.s().tuned, page: '150', cells: null });
  assert.strictEqual(t.view().soon, null, 'the stream broke off');
  t.next('Drei');
  t.engine.emit('state', { phase: 'tuning', channelId: t.s().tuned });
  assert.deepStrictEqual([t.view().soon, t.said(), t.view().when], [null, ['Eins', 'Zwei'], 'Schaltet um …']);
});

test('store: reading back with ▲ ▼, to now with OK, at the newest, or after 15 s without a key', () => {
  const t = open().go();
  for (const s of ['Eins', 'Zwei', 'Drei']) { t.say(s); t.clock.advance(4000); }
  t.press('down');
  assert.strictEqual(t.view().isBack, false, 'nothing is after now');
  t.press('up', 'up');
  assert.deepStrictEqual([t.view().focus, t.view().when], [1, 'vor 12 Sekunden']);
  t.press('up');
  assert.strictEqual(t.view().focus, 1, 'the first one');
  t.clock.advance(3000);
  t.say('Vier');
  assert.deepStrictEqual([t.view().focus, t.view().when], [1, 'vor 15 Sekunden'], 'the text does not run away');
  t.press('ok');
  assert.deepStrictEqual([t.view().focus, t.view().ahead, t.view().when], [0, true, 'läuft mit']);
  t.press('up', 'down');
  assert.strictEqual(t.view().focus, 0);
  t.press('up');
  t.clock.advance(14000);
  assert.strictEqual(t.view().focus, 3);
  t.press('left');                               // a key: the time begins anew
  t.clock.advance(14000);
  assert.strictEqual(t.view().focus, 3);
  t.clock.advance(1000);
  assert.strictEqual(t.view().focus, 0);
});

test('store: the size of the letters is stored and has two ends; while the infobar shows, ► is its hint', () => {
  const t = open().go();
  t.press('right', 'right', 'right', 'right');
  assert.deepStrictEqual([t.view().size, t.storage.m['ftv.settings'].readSize], [3, 3]);
  t.press('left', 'left', 'left', 'left', 'left');
  assert.strictEqual(t.view().size, 0);
  t.press('info', 'right');
  assert.deepStrictEqual([t.s().overlay, t.view().size], ['chan', 0]);
  t.press('back');
  assert.strictEqual(t.store.screen(), 'read');
});

test('store: it stays open over a channel change, with the text of the new channel only; radio closes it', () => {
  const t = open().go();
  t.say('Eins');
  t.engine.clear();
  t.press('chup');
  assert.deepStrictEqual([t.store.screen(), t.said(), t.view().none, t.store.reading()], ['read', [], 'Schaltet um …', true]);
  t.play();
  t.tracks([]);
  assert.strictEqual(t.view().none, 'Dieser Sender hat keine Untertitel.');
  t.tracks([PAGE], { update: true });
  assert.deepStrictEqual(t.selected(), [0]);
  t.press('back');
  assert.deepStrictEqual(t.selected(), [0, null]);
  t.press('yellow', 'down', 'ok');
  t.store.zapTo('r1');
  assert.deepStrictEqual([t.s().read, t.store.reading()], [null, false]);
});

test('store: the same channel again keeps the text; the box of an error, a sweep and the exit take the picture back', () => {
  const t = open().go();
  t.say('Eins');
  t.engine.emit('error', { code: 'NO_DATA', detail: '', channelId: t.s().tuned });
  assert.deepStrictEqual([t.store.screen(), t.store.reading()], ['error', false]);
  t.press('ok');
  assert.deepStrictEqual([t.store.screen(), t.said(), t.view().now], ['read', ['Eins'], 0]);
  t.play();
  t.tracks([PAGE]);
  assert.deepStrictEqual(t.selected(), [0, 0]);
  t.engine.emit('state', { phase: 'paused', channelId: t.s().tuned });
  assert.deepStrictEqual([t.store.screen(), t.store.reading()], ['tv', false]);
  t.play();
  assert.strictEqual(t.store.reading(), true);
  t.store.setVisible(false);
  t.store.setVisible(true);
  assert.strictEqual(t.store.reading(), true);
  t.press('exit', 'right', 'ok');
  assert.deepStrictEqual([t.s().read, t.s().said], [null, []]);
});

test('store: subtitles that cannot be read are said; other keys do what they do in the picture', () => {
  const t = open().go();
  t.engine.emit('subtitle', { channelId: t.s().tuned, page: '150', cells: null, error: 'http 404' });
  assert.deepStrictEqual([t.s().opts.subs, t.view().none], [0, 'Die Untertitel kommen gerade nicht an.']);
  t.press('d5');
  assert.deepStrictEqual([t.store.screen(), t.s().digits], ['tv', '5']);
  t.press('back');
  assert.strictEqual(t.store.screen(), 'read');
  t.press('guide', 'back');
  assert.strictEqual(t.store.screen(), 'read');
});

test('store: pictures among what can be read back are held to 8 MB', () => {
  const t = open([DVB]).go();
  for (let n = 1; n <= 10; n++) {
    t.engine.emit('subtitle', { channelId: t.s().tuned, page: DVB.page, cells: null, n, picture: { width: 1920, height: 1080, area: [0, 0, 1920, 1080], regions: [{ x: 0, y: 0, w: 1920, h: 1000, pix: new Uint8Array(1920000), pal: new Uint32Array(1) }] } });
  }
  assert.deepStrictEqual(t.s().said.map((c) => c.id), [7, 8, 9, 10]);
});

test('keys: held ▲ goes on reading back, held ◄ ► do not repeat', () => {
  const t = open().go();
  ['Eins', 'Zwei', 'Drei', 'Vier'].forEach(t.say);
  const on = {};
  const detach = FTV.keys.attach({ addEventListener: (n, f) => { on[n] = f; }, removeEventListener() {} }, t.store, { now: () => 0 });
  const down = (key, repeat) => on.keydown({ key, keyCode: 0, repeat, target: { tagName: 'BODY' }, preventDefault() {} });
  down('ArrowUp', false); down('ArrowUp', true); down('ArrowUp', true);
  assert.strictEqual(t.view().focus, 1);
  down('ArrowRight', false); down('ArrowRight', true);
  assert.strictEqual(t.view().size, 2);
  detach();
});

// ---------------------------------------------------------------- the renderers

function node(id) {
  const el = { id, className: '', textContent: '', style: { setProperty() {} }, children: [], parentNode: null, offsetHeight: 40, clientHeight: 500, clientWidth: 600, classes: new Set() };
  el.classList = { add: (c) => el.classes.add(c), remove: (c) => el.classes.delete(c), toggle: (c, on) => (on ? el.classes.add(c) : el.classes.delete(c)), contains: (c) => el.classes.has(c) };
  Object.defineProperty(el, 'firstChild', { get: () => el.children[0] || null });
  Object.defineProperty(el, 'offsetTop', { get: () => (el.parentNode ? el.parentNode.children.indexOf(el) * 40 : 0) });
  el.removeChild = (c) => { el.children.splice(el.children.indexOf(c), 1); c.parentNode = null; };
  el.insertBefore = (c, ref) => { if (c.parentNode) c.parentNode.removeChild(c); el.children.splice(ref ? el.children.indexOf(ref) : el.children.length, 0, c); c.parentNode = el; };
  el.appendChild = (c) => el.insertBefore(c, null);
  return el;
}
function renderer(file, name, t, engine) {
  const els = {}, reg = {}, was = FTV.ui.register;
  const doc = { createElement: () => node(''), documentElement: node('html') };
  FTV.ui.register = (n, init) => { reg[n] = init; };
  try { delete require.cache[require.resolve(path.join('..', file))]; require(path.join('..', file)); } finally { FTV.ui.register = was; }
  const draw = reg[name]({ store: t.store, engine: engine || null, doc, byId: (id) => (els[id] = els[id] || node(id)) });
  let prev = null;
  return { els, draw: () => { draw(t.s(), prev); prev = t.s(); } };
}

test('renderer: one element per subtitle, which stays the same from pale to now to past', () => {
  const t = open().go(), r = renderer('js/ui/readalong.js', 'readalong', t);
  const seen = () => r.els['read-track'].children.map((el) => [el.children.map((c) => c.textContent).join('/'), [...el.classes].filter((c) => /^is-/.test(c)).join()]);
  r.draw();
  assert.ok(r.els['ov-read'].classes.has('is-on') && r.els['ov-readprog'].classes.has('is-on'));
  assert.strictEqual(r.els['read-none'].textContent, 'Hier läuft der Text mit, sobald gesprochen wird.');
  t.say('Eins'); t.next('Zwei');
  r.draw();
  const two = r.els['read-track'].children[1];
  assert.deepStrictEqual(seen(), [['Eins', 'is-now'], ['Zwei', 'is-next']]);
  assert.strictEqual(r.els['read-track'].style.transform, 'translateY(290px)');      // 0.62 of 500, less half a line
  t.say('Zwei');
  r.draw();
  assert.strictEqual(r.els['read-track'].children[1], two);
  assert.deepStrictEqual(seen(), [['Eins', ''], ['Zwei', 'is-now']]);
  t.say(null);
  t.press('up');
  r.draw();
  assert.deepStrictEqual(seen(), [['Eins', 'is-focus'], ['Zwei', 'is-gone']]);
  assert.deepStrictEqual([r.els['read-ok'].textContent, r.els['read-when'].classes.has('is-back')], ['Zu jetzt', true]);
  t.rows({ 22: [[3, 'Bei dem Wetter?']] });
  t.rows({ 22: [[3, 'Bei dem Wetter? Nein.']] });
  r.draw();
  assert.deepStrictEqual([seen()[2][0], r.els['read-track'].children[2].children[0].className], ['Bei dem Wetter? Nein.', 'read-c3']);
  t.press('back');
  r.draw();
  assert.deepStrictEqual([r.els['ov-read'].classes.has('is-on'), r.els['read-track'].children.length], [false, 0]);
});

test('renderer: the engine is told where the picture goes, with the format and once per change', () => {
  const t = open(), sent = [];
  const r = renderer('js/ui/backdrop.js', 'backdrop', t, { videoPlane: true, send: (type, p) => sent.push([type, p]) });
  r.draw();
  t.go();
  r.draw();
  t.say('Eins');
  r.draw();
  t.press('chup');
  r.draw();                                      // small also while tuning, so the next picture opens small
  t.press('back');
  r.draw();
  assert.deepStrictEqual(sent, [['setFormat', { format: 0 }], ['setFormat', { format: 0, place: PLACE }], ['setFormat', { format: 0 }]]);
});
