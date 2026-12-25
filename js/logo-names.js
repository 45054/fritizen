// SPDX-License-Identifier: GPL-3.0-or-later
// Derived from televido-fritz (https://github.com/45054/televido-fritz, commit 29efd33), file
// src/fritzbox/tvapp.rs: the rule for a logo's file name and the tables of exceptions, written
// anew in JavaScript for Fritizen on 2026-12-21.
//
// Fritizen logo names: where the box maker's server has the logo of a channel. The FRITZ!Box's
// own interface shows these logos; the server has no listing, so the file name is made from
// the channel's name. No network, no DOM: used by the channel worker (js/engine.worker.js),
// the mock engine and the tests. Classic script, ES2017. Rules and figures: docs/logos.md.
//
//   FTV.logoNames.candidates('Das Erste HD', 'hd')
//     -> ['https://tv.avm.de/tvapp/logos/hd/das_erste_hd.png', 'https://tv.avm.de/tvapp/logos/das_erste.png', …]
//
// The candidates are in the order they are tried; the first that the server has is the logo
// (js/logos.js). A name that gives no file name gets [].
//
// The file name: lower case, ä ö ü ß written out, ".", "-", "," and every other sign dropped,
// spaces, "_", "/" and "+" made one "_". HD logos lie in hd/, radio logos in radio/.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  var BASE = 'https://tv.avm.de/tvapp/logos/';

  // File names in the top directory that do not follow the rule.
  var SD_ALIASES = {
    '123tv': 'einszweidrei_tv', anixe: 'anixe_sd', kabel_eins: 'kabel1', pro7_maxx: 'pro7maxx',
    prosieben: 'pro7', rtlzwei: 'rtl2', sat1_gold: 'sat1gold', sonnenklartv: 'sonnenklar',
    super_rtl: 'superrtl', tele_5: 'tele5'
  };
  // File names in hd/ that do not follow the rule.
  var HD_ALIASES = { hrfernsehen_hd: 'hr_hd', sr_fernsehen_hd: 'sr_hd', zdfinfo_hd: 'zdf_info_hd' };
  // Regional versions of HD channels that share one logo in hd/.
  var HD_REGIONAL = [['br_fernsehen_', 'br_hd'], ['mdr_', 'mdr_hd'], ['ndr_fs_', 'ndr_hd'], ['rbb_', 'rbb_hd'], ['wdr_hd_', 'wdr_hd']];
  // Regional windows of a channel that have no file of their own and get the channel's logo.
  var SD_REGIONAL = [['rtl_bayern_', 'rtl_television'], ['sat1_hh', 'sat1'], ['sat1_ns', 'sat1']];
  // File names in radio/ that do not follow the rule.
  var RADIO_ALIASES = { ndr_903: 'ndr903' };

  var WRITTEN_OUT = { 'ä': 'ae', 'ö': 'oe', 'ü': 'ue', 'ß': 'ss' };

  // 'BR Fernsehen Süd HD' -> 'br_fernsehen_sued_hd'
  function fileName(name) {
    var s = String(name === undefined || name === null ? '' : name).toLowerCase(), out = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (/[a-z0-9*()]/.test(c)) out += c;
      else if (WRITTEN_OUT[c]) out += WRITTEN_OUT[c];
      else if (c === '_' || c === '/' || c === '+' || /\s/.test(c)) {
        if (out && out.charAt(out.length - 1) !== '_') out += '_';
      }
    }
    return out.replace(/_+$/, '');
  }

  function own(table, key) {
    return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : null;
  }

  function regional(table, n) {
    for (var i = 0; i < table.length; i++) if (n.indexOf(table[i][0]) === 0) return table[i][1];
    return null;
  }

  // The paths below BASE that may hold the logo, most likely first.
  // kind: 'hd' | 'sd' | 'radio' (engine-interface.md, `Channel.kind`).
  function paths(name, kind) {
    var n = fileName(name);
    if (!n) return [];
    if (kind === 'radio') return ['radio/' + (own(RADIO_ALIASES, n) || n) + '.png'];
    var sd = (own(SD_ALIASES, n) || regional(SD_REGIONAL, n) || n) + '.png';
    var h = own(HD_ALIASES, n) || regional(HD_REGIONAL, n);
    var hd = 'hd/' + (h || n) + '.png';
    return kind === 'hd' ? [hd, sd] : [sd, hd];
  }

  function candidates(name, kind) {
    return paths(name, kind).map(function (p) { return BASE + encodeURI(p); });
  }

  FTV.logoNames = { base: BASE, fileName: fileName, paths: paths, candidates: candidates };
  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.logoNames;
})(typeof self !== 'undefined' ? self : this);
