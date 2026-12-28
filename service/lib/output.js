// SPDX-License-Identifier: GPL-3.0-or-later
//
// One output transport stream (the AV stream, the tables stream, the teletext
// or the subtitle stream) and its HTTP readers.
//
// TS packets are copied once, from the UDP datagram into a large block; the
// filled part of the block is handed to every reader every flushMs (one
// socket write per reader and flush, the same memory for all readers). The
// blocks also form the ring a late reader starts from.
//
// Marks are positions where a reader may start (AV: the first TS packet of a
// keyframe's PES; radio: of an audio PES), each with copies of the PAT and
// PMT packets that were current there. A reader gets those packets first and
// then the stream from the mark on: "PAT, PMT, keyframe". A late reader starts
// at the latest mark, so it is at most one GOP behind live; older data is not
// kept (AVPlay plays from the oldest byte it is given: docs/samsung-tizen.md §3).
//
// With the tune option fill (fill.js) a reader that starts at a mark gets bytes
// without content between those copies and the stream.
//
// With the start policy 'live' (teletext, subtitles) a reader starts with what
// comes after it connected, nothing is kept behind the readers, and the stream
// is paused (nothing copied, nothing held) whenever it has none.
'use strict';

const { fillPes } = require('./fill.js');

const BLOCK = 256 * 1024;

class StreamOut {
  // opts: { name, flushMs, maxBytes, startPolicy: 'mark' | 'all' | 'live', maxBacklog, log, onReaderGone,
  //   fill: bytes without content ahead of the first picture (fill.js), 0: none }
  constructor(opts) {
    this.name = opts.name;
    this.flushMs = opts.flushMs || 40;
    this.maxBytes = opts.maxBytes || 8 * 1024 * 1024;
    this.startPolicy = opts.startPolicy || 'mark';
    this.maxBacklog = opts.maxBacklog || 16 * 1024 * 1024;
    this.log = opts.log || function () {};
    this.onFirstByte = opts.onFirstByte || null;
    this.fill = opts.fill || 0;
    this.filled = 0;         // bytes of filling the newest reader got
    this.blocks = [];        // { buf, start (absolute offset of buf[0]), used }
    this.pos = 0;            // absolute bytes written
    this.flushed = 0;        // absolute bytes handed to readers
    this.retained = 0;       // bytes in this.blocks
    this.marks = [];         // { offset, prefix: Buffer[], at }
    this.readers = [];
    this.readerSeq = 0;
    this.bytesOut = 0;
    this.everHadReader = false;
    this.readerPts = null;   // PTS (ms) of the keyframe the newest reader started with, null: not known
    this.lastReaderGoneAt = 0;
    this.timer = null;
    this.closed = false;
    this.paused = this.startPolicy === 'live';   // nobody reads: nothing is copied (see pause())
  }

  // Copies b[s, e) (whole TS packets) to the end of the stream.
  write(b, s, e) {
    if (this.closed) return;
    if (this.paused) return;
    const n = e - s;
    let blk = this.blocks.length ? this.blocks[this.blocks.length - 1] : null;
    if (!blk || blk.used + n > blk.buf.length) {
      blk = { buf: Buffer.allocUnsafe(Math.max(BLOCK, n)), start: this.pos, used: 0 };
      this.blocks.push(blk);
    }
    b.copy(blk.buf, blk.used, s, e);
    blk.used += n;
    this.pos += n;
    this.retained += n;
    if (this.retained > this.maxBytes + BLOCK) this._trim();
    if (!this.timer && !this.closed && this.readers.length) this._arm();
  }

  _arm() {
    const self = this;
    this.timer = setTimeout(function () { self.timer = null; self.flush(); }, this.flushMs);
  }

  // A reader may start at offset (absolute, at a TS packet boundary written
  // already or in this RTP packet); prefix: PAT/PMT packet copies; pts: of the
  // keyframe there (ms), if known; head: a copy of the packet there, for the
  // filling inside the video stream.
  mark(offset, prefix, pts, head) {
    if (this.closed) return;
    const m = { offset: offset, prefix: prefix || [], at: Date.now(), pts: typeof pts === 'number' ? pts : null, head: head || null };
    this.marks.push(m);
    if (this.marks.length > 8) this.marks.shift();
    for (let i = 0; i < this.readers.length; i++) {
      const r = this.readers[i];
      if (r.from < 0) this._startReader(r, m);
    }
    this._trim();
  }

  latestMark() { return this.marks.length ? this.marks[this.marks.length - 1] : null; }

  // Hands everything written since the last flush to the readers.
  flush() {
    if (this.closed) return;
    const a = this.flushed;
    const b = this.pos;
    if (b > a) {
      for (let i = 0; i < this.readers.length; i++) {
        const r = this.readers[i];
        if (r.from >= 0 && r.sent < b) this._send(r, Math.max(r.sent, r.from), b);
      }
      this.flushed = b;
    }
    this._trim();
    this._dropSlow();
  }

  // Writes the retained bytes [from, to) to a reader, block by block.
  _send(r, from, to) {
    for (let i = 0; i < this.blocks.length && from < to; i++) {
      const blk = this.blocks[i];
      const end = blk.start + blk.used;
      if (end <= from) continue;
      if (blk.start >= to) break;
      const s = Math.max(from, blk.start) - blk.start;
      const e = Math.min(to, end) - blk.start;
      if (e > s) this._out(r, blk.buf.subarray(s, e));
      from = blk.start + e;
    }
    r.sent = to;
  }

  _out(r, chunk) {
    if (r.ended) return;
    if (!r.bytes) {
      r.firstByteAt = Date.now();
      if (this.onFirstByte) { const f = this.onFirstByte; this.onFirstByte = null; f(); }
    }
    r.bytes += chunk.length;
    this.bytesOut += chunk.length;
    try { r.res.write(chunk); } catch (e) { this.endReader(r, 'write error'); }
  }

  _startReader(r, m) {
    r.from = m.offset;
    r.sent = m.offset;
    r.startedAt = Date.now();
    r.markAt = m.at;
    this.readerPts = m.pts === undefined ? null : m.pts;
    for (let i = 0; i < m.prefix.length; i++) this._out(r, m.prefix[i]);
    const f = this.fill && m.head ? fillPes(m.head, this.fill) : null;
    this.filled = f ? f.added : 0;
    if (f) {
      for (let i = 0; i < f.buffers.length; i++) this._out(r, f.buffers[i]);
      r.from += m.head.length;      // the start packet: they hold it
      r.sent = r.from;
    }
    if (this.flushed > r.from) this._send(r, r.from, this.flushed);
    if (!this.timer && this.pos > this.flushed) this._arm();
  }

  // Keeps the blocks from the latest mark on (AV), the last maxBytes (tables)
  // or what the readers have not got yet (live), and never more than maxBytes. The newest block always stays.
  _trim() {
    const lm = this.latestMark();
    const keepFrom = this.startPolicy === 'live' ? this.flushed : this.startPolicy === 'mark' && lm ? lm.offset : this.pos - this.maxBytes;
    while (this.blocks.length > 1) {
      const blk = this.blocks[0];
      const end = blk.start + blk.used;
      const behindReaders = this.readers.some(function (r) { return r.from >= 0 && r.sent < end; });
      if (behindReaders) break;
      if (end > keepFrom && this.retained <= this.maxBytes) break;
      this.blocks.shift();
      this.retained -= blk.used;
    }
    const first = this.blocks.length ? this.blocks[0].start : this.pos;
    while (this.marks.length && this.marks[0].offset < first) this.marks.shift();
  }

  _dropSlow() {
    for (let i = this.readers.length - 1; i >= 0; i--) {
      const r = this.readers[i];
      const sock = r.res.socket || r.res.connection;
      const backlog = sock && typeof sock.writableLength === 'number' ? sock.writableLength : 0;
      if (backlog > r.maxBacklog) r.maxBacklog = backlog;
      if (backlog > this.maxBacklog) this.endReader(r, 'reader too slow (' + backlog + ' bytes queued)');
    }
  }

  // Stops copying while nobody reads (E3: the tables stream after the
  // engine's tables session); the next reader resumes it and starts with
  // what comes from then on.
  pause() {
    if (this.paused || this.closed || this.readers.length) return false;
    this.paused = true;
    this.blocks = [];
    this.marks = [];
    this.retained = 0;
    this.flushed = this.pos;
    this.log(this.name + ' paused (no reader)');
    return true;
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.log(this.name + ' resumed');
  }

  // res: http.ServerResponse with headers written. Returns the reader.
  addReader(res, info) {
    const self = this;
    this.resume();
    const r = {
      id: ++this.readerSeq, res: res, from: -1, sent: 0, bytes: 0, maxBacklog: 0, ended: false,
      connectedAt: Date.now(), firstByteAt: null, startedAt: null, markAt: null, info: info || {}, endReason: null
    };
    this.readers.push(r);
    this.everHadReader = true;
    res.on('close', function () { self.endReader(r, 'reader closed'); });
    if (this.startPolicy === 'all') {
      const first = this.blocks.length ? this.blocks[0].start : this.pos;
      this._startReader(r, { offset: first, prefix: [], at: Date.now() });
    } else if (this.startPolicy === 'live') {
      this._startReader(r, { offset: this.pos, prefix: [], at: Date.now() });
    } else {
      const m = this.latestMark();
      if (m) this._startReader(r, m);
    }
    if (!this.timer && this.pos > this.flushed) this._arm();
    return r;
  }

  endReader(r, reason) {
    if (r.ended) return;
    r.ended = true;
    r.endReason = reason;
    const i = this.readers.indexOf(r);
    if (i >= 0) this.readers.splice(i, 1);
    if (!this.readers.length) this.lastReaderGoneAt = Date.now();
    try { r.res.end(); } catch (e) { /* ignore */ }
    this.log(this.name + ' reader ' + r.id + ' ended (' + reason + '), ' + r.bytes + ' bytes');
    if (this.startPolicy === 'live') this.pause();
  }

  endReaders(reason) {
    const rs = this.readers.slice();
    for (let i = 0; i < rs.length; i++) this.endReader(rs[i], reason);
  }

  close(reason) {
    if (this.closed) return;
    this.flush();
    this.closed = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.endReaders(reason);
    this.blocks = [];
    this.marks = [];
    this.retained = 0;
  }

  info() {
    return {
      readers: this.readers.map(function (r) {
        return { id: r.id, bytes: r.bytes, waiting: r.from < 0, connectedAt: r.connectedAt, firstByteAt: r.firstByteAt, maxBacklog: r.maxBacklog };
      }),
      bytesIn: this.pos, bytesOut: this.bytesOut, retained: this.retained, marks: this.marks.length,
      paused: this.paused
    };
  }
}

module.exports = { StreamOut };
