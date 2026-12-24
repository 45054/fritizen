// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// js/engine/tracks.js: labels, the PMT-to-AVPlay audio mapping and the display method;
// js/engine/svc.js: what counts as an answer of the relay service.
const test = require('node:test');
const assert = require('node:assert');
const T = require('../js/engine/tracks.js');

const av = (type, index, extra) => ({ type, index, extra_info: JSON.stringify(extra) });

// Das Erste HD as the service's facts list it (fixture h264-720p50-daserste) and as AVPlay
// listed it on the TV: two MPEG audio tracks "deu", no AC-3.
const ERSTE = {
  video: { codec: 'h264', width: 1280, height: 720, interlaced: false, fps: 50, aspect: '16:9', dar: [16, 9], afd: 8 },
  streams: [
    { index: 0, pid: 5101, kind: 'video', codec: 'h264', lang: '' },
    { index: 1, pid: 5102, kind: 'audio', codec: 'mp2', lang: 'deu', audioType: 'undefined' },
    { index: 2, pid: 5103, kind: 'audio', codec: 'mp2', lang: 'deu', audioType: 'undefined', editorial: 'audio description' },
    { index: 3, pid: 5106, kind: 'audio', codec: 'ac3', lang: 'deu', audioType: 'undefined' },
    { index: 4, pid: 5108, kind: 'audio', codec: 'mp2', lang: 'deu', audioType: 'hearing impaired' },
    { index: 5, pid: 5104, kind: 'teletext', codec: 'dvb_teletext', lang: 'deu' },
    { index: 6, pid: 5105, kind: 'subtitle', codec: 'dvb_subtitle', lang: 'deu' }
  ]
};
const ERSTE_AV = [
  av('VIDEO', 0, { fourCC: 'H264', Width: '1280', Height: '720', Bit_rate: '0' }),
  av('AUDIO', 1, { language: 'deu', channels: '2', sample_rate: '48000', bit_rate: '256000', fourCC: 'audio/mpeg' }),
  av('AUDIO', 2, { language: 'deu', channels: '2', sample_rate: '48000', bit_rate: '256000', fourCC: 'audio/mpeg' }),
  av('TEXT', 3, { track_num: '0', track_lang: '', subtitle_type: '-1', fourCC: 'text/plain' })
];

test('tracks: labels from codec, language and audio type', () => {
  assert.strictEqual(T.audioLabel({ codec: 'ac3', lang: 'deu' }), 'Deutsch · AC3');
  assert.strictEqual(T.audioLabel({ codec: 'mp2', lang: 'ger' }), 'Deutsch · MP2');
  assert.strictEqual(T.audioLabel({ codec: 'mp2', lang: 'deu', editorial: 'audio description' }), 'Audiodeskription');
  assert.strictEqual(T.audioLabel({ codec: 'mp2', lang: 'deu', audioType: 'visual impaired' }), 'Audiodeskription');
  assert.strictEqual(T.audioLabel({ codec: 'mp2', lang: 'deu', audioType: 'hearing impaired' }), 'Klare Sprache');
  assert.strictEqual(T.audioLabel({ codec: 'mp2', lang: 'mis', audioType: 'visual impaired' }), 'Audiodeskription');
  assert.strictEqual(T.audioLabel({ codec: 'mp2', lang: 'fra', audioType: 'visual impaired' }), 'Audiodeskription (Französisch)');
  assert.strictEqual(T.audioLabel({ codec: 'aac_latm', lang: 'deu' }), 'Deutsch · AAC');
});

test('tracks: Das Erste HD: AVPlay\'s two MPEG tracks map to the first two MP2 streams; AC-3 is left out', () => {
  const tr = T.tracksFromFacts(ERSTE, { id: 'x', kind: 'hd', enc: false }, ERSTE_AV);
  assert.deepStrictEqual(tr.audio.map((a) => [a.label, a.pid, a.avIndex]), [['Deutsch · MP2', 5102, 1], ['Audiodeskription', 5103, 2]]);
  assert.deepStrictEqual(tr.diag.unmapped.map((a) => a.pid), [5106, 5108]);
  assert.strictEqual(tr.teletext, true);
  assert.deepStrictEqual(tr.subs, []);
  assert.deepStrictEqual([tr.video.codec, tr.video.width, tr.video.height, tr.video.aspect], ['h264', 1280, 720, '16:9']);
});

// arte HD's audio in the order of its PMT (recording): all MPEG layer II.
const ARTE = [
  { pid: 5112, kind: 'audio', codec: 'mp2', lang: 'deu', audioType: 'undefined' },
  { pid: 5113, kind: 'audio', codec: 'mp2', lang: 'fra', audioType: 'undefined' },
  { pid: 5118, kind: 'audio', codec: 'mp2', lang: 'deu', audioType: 'hearing impaired' },
  { pid: 5117, kind: 'audio', codec: 'mp2', lang: 'mis', audioType: 'visual impaired' }];
const pairs = (pmt, avList) => T.mapAudio(pmt, avList.map((a) => ({ index: a[0], lang: a[1], family: a[2] || 'mpeg' }))).pairs
  .map((p) => [p.pmt.pid, p.av && p.av.index]);

test('tracks: arte HD: four tracks of one codec; the audio description names no language', () => {
  const list = [[1, 'deu'], [2, 'fra'], [3, 'deu'], [4, 'mis']];
  assert.deepStrictEqual(pairs(ARTE, list), [[5112, 1], [5113, 2], [5118, 3], [5117, 4]]);
  const tr = T.tracksFromFacts({ streams: ARTE }, { id: 'a', kind: 'hd' }, list.map((a) => av('AUDIO', a[0], { language: a[1], fourCC: 'audio/mpeg' })));
  assert.deepStrictEqual(tr.audio.map((a) => [a.label, a.avIndex]), [['Deutsch · MP2', 1], ['Französisch · MP2', 2], ['Klare Sprache', 3], ['Audiodeskription', 4]]);
});

test('tracks: the mapping holds when AVPlay leaves tracks out, lists them in another order or without a language', () => {
  assert.deepStrictEqual(pairs(ARTE, [[1, 'deu'], [2, 'fra']]), [[5112, 1], [5113, 2], [5118, null], [5117, null]]);
  assert.deepStrictEqual(pairs(ARTE, [[1, 'fra'], [2, 'deu']]), [[5112, 2], [5113, 1], [5118, null], [5117, null]]);
  assert.deepStrictEqual(pairs(ARTE, [[1, 'deu'], [2, 'mis'], [3, 'fra']]), [[5112, 1], [5113, 3], [5118, null], [5117, 2]]);
  // a track that names no language takes what the others leave, not the stream of a later one
  assert.deepStrictEqual(pairs(ARTE.slice(0, 2), [[1, ''], [2, 'deu']]), [[5112, 2], [5113, 1]]);
  assert.deepStrictEqual(pairs(ARTE, [[1, 'deu'], [2, ''], [3, 'deu'], [4, '']]), [[5112, 1], [5113, 2], [5118, 3], [5117, 4]]);
  // so does one with a language the PMT does not have
  assert.deepStrictEqual(pairs(ARTE.slice(0, 2), [[1, 'eng'], [2, 'deu']]), [[5112, 2], [5113, 1]]);
  // an AC-3 stream between them that AVPlay does not list
  const ac3 = { pid: 5106, kind: 'audio', codec: 'ac3', lang: 'deu', audioType: 'undefined' };
  assert.deepStrictEqual(pairs([ARTE[0], ac3, ARTE[1]], [[1, 'deu'], [2, 'fra']]), [[5112, 1], [5106, null], [5113, 2]]);
  assert.deepStrictEqual(pairs([ac3, ARTE[0]], [[0, 'deu'], [1, 'deu', 'ac3']]), [[5106, 1], [5112, 0]]);
});

test('tracks: ProSieben: MP2 and AC-3 both listed by AVPlay', () => {
  const facts = { video: { codec: 'mpeg2video', width: 720, height: 576, interlaced: true, dar: [16, 9], aspect: '16:9' }, streams: [
    { pid: 3001, kind: 'audio', codec: 'mp2', lang: 'deu', audioType: 'undefined' },
    { pid: 3002, kind: 'audio', codec: 'ac3', lang: 'deu', audioType: 'undefined' }] };
  const list = [av('VIDEO', 0, { fourCC: 'MPEG2' }), av('AUDIO', 1, { language: 'deu', fourCC: 'audio/mpeg' }), av('AUDIO', 2, { language: 'deu', fourCC: 'audio/x-ac3' })];
  const tr = T.tracksFromFacts(facts, { id: 'p', kind: 'sd' }, list);
  assert.deepStrictEqual(tr.audio.map((a) => [a.label, a.avIndex]), [['Deutsch · MP2', 1], ['Deutsch · AC3', 2]]);
});

test('tracks: before AVPlay is prepared every PMT audio stream is listed; radio has no video', () => {
  const tr = T.tracksFromFacts({ video: null, streams: [{ pid: 7001, kind: 'audio', codec: 'aac_latm', lang: 'deu' }] }, { id: 'r', kind: 'radio' }, null);
  assert.strictEqual(tr.video, null);
  assert.deepStrictEqual(tr.audio.map((a) => [a.label, a.avIndex]), [['Deutsch · AAC', null]]);
  const none = T.tracksFromFacts(null, { id: 'r', kind: 'radio', enc: true }, null);
  assert.deepStrictEqual(none.audio, []);
  assert.strictEqual(none.scrambled, true);
});

test('tracks: Bayern 1 on the TV: AVPlay calls the AAC-LATM stream audio/mpeg at index 0 (round 1)', () => {
  const facts = { video: null, streams: [{ pid: 101, kind: 'audio', codec: 'aac_latm', lang: 'deu', audioType: 'undefined' }] };
  const list = [{ index: 0, type: 'AUDIO', extra_info: '{"language":"deu","channels":"2","sample_rate":"48000","bit_rate":"0","fourCC":"audio/mpeg"}' }];
  const tr = T.tracksFromFacts(facts, { id: 'r', kind: 'radio' }, list);
  assert.deepStrictEqual(tr.audio.map((a) => [a.label, a.avIndex, a.pid]), [['Deutsch · AAC', 0, 101]]);
  assert.deepStrictEqual(tr.diag.unmapped, []);
  // an MP2 stream still wins over AAC for audio/mpeg
  const both = T.mapAudio([{ pid: 1, codec: 'aac_latm', lang: 'deu' }, { pid: 2, codec: 'mp2', lang: 'deu' }], [{ index: 1, lang: 'deu', family: 'mpeg' }]);
  assert.deepStrictEqual(both.pairs.map((p) => p.av && p.av.index), [null, 1]);
});

test('tracks: same labels get a number', () => {
  const facts = { streams: [{ pid: 1, kind: 'audio', codec: 'mp2', lang: 'deu' }, { pid: 2, kind: 'audio', codec: 'mp2', lang: 'deu' }] };
  const tr = T.tracksFromFacts(facts, { id: 'a', kind: 'sd' }, null);
  assert.notStrictEqual(tr.audio[0].label, tr.audio[1].label);
});

test('display: Automatisch, 16:9 and Zoom', () => {
  assert.strictEqual(T.displayFor(0, [4, 3], 'avplay').method, 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO');
  assert.deepStrictEqual(T.displayFor(0, [4, 3], 'avplay').rect, [0, 0, 1920, 1080]);
  assert.deepStrictEqual(T.displayFor(0, [4, 3], 'rect').rect, [240, 0, 1440, 1080]);
  assert.deepStrictEqual(T.displayFor(0, [16, 9], 'rect').rect, [0, 0, 1920, 1080]);
  assert.deepStrictEqual(T.displayFor(0, [20, 11], 'rect').rect, [0, 12, 1920, 1056]);
  assert.strictEqual(T.displayFor(0, null, 'rect').method, 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO');
  const wide = T.displayFor(1, [4, 3], 'avplay');
  assert.deepStrictEqual([wide.method, wide.rect], ['PLAYER_DISPLAY_MODE_FULL_SCREEN', [0, 0, 1920, 1080]]);
  const zoom = T.displayFor(2, [4, 3], 'avplay', true);
  assert.strictEqual(zoom.method, 'PLAYER_DISPLAY_MODE_FULL_SCREEN');
  assert.deepStrictEqual(zoom.roi, [0, 0.125, 1, 0.75]);
  assert.strictEqual(T.displayFor(2, [4, 3], 'avplay', false).method, 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO');
});

test('service client: a ping answer from another program on the port is not the service', async () => {
  const createServiceClient = require('../js/engine/svc.js');
  const answers = [
    { ok: true, status: 200, json: { ok: true, version: 'spike' }, text: '{"ok":true,"version":"spike"}' },
    { ok: true, status: 200, json: { ok: true, service: 'fritizen-relay', startedAt: 1 }, text: '' }
  ];
  const net = { request: () => Promise.resolve(answers.shift()), errText: String };
  const svc = createServiceClient({ config: { serviceBase: 'http://127.0.0.1:1', serviceAppId: 'X.Y' }, net });
  const foreign = await svc.ping(100);
  assert.strictEqual(foreign.ok, false);
  assert.ok(/not the Fritizen relay/.test(foreign.error), foreign.error);
  assert.strictEqual((await svc.ping(100)).ok, true);
  svc.close();
});
