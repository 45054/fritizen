// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Work package U10: the list ▲ ▼, the CH rocker, browsing and the guide go through (the zap
// list). The dead end it prevents: one favourite, the favourites chosen in the channel list,
// and ▲ ▼ with nowhere to go. A list of one channel is no zap list: the keys go
// through the full list until the chosen list holds two channels, and favourites that shrink
// below two give the zap list back to the full list for good.
const test = require('node:test');
const assert = require('node:assert');
const { setup, fixture } = require('./state.helpers.js');

function storageWith(values) {
  const m = Object.assign({}, values || {});
  return { get: (k) => (k in m ? m[k] : null), set: (k, v) => { m[k] = v; }, m };
}
const ref = (id, name, mux) => ({ id, name, mux, kind: 'hd' });
const closeAll = (t) => { for (let i = 0; i < 4 && t.s().overlay; i++) t.press('back'); };
const ids = (list) => list.map((c) => c.id);
// A menu entry by its key, opened (or switched) with OK, from the plain picture.
function menu(t, key) {
  closeAll(t);
  if (key === 'fav') { t.press('green', 'up'); while (t.store.chanRows()[t.store.chanIndex()].key !== 'fav') t.press('down'); return t.press('ok'); }   // the channel menu's last row
  t.press('back');
  const row = t.store.menuRows().findIndex((r) => r.key === key);
  assert.ok(row >= 0, 'menu entry ' + key);
  for (let i = 0; i < row; i++) t.press('down');
  t.press('ok');
}
function playing(t) {
  t.engine.emit('state', { phase: 'playing', channelId: t.s().tuned });
  t.settle();
  t.engine.clear();
}
// The channels `favs` as favourites (the menu switch on each), ending on the first of them.
function star(t, favs) {
  favs.slice().reverse().forEach((id) => {
    t.store.zapTo(id);
    menu(t, 'fav');
    assert.strictEqual(t.s().favs[id], true, id);
  });
  closeAll(t);
  playing(t);
}
// What the user does to zap through the favourites: menu › Favoriten, OK on the tuned channel.
function chooseFavourites(t) {
  menu(t, 'favlist');
  assert.deepStrictEqual([t.s().overlay, t.s().listTab], ['list', 'fav']);
  t.press('ok');
  assert.strictEqual(t.s().overlay, null);
  playing(t);
}

test('U10: one favourite and the favourites chosen: ▲ ▼ and CH still go through all channels', () => {
  const t = setup();
  star(t, ['h1']);
  chooseFavourites(t);
  assert.deepStrictEqual(ids(t.store.listFor('fav')), ['h1']);
  // a list of one channel does not become the zap list
  assert.deepStrictEqual([t.s().zapTab, t.store.zapListTab(), t.store.zapList().length], ['all', 'all', 32]);
  assert.strictEqual(t.storage.m['ftv.tab'], undefined, 'nothing to store: the zap list did not change');
  const steps = [['up', 'h2'], ['up', 'h3'], ['down', 'h2'], ['chup', 'h3'], ['chdown', 'h2']];
  for (const [key, to] of steps) {
    t.settle();
    t.engine.clear();
    t.press(key);
    assert.deepStrictEqual(t.tunes(), [to], key);
    assert.deepStrictEqual([t.s().cur, t.s().toast, t.s().osd], [to, '', true], key);
  }
  // the guide lists what the keys go through: every channel
  menu(t, 'epg');
  assert.deepStrictEqual([t.s().overlay, t.store.epgList().length, t.s().epgCur], ['epg', 32, 1]);
});

test('U10: browsing ("Durchblättern") with one favourite shows the other channels; with two, the favourites', () => {
  const t = setup({ deps: { settings: { arrowZap: false } } });
  star(t, ['h1']);
  chooseFavourites(t);
  t.press('up');
  assert.deepStrictEqual([t.s().browse, t.s().osd, t.s().toast], ['h2', true, '']);
  assert.deepStrictEqual(t.tunes(), []);
  t.press('ok');                                   // OK switches to the channel shown
  assert.deepStrictEqual(t.tunes(), ['h2']);
  playing(t);
  // a second favourite and the favourites chosen again: now they are the zap list
  star(t, ['h5']);
  chooseFavourites(t);
  assert.deepStrictEqual([t.s().zapTab, t.store.zapListTab(), ids(t.store.zapList())], ['fav', 'fav', ['h1', 'h5']]);
  assert.strictEqual(t.s().tuned, 'h5');
  t.press('up');
  assert.deepStrictEqual([t.s().browse, t.s().toast], ['h1', '']);
  t.press('up');
  assert.deepStrictEqual([t.s().browse, t.s().toast], [null, '']);   // back on the tuned one
  assert.deepStrictEqual(t.tunes(), []);
});

test('U10: with two or more favourites chosen the favourites are the zap list, and the guide opens on them', () => {
  const t = setup();
  star(t, ['h1', 'h4', 'h9']);
  assert.strictEqual(t.s().zapTab, 'all', 'favourites alone do not change the zap list');
  chooseFavourites(t);
  assert.deepStrictEqual([t.s().zapTab, t.store.zapListTab(), t.storage.m['ftv.tab']], ['fav', 'fav', 'fav']);
  assert.deepStrictEqual(ids(t.store.zapList()), ['h1', 'h4', 'h9']);
  t.press('guide');
  assert.deepStrictEqual([t.s().epgTab, ids(t.store.epgList())], ['fav', ['h1', 'h4', 'h9']]);
  t.press('back');
  const steps = [['up', 'h4'], ['chup', 'h9'], ['up', 'h1'], ['down', 'h9']];
  for (const [key, to] of steps) {
    t.settle();
    t.engine.clear();
    t.press(key);
    assert.deepStrictEqual(t.tunes(), [to], key);
  }
  // from a channel outside the list (by number) the next step leads into it
  t.store.zapTo('h7');
  playing(t);
  t.press('up');
  assert.deepStrictEqual(t.tunes(), ['h4']);
  // the channel list opens on the list the keys go through
  t.press('ok');
  assert.deepStrictEqual([t.s().overlay, t.s().listTab], ['list', 'fav']);
});

test('U10: OK in the channel list makes that list the zap list only when it holds more than one channel', () => {
  const t = setup();
  const f = fixture();
  f.channels = f.channels.filter((c) => c.id !== 'r2');
  f.lists.radio = ['r1'];
  t.engine.emit('channels', f);
  t.press('ok', 'right', 'right');                 // channel list: Alle Sender › Favoriten › Radio
  assert.deepStrictEqual([t.s().listTab, ids(t.store.listFor('radio'))], ['radio', ['r1']]);
  t.press('ok');
  assert.deepStrictEqual(t.tunes(), ['r1']);
  assert.deepStrictEqual([t.s().zapTab, t.store.zapListTab()], ['all', 'all']);
  playing(t);
  t.press('down');                                 // not locked in on the one radio channel
  assert.deepStrictEqual(t.tunes(), ['s2']);
  assert.strictEqual(t.s().toast, '');
  // two radio channels: the radio list is the zap list
  const u = setup();
  u.press('ok', 'right', 'right', 'ok');
  assert.deepStrictEqual(u.tunes(), ['r1']);
  assert.deepStrictEqual([u.s().zapTab, u.store.zapListTab(), u.storage.m['ftv.tab']], ['radio', 'radio', 'radio']);
  playing(u);
  u.press('down', 'down');
  assert.deepStrictEqual(u.s().cur, 'r1', 'two steps in a list of two lead back');
});

test('U10: a box with a single channel: ▲ ▼ and CH show the infobar and tune nothing', () => {
  for (const arrowZap of [true, false]) {
    const t = setup({ deps: { settings: { arrowZap } } });
    const f = fixture();
    f.channels = [f.channels[0]];
    f.lists = { all: ['h1'], hd: [], sd: [], radio: [] };
    t.engine.emit('channels', f);
    playing(t);
    assert.deepStrictEqual(ids(t.store.zapList()), ['h1']);
    for (const key of ['up', 'down', 'chup', 'chdown']) {
      t.settle();
      t.press(key);
      assert.deepStrictEqual(t.tunes(), [], key + ': the same channel is not tuned again');
      assert.deepStrictEqual([t.s().osd, t.s().toast, t.s().browse], [true, '', null], key);
      assert.deepStrictEqual([t.s().cur, t.s().tuned, t.s().phase], ['h1', 'h1', 'playing']);
    }
    // the infobar stays its usual 4 s
    t.clock.advance(3900);
    assert.strictEqual(t.s().osd, true);
    t.clock.advance(200);
    assert.strictEqual(t.s().osd, false);
    // held: no tune at key up either
    t.store.press('up', true);
    t.store.press('up', true);
    t.store.keyUp('up');
    assert.deepStrictEqual(t.tunes(), []);
    // a number being typed is dropped, as with any zap key
    t.press('d5', 'up');
    assert.strictEqual(t.s().digits, '');
    t.clock.advance(2000);
    assert.deepStrictEqual(t.tunes(), []);
  }
});

test('U10: zapListTab is the list the keys go through: the zap tab, or the first tab while it holds fewer than two channels', () => {
  // two stored favourites, one of them not in this list: the zap tab stays "fav" (the other may
  // come back with the next list) but the keys and the screen use "Alle Sender"
  const stored = { 'ftv.tab': 'fav', 'ftv.favs': [ref('gone', 'Weg', 'm/9'), ref('h3', 'HD Sender 3', 'm/0')] };
  const t = setup({ storage: storageWith(stored) });
  assert.deepStrictEqual(t.s().favs, { h3: true });
  assert.deepStrictEqual([t.s().zapTab, t.store.zapListTab()], ['fav', 'all']);
  assert.strictEqual(t.store.zapList().length, 32);
  t.press('guide');
  assert.deepStrictEqual([t.s().epgTab, t.store.epgList().length], ['all', 32]);
  t.press('back');
  t.settle();
  t.engine.clear();
  t.press('up');
  assert.deepStrictEqual(t.tunes(), ['h2']);
  // none of them in this list: the same
  const n = setup({ storage: storageWith({ 'ftv.tab': 'fav', 'ftv.favs': [ref('gone', 'Weg', 'm/9'), ref('away', 'Fort', 'm/8')] }) });
  assert.deepStrictEqual([n.s().favs, n.s().zapTab, n.store.zapListTab(), n.store.zapList().length], [{}, 'fav', 'all', 32]);
  // "HD und SD getrennt": the first tab is the HD list
  const sep = setup({ deps: { settings: { separate: true } }, fixture: { separate: true }, storage: storageWith(stored) });
  assert.deepStrictEqual([sep.s().zapTab, sep.store.zapListTab(), sep.store.zapList().length], ['fav', 'hd', 30]);
});

test('U10: the menu switch takes a favourite away while the favourites are the zap list: with one left, back to the full list, stored', () => {
  const t = setup();
  star(t, ['h1', 'h4', 'h9']);
  chooseFavourites(t);
  assert.strictEqual(t.storage.m['ftv.tab'], 'fav');
  menu(t, 'fav');                                  // h1 off: two are left
  assert.strictEqual(t.s().toast, 'Favorit entfernt: HD Sender 1');
  assert.deepStrictEqual([t.s().favs, t.s().zapTab], [{ h4: true, h9: true }, 'fav']);
  t.store.zapTo('h4');
  menu(t, 'fav');                                  // h4 off: one is left
  closeAll(t);
  assert.deepStrictEqual(t.s().favs, { h9: true });
  assert.deepStrictEqual([t.s().zapTab, t.store.zapListTab(), t.storage.m['ftv.tab']], ['all', 'all', 'all']);
  // new favourites later do not narrow the keys again by themselves
  star(t, ['h4', 'h1']);
  assert.deepStrictEqual(ids(t.store.listFor('fav')), ['h1', 'h4', 'h9']);
  assert.strictEqual(t.s().tuned, 'h4');
  t.press('up');
  assert.deepStrictEqual(t.tunes(), ['h5']);
  assert.deepStrictEqual([t.s().zapTab, t.storage.m['ftv.tab']], ['all', 'all']);
});

test('U10: Red in the channel list takes favourites away: with two left they stay the zap list, with one left not', () => {
  const t = setup();
  star(t, ['h1', 'h4', 'h9']);
  chooseFavourites(t);
  t.press('ok');                                   // channel list on the favourites, cursor on h1
  assert.deepStrictEqual([t.s().listTab, t.s().listCur], ['fav', 0]);
  t.press('red');                                  // h1 off: h4, h9 are left
  assert.deepStrictEqual([t.s().favs, t.s().zapTab], [{ h4: true, h9: true }, 'fav']);
  t.press('red');                                  // h4 off: h9 is left
  assert.deepStrictEqual(t.s().favs, { h9: true });
  assert.strictEqual(t.s().toast, 'Favorit entfernt: HD Sender 4');
  assert.deepStrictEqual([t.s().zapTab, t.store.zapListTab(), t.storage.m['ftv.tab']], ['all', 'all', 'all']);
  assert.deepStrictEqual([t.s().overlay, t.s().listTab, t.s().listCur], ['list', 'fav', 0], 'the list stays on the favourites');
  t.press('red');                                  // h9 off: none left
  assert.deepStrictEqual([t.s().favs, t.s().zapTab], [{}, 'all']);
  assert.deepStrictEqual([t.s().overlay, t.s().listTab], ['list', 'fav'], 'the list stays on the (empty) favourites');
  assert.deepStrictEqual(t.tunes(), []);
});

test('U10: "HD und SD getrennt": favourites that shrink to one go back to the list of the tuned channel', () => {
  const t = setup({ deps: { settings: { separate: true } }, fixture: { separate: true } });
  star(t, ['s1', 'h2']);
  chooseFavourites(t);
  assert.deepStrictEqual([t.s().zapTab, t.s().tuned], ['fav', 's1']);
  menu(t, 'fav');
  closeAll(t);
  assert.deepStrictEqual([t.s().favs, t.s().zapTab, t.storage.m['ftv.tab']], [{ h2: true }, 'sd', 'sd']);
});

test('U10: the favourites editor: removing does not change the zap list while it is open; closing it with fewer than two does', () => {
  const t = setup();
  star(t, ['h1', 'h4']);
  chooseFavourites(t);
  assert.strictEqual(t.s().zapTab, 'fav');
  menu(t, 'favedit');
  assert.strictEqual(t.s().listCur, 0);
  t.press('ok');                                   // h1 off: one left
  assert.deepStrictEqual([t.s().favs, t.s().zapTab, t.storage.m['ftv.tab']], [{ h4: true }, 'fav', 'fav']);
  t.press('down', 'ok');                           // h2 on: two again
  assert.deepStrictEqual(t.s().favs, { h4: true, h2: true });
  t.press('back');
  assert.deepStrictEqual([t.s().overlay, t.s().zapTab, ids(t.store.zapList())], [null, 'fav', ['h2', 'h4']], 'two favourites when it closes: they stay');
  // down to one, closed with Zurück
  menu(t, 'favedit');
  t.press('down', 'ok');                           // h2 off
  assert.deepStrictEqual([t.s().favs, t.s().zapTab], [{ h4: true }, 'fav']);
  assert.strictEqual(t.store.zapListTab(), 'all', 'the keys would already go through all channels');
  t.press('back');
  assert.deepStrictEqual([t.s().overlay, t.s().zapTab, t.storage.m['ftv.tab']], [null, 'all', 'all']);
  // for good: a second favourite set in the editor later does not bring the favourites back
  menu(t, 'favedit');
  t.press('ok');                                   // h1 on
  t.press('back');
  assert.deepStrictEqual([t.s().favs, t.s().zapTab, t.store.zapListTab()], [{ h4: true, h1: true }, 'all', 'all']);
  assert.deepStrictEqual(t.tunes(), []);
});

test('U10: the favourites editor closed by an error gives the zap list back in the same way', () => {
  const t = setup();
  star(t, ['h1', 'h4']);
  chooseFavourites(t);
  menu(t, 'favedit');
  t.press('ok');                                   // h1 off
  assert.strictEqual(t.s().zapTab, 'fav');
  t.engine.emit('error', { code: 'NO_DATA', channelId: 'h1', detail: '' });
  assert.deepStrictEqual([t.s().overlay, t.s().error.code], [null, 'NO_DATA']);
  assert.deepStrictEqual([t.s().zapTab, t.storage.m['ftv.tab']], ['all', 'all']);
});

test('U10: a stored favourites tab with fewer than two stored favourites starts as the full list; with two it stays', () => {
  const h3 = ref('h3', 'HD Sender 3', 'm/0'), h5 = ref('h5', 'HD Sender 5', 'm/2');
  const none = setup({ storage: storageWith({ 'ftv.tab': 'fav' }) });
  assert.deepStrictEqual([none.s().zapTab, none.s().listTab], ['all', 'all']);
  const one = setup({ storage: storageWith({ 'ftv.tab': 'fav', 'ftv.favs': [h3] }) });
  assert.deepStrictEqual([one.s().zapTab, one.s().listTab, one.store.zapList().length], ['all', 'all', 32]);
  assert.deepStrictEqual(one.s().favs, { h3: true }, 'the favourite itself is kept');
  const two = setup({ storage: storageWith({ 'ftv.tab': 'fav', 'ftv.favs': [h3, h5] }) });
  assert.deepStrictEqual([two.s().zapTab, two.s().listTab, ids(two.store.zapList())], ['fav', 'fav', ['h3', 'h5']]);
  const sep = setup({ deps: { settings: { separate: true } }, fixture: { separate: true }, storage: storageWith({ 'ftv.tab': 'fav', 'ftv.favs': [h3] }) });
  assert.deepStrictEqual([sep.s().zapTab, sep.store.zapList().length], ['hd', 30]);
  // The corrected tab is stored at once, so favourites added later do not narrow zapping at
  // the next start without the user choosing that list; a tab that stays is not written.
  assert.deepStrictEqual([none.storage.m['ftv.tab'], one.storage.m['ftv.tab'], sep.storage.m['ftv.tab']], ['all', 'all', 'hd']);
  assert.strictEqual(two.storage.m['ftv.tab'], 'fav');
  one.press('back');
  for (let i = one.store.menuRows().findIndex((r) => r.key === 'favedit'); i > 0; i--) one.press('down');
  one.press('ok', 'ok', 'back');
  assert.strictEqual(Object.keys(one.s().favs).length, 2, 'a second favourite, set in the editor');
  const again = setup({ storage: one.storage });
  assert.deepStrictEqual([again.s().zapTab, again.store.zapList().length], ['all', 32]);
});
