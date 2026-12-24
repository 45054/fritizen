// SPDX-License-Identifier: GPL-3.0-or-later
//
// Video entry points and picture format, read from the start of each video
// PES (the access unit up to its first slice):
//   H.264 (ITU-T H.264): SPS with VUI (size, cropping, frame_mbs_only, sample
//     aspect ratio, timing), recovery point SEI, AFD SEI, IDR, first slice type.
//   MPEG-2 (ISO/IEC 13818-2): sequence header (size, aspect ratio, frame rate),
//     sequence extension (progressive_sequence), picture header (coding type),
//     AFD in the picture's user data.
// The field order is not reported: per picture it varies (the keyframe itself
// is often coded as a progressive frame in an interlaced MPEG-2 sequence).
// A keyframe is where a decoder can start: H.264 SPS plus IDR, recovery point
// SEI or an I slice; MPEG-2 sequence header plus an I picture.
'use strict';

const { ratio } = require('./util.js');

const MAX_SCAN = 4096;

// Bit reader over an RBSP (emulation prevention bytes already removed).
class Bits {
  constructor(b, start, end) { this.b = b; this.pos = start * 8; this.end = end * 8; }
  u(n) {
    let v = 0;
    for (let i = 0; i < n; i++) {
      if (this.pos >= this.end) throw new Error('bit reader past the end');
      v = v * 2 + ((this.b[this.pos >> 3] >> (7 - (this.pos & 7))) & 1);
      this.pos += 1;
    }
    return v;
  }
  ue() {
    let zeros = 0;
    while (this.u(1) === 0) { zeros += 1; if (zeros > 31) throw new Error('bad exp-Golomb code'); }
    return zeros ? (Math.pow(2, zeros) - 1 + this.u(zeros)) : 0;
  }
  se() { const k = this.ue(); return k & 1 ? (k + 1) / 2 : -(k / 2); }
  skip(n) { this.pos += n; }
}

// NAL unit payload without emulation prevention bytes (00 00 03 -> 00 00).
function rbsp(b, start, end) {
  const out = Buffer.allocUnsafe(end - start);
  let n = 0;
  let zeros = 0;
  for (let i = start; i < end; i++) {
    const c = b[i];
    if (zeros >= 2 && c === 3) { zeros = 0; continue; }
    out[n++] = c;
    zeros = c === 0 ? zeros + 1 : 0;
  }
  return out.subarray(0, n);
}

const H264_SAR = [null, [1, 1], [12, 11], [10, 11], [16, 11], [40, 33], [24, 11], [20, 11], [32, 11],
  [80, 33], [18, 11], [15, 11], [64, 33], [160, 99], [4, 3], [3, 2], [2, 1]];
const H264_PROFILES = { 66: 'Baseline', 77: 'Main', 88: 'Extended', 100: 'High', 110: 'High 10', 122: 'High 4:2:2', 244: 'High 4:4:4' };
const HIGH_PROFILES = [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135];

function skipScalingList(r, size) {
  let last = 8;
  let next = 8;
  for (let j = 0; j < size; j++) {
    if (next !== 0) next = (last + r.se() + 256) % 256;
    last = next === 0 ? last : next;
  }
}

// H.264 SPS (NAL header byte excluded) -> picture format.
function parseSps(nal) {
  const r = new Bits(nal, 0, nal.length);
  const profile = r.u(8);
  r.skip(8);
  const level = r.u(8);
  r.ue();
  let chroma = 1;
  if (HIGH_PROFILES.indexOf(profile) >= 0) {
    chroma = r.ue();
    if (chroma === 3) r.skip(1);
    r.ue(); r.ue(); r.skip(1);
    if (r.u(1)) {
      for (let i = 0; i < (chroma !== 3 ? 8 : 12); i++) if (r.u(1)) skipScalingList(r, i < 6 ? 16 : 64);
    }
  }
  r.ue();
  const pocType = r.ue();
  if (pocType === 0) r.ue();
  else if (pocType === 1) {
    r.skip(1); r.se(); r.se();
    const n = r.ue();
    for (let i = 0; i < n; i++) r.se();
  }
  r.ue(); r.skip(1);
  const wMbs = r.ue() + 1;
  const hMap = r.ue() + 1;
  const frameMbsOnly = r.u(1);
  if (!frameMbsOnly) r.skip(1);
  r.skip(1);
  let cl = 0, cr = 0, ct = 0, cb = 0;
  if (r.u(1)) { cl = r.ue(); cr = r.ue(); ct = r.ue(); cb = r.ue(); }
  const subW = chroma === 3 ? 1 : 2;
  const subH = chroma === 1 ? 2 : 1;
  const cropX = chroma === 0 ? 1 : subW;
  const cropY = (chroma === 0 ? 1 : subH) * (2 - frameMbsOnly);
  const out = {
    codec: 'h264',
    profile: H264_PROFILES[profile] || ('profile ' + profile),
    level: level / 10,
    width: wMbs * 16 - cropX * (cl + cr),
    height: (2 - frameMbsOnly) * hMap * 16 - cropY * (ct + cb),
    interlaced: !frameMbsOnly,
    sar: null,
    frameRate: null
  };
  if (r.u(1)) {   // vui_parameters_present_flag
    if (r.u(1)) {
      const idc = r.u(8);
      if (idc === 255) out.sar = ratio(r.u(16), r.u(16));
      else if (H264_SAR[idc]) out.sar = H264_SAR[idc].slice();
    }
    if (r.u(1)) r.skip(1);
    if (r.u(1)) { r.skip(4); if (r.u(1)) r.skip(24); }
    if (r.u(1)) { r.ue(); r.ue(); }
    if (r.u(1)) {
      const units = r.u(32);
      const scale = r.u(32);
      if (units && scale) out.frameRate = ratio(scale, 2 * units);
    }
  }
  return out;
}

// AFD (ETSI TS 101 154 Annex B): 'DTG1', then 0 active_format_flag 000001,
// then (if the flag is set) 1111 active_format. d[i] is the byte after 'DTG1'.
function afdAt(d, i) {
  if (i >= d.length || !(d[i] & 0x40) || i + 1 >= d.length) return null;
  return d[i + 1] & 0x0f;
}

function isDtg1(d, i) { return i + 4 <= d.length && d[i] === 0x44 && d[i + 1] === 0x54 && d[i + 2] === 0x47 && d[i + 3] === 0x31; }

// SEI NAL (header byte excluded) -> { recoveryPoint, afd }. AFD comes in
// user_data_registered_itu_t_t35 (payload type 4): country 0xB5, provider
// 0x0031, 'DTG1'.
function parseSei(nal) {
  const out = { recoveryPoint: false, afd: null };
  let i = 0;
  while (i < nal.length - 1) {
    let type = 0;
    while (i < nal.length && nal[i] === 0xff) { type += 255; i++; }
    if (i >= nal.length) break;
    type += nal[i++];
    let size = 0;
    while (i < nal.length && nal[i] === 0xff) { size += 255; i++; }
    if (i >= nal.length) break;
    size += nal[i++];
    if (type === 6) out.recoveryPoint = true;
    else if (type === 4 && size >= 9 && nal[i] === 0xb5 && nal[i + 1] === 0x00 && nal[i + 2] === 0x31 && isDtg1(nal, i + 3)) {
      out.afd = afdAt(nal, i + 7);
    }
    i += size;
  }
  return out;
}

function seiHasRecoveryPoint(nal) { return parseSei(nal).recoveryPoint; }

// First slice header: slice_type (0 P, 1 B, 2 I, 3 SP, 4 SI; +5 for "all slices").
function sliceType(nal) {
  try {
    const r = new Bits(nal, 0, Math.min(nal.length, 16));
    r.ue();
    return r.ue() % 5;
  } catch (e) { return null; }
}

const MPEG2_FPS = [null, [24000, 1001], [24, 1], [25, 1], [30000, 1001], [30, 1], [50, 1], [60000, 1001], [60, 1]];
const MPEG2_DAR = [null, null, [4, 3], [16, 9], [221, 100]];
const MPEG2_PROFILES = { 1: 'High', 2: 'Spatially Scalable', 3: 'SNR Scalable', 4: 'Main', 5: 'Simple' };
const MPEG2_LEVELS = { 4: 'High', 6: 'High 1440', 8: 'Main', 10: 'Low' };

// '16:9', '4:3' or null for a display aspect ratio [n, d].
function nominalAspect(dar) {
  if (!dar) return null;
  const r = dar[0] / dar[1];
  const c = [['4:3', 4 / 3], ['16:9', 16 / 9], ['2.21:1', 2.21]];
  let best = null;
  for (let i = 0; i < c.length; i++) {
    const dev = Math.abs(r / c[i][1] - 1);
    if (dev < 0.06 && (!best || dev < best[1])) best = [c[i][0], dev];
  }
  return best ? best[0] : null;
}

// Completes sar/dar/aspect/fps of a format object (width/height known).
function finishFormat(f) {
  if (f.codec === 'mpeg2video') {
    if (f.aspectCode === 1) { f.sar = [1, 1]; f.dar = ratio(f.width, f.height); }
    else if (MPEG2_DAR[f.aspectCode]) {
      f.dar = MPEG2_DAR[f.aspectCode].slice();
      f.sar = ratio(f.dar[0] * f.height, f.dar[1] * f.width);
    } else { f.dar = null; f.sar = null; }
  } else {
    f.dar = f.sar ? ratio(f.width * f.sar[0], f.height * f.sar[1]) : null;
  }
  f.aspect = nominalAspect(f.dar);
  f.fps = f.frameRate ? Math.round(1000 * f.frameRate[0] / f.frameRate[1]) / 1000 : null;
  return f;
}

// Scans the start of one video PES. begin() at the PES start, push() payload
// bytes of the following packets until done; result() then says whether the
// access unit is a keyframe and carries the format if a header was in it.
class AuScanner {
  constructor(codec) {
    this.codec = codec;
    this.buf = Buffer.alloc(MAX_SCAN);
    this.len = 0;
    this.active = false;
    this.done = false;
    this.offset = -1;
    this.ctx = null;
  }

  begin(offset, ctx) {
    this.len = 0;
    this.active = true;
    this.done = false;
    this.offset = offset;
    this.ctx = ctx;
  }

  push(b, s, e) {
    if (!this.active || this.done) return;
    const n = Math.min(e - s, MAX_SCAN - this.len);
    if (n > 0) { b.copy(this.buf, this.len, s, s + n); this.len += n; }
    if (this.len >= MAX_SCAN) this.done = true;
    else this.done = this._complete();
  }

  // Enough bytes to decide: H.264 up to the first slice header, MPEG-2 up to
  // the first slice (the picture's user data with the AFD comes before it).
  _complete() {
    const b = this.buf;
    const n = this.len;
    if (this.codec === 'h264') {
      for (let i = 0; i + 3 < n; i++) {
        if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) {
          const t = b[i + 3] & 0x1f;
          if ((t === 1 || t === 5) && i + 12 <= n) return true;
          i += 2;
        }
      }
      return false;
    }
    let pic = -1;
    for (let i = 0; i + 3 < n; i++) {
      if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) {
        const c = b[i + 3];
        if (c === 0x00 && pic < 0) pic = i;
        else if (pic >= 0 && c >= 0x01 && c <= 0xaf) return true;   // first slice: user data (AFD) is before it
        i += 2;
      }
    }
    return pic >= 0 && n - pic >= 512;
  }

  // -> { keyframe, by, format (or null), offset, ctx }
  result() {
    this.active = false;
    const out = this.codec === 'h264' ? this._h264() : this._mpeg2();
    out.offset = this.offset;
    out.ctx = this.ctx;
    return out;
  }

  _nals() {
    const b = this.buf;
    const n = this.len;
    const starts = [];
    for (let i = 0; i + 3 < n; i++) {
      if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) { starts.push(i + 3); i += 2; }
    }
    const nals = [];
    for (let k = 0; k < starts.length; k++) {
      let end = k + 1 < starts.length ? starts[k + 1] - 3 : n;
      while (end > starts[k] && b[end - 1] === 0) end -= 1;   // trailing zero bytes of a 4-byte start code
      nals.push({ s: starts[k], e: end, complete: k + 1 < starts.length });
    }
    return nals;
  }

  _h264() {
    const b = this.buf;
    const nals = this._nals();
    let sps = null, idr = false, rp = false, slice = null, afd = null;
    for (let k = 0; k < nals.length; k++) {
      const x = nals[k];
      const t = b[x.s] & 0x1f;
      if (t === 7 && x.complete) {
        try { sps = parseSps(rbsp(b, x.s + 1, x.e)); } catch (e) { sps = null; }
      } else if (t === 6 && x.complete) {
        const sei = parseSei(rbsp(b, x.s + 1, x.e));
        if (sei.recoveryPoint) rp = true;
        if (sei.afd !== null) afd = sei.afd;
      } else if (t === 5 || t === 1) {
        if (t === 5) idr = true;
        slice = sliceType(rbsp(b, x.s + 1, Math.min(x.e, x.s + 24)));
        break;
      }
    }
    let by = null;
    if (sps && idr) by = 'idr';
    else if (sps && rp) by = 'recovery point';
    else if (sps && (slice === 2 || slice === 4)) by = 'i slice';
    if (sps) sps.afd = afd;
    return { keyframe: !!by, by: by, format: sps ? finishFormat(sps) : null };
  }

  _mpeg2() {
    const b = this.buf;
    const n = this.len;
    let f = null;
    let picType = null;
    for (let i = 0; i + 3 < n; i++) {
      if (!(b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1)) continue;
      const c = b[i + 3];
      const p = i + 4;
      if (c === 0xb3 && p + 8 <= n) {
        f = {
          codec: 'mpeg2video', profile: null, level: null,
          width: (b[p] << 4) | (b[p + 1] >> 4),
          height: ((b[p + 1] & 0x0f) << 8) | b[p + 2],
          aspectCode: b[p + 3] >> 4,
          frameRate: MPEG2_FPS[b[p + 3] & 0x0f] ? MPEG2_FPS[b[p + 3] & 0x0f].slice() : null,
          interlaced: null, sar: null, afd: null
        };
      } else if (c === 0xb5 && p + 6 <= n && (b[p] >> 4) === 1 && f) {
        const pl = ((b[p] & 0x0f) << 4) | (b[p + 1] >> 4);
        if (!(pl & 0x80)) { f.profile = MPEG2_PROFILES[(pl >> 4) & 7] || null; f.level = MPEG2_LEVELS[pl & 15] || null; }
        f.interlaced = !((b[p + 1] >> 3) & 1);
        f.width |= ((b[p + 1] & 1) << 1 | (b[p + 2] >> 7)) << 12;
        f.height |= ((b[p + 2] >> 5) & 3) << 12;
        const extN = (b[p + 5] >> 5) & 3;
        const extD = b[p + 5] & 0x1f;
        if (f.frameRate && (extN || extD)) f.frameRate = ratio(f.frameRate[0] * (extN + 1), f.frameRate[1] * (extD + 1));
      } else if (c === 0x00 && p + 2 <= n && picType === null) {
        picType = (b[p + 1] >> 3) & 7;
      } else if (c === 0xb2 && picType !== null && f && isDtg1(b, p) && p + 6 <= n) {
        f.afd = afdAt(b, p + 4);
      } else if (c >= 0x01 && c <= 0xaf) {
        break;   // first slice
      }
    }
    const key = !!f && picType === 1;
    return { keyframe: key, by: key ? 'sequence header + I picture' : null, format: f ? finishFormat(f) : null };
  }
}

module.exports = { AuScanner, parseSps, parseSei, seiHasRecoveryPoint, sliceType, rbsp, nominalAspect, finishFormat, Bits };
