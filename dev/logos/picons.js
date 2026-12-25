#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Makes js/picons-table.js: which file of the picons collection is the logo of which channel
// name. Dev only. Run again when channels are new or renamed; a logo that only looks different
// needs no new table (docs/logos.md §3).
//
//   git clone --depth 1 --filter=blob:none --no-checkout https://github.com/picons/picons.git <dir>
//   node dev/logos/picons.js <dir>
//
// Only file names and the collection's three index files are read, no logo. The collection
// covers all of Europe; the table takes the logos of the channels that its index names for the
// German cable networks, and those of the name lists beside this file (names*.txt).
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const picons = require('../../js/picons.js');

const dir = process.argv[2];
if (!dir) { console.error('usage: node dev/logos/picons.js <clone of the picons collection>'); process.exit(2); }
const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', maxBuffer: 1 << 26 });
const pairs = (file) => git('show', 'HEAD:build-source/' + file).split('\n')
  .map((l) => { const i = l.lastIndexOf('='); return i > 0 ? [l.slice(0, i), l.slice(i + 1).trim()] : null; }).filter(Boolean);

// The networks: original network ids with the DVB-C namespace (Vodafone, the former Unitymedia,
// and those that small networks use).
const NETWORKS = ['F001', 'F101', '270F', 'DE', 'A401', '85'];
// Names the index does not have or gives an unsuitable logo, looked at on the sheet: key -> file.
const FIXES = { melodietv: 'melodietv', nick: 'nick', nickelodeon: 'nick',
  arabellamuenchen: 'radioarabella', cnbceuropeeng: 'cnbceurope', inforadio: 'rbb24inforadio', nhkworldjapaneng: 'nhkworldjapan',
  oe2radiooberoesterreich: 'oe2oberoesterreich', oe2radiosalzburg: 'oe2salzburg', oesterreich1: 'oe1', oesterreich3: 'oe3hitradio',
  osterreich3: 'oe3hitradio', radiobobnational: 'radiobobdeutschlandsrockradio', radiocharivarimuenchen: '955charivari', radioffnoldenburg: 'ffn',
  radiosunshinelive: 'sunshinelive', radioteddyby: 'radioteddy', radioteddyhb: 'radioteddy',
  // the regional windows of a channel, and other spellings of the operators
  atv: 'augsburgtv', atvhd: 'augsburgtv', rtlhbnds: 'rtl', rtlhhsh: 'rtl', rtlregionalnrw: 'rtl', rtlbayerna: 'rtl', rtlbayernm: 'rtl', rtlbayernn: 'rtl', rtlbayernwue: 'rtl',
  sat1hhsh: 'sat1', sat1nsbremen: 'sat1', disneytv: 'disneychannel', trttuerk: 'trtturk', euronewsenglisch: 'euronews',
  aljazeerahdarab: 'aljazeera', aljazeeraarabisch: 'aljazeera', asharqnews: 'asharqnews', asharqnewschannel: 'asharqnews', asharqnewschannelhd: 'asharqnews', dunaworldhd: 'dunaworld', fenfolktv: 'fenfolk',
  rfo: 'rfooberbayern', allgaeutv: 'allgautv_regiotvschwalben', regiotvschwaben: 'allgautv_regiotvschwalben',
  suryoyosat: 'suryoyo', schlagerparadies: 'radioschlagerparadies' };
// Files the app's loader does not take: over 1 MB, or an SVG with a filter, a picture or more
// in it (js/logos.js, December 2026). Left out, so that nothing is asked for in vain.
const UNUSABLE = ['atvhd.default', 'atvhd.light', 'augsburgtvhd.default', 'babytv.default', 'bn2.default', 'canalalgerie.default', 'halk.default',
  'hitradiooe3.default', 'nickelodeon.default', 'nickjr.default', 'nickjrhd.default', 'radiosrf2kultur.default',
  'rneradioexterior.default', 'skycrimehd.default', 'sonycrimechannel.default', 'sonycrimechannel.light'];

// logo -> { l, d, w: file type }
const files = new Map();
for (const f of git('ls-tree', '--name-only', 'HEAD', 'build-source/logos/').split('\n')) {
  const m = /^build-source\/logos\/([a-z0-9_-]+)\.(light|default|white)\.(svg|png)$/.exec(f);
  if (!m || UNUSABLE.includes(m[1] + '.' + m[2])) continue;
  const e = files.get(m[1]) || {};
  if (e[m[2][0]] !== 's') e[m[2][0]] = m[3][0];     // an SVG before a PNG of the same version
  files.set(m[1], e);
}

// key -> logo; the index of full names goes before that of shortened ones
const names = new Map();
for (const file of ['utf8snp.index', 'snp.index']) {
  for (const [name, logo] of pairs(file)) {
    if (/^[0-9A-F]+_[0-9A-F]+_[0-9A-F]+_[0-9A-F]+$/.test(name)) continue;     // a service reference
    const k = picons.key(name);
    if (k && files.has(logo) && !names.has(k)) names.set(k, logo);
  }
}
for (const k of Object.keys(FIXES)) names.set(k, FIXES[k]);
for (const l of Object.values(FIXES)) if (!files.has(l)) throw new Error('not in the collection: ' + l);
const lookup = (name) => { const k = picons.key(name); return names.get(k) || names.get(k.replace(/[hs]d$/, '')) || null; };

const used = new Set(Object.values(FIXES));
for (const [ref, logo] of pairs('srp.index')) {
  const p = ref.split('_');
  if (p.length === 4 && p[3] === 'FFFF0000' && NETWORKS.includes(p[2]) && files.has(logo)) used.add(logo);
}
const read = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && l[0] !== '#');
const sample = read('names.txt');
sample.concat(read('names-vodafone.txt'), read('names-operators.txt')).forEach((n) => { const l = lookup(n); if (l) used.add(l); });

const keys = new Map([...used].map((l) => [l, []]));
for (const [k, logo] of names) {
  if (!used.has(logo) || k === logo) continue;
  // what the lookup finds without "HD" or "SD" needs no entry
  const short = k.replace(/[hs]d$/, '');
  if (short !== k && (names.get(short) || short) === logo) continue;
  keys.get(logo).push(k);
}
const lines = [...used].sort().map((logo) => {
  const e = files.get(logo);
  return [logo, ['l', 'd', 'w'].filter((v) => e[v]).map((v) => v + e[v]).join('')].concat(keys.get(logo).sort()).join(' ');
});

const out = `// SPDX-License-Identifier: GPL-3.0-only
// Made by dev/logos/picons.js, not written by hand. Derived from the index files of the picons
// collection (https://github.com/picons/picons, GPL-3.0), commit ${git('rev-parse', '--short', 'HEAD').trim()}
// of ${git('log', '-1', '--format=%cs').trim()}. File names and channel names only, no logo. Format: js/picons.js \`parse\`.
(function (root) {
  'use strict';
  (root.FTV = root.FTV || {}).piconsTable = \`
${lines.join('\n')}
\`;
  if (typeof module !== 'undefined' && module.exports) module.exports = root.FTV.piconsTable;
})(typeof self !== 'undefined' ? self : this);
`;
fs.writeFileSync(path.join(__dirname, '../../js/picons-table.js'), out);
const table = picons.parse(lines.join('\n'));
const missing = sample.filter((n) => !picons.find(table, n).length);
console.log(lines.length + ' logos, ' + Object.keys(table).length + ' names, ' + out.length + ' bytes');
console.log((sample.length - missing.length) + ' of ' + sample.length + ' names of the sample; without: ' + missing.join(' | '));
