// SPDX-License-Identifier: GPL-3.0-or-later
//
// Timing as the service sees it (E3): lead of DTS over the PCR per PID, the
// video-audio skew, audio PTS gaps, PCR jumps; datagram and packet counters.
// The recordings give the reference figures (fixtures/, skipped when absent):
// QVC HD's video runs about 1.1 s ahead of its audio in the multiplex, which
// is more than a 1 s player buffer (the drop-outs the user heard, E3).
'use strict';

const { test, assert } = require('./lib/harness.js');
const fx = require('./lib/fixtures.js');
const { Pipeline } = require('../lib/pipeline.js');
const psi = require('../lib/psi.js');
const { crc32 } = require('../lib/ts.js');

function run(b) {
  const p = new Pipeline({ mode: 'av', urlPids: fx.pidsOf(b), av: null, tables: null });
  for (let o = 0; o < b.length; o += 1316) p.feed(b, o, Math.min(o + 1316, b.length));
  return p;
}

// [name, skew range ms, video lead range ms (mean)]
const REF = [
  ['h264-1080i-qvchd', [950, 1250], [1100, 1300]],
  ['h264-720p50-daserste', [650, 950], [850, 1000]],
  ['h264-576i-lilotv', [700, 1050], [900, 1150]],
  ['mpeg2-576i-prosieben', [100, 450], [300, 500]]
];

for (const ref of REF) {
  test('fixture ' + ref[0] + ': video lead, audio lead and skew; no PCR jumps, no audio gaps', function (t) {
    const b = fx.fixture(ref[0]);
    if (!b) { t.skip('fixture ' + ref[0] + '.ts not present (FIXTURES_DIR)'); return; }
    const p = run(b);
    const tm = p.timing(true);
    assert.equal(tm.pcr.jumps, 0);
    assert.equal(tm.pcr.disc, 0);
    assert.ok(tm.pcr.n > 500);
    const v = tm.pids.filter(function (x) { return x.kind === 'video'; })[0];
    const a = tm.pids.filter(function (x) { return x.kind === 'audio'; });
    assert.ok(v.leadMs[1] >= ref[2][0] && v.leadMs[1] <= ref[2][1], 'video lead ' + v.leadMs);
    for (const x of a) {
      assert.equal(x.gaps, 0, 'PID ' + x.pid + ' gaps');
      assert.equal(x.back, 0);
      assert.ok(x.leadMs[1] > 50 && x.leadMs[1] < 200, 'audio lead ' + x.leadMs);
    }
    assert.ok(tm.skewMs >= ref[1][0] && tm.skewMs <= ref[1][1], 'skew ' + tm.skewMs);
    assert.deepEqual(v.lastLeadMs, [v.leadMs[0], v.leadMs[2]]);
    assert.equal(p.timing(true).pids[0].lastLeadMs, null, 'interval ranges reset');
    t.diagnostic(ref[0] + ': video lead ' + v.leadMs.join('/') + ' ms, audio ' + a.map(function (x) { return x.pid + ' ' + x.leadMs.join('/'); }).join(', ') +
      ', skew ' + tm.skewMs + ' ms; datagrams ' + p.datagrams + ', without AV ' + p.dgNoAv);
  });
}

test('fixture radio-aaclatm-bayern1: most datagrams carry nothing for the player', function (t) {
  const b = fx.fixture('radio-aaclatm-bayern1');
  if (!b) { t.skip('fixture not present (FIXTURES_DIR)'); return; }
  const p = run(b);
  const share = p.dgNoAv / p.datagrams;
  assert.ok(share > 0.5 && share < 0.9, 'share ' + share);
  assert.ok(p.pkSi > p.pkAv * 5, 'SI ' + p.pkSi + ', AV ' + p.pkAv);
  t.diagnostic('radio: ' + p.dgNoAv + ' of ' + p.datagrams + ' datagrams without AV packets; packets av ' + p.pkAv + ', si ' + p.pkSi + ', other ' + p.pkOther);
});

// A radio-like stream made by hand: PAT, PMT, an MP2 audio PID with PTS
// every 40 ms and the PCR on it. skipFrom..skipTo: audio frames left out;
// jumpAt: the PCR (and PTS) jump 10 s forward from that frame on.
function handStream(frames, skipFrom, skipTo, jumpAt) {
  const pk = [];
  const pid = 0x102;
  const sec = [0x02, 0xb0, 0, 0x00, 0x01, 0xc1, 0, 0, 0xe0 | (pid >> 8), pid & 0xff, 0xf0, 0x00, 0x04, 0xe0 | (pid >> 8), pid & 0xff, 0xf0, 0x00];
  sec[2] = sec.length - 3 + 4;
  const pmt = Buffer.concat([Buffer.from(sec), Buffer.alloc(4)]);
  pmt.writeUInt32BE(crc32(pmt, 0, pmt.length - 4), pmt.length - 4);
  let cc = 0;
  let pc = 0;
  let mc = 0;
  for (let f = 0; f < frames; f++) {
    const base = 900000 + f * 3600 + (jumpAt && f >= jumpAt ? 900000 : 0);
    if (f % 3 === 0) {
      for (const x of psi.sectionPackets(0, psi.patSection(1, 0, 1, 0x100))) { psi.setCc(x, pc); pc = (pc + 1) & 15; pk.push(x); }
      for (const x of psi.sectionPackets(0x100, pmt)) { psi.setCc(x, mc); mc = (mc + 1) & 15; pk.push(x); }
    }
    const pcr = Buffer.alloc(188, 0xff);
    pcr[0] = 0x47; pcr[1] = pid >> 8; pcr[2] = pid & 0xff; pcr[3] = 0x20 | ((cc + 15) & 15); pcr[4] = 183; pcr[5] = 0x10;
    const B = base - 9000;                         // the audio 100 ms ahead of the PCR
    pcr[6] = Math.floor(B / 33554432) & 0xff; pcr[7] = (B >> 17) & 0xff; pcr[8] = (B >> 9) & 0xff; pcr[9] = (B >> 1) & 0xff; pcr[10] = ((B & 1) << 7) | 0x7e; pcr[11] = 0;
    pk.push(pcr);
    if (f >= skipFrom && f < skipTo) continue;
    const pay = Buffer.alloc(400, 0x55);
    const r = psi.pesPackets(pid, Buffer.concat([psi.pesHeader(0xc0, psi.ptsBytes(base), pay.length), pay]), cc);
    cc = r.cc;
    for (let o = 0; o < r.buf.length; o += 188) pk.push(r.buf.subarray(o, o + 188));
  }
  return Buffer.concat(pk);
}

test('audio PTS gaps and PCR jumps are counted; the audio arrival ring', function () {
  const p = run(handStream(100, 40, 48, 0));
  const tm = p.timing(false);
  const a = tm.pids.filter(function (x) { return x.pid === 0x102; })[0];
  assert.equal(a.gaps, 1);
  assert.equal(a.gapMaxMs, 360);
  assert.equal(a.missingMs, 320);
  assert.equal(a.stepMs, 40);
  assert.equal(a.back, 0);
  assert.deepEqual(a.leadMs, [100, 100, 100]);
  assert.equal(tm.pcr.jumps, 0);
  assert.equal(tm.skewMs, null, 'no video');
  const ring = p.audioRing();
  assert.equal(ring.pid, 0x102);
  assert.equal(ring.list.length, 92);
  assert.ok(ring.list.every(function (e) { return typeof e[0] === 'number' && typeof e[1] === 'number'; }));
  const q = run(handStream(100, 0, 0, 50));
  assert.equal(q.timing(false).pcr.jumps, 1);
  assert.equal(q.timing(false).pids[0].gaps, 1);
});
