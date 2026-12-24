// SPDX-License-Identifier: GPL-3.0-or-later
//
// Synthetic transport streams for the service tests (no recordings needed):
// PAT, PMT with descriptors and a correct CRC, SI sections on PIDs 16/17/18/20,
// an H.264 stream (SPS with VUI, PPS, IDR or recovery-point SEI, P slices) or
// an MPEG-2 stream (sequence header + extension, GOP, I/P pictures, AFD user
// data), audio PES, teletext, a data PID and a PID of another service.
// The bytes are only as valid as the service's parsers need; they are not
// meant to decode.
'use strict';

const TS = 188;

function crc32(b, s, e) {
  let c = 0xffffffff;
  for (let i = s; i < e; i++) {
    c ^= b[i] << 24;
    for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
  }
  return c >>> 0;
}

class BitWriter {
  constructor() { this.bits = []; }
  u(n, v) { for (let i = n - 1; i >= 0; i--) this.bits.push(Math.floor(v / Math.pow(2, i)) & 1); return this; }
  ue(v) {
    const x = v + 1;
    const n = Math.floor(Math.log2(x));
    this.u(n, 0);
    this.u(n + 1, x);
    return this;
  }
  se(v) { return this.ue(v <= 0 ? -2 * v : 2 * v - 1); }
  trailing() { this.bits.push(1); while (this.bits.length % 8) this.bits.push(0); return this; }
  bytes() {
    const out = [];
    for (let i = 0; i < this.bits.length; i += 8) {
      let v = 0;
      for (let k = 0; k < 8; k++) v = (v << 1) | (this.bits[i + k] || 0);
      out.push(v);
    }
    return out;
  }
}

// Emulation prevention: 00 00 0x (x <= 3) -> 00 00 03 0x.
function ep(bytes) {
  const out = [];
  let zeros = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (zeros >= 2 && bytes[i] <= 3) { out.push(3); zeros = 0; }
    out.push(bytes[i]);
    zeros = bytes[i] === 0 ? zeros + 1 : 0;
  }
  return out;
}

const SAR_IDC = { '1:1': 1, '12:11': 2, '10:11': 3, '16:11': 4, '40:33': 5, '24:11': 6, '20:11': 7, '32:11': 8, '80:33': 9, '18:11': 10, '15:11': 11, '64:33': 12, '160:99': 13, '4:3': 14, '3:2': 15, '2:1': 16 };

// H.264 SPS NAL (with header byte). v: { width, height, interlaced, sar: 'a:b',
// fps (frames per second, integer), profile (100), level (40) }.
function h264Sps(v) {
  const fmo = v.interlaced ? 0 : 1;
  const wMbs = Math.ceil(v.width / 16);
  const hMap = Math.ceil(v.height / (16 * (2 - fmo)));
  const cropRight = (wMbs * 16 - v.width) / 2;
  const cropBottom = ((2 - fmo) * hMap * 16 - v.height) / (2 * (2 - fmo));
  const w = new BitWriter();
  const profile = v.profile || 100;
  w.u(8, profile).u(8, 0).u(8, v.level || 40).ue(0);
  if (profile === 100) w.ue(1).ue(0).ue(0).u(1, 0).u(1, 0);
  w.ue(0).ue(0).ue(0).ue(1).u(1, 0).ue(wMbs - 1).ue(hMap - 1).u(1, fmo);
  if (!fmo) w.u(1, 0);
  w.u(1, 1);
  if (cropRight || cropBottom) w.u(1, 1).ue(0).ue(cropRight).ue(0).ue(cropBottom); else w.u(1, 0);
  w.u(1, 1);                                  // vui_parameters_present_flag
  const idc = SAR_IDC[v.sar || '1:1'];
  if (idc) w.u(1, 1).u(8, idc);
  else { const p = (v.sar || '1:1').split(':'); w.u(1, 1).u(8, 255).u(16, +p[0]).u(16, +p[1]); }
  w.u(1, 0).u(1, 0).u(1, 0);                  // overscan, video signal type, chroma loc
  w.u(1, 1).u(32, 1).u(32, 2 * (v.fps || 25)).u(1, 1);   // timing: fps = scale / (2 * units)
  w.u(1, 0).u(1, 0).u(1, 0).u(1, 0);          // nal hrd, vcl hrd, pic_struct, bitstream_restriction
  w.trailing();
  return [0x67].concat(ep(w.bytes()));
}

function h264Slice(idr, iSlice) {
  const w = new BitWriter();
  w.ue(0).ue(idr || iSlice ? 7 : 5).ue(0).u(4, 0);
  if (idr) w.ue(0);
  w.u(6, 0x2a).trailing();
  const body = w.bytes();
  for (let i = 0; i < 40; i++) body.push(0x5a ^ (i & 0x3f));
  return [idr ? 0x65 : 0x41].concat(ep(body));
}

function seiRecoveryPoint() {
  const w = new BitWriter();
  w.ue(0).u(1, 1).u(1, 0).u(2, 0).trailing();
  const p = w.bytes();
  return [0x06, 0x06, p.length].concat(p, [0x80]);
}

function seiAfd(afd) {
  const p = [0xb5, 0x00, 0x31, 0x44, 0x54, 0x47, 0x31, 0x41, 0xf0 | afd];
  return [0x06, 0x04, p.length].concat(p, [0x80]);
}

function sc(nal) { return [0, 0, 0, 1].concat(nal); }

// One H.264 access unit (Annex B). kind: 'idr' | 'rp' (recovery point + I) | 'p'.
function h264Au(v, kind) {
  let out = sc([0x09, 0xf0]);
  if (kind !== 'p') {
    out = out.concat(sc(h264Sps(v)), sc([0x68, 0xce, 0x38, 0x80]));
    if (kind === 'rp') out = out.concat(sc(seiRecoveryPoint()));
    if (v.afd !== undefined) out = out.concat(sc(seiAfd(v.afd)));
  }
  return out.concat(sc(h264Slice(kind === 'idr', kind === 'rp')));
}

const MP2_FRC = { '24': 2, '25': 3, '30': 5, '50': 6, '60': 8 };
const MP2_ASPECT = { '1:1': 1, '4:3': 2, '16:9': 3, '2.21:1': 4 };

// One MPEG-2 picture; I pictures with sequence header, extension and GOP.
function mpeg2Pic(v, iPic, n) {
  let out = [];
  if (iPic) {
    const w = new BitWriter();
    w.u(12, v.width).u(12, v.height).u(4, MP2_ASPECT[v.aspect || '16:9']).u(4, MP2_FRC[String(v.fps || 25)]);
    w.u(18, 15000).u(1, 1).u(10, 112).u(1, 0).u(1, 0).u(1, 0);
    out = out.concat([0, 0, 1, 0xb3], w.bytes());
    const x = new BitWriter();
    x.u(4, 1).u(8, 0x48).u(1, v.interlaced ? 0 : 1).u(2, 1).u(2, 0).u(2, 0).u(12, 0).u(1, 1).u(8, 0).u(1, 0).u(2, 0).u(5, 0);
    out = out.concat([0, 0, 1, 0xb5], x.bytes());
    out = out.concat([0, 0, 1, 0xb8, 0x00, 0x08, 0x00, 0x40]);
  }
  const p = new BitWriter();
  p.u(10, n & 1023).u(3, iPic ? 1 : 2).u(16, 0xffff);
  if (!iPic) p.u(1, 0).u(3, 7);
  p.u(1, 0).trailing();
  out = out.concat([0, 0, 1, 0x00], p.bytes());
  out = out.concat([0, 0, 1, 0xb5, 0x8f, 0xff, 0xf3, 0x41, 0x80]);   // picture coding extension
  if (v.afd !== undefined) out = out.concat([0, 0, 1, 0xb2, 0x44, 0x54, 0x47, 0x31, 0x41, 0xf0 | v.afd]);
  out = out.concat([0, 0, 1, 0x01, 0x13, 0xf8]);
  for (let i = 0; i < 60; i++) out.push(0x5a ^ (i & 0x3f));
  return out;
}

function pts5(pts, prefix) {
  return [
    (prefix << 4) | ((Math.floor(pts / 1073741824) & 7) << 1) | 1,
    (Math.floor(pts / 4194304)) & 0xff,
    ((Math.floor(pts / 32768) & 0x7f) << 1) | 1,
    (Math.floor(pts / 128)) & 0xff,
    ((pts & 0x7f) << 1) | 1
  ];
}

function pes(streamId, pts, es, video) {
  const hdr = [0x80, 0x80, 5].concat(pts5(pts, 2));
  const len = video ? 0 : hdr.length + es.length + 0;
  return [0, 0, 1, streamId, (len >> 8) & 0xff, len & 0xff].concat(hdr, es);
}

function section(tableId, ext, version, body, long) {
  if (long === false) {
    const s = [tableId, 0x70 | ((body.length >> 8) & 0x0f), body.length & 0xff].concat(body);
    return s;
  }
  const len = 5 + body.length + 4;
  const s = [tableId, 0xb0 | ((len >> 8) & 0x0f), len & 0xff, (ext >> 8) & 0xff, ext & 0xff, 0xc1 | ((version & 0x1f) << 1), 0, 0].concat(body);
  const c = crc32(s, 0, s.length);
  return s.concat([c >>> 24, (c >>> 16) & 0xff, (c >>> 8) & 0xff, c & 0xff]);
}

function desc(tag, bytes) { return [tag, bytes.length].concat(bytes); }

function lang(l) { return [l.charCodeAt(0), l.charCodeAt(1), l.charCodeAt(2)]; }

// Stream builder with continuity counters per PID.
class TsWriter {
  constructor() { this.cc = {}; this.out = []; this.scramblePids = {}; }

  _cc(pid) { const c = this.cc[pid] === undefined ? 0 : (this.cc[pid] + 1) & 15; this.cc[pid] = c; return c; }

  // A section on pid, split over packets with pointer_field 0.
  section(pid, s) {
    let data = [0].concat(s);
    let first = true;
    while (data.length) {
      const chunk = data.slice(0, 184);
      data = data.slice(184);
      while (chunk.length < 184) chunk.push(0xff);
      this.out.push(Buffer.from([0x47, (first ? 0x40 : 0) | (pid >> 8), pid & 0xff, 0x10 | this._cc(pid)].concat(chunk)));
      first = false;
    }
  }

  // A PES on pid; opts: { pcr (27 MHz), rai }.
  pes(pid, bytes, opts) {
    opts = opts || {};
    let data = bytes;
    let first = true;
    while (data.length) {
      let af = null;
      if (first && (opts.pcr !== undefined || opts.rai)) {
        af = [(opts.rai ? 0x40 : 0) | (opts.pcr !== undefined ? 0x10 : 0)];
        if (opts.pcr !== undefined) {
          const base = Math.floor(opts.pcr / 300);
          const ext = opts.pcr % 300;
          af.push(Math.floor(base / 33554432) & 0xff, Math.floor(base / 131072) & 0xff, Math.floor(base / 512) & 0xff,
            Math.floor(base / 2) & 0xff, ((base & 1) << 7) | 0x7e | ((ext >> 8) & 1), ext & 0xff);
        }
      }
      let room = 184 - (af ? af.length + 1 : 0);
      if (data.length < room) {
        // stuffing in the adaptation field
        if (!af) { af = data.length === 183 ? [] : [0x00]; }
        const fill = 184 - (af.length + 1) - data.length;
        for (let i = 0; i < fill; i++) af.push(0xff);
        room = data.length;
      }
      const tsc = this.scramblePids[pid] ? 0x80 : 0;
      let chunk = data.slice(0, room);
      if (tsc) chunk = chunk.map(function (x) { return x ^ 0xa5; });   // scrambled payload: no visible PES header
      data = data.slice(room);
      const head = [0x47, (first ? 0x40 : 0) | (pid >> 8), pid & 0xff, tsc | (af ? 0x30 : 0x10) | this._cc(pid)];
      const pkt = af ? head.concat([af.length], af, chunk) : head.concat(chunk);
      if (pkt.length !== TS) throw new Error('synth: packet of ' + pkt.length + ' bytes');
      this.out.push(Buffer.from(pkt));
      first = false;
    }
  }

  buffer() { return Buffer.concat(this.out); }
}

// A channel. opts: {
//   video: 'h264' | 'mpeg2' | null, v: { width, height, interlaced, sar | aspect, fps, afd },
//   keyKind: 'idr' | 'rp', gop (frames per keyframe), noKeyframes, seconds,
//   audio: [{ pid, type, lang, audioType }], teletext: true (DVB teletext, 0x56),
//   vbiTeletext: true (VBI teletext, 0x46), subtitles: true (DVB subtitles, 0x59),
//   dataPid: true, otherService: true, scrambled: true, ca: true, program, tsid, pids: { pmt, video } }
// -> { data, bps, durationS, pids }
function channel(opts) {
  const o = opts || {};
  const fps = (o.v && o.v.fps) || 25;
  const seconds = o.seconds || 2;
  const gop = o.gop || 12;
  const program = o.program || 0x2b66;
  const tsid = o.tsid || 0x0441;
  const pmtPid = (o.pids && o.pids.pmt) || 0x100;
  const vPid = (o.pids && o.pids.video) || 0x101;
  const audio = o.audio || [{ pid: 0x102, type: 0x04, lang: 'deu', audioType: 0 }];
  const ttxPid = 0x104;
  const dataPid = 0x105;
  const subPid = 0x106;
  const vbiPid = 0x107;
  const otherPmt = 0x200;
  const otherV = 0x201;
  const w = new TsWriter();
  const pat = section(0x00, tsid, 1, [(program >> 8) & 0xff, program & 0xff, 0xe0 | (pmtPid >> 8), pmtPid & 0xff]
    .concat(o.otherService ? [0x2b, 0x67, 0xe0 | (otherPmt >> 8), otherPmt & 0xff] : []));
  let es = [];
  const pcrPid = o.video ? vPid : audio[0].pid;
  if (o.video) es = es.concat([o.video === 'h264' ? 0x1b : 0x02, 0xe0 | (vPid >> 8), vPid & 0xff, 0xf0, 3], desc(0x52, [1]));
  for (let i = 0; i < audio.length; i++) {
    const a = audio[i];
    const d = desc(0x0a, lang(a.lang || 'deu').concat([a.audioType || 0])).concat(desc(0x52, [3 + i]));
    es = es.concat([a.type, 0xe0 | (a.pid >> 8), a.pid & 0xff, 0xf0, d.length], d);
  }
  if (o.teletext) {
    const d = desc(0x56, lang('deu').concat([0x09, 0x00]));
    es = es.concat([0x06, 0xe0 | (ttxPid >> 8), ttxPid & 0xff, 0xf0, d.length], d);
  }
  if (o.subtitles) {
    // subtitling_descriptor: deu, type 0x10 (normal), composition page 1, ancillary page 1
    const d = desc(0x59, lang('deu').concat([0x10, 0x00, 0x01, 0x00, 0x01]));
    es = es.concat([0x06, 0xe0 | (subPid >> 8), subPid & 0xff, 0xf0, d.length], d);
  }
  if (o.vbiTeletext) {
    const d = desc(0x46, lang('deu').concat([0x09, 0x00]));
    es = es.concat([0x06, 0xe0 | (vbiPid >> 8), vbiPid & 0xff, 0xf0, d.length], d);
  }
  if (o.dataPid) es = es.concat([0x05, 0xe0 | (dataPid >> 8), dataPid & 0xff, 0xf0, 0]);
  const progInfo = o.ca ? desc(0x09, [0x17, 0x22, 0xe0 | 0x1f, 0xff]) : [];
  const pmt = section(0x02, program, 1, [0xe0 | (pcrPid >> 8), pcrPid & 0xff, 0xf0, progInfo.length].concat(progInfo, es));
  const otherPmtSec = section(0x02, 0x2b67, 1, [0xe0 | (otherV >> 8), otherV & 0xff, 0xf0, 0, 0x1b, 0xe0 | (otherV >> 8), otherV & 0xff, 0xf0, 0]);
  const sdt = section(0x42, tsid, 3, [0x00, 0x01, 0xff, (program >> 8) & 0xff, program & 0xff, 0xfc, 0x80, 0x00]);
  const eit = section(0x4e, program, 5, [(tsid >> 8) & 0xff, tsid & 0xff, 0x00, 0x01, 0x00, 0x4e]);
  const nit = section(0x40, 0x0001, 2, [0xf0, 0x00, 0xf0, 0x00]);
  const tdt = section(0x70, 0, 0, [0xe9, 0x6c, 0x12, 0x00, 0x00], false);
  if (o.scrambled) { for (let i = 0; i < audio.length; i++) w.scramblePids[audio[i].pid] = true; w.scramblePids[vPid] = true; }
  const frames = Math.round(seconds * fps);
  for (let n = 0; n < frames; n++) {
    const pts = 90000 + Math.round(n * 90000 / fps);
    if (n % 3 === 0) { w.section(0, pat); w.section(pmtPid, pmt); if (o.otherService) w.section(otherPmt, otherPmtSec); }
    if (n % 12 === 0) { w.section(0x11, sdt); w.section(0x12, eit); w.section(0x10, nit); w.section(0x14, tdt); }
    if (o.video) {
      const key = !o.noKeyframes && n % gop === 0;
      const frame = o.video === 'h264' ? h264Au(o.v, key ? (o.keyKind || 'idr') : 'p') : mpeg2Pic(o.v, key, n);
      const pad = [];
      for (let i = 0; i < (key ? 2400 : 900); i++) pad.push(0x11 + (i % 200));
      w.pes(vPid, pes(0xe0, pts, frame.concat(pad), true), { pcr: pts * 300, rai: key });
    }
    if (n % 2 === 0) {
      for (let i = 0; i < audio.length; i++) {
        const frame = [0xff, 0xfd];
        for (let k = 0; k < 380; k++) frame.push(0x33 + (k % 100));
        w.pes(audio[i].pid, pes(0xc0 + i, pts, frame, false), !o.video && i === 0 ? { pcr: pts * 300 } : null);
      }
    }
    if (o.teletext && n % 2 === 1) { const t = []; for (let k = 0; k < 170; k++) t.push(0x10 + (k % 10)); w.pes(ttxPid, pes(0xbd, pts, t, false)); }
    if (o.subtitles && n % 4 === 1) { const t = [0x20, 0x00]; for (let k = 0; k < 120; k++) t.push(0x0f, 0x10, 0x00, 0x01); w.pes(subPid, pes(0xbd, pts, t.concat([0xff]), false)); }
    if (o.vbiTeletext && n % 2 === 0) { const t = []; for (let k = 0; k < 170; k++) t.push(0x20 + (k % 10)); w.pes(vbiPid, pes(0xbd, pts, t, false)); }
    if (o.dataPid && n % 5 === 0) w.pes(dataPid, [0x99, 0x98, 0x97]);
    if (o.otherService && n % 2 === 0) { const t = []; for (let k = 0; k < 500; k++) t.push(0x44); w.pes(otherV, pes(0xe0, pts, t, true)); }
  }
  const data = w.buffer();
  return {
    data: data, durationS: seconds, bps: Math.round(data.length * 8 / seconds),
    pids: { pmt: pmtPid, video: o.video ? vPid : null, audio: audio.map(function (a) { return a.pid; }), teletext: o.teletext ? ttxPid : null,
      subtitles: o.subtitles ? subPid : null, vbiTeletext: o.vbiTeletext ? vbiPid : null,
      data: o.dataPid ? dataPid : null, otherPmt: o.otherService ? otherPmt : null, otherVideo: o.otherService ? otherV : null }
  };
}

// The URL a test tunes; pids as the box's M3U lists them.
function url(freq, pids, host) {
  return 'rtsp://' + (host || '192.168.178.1') + ':554/?avm=1&freq=' + freq + '&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=' +
    (pids || [0, 16, 17, 18, 20, 0x100, 0x101, 0x102, 0x104]).join(',');
}

// PIDs of a TS buffer: { pid: count }.
function pidCounts(b) {
  const out = {};
  for (let o = 0; o + TS <= b.length; o += TS) {
    const pid = ((b[o + 1] & 0x1f) << 8) | b[o + 2];
    out[pid] = (out[pid] || 0) + 1;
  }
  return out;
}

module.exports = { channel, url, pidCounts, crc32, h264Sps, h264Au, mpeg2Pic, BitWriter, TsWriter, section, TS };
