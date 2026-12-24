// SPDX-License-Identifier: GPL-3.0-or-later
//
// What the service writes itself into the AV stream (E3): AAC-LATM rewrapped
// as ADTS with stream type 0x0F, the own PAT ('pat', 'patpmt') and PMT, the
// fall-back to passing LATM on unchanged, continuity counters and PCR of the
// written packets. The radio recording (fixtures/radio-aaclatm-bayern1.ts)
// is checked with ffprobe and ffmpeg when they are installed: the output
// must parse as the announced format (ADTS AAC-LC 48 kHz stereo) and decode
// without an error.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const fx = require('./lib/fixtures.js');
const { Pipeline } = require('../lib/pipeline.js');
const { StreamOut } = require('../lib/output.js');
const latm = require('../lib/latm.js');
const { SectionAssembler, parsePat, parsePmt } = require('../lib/ts.js');

const RADIO = 'radio-aaclatm-bayern1';

// The stream through a pipeline in RTP-sized pieces; a first reader from the
// start and a late one from lateAt (bytes of input).
function play(b, opts, lateAt) {
  const av = new StreamOut({ name: 'av', startPolicy: 'mark', maxBytes: 64 * 1024 * 1024 });
  const tb = new StreamOut({ name: 'tables', startPolicy: 'all' });
  const logs = [];
  let facts = null;
  const p = new Pipeline(Object.assign({ mode: 'av', urlPids: fx.pidsOf(b), av: av, tables: tb,
    onFacts: function (f) { facts = f; }, log: function (l) { logs.push(l); } }, opts || {}));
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
  return { p: p, facts: facts, logs: logs, first: Buffer.concat(first), late: Buffer.concat(late) };
}

function pidAt(b, i) { return ((b[i * 188 + 1] & 0x1f) << 8) | b[i * 188 + 2]; }

// The output as a player would see it: a second pipeline over it ('box'
// tables, LATM passed) with its counters, and the tables it carries.
function reread(out) {
  const r = play(out, { psi: 'box', latm: 'pass' });
  const pats = [];
  const pmts = {};
  const pa = new SectionAssembler(function (s) { pats.push(parsePat(s)); });
  const asm = {};
  for (let o = 0; o + 188 <= out.length; o += 188) {
    const pid = pidAt(out, o / 188);
    if (pid === 0) pa.push(out, o);
    else if (r.p.pmtPid === pid) {
      if (!asm[pid]) asm[pid] = new SectionAssembler(function (s) { (pmts[pid] = pmts[pid] || []).push(parsePmt(s)); });
      asm[pid].push(out, o);
    }
  }
  return { p: r.p, facts: r.facts, pats: pats, pmts: pmts[r.p.pmtPid] || [] };
}

// PES payloads of one PID with their PTS (ms) from a TS buffer.
function pesOf(b, pid) {
  const list = [];
  let cur = null;
  for (let o = 0; o + 188 <= b.length; o += 188) {
    if (pidAt(b, o / 188) !== pid) continue;
    const afc = (b[o + 3] >> 4) & 3;
    if (!(afc & 1)) continue;
    let p = o + 4;
    if (afc & 2) p += 1 + b[o + 4];
    if (b[o + 1] & 0x40) {
      if (cur) list.push(cur);
      const hl = b[p + 8];
      const pts = (b[p + 7] & 0x80) ? ((b[p + 9] >> 1) & 7) * 1073741824 + ((b[p + 10] << 22) | ((b[p + 11] >> 1) << 15) | (b[p + 12] << 7) | (b[p + 13] >> 1)) : null;
      cur = { pts: pts, len: (b[p + 4] << 8) | b[p + 5], data: [b.subarray(p + 9 + hl, o + 188)] };
    } else if (cur) cur.data.push(b.subarray(p, o + 188));
  }
  if (cur) list.push(cur);
  return list.map(function (x) { return { pts: x.pts, len: x.len, data: Buffer.concat(x.data) }; });
}

function tmpFile(name, data) {
  const f = path.join(os.tmpdir(), 'fritizen-rewrap-' + process.pid + '-' + name + '.ts');
  fs.writeFileSync(f, data);
  return f;
}

// ---------------------------------------------------------------- LOAS by hand

function BitWriter() { this.bits = []; }
BitWriter.prototype.u = function (n, v) { for (let i = n - 1; i >= 0; i--) this.bits.push(Math.floor(v / Math.pow(2, i)) % 2); return this; };
BitWriter.prototype.bytes = function () {
  while (this.bits.length % 8) this.bits.push(0);
  const out = Buffer.alloc(this.bits.length / 8);
  for (let i = 0; i < this.bits.length; i++) if (this.bits[i]) out[i >> 3] |= 0x80 >> (i & 7);
  return out;
};

// One LOAS frame: AudioMuxElement(1) with or without a StreamMuxConfig.
// cfg: { version, aot, sfIndex, channels, sbr, numSub, frameLengthType, programs }
function loas(cfg, payloads, withConfig) {
  const w = new BitWriter();
  w.u(1, withConfig ? 0 : 1);                          // useSameStreamMux
  if (withConfig) {
    w.u(1, cfg.version || 0);
    if (cfg.version) { w.u(1, 0); w.u(2, 0).u(8, 0xff); }   // audioMuxVersionA, taraBufferFullness
    w.u(1, 1).u(6, cfg.numSub || 0).u(4, cfg.programs || 0).u(3, 0);
    const asc = new BitWriter();
    if (cfg.sbr) asc.u(5, 5).u(4, cfg.sfIndex).u(4, cfg.channels).u(4, cfg.sfIndex - 3).u(5, cfg.aot);
    else asc.u(5, cfg.aot).u(4, cfg.sfIndex).u(4, cfg.channels);
    asc.u(1, 0).u(1, 0).u(1, 0);                       // GASpecificConfig
    if (cfg.version) { const n = asc.bits.length; w.u(2, 0).u(8, n); }
    w.bits = w.bits.concat(asc.bits);
    w.u(3, cfg.frameLengthType || 0).u(8, 0xff).u(1, 0).u(1, 0);
  }
  for (const p of payloads) {                         // PayloadLengthInfo, PayloadMux per subframe
    let n = p.length;
    while (n >= 255) { w.u(8, 255); n -= 255; }
    w.u(8, n);
    for (const x of p) w.u(8, x);
  }
  const el = w.bytes();
  const h = Buffer.from([0x56, 0xe0 | (el.length >> 8), el.length & 0xff]);
  return Buffer.concat([h, el]);
}

test('LATM to ADTS: LC 48 kHz stereo, payload at an odd bit position, ADTS header bytes, a frame across two PES', function () {
  const cfg = { aot: 2, sfIndex: 3, channels: 2 };
  const pay = [];
  for (let k = 0; k < 3; k++) { const p = Buffer.alloc(300 + k * 7); for (let i = 0; i < p.length; i++) p[i] = (i * 13 + k) & 0xff; pay.push(p); }
  const f1 = loas(cfg, [pay[0]], true);
  const f2 = loas(cfg, [pay[1]], false);
  const f3 = loas(cfg, [pay[2]], true);
  const c = new latm.LatmToAdts({ id: 0 });
  const all = Buffer.concat([f1, f2, f3]);
  const cut = f1.length + 100;
  const a = c.convert(all.subarray(0, cut));
  assert.equal(a.carried, false);
  const b = c.convert(all.subarray(cut));
  assert.equal(b.carried, true);
  const out = Buffer.concat([a.data, b.data]);
  let o = 0;
  for (let k = 0; k < 3; k++) {
    assert.equal(out[o], 0xff);
    assert.equal(out[o + 1], 0xf1, 'MPEG-4, layer 0, no CRC');
    assert.equal(out[o + 2] >> 6, 1, 'profile LC');
    assert.equal((out[o + 2] >> 2) & 15, 3, '48 kHz');
    assert.equal(((out[o + 2] & 1) << 2) | (out[o + 3] >> 6), 2, 'stereo');
    const len = ((out[o + 3] & 3) << 11) | (out[o + 4] << 3) | (out[o + 5] >> 5);
    assert.equal(len, pay[k].length + 7);
    assert.deepEqual(out.subarray(o + 7, o + len), pay[k]);
    o += len;
  }
  assert.equal(o, out.length);
  assert.equal(c.frameTicks(), 1920);
  const i = c.info();
  assert.equal(i.frames, 3);
  assert.deepEqual(i.config, { profile: 'lc', rate: 48000, channels: 2, sbr: false, ps: false, extRate: null });
  const two = new latm.LatmToAdts({ id: 1 }).convert(f1);
  assert.equal(two.data[1], 0xf9, 'adts2: MPEG-2 ID bit');
});

test('LATM to ADTS: audioMuxVersion 1, two subframes, HE-AAC (explicit SBR) as its LC core', function () {
  const p1 = Buffer.alloc(200, 0x5a);
  const p2 = Buffer.alloc(260, 0xa5);
  const v1 = new latm.LatmToAdts({}).convert(loas({ version: 1, aot: 2, sfIndex: 3, channels: 2, numSub: 1 }, [p1, p2], true));
  assert.equal(v1.data.length, 200 + 260 + 14);
  assert.deepEqual(v1.data.subarray(7, 207), p1);
  const he = new latm.LatmToAdts({});
  const r = he.convert(loas({ aot: 2, sfIndex: 6, channels: 2, sbr: true }, [p1], true));
  assert.equal((r.data[2] >> 2) & 15, 6, 'core rate 24 kHz in the ADTS header');
  assert.equal(r.data[2] >> 6, 1, 'LC');
  assert.equal(he.info().config.sbr, true);
  assert.equal(he.info().config.extRate, 48000);
});

test('LATM to ADTS: unsupported configurations and streams that are not LOAS are reported', function () {
  const bad = [
    [{ aot: 2, sfIndex: 3, channels: 0 }, /channel configuration 0/],
    [{ aot: 2, sfIndex: 3, channels: 2, programs: 1 }, /2 programs/],
    [{ aot: 2, sfIndex: 3, channels: 2, frameLengthType: 1 }, /frameLengthType 1/],
    [{ aot: 7, sfIndex: 3, channels: 2 }, /audio object type 7/]
  ];
  for (const b of bad) {
    const c = new latm.LatmToAdts({});
    assert.equal(c.convert(loas(b[0], [Buffer.alloc(50, 1)], true)), null);
    assert.ok(b[1].test(c.error), String(c.error));
  }
  const noise = new latm.LatmToAdts({});
  let r;
  for (let i = 0; i < 4; i++) r = noise.convert(Buffer.alloc(400, 0x33));
  assert.equal(r, null);
  assert.ok(/no LOAS sync word in 4 PES/.test(noise.error), String(noise.error));
});

// ---------------------------------------------------------------- the radio recording

test('fixture ' + RADIO + ': ADTS out (PMT type 0x0F, ffprobe: aac LC 48 kHz stereo), decodes without error, CC and PCR continuous', function (t) {
  const b = fx.fixture(RADIO);
  if (!b) { t.skip('fixture ' + RADIO + '.ts not present (FIXTURES_DIR)'); return; }
  const r = play(b, { latm: 'adts' }, Math.floor(b.length * 0.6));
  const info = r.p.latmInfo();
  assert.equal(info.length, 1);
  const L = info[0];
  assert.equal(L.failed, null, String(L.failed));
  assert.equal(L.bad, 0);
  assert.equal(L.resyncs, 0);
  assert.deepEqual([L.config.profile, L.config.rate, L.config.channels, L.config.sbr], ['lc', 48000, 2, false]);
  assert.ok(L.frames > 900, L.frames + ' frames');
  assert.ok(L.pcrPackets > 500, L.pcrPackets + ' PCR packets');
  const apid = L.pid;
  assert.equal(r.facts.video, null);
  assert.equal(r.facts.streams.filter(function (s) { return s.pid === apid; })[0].out, 'adts');
  assert.equal(r.p.startBy, 'audio pes');
  for (const out of [r.first, r.late]) {
    assert.equal(pidAt(out, 0), 0);
    let i = 0;
    while (pidAt(out, i) === 0) i++;
    assert.equal(pidAt(out, i), r.p.pmtPid);
    while (pidAt(out, i) === r.p.pmtPid) i++;
    while (pidAt(out, i) === apid && !(out[i * 188 + 1] & 0x40)) i++;   // PCR-only packets may come first
    assert.equal(pidAt(out, i), apid);
    assert.ok(out[i * 188 + 1] & 0x40);
    const rr = reread(out);
    assert.equal(rr.p.ccErrors, 0, 'continuity counters of the output');
    assert.equal(rr.p.syncErrors, 0);
    assert.ok(rr.pmts.length > 10);
    for (const pm of rr.pmts) assert.equal(pm.streams.filter(function (s) { return s.pid === apid; })[0].type, 0x0f, 'PMT stream type');
    assert.equal(rr.facts.streams.filter(function (s) { return s.pid === apid; })[0].codec, 'aac');
    assert.ok(rr.p.pcrN > 100, 'PCR packets in the output: ' + rr.p.pcrN);
    assert.equal(rr.p.pcrJumps, 0, 'PCR steps');
    const ta = rr.p.timing(false).pids.filter(function (x) { return x.pid === apid; })[0];
    assert.equal(ta.gaps, 0, 'audio PTS gaps');
    assert.equal(ta.back, 0, 'audio PTS steps back');
    assert.ok(ta.leadMs[0] > -10, 'audio PTS not behind the PCR: ' + ta.leadMs);
  }
  // PTS: the same as the source's PES (one frame earlier where a frame was carried over).
  const src = pesOf(b, apid);
  const mine = pesOf(r.first, apid);
  const srcPts = {};
  for (const s of src) srcPts[s.pts] = true;
  assert.ok(mine.every(function (m) { return srcPts[m.pts] || srcPts[m.pts + 1920]; }), 'PTS taken from the source');
  if (fx.tool('ffprobe')) {
    const f = tmpFile('radio', r.late);
    try {
      const st = fx.ffprobeJson(f, ['-show_streams', '-show_format']);
      const a = st.streams.filter(function (s) { return s.codec_type === 'audio'; });
      assert.equal(a.length, 1);
      assert.deepEqual([a[0].codec_name, a[0].profile, a[0].sample_rate, a[0].channels], ['aac', 'LC', '48000', 2]);
      assert.equal(parseInt(a[0].id, 16), apid);
      assert.ok(parseFloat(st.format.duration) > 5, 'duration ' + st.format.duration);
      if (fx.tool('ffmpeg')) {
        const d = fx.ffmpegDecodeAudio(f);
        assert.ok(d.ok, d.errors);
        assert.equal(d.errors, '', 'decoder messages');
      }
      t.diagnostic(RADIO + ': ffprobe ' + a[0].codec_name + ' ' + a[0].profile + ' ' + a[0].sample_rate + ' Hz ' + a[0].channels + ' ch, ' +
        st.format.duration + ' s; ' + L.frames + ' frames, ' + L.noConfig + ' before the first config');
    } finally { try { fs.unlinkSync(f); } catch (e) { /* ignore */ } }
  }
});

test('fixture ' + RADIO + ': adts2 (MPEG-2 ID bit) also parses; pass leaves LATM as it is', function (t) {
  const b = fx.fixture(RADIO);
  if (!b) { t.skip('fixture ' + RADIO + '.ts not present (FIXTURES_DIR)'); return; }
  const two = play(b, { latm: 'adts2' });
  const apid = two.p.latmInfo()[0].pid;
  const pes = pesOf(two.first, apid);
  assert.equal(pes[0].data[0], 0xff);
  assert.equal(pes[0].data[1], 0xf9);
  if (fx.tool('ffprobe')) {
    const f = tmpFile('radio2', two.first);
    try {
      const a = fx.ffprobeJson(f, ['-show_streams']).streams.filter(function (s) { return s.codec_type === 'audio'; })[0];
      assert.deepEqual([a.codec_name, a.sample_rate, a.channels], ['aac', '48000', 2]);
      if (fx.tool('ffmpeg')) assert.ok(fx.ffmpegDecodeAudio(f).ok);
    } finally { try { fs.unlinkSync(f); } catch (e) { /* ignore */ } }
  }
  const pass = play(b, { latm: 'pass' });
  assert.equal(pass.p.latmInfo(), null);
  const rr = reread(pass.first);
  assert.equal(rr.pmts[0].streams.filter(function (s) { return s.pid === apid; })[0].type, 0x11);
  assert.equal(rr.p.ccErrors, 0);
  // the audio packets are the box's, byte for byte
  const srcA = [];
  for (let o = 0; o + 188 <= b.length; o += 188) if (pidAt(b, o / 188) === apid) srcA.push(b.subarray(o, o + 188).toString('hex'));
  const outA = [];
  for (let o = 0; o + 188 <= pass.first.length; o += 188) if (pidAt(pass.first, o / 188) === apid) outA.push(pass.first.subarray(o, o + 188).toString('hex'));
  assert.ok(outA.length > 100);
  const at = srcA.indexOf(outA[0]);
  assert.ok(at >= 0);
  assert.deepEqual(outA, srcA.slice(at, at + outA.length));
});

test('a 0x11 stream that is not LOAS is passed on unchanged with the box PMT (fall-back)', function () {
  const ch = synth.channel({ video: null, audio: [{ pid: 0x102, type: 0x11, lang: 'deu' }], seconds: 1.5 });
  const r = play(ch.data, { latm: 'adts' });
  const L = r.p.latmInfo()[0];
  assert.ok(/no LOAS sync word/.test(L.failed), String(L.failed));
  assert.ok(r.logs.some(function (l) { return /cannot be rewrapped/.test(l); }));
  assert.equal(r.p.startBy, 'audio pes');
  assert.equal(r.facts.streams[0].out, undefined);
  const rr = reread(r.first);
  assert.equal(rr.pmts[0].streams[0].type, 0x11);
  assert.equal(rr.p.ccErrors, 0);
});

// ---------------------------------------------------------------- own PAT and PMT

const HD = synth.channel({ video: 'h264', v: { width: 1280, height: 720, sar: '1:1', fps: 50 }, gop: 25, seconds: 2, teletext: true, dataPid: true, otherService: true });

test('psi pat: own PAT with only the tuned programme; the box PMT; start at PAT, PMT, keyframe; continuous CC', function () {
  const box = play(HD.data, { psi: 'box' }, Math.floor(HD.data.length * 0.5));
  const own = play(HD.data, { psi: 'pat' }, Math.floor(HD.data.length * 0.5));
  const rb = reread(box.first);
  assert.equal(rb.pats[0].programs.length, 2, 'the box PAT names both services');
  for (const out of [own.first, own.late]) {
    assert.deepEqual([pidAt(out, 0), pidAt(out, 1), pidAt(out, 2)], [0, 0x100, 0x101]);
    assert.ok(out[2 * 188 + 1] & 0x40);
    const ro = reread(out);
    assert.ok(ro.pats.length > 3);
    for (const pat of ro.pats) assert.deepEqual(pat.programs.map(function (x) { return [x.program, x.pid]; }), [[own.facts.program, 0x100]]);
    assert.equal(ro.pats[0].tsid, rb.pats[0].tsid);
    assert.equal(ro.p.ccErrors, 0);
    assert.equal(ro.pmts[0].streams.length, rb.pmts[0].streams.length, 'the PMT is the box one');
  }
  assert.equal(own.facts.psi, 'pat');
});

test('psi patpmt: the own PMT lists only the streams passed on (no data PID); version and CRC valid', function () {
  const box = reread(play(HD.data, { psi: 'box' }).first);
  const own = play(HD.data, { psi: 'patpmt' });
  const ro = reread(own.first);
  const boxPids = box.pmts[0].streams.map(function (s) { return s.pid; });
  const ownPids = ro.pmts[0].streams.map(function (s) { return s.pid; });
  assert.ok(boxPids.indexOf(0x105) >= 0, 'the box PMT has the data PID');
  assert.equal(ownPids.indexOf(0x105), -1, 'the own PMT has not');
  assert.deepEqual(ownPids, boxPids.filter(function (p) { return p !== 0x105; }));
  assert.equal(ro.pmts[0].version, box.pmts[0].version);
  assert.equal(ro.pmts[0].pcrPid, box.pmts[0].pcrPid);
  assert.equal(ro.p.ccErrors, 0);
  assert.equal(ro.facts.video.width, 1280);
});
