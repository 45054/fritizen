// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Work package U10 on the screen: the infobar names the list ▲ ▼ go through when it is not
// "Alle Sender", and so does the guide's header; a favourites list of one channel is nothing
// to go through and is never that list.
// Real store and renderers (osd, status, epg) on the mock engine, a fake clock and a fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { FakeClock } = require('./state.helpers.js');

function makeDom() {
  function el() {
    const classes = new Set(), kids = {};
    return {
      children: [],
      style: { setProperty() {}, transform: '' },
      classList: { toggle(c, on) { if (on) classes.add(c); else classes.delete(c); return on; }, contains: (c) => classes.has(c) },
      set textContent(v) { this._text = String(v); },
      get textContent() { return this._text || ''; },
      querySelector(sel) { return kids[sel] || (kids[sel] = el()); }
    };
  }
  const byId = {};
  return {
    getElementById(id) {
      if (!byId[id]) {
        byId[id] = el();
        if (id === 'ib-chips') for (let i = 0; i < 4; i++) byId[id].children.push(el());   // the four chip places
        if (id === 'ib-marks' || id === 'epg-d-marks') for (let i = 0; i < 5; i++) byId[id].children.push(el());
      }
      return byId[id];
    }
  };
}

function setup(settings) {
  const sandbox = { console, Math, Date, Object, Array, String, JSON, Number, Error };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  for (const f of ['store.js', 'main.js', 'state.js', 'engine.mock.js', 'ui/util.js', 'ui/marks.js', 'ui/osd.js', 'ui/status.js', 'ui/epg.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8'), sandbox, { filename: f });
  }
  const FTV = sandbox.FTV;
  const clock = new FakeClock();
  const timing = { now: () => clock.now(), setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id) };
  const engine = FTV.createMockEngine(Object.assign({ random: () => 0.5 }, timing));
  const store = FTV.createStore(Object.assign({ engine, settings: settings || {} }, timing));
  const doc = makeDom();
  FTV.boot({ doc, engine, store, attachKeys: false });
  clock.advance(4000);
  assert.strictEqual(store.getState().phase, 'playing');
  const t = {
    clock, store, s: () => store.getState(),
    text: (id) => doc.getElementById(id).textContent,
    on: (id) => doc.getElementById(id).classList.contains('is-on'),
    has: (id, c) => doc.getElementById(id).classList.contains(c),
    press: (...keys) => keys.forEach((k) => { store.press(k); clock.advance(150); }),
    menu(key) {
      if (key === 'fav') { t.press('green', 'up'); while (t.store.chanRows()[t.store.chanIndex()].key !== 'fav') t.press('down'); return t.press('ok'); }   // the channel menu's last row
      t.press('back');
      const row = store.menuRows().findIndex((r) => r.key === key);
      for (let i = 0; i < row; i++) t.press('down');
      t.press('ok');
    },
    closeAll() { for (let i = 0; i < 4 && store.getState().overlay; i++) t.press('back'); },
    // a channel row of the guide
    chan(i) {
      const el = doc.getElementById('gc-row-' + i);
      return { name: el.querySelector('.gc-name').textContent, status: el.querySelector('.gc-status').textContent, off: el.classList.contains('is-off') };
    },
    // the user's way to one favourite: the tuned channel, in the channel menu
    oneFavourite() {
      t.menu('fav');
      t.closeAll();
      assert.strictEqual(store.listFor('fav').length, 1);
    },
    // the user's way to a favourites list to zap in: two stars in the editor (the tuned channel
    // and the next one), then menu › Favoriten, OK
    favourites() {
      t.menu('favedit');
      t.press('ok', 'down', 'ok', 'back');
      assert.strictEqual(store.listFor('fav').length, 2);
      t.menu('favlist');
      t.press('ok');
      clock.advance(3000);
      assert.strictEqual(store.getState().zapTab, 'fav');
    },
    done() { store.destroy(); engine.mock.reset(); }
  };
  return t;
}

test('U10 infobar: the status line names a list other than "Alle Sender", also while switching', () => {
  const t = setup();
  t.press('right');
  assert.ok(t.on('ov-infobar'));
  assert.strictEqual(t.text('ib-status'), '', '"Alle Sender" is not named');
  t.closeAll();
  t.menu('favedit');
  t.press('ok', 'down', 'ok', 'back');             // two favourites
  t.menu('favlist');
  t.store.press('ok');                             // tunes from the favourites list
  assert.strictEqual(t.s().zapTab, 'fav');
  assert.strictEqual(t.text('ib-status'), 'Schaltet um … · Liste: Favoriten');
  assert.ok(t.has('ib-status', 'is-info'));
  t.clock.advance(10000);                          // playing, the infobar gone
  t.press('right');
  assert.ok(t.on('ov-infobar'));
  assert.strictEqual(t.text('ib-status'), 'Liste: Favoriten');
  assert.ok(!t.has('ib-status', 'is-info'));
  // ▲ goes to the other favourite and says so
  t.clock.advance(10000);
  const other = t.store.listFor('fav').filter((c) => c.id !== t.s().tuned)[0];
  t.store.press('up');
  assert.strictEqual(t.s().cur, other.id);
  assert.strictEqual(t.text('ib-name'), other.name);
  assert.strictEqual(t.text('ib-status'), 'Schaltet um … · Liste: Favoriten');
  t.done();
});

test('U10 infobar: a favourites list of one channel is not the list ▲ ▼ go through: no name, no hint', () => {
  const t = setup();
  t.oneFavourite();
  t.menu('favlist');
  t.store.press('ok');                             // OK on the only favourite: it plays, the list stays "Alle Sender"
  assert.strictEqual(t.s().overlay, null);
  assert.strictEqual(t.store.zapListTab(), 'all');
  assert.strictEqual(t.text('ib-status'), 'Schaltet um …');
  t.clock.advance(10000);
  assert.ok(!t.on('ov-infobar') && !t.on('ov-toast'));
  const tuned = t.s().tuned;
  t.store.press('up');                             // goes on through all channels
  assert.notStrictEqual(t.s().cur, tuned);
  assert.strictEqual(t.s().cur, t.store.listFor('all')[1].id);
  assert.ok(t.on('ov-infobar'));
  assert.strictEqual(t.text('ib-status'), 'Schaltet um …');
  assert.ok(!t.on('ov-toast'), 'no hint about a list with one channel');
  assert.strictEqual(t.s().toast, '');
  t.clock.advance(10000);
  t.press('right');
  assert.strictEqual(t.text('ib-status'), '');
  t.done();
});

test('U10 infobar: browsing ("Durchblättern") shows the list next to the preview text', () => {
  const t = setup({ arrowZap: false });
  t.clock.advance(10000);
  t.press('up');                                   // "Alle Sender": the preview text alone
  assert.ok(t.s().browse);
  assert.strictEqual(t.text('ib-status'), 'Vorschau – OK schaltet um');
  assert.ok(t.has('ib-status', 'is-info'));
  t.press('back');
  t.favourites();                                  // two favourites are the zap list
  t.clock.advance(10000);
  t.press('up');
  assert.ok(t.s().browse);
  assert.strictEqual(t.text('ib-name'), t.s().channels[t.s().browse].name);
  assert.strictEqual(t.text('ib-status'), 'Vorschau – OK schaltet um · Liste: Favoriten');
  assert.ok(!t.on('ov-toast'));
  t.done();
});

test('U10 infobar: when fewer than two favourites are left the list is not named any more', () => {
  const t = setup();
  t.favourites();
  t.clock.advance(10000);
  t.menu('fav');                                   // the tuned channel's star off, in the channel menu
  t.closeAll();
  assert.strictEqual(t.store.listFor('fav').length, 1);
  assert.strictEqual(t.s().zapTab, 'all');
  t.clock.advance(10000);
  t.press('right');
  assert.ok(t.on('ov-infobar'));
  assert.strictEqual(t.text('ib-status'), '');
  t.closeAll();
  // the same through the editor: it is looked at when the editor closes
  t.menu('favedit');
  t.press('ok');                                   // two again
  assert.strictEqual(t.store.listFor('fav').length, 2);
  t.closeAll();
  t.menu('favlist');
  t.press('ok');
  t.clock.advance(10000);
  t.press('right');
  assert.strictEqual(t.text('ib-status'), 'Liste: Favoriten');
  t.menu('favedit');
  t.press('ok');                                   // one
  t.closeAll();
  assert.strictEqual(t.s().zapTab, 'all');
  t.press('right');
  assert.strictEqual(t.text('ib-status'), '');
  t.done();
});

test('U10 guide: opens on the list ▲ ▼ go through and marks it in its head; ◄ there changes the list', () => {
  const t = setup();
  const active = () => [0, 1, 2, 3].map((i) => t.text('epg-tab-' + i)).filter((x, i) => t.has('epg-tab-' + i, 'is-active'));
  t.press('guide');
  assert.deepStrictEqual(active(), ['Alle Sender']);
  assert.strictEqual(t.store.epgList().length, 29);
  t.closeAll();
  t.favourites();
  t.press('guide');
  assert.ok(t.on('ov-epg'));
  assert.deepStrictEqual(active(), ['Favoriten']);
  // the guide shows the list ▲ ▼ go through: the two favourites, each with what runs there
  const favs = t.store.listFor('fav');
  assert.strictEqual(t.store.epgList().length, 2);
  assert.deepStrictEqual([t.chan(0).name, t.chan(1).name], [favs[0].name, favs[1].name]);
  assert.strictEqual(t.chan(0).status, t.store.programmes(favs[0], 1)[0].title);
  assert.ok(!t.chan(1).off && t.chan(2).off);
  // ◄ in the guide: all channels, the cursor on the one that plays
  t.press('left');
  assert.deepStrictEqual(active(), ['Alle Sender']);
  assert.strictEqual(t.store.epgList().length, 29);
  assert.ok(!t.chan(2).off);
  assert.strictEqual(t.store.epgList()[t.s().epgCur].id, t.s().tuned);
  // looking at another list changes nothing for ▲ ▼; OK on a channel there does
  t.press('back');
  assert.ok(!t.on('ov-epg'));
  assert.strictEqual(t.s().zapTab, 'fav');
  t.press('guide', 'left', 'down', 'ok');
  t.clock.advance(3000);
  assert.strictEqual(t.s().zapTab, 'all');
  t.press('guide');
  assert.deepStrictEqual(active(), ['Alle Sender']);
  t.done();
});

test('U10 guide: a favourites list of one channel does not narrow the guide', () => {
  const t = setup();
  t.oneFavourite();
  t.menu('favlist');
  t.press('ok');
  t.clock.advance(3000);
  t.press('guide');
  assert.ok(t.on('ov-epg'));
  assert.ok(t.has('epg-tab-0', 'is-active'), 'all channels');
  assert.strictEqual(t.store.epgList().length, 29);
  assert.ok(!t.chan(1).off && !t.chan(7).off);
  // nor do favourites that were the list to go through and have shrunk to one
  t.closeAll();
  t.menu('favedit');
  t.press('down', 'ok', 'back');                   // a second star
  t.menu('favlist');
  t.press('ok');
  assert.strictEqual(t.s().zapTab, 'fav');
  t.menu('favedit');
  t.press('down', 'ok');                           // and off again
  assert.deepStrictEqual([t.s().zapTab, t.store.zapListTab()], ['fav', 'all'], 'while the editor is open');
  t.closeAll();
  assert.strictEqual(t.s().zapTab, 'all', 'the stored choice follows when the editor closes');
  t.press('guide');
  assert.ok(t.has('epg-tab-0', 'is-active'), 'all channels');
  assert.strictEqual(t.store.epgList().length, 29);
  t.done();
});
