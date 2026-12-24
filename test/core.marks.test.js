// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// The marks of programmes and the cable operator's channel numbers through js/core.js and the
// built module: hand-built sections, then recordings of the cable network where they are present
// (fixtures/README.md, "streams/"; never in git). Skipped without wasm/channel_core.wasm.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { loadCore } = require('../js/core.js');
const si = require('./core.si.js');

const WASM = path.join(__dirname, '..', 'wasm', 'channel_core.wasm');
const skip = fs.existsSync(WASM) ? false : 'wasm/channel_core.wasm missing – build it with `make core`';
const STREAMS = path.join(__dirname, '..', 'fixtures', 'streams');
const has = (f) => fs.existsSync(path.join(STREAMS, f));
const skipStreams = skip || (['tvhd.m3u', 'radio.m3u', 's-zdf-hd.ts', 's-rtl-television.ts'].every(has) ? false : 'no recordings in fixtures/streams');
const load = () => loadCore(fs.readFileSync(WASM));

const NOW = 1790000000000;          // ms
const UNIX = NOW / 1000;
const TSID = 0x0401, ONID = 0x85;
const url = (freq, pid) => 'rtsp://192.168.178.1:554/?avm=1&freq=' + freq + '&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=0,16,17,18,20,' + pid;
const m3u = (rows) => '#EXTM3U\n' + rows.map(([name, u]) => '#EXTINF:0,' + name + '\n' + u + '\n').join('');
// Three channels of one multiplex, in the box's order.
const TV = m3u([['Eins HD', url(330, 5100)], ['Zwei HD', url(330, 5200)], ['Ohne HD', url(330, 5300)]]);
const SIDS = { 5100: 1, 5200: 2, 5300: 3 };
const tables = () => [
  si.packetize(0, [si.patSection(TSID, Object.keys(SIDS).map((pid) => [SIDS[pid], Number(pid)]))], 0),
  si.packetize(0x11, [si.sdtSection(ONID, TSID, [[1, 'Eins HD'], [2, 'Zwei HD'], [3, 'Ohne HD']])], 0)
];
const nit = (numbers) => si.packetize(0x10, [si.nitSection(1, [[TSID, ONID, numbers]])], 0);
const names = (r) => r.lists.all.map((id) => { const c = r.channels.find((x) => x.id === id); return c.num + ' ' + c.name; });

async function read(packets) {
  const core = await load();
  const built = core.buildChannels({ tv: TV }, { separate: false, radio: true }, NOW);
  core.tune(built.channels[0].mux, NOW);
  const changes = core.feed(si.concat(packets), NOW);
  core.untune(NOW);
  return { core, built, changes };
}

test('marks: what an event is announced with, and no key for one that says nothing', { skip }, async () => {
  const svc = { tsid: TSID, onid: ONID, sid: 1 };
  const all = [].concat(si.component(3, 0x10, 'UT mit'), si.component(2, 0x40, 'Audiodeskription'), si.component(2, 0x05, 'Dolby 5.1'), si.content(0x11), si.rating('DEU', 9));
  const { core, built } = await read(tables().concat([si.packetize(0x12, [
    si.eitSection(0x4E, svc, 0, [si.event(1, UNIX - 600, 1800, 'Krimi', '', all)]),
    si.eitSection(0x4E, svc, 1, [si.event(2, UNIX + 1200, 900, 'Wetter', '')])
  ], 0)]));
  const events = core.epgFor(built.channels[0].id, NOW, 8).events;
  assert.deepStrictEqual(events.map((e) => e.title), ['Krimi', 'Wetter']);
  assert.strictEqual(events[0].marks.genre, 0x11);
  assert.strictEqual(events[0].marks.age, 12);
  assert.strictEqual(events[0].marks.ad, true);
  assert.strictEqual(events[0].marks.subs, true);
  assert.ok(!('marks' in events[1]));
  // kept across a start, and data of a version without marks reads as before
  const kept = JSON.parse(core.exportStore());
  const again = await load();
  again.buildChannels({ tv: TV }, { separate: false, radio: true }, NOW);
  again.importStore(JSON.stringify(kept), NOW);
  assert.deepStrictEqual(again.epgFor(built.channels[0].id, NOW, 8).events[0].marks, events[0].marks);
  delete kept.numbers;
  kept.services.forEach((s) => s[1].events.forEach((e) => { delete e.m; }));
  const old = await load();
  old.buildChannels({ tv: TV }, { separate: false, radio: true }, NOW);
  old.importStore(JSON.stringify(kept), NOW);
  assert.deepStrictEqual(old.epgFor(built.channels[0].id, NOW, 8).events.map((e) => [e.title, 'marks' in e]), [['Krimi', false], ['Wetter', false]]);
});

test('numbers: the list in the operator\'s order when asked, after the multiplex was read; kept across starts', { skip }, async () => {
  const { core, built, changes } = await read(tables().concat([nit([[1, 50], [2, 7]])]));
  assert.deepStrictEqual(changes.filter((c) => c.type === 'numbers'), [{ type: 'numbers', count: 2 }]);
  assert.deepStrictEqual(names(built), ['1 Eins HD', '2 Zwei HD', '3 Ohne HD']);
  assert.ok(!built.order, 'not asked for');
  const asked = { separate: false, radio: true, numbers: true };
  const r = core.buildChannels({ tv: TV }, asked, NOW);
  assert.deepStrictEqual(r.order, { applied: true, numbers: 2, unread: 0 });
  assert.deepStrictEqual(names(r), ['7 Zwei HD', '50 Eins HD', '101 Ohne HD']);
  // the same channels: ids and everything but the number
  const plain = (l) => l.map((c) => Object.assign({}, c, { num: 0 })).sort((a, b) => (a.id < b.id ? -1 : 1));
  assert.deepStrictEqual(plain(r.channels), plain(built.channels));
  assert.deepStrictEqual(names(core.buildChannels({ tv: TV }, { separate: false, radio: true }, NOW)), names(built), 'and back');
  const again = await load();
  again.importStore(core.exportStore(), NOW);
  assert.deepStrictEqual(names(again.buildChannels({ tv: TV }, asked, NOW)), names(r));
});

test('numbers: nothing known, or no channel read: the order of the box, and the reply says so', { skip }, async () => {
  const asked = { separate: false, radio: true, numbers: true };
  const fresh = await load();
  const a = fresh.buildChannels({ tv: TV }, asked, NOW);
  assert.deepStrictEqual([a.order, names(a)], [{ applied: false, numbers: 0, unread: 3 }, ['1 Eins HD', '2 Zwei HD', '3 Ohne HD']]);
  const { core } = await read([nit([[1, 50], [2, 7]])]);     // numbers without PAT and SDT
  const b = core.buildChannels({ tv: TV }, asked, NOW);
  assert.deepStrictEqual([b.order, names(b)], [{ applied: false, numbers: 2, unread: 3 }, names(a)]);
});

// ---- recordings

const SI_PIDS = [0, 16, 17, 18, 20];
function siPackets(file) {
  const ts = fs.readFileSync(path.join(STREAMS, file));
  const out = [];
  for (let i = 0; i + 188 <= ts.length; i += 188) if (SI_PIDS.indexOf(((ts[i + 1] & 0x1f) << 8) | ts[i + 2]) >= 0) out.push(ts.subarray(i, i + 188));
  return Buffer.concat(out);
}

test('recordings: one station gives the numbers of the network; marks of public and private stations', { skip: skipStreams }, async () => {
  const core = await load();
  const lists = { tv: fs.readFileSync(path.join(STREAMS, 'tvhd.m3u')), radio: fs.readFileSync(path.join(STREAMS, 'radio.m3u')) };
  const sd = has('tvsd.m3u') ? '\n' + fs.readFileSync(path.join(STREAMS, 'tvsd.m3u'), 'utf8').replace('#EXTM3U', '') : '';
  lists.tv = Buffer.concat([lists.tv, Buffer.from(sd)]);
  const built = core.buildChannels(lists, { separate: false, radio: true }, NOW);
  const byName = (n) => built.channels.find((c) => c.name === n);
  const seen = {};
  for (const [file, name] of [['s-zdf-hd.ts', 'ZDF HD'], ['s-rtl-television.ts', 'RTL Television']]) {
    const c = byName(name);
    assert.ok(c, name + ' in the list');
    const data = siPackets(file);
    const probe = await load();
    probe.tune('probe', 0);
    const time = probe.feed(data, 0).find((x) => x.type === 'time');
    core.tune(c.mux, time.utc);
    const changes = core.feed(data, time.utc);
    core.untune(time.utc);
    if (name === 'ZDF HD') assert.ok(changes.filter((x) => x.type === 'numbers').every((x) => x.count > 400) && changes.some((x) => x.type === 'numbers'));
    seen[name] = core.epgFor(c.id, time.utc, 1000).events;
  }
  const count = (list, k) => list.filter((e) => e.marks && e.marks[k]).length;
  const zdf = seen['ZDF HD'], rtl = seen['RTL Television'];
  assert.ok(zdf.length > 30 && rtl.length > 30, zdf.length + ' ' + rtl.length);
  assert.ok(count(zdf, 'subs') > zdf.length / 2 && count(zdf, 'subs') < zdf.length, 'ZDF announces subtitles for most, not for all');
  assert.ok(count(zdf, 'ad') > 0 && count(zdf, 'ad') < count(zdf, 'subs'));
  assert.strictEqual(count(zdf, 'genre'), zdf.length);
  assert.strictEqual(count(rtl, 'genre'), rtl.length);
  assert.deepStrictEqual([count(rtl, 'subs'), count(rtl, 'ad'), count(rtl, 'surround')], [0, 0, 0]);

  // which service an entry is needs its multiplex: two are not enough, with all of them it is the operator's order
  const asked = { separate: false, radio: true, numbers: true };
  assert.strictEqual(core.buildChannels(lists, asked, NOW).order.applied, false);
  const pmt = fs.readdirSync(STREAMS).filter((f) => /^pmt-\d+.*\.ts$/.test(f));
  if (!pmt.length || !sd) return;
  for (const f of pmt) {
    const m = built.muxes.find((x) => x.key.startsWith(f.split('-')[1].replace('.ts', '') + '/'));
    if (!m) continue;
    core.tune(m.key, NOW);
    core.feed(siPackets(f), NOW);
    core.untune(NOW);
  }
  const r = core.buildChannels(lists, asked, NOW);
  assert.strictEqual(r.order.applied, true, JSON.stringify(r.order));
  const nums = (l) => l.map((id) => r.channels.find((c) => c.id === id).num);
  assert.deepStrictEqual(names(r).slice(0, 2), ['1 Das Erste HD', '2 ZDF HD']);
  for (const l of [nums(r.lists.all), nums(r.lists.radio)]) assert.deepStrictEqual(l, l.slice().sort((a, b) => a - b));
  // the same when the radio list was hidden while everything was read and is shown afterwards
  const later = await load();
  later.buildChannels(lists, { separate: false, radio: false, numbers: true }, NOW);
  for (const f of pmt.concat('s-zdf-hd.ts')) {
    const m = f[0] === 's' ? { key: byName('ZDF HD').mux } : built.muxes.find((x) => x.key.startsWith(f.split('-')[1].replace('.ts', '') + '/'));
    if (!m) continue;
    later.tune(m.key, NOW);
    later.feed(siPackets(f), NOW);
    later.untune(NOW);
  }
  const shown = later.buildChannels(lists, asked, NOW);
  assert.strictEqual(shown.order.applied, true, JSON.stringify(shown.order));
  assert.deepStrictEqual(names(shown), names(r));
  const every = r.channels.map((c) => c.num);
  assert.strictEqual(new Set(every).size, every.length, 'no number twice');
});
