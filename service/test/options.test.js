// SPDX-License-Identifier: GPL-3.0-or-later
//
// Per-tune options over the HTTP interface (E3): psi and latm in POST /tune
// (validation, reuse only with the same options), reuse 'only' for the
// engine's retry (never a request to the box), GET /timing, the new stats
// fields (ccAv, cpuPct, upS, datagrams, timing, latm), and the tables stream
// that pauses while nobody reads it and resumes for the next reader.
'use strict';

const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const fx = require('./lib/fixtures.js');
const { setup, sleep, waitFor, methods } = require('./lib/env.js');

const HD = synth.channel({ video: 'h264', v: { width: 1280, height: 720, interlaced: false, sar: '1:1', fps: 50 }, gop: 25, seconds: 2, teletext: true, dataPid: true, otherService: true });
const SRC = { data: HD.data, bps: 4000000 };

function pidAt(b, i) { return ((b[i * 188 + 1] & 0x1f) << 8) | b[i * 188 + 2]; }

test('tune options: bad psi/latm/reuse are 400; reuse only answers 409 NOT_OPEN without a box request', async function () {
  const env = await setup({ box: { sources: { 442: SRC } } });
  try {
    for (const bad of [{ psi: 'own' }, { latm: 'mp3' }, { reuse: 'yes' }, { psi: 3 }]) {
      const r = await env.tune(synth.url(442), bad);
      assert.equal(r.status, 400, JSON.stringify(bad) + ' ' + r.text);
      assert.equal(r.json.error.code, 'BAD_REQUEST');
    }
    const only = await env.tune(synth.url(442), { reuse: 'only' });
    assert.equal(only.status, 409);
    assert.equal(only.json.error.code, 'NOT_OPEN');
    assert.deepEqual(methods(env.box), []);
  } finally { await env.close(); }
});

test('tune options: reuse only with the same psi and latm; another psi is a new tune; reuse only after a player failure', async function () {
  const env = await setup({ box: { sources: { 442: SRC } } });
  try {
    const r = await env.tune(synth.url(442), { psi: 'pat' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.psi, 'pat');
    assert.equal(r.json.latm, 'pass', 'the default until the TV test');
    await waitFor(function () { return env.svc.phase === 'playing'; }, 3000, 'playing');
    const same = await env.tune(synth.url(442), { psi: 'pat', reuse: 'only' });
    assert.equal(same.status, 200, same.text);
    assert.equal(same.json.reused, true);
    assert.equal(same.json.tuneId, r.json.tuneId);
    const forced = await env.tune(synth.url(442), { psi: 'pat', reuse: 'only', force: true });
    assert.equal(forced.json.reused, true, 'reuse only wins over force');
    const other = await env.tune(synth.url(442), { psi: 'pat', latm: 'adts', reuse: 'only' });
    assert.equal(other.status, 409, 'other options: not the open tune');
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY']);
    const rd = env.reader('/av.ts?tune=' + r.json.tuneId);
    await waitFor(function () { return rd.bytes().length > 100000; }, 4000, 'AV bytes');
    const b = rd.bytes();
    assert.deepEqual([pidAt(b, 0), pidAt(b, 1), pidAt(b, 2)], [0, 0x100, 0x101]);
    rd.close();
    const st = await env.get('/status');
    assert.equal(st.json.tune.psi, 'pat');
    assert.equal(st.json.facts.psi, 'pat');
    const n = await env.tune(synth.url(442), { psi: 'box' });
    assert.equal(n.status, 200);
    assert.notEqual(n.json.tuneId, r.json.tuneId);
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'TEARDOWN', 'SETUP', 'PLAY']);
    await env.stop('done');
  } finally { await env.close(); }
});

test('stats event: ccAv, cpuPct, upS, datagrams, packets, timing; GET /timing with the audio ring', async function () {
  const env = await setup({ box: { sources: { 442: SRC } } });
  try {
    const r = await env.tune(synth.url(442));
    const rd = env.reader('/av.ts?tune=' + r.json.tuneId);
    await waitFor(function () { return env.eventsOf('stats').length >= 3; }, 4000, 'stats');
    const s = env.eventsOf('stats').slice(-1)[0];
    assert.equal(s.ccAv, 0);
    assert.equal(typeof s.cpuPct, 'number');
    assert.ok(s.cpuPct >= 0 && s.cpuPct < 400, 'cpuPct ' + s.cpuPct);
    assert.equal(typeof s.upS, 'number');
    assert.ok(s.datagrams.all > 10);
    assert.ok(s.datagrams.noAv >= 0 && s.datagrams.noAv < s.datagrams.all);
    assert.ok(s.packets.av > 0 && s.packets.si > 0 && s.packets.other > 0);
    assert.ok(Array.isArray(s.timing.pids));
    assert.ok(s.timing.pids.some(function (x) { return x.kind === 'video' && x.leadMs; }));
    assert.equal(s.latm, null);
    assert.equal(s.tablesPaused, false);
    const t = await env.get('/timing');
    assert.equal(t.status, 200);
    assert.equal(t.json.tuneId, r.json.tuneId);
    assert.equal(t.json.audio.pid, 0x102);
    assert.ok(t.json.audio.list.length > 3);
    assert.ok(t.json.timing.pcr.n > 0);
    rd.close();
    await env.stop('done');
    const none = await env.get('/timing');
    assert.equal(none.json.tuneId, null);
  } finally { await env.close(); }
});

test('tables stream of an AV tune pauses after tablesIdleMs without a reader and resumes for the next', async function () {
  const env = await setup({ box: { sources: { 442: SRC } }, svc: { tablesIdleMs: 300 } });
  try {
    const r = await env.tune(synth.url(442));
    const av = env.reader('/av.ts?tune=' + r.json.tuneId);
    const tb = env.reader('/tables.ts?tune=' + r.json.tuneId);
    await sleep(500);
    assert.ok(tb.bytes().length > 0);
    assert.equal(env.svc.session.tables.paused, false, 'not while read');
    tb.close();
    await waitFor(function () { return env.svc.session.tables.paused; }, 3000, 'paused');
    assert.equal(env.svc.session.tables.retained, 0);
    assert.ok(env.svc.logRing.lines.some(function (l) { return /tables paused/.test(l); }));
    const tb2 = env.reader('/tables.ts?tune=' + r.json.tuneId);
    await waitFor(function () { return tb2.bytes().length > 188 * 5; }, 3000, 'tables again');
    assert.equal(env.svc.session.tables.paused, false);
    const pc = synth.pidCounts(tb2.bytes());
    assert.ok(pc[0] > 0);
    tb2.close();
    av.close();
    await env.stop('done');
  } finally { await env.close(); }
});

test('fixture radio-aaclatm-bayern1 through the service: ADTS, latm facts and stats', async function (t) {
  const b = fx.fixture('radio-aaclatm-bayern1');
  if (!b) { t.skip('fixture not present (FIXTURES_DIR)'); return; }
  const env = await setup({ box: { sources: { 442: { data: b, bps: 3600000 } } } });   // the recording's own rate
  try {
    const url = synth.url(442, [0, 16, 17, 18, 20, 100, 101]);
    const r = await env.tune(url, { latm: 'adts' });
    assert.equal(r.status, 200, r.text);
    const rd = env.reader('/av.ts?tune=' + r.json.tuneId);
    await waitFor(function () { return env.eventsOf('stats').some(function (s) { return s.latm && s.latm[0].frames > 20; }); }, 6000, 'latm stats');
    const s = env.eventsOf('stats').slice(-1)[0];
    assert.equal(s.latm[0].failed, null);
    assert.equal(s.latm[0].config.rate, 48000);
    assert.equal(env.svc.facts.streams.filter(function (x) { return x.pid === 101; })[0].out, 'adts');
    await waitFor(function () { return rd.bytes().length > 188 * 50; }, 4000, 'AV bytes');
    rd.close();
    await env.stop('done');
  } finally { await env.close(); }
});
