// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const ui = require('../js/ui/util.js');
require('../js/ui/marks.js');

test('badgeColor is stable and ignores the HD suffix', () => {
  assert.strictEqual(ui.badgeColor('Das Erste HD'), ui.badgeColor('Das Erste'));
  assert.strictEqual(ui.badgeColor('ZDF HD'), ui.badgeColor('zdf  hd'));
  assert.notStrictEqual(ui.badgeColor('ZDF HD'), ui.badgeColor('arte HD'));
  assert.match(ui.badgeColor('ZDF'), /^hsl\(\d{1,3}, 48%, 32%\)$/);
});

test('setText and setClass write only on change', () => {
  let writes = 0;
  const el = {
    set textContent(v) { writes++; },
    classList: { toggle() { writes++; } }
  };
  ui.setText(el, 'a'); ui.setText(el, 'a'); ui.setText(el, 'b');
  ui.setClass(el, 'is-on', true); ui.setClass(el, 'is-on', 1); ui.setClass(el, 'is-on', false);
  assert.strictEqual(writes, 4);
});

test('marks: genre words, and the texts of a programme in their fixed places', () => {
  const mui = (global.FTV && global.FTV.ui && global.FTV.ui.markTexts) ? global.FTV.ui : require('../js/ui/marks.js');
  assert.deepStrictEqual([0x10, 0x11, 0x1F, 0x43, 0x40, 0xC0].map(mui.genreText), ['Film/Serie', 'Krimi', 'Film/Serie', 'Fußball', 'Sport', 'Erotik']);
  assert.deepStrictEqual([0x00, 0xB0, 0xF1].map(mui.genreText), ['', '', '']);
  assert.deepStrictEqual(mui.markTexts({ marks: { subs: true, age: 6, genre: 0x55 } }), ['Trickfilm', 'ab 6', 'UT', '', '']);
  for (const p of [null, undefined, {}, { marks: {} }]) assert.deepStrictEqual(mui.markTexts(p), ['', '', '', '', '']);
  // every word is short enough for its line
  for (let i = 0; i < 256; i++) assert.ok(mui.genreText(i).length <= 14, mui.genreText(i));
});
