// SPDX-License-Identifier: GPL-3.0-or-later
//
// Radio text: the RDS data in the audio of a radio channel (docs/fritzbox.md
// §8, "Radio text"). The pipeline makes one RadioText for a channel without
// video whose audio announces RDS, and hands it the audio frames:
//
//   AAC frames (aac), or MPEG Layer II bytes (mp2)
//     -> RDS bytes -> Uecp: frames with their CRC -> Messages: text, title, artist, station
//
// UECP (RDS Forum SPB 490, IEC 62106-10) is the protocol between a studio and
// its RDS encoders; a frame runs over several audio frames. Everything stays
// inside: a bad frame is counted and dropped, an exception counted, and what
// is collected has a fixed size. PC decoder: dev/streams/rds.py.
'use strict';

const { readData, mayHaveData } = require('./aacdata.js');
const { mono } = require('./util.js');

// RDS character set (IEC 62106-4 table 4), 0x80-0xFF; 0xFF is not assigned.
const HIGH = 'áàéèíìóòúùÑÇŞß¡Ĳ' + 'âäêëîïôöûüñçşğıĳ' + 'ªα©‰Ğěňőπ€£$←↑→↓' + 'º¹²³±İńűµ¿÷°¼½¾§' +
  'ÁÀÉÈÍÌÓÒÚÙŘČŠŽĐĿ' + 'ÂÄÊËÎÏÔÖÛÜřčšžđŀ' + 'ÃÅÆŒŷÝÕØÞŊŔĆŚŹŦð' + 'ãåæœŵýõøþŋŕćśźŧ';
// where 0x20-0x7E is not ASCII; 0x0A is a preferred line break
const LOW = { 0x0a: ' ', 0x24: '¤', 0x5e: '―', 0x60: '‖', 0x7e: '¯' };

function rdsText(b) {
  let s = '';
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c >= 0x80) s += HIGH.charAt(c - 0x80);
    else if (LOW[c]) s += LOW[c];
    else if (c >= 0x20 && c < 0x7f) s += String.fromCharCode(c);
  }
  return s.replace(/ +/g, ' ').trim();
}

// CRC-16 of UECP: polynomial 0x1021, start 0xFFFF, inverted.
function crc16(b, start, end) {
  let c = 0xffff;
  for (let i = start; i < end; i++) {
    c ^= b[i] << 8;
    for (let k = 0; k < 8; k++) c = (c & 0x8000 ? (c << 1) ^ 0x1021 : c << 1) & 0xffff;
  }
  return c ^ 0xffff;
}

// ---------------------------------------------------------------- UECP frames

const MAX_FRAME = 4 + 255 + 2;   // address (2), sequence, length, message, CRC (2)

// A byte stream in pieces of any size -> onMessage(message) for every frame
// whose length and CRC are right. 0xFE starts a frame, 0xFF ends it, 0xFD n
// inside stands for the byte 0xFD + n.
class Uecp {
  constructor(onMessage) {
    this.onMessage = onMessage;
    this.buf = Buffer.alloc(MAX_FRAME);
    this.len = -1;               // -1: outside a frame
    this.stuffed = false;
    this.good = 0;
    this.bad = 0;                // cut off, too long, wrong length, stuffing or CRC
  }

  push(d) { for (let i = 0; i < d.length; i++) this._byte(d[i]); }

  _drop() { this.bad += 1; this.len = -1; }

  _byte(x) {
    if (x === 0xfe) {
      if (this.len >= 0) this.bad += 1;                    // the frame before never ended
      this.len = 0;
      this.stuffed = false;
      return;
    }
    if (this.len < 0) return;
    if (x === 0xff) { this._end(); return; }
    if (this.stuffed) {
      if (x > 2) { this._drop(); return; }
      this.stuffed = false;
      x += 0xfd;
    } else if (x === 0xfd) { this.stuffed = true; return; }
    if (this.len >= MAX_FRAME) { this._drop(); return; }
    this.buf[this.len] = x;
    this.len += 1;
  }

  _end() {
    const b = this.buf;
    const n = this.len;
    if (this.stuffed || n < 6 || n !== b[3] + 6 || crc16(b, 0, n - 2) !== ((b[n - 2] << 8) | b[n - 1])) { this._drop(); return; }
    this.len = -1;
    this.good += 1;
    this.onMessage(b.subarray(4, n - 2));                  // valid during the call
  }
}

// ---------------------------------------------------------------- messages

// Length of a message element by its code: fixed, or the position of the byte
// that counts what follows it.
const FIXED = { 0x01: 5, 0x02: 11, 0x03: 4, 0x04: 4, 0x05: 4, 0x06: 5, 0x07: 4, 0x0d: 9, 0x19: 2, 0x1a: 4,
  0x24: 7, 0x25: 7, 0x2e: 5, 0x3e: 11, 0x40: 8, 0x42: 8 };
const COUNT_AT = { 0x0a: 3, 0x13: 3, 0x14: 3, 0x30: 1, 0x46: 1 };
const PS = 0x02;
const RT = 0x0a;
const ODA_DATA = 0x46;
const RTPLUS_AID = 0x4bd7;
const RTPLUS_TITLE = 1;
const RTPLUS_ARTIST = 4;
const SECOND_MAX = 32;           // the longest part the second tag can mark (5 bits); the first has 64

// The end of the part of `raw` that a mark gives as [start, end). The second
// mark reaches 32 characters at most, so a longer title (the stations name the
// artist first) would lose its end: one that is as long as can be goes on to
// where the part ends, before the other mark or at a separator.
function partEnd(raw, tag, other, second) {
  let end = Math.min(raw.length, tag[1] + tag[2]);
  if (!second || tag[2] < SECOND_MAX || end >= raw.length) return end;
  const limit = other[1] >= end ? other[1] : raw.length;
  const rest = raw.toString('latin1', end, limit).replace(limit < raw.length ? /\s*([-:/|,;]|\b(von|by|mit))?\s*$/ : /\s+$/, '');
  const stop = rest.search(/\s+[-/|]\s|:\s|\s{2}/);
  end += stop >= 0 ? stop : rest.length;
  return end;
}

// What the messages add up to: the text, and the title and artist that
// RadioText Plus (IEC 62106-6 annex A) marks in it. The marks count for the
// text they came after: another text is shown as it is until its own marks
// come, and marks of an item that is not running are left out.
class Messages {
  constructor() {
    this.raw = null;             // the bytes of the text: RadioText Plus counts in them
    this.marks = null;           // { running, tags: [[type, start, length], …] }
    this.station = '';           // programme service name
    this.texts = 0;              // text messages received, repeated ones too
    this.now = { text: '', title: '', artist: '' };
    this.changes = 0;            // of `now`
  }

  // One UECP message: message elements in a row. One that is not known takes
  // the rest, its length being unknown.
  message(m) {
    let at = 0;
    while (at < m.length) {
      const c = m[at];
      const k = COUNT_AT[c];
      let n = m.length - at;
      if (k !== undefined) { if (at + k < m.length) n = k + 1 + m[at + k]; } else if (FIXED[c]) n = FIXED[c];
      if (n > m.length - at) return;                       // longer than the message
      this._element(m.subarray(at, at + n));
      at += n;
    }
  }

  _element(e) {
    // the third byte is the programme service number: 0 is the main one, others are other programmes
    if (e[0] === RT && e.length >= 4 && e[2] === 0) this._text(e);
    else if (e[0] === PS && e[2] === 0) this.station = rdsText(e.subarray(3));
    else if (e[0] === ODA_DATA && e.length === 10 && ((e[2] << 8) | e[3]) === RTPLUS_AID && !(e[4] & 0x40)) this._marks(e);
  }

  // code, data set, programme, length, flags, characters. Bits 5 and 6 of the
  // flags: 0 replaces the texts before, otherwise the encoder sends them in turn.
  _text(e) {
    const adds = e.length > 4 && (e[4] & 0x60) !== 0;
    let raw = e.subarray(5);
    const end = raw.indexOf(0x0d);
    if (end >= 0) raw = raw.subarray(0, end);
    if (!raw.length && adds) return;
    this.texts += 1;
    if (this.raw && raw.equals(this.raw)) return;
    this.raw = Buffer.from(raw);
    this.marks = null;
    this._update();
  }

  // code, length, application (2), flags, then 37 bits at the end of 5 bytes:
  // item toggle, item running, twice type (6), start (6), length - 1 (6; 5).
  _marks(e) {
    if ((e[4] & 3) === 3) this.marks = null;               // withdraws the earlier ones
    else {
      const hi = ((e[5] & 0x1f) << 16) | (e[6] << 8) | e[7];     // the first 21 of the 37 bits
      const lo = (e[8] << 8) | e[9];                             // the other 16
      this.marks = { running: ((hi >> 19) & 1) === 1, tags: [
        [(hi >> 13) & 63, (hi >> 7) & 63, ((hi >> 1) & 63) + 1],
        [((hi & 1) << 5) | (lo >> 11), (lo >> 5) & 63, (lo & 31) + 1]
      ] };
    }
    this._update();
  }

  _update() {
    const out = { text: this.raw ? rdsText(this.raw) : '', title: '', artist: '' };
    if (this.raw && this.marks && this.marks.running) {
      for (let i = 0; i < 2; i++) {
        const t = this.marks.tags[i];
        const s = t[0] === RTPLUS_TITLE || t[0] === RTPLUS_ARTIST ? rdsText(this.raw.subarray(t[1], partEnd(this.raw, t, this.marks.tags[1 - i], i === 1))) : '';
        if (t[0] === RTPLUS_TITLE) out.title = s;
        else if (t[0] === RTPLUS_ARTIST) out.artist = s;
      }
    }
    const o = this.now;
    if (out.text === o.text && out.title === o.title && out.artist === o.artist) return;
    this.now = out;
    this.changes += 1;
  }
}

// ---------------------------------------------------------------- audio frames

const MP2_KBIT = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384];
const MP2_HZ = [44100, 48000, 32000];
const MP2_MAX = 1729;            // 384 kbit/s at 32 kHz, padded

class RadioText {
  // codec: 'aac_latm' | 'mp2'; ancillary: the ancillary_data_identifier of the PMT
  constructor(codec, ancillary) {
    this.codec = codec;
    this.ancillary = ancillary;
    this.messages = new Messages();
    const m = this.messages;
    this.uecp = new Uecp(function (msg) { m.message(msg); });
    this.changedAt = 0;          // mono() at the last change of what is shown
    this.frames = 0;             // audio frames seen
    this.withData = 0;           // of them: with RDS bytes
    this.walked = 0;             // AAC frames read in full
    this.unread = 0;             // of them: not readable
    this.bytes = 0;              // RDS bytes
    this.errors = 0;             // exceptions (bugs)
    this.f = codec === 'mp2' ? Buffer.alloc(MP2_MAX) : null;   // the Layer II frame being collected
    this.have = 0;
    this.need = 0;               // its length; 0: its header is not complete
  }

  // One AAC frame b[start, end), without a header.
  aac(b, start, end, rate) {
    try {
      this.frames += 1;
      if (!mayHaveData(b, start, end)) return;
      this.walked += 1;
      let list;
      try { list = readData(b, start, end, rate); } catch (e) { this.unread += 1; return; }
      let any = false;
      for (let i = 0; i < list.length; i++) {
        if (!list[i].length || this._isMpeg4(list[i])) continue;
        any = true;
        this._data(list[i]);
      }
      if (any) this.withData += 1;
    } catch (e) { this.errors += 1; }
  }

  // MPEG-4 ancillary data (TS 101 154 C.5.2) starts with 0xBC. So may a piece
  // of a UECP frame: unless the PMT announces such data, only its empty form
  // counts as that.
  _isMpeg4(d) {
    return d[0] === 0xbc && ((this.ancillary & 0x20) !== 0 || (d.length === 3 && d[1] === 0xc0 && d[2] === 0));
  }

  // The next bytes b[start, end) of an MPEG Layer II stream, cut anywhere.
  mp2(b, start, end) {
    try {
      const f = this.f;
      let s = start;
      while (s < end) {
        if (!this.need) {
          const x = b[s++];
          if (this.have === 1 && (x & 0xfe) !== 0xfc) this.have = 0;      // MPEG-1, Layer II
          if (this.have === 0 && x !== 0xff) continue;
          f[this.have++] = x;
          if (this.have < 4) continue;
          const kbit = MP2_KBIT[f[2] >> 4];
          const hz = MP2_HZ[(f[2] >> 2) & 3];
          if (!kbit || !hz) { this.have = 0; continue; }
          this.need = Math.floor(144000 * kbit / hz) + ((f[2] >> 1) & 1);
        } else {
          const n = Math.min(this.need - this.have, end - s);
          b.copy(f, this.have, s, s + n);
          this.have += n;
          s += n;
          if (this.have < this.need) continue;
          this._mp2Frame(f, this.need);
          this.have = 0;
          this.need = 0;
        }
      }
    } catch (e) { this.errors += 1; this.have = 0; this.need = 0; }
  }

  // Bytes of the stream are lost: the frame being collected is worthless.
  drop() { this.have = 0; this.need = 0; }

  // TS 101 154 C.4.5: the frame's last byte 0xFD, before it the number of
  // data bytes, before that the data in reverse order.
  _mp2Frame(f, len) {
    this.frames += 1;
    const n = f[len - 2];
    if (f[len - 1] !== 0xfd || !n || n >= len - 6) return;
    this.withData += 1;
    this._data(Buffer.from(f.subarray(len - 2 - n, len - 2)).reverse());
  }

  _data(d) {
    this.bytes += d.length;
    const before = this.messages.changes;
    this.uecp.push(d);
    if (this.messages.changes !== before) this.changedAt = mono();
  }

  // { text, title, artist, station }: '' where nothing is known.
  current() {
    const m = this.messages;
    return { text: m.now.text, title: m.now.title, artist: m.now.artist, station: m.station };
  }

  info() {
    return { codec: this.codec, frames: this.frames, withData: this.withData, walked: this.walked, unread: this.unread, bytes: this.bytes,
      uecp: this.uecp.good, uecpBad: this.uecp.bad, texts: this.messages.texts, changes: this.messages.changes, errors: this.errors };
  }
}

module.exports = { RadioText, Uecp, Messages, rdsText, crc16 };
