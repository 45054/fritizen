// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Renderers of the channel list (also the favourites editor), guide, options and settings
// (js/ui/list.js, epg.js, options.js, settings.js) against a fake DOM that logs every write.
// The real store runs on the mock engine and a fake clock.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { FakeClock, FakeEngine, fixture } = require('./state.helpers.js');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

// ---- fake DOM: elements are created on demand; kids by selector; every write is logged ----
// A kid's owner is "<id> <selector>". `same` marks a write of the value the element already had.
function makeDom(log) {
  function el(owner) {
    const kids = {};
    const classes = new Set();
    const e = {
      owner,
      style: {
        setProperty(k, v) { log.push({ owner, kind: 'style', k, v }); },
        set transform(v) { log.push({ owner, kind: 'transform', v, same: this._t === v }); this._t = v; },
        get transform() { return this._t; }
      },
      classList: {
        toggle(c, on) { log.push({ owner, kind: 'class', c, on, same: classes.has(c) === !!on }); if (on) classes.add(c); else classes.delete(c); return on; },
        contains: (c) => classes.has(c)
      },
      set textContent(v) { log.push({ owner, kind: 'text', v: String(v), same: (this._text || '') === String(v) }); this._text = String(v); },
      get textContent() { return this._text || ''; },
      querySelector(sel) { return kids[sel] || (kids[sel] = el(owner + ' ' + sel)); }
    };
    return e;
  }
  const byId = {};
  return {
    getElementById(id) {
      if (!byId[id]) {
        byId[id] = el(id);
        if (id === 'epg-d-marks') byId[id].children = [0, 1, 2, 3, 4].map((i) => el(id + i));   // the five places
      }
      return byId[id];
    }
  };
}

function load() {
  const sandbox = { console, Math, Date, Object, Array, String, JSON, Number, Error };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  for (const f of ['store.js', 'main.js', 'state.js', 'engine.mock.js', 'ui/util.js', 'ui/marks.js', 'ui/list.js', 'ui/epg.js', 'ui/chan.js', 'ui/settings.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8'), sandbox, { filename: f });
  }
  return sandbox.FTV;
}

// opts.fake: an engine that only says what the test tells it to, with the channels of
// state.helpers.js (opts.fixture) instead of the mock engine.
function setup(opts) {
  opts = opts || {};
  const FTV = load();
  const clock = new FakeClock();
  const timing = { now: () => clock.now(), setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id) };
  const engine = opts.fake ? new FakeEngine() : FTV.createMockEngine(Object.assign({ random: () => 0.5 }, timing));
  const sent = [];   // every message to the engine
  const send = engine.send;
  engine.send = function (type, payload) { sent.push({ type, payload: JSON.parse(JSON.stringify(payload || {})) }); return send.apply(this, arguments); };
  const store = FTV.createStore(Object.assign({ engine }, timing));
  const log = [];
  const doc = makeDom(log);
  FTV.boot({ doc, engine, store, attachKeys: false });
  if (opts.fake) {
    engine.emit('channels', fixture(opts.fixture));
    engine.emit('state', { phase: 'playing', channelId: store.getState().tuned });
  }
  clock.advance(4000);
  assert.strictEqual(store.getState().phase, 'playing');
  const mine = /^(ov-list|list-|ov-epg|epg-|gc-|gp-|ov-chan|chan-|ov-settings|set-|ov-addr|addr-)/;
  const cls = (id, c) => doc.getElementById(id).classList.contains(c);
  const api = {
    FTV, clock, store, engine, doc, log, cls,
    s: () => store.getState(),
    text: (id) => doc.getElementById(id).textContent,
    on: (id) => cls(id, 'is-on'),
    // a list row: the texts of its parts, its bar and its classes
    row(i) {
      const el = doc.getElementById('list-row-' + i);
      const part = (sel) => el.querySelector(sel);
      return {
        num: part('.list-num').textContent, badge: part('.badge').textContent, name: part('.list-name').textContent,
        now: part('.list-now').textContent, fill: part('.list-prog .fill').style.transform, y: el.style.transform,
        is: (c) => el.classList.contains(c)
      };
    },
    // a channel row of the guide
    chan(i) {
      const el = doc.getElementById('gc-row-' + i);
      return {
        num: el.querySelector('.gc-num').textContent, name: el.querySelector('.gc-name').textContent,
        status: el.querySelector('.gc-status').textContent, warn: el.querySelector('.gc-status').classList.contains('is-warn'),
        y: el.style.transform, is: (c) => el.classList.contains(c)
      };
    },
    sent: (type) => sent.filter((m) => m.type === type).map((m) => m.payload),
    press: (...keys) => keys.forEach((k) => { store.press(k); clock.advance(150); }),
    // writes into the overlays of this file since the last call
    mark() { log.length = 0; },
    mine() { return log.filter((w) => mine.test(w.owner)); },
    // the writes as lines: "kind owner value"
    lines() { return api.mine().map((w) => w.kind + ' ' + w.owner + ' ' + (w.kind === 'class' ? w.c + ' ' + w.on : w.v)).sort(); },
    done() { store.destroy(); if (engine.mock) engine.mock.reset(); }
  };
  return api;
}

// What a list row says about the running programme of a channel, from the store.
function running(t, c) {
  const q = t.store.programmes(c, 1)[0];
  return { title: q.title, fill: 'scaleX(' + Math.min(1, Math.max(0, (t.s().now - q.start) / (q.end - q.start))).toFixed(3) + ')' };
}

test('closed overlays are not filled and zapping writes nothing into them', () => {
  const t = setup();
  assert.strictEqual(t.mine().filter((w) => w.kind === 'text').length, 0, 'no text while everything is closed');
  t.mark();
  t.store.zapTo(Object.keys(t.s().channels)[3]);
  t.clock.advance(5000);
  assert.deepStrictEqual(t.mine(), []);
  // a favourite set in the channel menu and a minute going by: still nothing in the others
  t.press('green', 'up');
  while (t.store.chanRows()[t.store.chanIndex()].key !== 'fav') t.press('down');
  t.press('ok', 'back');
  t.mark();
  assert.strictEqual(Object.keys(t.s().favs).length, 1);
  t.clock.advance(60000);
  assert.deepStrictEqual(t.mine(), []);
  t.done();
});

test('markup: a list row has number, badge, name, running programme and its bar; the channel menu has its title and five rows', () => {
  const rows = HTML.match(/<div class="list-row" id="list-row-\d+">.*<\/div>/g);
  assert.strictEqual(rows.length, 11);
  for (const r of rows) {
    assert.match(r, /^<div class="list-row" id="list-row-\d+"><span class="list-num"><\/span><span class="badge badge-sm"><\/span><div class="list-main"><div class="list-name"><\/div><div class="list-now"><\/div><div class="list-prog"><div class="fill"><\/div><\/div><\/div>/);
  }
  assert.strictEqual(HTML.match(/<div class="gc-row" id="gc-row-\d+">.*<div class="gc-name"><\/div><div class="gc-status"><\/div>/g).length, 11);
  assert.strictEqual(HTML.match(/<div class="gp-row" id="gp-row-\d+">/g).length, 8);
  // the guide's head has the lists of the channel list, not a name of one
  assert.strictEqual(HTML.match(/<div class="list-tab" id="epg-tab-\d"><\/div>/g).length, 4);
  assert.ok(!HTML.includes('epg-list-name'));
  assert.ok(HTML.includes('<div class="opt-title">Sendermenü</div>'));
  assert.strictEqual(HTML.match(/<div class="opt-row" id="chan-row-\d"><span class="opt-label"><\/span>/g).length, 5);
  assert.ok(HTML.includes('<div id="list-empty-btn" class="btn is-sel">Favoriten auswählen</div>'));
  // the list's sub-header and the footers of list and guide are gone
  for (const gone of ['list-sub', 'list-foot', 'epg-foot', 'epg-d-hint']) assert.ok(!HTML.includes(gone), gone);
});

test('list: opening fills 11 rows, window and focus bar follow the cursor', () => {
  const t = setup();
  t.press('list');
  const all = t.store.listFor('all');
  assert.ok(t.on('ov-list'));
  assert.ok(!t.cls('ov-list', 'is-edit') && !t.cls('ov-list', 'is-empty') && !t.cls('ov-list', 'is-empty-fav'));
  // header: the lists, the one shown, its size
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => t.text('list-tab-' + i)), ['Alle Sender', 'Favoriten', 'Radio', '']);
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => t.cls('list-tab-' + i, 'is-active')), [true, false, false, false]);
  assert.strictEqual(t.text('list-info'), '29 Sender');
  // first row: the tuned channel, what runs there (no time) and how far it is
  const r0 = t.row(0);
  assert.deepStrictEqual([r0.num, r0.badge, r0.name], ['1', 'ERSTE', 'Das Erste HD']);
  assert.strictEqual(r0.now, running(t, all[0]).title);
  assert.strictEqual(r0.fill, running(t, all[0]).fill);
  assert.match(r0.fill, /^scaleX\([01]\.\d{3}\)$/);
  assert.deepStrictEqual(['is-sel', 'is-tuned', 'is-playing', 'is-enc', 'is-fav', 'is-noprog', 'is-off'].map((c) => r0.is(c)),
    [true, true, true, false, false, false, false]);
  assert.ok(!t.row(1).is('is-sel') && !t.row(1).is('is-tuned') && !t.row(1).is('is-playing'));
  assert.strictEqual(t.row(10).y, 'translateY(760px)');
  assert.strictEqual(t.doc.getElementById('list-focus').style.transform, 'translateY(0px)');
  t.press('up'); // wraps to the end: window start = 29 - 11 = 18, cursor at position 10
  // ring rows: entry i is shown by row i % 11 at translateY((i - start) * 76px)
  assert.strictEqual(t.row(7).num, '19');
  assert.strictEqual(t.row(7).y, 'translateY(0px)');
  assert.strictEqual(t.row(0).num, '23');
  assert.strictEqual(t.row(0).y, 'translateY(304px)');
  assert.strictEqual(t.doc.getElementById('list-focus').style.transform, 'translateY(760px)');
  // entry 28 = channel 29, encrypted: says so, no bar
  const enc = t.row(6);
  assert.ok(enc.is('is-enc') && enc.is('is-sel') && enc.is('is-noprog'));
  assert.strictEqual(enc.now, 'Verschlüsselt');
  // entry 26 = channel 27: nothing known about its programme yet
  const none = t.row(4);
  assert.strictEqual(none.name, 'TELE 5');
  assert.strictEqual(none.now, 'Keine Programmdaten');
  assert.ok(none.is('is-noprog') && !none.is('is-enc'));
  // a favourite gets its class (the red key of the 123 pad)
  t.press('red');
  assert.ok(t.row(6).is('is-fav'));
  t.press('red');
  assert.ok(!t.row(6).is('is-fav'));
  t.press('right', 'right'); // radio
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => t.cls('list-tab-' + i, 'is-active')), [false, false, true, false]);
  assert.strictEqual(t.text('list-info'), '8 Sender');
  assert.strictEqual(t.row(0).num, '201');
  assert.ok(t.row(8).is('is-off') && !t.row(7).is('is-off'));
  t.done();
});

test('list: empty favourites say so and offer the editor; another empty list only says so', () => {
  const t = setup({ fake: true, fixture: { radio: false } });   // a box without radio channels
  t.press('list', 'right');
  assert.strictEqual(t.s().listTab, 'fav');
  assert.ok(t.on('ov-list') && t.cls('ov-list', 'is-empty') && t.cls('ov-list', 'is-empty-fav'));
  assert.strictEqual(t.text('list-empty-text'), 'Noch keine Favoriten.');
  assert.strictEqual(t.text('list-info'), '0 Sender');
  for (let i = 0; i < 11; i++) assert.ok(t.row(i).is('is-off') && !t.row(i).is('is-sel'), 'row ' + i);
  t.press('right');
  assert.strictEqual(t.s().listTab, 'radio');
  assert.ok(t.cls('ov-list', 'is-empty') && !t.cls('ov-list', 'is-empty-fav'), 'no button here');
  assert.strictEqual(t.text('list-empty-text'), 'Keine Sender in dieser Liste.');
  t.press('ok');
  assert.strictEqual(t.s().overlay, 'list', 'OK does nothing in an empty list without the button');
  t.press('left', 'ok');                         // the button "Favoriten auswählen"
  assert.deepStrictEqual([t.s().overlay, t.s().listTab], ['favedit', 'edit']);
  assert.ok(t.on('ov-list') && t.cls('ov-list', 'is-edit'));
  assert.ok(!t.cls('ov-list', 'is-empty') && !t.cls('ov-list', 'is-empty-fav'));
  assert.strictEqual(t.text('list-info'), '0 Favoriten');
  assert.ok(!t.row(0).is('is-off') && t.row(0).is('is-sel'));
  t.press('ok', 'back');                         // one star, done
  assert.ok(!t.on('ov-list'));
  t.press('list', 'right');
  assert.ok(!t.cls('ov-list', 'is-empty') && !t.cls('ov-list', 'is-empty-fav') && !t.cls('ov-list', 'is-edit'));
  assert.strictEqual(t.text('list-info'), '1 Sender');
  assert.ok(t.row(0).is('is-fav') && t.row(0).is('is-sel') && t.row(1).is('is-off'));
  // a channel without programme data
  assert.strictEqual(t.row(0).now, 'Keine Programmdaten');
  assert.ok(t.row(0).is('is-noprog'));
  t.done();
});

test('favourites editor: the list overlay with every channel, OK sets and removes the star, the header counts', () => {
  const t = setup();
  const row = t.store.menuRows().findIndex((r) => r.key === 'favedit');
  t.press('back');
  for (let i = 0; i < row; i++) t.press('down');
  t.press('ok');                                 // menu › Favoriten bearbeiten
  assert.deepStrictEqual([t.s().overlay, t.s().listTab], ['favedit', 'edit']);
  assert.ok(t.on('ov-list') && t.cls('ov-list', 'is-edit') && !t.cls('ov-list', 'is-empty'));
  assert.strictEqual(t.text('list-info'), '0 Favoriten');
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => t.cls('list-tab-' + i, 'is-active')), [false, false, false, false]);
  const edit = t.store.listFor('edit');
  assert.strictEqual(edit.length, 29 + 8, 'TV and radio in one list');
  assert.deepStrictEqual([t.row(0).num, t.row(0).name, t.row(0).now], ['1', 'Das Erste HD', running(t, edit[0]).title]);
  assert.ok(t.row(0).is('is-sel') && t.row(0).is('is-tuned') && !t.row(0).is('is-fav'));
  // a star: one class and the count, nothing else; no toast in the editor
  t.mark();
  t.press('ok');
  assert.deepStrictEqual(t.lines(), ['class list-row-0 is-fav true', 'text list-info 1 Favorit']);
  assert.strictEqual(t.s().toast, '');
  // a step: the bar and two rows
  t.mark();
  t.press('down');
  assert.deepStrictEqual(t.lines(), ['class list-row-0 is-sel false', 'class list-row-1 is-sel true', 'transform list-focus translateY(76px)']);
  t.press('ok');
  assert.strictEqual(t.text('list-info'), '2 Favoriten');
  assert.ok(t.row(1).is('is-fav'));
  t.mark();
  t.press('ok');                                 // and off again
  assert.deepStrictEqual(t.lines(), ['class list-row-1 is-fav false', 'text list-info 1 Favorit']);
  // the end of the list is radio: entry 36 in row 36 % 11, window start 37 - 11
  t.press('up', 'up');
  assert.strictEqual(t.s().listCur, 36);
  assert.deepStrictEqual([t.row(3).num, t.row(3).name, t.row(3).y], ['208', 'hr3', 'translateY(760px)']);
  assert.ok(t.row(3).is('is-sel'));
  t.press('ok');
  assert.strictEqual(t.text('list-info'), '2 Favoriten');
  // CH pages, as in the list
  t.mark();
  t.press('chup');
  assert.strictEqual(t.s().listCur, 25);
  assert.ok(t.mine().every((w) => !w.same), 'a page step writes only what changed');
  t.press('back');
  assert.ok(!t.on('ov-list'));
  assert.strictEqual(t.s().overlay, null);
  // the favourites list shows the two, without the editor's class
  t.press('list', 'right');
  assert.ok(t.on('ov-list') && !t.cls('ov-list', 'is-edit') && !t.cls('ov-list', 'is-empty'));
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => t.cls('list-tab-' + i, 'is-active')), [false, true, false, false]);
  assert.strictEqual(t.text('list-info'), '2 Sender');
  assert.deepStrictEqual([t.row(0).num, t.row(1).num], ['1', '208']);
  assert.ok(t.row(0).is('is-fav') && t.row(1).is('is-fav') && t.row(2).is('is-off'));
  t.done();
});

test('list: moving the cursor inside the window writes only the bar and is-sel; stats write nothing', () => {
  const t = setup();
  t.press('list');
  t.mark();
  t.press('down', 'down', 'down');
  const w = t.mine();
  assert.strictEqual(w.filter((x) => x.kind === 'text' || x.kind === 'style').length, 0, JSON.stringify(w));
  assert.strictEqual(w.filter((x) => x.kind === 'transform').length, 3);
  assert.ok(w.every((x) => x.kind === 'transform' || (x.kind === 'class' && x.c === 'is-sel')), JSON.stringify(w));
  // one step: the bar and the two rows
  t.mark();
  t.press('down');
  assert.deepStrictEqual(t.lines(), ['class list-row-3 is-sel false', 'class list-row-4 is-sel true', 'transform list-focus translateY(304px)']);
  t.mark();
  const stats = t.s().stats;
  t.clock.advance(5000); // a stats message every second
  assert.notStrictEqual(t.s().stats, stats, 'the store did change');
  assert.deepStrictEqual(t.mine(), []);
  t.done();
});

test('list and guide: scrolling by one entry refills one row and moves the others by transform', () => {
  const t = setup();
  t.press('list');
  t.press('down', 'down', 'down', 'down', 'down', 'down'); // cursor 6: window start 1
  t.mark();
  t.press('down'); // window start 2: entry 12 enters at the bottom, in row 1 (12 % 11)
  const w = t.mine();
  const texts = w.filter((x) => x.kind === 'text');
  assert.ok(texts.length > 0 && texts.every((x) => /^list-row-1 /.test(x.owner)), JSON.stringify(texts));
  assert.strictEqual(t.row(1).num, '13');
  assert.strictEqual(t.row(1).y, 'translateY(760px)');
  assert.strictEqual(t.doc.getElementById('list-focus').style.transform, 'translateY(380px)');
  assert.strictEqual(w.filter((x) => x.kind === 'transform' && /^list-row-\d+$/.test(x.owner)).length, 11);
  // nothing else: the refilled row, the 11 places, is-sel of two rows
  const other = w.filter((x) => !/^list-row-1( |$)/.test(x.owner) && !(x.kind === 'transform' && /^list-row-\d+$/.test(x.owner)));
  assert.deepStrictEqual(other.map((x) => x.kind + ' ' + x.owner + ' ' + x.c + ' ' + x.on).sort(),
    ['class list-row-6 is-sel false', 'class list-row-7 is-sel true']);
  assert.deepStrictEqual(w.filter((x) => x.same), [], 'no value written that was there already');
  t.press('back', 'guide');
  t.press('down', 'down', 'down', 'down', 'down', 'down'); // guide cursor 6: window start 1
  t.mark();
  t.press('down'); // start 2: entry 12 enters in row 1 (12 % 11)
  const g = t.mine().filter((x) => x.kind === 'text' && /^gc-row-/.test(x.owner));
  assert.ok(g.length > 0 && g.every((x) => /^gc-row-1 /.test(x.owner)), JSON.stringify(g));
  assert.strictEqual(t.chan(1).num, '13');
  assert.strictEqual(t.chan(1).y, 'translateY(760px)');
  assert.strictEqual(t.doc.getElementById('epg-chan-focus').style.transform, 'translateY(380px)');
  assert.strictEqual(t.mine().filter((x) => x.kind === 'transform' && /^gc-row-\d+$/.test(x.owner)).length, 11);
  // of the channel rows' classes only is-sel of two rows changed
  assert.deepStrictEqual(t.mine().filter((x) => x.kind === 'class' && /^gc-row-\d+$/.test(x.owner) && !/^gc-row-1$/.test(x.owner)).map((x) => x.owner + ' ' + x.c + ' ' + x.on).sort(),
    ['gc-row-6 is-sel false', 'gc-row-7 is-sel true']);
  assert.deepStrictEqual(t.mine().filter((x) => x.same), []);
  t.done();
});

test('list and guide: the minute tick refills through the helpers, unchanged values are not written', () => {
  const t = setup();
  t.press('list');
  t.mark();
  const now = t.s().now;
  t.clock.advance(60000);
  assert.notStrictEqual(t.s().now, now, 'now changed');
  // what a minute changes in the list: the bars, and a title where a programme ended
  const w = t.mine();
  assert.ok(w.some((x) => x.kind === 'transform'), 'the bars moved');
  for (const x of w) {
    const ok = (x.kind === 'transform' && /^list-row-\d+ \.list-prog \.fill$/.test(x.owner)) ||
      (x.kind === 'text' && /^list-row-\d+ \.list-now$/.test(x.owner)) ||
      (x.kind === 'class' && x.c === 'is-noprog' && /^list-row-\d+$/.test(x.owner));
    assert.ok(ok, JSON.stringify(x));
  }
  assert.deepStrictEqual(w.filter((x) => x.same), [], 'no value written that was there already');
  t.store.listFor('all').slice(0, 11).forEach((c, i) => {
    if (!t.row(i).is('is-noprog')) assert.deepStrictEqual([t.row(i).now, t.row(i).fill], [running(t, c).title, running(t, c).fill], 'row ' + i);
  });
  t.press('back', 'guide');
  t.clock.advance(1000);
  t.mark();
  t.clock.advance(60000);
  assert.deepStrictEqual(t.mine().filter((x) => x.kind !== 'text'), []);
  assert.ok(t.mine().some((x) => x.owner === 'epg-clock'), 'the clock of the guide');
  assert.deepStrictEqual(t.mine().filter((x) => x.same), []);
  t.done();
});

test('guide: window, programme cursor, no-data variant, sweep', () => {
  const t = setup();
  t.press('guide');
  const d = t.doc;
  const list = t.store.epgList();
  assert.ok(t.on('ov-epg'));
  // the head: the lists as in the channel list; one without channels is dimmed
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => t.text('epg-tab-' + i)), ['Alle Sender', 'Favoriten', 'Radio', '']);
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => t.cls('epg-tab-' + i, 'is-active')), [true, false, false, false]);
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => t.cls('epg-tab-' + i, 'is-none')), [false, true, false, false]);
  assert.ok(!t.cls('ov-epg', 'is-pane') && !t.cls('ov-epg', 'is-empty'));
  assert.strictEqual(t.text('epg-clock'), t.FTV.fmtTime(t.s().now));
  // a channel row: the name and what runs there
  assert.deepStrictEqual([t.chan(0).num, t.chan(0).name], ['1', 'Das Erste HD']);
  assert.strictEqual(t.chan(0).status, t.store.programmes(list[0], 1)[0].title);
  assert.ok(!t.chan(0).warn);
  assert.strictEqual(t.chan(10).y, 'translateY(760px)');
  assert.ok(t.chan(0).is('is-sel') && !t.chan(1).is('is-sel'));
  const progs = t.store.programmes(list[0], 8);
  assert.strictEqual(d.getElementById('gp-row-0').querySelector('.gp-title').textContent, progs[0].title);
  assert.strictEqual(d.getElementById('gp-row-0').querySelector('.gp-time').textContent, t.FTV.fmtTime(progs[0].start) + ' – ' + t.FTV.fmtTime(progs[0].end));
  assert.ok(d.getElementById('gp-row-0').classList.contains('is-running'));
  assert.ok(!d.getElementById('gp-row-1').classList.contains('is-running'));
  // ► goes into the programmes: one class says where the keys act
  t.mark();
  t.press('right');
  assert.deepStrictEqual(t.lines(), ['class ov-epg is-pane true']);
  t.mark();
  t.press('down');
  // a step in the programmes: the bar, two rows, the detail below; nothing in the channels
  assert.deepStrictEqual(t.mine().filter((x) => x.kind !== 'text').map((x) => x.kind + ' ' + x.owner + ' ' + (x.kind === 'class' ? x.c + ' ' + x.on : x.v)).sort(),
    ['class gp-row-0 is-sel false', 'class gp-row-1 is-sel true', 'transform epg-prog-focus translateY(66px)']);
  assert.ok(t.mine().filter((x) => x.kind === 'text').every((x) => /^epg-d-/.test(x.owner)));
  assert.deepStrictEqual(t.mine().filter((x) => x.same), []);
  t.press('down');
  assert.strictEqual(d.getElementById('epg-prog-focus').style.transform, 'translateY(132px)');
  assert.strictEqual(t.text('epg-d-title'), progs[2].title);
  assert.strictEqual(t.text('epg-d-desc'), progs[2].desc);
  t.press('left');                               // back to the channels
  assert.ok(!t.cls('ov-epg', 'is-pane'));
  assert.strictEqual(d.getElementById('epg-prog-focus').style.transform, 'translateY(0px)');
  t.mark();
  t.press('down', 'down');
  // inside the window: no channel row text is rewritten
  assert.strictEqual(t.mine().filter((x) => x.kind === 'text' && /^(gc-)/.test(x.owner)).length, 0);
  t.press('down', 'down', 'down', 'down', 'down', 'down', 'down', 'down', 'down', 'down', 'down', 'down');
  assert.strictEqual(d.getElementById('epg-chan-focus').style.transform, 'translateY(380px)'); // row 5 of the window
  t.press('chdown', 'chdown', 'chdown');
  assert.ok(t.cls('ov-epg', 'is-nodata'));
  assert.strictEqual(t.text('epg-none-text'), 'Für ProSieben HD liegen noch keine Programmdaten vor. Sie kommen mit dem Sender, sobald er läuft – oder für alle Sender auf einmal: im Menü „Programmdaten laden“.');
  // the last rows: entry 28 (encrypted) in row 28 % 11, entry 26 (nothing known yet) in row 26 % 11
  assert.deepStrictEqual([t.chan(6).name, t.chan(6).status, t.chan(6).warn], ['ProSieben HD', 'Verschlüsselt', true]);
  assert.deepStrictEqual([t.chan(4).name, t.chan(4).status, t.chan(4).warn], ['TELE 5', 'Keine Programmdaten', true]);
  // ► has nothing to go into there
  t.press('right');
  assert.ok(!t.cls('ov-epg', 'is-pane'));
  // no key of the guide starts a reading; the guide shows one that runs
  assert.ok(!t.cls('ov-epg', 'is-sweep'));
  t.press('yellow');
  t.clock.advance(1000);
  assert.ok(!t.cls('ov-epg', 'is-sweep') && t.s().sweep === null, 'the yellow key does nothing here');
  t.engine.send('sweep', { action: 'start' });
  t.clock.advance(1000);
  assert.ok(t.cls('ov-epg', 'is-sweep'));
  assert.match(t.text('epg-sweep-text'), /^Programmdaten \d+\/\d+$/);
  t.done();
});

test('guide: OK switches to the channel under the cursor, whichever programme is marked', () => {
  const t = setup();
  t.press('guide', 'down', 'down', 'down', 'right', 'down');
  const c = t.store.epgList()[3];
  assert.strictEqual(t.s().epgProg, 1, 'a later programme is marked');
  assert.ok(t.doc.getElementById('gp-row-1').classList.contains('is-sel'));
  t.mark();
  t.press('ok');
  assert.ok(!t.on('ov-epg'));
  assert.deepStrictEqual(t.lines(), ['class ov-epg is-on false'], 'closing writes one class');
  assert.strictEqual(t.s().tuned, c.id);
  assert.strictEqual(t.s().toast, '', 'no reminder');
  t.done();
});

test('guide: ◄ changes the list; the radio stations fill fewer rows, the list without channels is passed over', () => {
  const t = setup();
  t.press('guide', 'down', 'down');
  t.press('left');                               // no favourites: on to the radio stations
  const radio = t.store.listFor('radio');
  assert.strictEqual(radio.length, 8);
  assert.deepStrictEqual([t.s().epgTab, t.s().epgCur], ['radio', 0]);
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => t.cls('epg-tab-' + i, 'is-active')), [false, false, true, false]);
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => t.cls('epg-tab-' + i, 'is-none')), [false, true, false, false]);
  assert.deepStrictEqual([t.chan(0).name, t.chan(7).name], [radio[0].name, radio[7].name]);
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter((i) => t.chan(i).is('is-off')), [8, 9, 10]);
  assert.strictEqual(t.doc.getElementById('epg-chan-focus').style.transform, 'translateY(0px)');
  assert.ok(t.chan(0).is('is-sel') && !t.cls('ov-epg', 'is-empty'));
  t.press('left');                               // and round to all channels, on the one that plays
  assert.deepStrictEqual([t.s().epgTab, t.s().epgCur, t.chan(0).name], ['all', 0, 'Das Erste HD']);
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter((i) => t.chan(i).is('is-off')), []);
  // with a favourite that list is one of the round
  t.press('back', 'list', 'red', 'back', 'guide', 'left', 'left');
  assert.deepStrictEqual([t.s().epgTab, t.store.epgList().length, t.chan(0).name], ['fav', 1, 'Das Erste HD']);
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => t.cls('epg-tab-' + i, 'is-none')), [false, false, false, false]);
  t.done();
});

test('guide: the detail card carries the marks of the marked programme; the rows carry none', () => {
  const t = setup({ fake: true });
  const at = t.clock.now() - 60000;
  const ev = (i, title, marks) => Object.assign({ start: at + i * 1800000, end: at + (i + 1) * 1800000, title, desc: '' }, marks ? { marks } : {});
  t.engine.emit('epg', { channelId: 'h1', status: 'full', events: [ev(0, 'Film', { age: 16, genre: 0x10 }), ev(1, 'Wetter'), ev(2, 'Oper', { subs: true, surround: true, genre: 0x62 })] });
  t.press('guide');
  const marks = () => t.doc.getElementById('epg-d-marks').children.map((c) => c.textContent).filter(Boolean);
  assert.deepStrictEqual(marks(), ['Film/Serie', 'ab 16']);
  t.press('right', 'down');
  assert.deepStrictEqual([marks(), t.cls('epg-d-marks', 'is-none')], [[], true]);
  t.press('down');
  assert.deepStrictEqual([marks(), t.cls('epg-d-marks', 'is-none')], [['Klassik', 'UT', '5.1'], false]);
  assert.strictEqual(t.doc.getElementById('gp-row-2').querySelector('.gp-title').textContent, 'Oper');
  t.press('left', 'down');                       // a channel without programmes
  assert.deepStrictEqual(marks(), []);
  t.done();
});

test('guide: a list that lost its channels says so', () => {
  const t = setup({ fake: true });
  t.engine.emit('channels', fixture({ radio: false }));
  t.press('guide');
  assert.ok(!t.cls('ov-epg', 'is-empty'));
  const none = fixture({ radio: false });
  none.lists.all = [];
  t.engine.emit('channels', none);
  assert.ok(t.on('ov-epg') && t.cls('ov-epg', 'is-empty'));
  assert.strictEqual(t.text('epg-empty'), 'Keine Sender in dieser Liste.');
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter((i) => !t.chan(i).is('is-off')), []);
  t.done();
});

test('guide: stats messages write nothing', () => {
  const t = setup();
  t.press('guide');
  t.clock.advance(1000);
  t.mark();
  const stats = t.s().stats;
  t.clock.advance(5000);
  assert.notStrictEqual(t.s().stats, stats, 'the store did change');
  assert.deepStrictEqual(t.mine(), []);
  t.done();
});

test('settings: values and description follow the row and the toggled settings', () => {
  const t = setup();
  t.press('blue');
  const d = t.doc;
  const part = (i, sel) => d.getElementById('set-row-' + i).querySelector(sel).textContent;
  const all = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  assert.deepStrictEqual(all.map((i) => part(i, '.set-label')),
    ['FRITZ!Box-Adresse', 'Senderliste', 'Reihenfolge', 'Radiosender', 'Senderlogos', 'Pfeiltasten ▲▼', 'Puffer', 'Umschaltpause', 'Schneller umschalten (experimentell)', 'Technische Infos', 'Zurücksetzen', 'Über Fritizen']);
  assert.deepStrictEqual(all.map((i) => part(i, '.set-val')),
    ['192.168.178.1', 'Jeder Sender einmal', 'Wie die FRITZ!Box', 'Anzeigen', 'Aus', 'Umschalten', '1 Sekunde', '2 Sekunden', 'Aus', 'Aus', 'Auslieferungszustand', 'Version 1.1.1']);
  assert.strictEqual(t.text('set-desc'), t.store.setRows()[0].desc);
  // a step: the bar, two rows and the description
  t.mark();
  t.press('down');
  assert.deepStrictEqual(t.lines(), ['class set-row-0 is-sel false', 'class set-row-1 is-sel true',
    'text set-desc ' + t.store.setRows()[1].desc, 'transform set-focus translateY(60px)']);
  assert.match(t.text('set-desc'), /^„Jeder Sender einmal“ zeigt/);
  t.mark();
  t.press('right');
  assert.strictEqual(part(1, '.set-val'), 'HD und SD getrennt');
  assert.deepStrictEqual(t.mine().filter((w) => w.kind === 'text').map((w) => w.owner + '=' + w.v), ['set-row-1 .set-val=HD und SD getrennt']);
  assert.strictEqual(d.getElementById('set-focus').style.transform, 'translateY(60px)');
  t.press('right');
  assert.strictEqual(part(1, '.set-val'), 'Jeder Sender einmal');
  t.press('back');
  assert.ok(!t.on('ov-settings'));
  t.done();
});

test('settings: "Puffer" and "Umschaltpause" have three values each and go to the engine', () => {
  const t = setup();
  const val = (i) => t.doc.getElementById('set-row-' + i).querySelector('.set-val').textContent;
  const BUF = 6, GAP = 7;       // the rows "Puffer" and "Umschaltpause"
  assert.deepStrictEqual(t.sent('init'), [{ box: '', profile: 'fast', bufferMs: 1000, minTuneGapMs: 2000, quickStart: false }]);
  t.press('blue', 'down', 'down', 'down', 'down', 'down', 'down');
  assert.strictEqual(t.s().setRow, 6);
  assert.strictEqual(t.doc.getElementById('set-focus').style.transform, 'translateY(360px)');
  assert.match(t.text('set-desc'), /^Ein größerer Puffer/);
  const buffer = [val(BUF)];
  for (let i = 0; i < 3; i++) { t.press('right'); buffer.push(val(BUF)); }
  assert.deepStrictEqual(buffer, ['1 Sekunde', '2 Sekunden', '3 Sekunden', '1 Sekunde']);
  t.press('left');
  assert.strictEqual(val(BUF), '3 Sekunden');
  assert.deepStrictEqual(t.sent('init').pop(), { box: '', profile: 'stable', bufferMs: 3000, minTuneGapMs: 2000, quickStart: false });
  t.press('down');
  assert.match(t.text('set-desc'), /^Mindestabstand zwischen zwei Senderwechseln/);
  const gap = [val(GAP)];
  for (let i = 0; i < 3; i++) { t.press('right'); gap.push(val(GAP)); }
  assert.deepStrictEqual(gap, ['2 Sekunden', '3 Sekunden', '4 Sekunden', '2 Sekunden']);
  t.press('ok');                                 // OK changes a value like ►
  assert.strictEqual(val(GAP), '3 Sekunden');
  assert.deepStrictEqual(t.sent('init').pop(), { box: '', profile: 'stable', bufferMs: 3000, minTuneGapMs: 3000, quickStart: false });
  assert.strictEqual(val(BUF), '3 Sekunden');
  t.done();
});

test('address entry: twelve digits, the focus box steps over the group gaps, the line says what OK takes', () => {
  const t = setup();
  t.press('blue', 'ok');
  const d = t.doc;
  const on = (id) => d.getElementById(id).classList.contains('is-on');
  assert.ok(on('ov-addr') && !on('ov-settings'));
  const digits = () => Array.from({ length: 12 }, (_, i) => d.getElementById('addr-d' + i).textContent).join('');
  const marked = () => Array.from({ length: 12 }, (_, i) => i).filter((i) => t.cls('addr-d' + i, 'is-sel'));
  assert.strictEqual(digits(), '192168178001');
  assert.strictEqual(d.getElementById('addr-focus').style.transform, 'translateX(0px)');
  assert.deepStrictEqual(marked(), [0], 'the digit under the box');
  assert.strictEqual(d.getElementById('addr-note').textContent, 'Adresse: 192.168.178.1');
  assert.ok(!d.getElementById('addr-note').classList.contains('is-warn'));
  t.mark();
  t.press('right');                                    // a step: the box and two digits
  assert.deepStrictEqual(t.lines(), ['class addr-d0 is-sel false', 'class addr-d1 is-sel true', 'transform addr-focus translateX(64px)']);
  t.mark();
  t.press('right', 'right');                           // first digit of the second group: 3 * 64 + 28
  assert.strictEqual(d.getElementById('addr-focus').style.transform, 'translateX(220px)');
  assert.deepStrictEqual(marked(), [3]);
  assert.deepStrictEqual(t.mine().filter((w) => w.kind === 'text'), [], 'a position step writes no text');
  t.press('left', 'left', 'left', 'left');             // wraps to the last digit: 11 * 64 + 3 * 28
  assert.strictEqual(d.getElementById('addr-focus').style.transform, 'translateX(788px)');
  assert.deepStrictEqual(marked(), [11]);
  t.mark();
  t.press('up');                                       // a digit: its text and the line below
  assert.deepStrictEqual(t.lines(), ['text addr-d11 2', 'text addr-note Adresse: 192.168.178.2']);
  t.press('down');
  t.press('right', 'up', 'up');                        // 392.…: no address
  assert.strictEqual(digits(), '392168178001');
  assert.strictEqual(d.getElementById('addr-note').textContent, 'Kein Teil der Adresse darf größer als 255 sein (hier: 392)');
  assert.ok(d.getElementById('addr-note').classList.contains('is-warn'));
  t.press('back');
  assert.ok(!on('ov-addr') && on('ov-settings'));
  assert.strictEqual(d.getElementById('set-row-0').querySelector('.set-val').textContent, '192.168.178.1');
  t.done();
});
