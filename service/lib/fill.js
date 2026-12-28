// SPDX-License-Identifier: GPL-3.0-or-later
//
// The tune option fill: bytes without content that a reader of the AV stream
// gets at once, ahead of the first picture. AVPlay is prepared once it has an
// amount of data in the video stream; at the live rate that takes the longer
// the lower the bit rate is (docs/measurements.md, section 3.10).
//   'es2'  2 MiB of zero bytes in the first keyframe's PES, between its header
//          and its first start code (H.264 Annex B: leading_zero_8bits; MPEG-2
//          video: next_start_code()). Video with a known keyframe only: a radio
//          channel or a start without one gets none.
//   'off'  nothing (the default).
// Null packets instead, which the demultiplexer drops, did not help; 4 MiB took
// longer than 2, and with 1 MiB the clock often started late (same section).
// Everything after the filling is the stream as it is, continuity counters included.
'use strict';

const TS = 188;
const FILL_MODES = ['off', 'es2'];
const ES2_BYTES = 2 * 1024 * 1024;
const BLOCK_PACKETS = 1392;    // a multiple of 16, so that a repeated block keeps the counters running

// The bytes to fill in for a value of the option.
function fillBytes(mode) { return mode === 'es2' ? ES2_BYTES : 0; }

// A packet of pid with adaptation field `af` (its bytes after the length byte)
// stuffed so that `payload` ends the packet.
function packet(b1, b2, b3, cc, af, payload) {
  const p = Buffer.alloc(TS, 0xff);
  const room = 184 - payload.length;
  p[0] = 0x47;
  p[1] = b1;
  p[2] = b2;
  p[3] = (b3 & 0xc0) | (room ? 0x30 : 0x10) | cc;
  if (room) {
    p[4] = room - 1;
    if (room > 1) { p[5] = 0; af.copy(p, 5); }
  }
  payload.copy(p, 4 + room);
  return p;
}

// head: the TS packet a video PES starts in. -> { buffers: the packets that take
// its place (the PES header, `bytes` zeros or a few more, the rest of the
// packet), added: how many bytes more they are }; null if the PES header is not
// all in it. The count added is a multiple of 16, so the packet after
// it follows on without a counter being changed.
function fillPes(head, bytes) {
  const b3 = head[3];
  const cc = b3 & 0x0f;
  const p = b3 & 0x20 ? 5 + head[4] : 4;
  if (!(b3 & 0x10) || (b3 & 0xc0) || p + 9 > TS || head[p] || head[p + 1] || head[p + 2] !== 1) return null;
  const es = p + 9 + head[p + 8];
  if (es > TS) return null;
  const pes = Buffer.from(head.subarray(p, es));
  pes[4] = 0;                  // PES_packet_length 0: open, as video in a TS may be
  pes[5] = 0;
  const af = b3 & 0x20 ? head.subarray(5, p) : head.subarray(0, 0);
  const rest = es < TS ? 1 : 0;
  const n = Math.ceil((Math.ceil(bytes / 184) + rest) / 16) * 16 - rest;
  const block = Buffer.alloc(BLOCK_PACKETS * TS);
  for (let i = 0; i < BLOCK_PACKETS; i++) {
    const o = i * TS;
    block[o] = 0x47;
    block[o + 1] = head[1] & 0x1f;
    block[o + 2] = head[2];
    block[o + 3] = 0x10 | ((cc + 1 + i) & 0x0f);
  }
  const out = [packet(head[1], head[2], b3, cc, af, pes)];
  // all but the last piece are the same block: its memory is shared
  for (let left = n; left > 0; left -= BLOCK_PACKETS) out.push(left >= BLOCK_PACKETS ? block : block.subarray(0, left * TS));
  if (rest) out.push(packet(head[1] & 0x1f, head[2], b3, cc, head.subarray(0, 0), head.subarray(es)));
  return { buffers: out, added: (n + rest) * TS };
}

module.exports = { FILL_MODES, fillBytes, fillPes };
