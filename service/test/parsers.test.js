// SPDX-License-Identifier: GPL-3.0-or-later
//
// Parsers on synthetic input: PSI sections (CRC, multi-packet sections, PAT,
// PMT descriptors), H.264 SPS/VUI (size, cropping, interlace, frame rate,
// sample and display aspect ratio), MPEG-2 sequence header, keyframe
// detection, AFD, the RTCP SES1 signal text and the SDP stream list.
'use strict';

const { test, assert } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const ts = require('../lib/ts.js');
const video = require('../lib/video.js');
const rtp = require('../lib/rtp.js');
const rtsp = require('../lib/rtsp.js');
const { Pipeline } = require('../lib/pipeline.js');
const { StreamOut } = require('../lib/output.js');

function sps(v) { const n = synth.h264Sps(v); return video.parseSps(video.rbsp(Buffer.from(n), 1, n.length)); }

function run(ch, urlPids) {
  const av = new StreamOut({ name: 'av', startPolicy: 'mark' });
  const tb = new StreamOut({ name: 'tables', startPolicy: 'all' });
  const phases = [];
  let facts = null;
  const p = new Pipeline({ mode: 'av', urlPids: urlPids || [0, 16, 17, 18, 20, 0x100, 0x101, 0x102, 0x104], av: av, tables: tb,
    onPhase: function (ph, why) { phases.push(ph + (why ? ':' + why : '')); }, onFacts: function (f) { facts = f; } });
  for (let o = 0; o < ch.data.length; o += 1316) p.feed(ch.data, o, Math.min(o + 1316, ch.data.length));
  return { p: p, av: av, tb: tb, phases: phases, facts: facts };
}

test('CRC32 (MPEG-2) of a synthetic PAT matches the section assembler', function () {
  const w = new synth.TsWriter();
  const s = synth.section(0, 0x0441, 3, [0x2b, 0x66, 0xe1, 0x00]);
  w.section(0, s);
  const got = [];
  const asm = new ts.SectionAssembler(function (sec, raw) { got.push({ sec: Buffer.from(sec), raw: raw }); });
  asm.push(w.buffer(), 0);
  assert.equal(got.length, 1);
  assert.equal(ts.crc32(got[0].sec, 0, got[0].sec.length), 0, 'CRC over section incl. CRC is 0');
  const pat = ts.parsePat(got[0].sec);
  assert.equal(pat.tsid, 0x0441);
  assert.equal(pat.version, 3);
  assert.deepEqual(pat.programs, [{ program: 0x2b66, pid: 0x100 }]);
  assert.equal(got[0].raw.length, 1);
  assert.equal(got[0].raw[0].length, 188);
});

test('a section over several TS packets is assembled; a bad CRC is dropped', function () {
  const body = [];
  for (let i = 0; i < 100; i++) body.push(0x1b, 0xe0 | (i >> 8), (0x200 + i) & 0xff, 0xf0, 0);
  const s = synth.section(2, 1, 0, [0xe1, 0x01, 0xf0, 0].concat(body));
  const w = new synth.TsWriter();
  w.section(0x100, s);
  const bad = s.slice();
  bad[20] ^= 0xff;
  w.section(0x100, bad);
  const got = [];
  // The section is a view into the assembler's buffer, valid during the callback.
  const asm = new ts.SectionAssembler(function (sec, raw) { got.push({ sec: Buffer.from(sec), raw: raw }); });
  const b = w.buffer();
  for (let o = 0; o < b.length; o += 188) asm.push(b, o);
  assert.equal(got.length, 1);
  assert.equal(got[0].raw.length, Math.ceil((s.length + 1) / 184));
  assert.equal(asm.crcErrors, 1);
  const pmt = ts.parsePmt(got[0].sec);
  assert.equal(pmt.streams.length, 100);
  assert.equal(pmt.pcrPid, 0x101);
});

test('PMT: a table announced for later (current_next_indicator 0) is not taken', function () {
  const ch = synth.channel({ video: 'h264', v: { width: 1280, height: 720, fps: 50 }, seconds: 0.2 });
  const secs = [];
  const asm = new ts.SectionAssembler(function (sec) { secs.push(Buffer.from(sec)); });
  for (let o = 0; o < ch.data.length; o += 188) {
    if ((((ch.data[o + 1] & 0x1f) << 8) | ch.data[o + 2]) === 0x100) asm.push(ch.data, o);
  }
  assert.ok(secs.length >= 1);
  assert.equal(ts.parsePmt(secs[0]).streams.length, 2);
  const next = Buffer.from(secs[0]);
  next[5] &= 0xfe;
  assert.equal(ts.parsePmt(next), null);
});

test('PMT descriptors: language, audio type, teletext pages, CA, data streams', function () {
  const ch = synth.channel({ video: 'h264', v: { width: 1920, height: 1080, interlaced: true, fps: 25 }, seconds: 0.2, teletext: true, dataPid: true, ca: true,
    audio: [{ pid: 0x102, type: 0x04, lang: 'deu', audioType: 0 }, { pid: 0x103, type: 0x04, lang: 'eng', audioType: 3 }] });
  const r = run(ch, [0, 0x100, 0x101, 0x102, 0x103, 0x104]);
  const f = r.p.facts();
  assert.equal(f.ca, true);
  const by = {};
  for (const s of f.streams) by[s.pid] = s;
  assert.equal(by[0x101].kind, 'video');
  assert.equal(by[0x101].codec, 'h264');
  assert.equal(by[0x101].componentTag, 1);
  assert.equal(by[0x102].codec, 'mp2');
  assert.equal(by[0x102].lang, 'deu');
  assert.equal(by[0x102].audioType, 'undefined');
  assert.equal(by[0x103].lang, 'eng');
  assert.equal(by[0x103].audioType, 'visual impaired');
  assert.equal(by[0x104].kind, 'teletext');
  assert.equal(by[0x104].codec, 'dvb_teletext');
  assert.deepEqual(by[0x104].pages, [{ lang: 'deu', type: 'initial', page: 100 }]);
  assert.equal(by[0x105].kind, 'data');
});

test('H.264 SPS: size with cropping, interlace, frame rate, SAR and DAR', function () {
  const cases = [
    [{ width: 1280, height: 720, interlaced: false, sar: '1:1', fps: 50 }, 1280, 720, false, [50, 1], [1, 1], [16, 9], '16:9'],
    [{ width: 1920, height: 1080, interlaced: true, sar: '1:1', fps: 25 }, 1920, 1080, true, [25, 1], [1, 1], [16, 9], '16:9'],
    [{ width: 1920, height: 1080, interlaced: false, sar: '1:1', fps: 50 }, 1920, 1080, false, [50, 1], [1, 1], [16, 9], '16:9'],
    [{ width: 720, height: 576, interlaced: true, sar: '16:11', fps: 25 }, 720, 576, true, [25, 1], [16, 11], [20, 11], '16:9'],
    [{ width: 720, height: 576, interlaced: true, sar: '12:11', fps: 25 }, 720, 576, true, [25, 1], [12, 11], [15, 11], '4:3'],
    [{ width: 1440, height: 1080, interlaced: true, sar: '4:3', fps: 25 }, 1440, 1080, true, [25, 1], [4, 3], [16, 9], '16:9'],
    [{ width: 1000, height: 1000, interlaced: false, sar: '33:31', fps: 30 }, 1000, 1000, false, [30, 1], [33, 31], [33, 31], null]
  ];
  for (const c of cases) {
    const f = video.finishFormat(sps(c[0]));
    const name = JSON.stringify(c[0]);
    assert.equal(f.width, c[1], name);
    assert.equal(f.height, c[2], name);
    assert.equal(f.interlaced, c[3], name);
    assert.deepEqual(f.frameRate, c[4], name);
    assert.deepEqual(f.sar, c[5], name);
    if (c[6]) assert.deepEqual(f.dar, c[6], name);
    if (c[7]) assert.equal(f.aspect, c[7], name);
  }
  const main = sps({ width: 720, height: 576, interlaced: true, sar: '16:11', fps: 25, profile: 77, level: 30 });
  assert.equal(main.profile, 'Main');
  assert.equal(main.level, 3);
});

test('keyframes: H.264 IDR and recovery point; MPEG-2 I picture with sequence header; AFD', function () {
  const idr = run(synth.channel({ video: 'h264', v: { width: 1280, height: 720, sar: '1:1', fps: 50, afd: 10 }, gop: 10, seconds: 1 }));
  assert.deepEqual(idr.phases, ['waitKeyframe:pmt', 'playing:idr']);
  assert.equal(idr.p.keyframes, 5);
  assert.equal(idr.facts.video.afd, 10);
  const rp = run(synth.channel({ video: 'h264', keyKind: 'rp', v: { width: 1920, height: 1080, interlaced: true, sar: '1:1', fps: 25 }, gop: 5, seconds: 1 }));
  assert.equal(rp.p.startBy, 'recovery point');
  assert.equal(rp.facts.video.interlaced, true);
  const m2 = run(synth.channel({ video: 'mpeg2', v: { width: 720, height: 576, interlaced: true, aspect: '4:3', fps: 25, afd: 9 }, gop: 12, seconds: 1 }));
  assert.equal(m2.p.startBy, 'sequence header + I picture');
  const v = m2.facts.video;
  assert.equal(v.codec, 'mpeg2video');
  assert.equal(v.profile, 'Main');
  assert.equal(v.level, 'Main');
  assert.equal(v.width, 720);
  assert.equal(v.height, 576);
  assert.equal(v.interlaced, true);
  assert.deepEqual(v.frameRate, [25, 1]);
  assert.deepEqual(v.dar, [4, 3]);
  assert.deepEqual(v.sar, [16, 15]);
  assert.equal(v.aspect, '4:3');
  assert.equal(v.afd, 9);
  const wide = run(synth.channel({ video: 'mpeg2', v: { width: 720, height: 576, interlaced: true, aspect: '16:9', fps: 25 }, seconds: 0.6 }));
  assert.deepEqual(wide.facts.video.sar, [64, 45]);
  assert.equal(wide.facts.video.afd, null);
});

test('the AV output starts with PAT, PMT and the keyframe PES and leaves out SI, data and other services', function () {
  const ch = synth.channel({ video: 'h264', v: { width: 1280, height: 720, sar: '1:1', fps: 50 }, gop: 25, seconds: 2, teletext: true, dataPid: true, otherService: true });
  const r = run(ch);
  const out = [];
  r.av.addReader(fakeRes(out));
  r.av.flush();
  const b = Buffer.concat(out);
  const pid = function (i) { return ((b[i * 188 + 1] & 0x1f) << 8) | b[i * 188 + 2]; };
  const pusi = function (i) { return !!(b[i * 188 + 1] & 0x40); };
  assert.equal(pid(0), 0);
  assert.equal(pid(1), 0x100);
  assert.equal(pid(2), 0x101);
  assert.ok(pusi(2));
  const pc = synth.pidCounts(b);
  for (const p of [16, 17, 18, 20, 0x105, 0x200, 0x201]) assert.equal(pc[p], undefined, 'PID ' + p + ' in the AV output');
  for (const p of [0, 0x100, 0x101, 0x102, 0x104]) assert.ok(pc[p] > 0, 'PID ' + p + ' missing');
  const tpc = synth.pidCounts(Buffer.concat(r.tb.blocks.map(function (x) { return x.buf.subarray(0, x.used); })));
  assert.deepEqual(Object.keys(tpc).map(Number).sort(function (a, c) { return a - c; }), [0, 16, 17, 18, 20]);
});

test('radio: the output starts at PAT, PMT and the first audio PES', function () {
  const ch = synth.channel({ video: null, audio: [{ pid: 0x102, type: 0x11, lang: 'deu' }], seconds: 1 });
  const r = run(ch, [0, 16, 17, 18, 20, 0x100, 0x102]);
  assert.equal(r.p.startBy, 'audio pes');
  assert.equal(r.facts.video, null);
  assert.equal(r.facts.streams[0].codec, 'aac_latm');
  const out = [];
  r.av.addReader(fakeRes(out));
  r.av.flush();
  const b = Buffer.concat(out);
  assert.equal(b[1] & 0x1f, 0);
  assert.equal(((b[188 + 1] & 0x1f) << 8) | b[188 + 2], 0x100);
  assert.equal(((b[376 + 1] & 0x1f) << 8) | b[376 + 2], 0x102);
  assert.ok(b[376 + 1] & 0x40);
});

test('the PMT is the first one with a requested PID (shared PAT, several services)', function () {
  const ch = synth.channel({ video: 'h264', v: { width: 1280, height: 720, fps: 50 }, seconds: 0.5, otherService: true });
  const other = run(ch, [0, 0x200, 0x201]);
  assert.equal(other.p.pmtPid, 0x200);
  assert.equal(other.p.videoPid, 0x201);
  const none = run(ch, [0, 0x300]);
  assert.equal(none.p.pmt, null);
  assert.deepEqual(none.phases, []);
});

test('RTCP SES1 signal text and the DESCRIBE stream list', function () {
  const s = rtp.parseSes1('ver=1.2;src=1;tuner=1,196,1,15,442.00,8,dvbc,256qam,6900000,,,,0;pids=0,16,17');
  assert.equal(s.frontend, 1);
  assert.equal(s.levelRaw, 196);
  assert.equal(s.lock, true);
  assert.equal(s.qualityRaw, 15);
  assert.equal(s.freq, 442);
  const no = rtp.parseSes1('ver=1.2;src=1;tuner=1,0,0,0,442.00,8,dvbc,256qam,6900000,,,,0;pids=0');
  assert.equal(no.lock, false);
  const sdp = 'v=0\r\nm=video 0 RTP/AVP 33\r\nc=IN IP4 0.0.0.0\r\na=control:stream=1\r\na=fmtp:33 ver=1.2;src=1;tuner=1,155,1,14,112.00,8,dvbc,256qam,6900000,,,,0;pids=0,16,17,18,20\r\na=inactive\r\n';
  const st = rtsp.parseSdpStreams(sdp);
  assert.equal(st.length, 1);
  assert.equal(st[0].control, 'stream=1');
  assert.equal(st[0].pids, '0,16,17,18,20');
  assert.equal(st[0].mode, 'inactive');
});

function fakeRes(out) {
  const EventEmitter = require('events');
  const res = new EventEmitter();
  res.write = function (c) { out.push(Buffer.from(c)); return true; };
  res.end = function () {};
  res.socket = { writableLength: 0 };
  return res;
}
