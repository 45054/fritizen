// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// The teletext screen and the channel menu: the store's logic (js/state.js, `ttx`), the
// renderers js/ui/chan.js and js/ui/teletext.js, the partial drawing (js/teletext/draw.js) and
// the teletext rows of the technical page. Real store, mock engine with its sample pages, fake
// DOM built from the ids in index.html; the decoder and the viewer have test/teletext.test.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
global.self = global;   // the browser scripts share one FTV namespace through `self`
const { FakeClock, FakeEngine, fixture } = require('./state.helpers.js');
['js/teletext/ttx.js', 'js/teletext/draw.js', 'js/state.js', 'js/keys.js', 'js/engine.mock.js', 'js/main.js', 'js/ui/util.js', 'js/ui/marks.js',
  'js/ui/osd.js', 'js/ui/chan.js', 'js/ui/teletext.js', 'js/ui/diag.js'].forEach((f) => require(path.join('..', f)));
const FTV = global.FTV;
const X = FTV.ttx;
const { ts, page, PID } = require('./teletext.enc.js');
const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

// A 2D context that keeps the calls the renderer makes.
function fakeContext() {
  const g = { calls: [] };
  ['save', 'restore', 'beginPath', 'rect', 'clip', 'clearRect', 'fillRect', 'strokeRect', 'fillText', 'setTransform', 'scale', 'translate', 'transform']
    .forEach((n) => { g[n] = (...a) => { g.calls.push([n].concat(a)); }; });
  g.measureText = () => ({ width: 18 });
  g.of = (n) => g.calls.filter((c) => c[0] === n);
  return g;
}

function fakeDoc() {
  const els = {};
  const writes = [];
  function make(id) {
    const kids = {};
    const el = {
      id, children: [], style: { setProperty() {} }, classes: new Set(), width: 0, height: 0,
      classList: { toggle(c, on) { writes.push(id + ' class ' + c); if (on) el.classes.add(c); else el.classes.delete(c); } },
      querySelector: (sel) => kids[sel] || (kids[sel] = make(id + ' ' + sel))
    };
    let text = '';
    Object.defineProperty(el, 'textContent', { get: () => text, set: (v) => { writes.push(id + ' text'); text = v; } });
    let tf = '';
    Object.defineProperty(el.style, 'transform', { get: () => tf, set: (v) => { writes.push(id + ' transform'); tf = v; } });
    return el;
  }
  HTML.replace(/\sid="([^"]+)"/g, (m, id) => { els[id] = make(id); return m; });
  for (let i = 0; i < 4; i++) els['ib-chips'].children.push(make('ib-chip-' + i));
  for (let i = 0; i < 5; i++) els['ib-marks'].children.push(make('ib-mark-' + i));
  const g = fakeContext();
  els['ttx-page'].getContext = () => g;
  return { els, g, writes, getElementById: (id) => els[id] || null };
}

function setup(opts) {
  opts = opts || {};
  const clock = new FakeClock();
  const timing = { now: () => clock.now(), setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id) };
  const engine = opts.engine || FTV.createMockEngine(Object.assign({ random: () => 0.5 }, timing));
  const sent = [];
  const send = engine.send;
  engine.send = function (type, payload) { if (type === 'teletext') sent.push(payload); return send.apply(engine, arguments); };
  const store = FTV.createStore(Object.assign({ engine, settings: opts.settings || {} }, timing));
  const doc = fakeDoc();
  if (opts.fonts) doc.fonts = opts.fonts;
  FTV.app = null;
  const app = FTV.boot({ doc, engine, store, attachKeys: false, platform: false });
  if (opts.engine) {
    engine.emit('channels', fixture());
    engine.emit('state', { phase: 'playing', channelId: store.getState().tuned });
  }
  clock.advance(8000);
  FTV.ui.ttxDraws.full = { n: 0, ms: 0, max: 0 };
  FTV.ui.ttxDraws.part = { n: 0, ms: 0, max: 0 };
  const t = {
    clock, engine, store, doc, sent, g: doc.g, e: doc.els,
    s: () => store.getState(), x: () => store.getState().ttx,
    press: (...k) => k.forEach((key) => store.press(key)),
    on: (id) => doc.els[id].classes.has('is-on'), has: (id, c) => doc.els[id].classes.has(c), text: (id) => doc.els[id].textContent,
    open() { t.press('right', 'right', 'ok'); assert.strictEqual(t.s().overlay, 'ttx'); },
    // the digits of a page number, one after the other
    page(no) { t.press(...no.split('').map((d) => 'd' + d)); },
    byNum: (num) => Object.keys(t.s().channels).filter((id) => t.s().channels[id].num === num)[0],
    done() { app.destroy(); if (engine.mock) engine.mock.reset(); }
  };
  return t;
}

// The fake engine with a teletext reader that only does what the test says.
function byHand(opts) {
  const engine = new FakeEngine();
  const tt = { channelId: 'h1', state: 'wait', store: new X.Decoder() };
  engine.teletext = () => tt;
  const t = setup(Object.assign({ engine }, opts || {}));
  engine.emit('tracks', { channelId: 'h1', audio: [], subs: [], teletext: true, scrambled: false });
  t.tt = tt;
  // whole pages: the last one counts as received too
  t.push = (lines) => { tt.store.pushTs(new Uint8Array(ts(lines)), PID); tt.store.flush(); };
  t.say = (state, clock) => { tt.state = state; engine.emit('teletext', { channelId: 'h1', state, pages: tt.store.list.length, clock: clock || '', detail: '' }); };
  return t;
}

// ---- store ------------------------------------------------------------------------------------

test('teletext: opens on page 100 out of the channel menu, asks the engine, and tells it when it closes', () => {
  const t = setup();
  assert.deepStrictEqual(t.sent, [], 'nothing is read before the screen opens');
  t.open();
  assert.deepStrictEqual(t.sent, [{ on: true, page: '100' }]);
  assert.deepStrictEqual([t.store.screen(), t.x().status, t.x().page, t.x().found], ['ttx', 'wait', '100', false]);
  assert.strictEqual(t.s().phase, 'playing', 'the picture goes on');
  t.clock.advance(1000);
  assert.deepStrictEqual([t.x().status, t.x().page, t.x().found, t.x().bar.next], ['on', '100', true, '101']);
  t.press('back');
  assert.deepStrictEqual([t.s().overlay, t.x(), t.s().osd], [null, null, false]);
  assert.deepStrictEqual(t.sent[1], { on: false });
  assert.strictEqual(t.engine.teletext().state, 'off');
  // again: page 100, not the page of the last time
  t.open();
  t.page('101');
  t.press('back');
  assert.strictEqual(t.s().overlay, null, 'Zurück closes on every page, at once');
  t.open();
  assert.strictEqual(t.x().page, '100');
  t.done();
});

test('teletext: the six base keys follow a page number, step, hold a subpage and enter a number', () => {
  const t = setup();
  t.open();
  t.clock.advance(3000);
  assert.strictEqual(t.x().bar.focus, '');
  t.press('down', 'ok');                         // second number of the page: 170
  assert.strictEqual(t.x().page, '170');
  assert.match(t.x().bar.sub, /^\d\/3$/);
  t.press('up', 'right', 'ok');                  // from "next" to the subpage
  assert.deepStrictEqual([t.x().bar.focus, t.x().bar.held], ['sub', true]);
  t.press('right', 'right', 'ok');
  assert.deepStrictEqual([t.store.screen(), t.x().entry], ['ttxnum', { digits: '170', pos: 0 }]);
  t.press('up', 'right', 'up', 'up', 'up');      // 2 0 0
  assert.deepStrictEqual(t.x().entry, { digits: '200', pos: 1 });
  t.press('ok');
  assert.deepStrictEqual([t.store.screen(), t.x().page, t.x().entry], ['ttx', '200', null]);
  t.press('up', 'right');
  assert.deepStrictEqual([t.x().bar.focus, t.x().bar.index], ['index', '100']);
  t.press('ok');
  assert.deepStrictEqual([t.x().page, t.s().overlay], ['100', 'ttx']);
  t.press('d2', 'back');
  assert.deepStrictEqual([t.s().overlay, t.x().entry], ['ttx', null], 'out of the entry first');
  t.press('back');
  assert.strictEqual(t.s().overlay, null);
  t.done();
});

// The mock's channel with TOP tables: teletext open, every page received.
function withTop() {
  const t = setup();
  t.store.zapTo(t.byNum(2));
  t.clock.advance(8000);
  t.press('right', 'right', 'ok');
  t.clock.advance(6000);
  assert.deepStrictEqual([t.x().page, t.x().found, !!t.x().bar.topics], ['100', true, true]);
  return t;
}

test('teletext with TOP tables: topics before and after the page, and the overview, with the six base keys', () => {
  const t = withTop();
  t.press('up', 'right');                        // from "next" to the next topic
  assert.deepStrictEqual([t.x().bar.focus, t.x().bar.topics.next.title], ['tnext', 'Nachrichten']);
  t.press('ok', 'ok');
  assert.deepStrictEqual([t.x().page, t.x().bar.focus, t.x().bar.topics.prev.title], ['110', 'tnext', 'Nachrichten']);
  t.press('right', 'ok');
  assert.deepStrictEqual([t.store.screen(), t.x().toc], ['ttxtoc', { block: '100', group: '' }]);
  t.press('down', 'right', 'down');
  assert.deepStrictEqual(t.x().toc, { block: '101', group: '120' });
  t.press('back');
  assert.deepStrictEqual([t.store.screen(), t.x().page, t.x().toc], ['ttx', '110', null], 'Zurück: to the page');
  t.press('ok', 'down', 'down', 'ok');
  assert.deepStrictEqual([t.x().page, t.x().toc, /^[123]\/3$/.test(t.x().bar.sub)], ['170', null, true]);
  t.press('up', 'right', 'right', 'right', 'ok', 'd2');
  assert.deepStrictEqual([t.store.screen(), t.x().entry], ['ttxnum', { digits: '200', pos: 1 }], 'a digit: the number entry');
  t.press('back', 'back');
  assert.strictEqual(t.s().overlay, null);
  t.done();
});

test('teletext: CH steps through the pages and does not change the channel; keys without a meaning do nothing', () => {
  const t = setup();
  t.open();
  t.clock.advance(3000);
  const tuned = t.s().tuned;
  t.press('chup');
  assert.strictEqual(t.x().page, '101');
  t.press('chdown', 'chdown');
  assert.deepStrictEqual([t.x().page, t.s().tuned], ['400', tuned]);
  t.press('blue');
  assert.strictEqual(t.x().page, '300', 'the page of the blue word');
  const before = t.s();
  t.press('info', 'guide', 'list', 'diag', 'd9', 'd0');
  assert.strictEqual(t.s(), before);
  t.done();
});

test('teletext: a page that is not sent stays "searched for" and can be left', () => {
  const t = setup();
  t.open();
  t.clock.advance(3000);
  t.page('899');
  t.clock.advance(60000);
  assert.deepStrictEqual([t.x().page, t.x().found, t.x().status, t.s().overlay], ['899', false, 'on', 'ttx']);
  t.press('back');
  assert.strictEqual(t.s().overlay, null);
  t.done();
});

test('teletext: flashing letters switch the state 650/350 ms, only while the page has some', () => {
  const t = byHand();
  t.open();
  t.push(page('100', { 3: 'ruhig' }).concat(page('200', { 3: '\x08\x01Eilmeldung' }), page('300', {})));
  t.say('on', '12:00:00');
  const timers = t.clock.pending;
  t.page('200');
  assert.deepStrictEqual([t.x().found, t.x().dark, t.clock.pending], [true, false, timers + 1]);
  t.clock.advance(649);
  assert.strictEqual(t.x().dark, false);
  t.clock.advance(1);
  assert.strictEqual(t.x().dark, true);
  t.clock.advance(350);
  assert.strictEqual(t.x().dark, false);
  t.clock.advance(650);
  t.page('100');                                 // shown, no timer
  assert.deepStrictEqual([t.x().page, t.x().dark, t.clock.pending], ['100', false, timers]);
  t.page('200');
  t.press('back');
  assert.deepStrictEqual([t.s().overlay, t.clock.pending], [null, timers], 'no timer is left behind');
  t.done();
});

test('teletext: no teletext and a broken reading are messages with one button', () => {
  const t = byHand();
  t.open();
  t.say('none');
  assert.deepStrictEqual([t.x().status, t.s().overlay], ['none', 'ttx']);
  assert.ok(t.on('ov-ttx') && t.has('ov-ttx', 'is-msg'));
  assert.deepStrictEqual([t.text('ttx-msg-title'), t.text('ttx-msg-text'), t.text('ttx-msg-btn')],
    ['Kein Teletext', 'Dieser Sender sendet zurzeit keinen Teletext.', 'Schließen']);
  t.press('up', 'right', 'd1', 'chup');
  assert.strictEqual(t.x().entry, null);
  t.press('ok');
  assert.strictEqual(t.s().overlay, null);

  t.open();
  t.say('error');
  assert.deepStrictEqual([t.text('ttx-msg-title'), t.text('ttx-msg-btn')], ['Teletext nicht lesbar', 'Neu versuchen']);
  t.sent.length = 0;
  t.press('ok');
  assert.deepStrictEqual([t.sent, t.x().status, t.has('ov-ttx', 'is-msg')], [[{ on: true, page: '100' }], 'wait', false]);
  t.say('error');
  t.press('back');
  assert.strictEqual(t.s().overlay, null);
  t.done();
});

test('teletext: leaves with the reading, a channel change, an error, hiding and the exit question', () => {
  const ways = {
    off: (t) => t.say('off'),
    zap: (t) => t.store.zapTo('h5'),
    error: (t) => t.engine.emit('error', { code: 'NO_DATA', detail: '', channelId: 'h1' }),
    hide: (t) => t.store.setVisible(false),
    exit: (t) => t.press('exit')
  };
  for (const way of Object.keys(ways)) {
    const t = byHand();
    t.open();
    t.sent.length = 0;
    ways[way](t);
    assert.deepStrictEqual([t.x(), t.sent, t.on('ov-ttx')], [null, [{ on: false }], false], way);
    assert.strictEqual(t.s().overlay, way === 'exit' ? 'exit' : null, way);
    // a late message of the reading changes nothing
    const s = t.s();
    t.say('on', '12:00:00');
    assert.strictEqual(t.s(), s, way);
    t.done();
  }
});

test('teletext: hide and return with the mock engine: the infobar, no teletext', () => {
  const t = setup();
  t.open();
  t.clock.advance(2000);
  t.store.setVisible(false);
  t.clock.advance(5000);
  assert.strictEqual(t.engine.teletext().state, 'off');
  t.store.setVisible(true);
  t.clock.advance(2000);
  assert.deepStrictEqual([t.s().overlay, t.s().phase, t.s().osd], [null, 'playing', true]);
  t.done();
});

test('teletext: an engine that has none closes the menu and says so', () => {
  const engine = new FakeEngine();
  engine.teletext = () => ({ channelId: null, state: 'off', store: null });
  const t = setup({ engine });
  engine.emit('tracks', { channelId: 'h1', audio: [], subs: [], teletext: true, scrambled: false });
  t.press('right', 'right', 'ok');
  assert.deepStrictEqual([t.s().overlay, t.x(), t.s().toast], [null, null, 'Teletext ist gerade nicht verfügbar']);
  assert.deepStrictEqual(t.sent, [{ on: true, page: '100' }, { on: false }]);
  t.done();
});

test('keys: held ◄ ► repeat on a teletext page, not in the channel menu', () => {
  const t = setup();
  t.open();
  t.clock.advance(3000);
  const listeners = {};
  let now = 1000;
  const detach = FTV.keys.attach({ addEventListener: (n, f) => { listeners[n] = f; }, removeEventListener() {} }, t.store, { now: () => now });
  const ev = (key, repeat) => ({ key, keyCode: 0, repeat, ctrlKey: false, altKey: false, metaKey: false, target: { tagName: 'BODY' }, preventDefault() {} });
  const right = (n) => { for (let i = 0; i < n; i++) { listeners.keydown(ev('ArrowRight', i > 0)); now += 200; } listeners.keyup(ev('ArrowRight', false)); };
  right(4);
  assert.strictEqual(t.x().focus, 4);
  t.press('back', 'right', 'right', 'down', 'down', 'down');
  assert.strictEqual(t.store.chanRows()[t.store.chanIndex()].key, 'audio');
  right(4);
  assert.strictEqual(t.s().opts.audio, 1, 'one step however long it is held');
  detach();
  t.done();
});

// ---- renderers --------------------------------------------------------------------------------

test('channel menu: the renderer shows the rows, writes only what a key changes, nothing while closed', () => {
  const t = setup();
  const mine = () => t.doc.writes.filter((w) => /^(ov-chan|chan-)/.test(w));
  const label = (i) => t.e['chan-row-' + i].querySelector('.opt-label').textContent;
  const val = (i) => t.e['chan-row-' + i].querySelector('.opt-val').textContent;
  t.doc.writes.length = 0;
  t.press('right');
  t.clock.advance(1000);
  assert.deepStrictEqual(mine(), []);
  t.press('right');
  assert.ok(t.on('ov-chan') && t.on('ov-infobar') && t.has('ov-infobar', 'is-menu') && !t.has('ov-infobar', 'has-more'));
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5].map(label), ['Teletext', 'Untertitel', 'Mitlesen', 'Audiospur', 'Bildformat', 'Favorit']);
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5].map(val), ['', 'Aus', '', 'Deutsch · MP2', 'Automatisch', 'Nein']);
  assert.ok(t.has('chan-row-0', 'is-go') && t.has('chan-row-0', 'is-sel'));
  t.doc.writes.length = 0;
  t.press('down');
  assert.deepStrictEqual(mine().sort(), ['chan-focus transform', 'chan-row-0 class is-sel', 'chan-row-1 class is-sel']);
  t.doc.writes.length = 0;
  t.press('right');
  assert.deepStrictEqual(mine(), ['chan-row-1 .opt-val text']);
  assert.strictEqual(val(1), 'Deutsch');
  t.doc.writes.length = 0;
  t.clock.advance(65000);                        // figures and a minute go by
  assert.deepStrictEqual(mine(), []);
  t.press('back');
  assert.ok(!t.on('ov-chan') && !t.on('ov-infobar'));
  // a channel with one sound track and nothing else: two rows
  t.store.zapTo(t.byNum(27));
  t.clock.advance(3000);
  t.press('right');
  assert.deepStrictEqual([0, 1, 2, 3, 4].map((i) => t.has('chan-row-' + i, 'is-off')), [false, false, true, true, true]);
  assert.deepStrictEqual([label(0), label(1)], ['Bildformat', 'Favorit']);
  t.done();
});

test('teletext screen: the page is drawn once, then only the rows that change', () => {
  const t = byHand();
  const d = FTV.ui.ttxDraws;
  t.open();
  assert.ok(t.on('ov-ttx') && !t.on('ov-infobar') && !t.on('ov-chan'));
  assert.deepStrictEqual([t.e['ttx-page'].width, t.e['ttx-page'].height], [1224, 924]);
  assert.deepStrictEqual([d.full.n, d.part.n], [1, 0]);
  t.push(page('100', { 5: 'Nachrichten 110', 9: 'Sport 200' }).concat(page('110', {}), page('200', {})));
  t.say('on', '12:00:00');
  const n = d.full.n + d.part.n;
  // the same again: a state without a change draws nothing
  t.say('on', '12:00:00');
  assert.strictEqual(d.full.n + d.part.n, n);
  // the clock: the top row, and the one below that its letters may reach into
  t.g.calls.length = 0;
  t.tt.store.clock = X.newCells().chr.slice(0, 8).map((_, i) => '12:00:01'.charCodeAt(i));
  t.say('on', '12:00:01');
  assert.strictEqual(d.full.n + d.part.n, n + 1);
  assert.deepStrictEqual(t.g.of('rect').map((c) => c.slice(1)), [[0, 0, 1224, 48], [0, 48, 1224, 36]]);
  assert.ok(t.g.of('fillText').length <= 40);
  // the focus: the rows around both places (row 5 and row 9)
  t.g.calls.length = 0;
  t.press('down');
  assert.deepStrictEqual(t.g.of('rect').map((c) => (c[2] - 12) / 36), [4, 5, 6, 8, 9, 10]);
  // the bar: no page row but the one the focus leaves
  t.press('down');
  const m = d.full.n + d.part.n;
  t.press('right');
  assert.deepStrictEqual([t.has('ttx-next', 'is-sel'), t.has('ttx-index', 'is-sel'), d.full.n + d.part.n], [false, true, m]);
  t.press('back');
  assert.ok(!t.on('ov-ttx'));
  assert.deepStrictEqual([t.e['ttx-page'].width, t.e['ttx-page'].height], [0, 0], 'no picture is kept');
  t.done();
});

test('teletext screen: while a page is searched the number of pages is drawn once a second', () => {
  const t = byHand();
  const time = (s) => { t.tt.store.clock = X.newCells().chr.slice(0, 8).map((_, i) => s.charCodeAt(i)); };
  const says = () => (t.g.of('fillText').map((c) => c[1]).join('').match(/\d+Seitenempfangen/g) || []).pop();
  t.open();
  t.push(page('200', {}).concat(page('201', {})));
  time('12:00:00');
  t.say('on', '12:00:00');
  assert.strictEqual(says(), '2Seitenempfangen');
  t.g.calls.length = 0;
  for (const no of ['202', '203', '204']) { t.push(page(no, {})); time('12:00:00'); t.say('on', '12:00:00'); }
  assert.deepStrictEqual(t.g.of('rect').filter((c) => c[2] > 84), [], 'the header at most');
  time('12:00:01');
  t.say('on', '12:00:01');
  assert.strictEqual(says(), '5Seitenempfangen');
  t.done();
});

test('teletext screen: bar, number entry and the page being searched', () => {
  const t = setup();
  t.open();
  t.clock.advance(3000);
  assert.deepStrictEqual([t.text('ttx-prev-no'), t.text('ttx-next-no'), [0, 1, 2].map((i) => t.text('ttx-d' + i)).join('')], ['400', '101', '100']);
  assert.ok(t.has('ttx-sub', 'is-off'));
  assert.strictEqual(t.text('ttx-index-no'), '100');
  t.page('170');
  assert.ok(!t.has('ttx-sub', 'is-off'));
  assert.match(t.text('ttx-sub-no'), /^\d\/3$/);
  t.press('up', 'right', 'ok');                  // from "next" to the subpage
  assert.match(t.text('ttx-sub-no'), /^\d\/3 · hält$/);
  t.press('d3');
  assert.ok(t.has('ov-ttx', 'is-entry') && t.has('ttx-d1', 'is-sel') && !t.has('ttx-d0', 'is-sel'));
  assert.ok(!t.has('ttx-sub', 'is-sel'), 'the marker is on the digit only');
  t.press('back');
  assert.ok(!t.has('ov-ttx', 'is-entry') && !t.has('ttx-d1', 'is-sel') && t.has('ttx-sub', 'is-sel'));
  t.g.calls.length = 0;
  t.page('899');
  const drawn = t.g.of('fillText').map((c) => c[1]).join('');
  assert.ok(drawn.includes('Seite899wirdgesucht'), drawn);
  assert.ok(/8Seitenempfangen/.test(drawn), drawn);
  t.done();
});

test('teletext screen with TOP tables: the bar and the overview', () => {
  const t = withTop();
  assert.ok(t.has('ov-ttx', 'is-top') && !t.has('ov-ttx', 'is-toc'));
  assert.deepStrictEqual(['ttx-tprev-no', 'ttx-tprev-name', 'ttx-prev-no', 'ttx-next-no', 'ttx-tnext-no', 'ttx-tnext-name'].map(t.text),
    ['790', 'Hilfe', '790', '101', '101', 'Nachrichten']);
  t.press('up', 'right');
  assert.ok(t.has('ttx-tnext', 'is-sel') && !t.has('ttx-next', 'is-sel'));
  t.press('right');
  assert.ok(t.has('ttx-toc', 'is-sel'));
  t.g.calls.length = 0;
  t.press('ok');
  assert.ok(t.has('ov-ttx', 'is-toc'));
  const drawn = t.g.of('fillText').map((c) => c[1]).join('');
  assert.ok(/100Startseite/.test(drawn) && /777Untertitel/.test(drawn), drawn);
  assert.deepStrictEqual(t.g.of('strokeRect'), [], 'no ring: it would reach into the rows beside it');
  // a step: the rows of both places and what the right column has now
  t.g.calls.length = 0;
  const part = FTV.ui.ttxDraws.part.n;
  t.press('down');
  assert.strictEqual(FTV.ui.ttxDraws.part.n, part + 1);
  assert.deepStrictEqual(t.g.of('rect').map((c) => (c[2] ? (c[2] - 12) / 36 : 0)), [0, 1, 2, 3, 4, 5, 6]);
  t.press('back');
  assert.ok(!t.has('ov-ttx', 'is-toc') && t.has('ttx-toc', 'is-sel'));
  // another channel, without the tables: the bar as it always was
  t.press('back');
  t.store.zapTo(t.byNum(1));
  t.clock.advance(8000);
  t.open();
  t.clock.advance(3000);
  assert.ok(!t.has('ov-ttx', 'is-top'));
  assert.strictEqual(t.x().bar.topics, null);
  t.press('up', 'right');
  assert.ok(t.has('ttx-index', 'is-sel'));
  t.done();
});

test('teletext screen: waits for its font, and does not draw after it was closed', async () => {
  let there;
  const asked = [];
  const fonts = { load: (f) => { asked.push(f); return new Promise((ok) => { there = ok; }); } };
  const t = byHand({ fonts });
  const d = FTV.ui.ttxDraws;
  t.open();
  assert.deepStrictEqual([asked, d.full.n], [['500 30px "JetBrains Mono"'], 0]);
  t.press('back');
  there();
  await Promise.resolve(); await Promise.resolve();
  assert.strictEqual(d.full.n, 0);
  t.open();
  assert.deepStrictEqual([asked.length, d.full.n], [1, 1]);
  t.done();
});

test('ttxDirtyRows: changed letters, flashing rows on a flip, a moved ring, each with its neighbours', () => {
  const rows = new Uint8Array(25);
  const one = () => Object.assign(X.newCells(), { focus: null, dark: false });
  const dirty = (a, b) => { const n = FTV.ui.ttxDirtyRows(a, b, rows); return [n, Array.from(rows).map((x, i) => (x ? i : -1)).filter((i) => i >= 0)]; };
  const a = one(), b = one();
  assert.deepStrictEqual(dirty(a, b), [0, []]);
  b.chr[3 * 40 + 39] = 65; b.att[7 * 40] ^= 1;
  assert.deepStrictEqual(dirty(a, b), [6, [2, 3, 4, 6, 7, 8]]);
  const c = one(), d = one();
  c.att[9 * 40 + 5] |= X.A.FLASH; d.att[9 * 40 + 5] |= X.A.FLASH; d.dark = true;
  assert.deepStrictEqual(dirty(c, d), [3, [8, 9, 10]]);
  const e = one(), f = one();
  e.focus = { row: 0, col: 1, len: 3 }; f.focus = { row: 24, col: 1, len: 3 };
  assert.deepStrictEqual(dirty(e, f), [4, [0, 1, 23, 24]]);
  f.focus = { row: 0, col: 1, len: 3 };
  assert.deepStrictEqual(dirty(e, f), [0, []], 'the same place in a new object');
});

test('draw: with `rows` everything is cut to them, and the clip is taken off again', () => {
  const cells = X.newCells();
  for (let i = 0; i < 1000; i++) cells.chr[i] = 65 + Math.floor(i / 40);
  const o = { cw: 30, ch: 36, ox: 12, oy: 12, family: 'monospace', flashOff: false, focus: null, rows: null };
  const whole = fakeContext();
  FTV.ttxDraw(whole, cells, Object.assign({}, o));
  assert.strictEqual(whole.of('fillText').length, 1000);
  assert.strictEqual(whole.of('clip').length, 0);
  const rows = new Uint8Array(25);
  rows[10] = 1;
  const part = fakeContext();
  FTV.ttxDraw(part, cells, Object.assign({}, o, { rows }));
  assert.deepStrictEqual(part.of('rect').map((c) => c.slice(1)), [[0, 12 + 360, 1224, 36]]);
  // its own letters and those of the neighbours, which may reach over
  assert.deepStrictEqual(Array.from(new Set(part.of('fillText').map((c) => c[1]))), ['J', 'K', 'L']);
  assert.strictEqual(part.of('save').length, part.of('restore').length);
});

test('technical page: the teletext rows come with the first opening; the page is away under the teletext', () => {
  const t = setup({ settings: { diag: true } });
  assert.ok(t.on('ov-diag') && !t.has('ov-diag', 'has-ttx'));
  t.open();
  assert.ok(!t.on('ov-diag'));
  t.clock.advance(3000);
  t.press('back');
  assert.ok(t.on('ov-diag') && t.has('ov-diag', 'has-ttx'));
  // the mock engine has no figures of a reading: dashes; the draws are the screen's own
  assert.deepStrictEqual([21, 22, 23].map((i) => t.text('diag-v' + i)), ['–', '–', '–']);
  assert.match(t.text('diag-v24'), /^\d+× · Mittel [\d,]+ ms · längste [\d,]+ ms$/);
  t.done();
});

test('technical page: the figures of the real engine, of the open or of the last reading', () => {
  const s = FTV.createStore({ engine: null }).getState();
  const v = (tt) => FTV.ui.techValues(s, null, tt).slice(21);
  assert.deepStrictEqual(v(), ['–', '–', '–', '–', '–']);
  assert.deepStrictEqual(v({ snap: null, draws: { full: { n: 0, ms: 0, max: 0 } } }), ['–', '–', '–', '–', '–']);
  const r = { lines: 5120, bytes: 1234567, ms: 20000, decodeMs: 90, maxSecMs: 12.5, lastSec: { ms: 3 }, firstPageMs: 420, page100Ms: 8300,
    errors: [], store: { pages: 612 } };
  const draws = { full: { n: 4, ms: 50, max: 21.4 }, part: { n: 100, ms: 95, max: 3.25 } };
  assert.deepStrictEqual(v({ snap: { current: r, past: [] }, draws }), [
    '612 Seiten · 5120 Zeilen · 1,23 MB · Fehler 0', 'erste 0,4 s · Seite 100 8,3 s', '4,5 ms/s · höchstens 12,5 ms/s',
    '4× · Mittel 12,5 ms · längste 21,4 ms', '100× · Mittel 0,95 ms · längste 3,25 ms']);
  const old = Object.assign({}, r, { store: null, page100Ms: null, errors: [{ reason: 'timeout' }], ms: 0 });
  assert.deepStrictEqual(v({ snap: { current: null, past: [r, old] }, draws: null }), [
    '5120 Zeilen · 1,23 MB · Fehler 1 (timeout)', 'erste 0,4 s · Seite 100 –', '–', '–', '–']);
});
