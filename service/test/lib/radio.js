// SPDX-License-Identifier: GPL-3.0-or-later
//
// A radio channel with RDS data for the tests, made here: UECP frames (radio
// text, RadioText Plus, station name) in the data stream elements of AAC in
// LATM/LOAS, or at the end of MPEG Layer II frames, as a transport stream with
// PAT and PMT. The AAC frames were encoded from noise, clicks and sine tones
// with FFmpeg's encoder: no broadcast is in them.
'use strict';

const synth = require('./synth.js');
const { crc16 } = require('../../lib/radiotext.js');

const PMT_PID = 0x100;
const AUDIO_PID = 0x102;

// Whole AAC-LC frames without ADTS header; together they use every codebook.
const FRAMES = [
  // mono, short windows, book 9
  { rate: 48000, b64: 'ATSJ1mBAj71wP+1/cgOh+LAY8YDHjAc=' },
  // stereo, short windows, books 1-3, 5-8, 10, 11
  { rate: 48000, b64: 'IUzontklAAEAT1k+nUEudKnTRK7rLeOfbUZbLf3t3XnmSCzPauMlfzvXGb+N8biqvJQgEsg2tAY68fjvx6FIxGqP+oH9+A8TngfEf/vAP+n3AA' +
    '/F/2j+fgD4jzvvwAADR6/icDw9IAAADwOL6PxOD1+7CFBGsVzQZhFcfCJD4R0UEef0UbVoHvjNdSMBdQ6aTrmjnyzsb7nMJqpJE6DCRPfKN0AU' +
    'QhRlPEREIV2XfkiyqozFo+6I3SNsld1obtfn41AH7fb2nOoMxJ55/Hnjj/7amtT9vf7661x9r1doDvgKXgAMZg0l2kxIhNuy2ogIaoD5LPg+ik' +
    'QBUAA+I//eAXACdrgD4jzvvwAZ9DngAdj23Vgv4AY9BXD6Mw00hR5hvINTFFIVy8f9fhA8zPzWNU88861KgdBK+sYBwA==' },
  // mono, long windows, books 1, 2, 4, 10, a fill element
  { rate: 48000, b64: '3gIATGF2YzYzLjI0LjEwMAACuKlREsThCotwNMxYYyQ3dL5hY2JaWXUfg3paFoaWuONygbFkt1IWBpZSNRIWHG7LwNLK943LLKB1CxuUDuuBkb' +
    'ok4WRkVoxJZH+xOQedCddC+nq2dz1HVEysABfSoHq/evq7rzJvoX09XrPxAC+n9bItIX1VCfu09Kh0z8dK5+7T0xg84AE8+yKLuYO7S8A9R+p5' +
    '6iPx039WyIAag4A=' },
  // 32 kHz stereo, short windows, book 11 with escapes
  { rate: 32000, b64: 'IUfuwAEPeA3Ab76kf16+gI3/ksS4MEljvsSQxwsg/bYjFeQV9GCWuaR0eMJV5xLHYwjNmkZuDJOj5Upz6wjVnko8MlNmkYMEi+MSOy6lW6MjCe' +
    'SWkk1pE5yJUEgjt4HopFKCRSEjGIjGRAL/l4lxiREHHwP4v54kAH+X899R/A+tdw8bZ+uWnoxI/V74ukMKYl94vLvC5kh9+dgR0Zyf2l9iEtHE' +
    'u93WlYzaKMSrIIsARswSTi1Oj2QjMIScAlZiEZDCN+eSmxNp3pdprGCScYigRGEwks8LfF4C+5Ln9/P1EBP628/IaWgR9i9aJzsUQ8r+HyV7JE' +
    '/pnliO0w5Dl5JWyBO3rsEtEt3xYjiMqR6dxElrMtWM+snz7FrZJKlYIxZJHDWyVKXRJ6CDWo/oiTXkTpIxoRJy6BB4d7rzMSMciMhFiiSDfG+L' +
    'bd1t4j0lr3KRIpiIhkgB/4kVIJHKRIMkIOtcvYThWfbmuWbv+X9H899RIiDj4H/j+uJ/FzohHjzyPwa9lE+FlJeKPniQxdMn0r6VEa94lj4RGO' +
    'agL1DMJljyYQlLqkVOJY6kRrxrFq1NEqGVaTSVnAEZU8lPhEYrLFdUx7pTbwyUWSRdBJOORSSiRfTvuvjRJKyJTEkEIlDj4WAg+N8W27rbxHpL' +
    'XuUiRTERDJAD/x4=' }
].map(function (f) { return { rate: f.rate, data: Buffer.from(f.b64, 'base64') }; });

// ---------------------------------------------------------------- UECP

// Text in the RDS character set, as far as the tests use it.
const RDS = { 'ä': 0x91, 'ö': 0x97, 'ü': 0x99, 'Ä': 0xd1, 'Ö': 0xd7, 'Ü': 0xd9, 'ß': 0x8d, 'é': 0x82, 'ê': 0x92, 'ç': 0x9b, '€': 0xa9 };
function chars(s) { return Array.from(s).map(function (c) { return RDS[c] || c.charCodeAt(0); }); }

function rt(text, flags) {
  const t = typeof text === 'string' ? chars(text) : text;
  return [0x0a, 0, 0, t.length + 1, flags === undefined ? 1 : flags].concat(t);
}

function ps(name, psn) { return [0x02, 0, psn || 0].concat(chars((name + '        ').slice(0, 8))); }

// tags: [[type, start, length], [type, start, length]]; withdraw: takes the earlier ones back
function rtplus(tags, running, withdraw) {
  const w = new synth.BitWriter();
  w.u(3, 0).u(1, 1).u(1, running ? 1 : 0);
  const a = tags[0];
  const b = tags[1] || [0, 0, 1];
  w.u(6, a[0]).u(6, a[1]).u(6, a[2] - 1).u(6, b[0]).u(6, b[1]).u(5, b[2] - 1);
  return [0x46, 8, 0x4b, 0xd7, withdraw ? 3 : 2].concat(w.bytes());
}

// A UECP frame around a message (one or more message elements).
function uecp(message, seq) {
  const m = Buffer.from([0, 0, seq || 1, message.length].concat(message, [0, 0]));
  m.writeUInt16BE(crc16(m, 0, m.length - 2), m.length - 2);
  const out = [0xfe];
  for (const x of m) if (x >= 0xfd) out.push(0xfd, x - 0xfd); else out.push(x);
  return Buffer.from(out.concat(0xff));
}

// ---------------------------------------------------------------- audio frames

function putBits(w, b, n) { for (let i = 0; i < n; i++) w.bits.push((b[i >> 3] >> (7 - (i & 7))) & 1); }

// The AAC frame with a data stream element before its end. o: { tag, fill: bytes of a fill element behind it }
function withData(frame, data, o) {
  o = o || {};
  let end = frame.length * 8;
  while (!((frame[(end - 1) >> 3] >> (7 - ((end - 1) & 7))) & 1)) end -= 1;
  const w = new synth.BitWriter();
  putBits(w, frame, end - 3);
  w.u(3, 4).u(4, o.tag || 0).u(1, 0).u(8, data.length);
  for (const x of data) w.u(8, x);
  if (o.fill !== undefined) {
    w.u(3, 6);
    if (o.fill < 15) w.u(4, o.fill); else w.u(4, 15).u(8, o.fill - 14);
    for (let i = 0; i < o.fill; i++) w.u(8, 0xa5);
  }
  return Buffer.from(w.u(3, 7).bytes());
}

// A LOAS frame (AAC-LC, 48 kHz, stereo) with its configuration.
function loas(frame) {
  const w = new synth.BitWriter();
  w.u(1, 0).u(1, 0).u(1, 1).u(6, 0).u(4, 0).u(3, 0);
  w.u(5, 2).u(4, 3).u(4, 2).u(3, 0);
  w.u(3, 0).u(8, 0xff).u(1, 0).u(1, 0);
  let n = frame.length;
  while (n >= 255) { w.u(8, 255); n -= 255; }
  w.u(8, n);
  for (const x of frame) w.u(8, x);
  const el = w.bytes();
  return [0x56, 0xe0 | (el.length >> 8), el.length & 0xff].concat(el);
}

// An MPEG Layer II frame, 48 kHz 128 kbit/s, with RDS bytes at its end (reversed, their number, 0xFD).
function mp2(data) {
  const f = Buffer.alloc(384, 0x55);
  f[0] = 0xff; f[1] = 0xfd; f[2] = 0x84; f[3] = 0x00;
  f[383] = 0xfd;
  f[382] = data.length;
  for (let i = 0; i < data.length; i++) f[381 - i] = data[i];
  return f;
}

// ---------------------------------------------------------------- the channel

// o: { codec: 'aac' (default) | 'mp2', seconds, texts: [[audio frame number, message], …],
//   ancillary: the PMT's ancillary_data_identifier (default 0x40; null: no descriptor), video: true }
// Each message goes out in pieces of 12 bytes in the frames from its number on.
// -> { data, bps, durationS }
function channel(o) {
  const w = new synth.TsWriter();
  const isMp2 = o.codec === 'mp2';
  const seconds = o.seconds || 2;
  const pieces = {};
  (o.texts || []).forEach(function (t, k) {
    const u = uecp(t[1], k + 1);
    for (let i = 0, n = t[0]; i < u.length; i += 12, n++) pieces[n] = Buffer.concat([pieces[n] || Buffer.alloc(0), u.subarray(i, i + 12)]);
  });
  const pat = synth.section(0x00, 0x0441, 1, [0x2b, 0x66, 0xe0 | (PMT_PID >> 8), PMT_PID & 0xff]);
  const anc = o.ancillary === null ? [] : [0x6b, 1, o.ancillary === undefined ? 0x40 : o.ancillary];
  const v = 0x101;
  const pcr = o.video ? v : AUDIO_PID;
  const pmt = synth.section(0x02, 0x2b66, 1, [0xe0 | (pcr >> 8), pcr & 0xff, 0xf0, 0].concat(
    o.video ? [0x1b, 0xe0 | (v >> 8), v & 0xff, 0xf0, 0] : [],
    [isMp2 ? 0x03 : 0x11, 0xe0 | (AUDIO_PID >> 8), AUDIO_PID & 0xff, 0xf0, anc.length], anc));
  const base = FRAMES[1].data;
  const ticks = isMp2 ? 2160 : 1920;
  const frames = Math.floor(seconds * 90000 / ticks);
  for (let n = 0; n < frames; n += 4) {                   // four audio frames per PES
    const pts = 90000 + n * ticks;
    if (n % 8 === 0) { w.section(0, pat); w.section(PMT_PID, pmt); }
    if (o.video) w.pes(v, pes(0xe0, pts, Array.from(synth.h264Au({ width: 1280, height: 720, fps: 50 }, 'idr'))), { pcr: pts * 300, rai: true });
    let es = [];
    for (let k = n; k < n + 4; k++) {
      const d = pieces[k];
      if (isMp2) es = es.concat(Array.from(mp2(d || Buffer.alloc(0))));
      else es = es.concat(loas(d ? withData(base, d) : base));
    }
    w.pes(AUDIO_PID, pes(0xc0, pts, es), o.video ? null : { pcr: pts * 300 });
  }
  const data = w.buffer();
  return { data: data, durationS: seconds, bps: Math.round(data.length * 8 / seconds) };
}

function pes(id, pts, es) {
  const len = 8 + es.length;
  return [0, 0, 1, id, len >> 8, len & 0xff, 0x80, 0x80, 5, 0x21 | ((Math.floor(pts / 1073741824) & 7) << 1), (pts >> 22) & 0xff,
    (((pts >> 15) & 0x7f) << 1) | 1, (pts >> 7) & 0xff, ((pts & 0x7f) << 1) | 1].concat(es);
}

module.exports = { FRAMES, PMT_PID, AUDIO_PID, chars, rt, ps, rtplus, uecp, withData, loas, mp2, channel };
