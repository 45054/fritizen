// SPDX-License-Identifier: GPL-3.0-or-later
// The marks of a programme (`marks` of an `epg` event, docs/engine-interface.md) as short
// German texts, and the line they stand in: the genre as a word, then small outlined marks:
// "ab 12", "UT", "AD", "5.1". Used by the infobar (js/ui/osd.js) and the guide's detail card
// (js/ui/epg.js). Loaded after js/ui/util.js.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var ui = FTV.ui = FTV.ui || {};

  // Genres of EN 300 468 table 29: the word of the group (first nibble), and for some of its
  // entries (both nibbles) a closer one. Most broadcasters send the group only, and several use
  // 0x10 for every series and children's programme, hence "Film/Serie".
  var GROUPS = {
    1: 'Film/Serie', 2: 'Nachrichten', 3: 'Show', 4: 'Sport', 5: 'Kinder', 6: 'Musik',
    7: 'Kultur', 8: 'Gesellschaft', 9: 'Wissen', 10: 'Freizeit', 12: 'Erotik'
  };
  var GENRES = {
    0x11: 'Krimi', 0x12: 'Abenteuer', 0x13: 'Fantasy', 0x14: 'Komödie', 0x15: 'Serie',
    0x16: 'Romantik', 0x17: 'Drama', 0x18: 'Erotik',
    0x22: 'Magazin', 0x23: 'Doku', 0x24: 'Gespräch',
    0x31: 'Quiz', 0x33: 'Talk',
    0x43: 'Fußball', 0x44: 'Tennis', 0x46: 'Leichtathletik', 0x47: 'Motorsport',
    0x48: 'Wassersport', 0x49: 'Wintersport', 0x4A: 'Reitsport', 0x4B: 'Kampfsport',
    0x55: 'Trickfilm', 0x62: 'Klassik', 0x64: 'Jazz', 0x66: 'Ballett',
    0x73: 'Religion', 0x75: 'Literatur', 0x76: 'Kino',
    0x81: 'Reportage', 0x82: 'Wirtschaft', 0x83: 'Porträt',
    0x91: 'Natur', 0x92: 'Technik', 0x93: 'Medizin', 0x94: 'Länder', 0x97: 'Sprachen',
    0xA1: 'Reise', 0xA2: 'Basteln', 0xA3: 'Auto', 0xA4: 'Fitness', 0xA5: 'Kochen',
    0xA6: 'Shopping', 0xA7: 'Garten'
  };

  ui.genreText = function (code) {
    return GENRES[code] || GROUPS[code >> 4] || '';
  };

  // The texts for a programme, always five, '' for what it is not announced with.
  ui.markTexts = function (programme) {
    var m = (programme && programme.marks) || {};
    return [m.genre ? ui.genreText(m.genre) : '', m.age ? 'ab ' + m.age : '', m.subs ? 'UT' : '', m.ad ? 'AD' : '', m.surround ? '5.1' : ''];
  };

  // `el`: an element of class `marks` with five children; `is-none` when it shows nothing.
  ui.setMarks = function (el, programme) {
    var texts = ui.markTexts(programme), any = false;
    for (var i = 0; i < texts.length; i++) {
      ui.setText(el.children[i], texts[i]);
      if (texts[i]) any = true;
    }
    ui.setClass(el, 'is-none', !any);
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = ui;
})(typeof self !== 'undefined' ? self : this);
