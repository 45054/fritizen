// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Live test against the real FRITZ!Box: plain HTTP GETs of the four M3U lists (no login,
// no RTSP). Enabled with FRITZ_BOX_LIVE=1; the address is FRITZ_BOX (default
// 192.168.178.1). Needs wasm/channel_core.wasm.
//
//   FRITZ_BOX_LIVE=1 node --test --test-reporter=spec test/core.live.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { loadCore } = require('../js/core.js');
const { BOX, loadLists } = require('./core.box.js');

const WASM = path.join(__dirname, '..', 'wasm', 'channel_core.wasm');
const skip = process.env.FRITZ_BOX_LIVE !== '1' ? 'set FRITZ_BOX_LIVE=1 to read the lists from the box'
  : (!fs.existsSync(WASM) ? 'wasm/channel_core.wasm missing – build it with channel_core/build.sh' : false);

// Counts measured in December 2026.
const EXPECTED = { tv: 104, hd: 46, sd: 58, radio: 103, muxes: 19 };
const WELL_KNOWN = ['Das Erste HD', 'ZDF HD', 'arte HD', 'WDR HD Köln', 'NDR FS HH HD', 'TV5MONDE',
  'ProSieben', 'RTL Television', 'Kabel Eins', 'Bayern 1'];

test('live lists of the FRITZ!Box', { skip }, async (t) => {
  const core = await loadCore(fs.readFileSync(WASM));

  const combined = await loadLists(core, core.planLists(BOX, { separate: false, radio: true }));
  const separate = await loadLists(core, core.planLists(BOX, { separate: true, radio: true }));
  for (const line of combined.log.concat(separate.log)) t.diagnostic(line);

  const counts = {
    tv: combined.lists.tv.length,
    hd: separate.lists.hd.length,
    sd: separate.lists.sd.length,
    radio: combined.lists.radio.length,
  };
  const all = core.buildChannels(combined.lists, { separate: false, radio: true });
  counts.muxes = all.muxes.length;
  t.diagnostic('entries: ' + JSON.stringify(counts) + ' (expected ' + JSON.stringify(EXPECTED) + ')');

  const byKind = { hd: 0, sd: 0, radio: 0 };
  for (const c of all.channels) byKind[c.kind]++;
  const hdWithoutName = all.channels.filter((c) => c.kind === 'hd' && !/\bHD\b/.test(c.name)).map((c) => c.name);
  t.diagnostic('combined list: ' + all.channels.length + ' channels, kinds ' + JSON.stringify(byKind) +
    ', numbers ' + all.channels[0].num + '–' + all.channels[all.lists.all.length - 1].num + ' and ' +
    all.channels[all.lists.all.length].num + '–' + all.channels[all.channels.length - 1].num +
    ', HD by the hint without "HD" in the name: ' + hdWithoutName.join(', '));

  const split = core.buildChannels(separate.lists, { separate: true, radio: true });
  const range = (ids) => {
    const nums = ids.map((id) => split.channels.find((c) => c.id === id).num);
    return nums[0] + '–' + nums[nums.length - 1];
  };
  t.diagnostic('separate lists: HD ' + range(split.lists.hd) + ', SD ' + range(split.lists.sd) +
    ', radio ' + range(split.lists.radio) + ', ' + split.muxes.length + ' multiplexes');

  const longest = all.channels.reduce((n, c) => Math.max(n, [...c.short].length), 0);
  t.diagnostic('short labels: ' + all.channels.length + ' channels, longest label ' + longest + ' characters');
  for (const name of WELL_KNOWN) {
    const c = all.channels.find((channel) => channel.name === name);
    if (!c) { t.diagnostic(name + ': not in the list'); continue; }
    t.diagnostic(String(c.num).padStart(3) + '  ' + c.name.padEnd(15) + ' ' + c.short.padEnd(7) + ' ' +
      c.kind.padEnd(5) + ' ' + c.mux);
  }

  assert.deepStrictEqual(counts, EXPECTED);
  assert.strictEqual(split.muxes.length, EXPECTED.muxes);
  assert.ok(longest <= 7);
  // tv.m3u is the HD list followed by the SD list on this box
  assert.strictEqual(byKind.hd, EXPECTED.hd);
  assert.strictEqual(byKind.sd, EXPECTED.sd);
});
