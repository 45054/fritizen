// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// The real engine (js/engine.js) end to end on the PC: relay service (service/) on a fake box,
// channel lists from a local HTTP server, a fake AVPlay (dev/fake-tv.js), channel_core in the
// in-page worker. Skipped without wasm/channel_core.wasm (`make core`).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const env = require('./engine.env.js');

const skip = fs.existsSync(env.WASM) ? false : 'wasm/channel_core.wasm missing – build it with `make core`';

async function withEngine(opts, fn) {
  const world = await env.startWorld(opts.world);
  const e = env.startEngine(world, opts.engine);
  try {
    await fn(e, world);
    assert.deepStrictEqual(e.of('handler-error'), []);
  } catch (err) {
    err.message += '\n--- engine log\n' + e.engine.real.log().slice(-40).join('\n');
    throw err;
  } finally {
    e.engine.real.close();
    await env.sleep(100);
    await world.close();
  }
}

const phasesOf = (e, id) => e.since().filter((m) => m.type === 'state' && (m.payload.channelId === id || m.payload.channelId === null)).map((m) => m.payload.phase);
const typesOf = (e) => e.since().filter((m) => m.type !== 'stats' && m.type !== 'signal' && m.type !== 'epg').map((m) => m.type + (m.type === 'state' ? ':' + m.payload.phase : ''));

test('engine: lists, numbering and the public channel fields', { skip }, () => withEngine({}, async (e, world) => {
  const ch = await e.boot();
  assert.deepStrictEqual(e.of('error'), []);
  assert.deepStrictEqual(ch.channels.map((c) => c.num + ' ' + c.name + ' ' + c.kind),
    ['1 Test HD hd', '2 Test HD Zwei hd', '3 Test SD sd', '4 Test Belegt sd', '201 Test Radio radio']);
  assert.deepStrictEqual(Object.keys(ch.channels[0]).sort(), ['enc', 'id', 'kind', 'logo', 'mux', 'name', 'num', 'short']);
  assert.strictEqual(ch.lists.all.length, 4);
  assert.strictEqual(ch.lists.radio.length, 1);
  // where each channel's logo may be, from its name and kind (js/logo-names.js), not from the core
  const LOGOS = 'https://tv.avm.de/tvapp/logos/';
  assert.deepStrictEqual(ch.channels.map((c) => c.name + ': ' + c.logo.map((u) => u.slice(LOGOS.length)).join(' ')),
    ['Test HD: hd/test_hd.png test_hd.png', 'Test HD Zwei: hd/test_hd_zwei.png test_hd_zwei.png', 'Test SD: test_sd.png hd/test_sd.png',
      'Test Belegt: test_belegt.png hd/test_belegt.png', 'Test Radio: radio/test_radio.png']);
  ch.channels.forEach((c) => c.logo.forEach((u) => assert.ok(u.startsWith(LOGOS))));
  // tv.m3u answered, so tvhd.m3u is only the HD hint
  assert.deepStrictEqual(world.lists.hits.filter((h) => /m3u/.test(h)), ['GET /dvb/m3u/tv.m3u', 'GET /dvb/m3u/radio.m3u', 'GET /dvb/m3u/tvhd.m3u']);
  assert.deepStrictEqual(world.methods(), [], 'loading lists does not touch the box session');
}));

test('engine: tune, zap and stop with the contract messages, TEARDOWN at the end', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  const hd = e.channel('Test HD'), sd = e.channel('Test SD');
  e.setMark();
  e.engine.send('tune', { channelId: hd.id });
  await e.playing('Test HD');
  assert.deepStrictEqual(typesOf(e), ['state:tuning', 'state:waitPsi', 'state:waitKeyframe', 'tracks', 'firstFrame', 'state:playing']);
  const tr = e.last('tracks');
  assert.strictEqual(tr.channelId, hd.id);
  assert.deepStrictEqual(tr.video && [tr.video.codec, tr.video.width, tr.video.height, tr.video.interlaced], ['h264', 1280, 720, false]);
  assert.deepStrictEqual(tr.audio.map((a) => a.label), ['Deutsch · MP2', 'Audiodeskription']);
  assert.deepStrictEqual(tr.audio.map((a) => a.avIndex), [1, 2]);
  assert.deepStrictEqual(tr.subs, []);
  assert.strictEqual(tr.teletext, true);
  assert.strictEqual(tr.scrambled, false);
  const ff = e.last('firstFrame');
  assert.strictEqual(ff.channelId, hd.id);
  assert.ok(ff.zapMs > 0 && ff.zapMs < 5000, 'zapMs ' + ff.zapMs);
  assert.strictEqual(ff.sameMux, false);
  assert.ok(/SETUP → PLAY$/.test(ff.method), ff.method);
  const d = e.av.describe();
  assert.strictEqual(d.url, world.serviceBase + '/av.ts?tune=1');
  assert.deepStrictEqual(d.buffering, { PLAYER_BUFFER_FOR_PLAY: 1, PLAYER_BUFFER_FOR_RESUME: 1 });
  assert.deepStrictEqual(d.rect, [0, 0, 1920, 1080]);
  assert.strictEqual(d.method, 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO');
  await e.wait((m) => m.type === 'stats', 4000, 'stats');
  assert.ok(typeof e.last('stats').kbps === 'number');

  // zap: the old player is closed, the service changes the channel by TEARDOWN + SETUP + PLAY
  e.setMark();
  e.engine.send('tune', { channelId: sd.id });
  await e.playing('Test SD');
  assert.deepStrictEqual(typesOf(e), ['state:tuning', 'state:waitPsi', 'state:waitKeyframe', 'tracks', 'firstFrame', 'state:playing']);
  assert.ok(/TEARDOWN → SETUP → PLAY/.test(e.last('firstFrame').method));
  assert.deepStrictEqual(e.last('tracks').video.codec, 'mpeg2video');
  assert.deepStrictEqual(e.last('tracks').video.dar, [4, 3]);
  const calls = e.av.calls().map((c) => c[1]);
  const second = calls.lastIndexOf('open');
  assert.ok(calls.slice(0, second).lastIndexOf('stop') > calls.indexOf('play'), 'old player stopped before the new open');
  assert.deepStrictEqual(world.methods(), ['SETUP', 'PLAY', 'TEARDOWN', 'SETUP', 'PLAY']);

  // stop: state idle, the box session ends, the player is closed
  e.setMark();
  e.engine.send('stop', {});
  await e.wait((m) => m.type === 'state' && m.payload.phase === 'idle', 3000, 'idle');
  assert.deepStrictEqual(e.last('state'), { phase: 'idle', channelId: null });
  await env.waitFor(() => world.box.openSessions().length === 0, 3000, 'no open session');
  assert.deepStrictEqual(world.methods().slice(-1), ['TEARDOWN']);
  assert.strictEqual(e.av.getState(), 'NONE');
}));

test('engine: same multiplex, radio, epg from the tables stream', { skip }, () => withEngine({}, async (e) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  await e.wait((m) => m.type === 'epg' && m.payload.channelId === e.channel('Test HD').id, 5000, 'epg');
  const epg = e.of('epg').filter((x) => x.channelId === e.channel('Test HD').id).pop();
  assert.strictEqual(epg.status, 'pf');
  assert.deepStrictEqual(epg.events.map((x) => x.title), ['HD jetzt', 'HD danach']);
  assert.deepStrictEqual(Object.keys(epg.events[0]).sort(), ['desc', 'end', 'start', 'title']);
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test HD Zwei').id });
  await e.playing('Test HD Zwei');
  assert.strictEqual(e.last('firstFrame').sameMux, true);
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test Radio').id });
  await e.playing('Test Radio');
  assert.strictEqual(e.last('tracks').video, null);
  assert.deepStrictEqual(e.last('tracks').audio.map((a) => a.codec), ['aac_latm']);
  assert.ok(e.last('firstFrame').zapMs > 0);
}));

test('engine: unknown channel, busy tuners', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  e.setMark();
  e.engine.send('tune', { channelId: 'nope' });
  await e.wait((m) => m.type === 'state' && m.payload.phase === 'error', 2000, 'state error');
  assert.deepStrictEqual(e.since().map((m) => m.type + ':' + (m.payload.code || m.payload.phase) + ':' + m.payload.channelId),
    ['error:UNKNOWN_CHANNEL:nope', 'state:error:nope']);
  e.setMark();
  const busy = e.channel('Test Belegt');
  e.engine.send('tune', { channelId: busy.id });
  await e.wait((m) => m.type === 'state' && m.payload.phase === 'error', 8000, 'state error');
  const err = e.last('error');
  assert.strictEqual(err.code, 'TUNERS_BUSY');
  assert.strictEqual(err.channelId, busy.id);
  assert.deepStrictEqual(phasesOf(e, busy.id).slice(-1), ['error']);
  assert.strictEqual(e.av.getState(), 'NONE', 'no player for a failed tune');
  // the next tune works
  e.engine.send('tune', { channelId: e.channel('Test SD').id });
  await e.playing('Test SD');
  assert.deepStrictEqual(world.box.openSessions().length, 1);
}));

test('engine: a newer tune wins over one in flight', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test SD').id });
  e.engine.send('tune', { channelId: e.channel('Test Radio').id });
  await e.playing('Test Radio');
  await env.sleep(500);
  assert.ok(!e.since().some((m) => m.type === 'firstFrame' && m.payload.channelId === e.channel('Test SD').id), 'no picture of the skipped channel');
  // the service coalesced: the skipped channel never reached the box
  assert.strictEqual(world.box.log('SETUP').filter((r) => /freq=346/.test(r.url || r.line || JSON.stringify(r))).length, 0);
}));

test('engine: tunes keep the minimum gap; within it the newest waits and wins', { skip }, () => withEngine({ engine: { config: { minTuneGapMs: 3000 } } }, async (e, world) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  const at = (r) => r.t;
  const firstSetup = world.box.log('SETUP').slice(-1)[0];
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test SD').id });
  e.engine.send('tune', { channelId: e.channel('Test Radio').id });
  await e.playing('Test Radio');
  const ff = e.last('firstFrame');
  assert.strictEqual(ff.channelId, e.channel('Test Radio').id);
  // Test HD played well within 3 s of its tune request: the rest of the gap was waited
  assert.ok(ff.heldMs > 0, JSON.stringify(ff));
  assert.ok(ff.zapMs >= ff.heldMs, JSON.stringify(ff));
  const setups = world.box.log('SETUP');
  assert.strictEqual(setups.filter((r) => /freq=346/.test(r.uri)).length, 0, 'the skipped channel never reached the box');
  const lastSetup = setups.slice(-1)[0];
  assert.ok(/freq=306/.test(lastSetup.uri), lastSetup.uri);
  assert.ok(at(lastSetup) - at(firstSetup) >= 2900, 'SETUPs ' + (at(lastSetup) - at(firstSetup)) + ' ms apart');
}));

test('engine: a player opens in the place the interface gave the picture, and it changes while it plays', { skip }, () => withEngine({}, async (e) => {
  await e.boot();
  const place = [56, 150, 1096, 616], rect = () => Array.from(e.av.describe().rect);
  e.engine.send('setFormat', { format: 0, place });
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  assert.deepStrictEqual(rect(), place);
  e.engine.send('setFormat', { format: 0 });
  assert.deepStrictEqual(rect(), [0, 0, 1920, 1080]);
  e.engine.send('setFormat', { format: 1, place });
  assert.deepStrictEqual(rect(), place);
  // one that reaches over the stage is none
  e.engine.send('setFormat', { format: 0, place: [56, 150, 1900, 616] });
  assert.deepStrictEqual(rect(), [0, 0, 1920, 1080]);
}));

test('engine: picture format and audio selection reach AVPlay', { skip }, () => withEngine({}, async (e) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  e.engine.send('setFormat', { format: 1 });
  assert.strictEqual(e.av.describe().method, 'PLAYER_DISPLAY_MODE_FULL_SCREEN');
  // Zoom needs setVideoRoi, which a TV does not have: shown as Automatisch, and remembered
  e.engine.send('setFormat', { format: 2 });
  assert.strictEqual(e.av.describe().method, 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO');
  assert.strictEqual(e.engine.real.snapshot().roiOk, false);
  e.engine.send('setFormat', { format: 0 });
  assert.strictEqual(e.av.describe().method, 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO');
  e.engine.send('selectAudio', { index: 1 });
  assert.deepStrictEqual(e.av.describe().selected, { AUDIO: 2 });
  e.engine.send('selectSubs', { index: null });
  assert.strictEqual(e.engine.real.snapshot().selectSubs.result, 'off');
  e.engine.send('selectSubs', { index: 3 });
  assert.strictEqual(e.engine.real.snapshot().selectSubs.result, 'no such track');
  assert.strictEqual(e.av.getState(), 'PLAYING', 'playback goes on');
}));

test('engine: the rect mode of Automatisch follows the DAR', { skip }, () => withEngine({ engine: { config: { autoDisplay: 'rect' } } }, async (e) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test SD').id });
  await e.playing('Test SD');
  assert.deepStrictEqual(e.av.describe().rect, [240, 0, 1440, 1080]);
  assert.strictEqual(e.av.describe().method, 'PLAYER_DISPLAY_MODE_FULL_SCREEN');
}));

test('engine: hidden stops at once, visible tunes the channel again', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  const hd = e.channel('Test HD');
  e.engine.send('tune', { channelId: hd.id });
  await e.playing('Test HD');
  e.setMark();
  e.doc.setHidden(true);
  assert.strictEqual(e.av.getState(), 'NONE', 'player closed inside the visibilitychange handler');
  await env.waitFor(() => world.box.openSessions().length === 0, 3000, 'TEARDOWN after hide');
  await env.sleep(600);
  e.doc.setHidden(false);
  await e.playing('Test HD');
  assert.deepStrictEqual(phasesOf(e, hd.id), ['idle', 'tuning', 'waitPsi', 'waitKeyframe', 'playing']);
  // a stop from the interface while hidden (the store does that) cancels the engine's own resume
  e.setMark();
  e.doc.setHidden(true);
  e.engine.send('stop', {});
  e.doc.setHidden(false);
  await env.sleep(900);
  assert.ok(!e.since().some((m) => m.type === 'state' && m.payload.phase === 'tuning'));
}));

test('engine: the service dies and comes back: the engine tunes again', { skip }, () => withEngine({ engine: { config: { pingMs: 300, startTimeoutMs: 4000 } } }, async (e, world) => {
  await e.boot();
  const hd = e.channel('Test HD');
  e.engine.send('tune', { channelId: hd.id });
  await e.playing('Test HD');
  const before = e.engine.real.service.startedAt();
  e.setMark();
  await world.restartService(800);
  await e.playing('Test HD', 15000);
  assert.notStrictEqual(e.engine.real.service.startedAt(), before);
  assert.ok(e.since().some((m) => m.type === 'state' && m.payload.phase === 'tuning'));
  assert.strictEqual(e.of('error').length, 0);
}));

test('engine: no service: the tune ends with BOX_UNREACHABLE', { skip }, () => withEngine({ engine: { config: { pingMs: 300, startTimeoutMs: 800, serviceLostFailMs: 1500 } } }, async (e, world) => {
  await e.boot();
  await world.killService();
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.wait((m) => m.type === 'state' && m.payload.phase === 'error', 10000, 'state error');
  const err = e.last('error');
  assert.strictEqual(err.code, 'BOX_UNREACHABLE');
  assert.ok(/relay service/.test(err.detail), err.detail);
  // a new service for the clean-up of withEngine
  await world.restartService(0).catch(() => {});
}));
