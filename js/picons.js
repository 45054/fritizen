// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen logo source "Picons": where the picons collection (https://github.com/picons/picons)
// has the logo of a channel. Its files have names of their own, so a table is needed
// (js/picons-table.js, made by dev/logos/picons.js). No network, no DOM: used by the page's
// tiles and the logo loader's warm-up (js/ui/util.js `logoUrls`), the table's maker and the
// tests. Classic script, ES2017. Rules and figures: docs/logos.md.
//
//   FTV.picons.candidates('ZDF HD')
//     -> ['https://raw.githubusercontent.com/picons/picons/master/build-source/logos/zdf.default.svg', '….white.svg']
//
// The candidates are the versions of one logo in the order they are tried on the dark tile:
// `light` (made for a dark ground), `default`, `white`. They name the collection's current
// state, not a fixed one: a logo that is replaced or taken out there is so on the TV too.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  var BASE = 'https://raw.githubusercontent.com/picons/picons/master/build-source/logos/';
  var VARIANTS = { l: 'light', d: 'default', w: 'white' };
  var TYPES = { s: 'svg', p: 'png' };
  var WRITTEN_OUT = { 'ä': 'ae', 'ö': 'oe', 'ü': 'ue', 'ß': 'ss', '+': 'plus', '&': 'and' };

  // The key of a channel name: 'BR Fernsehen Süd HD' -> 'brfernsehensuedhd'. '' for a name with
  // letters of another script: what is left of it would be another channel's key.
  function key(name) {
    var s = String(name === undefined || name === null ? '' : name).toLowerCase()
      .replace(/[äöüß+&]/g, function (c) { return WRITTEN_OUT[c]; })
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (/[\u0370-\u1fff\u2c00-\ud7ff\uf900-\uffff]/.test(s)) return '';
    return s.replace(/[^a-z0-9]/g, '');
  }

  // The table's text: a line per logo, "<file> <versions> <key> <key> …". <versions>: pairs of
  // a version and a file type in the order they are tried ("lsds" = light.svg, default.svg).
  // The file's own name is a key too and is not repeated.
  // -> { key: [candidate URL, …] } without a prototype
  function parse(text) {
    var out = Object.create(null);
    String(text || '').split('\n').forEach(function (line) {
      var f = line.split(' ');
      if (f.length < 2 || !/^[a-z0-9_-]+$/.test(f[0]) || !/^([ldw][sp])+$/.test(f[1])) return;
      var urls = [];
      for (var i = 0; i < f[1].length; i += 2) urls.push(BASE + f[0] + '.' + VARIANTS[f[1].charAt(i)] + '.' + TYPES[f[1].charAt(i + 1)]);
      for (var k = 2; k < f.length; k++) if (f[k]) out[f[k]] = urls;
      // a logo is found by its own name unless another logo has claimed it
      if (!out[f[0]]) out[f[0]] = urls;
    });
    return out;
  }

  // A name is looked up as it is, then without "HD" or "SD" at its end.
  function find(table, name) {
    var k = key(name);
    return k ? table[k] || table[k.replace(/[hs]d$/, '')] || [] : [];
  }

  var table = null;
  function candidates(name) {
    // read when the source is first used
    if (!table) table = parse(FTV.piconsTable || (typeof require === 'function' ? require('./picons-table.js') : ''));
    return find(table, name);
  }

  FTV.picons = { base: BASE, key: key, parse: parse, find: find, candidates: candidates };
  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.picons;
})(typeof self !== 'undefined' ? self : this);
