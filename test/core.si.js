// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Builders for synthetic PSI/SI sections and TS packets, ported from the test helpers of
// channel_core/src/ts.rs and channel_core/src/si.rs (televido-fritz). Used by
// test/core.test.js; contains no tests itself.

const MJD_UNIX_EPOCH = 40587;

let crcTable = null;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let crc = i << 24;
      for (let bit = 0; bit < 8; bit++) crc = (crc & 0x80000000) ? ((crc << 1) ^ 0x04C11DB7) : (crc << 1);
      crcTable[i] = crc >>> 0;
    }
  }
  let crc = 0xFFFFFFFF;
  for (const byte of bytes) crc = ((crc << 8) ^ crcTable[((crc >>> 24) ^ byte) & 0xFF]) >>> 0;
  return crc >>> 0;
}

function withCrc(bytes) {
  const crc = crc32(bytes);
  return bytes.concat([crc >>> 24, (crc >>> 16) & 0xFF, (crc >>> 8) & 0xFF, crc & 0xFF]);
}

function u16(n) {
  return [(n >> 8) & 0xFF, n & 0xFF];
}

function longSection(tableId, idExtension, version, sectionNumber, lastSectionNumber, body) {
  const sectionLength = 5 + body.length + 4;
  return withCrc([tableId, 0xF0 | (sectionLength >> 8), sectionLength & 0xFF]
    .concat(u16(idExtension), [0xC0 | (version << 1) | 1, sectionNumber, lastSectionNumber], body));
}

// Packs sections into 188-byte packets of `pid`, continuity counter from `counter`.
function packetize(pid, sections, counter) {
  const stream = [].concat.apply([], sections);
  const packets = [];
  let offset = 0;
  let first = true;
  while (offset < stream.length) {
    const packet = [0x47, (first ? 0x40 : 0) | (pid >> 8), pid & 0xFF, 0x10 | counter];
    if (first) packet.push(0);
    const size = Math.min(188 - packet.length, stream.length - offset);
    for (let i = 0; i < size; i++) packet.push(stream[offset + i]);
    offset += size;
    while (packet.length < 188) packet.push(0xFF);
    packets.push(...packet);
    counter = (counter + 1) & 0x0F;
    first = false;
  }
  return Uint8Array.from(packets);
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

const bcd = (n) => ((Math.floor(n / 10) << 4) | (n % 10));

function startTime(unix) {
  const mjd = Math.floor(unix / 86400) + MJD_UNIX_EPOCH;
  const secs = ((unix % 86400) + 86400) % 86400;
  return u16(mjd).concat([bcd(Math.floor(secs / 3600)), bcd(Math.floor(secs / 60) % 60), bcd(secs % 60)]);
}

function duration(secs) {
  return [bcd(Math.floor(secs / 3600)), bcd(Math.floor(secs / 60) % 60), bcd(secs % 60)];
}

function latin(text) {
  return Array.from(Buffer.from(text, 'latin1'));
}

function shortEventDescriptor(language, name, text) {
  const data = latin(language).concat([name.length], latin(name), [text.length], latin(text));
  return [0x4D, data.length].concat(data);
}

// One EIT event with a short event descriptor in German; `more`: bytes of further descriptors.
function event(eventId, start, secs, title, text, more) {
  const descriptors = shortEventDescriptor('deu', title, text || '').concat(more || []);
  return u16(eventId).concat(startTime(start), duration(secs),
    [0x80 | (descriptors.length >> 8), descriptors.length & 0xFF], descriptors);
}

function eitSection(tableId, service, sectionNumber, events, version) {
  const body = u16(service.tsid).concat(u16(service.onid), [sectionNumber, tableId], [].concat.apply([], events));
  return longSection(tableId, service.sid, version || 1, sectionNumber, 1, body);
}

function patSection(tsid, programs) {
  const body = [].concat.apply([], programs.map((p) => u16(p[0]).concat(u16(0xE000 | p[1]))));
  return longSection(0x00, tsid, 0, 0, 0, body);
}

function sdtSection(onid, tsid, services) {
  let body = u16(onid).concat([0xFF]);
  for (const [sid, name] of services) {
    const provider = latin('Prov');
    const data = [0x01, provider.length].concat(provider, [name.length], latin(name));
    const descriptor = [0x48, data.length].concat(data);
    body = body.concat(u16(sid), [0xFF, 0x80 | (descriptor.length >> 8), descriptor.length & 0xFF], descriptor);
  }
  return longSection(0x42, tsid, 0, 0, 0, body);
}

// Descriptors of an event: component (EN 300 468, 6.2.8), content, parental rating.
function component(content, type, text) {
  const data = [0xF0 | content, type, 1].concat(latin('deu'), latin(text || ''));
  return [0x50, data.length].concat(data);
}
const content = (byte) => [0x54, 2, byte, 0];
const rating = (country, value) => [0x55, 4].concat(latin(country), [value]);

// The network's table with the operator's channel numbers: multiplexes = [tsid, onid, [[sid, number], …]].
function nitSection(networkId, multiplexes) {
  const loop = [].concat.apply([], multiplexes.map(([tsid, onid, numbers]) => {
    const entries = [].concat.apply([], numbers.map(([sid, number]) => u16(sid).concat(u16(0xC000 | number))));
    const descriptors = [0x5F, 4, 0, 0, 0, 0x29, 0x83, entries.length].concat(entries);
    return u16(tsid).concat(u16(onid), u16(0xF000 | descriptors.length), descriptors);
  }));
  return longSection(0x40, networkId, 0, 0, 0, u16(0xF000).concat(u16(0xF000 | loop.length), loop));
}

function tdtSection(unix) {
  return [0x70, 0x70, 0x05].concat(startTime(unix));
}

module.exports = {
  crc32, longSection, packetize, concat, eitSection, patSection, sdtSection, tdtSection, nitSection, event,
  component, content, rating,
};
