// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Work package U9: the menu, the number picker, the favourites editor, the key help and the key
// table router (js/state.js), against the fake engine and clock of test/state.helpers.js.
const test = require('node:test');
const assert = require('node:assert');
const { setup, createStore } = require('./state.helpers.js');

const MENU_KEYS = createStore.MENU.map((m) => m.key);
const row = (key) => MENU_KEYS.indexOf(key);
// Plain picture -> menu -> the entry `key` (moving down) -> OK.
function viaMenu(t, key) {
  t.press('back');
  for (let i = 0; i < row(key); i++) t.press('down');
  t.press('ok');
}

test('menu: the entries, in this order', () => {
  assert.deepStrictEqual(MENU_KEYS, ['epg', 'list', 'pick', 'sweep', 'favlist', 'favedit', 'chan', 'settings', 'diag', 'help', 'exit']);
  const t = setup();
  const rows = t.store.menuRows();
  assert.deepStrictEqual(rows.map((r) => r.key), MENU_KEYS);
  assert.deepStrictEqual(rows.map((r) => r.label), ['Programmübersicht', 'Senderliste', 'Sender nach Nummer', 'Programmdaten laden', 'Favoriten',
    'Favoriten bearbeiten', 'Teletext, Untertitel, Ton', 'Einstellungen',
    'Technische Infos', 'Tastenhilfe', 'Beenden']);
  // only the technical page's switch has a value
  assert.deepStrictEqual(rows.map((r) => r.value), ['', '', '', '', '', '', '', '', 'Aus', '', '']);
  assert.deepStrictEqual(rows.map((r) => r.icon), MENU_KEYS);
  // three groups: the channels and their programmes, the favourites, the channel that plays and the app
  assert.deepStrictEqual(rows.filter((r) => r.group).map((r) => r.key), ['favlist', 'chan']);
  assert.strictEqual(createStore.VERSION, 'Fritizen 1.4.0');
});

test('menu: up/down wrap, back closes, every entry opens its screen', () => {
  const t = setup();
  t.settle();
  t.press('back');
  assert.deepStrictEqual([t.s().overlay, t.s().menuRow], ['menu', 0]);
  t.press('up');
  assert.strictEqual(t.s().menuRow, MENU_KEYS.length - 1);
  t.press('down');
  assert.strictEqual(t.s().menuRow, 0);
  t.press('back');
  assert.strictEqual(t.s().overlay, null);
  const opens = { epg: 'epg', list: 'list', favlist: 'list', favedit: 'favedit', pick: 'pick', chan: 'chan', settings: 'settings', help: 'help', exit: 'exit' };
  // every entry is either one of these, a switch (next test), or the start of the reading
  // of the programme data (test/state.test.js, "sweep: the menu row ...")
  assert.deepStrictEqual(MENU_KEYS.filter((k) => !opens[k]), ['sweep', 'diag']);
  for (const key of Object.keys(opens)) {
    t.settle();
    viaMenu(t, key);
    assert.strictEqual(t.s().overlay, opens[key], key);
    if (key === 'list') assert.strictEqual(t.s().listTab, 'all');
    if (key === 'favlist') assert.strictEqual(t.s().listTab, 'fav');
    if (key === 'favedit') assert.strictEqual(t.s().listTab, 'edit');
    if (key === 'chan') assert.strictEqual(t.store.chanIndex(), 0);
    if (key === 'settings') assert.strictEqual(t.s().setRow, 0);
    if (key === 'exit') assert.strictEqual(t.s().exitSel, 0);
    t.press('back');
    assert.strictEqual(t.s().overlay, null, key + ' closes with back');
  }
});

test('menu: the technical page switches in place with OK, left and right', () => {
  const t = setup();
  t.settle();
  t.press('back');
  for (let i = 0; i < row('diag'); i++) t.press('down');
  t.press('right');
  assert.strictEqual(t.s().set.diag, true);
  assert.strictEqual(t.s().toast, 'Technische Infos an');
  assert.strictEqual(t.store.menuRows()[row('diag')].value, 'An');
  t.press('ok');
  assert.strictEqual(t.s().set.diag, false);
  assert.strictEqual(t.s().overlay, 'menu');
  t.press('up');                                 // "Einstellungen" is no switch: ◄ ► do nothing there
  assert.strictEqual(t.s().menuRow, row('settings'));
  const s = t.s();
  t.press('left', 'right');
  assert.strictEqual(t.s(), s);
});

test('menu: an error closes the menu', () => {
  const t = setup();
  t.settle();
  t.press('back');
  assert.strictEqual(t.s().overlay, 'menu');
  t.engine.emit('error', { code: 'NO_DATA', channelId: 'h1', detail: '' });
  assert.deepStrictEqual([t.s().overlay, t.s().error.code], [null, 'NO_DATA']);
  t.press('ok');                                 // closes the box (no action)
  assert.strictEqual(t.s().error, null);
});

// Programme data for the guide: three programmes per channel, the first one running.
function programmes(t, ids) {
  const now = t.clock.now();
  ids.forEach((id) => t.engine.emit('epg', {
    channelId: id, status: 'full',
    events: [0, 1, 2].map((i) => ({ start: now - 600000 + i * 3600000, end: now + 3000000 + i * 3600000, title: 'Sendung ' + (i + 1), desc: '' }))
  }));
}

test('guide: OK switches to the channel, also on a later programme; there is no reminder, and no key of the guide reads programme data', () => {
  let reminders = 0;
  const t = setup({ deps: { setReminder: () => { reminders++; } } });
  programmes(t, ['h1', 'h2']);
  t.settle();
  viaMenu(t, 'epg');
  t.press('down', 'right', 'down');              // h2, its second programme (not running yet)
  assert.deepStrictEqual([t.s().overlay, t.s().epgCur, t.s().epgPane, t.s().epgProg], ['epg', 1, true, 1]);
  // Yellow started the reading of the programme data up to 0.6; it is no key of the guide now
  assert.ok(createStore.KEYMAP.epg.every((r) => r.keys.indexOf('yellow') < 0));
  const s = t.s();
  t.press('yellow');
  assert.strictEqual(t.s(), s);
  t.press('ok');
  assert.strictEqual(t.s().overlay, null, 'the guide closes');
  assert.deepStrictEqual(t.tunes(), ['h2']);
  assert.deepStrictEqual([t.s().tuned, t.s().toast, t.s().osd], ['h2', '', true]);
  assert.strictEqual(reminders, 0);
  // no row of the key table starts it: the way is the menu entry "Programmdaten laden"
  assert.deepStrictEqual(t.engine.of('sweep'), []);
  const acts = new Set();
  Object.keys(createStore.KEYMAP).forEach((scr) => createStore.KEYMAP[scr].forEach((r) => acts.add(r.act)));
  assert.ok(!acts.has('startSweep'));
  assert.ok(MENU_KEYS.indexOf('sweep') >= 0);
});

test('favourites editor: every channel once, on the tuned one; OK sets and removes the star without toast or tune', () => {
  const t = setup();
  t.store.zapTo('h3');
  t.settle();
  t.engine.clear();
  viaMenu(t, 'favedit');
  assert.deepStrictEqual([t.s().overlay, t.store.screen(), t.s().listTab, t.s().listCur], ['favedit', 'favedit', 'edit', 2]);
  const all = t.store.listFor('edit');
  assert.deepStrictEqual(all.map((c) => c.id), t.store.visible().map((c) => c.id));
  assert.deepStrictEqual([all.length, all[0].id, all[33].id], [34, 'h1', 'r2'], 'the TV channels, then radio');
  t.press('ok');
  assert.deepStrictEqual(t.s().favs, { h3: true });
  assert.deepStrictEqual([t.s().overlay, t.s().listCur, t.s().toast], ['favedit', 2, ''], 'the star in the row says it');
  assert.deepStrictEqual(t.storage.m['ftv.favs'], [{ id: 'h3', name: 'HD Sender 3', mux: 'm/0', kind: 'hd' }]);
  t.press('ok');
  assert.deepStrictEqual([t.s().favs, t.storage.m['ftv.favs'], t.s().toast], [{}, [], '']);
  // ▲ ▼ move and wrap, the CH rocker pages, digits jump, Red is OK
  t.press('up');
  assert.strictEqual(t.s().listCur, 1);
  t.press('up', 'up');
  assert.strictEqual(t.s().listCur, 33);
  t.press('ok');                                 // a radio channel can be a favourite
  assert.deepStrictEqual(t.s().favs, { r2: true });
  t.press('down');
  assert.strictEqual(t.s().listCur, 0);
  t.press('chdown');
  assert.strictEqual(t.s().listCur, createStore.LIST_PAGE);
  t.press('chup', 'chup');
  assert.strictEqual(t.s().listCur, 0);
  t.press('d2', 'd5');                           // number 25
  assert.strictEqual(all[t.s().listCur].id, 'h25');
  t.press('red');
  assert.deepStrictEqual(t.s().favs, { r2: true, h25: true });
  assert.strictEqual(t.s().toast, '');
  // no lists to change and no other screen from here
  const s = t.s();
  t.press('left', 'right', 'guide', 'blue', 'yellow', 'green');
  assert.strictEqual(t.s(), s);
  t.press('back');
  assert.strictEqual(t.s().overlay, null);
  assert.deepStrictEqual(t.tunes(), [], 'nothing in the editor switches the channel');
  assert.strictEqual(t.s().tuned, 'h3');
  // the favourites list shows them in the order of the channel list
  assert.deepStrictEqual(t.store.listFor('fav').map((c) => c.id), ['h25', 'r2']);
});

test('favourites editor: OK in the empty favourites list opens it; no other empty list does', () => {
  const t = setup({ fixture: { radio: false } });
  t.settle();
  t.engine.clear();
  t.press('ok', 'right');                        // channel list › Favoriten (none yet)
  assert.deepStrictEqual([t.s().overlay, t.s().listTab, t.store.listFor('fav').length], ['list', 'fav', 0]);
  t.press('ok');
  assert.deepStrictEqual([t.s().overlay, t.s().listTab, t.s().listCur], ['favedit', 'edit', 0]);
  t.press('down', 'ok');                         // a star for h2
  assert.deepStrictEqual(t.s().favs, { h2: true });
  t.press('back');
  assert.strictEqual(t.s().overlay, null, 'Back ends the editor, it does not go back to the list');
  assert.deepStrictEqual(t.tunes(), []);
  // with a favourite, OK in the favourites list switches to it as in any list
  t.press('ok', 'right');
  assert.deepStrictEqual([t.s().listTab, t.s().listCur], ['fav', 0]);
  t.press('ok');
  assert.strictEqual(t.s().overlay, null);
  assert.deepStrictEqual(t.tunes(), ['h2']);
  // the radio list of a box without radio channels: OK does nothing
  t.press('ok', 'right', 'right');
  assert.deepStrictEqual([t.s().listTab, t.store.listFor('radio').length], ['radio', 0]);
  const s = t.s();
  t.press('ok');
  assert.strictEqual(t.s(), s);
});

test('favourites editor: a new channel list keeps it open; an error closes it', () => {
  const t = setup();
  t.settle();
  viaMenu(t, 'favedit');
  t.press('up');                                 // the last channel (a radio channel)
  assert.strictEqual(t.s().listCur, 33);
  t.engine.emit('channels', t.fixture({ radio: false }));
  assert.deepStrictEqual([t.s().overlay, t.s().listTab, t.s().listCur], ['favedit', 'edit', 31]);
  t.engine.emit('error', { code: 'NO_DATA', channelId: 'h1', detail: '' });
  assert.deepStrictEqual([t.s().overlay, t.s().error.code], [null, 'NO_DATA']);
});

test('number picker: starts at the tuned number, digits wrap, positions wrap, OK tunes', () => {
  const t = setup();
  t.settle();
  t.store.zapTo('h12');
  t.settle();
  t.engine.clear();
  viaMenu(t, 'pick');
  assert.deepStrictEqual(t.s().pick, { digits: '012', pos: 0 });
  assert.strictEqual(t.store.pickMatch().id, 'h12');
  t.press('down');                               // 0 -> 9
  assert.strictEqual(t.s().pick.digits, '912');
  t.press('up', 'right');
  assert.deepStrictEqual(t.s().pick, { digits: '012', pos: 1 });
  t.press('up', 'up');                           // 032
  assert.strictEqual(t.s().pick.digits, '032');
  assert.strictEqual(t.store.pickMatch().name, 'SD Zwei');
  t.press('left', 'left');                       // pos 1 -> 0 -> 2
  assert.strictEqual(t.s().pick.pos, 2);
  t.press('up');                                 // 033: no channel
  assert.strictEqual(t.store.pickMatch(), null);
  t.press('ok');
  assert.deepStrictEqual([t.s().overlay, t.s().toast], ['pick', 'Kein Sender mit Nummer 33']);
  assert.deepStrictEqual(t.tunes(), []);
  t.press('down', 'ok');
  assert.strictEqual(t.s().overlay, null);
  assert.strictEqual(t.s().pick, null);
  assert.deepStrictEqual(t.tunes(), ['s2']);
  assert.strictEqual(t.s().osd, true, 'the infobar shows the new channel');
});

test('number picker: pad digits type at the position; back cancels without tuning', () => {
  const t = setup();
  t.settle();
  viaMenu(t, 'pick');
  assert.deepStrictEqual(t.s().pick, { digits: '001', pos: 0 });
  t.press('d0', 'd2', 'd5', 'd7');
  assert.deepStrictEqual(t.s().pick, { digits: '027', pos: 2 });
  t.press('back');
  assert.deepStrictEqual([t.s().overlay, t.s().pick], [null, null]);
  assert.deepStrictEqual(t.tunes(), []);
});

test('key help: pages come from the key table; every arrow pages, OK and back close', () => {
  const t = setup();
  t.settle();
  viaMenu(t, 'help');
  const n = createStore.HELP_PAGES.length;
  assert.deepStrictEqual(createStore.HELP_PAGES.map((p) => p.id), ['tv', 'menu', 'list', 'favedit', 'epg', 'epgprog', 'pick', 'chan', 'read', 'ttx', 'ttxtoc', 'ttxnum', 'settings', 'addr', 'error', 'exit', 'reset']);
  assert.strictEqual(t.s().helpPage, 0);
  t.press('right', 'down');
  assert.strictEqual(t.s().helpPage, 2);
  t.press('left', 'up', 'up');
  assert.strictEqual(t.s().helpPage, n - 1);
  t.press('ok');
  assert.strictEqual(t.s().overlay, null);
  viaMenu(t, 'help');
  assert.strictEqual(t.s().helpPage, 0, 'opens on the first page');
  t.press('back');
  assert.strictEqual(t.s().overlay, null);
});

test('key help: base keys on the left, the shortcuts of this remote and its 123 pad on the right', () => {
  const tv = createStore.HELP_PAGES[0];
  assert.deepStrictEqual(tv.base.map((r) => r.label), ['▲ ▼', '◄', '►', 'OK', 'Zurück']);
  assert.deepStrictEqual(tv.extra.map((r) => r.label), ['CH ▲ ▼', 'CH drücken', 'Zurück lange', '0–9', 'INFO', 'Rot', 'Grün', 'Gelb', 'Blau']);
  for (const p of createStore.HELP_PAGES) {
    assert.ok(p.base.length > 0, p.id + ': every page has base keys');
    assert.ok(p.base.length <= 6 && p.extra.length <= 11, p.id + ': fits the pre-built rows');
    p.extra.forEach((r) => assert.ok(r.where === 'remote' || r.where === 'pad', p.id + ' ' + r.label));
  }
  const editor = createStore.HELP_PAGES.filter((p) => p.id === 'favedit')[0];
  assert.strictEqual(editor.title, 'Favoriten bearbeiten');
  assert.deepStrictEqual(editor.base.map((r) => r.label), ['▲ ▼', 'OK', 'Zurück']);
  assert.deepStrictEqual(editor.extra.map((r) => r.label), ['CH ▲ ▼', '0–9', 'Rot']);
  // A text may send the user to another key only if that key is a base key ("Wie ►", "Wie OK"),
  // and what a base key does is told without naming a shortcut key.
  const shortcut = /Rot|Grün|Gelb|Blau|INFO|123|CH\b|0–9/;
  for (const p of createStore.keyHelp()) {
    p.base.forEach((r) => assert.ok(!shortcut.test(r.text), p.id + ' ' + r.label + ': ' + r.text));
    p.extra.filter((r) => /^Wie /.test(r.text)).forEach((r) => assert.ok(/^Wie (►|OK)$/.test(r.text), p.id + ' ' + r.label + ': ' + r.text));
  }
  // keys of other remotes are not on the help pages, but in the table
  assert.ok(createStore.KEYMAP.tv.some((r) => r.keys[0] === 'prech'));
});

test('router: a row is looked up by screen; the error box leaves other keys to the picture', () => {
  const t = setup({ deps: { settings: { arrowZap: false } } });
  t.settle();
  t.engine.emit('error', { code: 'TUNERS_BUSY', channelId: 'h1', detail: '' });
  assert.strictEqual(t.store.screen(), 'error');
  t.engine.clear();
  t.press('up');                                 // preview of the next channel under the box
  assert.strictEqual(t.s().browse, 'h2');
  t.press('ok');                                 // OK switches to the preview rather than retrying
  assert.deepStrictEqual(t.tunes(), ['h2']);
  t.engine.emit('error', { code: 'TUNERS_BUSY', channelId: 'h2', detail: '' });
  t.engine.clear();
  t.press('ok');                                 // without a preview: retry
  assert.deepStrictEqual(t.tunes(), ['h2']);
});

test('router: every action named in the key table exists; unknown keys do nothing', () => {
  assert.doesNotThrow(() => setup());
  const t = setup();
  const s = t.s();
  t.press('menu', 'xyz', 'd');
  assert.strictEqual(t.s(), s);
  assert.strictEqual(createStore.keysLabel(['left', 'right', 'ok']), '◄ ► / OK');
  assert.strictEqual(createStore.keysLabel(['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8', 'd9']), '0–9');
});

test('details: right and INFO open them only for a channel with a known programme', () => {
  const t = setup();
  t.settle();
  t.press('right', 'right');
  assert.deepStrictEqual([t.s().osd, t.s().osdExt], [false, false]);
});
