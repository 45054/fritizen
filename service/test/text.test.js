// SPDX-License-Identifier: GPL-3.0-or-later
//
// The tune option text (E3 load cut): 'drop' leaves the teletext and DVB
// subtitle PIDs (the app draws neither) out of the AV stream and puts a PMT
// of the service's own without them in front of the player; 'pass', the
// default, changes nothing. Over the HTTP interface (validation, the answer,
// status, stats and facts, reuse only) and through the pipeline: synthetic
// channels with DVB teletext (descriptor 0x56), VBI teletext (0x46) and DVB
// subtitles (0x59), and the recordings in fixtures/ (skipped when absent;
// Das Erste HD, Lilo.TV and ProSieben have such PIDs, QVC HD and Bayern 1 not).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const fx = require('./lib/fixtures.js');
const { setup, waitFor, methods } = require('./lib/env.js');
const { Pipeline } = require('../lib/pipeline.js');
const { StreamOut } = require('../lib/output.js');
const { SectionAssembler, parsePmt } = require('../lib/ts.js');

const TS = 188;
const CH = synth.channel({ video: 'h264', v: { width: 1280, height: 720, sar: '1:1', fps: 50 }, gop: 25, seconds: 2,
  teletext: true, subtitles: true, vbiTeletext: true, dataPid: true, otherService: true });
const TEXT = [CH.pids.teletext, CH.pids.subtitles, CH.pids.vbiTeletext];   // 0x104, 0x106, 0x107
const URL_PIDS = [0, 16, 17, 18, 20, 0x100, 0x101, 0x102, 0x104, 0x105, 0x106, 0x107];

function pidAt(b, i) { return ((b[i * TS + 1] & 0x1f) << 8) | b[i * TS + 2]; }

// The stream through a pipeline in RTP-sized pieces; a first reader from the
// start and a late one from lateAt (bytes of input).
function play(b, opts, lateAt) {
  const av = new StreamOut({ name: 'av', startPolicy: 'mark', maxBytes: 64 * 1024 * 1024 });
  const tb = new StreamOut({ name: 'tables', startPolicy: 'all' });
  let facts = null;
  const p = new Pipeline(Object.assign({ mode: 'av', urlPids: fx.pidsOf(b), av: av, tables: tb,
    onFacts: function (f) { facts = f; } }, opts || {}));
  const first = [];
  const late = [];
  av.addReader(fx.fakeRes(first));
  let lateAdded = !lateAt;
  for (let o = 0; o < b.length; o += 1316) {
    p.feed(b, o, Math.min(o + 1316, b.length));
    if (!lateAdded && o >= lateAt) { av.flush(); av.addReader(fx.fakeRes(late)); lateAdded = true; }
  }
  av.flush();
  av.close('end');
  return { p: p, facts: facts, first: Buffer.concat(first), late: Buffer.concat(late) };
}

// The packets of b whose PID is not in pids.
function withoutPids(b, pids) {
  const out = [];
  for (let i = 0; i * TS < b.length; i++) if (pids.indexOf(pidAt(b, i)) < 0) out.push(b.subarray(i * TS, i * TS + TS));
  return Buffer.concat(out);
}

// The PMT sections on pid in b, parsed; crcErrors of the assembly.
function pmtsOf(b, pid) {
  const list = [];
  const asm = new SectionAssembler(function (s) { list.push(parsePmt(s)); });
  for (let i = 0; i * TS < b.length; i++) if (pidAt(b, i) === pid) asm.push(b, i * TS);
  return { list: list, crcErrors: asm.crcErrors };
}

// Continuity counter jumps on pid in b (payload packets; a repeated counter is a duplicate).
function ccJumps(b, pid) {
  let last = -1;
  let n = 0;
  for (let i = 0; i * TS < b.length; i++) {
    if (pidAt(b, i) !== pid || !(b[i * TS + 3] & 0x10)) continue;
    const cc = b[i * TS + 3] & 0x0f;
    if (last >= 0 && cc !== ((last + 1) & 0x0f) && cc !== last) n += 1;
    last = cc;
  }
  return n;
}

function streamPids(pmt) { return pmt.streams.map(function (s) { return s.pid; }); }
function sorted(a) { return a.slice().sort(function (x, y) { return x - y; }); }
function textPidsOf(facts) {
  return facts.streams.filter(function (s) { return s.kind === 'teletext' || s.kind === 'subtitle'; }).map(function (s) { return s.pid; });
}

// What the default AV stream passes on (docs/service-interface.md section 6,
// Content): PAT, the PMT, the video, audio, subtitle and teletext PIDs, the PCR PID.
function passedPids(facts) {
  const out = [0, facts.pmtPid, facts.pcrPid];
  for (const s of facts.streams) if (s.kind !== 'data') out.push(s.pid);
  return out;
}

// The output after the reader's PAT and PMT copies is the source's packets of
// the passed PIDs from the start packet on, byte for byte.
function assertBoxPackets(src, out, pids, pmtPid, what) {
  const n = out.length / TS;
  let i = 0;
  while (i < n && pidAt(out, i) === 0) i++;
  assert.equal(pidAt(out, i), pmtPid, what + ': PAT, then the PMT');
  while (i < n && pidAt(out, i) === pmtPid) i++;
  let at = -1;
  for (let k = 0; k + TS <= src.length; k += TS) {
    if (src.compare(out, i * TS, i * TS + TS, k, k + TS) === 0) { at = k; break; }
  }
  assert.ok(at >= 0, what + ': the start packet is not in the source');
  const exp = [];
  for (let k = at; k + TS <= src.length; k += TS) if (pids.indexOf(pidAt(src, k / TS)) >= 0) exp.push(src.subarray(k, k + TS));
  const want = Buffer.concat(exp);
  const got = out.subarray(i * TS);
  assert.equal(got.length, want.length, what + ': packet count');
  assert.ok(got.equals(want), what + ': not the source packets byte for byte');
}

// Drop against pass: the drop output is the pass output without the text
// PIDs, apart from the PMT, which lists the same minus those PIDs (same
// program, version and PCR PID, valid CRC) with continuous counters (the
// other PIDs' packets, counters included, are the pass output's).
function assertDropped(pass, drop, textPids, what) {
  const pmtPid = pass.facts.pmtPid;
  for (const k of ['first', 'late']) {
    const P = pass[k];
    const D = drop[k];
    if (!P.length) continue;
    const pc = synth.pidCounts(D);
    for (const t of textPids) {
      assert.ok(synth.pidCounts(P)[t] > 0, what + ' ' + k + ': PID ' + t + ' is in the pass output');
      assert.equal(pc[t], undefined, what + ' ' + k + ': PID ' + t + ' is in the drop output');
    }
    assert.equal(pidAt(D, 0), 0, what + ' ' + k + ': starts at the PAT');
    let i = 0;
    while (pidAt(D, i) === 0) i++;
    assert.equal(pidAt(D, i), pmtPid, what + ' ' + k + ': then the PMT');
    assert.ok(withoutPids(D, [pmtPid]).equals(withoutPids(P, [pmtPid].concat(textPids))), what + ' ' + k + ': other packets not byte-identical');
    const boxPmt = pmtsOf(P, pmtPid);
    const own = pmtsOf(D, pmtPid);
    assert.equal(own.crcErrors, 0, what + ' ' + k + ': own PMT CRC');
    assert.ok(own.list.length >= 2, what + ' ' + k + ': own PMT sections ' + own.list.length);
    const b0 = boxPmt.list[0];
    for (const pm of own.list) {
      assert.deepEqual(streamPids(pm), streamPids(b0).filter(function (x) { return textPids.indexOf(x) < 0; }), what + ' ' + k + ': own PMT streams');
      assert.deepEqual([pm.program, pm.version, pm.pcrPid], [b0.program, b0.version, b0.pcrPid], what + ' ' + k + ': program, version, PCR PID');
    }
    assert.equal(ccJumps(D, pmtPid), 0, what + ' ' + k + ': continuity counters of the own PMT');
    const rr = play(D, { psi: 'box', latm: 'pass', text: 'pass' });
    assert.equal(rr.p.syncErrors, 0);
    assert.deepEqual(rr.facts.streams.filter(function (s) { return s.kind === 'teletext' || s.kind === 'subtitle'; }), [], what + ' ' + k + ': the player sees no text stream');
  }
  assert.deepEqual(sorted(drop.p.textInfo().pids), sorted(textPids), what + ': textInfo pids');
  assert.ok(drop.p.textInfo().packets > 0, what + ': dropped packets counted');
  for (const s of drop.facts.streams) assert.equal(s.out, textPids.indexOf(s.pid) >= 0 ? 'drop' : undefined, what + ': facts out of PID ' + s.pid);
}

// ---------------------------------------------------------------- HTTP interface

test('text option: bad values are 400 BAD_REQUEST; the default is pass (echoed, nothing dropped)', async function () {
  const env = await setup({ box: { sources: { 442: { data: CH.data, bps: 4000000 } } } });
  try {
    for (const bad of [{ text: 'keep' }, { text: 'DROP' }, { text: 1 }, { text: true }]) {
      const r = await env.tune(synth.url(442, URL_PIDS), bad);
      assert.equal(r.status, 400, JSON.stringify(bad) + ' ' + r.text);
      assert.equal(r.json.error.code, 'BAD_REQUEST');
    }
    assert.deepEqual(methods(env.box), []);
    const r = await env.tune(synth.url(442, URL_PIDS));
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.text, 'pass');
    assert.deepEqual(r.json.textDropped, []);
    const rd = env.reader('/av.ts?tune=' + r.json.tuneId);
    await waitFor(function () { return env.eventsOf('stats').length >= 2 && rd.bytes().length > 100000; }, 4000, 'stats and AV bytes');
    const pc = synth.pidCounts(rd.bytes());
    for (const t of TEXT) assert.ok(pc[t] > 0, 'PID ' + t + ' passed');
    assert.equal(env.eventsOf('stats').slice(-1)[0].text, null);
    const st = await env.get('/status');
    assert.equal(st.json.config.text, 'pass');
    assert.equal(st.json.tune.text, 'pass');
    assert.deepEqual(st.json.tune.textDropped, []);
    assert.ok(env.svc.facts.streams.every(function (s) { return s.out === undefined; }));
    rd.close();
    await env.stop('done');
  } finally { await env.close(); }
});

test('text drop through the service: text PIDs out of /av.ts, own PMT; answer, status, stats, facts; reuse only respects text', async function () {
  const env = await setup({ box: { sources: { 442: { data: CH.data, bps: 4000000 } } } });
  try {
    const url = synth.url(442, URL_PIDS);
    const r = await env.tune(url, { text: 'drop' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.text, 'drop');
    assert.ok(r.json.textDropped === null || Array.isArray(r.json.textDropped), 'null until the PMT is known');
    const rd = env.reader('/av.ts?tune=' + r.json.tuneId);
    await waitFor(function () { return env.eventsOf('stats').some(function (s) { return s.text && s.text.packets > 20; }) && rd.bytes().length > 100000; }, 4000, 'stats with dropped packets');
    const s = env.eventsOf('stats').slice(-1)[0];
    assert.deepEqual(sorted(s.text.pids), TEXT);
    assert.ok(s.packets.other >= s.text.packets, 'dropped packets count as other');
    const st = await env.get('/status');
    assert.equal(st.json.tune.text, 'drop');
    assert.deepEqual(sorted(st.json.tune.textDropped), TEXT);
    assert.deepEqual(sorted(st.json.stats.text.pids), TEXT);
    for (const x of env.svc.facts.streams) assert.equal(x.out, TEXT.indexOf(x.pid) >= 0 ? 'drop' : undefined, 'facts out of PID ' + x.pid);
    const b = rd.bytes().subarray(0, Math.floor(rd.bytes().length / TS) * TS);
    rd.close();
    const pc = synth.pidCounts(b);
    for (const t of TEXT) assert.equal(pc[t], undefined, 'PID ' + t + ' in /av.ts');
    assert.ok(pc[0x101] > 0 && pc[0x102] > 0);
    const pm = pmtsOf(b, 0x100);
    assert.ok(pm.list.length > 0);
    assert.deepEqual(streamPids(pm.list[0]), [0x101, 0x102, 0x105], 'own PMT: video, audio, data (psi box keeps the data entry)');
    // reuse only: the same text option answers from the open tune, another one is not this tune
    const same = await env.tune(url, { text: 'drop', reuse: 'only' });
    assert.equal(same.status, 200, same.text);
    assert.equal(same.json.reused, true);
    assert.equal(same.json.text, 'drop');
    assert.deepEqual(sorted(same.json.textDropped), TEXT);
    const pass = await env.tune(url, { text: 'pass', reuse: 'only' });
    assert.equal(pass.status, 409);
    assert.equal(pass.json.error.code, 'NOT_OPEN');
    const dflt = await env.tune(url, { reuse: 'only' });
    assert.equal(dflt.status, 409, 'no text option: the default pass, not this tune');
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY']);
    const n = await env.tune(url, { text: 'pass' });
    assert.equal(n.status, 200);
    assert.notEqual(n.json.tuneId, r.json.tuneId);
    assert.deepEqual(n.json.textDropped, []);
    assert.deepEqual(methods(env.box), ['SETUP', 'PLAY', 'TEARDOWN', 'SETUP', 'PLAY']);
    const rd2 = env.reader('/av.ts?tune=' + n.json.tuneId);
    await waitFor(function () { return rd2.bytes().length > 100000; }, 4000, 'AV bytes');
    assert.ok(synth.pidCounts(rd2.bytes())[0x104] > 0, 'teletext passed again');
    rd2.close();
    await env.stop('done');
  } finally { await env.close(); }
});

test('text drop is the service default when set so (option text); a tune can still ask for pass', async function () {
  const env = await setup({ box: { sources: { 442: { data: CH.data, bps: 4000000 } } }, svc: { text: 'drop' } });
  try {
    const r = await env.tune(synth.url(442, URL_PIDS));
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.text, 'drop');
    await waitFor(function () { return env.svc.phase === 'playing'; }, 3000, 'playing');
    const st = await env.get('/status');
    assert.equal(st.json.config.text, 'drop');
    assert.deepEqual(sorted(st.json.tune.textDropped), TEXT);
    const p = await env.tune(synth.url(442, URL_PIDS), { text: 'pass' });
    assert.equal(p.status, 200);
    assert.equal(p.json.text, 'pass');
    await env.stop('done');
  } finally { await env.close(); }
});

// ---------------------------------------------------------------- pipeline, synthetic

test('text pass is the default and passes the box packets byte for byte (teletext, VBI teletext, subtitles)', function () {
  const dflt = play(CH.data, {}, Math.floor(CH.data.length * 0.5));
  const pass = play(CH.data, { text: 'pass' }, Math.floor(CH.data.length * 0.5));
  assert.ok(dflt.first.equals(pass.first));
  assert.ok(dflt.late.equals(pass.late));
  assert.equal(pass.p.textInfo(), null);
  assert.equal(pass.p.ownPmt, false);
  assert.deepEqual(sorted(textPidsOf(pass.facts)), TEXT);
  assert.deepEqual(passedPids(pass.facts).filter(function (x) { return x === 0x105; }), [], 'the data PID is not passed');
  assertBoxPackets(CH.data, pass.first, passedPids(pass.facts), 0x100, 'first reader');
  assertBoxPackets(CH.data, pass.late, passedPids(pass.facts), 0x100, 'late reader');
});

test('text drop removes exactly the 0x56, 0x46 and 0x59 PIDs and rewrites the PMT; the rest is byte-identical', function () {
  const at = Math.floor(CH.data.length * 0.5);
  const pass = play(CH.data, { text: 'pass' }, at);
  const drop = play(CH.data, { text: 'drop' }, at);
  assert.equal(drop.p.ownPmt, true);
  assertDropped(pass, drop, TEXT, 'synthetic');
  // with the other own-table options
  const both = play(CH.data, { text: 'drop', psi: 'patpmt' });
  const pm = pmtsOf(both.first, 0x100);
  assert.deepEqual(streamPids(pm.list[0]), [0x101, 0x102], 'patpmt + drop: video and audio only');
  assert.equal(play(both.first, {}).p.ccErrors, 0);
});

test('text drop on a channel without teletext or subtitles: byte-identical output, the box PMT', function () {
  const ch = synth.channel({ video: 'h264', v: { width: 1280, height: 720, sar: '1:1', fps: 50 }, gop: 25, seconds: 2, dataPid: true, otherService: true });
  const at = Math.floor(ch.data.length * 0.5);
  const pass = play(ch.data, { text: 'pass' }, at);
  const drop = play(ch.data, { text: 'drop' }, at);
  assert.ok(drop.first.length > 100000);
  assert.ok(drop.first.equals(pass.first), 'first reader');
  assert.ok(drop.late.equals(pass.late), 'late reader');
  assert.equal(drop.p.ownPmt, false, 'no own PMT just for this');
  assert.deepEqual(drop.p.textInfo(), { pids: [], packets: 0 });
});

test('text drop keeps a text PID that carries the PCR or that another PMT entry names', function () {
  // PMT: audio 0x102; teletext 0x104 = PCR PID; subtitles 0x106 also listed as MP2 audio; teletext 0x107.
  const w = new synth.TsWriter();
  const d56 = [0x56, 5, 0x64, 0x65, 0x75, 0x09, 0x00];
  const d59 = [0x59, 8, 0x64, 0x65, 0x75, 0x10, 0x00, 0x01, 0x00, 0x01];
  const es = [0x04, 0xe1, 0x02, 0xf0, 0]
    .concat([0x06, 0xe1, 0x04, 0xf0, d56.length], d56)
    .concat([0x06, 0xe1, 0x06, 0xf0, d59.length], d59)
    .concat([0x03, 0xe1, 0x06, 0xf0, 0])
    .concat([0x06, 0xe1, 0x07, 0xf0, d56.length], d56);
  const pat = synth.section(0x00, 0x0441, 1, [0x2b, 0x66, 0xe1, 0x00]);
  const pmt = synth.section(0x02, 0x2b66, 1, [0xe1, 0x04, 0xf0, 0].concat(es));
  for (let n = 0; n < 6; n++) {
    w.section(0, pat);
    w.section(0x100, pmt);
    w.pes(0x102, [0, 0, 1, 0xc0, 0, 103, 0x80, 0, 0].concat(new Array(100).fill(0x33)));
    w.pes(0x104, [0, 0, 1, 0xbd, 0, 63, 0x80, 0, 0].concat(new Array(60).fill(0x10)), { pcr: n * 2700000 });
    w.pes(0x106, [0, 0, 1, 0xbd, 0, 63, 0x80, 0, 0].concat(new Array(60).fill(0x20)));
    w.pes(0x107, [0, 0, 1, 0xbd, 0, 63, 0x80, 0, 0].concat(new Array(60).fill(0x30)));
  }
  const b = w.buffer();
  const r = play(b, { text: 'drop' });
  assert.deepEqual(r.p.textInfo().pids, [0x107]);
  assert.equal(r.p.startBy, 'audio pes');
  const pc = synth.pidCounts(r.first);
  assert.ok(pc[0x104] > 0, 'the PCR PID stays');
  assert.ok(pc[0x106] > 0, 'the shared PID stays');
  assert.equal(pc[0x107], undefined);
  assert.deepEqual(streamPids(pmtsOf(r.first, 0x100).list[0]), [0x102, 0x104, 0x106, 0x106]);
});

// ---------------------------------------------------------------- the recordings

const FIXTURES = ['h264-720p50-daserste', 'h264-576i-lilotv', 'mpeg2-576i-prosieben', 'h264-1080i-qvchd', 'radio-aaclatm-bayern1'];

// Subtitle PIDs (dvb_teletext, dvb_subtitle) of the stored ffprobe output.
function ffprobeTextPids(name) {
  const dir = fx.fixturesDir([name]);
  const f = dir ? path.join(dir, name + '.ffprobe.txt') : null;
  if (!f || !fs.existsSync(f)) return null;
  const out = [];
  const re = /^\s*Stream #\d+:\d+\[0x([0-9a-f]+)\][^:]*: Subtitle: /;
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = re.exec(line);
    if (m) out.push(parseInt(m[1], 16));
  }
  return out;
}

for (const name of FIXTURES) {
  test('fixture ' + name + ': text pass is the box packets; drop leaves out exactly the subtitle PIDs ffprobe lists, own PMT', function (t) {
    const b = fx.fixture(name);
    if (!b) { t.skip('fixture ' + name + '.ts not present (FIXTURES_DIR)'); return; }
    const ref = ffprobeTextPids(name);
    if (!ref) { t.skip(name + '.ffprobe.txt not present'); return; }
    const at = Math.floor(b.length * 0.6);
    const dflt = play(b, {}, at);
    const pass = play(b, { text: 'pass' }, at);
    const drop = play(b, { text: 'drop' }, at);
    assert.ok(dflt.first.equals(pass.first) && dflt.late.equals(pass.late), 'the default is pass');
    assertBoxPackets(b, pass.first, passedPids(pass.facts), pass.facts.pmtPid, name + ' first reader');
    assertBoxPackets(b, pass.late, passedPids(pass.facts), pass.facts.pmtPid, name + ' late reader');
    assert.deepEqual(sorted(textPidsOf(pass.facts)), sorted(ref), 'teletext/subtitle PIDs: ours and ffprobe');
    const info = drop.p.textInfo();
    assert.deepEqual(sorted(info.pids), sorted(ref));
    if (!ref.length) {
      assert.ok(drop.first.equals(pass.first) && drop.late.equals(pass.late), 'nothing to drop: byte-identical');
      assert.equal(drop.p.ownPmt, false, 'no own PMT just for this');
      t.diagnostic(name + ': no teletext or subtitle PID');
      return;
    }
    assertDropped(pass, drop, ref, name);
    let src = 0;
    for (let k = 0; k + TS <= b.length; k += TS) if (ref.indexOf(pidAt(b, k / TS)) >= 0) src += 1;
    if (fx.tool('ffprobe')) {
      const f = path.join(os.tmpdir(), 'fritizen-text-' + process.pid + '-' + name + '.ts');
      try {
        fs.writeFileSync(f, drop.late.subarray(0, Math.min(drop.late.length, 4 * 1024 * 1024)));
        const st = fx.ffprobeJson(f, ['-show_streams']).streams;
        assert.deepEqual(st.filter(function (x) { return x.codec_type === 'subtitle'; }), [], 'ffprobe: no subtitle stream');
        assert.equal(st.filter(function (x) { return x.codec_type === 'video'; }).length, 1, 'ffprobe: the video stream');
        assert.ok(st.some(function (x) { return x.codec_type === 'audio'; }), 'ffprobe: audio');
      } finally { try { fs.unlinkSync(f); } catch (e) { /* ignore */ } }
    }
    t.diagnostic(name + ': PIDs ' + ref.join(', ') + ': ' + src + ' of ' + b.length / TS + ' TS packets (' + (100 * src / (b.length / TS)).toFixed(2) + ' %); AV output ' +
      (100 * (1 - drop.first.length / pass.first.length)).toFixed(2) + ' % smaller');
  });
}
