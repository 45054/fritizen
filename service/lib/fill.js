// SPDX-License-Identifier: GPL-3.0-or-later
//
// The tune option fill: bytes without content that a reader of the AV stream
// gets at once, ahead of the first picture. AVPlay takes the longer to prepare
// the lower the bit rate is (docs/samsung-tizen.md §3); whether it waits for an
// amount of data, and where it counts it, is what this option is there to find out.
//   'null1' | 'null2' | 'null4'  1, 2 or 4 MiB of TS null packets (PID 0x1FFF)
//        between the reader's PAT/PMT copies and the start packet: counted by
//        whatever reads the stream, dropped by the demultiplexer;
//   'es1' | 'es2' | 'es4'        as many zero bytes inside the video stream, in
//        the first keyframe's PES between its header and its first start code
//        (H.264 Annex B: leading_zero_8bits; MPEG-2 video: next_start_code()):
//        they reach the queue behind the demultiplexer. Video with a known
//        keyframe only: a radio channel or a start without one gets none.
//   'off'                        nothing (the default).
// Everything after the filling is the stream as it is, continuity counters included.
'use strict';

const TS = 188;
const MIB = 1024 * 1024;
const FILL_MODES = ['off', 'null1', 'null2', 'null4', 'es1', 'es2', 'es4'];
const BLOCK_PACKETS = 1392;    // a multiple of 16, so that a repeated block keeps the counters running

// 'es2' -> { kind: 'es', bytes }; 'off' (or anything unknown) -> null.
function parseFill(mode) {
  if (FILL_MODES.indexOf(mode) < 1) return null;
  return { kind: mode.slice(0, -1), bytes: Number(mode.slice(-1)) * MIB };
}

let nullBlock = null;
function nullPackets() {
  if (nullBlock) return nullBlock;
  nullBlock = Buffer.alloc(BLOCK_PACKETS * TS, 0xff);
  for (let o = 0; o < nullBlock.length; o += TS) { nullBlock[o] = 0x47; nullBlock[o + 1] = 0x1f; nullBlock[o + 3] = 0x10; }
  return nullBlock;
}

// n packets as pieces of one block (the block's memory is shared by all pieces).
function pieces(block, n) {
  const out = [];
  for (let left = n; left > 0; left -= BLOCK_PACKETS) out.push(left >= BLOCK_PACKETS ? block : block.subarray(0, left * TS));
  return out;
}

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

// head: the TS packet a video PES starts in. -> the packets that take its place:
// the PES header, `bytes` zeros, the rest of the packet; null if its PES header
// is not all in it. The count added is a multiple of 16, so the packet after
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
  const out = [packet(head[1], head[2], b3, cc, af, pes)].concat(pieces(block, n));
  if (rest) out.push(packet(head[1] & 0x1f, head[2], b3, cc, head.subarray(0, 0), head.subarray(es)));
  return out;
}

// What a reader gets at a mark: { buffers, skip (bytes of the stream they
// replace), bytes (added) } or null. head: the mark's start packet ('es').
function fillAt(fill, head) {
  if (!fill) return null;
  const buffers = fill.kind === 'null' ? pieces(nullPackets(), Math.ceil(fill.bytes / TS)) : head ? fillPes(head, fill.bytes) : null;
  if (!buffers) return null;
  const skip = fill.kind === 'es' ? TS : 0;
  return { buffers: buffers, skip: skip, bytes: buffers.reduce(function (a, b) { return a + b.length; }, 0) - skip };
}

module.exports = { FILL_MODES, parseFill, fillAt };
