// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tables and packets the service writes itself into the AV stream (instead of
// passing the box's): a PAT that names only the tuned programme, a PMT with
// changed stream types (LATM rewrapped as ADTS) or only the streams that are
// passed, PES packets of rewrapped audio, and PCR-only packets. ISO/IEC
// 13818-1 sections 2.4.3 (packets), 2.4.4 (PSI), 2.4.3.6 (PES).
'use strict';

const { crc32 } = require('./ts.js');

// PAT with one programme. -> section Buffer (with CRC).
function patSection(tsid, version, program, pmtPid) {
  const s = Buffer.alloc(16);
  s[0] = 0x00;
  s[1] = 0xb0;                       // section_syntax_indicator, '0', reserved
  s[2] = 13;                         // section_length: 5 + 4 + 4
  s[3] = (tsid >> 8) & 0xff; s[4] = tsid & 0xff;
  s[5] = 0xc1 | ((version & 0x1f) << 1);
  s[6] = 0; s[7] = 0;
  s[8] = (program >> 8) & 0xff; s[9] = program & 0xff;
  s[10] = 0xe0 | ((pmtPid >> 8) & 0x1f); s[11] = pmtPid & 0xff;
  s.writeUInt32BE(crc32(s, 0, 12), 12);
  return s;
}

// The box's PMT section with each elementary stream passed through
// edit(pid, type) -> new stream type, or -1 to leave the stream out.
// version: the version to write (the box's, or one more when our edit of the
// same box PMT changed). -> section Buffer (with CRC).
function editPmt(sec, edit, version) {
  const end = sec.length - 4;
  const pinfo = ((sec[10] & 0x0f) << 8) | sec[11];
  const parts = [Buffer.from(sec.subarray(0, 12 + pinfo))];
  let y = 12 + pinfo;
  while (y + 5 <= end) {
    const type = sec[y];
    const pid = ((sec[y + 1] & 0x1f) << 8) | sec[y + 2];
    const esl = ((sec[y + 3] & 0x0f) << 8) | sec[y + 4];
    const nt = edit(pid, type);
    if (nt >= 0) {
      const e = Buffer.from(sec.subarray(y, Math.min(y + 5 + esl, end)));
      e[0] = nt;
      parts.push(e);
    }
    y += 5 + esl;
  }
  const body = Buffer.concat(parts);
  const out = Buffer.alloc(body.length + 4);
  body.copy(out, 0);
  const len = out.length - 3;
  out[1] = (out[1] & 0xf0) | ((len >> 8) & 0x0f);
  out[2] = len & 0xff;
  out[5] = (out[5] & 0xc1) | ((version & 0x1f) << 1);
  out.writeUInt32BE(crc32(out, 0, out.length - 4), out.length - 4);
  return out;
}

// A PSI section as TS packets (pointer field 0, 0xFF stuffing). The
// continuity counters are set by the caller (setCc).
function sectionPackets(pid, sec) {
  const out = [];
  let i = 0;
  let first = true;
  while (i < sec.length || first) {
    const p = Buffer.alloc(188, 0xff);
    p[0] = 0x47;
    p[1] = (first ? 0x40 : 0) | ((pid >> 8) & 0x1f);
    p[2] = pid & 0xff;
    p[3] = 0x10;
    let o = 4;
    if (first) { p[4] = 0; o = 5; }
    const n = Math.min(188 - o, sec.length - i);
    sec.copy(p, o, i, i + n);
    i += n;
    first = false;
    out.push(p);
  }
  return out;
}

function setCc(p, cc) { p[3] = (p[3] & 0xf0) | (cc & 0x0f); }

// PES header with PTS (5 bytes as in the source, or null for none).
function pesHeader(streamId, ptsBytes, payloadLen) {
  const hl = ptsBytes ? 5 : 0;
  const h = Buffer.alloc(9 + hl);
  h[0] = 0; h[1] = 0; h[2] = 1; h[3] = streamId;
  const plen = 3 + hl + payloadLen;
  h[4] = plen > 0xffff ? 0 : (plen >> 8) & 0xff;
  h[5] = plen > 0xffff ? 0 : plen & 0xff;
  h[6] = 0x84;                       // '10', data_alignment_indicator
  h[7] = ptsBytes ? 0x80 : 0;
  h[8] = hl;
  if (ptsBytes) {
    ptsBytes.copy(h, 9, 0, 5);
    h[9] = (h[9] & 0x0f) | 0x20 | 0x01;   // '0010' PTS only, marker bit
  }
  return h;
}

// The 5 PTS bytes for a 33-bit value.
function ptsBytes(pts) {
  const b = Buffer.alloc(5);
  const hi = Math.floor(pts / 1073741824) & 7;     // bits 32..30
  const lo = pts % 1073741824;
  b[0] = 0x21 | (hi << 1);
  b[1] = (lo >> 22) & 0xff;
  b[2] = (((lo >> 15) & 0x7f) << 1) | 1;
  b[3] = (lo >> 7) & 0xff;
  b[4] = ((lo & 0x7f) << 1) | 1;
  return b;
}

// A whole PES (header + payload) as TS packets on pid, continuity counters
// from cc (the next value); the last packet is filled by adaptation-field
// stuffing. -> { buf: Buffer of n * 188 bytes, cc: the next counter }
function pesPackets(pid, pes, cc) {
  const n = Math.max(1, Math.ceil(pes.length / 184));
  const buf = Buffer.alloc(n * 188, 0xff);
  let i = 0;
  for (let k = 0; k < n; k++) {
    const o = k * 188;
    const left = pes.length - i;
    buf[o] = 0x47;
    buf[o + 1] = (k === 0 ? 0x40 : 0) | ((pid >> 8) & 0x1f);
    buf[o + 2] = pid & 0xff;
    if (left >= 184) {
      buf[o + 3] = 0x10 | (cc & 0x0f);
      pes.copy(buf, o + 4, i, i + 184);
      i += 184;
    } else {
      const af = 183 - left;           // adaptation_field_length
      buf[o + 3] = 0x30 | (cc & 0x0f);
      buf[o + 4] = af;
      if (af > 0) buf[o + 5] = 0x00;   // no flags, then stuffing 0xFF
      pes.copy(buf, o + 5 + af, i, i + left);
      i += left;
    }
    cc = (cc + 1) & 0x0f;
  }
  return { buf: buf, cc: cc };
}

// A packet with only an adaptation field carrying the PCR of the source
// packet b[o..] (6 bytes after the flags); the continuity counter is not
// incremented for packets without payload (13818-1 2.4.3.3).
function pcrPacket(pid, b, o, cc) {
  const p = Buffer.alloc(188, 0xff);
  p[0] = 0x47;
  p[1] = (pid >> 8) & 0x1f;
  p[2] = pid & 0xff;
  p[3] = 0x20 | (cc & 0x0f);
  p[4] = 183;
  p[5] = 0x10 | (b[o + 5] & 0x80);   // PCR flag, the source's discontinuity indicator
  b.copy(p, 6, o + 6, o + 12);
  return p;
}

module.exports = { patSection, editPmt, sectionPackets, setCc, pesHeader, ptsBytes, pesPackets, pcrPacket };
