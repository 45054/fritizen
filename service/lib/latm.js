// SPDX-License-Identifier: GPL-3.0-or-later
//
// AAC in LATM/LOAS (stream type 0x11, ISO/IEC 14496-3 section 1.7) rewrapped
// as ADTS (stream type 0x0F, ISO/IEC 13818-7 / 14496-3 1.A.2). DVB radio
// (Bayern 1 on this box: AAC-LC 48 kHz stereo, four LOAS frames per PES)
// carries LATM; the TV's player lists such a stream but plays no sound
// (a viewer listened on the TV: docs/measurements.md §5.1), and Samsung's media specification for 2022
// TVs names AAC and HE-AAC for the TS container but neither LATM nor LOAS.
//
// Supported: AudioSyncStream (LOAS sync 0x2B7) with AudioMuxElement(1),
// audioMuxVersion 0 or 1 (audioMuxVersionA 0), one program, one layer,
// allStreamsSameTimeFraming, frameLengthType 0, any numSubFrames, otherData
// skipped. AudioSpecificConfig: AAC Main/LC/SSR/LTP cores (object types 1-4),
// with explicit SBR/PS signalling (types 5, 29) mapped to the core as ADTS
// requires (HE-AAC is then signalled implicitly, as in every ADTS stream).
// Anything else (a program config element, other object types, several
// layers) is reported as unsupported and the caller passes the stream on
// unchanged.
'use strict';

const SF = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
const GA_TYPES = [1, 2, 3, 4, 6, 7, 17, 19, 20, 21, 22, 23];
const ER_TYPES = [17, 19, 20, 21, 22, 23, 24, 25, 26, 27, 39];

class BitReader {
  constructor(b, start, end) { this.b = b; this.pos = start * 8; this.end = end * 8; }
  left() { return this.end - this.pos; }
  u(n) {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const p = this.pos++;
      v = v * 2 + (p < this.end ? (this.b[p >> 3] >> (7 - (p & 7))) & 1 : 0);
    }
    return v;
  }
  skip(n) { this.pos += n; }
}

function latmValue(br) {
  const n = br.u(2);
  let v = 0;
  for (let i = 0; i <= n; i++) v = v * 256 + br.u(8);
  return v;
}

function getAot(br) {
  const a = br.u(5);
  return a === 31 ? 32 + br.u(6) : a;
}

function getSf(br) {
  const i = br.u(4);
  if (i !== 15) return { index: i, rate: SF[i] || 0 };
  const f = br.u(24);
  return { index: SF.indexOf(f), rate: f };
}

// AudioSpecificConfig without the sync extension (as FFmpeg reads it for
// audioMuxVersion 0, where its length is unknown). -> fields or { error }.
function parseAsc(br) {
  let aot = getAot(br);
  const sf = getSf(br);
  const channels = br.u(4);
  let sbr = false;
  let ps = false;
  let ext = null;
  if (aot === 5 || aot === 29) {
    sbr = true;
    ps = aot === 29;
    ext = getSf(br);
    aot = getAot(br);
    if (aot === 22) br.u(4);
  }
  if (GA_TYPES.indexOf(aot) < 0) return { error: 'audio object type ' + aot + ' (no ADTS profile)' };
  br.u(1);                         // frameLengthFlag
  if (br.u(1)) br.u(14);           // dependsOnCoreCoder, coreCoderDelay
  const extFlag = br.u(1);
  if (channels === 0) return { error: 'channel configuration 0 (program config element)' };
  if (aot === 6 || aot === 20) br.u(3);
  if (extFlag) {
    if (aot === 22) { br.u(5); br.u(11); }
    if (aot === 17 || aot === 19 || aot === 20 || aot === 23) br.u(3);
    br.u(1);                       // extensionFlag3
  }
  if (ER_TYPES.indexOf(aot) >= 0) br.u(2);
  if (aot < 1 || aot > 4) return { error: 'audio object type ' + aot + ' (ADTS carries types 1-4 only)' };
  if (sf.index < 0 || sf.index > 12) return { error: 'sampling frequency ' + sf.rate + ' has no ADTS index' };
  if (channels > 7) return { error: 'channel configuration ' + channels };
  return { aot: aot, sfIndex: sf.index, rate: sf.rate, channels: channels, sbr: sbr, ps: ps, extRate: ext ? ext.rate : null };
}

// StreamMuxConfig. -> { asc, numSub, otherBits, version } or { error }.
function parseSmc(br) {
  const v = br.u(1);
  const vA = v ? br.u(1) : 0;
  if (vA) return { error: 'audioMuxVersionA 1' };
  if (v) latmValue(br);            // taraBufferFullness
  const sameTime = br.u(1);
  const numSub = br.u(6);
  const numProg = br.u(4);
  if (numProg !== 0) return { error: (numProg + 1) + ' programs in one LATM stream' };
  const numLayer = br.u(3);
  if (numLayer !== 0) return { error: (numLayer + 1) + ' layers in one LATM stream' };
  let asc;
  if (!v) {
    asc = parseAsc(br);
  } else {
    const len = latmValue(br);
    const st = br.pos;
    asc = parseAsc(br);
    const used = br.pos - st;
    if (!asc.error && used > len) return { error: 'AudioSpecificConfig longer than ascLen' };
    if (!asc.error) br.skip(len - used);
  }
  if (asc.error) return asc;
  const flt = br.u(3);
  if (flt !== 0) return { error: 'frameLengthType ' + flt };
  br.u(8);                         // latmBufferFullness
  let otherBits = 0;
  if (br.u(1)) {
    if (v) otherBits = latmValue(br);
    else {
      let esc;
      do { esc = br.u(1); otherBits = otherBits * 256 + br.u(8); } while (esc);
    }
  }
  if (br.u(1)) br.u(8);            // crcCheckSum
  if (!sameTime) return { error: 'allStreamsSameTimeFraming 0' };
  if (br.left() < 0) return { error: 'StreamMuxConfig truncated' };
  return { asc: asc, numSub: numSub, otherBits: otherBits, version: v };
}

// The 7-byte ADTS header (no CRC). id: 0 MPEG-4, 1 MPEG-2.
function adtsHeader(asc, id, frameLen) {
  const h = Buffer.allocUnsafe(7);
  const len = frameLen + 7;
  h[0] = 0xff;
  h[1] = 0xf1 | (id ? 0x08 : 0);
  h[2] = ((asc.aot - 1) << 6) | (asc.sfIndex << 2) | (asc.channels >> 2);
  h[3] = ((asc.channels & 3) << 6) | ((len >> 11) & 3);
  h[4] = (len >> 3) & 0xff;
  h[5] = ((len & 7) << 5) | 0x1f;
  h[6] = 0xfc;
  return h;
}

// n bytes from bit position pos of b into out at o (pos need not be aligned).
function copyBits(b, pos, n, out, o) {
  const byte = pos >> 3;
  const s = pos & 7;
  if (s === 0) { b.copy(out, o, byte, byte + n); return; }
  for (let i = 0; i < n; i++) out[o + i] = ((b[byte + i] << s) | (b[byte + i + 1] >> (8 - s))) & 0xff;
}

const GIVE_UP_PES = 4;

class LatmToAdts {
  // opts: { id: 0 | 1 (ADTS ID bit: MPEG-4 or MPEG-2) }
  constructor(opts) {
    this.id = opts && opts.id ? 1 : 0;
    this.cfg = null;
    this.error = null;        // unsupported configuration: the stream cannot be rewrapped
    this.carry = null;        // an incomplete LOAS frame at the end of the last PES
    this.frames = 0;
    this.pes = 0;
    this.noConfig = 0;
    this.resyncs = 0;
    this.bad = 0;
    this.configs = 0;
    this.elements = 0;
    this.tap = null;          // a RadioText (radiotext.js) that also gets every AAC frame
  }

  // One AudioMuxElement b[s, e): ADTS frames pushed to out. -> false on an
  // unsupported configuration.
  _element(b, s, e, out) {
    const br = new BitReader(b, s, e);
    if (!br.u(1)) {
      const c = parseSmc(br);
      if (c.error) { this.error = c.error; return false; }
      if (!this.cfg) this.configs += 1;
      this.cfg = c;
    }
    if (!this.cfg) { this.noConfig += 1; return true; }
    for (let i = 0; i <= this.cfg.numSub; i++) {
      let len = 0;
      let tmp;
      do { tmp = br.u(8); len += tmp; } while (tmp === 255 && br.left() > 0);
      if (len === 0 || br.left() < len * 8 || len + 7 > 8191) { this.bad += 1; return true; }
      const f = Buffer.allocUnsafe(len + 7);
      adtsHeader(this.cfg.asc, this.id, len).copy(f, 0);
      copyBits(b, br.pos, len, f, 7);
      br.skip(len * 8);
      out.push(f);
      if (this.tap) this.tap.aac(f, 7, f.length, this.cfg.asc.rate);
      this.frames += 1;
    }
    return true;
  }

  // The payload of one complete PES. -> { data: Buffer of ADTS frames,
  // carried: whether the first frame began in the previous PES } or null when
  // the stream turned out to be unsupported (this.error says why).
  convert(payload) {
    this.pes += 1;
    let b = payload;
    const carried = !!(this.carry && this.carry.length);
    if (carried) b = Buffer.concat([this.carry, payload]);
    this.carry = null;
    const out = [];
    let i = 0;
    const n = b.length;
    while (i + 3 <= n) {
      if (b[i] !== 0x56 || (b[i + 1] & 0xe0) !== 0xe0) {
        // lost sync: look for the next LOAS sync word
        let j = i + 1;
        while (j + 3 <= n && !(b[j] === 0x56 && (b[j + 1] & 0xe0) === 0xe0)) j++;
        this.resyncs += 1;
        i = j;
        continue;
      }
      const len = ((b[i + 1] & 0x1f) << 8) | b[i + 2];
      if (i + 3 + len > n) break;
      this.elements += 1;
      if (!this._element(b, i + 3, i + 3 + len, out)) return null;
      i += 3 + len;
    }
    if (i < n) this.carry = Buffer.from(b.subarray(i));
    if (this.carry && this.carry.length > 8192) { this.carry = null; this.bad += 1; }
    // Not LATM/LOAS as expected (no sync word, or no configuration in the
    // stream): give up after some PES, the caller passes the stream on.
    if (!this.frames && this.pes >= GIVE_UP_PES) {
      this.error = !this.elements ? 'no LOAS sync word in ' + this.pes + ' PES' : !this.cfg ? 'no StreamMuxConfig in ' + this.pes + ' PES' : 'no frames in ' + this.pes + ' PES';
      return null;
    }
    return { data: out.length === 1 ? out[0] : Buffer.concat(out), carried: carried && out.length > 0 };
  }

  // Duration of one AAC frame in 90 kHz ticks (1024 samples of the core rate).
  frameTicks() { return this.cfg ? Math.round(1024 * 90000 / this.cfg.asc.rate) : 0; }

  // Forget a partial frame (input loss).
  drop() { this.carry = null; }

  info() {
    const a = this.cfg ? this.cfg.asc : null;
    return {
      to: 'adts', id: this.id ? 'mpeg2' : 'mpeg4', error: this.error, pes: this.pes, frames: this.frames,
      noConfig: this.noConfig, resyncs: this.resyncs, bad: this.bad,
      config: a ? { profile: ['main', 'lc', 'ssr', 'ltp'][a.aot - 1], rate: a.rate, channels: a.channels, sbr: a.sbr, ps: a.ps, extRate: a.extRate } : null
    };
  }
}

module.exports = { LatmToAdts, parseSmc, parseAsc, adtsHeader, BitReader, SF };
