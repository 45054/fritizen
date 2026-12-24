// SPDX-License-Identifier: GPL-3.0-or-later
//
// Transport stream tables: section assembly with CRC check, PAT and PMT, and
// the stream facts the page needs from the PMT (kind, codec, language, audio
// type, teletext pages, subtitle entries). ISO/IEC 13818-1 and ETSI EN 300 468.
'use strict';

const TS = 188;

// MPEG-2 CRC-32 (polynomial 0x04C11DB7, no reflection, init 0xFFFFFFFF).
const CRC_TABLE = (function () {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 24;
    for (let k = 0; k < 8; k++) c = (c & 0x80000000) ? ((c << 1) ^ 0x04c11db7) : (c << 1);
    t[i] = c;
  }
  return t;
}());

function crc32(b, start, end) {
  let c = -1;
  for (let i = start; i < end; i++) c = (c << 8) ^ CRC_TABLE[((c >>> 24) ^ b[i]) & 0xff];
  return c >>> 0;
}

// Collects the sections of one PID. onSection(section, rawPackets) gets a
// view of the section (valid during the call) and an array of copies of the
// TS packets since the last payload_unit_start (the caller may keep it),
// which the output injects in front of a late reader's start (PAT and PMT
// before the keyframe).
class SectionAssembler {
  constructor(onSection) {
    this.onSection = onSection;
    this.buf = Buffer.alloc(4096 + TS);
    this.len = 0;
    this.active = false;
    this.raw = [];
    this.crcErrors = 0;
  }

  push(b, o) {
    const afc = (b[o + 3] >> 4) & 3;
    if (!(afc & 1)) return;
    let p = o + 4;
    if (afc & 2) p += 1 + b[o + 4];
    const end = o + TS;
    if (p >= end) return;
    const raw = Buffer.allocUnsafe(TS);
    b.copy(raw, 0, o, end);
    if (b[o + 1] & 0x40) {
      const ptr = b[p];
      p += 1;
      if (this.active && this.len > 0 && ptr > 0 && p + ptr <= end) {
        this._append(b, p, p + ptr);
        this.raw.push(raw);
        this._emit();
      }
      p += ptr;
      this.len = 0;
      this.active = true;
      this.raw = [raw];
      if (p >= end) return;
    } else {
      if (!this.active) return;
      this.raw.push(raw);
      if (this.raw.length > 24) { this.active = false; this.len = 0; this.raw = []; return; }
    }
    this._append(b, p, end);
    this._emit();
  }

  _append(b, s, e) {
    const n = e - s;
    if (this.len + n > this.buf.length) { this.active = false; this.len = 0; return; }
    b.copy(this.buf, this.len, s, e);
    this.len += n;
  }

  _emit() {
    for (;;) {
      if (this.len < 3) return;
      if (this.buf[0] === 0xff) { this.len = 0; this.active = false; return; }   // stuffing
      const secLen = 3 + (((this.buf[1] & 0x0f) << 8) | this.buf[2]);
      if (this.len < secLen) return;
      if (secLen < 12 || crc32(this.buf, 0, secLen) !== 0) {
        this.crcErrors += 1;
      } else {
        // raw: a new array (the caller keeps it; later packets must not change it)
        try { this.onSection(this.buf.subarray(0, secLen), this.raw.slice()); } catch (e) { /* a bad section must not stop the stream */ }
      }
      this.buf.copy(this.buf, 0, secLen, this.len);
      this.len -= secLen;
    }
  }
}

function parsePat(s) {
  if (s[0] !== 0x00) return null;
  const end = s.length - 4;
  const out = { tsid: (s[3] << 8) | s[4], version: (s[5] >> 1) & 0x1f, current: !!(s[5] & 1), programs: [] };
  for (let x = 8; x + 4 <= end; x += 4) {
    const program = (s[x] << 8) | s[x + 1];
    const pid = ((s[x + 2] & 0x1f) << 8) | s[x + 3];
    if (program !== 0) out.programs.push({ program: program, pid: pid });
  }
  return out;
}

function descriptors(s, start, end) {
  const out = [];
  let y = start;
  while (y + 2 <= end) {
    const tag = s[y];
    const len = s[y + 1];
    if (y + 2 + len > end) break;
    out.push({ tag: tag, d: s.subarray(y + 2, y + 2 + len) });
    y += 2 + len;
  }
  return out;
}

function lang3(d, off) {
  if (off + 3 > d.length) return '';
  const s = String.fromCharCode(d[off], d[off + 1], d[off + 2]);
  return /^[A-Za-z]{3}$/.test(s) ? s.toLowerCase() : '';
}

const AUDIO_TYPES = ['undefined', 'clean effects', 'hearing impaired', 'visual impaired'];
// supplementary_audio_descriptor editorial_classification (EN 300 468 Annex J)
const EDITORIAL = ['main', 'audio description', 'clean audio', 'spoken subtitles'];
const TELETEXT_TYPES = { 1: 'initial', 2: 'subtitle', 3: 'info', 4: 'schedule', 5: 'subtitle hearing impaired' };

const STREAM_TYPES = {
  0x01: ['video', 'mpeg1video'], 0x02: ['video', 'mpeg2video'], 0x10: ['video', 'mpeg4'],
  0x1b: ['video', 'h264'], 0x24: ['video', 'hevc'],
  0x03: ['audio', 'mp2'], 0x04: ['audio', 'mp2'], 0x0f: ['audio', 'aac'], 0x11: ['audio', 'aac_latm'],
  0x81: ['audio', 'ac3'], 0x87: ['audio', 'eac3']
};

// One elementary stream of the PMT, described for the page.
function describeStream(index, type, pid, descs) {
  const st = {
    index: index, pid: pid, type: type, kind: 'data', codec: null, lang: '', audioType: null,
    componentTag: null, ca: false
  };
  const known = STREAM_TYPES[type];
  if (known) { st.kind = known[0]; st.codec = known[1]; }
  for (let i = 0; i < descs.length; i++) {
    const t = descs[i].tag;
    const d = descs[i].d;
    if (t === 0x0a && d.length >= 4) {
      if (!st.lang) st.lang = lang3(d, 0);
      st.audioType = AUDIO_TYPES[d[3]] || ('type ' + d[3]);
    } else if (t === 0x52 && d.length >= 1) {
      st.componentTag = d[0];
    } else if (t === 0x09) {
      st.ca = true;
    } else if (t === 0x6b && d.length >= 1) {
      st.ancillary = d[0];         // ancillary data in the audio (EN 300 468 6.2.2); bit 0x40: RDS via UECP
    } else if (type === 0x06 && t === 0x6a) {
      st.kind = 'audio'; st.codec = 'ac3';
    } else if (type === 0x06 && t === 0x7a) {
      st.kind = 'audio'; st.codec = 'eac3';
    } else if (type === 0x06 && t === 0x7c) {
      st.kind = 'audio'; st.codec = 'aac';
    } else if (type === 0x06 && t === 0x7b) {
      st.kind = 'audio'; st.codec = 'dts';
    } else if (type === 0x06 && t === 0x59) {
      st.kind = 'subtitle'; st.codec = 'dvb_subtitle';
      st.subtitles = [];
      for (let k = 0; k + 8 <= d.length; k += 8) {
        st.subtitles.push({ lang: lang3(d, k), subtitlingType: d[k + 3], hardOfHearing: d[k + 3] >= 0x20 && d[k + 3] <= 0x26,
          compositionPage: (d[k + 4] << 8) | d[k + 5], ancillaryPage: (d[k + 6] << 8) | d[k + 7] });
      }
      if (!st.lang && st.subtitles.length) st.lang = st.subtitles[0].lang;
    } else if (type === 0x06 && (t === 0x56 || t === 0x46)) {
      st.kind = 'teletext'; st.codec = t === 0x56 ? 'dvb_teletext' : 'vbi_teletext';
      st.pages = [];
      for (let k = 0; k + 5 <= d.length; k += 5) {
        const mag = d[k + 3] & 7;
        const page = d[k + 4];
        st.pages.push({ lang: lang3(d, k), type: TELETEXT_TYPES[d[k + 3] >> 3] || ('type ' + (d[k + 3] >> 3)),
          page: (mag === 0 ? 8 : mag) * 100 + (page >> 4) * 10 + (page & 15) });
      }
      if (!st.lang && st.pages.length) st.lang = st.pages[0].lang;
    } else if (type === 0x06 && t === 0x05 && d.length >= 4) {
      const reg = String.fromCharCode(d[0], d[1], d[2], d[3]);
      if (reg === 'AC-3') { st.kind = 'audio'; st.codec = 'ac3'; }
      else if (reg === 'EAC3') { st.kind = 'audio'; st.codec = 'eac3'; }
    } else if (t === 0x7f && d.length >= 2 && d[0] === 0x06) {
      // supplementary_audio_descriptor
      st.editorial = EDITORIAL[(d[1] >> 2) & 0x1f] || ('class ' + ((d[1] >> 2) & 0x1f));
      if ((d[1] & 1) && d.length >= 5) st.lang = lang3(d, 2) || st.lang;
    }
  }
  if (st.kind === 'data' && type === 0x06) st.codec = 'private';
  return st;
}

function parsePmt(s) {
  if (s[0] !== 0x02 || s.length < 16) return null;
  // a table that is not in force yet (current_next_indicator 0) announces the next one
  if (!(s[5] & 1)) return null;
  const end = s.length - 4;
  const pinfo = ((s[10] & 0x0f) << 8) | s[11];
  const progDescs = descriptors(s, 12, Math.min(12 + pinfo, end));
  const out = {
    program: (s[3] << 8) | s[4],
    version: (s[5] >> 1) & 0x1f,
    pcrPid: ((s[8] & 0x1f) << 8) | s[9],
    ca: progDescs.some(function (x) { return x.tag === 0x09; }),
    streams: []
  };
  let y = 12 + pinfo;
  let index = 0;
  while (y + 5 <= end) {
    const type = s[y];
    const pid = ((s[y + 1] & 0x1f) << 8) | s[y + 2];
    const esl = ((s[y + 3] & 0x0f) << 8) | s[y + 4];
    const descs = descriptors(s, y + 5, Math.min(y + 5 + esl, end));
    out.streams.push(describeStream(index, type, pid, descs));
    index += 1;
    y += 5 + esl;
  }
  return out;
}

module.exports = { TS, crc32, SectionAssembler, parsePat, parsePmt, describeStream };
