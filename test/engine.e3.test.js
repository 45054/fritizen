// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Work package E3 (step 2) on the PC: the real engine (js/engine.js) against the relay service
// on a fake box and the fake AVPlay (dev/fake-tv.js), as test/engine.bridge.test.js. Covers the
// engine's stats fields, the AVPlay buffer, the service tune options, the retry after a failed
// prepare, radio -> TV changes, the order of state messages and the player, a service restart,
// every error code the engine reports, the tune gap and its floor, and the early service launch.
// Skipped without wasm/channel_core.wasm (`make core`).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const env = require('./engine.env.js');
const synth = require('../service/test/lib/synth.js');

const skip = fs.existsSync(env.WASM) ? false : 'wasm/channel_core.wasm missing – build it with `make core`';

async function withEngine(opts, fn) {
  const world = await env.startWorld(opts.world);
  const e = env.startEngine(world, opts.engine);
  try {
    await fn(e, world);
    assert.deepStrictEqual(e.of('handler-error'), []);
  } catch (err) {
    err.message += '\n--- engine log\n' + e.engine.real.log().slice(-50).join('\n');
    throw err;
  } finally {
    e.engine.real.close();
    await env.sleep(100);
    await world.close();
  }
}

const PIDS = [0, 16, 17, 18, 20, 0x100, 0x101, 0x102];

// The synthetic channels of engine.env.js and two more: a channel that sends nothing after PLAY
// and a scrambled one.
function moreChannels() {
  const enc = synth.channel({ video: 'h264', v: { width: 1280, height: 720, interlaced: false, fps: 50, aspect: '16:9' }, seconds: 2, scrambled: true, ca: true });
  return env.synthChannels().concat([
    { name: 'Test Stumm', freq: 370, kind: 'tv', pids: PIDS, source: 'silent' },
    { name: 'Test Verschlüsselt', freq: 378, kind: 'tv', pids: PIDS, source: { data: enc.data, bps: enc.bps } }
  ]);
}

const stateMsgs = (e) => e.since().filter((m) => m.type === 'state').map((m) => m.payload.phase);
const errorOf = (e) => e.since().filter((m) => m.type === 'error').map((m) => m.payload);
const waitPhase = (e, phase, ms) => e.wait((m) => m.type === 'state' && m.payload.phase === phase, ms || 15000, 'state ' + phase);

test('E3 engine: stats carry delivery pauses, player holds, buffer and service figures', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  e.setMark();
  await e.wait((m) => m.type === 'stats' && typeof m.payload.svcCpuPct === 'number', 5000, 'stats with svcCpuPct');
  const s = e.last('stats');
  assert.deepStrictEqual(Object.keys(s).sort(), ['bufferMs', 'ccErrors', 'holdMs', 'holds', 'kbps', 'maxPauseMs', 'pauses100', 'restarts', 'rtpLoss', 'svcCpuPct', 'svcUp']);
  assert.strictEqual(s.bufferMs, 1000);
  assert.strictEqual(s.holds, 0);
  assert.strictEqual(s.holdMs, 0);
  assert.strictEqual(s.restarts, 0);
  assert.ok(typeof s.pauses100 === 'number' && typeof s.maxPauseMs === 'number', JSON.stringify(s));
  assert.ok(typeof s.svcUp === 'number' && s.svcUp >= 0, JSON.stringify(s));
  // a Wi-Fi pause of 2.5 s: the box holds the packets back, AVPlay holds its clock
  world.box.pause(2500);
  e.setMark();
  const held = await e.wait((m) => m.type === 'stats' && m.payload.holds >= 1 && m.payload.pauses100 >= 1, 9000, 'a hold in stats');
  assert.ok(held.payload.maxPauseMs >= 2000, JSON.stringify(held.payload));
  await e.wait((m) => m.type === 'stats' && m.payload.holds >= 1 && m.payload.holdMs >= 1000, 6000, 'hold time in stats');
  const snap = e.engine.real.player.snapshot();
  assert.ok(snap.nHolds >= 1 && snap.holdMs >= 1000, JSON.stringify({ nHolds: snap.nHolds, holdMs: snap.holdMs }));
}));

test('E3 engine: playDelayMs holds play() back after prepare, 0 by default; a change meanwhile drops it', { skip }, () => withEngine({}, async (e) => {
  await e.boot();
  const hd = e.channel('Test HD'), sd = e.channel('Test SD');
  const wait = () => { const m = e.engine.real.current().marks; return m.running - m.prepared - e.last('firstFrame').playToRunMs; };
  assert.strictEqual(e.engine.real.options().playDelayMs, 0);
  e.engine.send('tune', { channelId: hd.id });
  await e.playing('Test HD');
  assert.ok(wait() < 100, 'waited ' + wait());
  assert.strictEqual(e.engine.real.configure({ playDelayMs: 9999 }).playDelayMs, 3000);
  assert.strictEqual(e.engine.real.configure({ playDelayMs: -1 }).playDelayMs, 0);
  e.engine.real.configure({ playDelayMs: 600 });
  e.setMark();
  e.engine.send('tune', { channelId: sd.id });
  await e.playing('Test SD');
  assert.ok(wait() >= 590 && wait() < 900, 'waited ' + wait());
  // another channel while play() waits: the first one never runs
  e.engine.real.configure({ playDelayMs: 3000 });
  e.engine.send('tune', { channelId: hd.id });
  for (let i = 0; i < 100 && e.engine.real.current().marks.prepared === undefined; i++) await env.sleep(50);
  assert.ok(e.engine.real.current().marks.prepared !== undefined, 'prepared');
  e.engine.real.configure({ playDelayMs: 0 });
  e.setMark();
  e.engine.send('tune', { channelId: sd.id });
  await e.playing('Test SD');
  await env.sleep(1500);
  assert.deepStrictEqual(e.since().filter((m) => m.type === 'firstFrame').map((m) => m.payload.channelId), [sd.id]);
  assert.deepStrictEqual(errorOf(e), []);
}));

test('E3 engine: bufferMs reaches setBufferingParam (per profile, a number, the clamp, 1.5 s)', { skip }, () => withEngine({ engine: { config: { bufferMs: 2000 } } }, async (e) => {
  await e.boot();
  const hd = e.channel('Test HD'), sd = e.channel('Test SD');
  const tuneTo = async (ch) => { e.setMark(); e.engine.send('tune', { channelId: ch.id }); await e.playing(ch.name); };
  await tuneTo(hd);
  assert.deepStrictEqual(e.av.describe().buffering, { PLAYER_BUFFER_FOR_PLAY: 2, PLAYER_BUFFER_FOR_RESUME: 2 });
  assert.strictEqual(e.last('firstFrame').bufferMs, 2000);
  await e.wait((m) => m.type === 'stats', 4000, 'stats');
  assert.strictEqual(e.last('stats').bufferMs, 2000);

  // 1.5 s: AVPlay takes whole seconds (unsigned long): refused, the next whole second is used
  assert.strictEqual(e.engine.real.configure({ bufferMs: 1500 }).bufferMs, 1500);
  await tuneTo(sd);
  assert.deepStrictEqual(e.av.describe().buffering, { PLAYER_BUFFER_FOR_PLAY: 2, PLAYER_BUFFER_FOR_RESUME: 2 });
  const b = e.engine.real.current().buffer;
  assert.strictEqual(b.wantedMs, 1500);
  assert.strictEqual(b.appliedMs, 2000);
  assert.ok(/PLAY 1\.5 s refused \(TypeMismatchError/.test(b.fallback), b.fallback);
  assert.strictEqual(e.last('firstFrame').bufferMs, 2000);

  // a player that takes 1.5 (not known for the TV) gets 1.5
  e.av.setOpts({ fractionalBuffer: true });
  await tuneTo(hd);
  assert.deepStrictEqual(e.av.describe().buffering, { PLAYER_BUFFER_FOR_PLAY: 1.5, PLAYER_BUFFER_FOR_RESUME: 1.5 });
  assert.strictEqual(e.engine.real.current().buffer.appliedMs, 1500);

  // per profile (the default), and the clamp to 1000-10000 ms
  e.engine.real.configure({ bufferMs: { fast: 1000, stable: 2000 } });
  e.engine.send('init', { box: '', profile: 'stable' });
  assert.strictEqual(e.engine.real.options().bufferMs, 2000);
  e.engine.send('init', { box: '', profile: 'fast' });
  assert.strictEqual(e.engine.real.options().bufferMs, 1000);
  assert.strictEqual(e.engine.real.configure({ bufferMs: 300 }).bufferMs, 1000);
  assert.strictEqual(e.engine.real.configure({ bufferMs: 60000 }).bufferMs, 10000);
  await tuneTo(sd);
  assert.deepStrictEqual(e.av.describe().buffering, { PLAYER_BUFFER_FOR_PLAY: 10, PLAYER_BUFFER_FOR_RESUME: 10 });
}));

test('E3 engine: as the app starts it, a tune asks for a PAT with the tuned programme alone and for ADTS sound', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  assert.deepStrictEqual(e.engine.real.current().svcOpts, { psi: 'pat', latm: 'adts' });
  const st = world.svc.status();
  assert.deepStrictEqual([st.tune.psi, st.tune.latm, st.tune.text], ['pat', 'adts', 'pass']);
}));

test('E3 engine: a hello from before the tune that arrives after its answer does not end the tune', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  await env.waitFor(() => world.svc.eventClients.length > 0, 3000, 'the event stream');
  // what the service says in a hello while nothing is tuned
  const early = JSON.stringify({ type: 'hello', seq: world.svc.eventSeq, t: Date.now(), service: 'fritizen-relay', startedAt: world.svc.startedAt,
    box: world.svc.box.host, state: world.svc.stateObject(), facts: null, radioText: null, signal: null, lastError: null });
  assert.strictEqual(JSON.parse(early).state.phase, 'idle');
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.wait((m) => m.type === 'state' && m.payload.phase === 'waitPsi', 8000, 'the answer to the tune');
  for (const c of world.svc.eventClients) c.res.write(early + '\n');
  await e.playing('Test HD');
  await env.sleep(300);
  assert.deepStrictEqual(e.of('error'), []);
  assert.strictEqual(world.box.log('SETUP').length, 1, 'the box is asked once');
}));

test('E3 engine: a session that ended while the event stream was away ends the tune with the next hello', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  const deaf = world.svc.eventClients.splice(0);
  await new Promise((r) => world.svc.stop('no reader', r));
  for (const c of deaf) { try { c.res.socket.destroy(); } catch (x) { /* ignore */ } }
  const m = await e.wait((x) => x.type === 'error', 5000, 'the error');
  assert.strictEqual(m.payload.code, 'NO_DATA');
}));

test('E3 engine: facts missed while the event stream was away come with the next hello, and the track list goes out again', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  const deaf = world.svc.eventClients.splice(0);       // the engine's stream hears nothing: the facts pass it by
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  await e.wait((m) => m.type === 'tracks', 5000, 'the list made without facts');
  assert.strictEqual(e.last('tracks').teletext, false);
  assert.strictEqual(e.last('tracks').update, undefined);
  e.setMark();
  for (const c of deaf) { try { c.res.socket.destroy(); } catch (x) { /* ignore */ } }   // it breaks; the next one begins with a hello
  await e.wait((m) => m.type === 'tracks', 10000, 'the list made anew');
  const again = e.last('tracks');
  assert.strictEqual(again.update, true);
  assert.strictEqual(again.teletext, true);
  assert.strictEqual(again.channelId, e.channel('Test HD').id);
  assert.deepStrictEqual(e.since().filter((m) => m.type === 'error'), []);
  // the same hello once more changes nothing
  e.setMark();
  for (const c of world.svc.eventClients.slice()) { try { c.res.socket.destroy(); } catch (x) { /* ignore */ } }
  await env.sleep(1500);
  assert.deepStrictEqual(e.since().filter((m) => m.type === 'tracks'), []);
}));

test('E3 engine: the fillings of svcTune.fill are the service\'s', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'js', 'engine.js'), 'utf8');
  const { FILL_MODES } = require('../service/lib/fill.js');
  assert.deepStrictEqual(/FILL_MODES = (\[[^\]]*\])/.exec(src)[1].match(/[a-z]+\d?/g), FILL_MODES);
});

test('E3 engine: svcTune { psi, latm, text, fill } goes with every tune; unknown values are left out', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  const radio = e.channel('Test Radio'), hd = e.channel('Test HD');
  const o = e.engine.real.configure({ svcTune: { psi: 'pat', latm: 'adts' } });
  assert.deepStrictEqual(o.svcTune, { psi: 'pat', latm: 'adts' });
  e.engine.send('tune', { channelId: radio.id });
  await e.playing('Test Radio');
  let st = world.svc.status();
  assert.strictEqual(st.tune.psi, 'pat');
  assert.strictEqual(st.tune.latm, 'adts');
  assert.deepStrictEqual(e.engine.real.current().svcOpts, { psi: 'pat', latm: 'adts' });
  assert.deepStrictEqual(e.engine.real.current().svcAnswer, { psi: 'pat', latm: 'adts', text: 'pass', textDropped: [], fill: 'off', reused: false });
  // only latm changes, text 'drop' (Test HD has teletext); psi stays; a bad value is not sent (the service default applies)
  e.engine.real.configure({ svcTune: { latm: 'adts2', text: 'drop', fill: 'es2' } });
  e.setMark();
  e.engine.send('tune', { channelId: hd.id });
  await e.playing('Test HD');
  st = world.svc.status();
  assert.deepStrictEqual([st.tune.psi, st.tune.latm, st.tune.text], ['pat', 'adts2', 'drop']);
  assert.strictEqual(e.engine.real.current().svcAnswer.text, 'drop');
  assert.deepStrictEqual([st.tune.fill, e.engine.real.current().svcAnswer.fill, st.stats.filled > 2097152], ['es2', 'es2', true]);
  assert.ok(st.tune.textDropped && st.tune.textDropped.length >= 1, JSON.stringify(st.tune.textDropped));
  e.engine.real.configure({ svcTune: { psi: 'nonsense', latm: null, text: null, fill: null } });
  e.setMark();
  e.engine.send('tune', { channelId: radio.id });
  await e.playing('Test Radio');
  st = world.svc.status();
  assert.deepStrictEqual([st.tune.psi, st.tune.latm, st.tune.text], ['box', 'pass', 'pass']);
  assert.ok(e.engine.real.log().some((l) => /svcTune\.psi "nonsense" is not one of/.test(l)));
}));

test('E3 engine: init.quickStart (the setting "Schneller umschalten") switches the filling on and off from the next tune on', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  const before = e.engine.real.options().svcTune;
  const hd = e.channel('Test HD'), radio = e.channel('Test Radio');
  const tuned = async (ch, name) => { e.setMark(); e.engine.send('tune', { channelId: ch.id }); await e.playing(name); return world.svc.status(); };
  const init = (quickStart) => e.engine.send('init', Object.assign({ box: '', profile: 'fast' }, quickStart === undefined ? {} : { quickStart }));
  init(true);
  let st = await tuned(hd, 'Test HD');
  assert.deepStrictEqual([st.tune.fill, st.stats.filled > 2097152], ['es2', true]);
  init();                                      // says nothing about it: stays
  st = await tuned(radio, 'Test Radio');
  assert.deepStrictEqual([st.tune.fill, st.stats.filled], ['es2', 0], 'a radio channel has no video to fill');
  init(false);
  st = await tuned(hd, 'Test HD');
  assert.deepStrictEqual([st.tune.fill, st.stats.filled], ['off', 0]);
  assert.deepStrictEqual(e.engine.real.options().svcTune, before);
}));

test('E3 engine: with the recordings, Bayern 1 as ADTS reaches AVPlay as stream type 0x0F', { skip: skip || (env.fixturesDir() ? false : 'no recordings in fixtures/') }, async () => {
  const fx = env.fixturesDir();
  const channels = env.fixtureChannels(fx).filter((c) => c.slug === 'radio-aaclatm-bayern1');
  const world = await env.startWorld({ channels });
  const e = env.startEngine(world, {});
  try {
    await e.boot();
    e.engine.real.configure({ svcTune: { latm: 'adts' } });
    e.engine.send('tune', { channelId: e.channel('Bayern 1').id });
    await e.playing('Bayern 1', 20000);
    const audio = e.av.describe().tracks.filter((t) => t.type === 'AUDIO').map((t) => JSON.parse(t.extra_info));
    assert.deepStrictEqual(audio.map((a) => [a.fourCC, a.fake_stream_type]), [['audio/mpeg', 0x0f]]);
    assert.strictEqual(e.last('tracks').audio.length, 1);
    assert.strictEqual(e.last('tracks').audio[0].avIndex, 0);
    // pass: the box's PMT, stream type 0x11
    e.engine.real.configure({ svcTune: { latm: 'pass' } });
    e.setMark();
    e.engine.send('tune', { channelId: e.channel('Bayern 1').id });
    await e.playing('Bayern 1', 20000);
    const pass = e.av.describe().tracks.filter((t) => t.type === 'AUDIO').map((t) => JSON.parse(t.extra_info));
    assert.deepStrictEqual(pass.map((a) => [a.fourCC, a.fake_stream_type, a.bit_rate]), [['audio/mpeg', 0x11, '0']]);
    assert.deepStrictEqual(e.of('handler-error'), []);
  } finally {
    e.engine.real.close();
    await env.sleep(100);
    await world.close();
  }
});

test('E3 engine: one retry after a failed prepare, on the open session (no second box request)', { skip }, () => withEngine({ engine: { avplay: { failPrepareOnce: true } } }, async (e, world) => {
  await e.boot();
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  assert.deepStrictEqual(errorOf(e), []);
  assert.deepStrictEqual(stateMsgs(e), ['tuning', 'waitPsi', 'waitKeyframe', 'playing']);
  const cur = e.engine.real.current();
  assert.strictEqual(cur.prepRetries, 1);
  assert.strictEqual(cur.retryLog[0].result, 'reopened');
  assert.strictEqual(cur.retryLog[0].stage, 'prepare');
  assert.deepStrictEqual([cur.retryLog[0].answer.status, cur.retryLog[0].answer.reused, cur.retryLog[0].answer.tuneId], [200, true, cur.tuneId]);
  assert.strictEqual(e.last('firstFrame').retries, 1);
  assert.deepStrictEqual(world.methods().filter((m) => m !== 'OPTIONS'), ['SETUP', 'PLAY'], 'the retry did not reach the box');
  const fs2 = e.av.stats();
  assert.deepStrictEqual([fs2.opens, fs2.prepares, fs2.prepareFailed], [2, 2, 1]);
  // the second player reads the same tune
  assert.strictEqual(e.av.describe().url, world.serviceBase + '/av.ts?tune=' + cur.tuneId);
}));

test('E3 engine: a failed prepare without a retry, after the retry, and with the session gone is UNSUPPORTED_FORMAT', { skip }, () => withEngine({ engine: { config: { retryPrepare: 0 }, avplay: { failPrepareOnce: true } } }, async (e, world) => {
  await e.boot();
  const hd = e.channel('Test HD'), sd = e.channel('Test SD');
  e.setMark();
  e.engine.send('tune', { channelId: hd.id });
  await waitPhase(e, 'error');
  assert.deepStrictEqual(errorOf(e).map((x) => [x.code, x.channelId]), [['UNSUPPORTED_FORMAT', hd.id]]);
  assert.ok(/AVPlay prepare: .*prepare failed once/.test(errorOf(e)[0].detail), errorOf(e)[0].detail);

  // every prepare fails: one retry, then the error
  e.engine.real.configure({ retryPrepare: 1 });
  e.av.setOpts({ failPrepare: true });
  e.setMark();
  e.engine.send('tune', { channelId: sd.id });
  await waitPhase(e, 'error');
  assert.strictEqual(errorOf(e)[0].code, 'UNSUPPORTED_FORMAT');
  assert.ok(/\(after 1 retry\)$/.test(errorOf(e)[0].detail), errorOf(e)[0].detail);
  assert.strictEqual(e.engine.real.snapshot().history.slice(-1)[0].prepRetries, 1);

  // the session is gone when the retry asks (the service answers 409 NOT_OPEN)
  e.av.setOpts({ failPrepare: false, failPrepareOnce: true });
  const svc = e.engine.real.service;
  const orig = svc.tune;
  const asked = [];
  svc.tune = (url, o) => {
    asked.push(o || {});
    if (o && o.reuse === 'only') return Promise.resolve({ ok: false, status: 409, json: { ok: false, phase: 'idle', error: { code: 'NOT_OPEN', detail: 'this tune is not open' } }, error: null, ms: 1 });
    return orig(url, o);
  };
  e.setMark();
  e.engine.send('tune', { channelId: hd.id });
  await waitPhase(e, 'error');
  svc.tune = orig;
  assert.strictEqual(errorOf(e)[0].code, 'UNSUPPORTED_FORMAT');
  assert.ok(/retry not possible: NOT_OPEN/.test(errorOf(e)[0].detail), errorOf(e)[0].detail);
  assert.deepStrictEqual(asked.map((o) => o.reuse || null), [null, 'only']);
  assert.ok(world.methods().every((m) => /^(SETUP|PLAY|TEARDOWN|OPTIONS)$/.test(m)));
}));

test('E3 engine: radio to TV after the radio plays', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test Radio').id });
  await e.playing('Test Radio');
  assert.strictEqual(e.last('tracks').video, null);
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  assert.deepStrictEqual(errorOf(e), []);
  assert.deepStrictEqual(stateMsgs(e), ['tuning', 'waitPsi', 'waitKeyframe', 'playing']);
  assert.strictEqual(e.last('tracks').video.codec, 'h264');
  assert.strictEqual(e.engine.real.current().prepRetries, 0);
  assert.deepStrictEqual(world.methods().filter((m) => m !== 'OPTIONS'), ['SETUP', 'PLAY', 'TEARDOWN', 'SETUP', 'PLAY']);
}));

test('E3 engine: radio to TV while the radio still prepares (a fault seen once on the TV, as modelled by the fake)', { skip }, () => withEngine({ engine: { config: { retryPrepare: 0 }, avplay: { failAfterAbortedPrepare: true } } }, async (e) => {
  await e.boot();
  const radio = e.channel('Test Radio'), hd = e.channel('Test HD');
  async function radioThenTv() {
    e.av.setOpts({ prepareDelayMs: 6000 });       // radio prepares for 6 s, as it may take 4-5 s on the TV
    e.setMark();
    e.engine.send('tune', { channelId: radio.id });
    await env.waitFor(() => e.av.getState() === 'IDLE' && e.av.describe() && /av\.ts/.test(e.av.describe().url), 8000, 'radio preparing');
    await env.sleep(300);
    e.av.setOpts({ prepareDelayMs: 0 });
    e.setMark();
    e.engine.send('tune', { channelId: hd.id });  // while the radio still prepares
    await e.wait((m) => m.type === 'state' && m.payload.channelId === hd.id && (m.payload.phase === 'playing' || m.payload.phase === 'error'), 15000, 'Test HD playing or error');
  }
  // without the retry: the user's "Format nicht unterstützt"
  await radioThenTv();
  assert.deepStrictEqual(errorOf(e).map((x) => x.code), ['UNSUPPORTED_FORMAT']);
  assert.ok(e.av.stats().abortedPrepares >= 1);
  // with the retry (the default): the TV channel plays
  e.engine.real.configure({ retryPrepare: 1 });
  await radioThenTv();
  assert.deepStrictEqual(errorOf(e), []);
  assert.strictEqual(e.last('state').phase, 'playing');
  assert.strictEqual(e.engine.real.current().channelId, hd.id);
  assert.strictEqual(e.engine.real.current().prepRetries, 1);
  assert.ok(!e.since().some((m) => m.type === 'firstFrame' && m.payload.channelId === radio.id), 'no picture of the radio');
}));

test('E3 engine: the state message comes before the player is touched (zap, error, service lost)', { skip }, () => withEngine({ world: { channels: moreChannels() }, engine: { config: { pingMs: 300, startTimeoutMs: 4000 } } }, async (e, world) => {
  await e.boot();
  // at every AVPlay stop(): the state messages already delivered to the interface
  const seen = [];
  const origStop = e.av.stop;
  e.av.stop = function () {
    const st = e.msgs.filter((m) => m.type === 'state');
    seen.push(st.length ? st[st.length - 1].payload.phase + ' ' + st[st.length - 1].payload.channelId : null);
    return origStop.apply(this, arguments);
  };
  const hd = e.channel('Test HD'), sd = e.channel('Test SD'), silent = e.channel('Test Stumm');
  e.engine.send('tune', { channelId: hd.id });
  await e.playing('Test HD');
  seen.length = 0;
  e.engine.send('tune', { channelId: sd.id });          // zap
  await e.playing('Test SD');
  assert.strictEqual(seen[0], 'tuning ' + sd.id, JSON.stringify(seen));

  seen.length = 0;
  e.setMark();
  e.engine.send('tune', { channelId: silent.id });      // NO_DATA after 3 s while AVPlay prepares
  await waitPhase(e, 'error', 12000);
  assert.strictEqual(errorOf(e)[0].code, 'NO_DATA');
  await env.sleep(200);
  assert.deepStrictEqual(seen.slice(-1), ['error ' + silent.id], JSON.stringify(seen));

  e.engine.send('tune', { channelId: hd.id });
  await e.playing('Test HD');
  seen.length = 0;
  e.setMark();
  await world.restartService(800);                       // service lost while playing
  await e.playing('Test HD', 15000);
  assert.strictEqual(seen[0], 'tuning ' + hd.id, JSON.stringify(seen));
  e.av.stop = origStop;
}));

test('E3 engine: stop closes the player after the state is out; hiding the page closes it at once', { skip }, () => withEngine({}, async (e) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  e.setMark();
  e.engine.send('stop', {});
  assert.strictEqual(e.av.getState(), 'PLAYING', 'not touched inside send');
  await e.wait((m) => m.type === 'state' && m.payload.phase === 'idle', 2000, 'state idle');
  await env.waitFor(() => e.av.getState() === 'NONE', 2000, 'player closed');
  // a stop whose close is still pending when the page is hidden: closed at once
  e.engine.send('tune', { channelId: e.channel('Test SD').id });
  await e.playing('Test SD');
  e.engine.send('stop', {});
  e.doc.setHidden(true);
  assert.strictEqual(e.av.getState(), 'NONE');
  assert.ok(e.engine.real.log().some((l) => /hidden: player closed at once/.test(l)));
}));

test('E3 engine: the service dies and is started again: same options, restarts counted, playing again', { skip }, () => withEngine({ engine: { config: { pingMs: 300, startTimeoutMs: 4000, bufferMs: 2000, svcTune: { psi: 'pat' } } } }, async (e, world) => {
  await e.boot();
  const hd = e.channel('Test HD');
  e.engine.send('tune', { channelId: hd.id });
  await e.playing('Test HD');
  const before = e.engine.real.current();
  e.engine.real.configure({ bufferMs: 1000, svcTune: { psi: 'box' } });   // the next tune's options, not the restart's
  e.setMark();
  await world.restartService(800);
  await e.playing('Test HD', 15000);
  assert.deepStrictEqual(errorOf(e), []);
  assert.deepStrictEqual(stateMsgs(e).slice(0, 1), ['tuning']);
  const cur = e.engine.real.current();
  assert.strictEqual(cur.restarts, 1);
  assert.strictEqual(cur.restartOf, before.gen);
  assert.deepStrictEqual(cur.svcOpts, { psi: 'pat' });
  assert.strictEqual(cur.bufferMs, 2000);
  assert.strictEqual(world.svc.status().tune.psi, 'pat');
  await e.wait((m) => m.type === 'stats' && m.payload.restarts === 1, 5000, 'stats.restarts 1');
  assert.ok(e.last('stats').svcUp <= 5, 'svcUp of the new service: ' + e.last('stats').svcUp);
  assert.strictEqual(e.engine.real.service.snapshot().restarts, 1);
}));

test('E3 engine: every playback error code the engine reports, each followed by state error', { skip }, () => withEngine({ world: { channels: moreChannels() }, engine: { config: { pingMs: 300, startTimeoutMs: 800, serviceLostFailMs: 1500 } } }, async (e, world) => {
  await e.boot();
  const seen = {};
  async function expect(channelId, code, after) {
    e.setMark();
    e.engine.send('tune', { channelId });
    await waitPhase(e, 'error', 15000);
    const errs = errorOf(e);
    assert.strictEqual(errs.length, 1, JSON.stringify(errs));
    assert.strictEqual(errs[0].code, code);
    assert.strictEqual(errs[0].channelId, channelId);
    const msgs = e.since().filter((m) => m.type === 'error' || m.type === 'state').map((m) => m.type + ':' + (m.payload.code || m.payload.phase));
    assert.deepStrictEqual(msgs.slice(-2), ['error:' + code, 'state:error'], JSON.stringify(msgs));
    if (after) after(errs[0]);
    seen[code] = errs[0].detail;
  }
  await expect('no such id', 'UNKNOWN_CHANNEL');
  await expect(e.channel('Test Belegt').id, 'TUNERS_BUSY');
  await expect(e.channel('Test Stumm').id, 'NO_DATA', (x) => assert.ok(/no RTP/.test(x.detail), x.detail));
  await expect(e.channel('Test Verschlüsselt').id, 'SCRAMBLED', () => assert.strictEqual(e.last('tracks').scrambled, true));
  e.av.setOpts({ failPrepare: true });
  await expect(e.channel('Test HD').id, 'UNSUPPORTED_FORMAT');
  e.av.setOpts({ failPrepare: false });
  await world.killService();
  await expect(e.channel('Test SD').id, 'BOX_UNREACHABLE', (x) => assert.ok(/relay service/.test(x.detail), x.detail));
  await world.restartService(0).catch(() => {});
  assert.deepStrictEqual(Object.keys(seen).sort(), ['BOX_UNREACHABLE', 'NO_DATA', 'SCRAMBLED', 'TUNERS_BUSY', 'UNKNOWN_CHANNEL', 'UNSUPPORTED_FORMAT']);
}));

test('E3 engine: list error codes (NO_CHANNEL_LIST, DVBC_UNAVAILABLE) carry no channel and no state', { skip }, async () => {
  let body = '<html><body>FRITZ!Box Anmeldung</body></html>';
  const lists = http.createServer((req, res) => { res.setHeader('Access-Control-Allow-Origin', '*'); res.end(body); });
  await new Promise((r) => lists.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + lists.address().port + '/';
  try {
    for (const [text, code] of [['<html><body>FRITZ!Box Anmeldung</body></html>', 'NO_CHANNEL_LIST'], ['#EXTM3U\n', 'DVBC_UNAVAILABLE']]) {
      body = text;
      await withEngine({ engine: { config: { listBase: base } } }, async (e) => {
        e.engine.send('init', { box: '', profile: 'fast' });
        e.engine.send('loadChannels', { separate: false, radio: true });
        await e.wait((m) => m.type === 'error', 15000, code);
        await env.sleep(200);
        assert.deepStrictEqual(e.msgs.filter((m) => m.type !== 'stats' && m.type !== 'signal').map((m) => m.type + ':' + (m.payload.code || m.payload.phase) + ':' + m.payload.channelId), ['error:' + code + ':null']);
      });
    }
  } finally {
    await new Promise((r) => lists.close(r));
  }
});

test('E3 engine: tune gap: 2000 ms by default, more allowed, anything lower raised to 2000 ms', { skip }, () => withEngine({ engine: { config: { minTuneGapMs: undefined } } }, async (e, world) => {
  assert.strictEqual(e.engine.real.options().minTuneGapMs, 2000);
  assert.strictEqual(e.engine.real.configure({ minTuneGapMs: 4000 }).minTuneGapMs, 4000);
  assert.strictEqual(e.engine.real.configure({ minTuneGapMs: 2500 }).minTuneGapMs, 2500);
  assert.strictEqual(e.engine.real.configure({ minTuneGapMs: 1500 }).minTuneGapMs, 2000);
  assert.strictEqual(e.engine.real.configure({ minTuneGapMs: 0 }).minTuneGapMs, 2000);
  assert.strictEqual(e.engine.real.configure({ minTuneGapMs: null }).minTuneGapMs, 2000);
  e.engine.send('init', { box: '', profile: 'fast', minTuneGapMs: 4000 });
  assert.strictEqual(e.engine.real.options().minTuneGapMs, 2000, 'the interface does not set it');
  e.engine.real.configure({ minTuneGapMs: 500 });
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test SD').id });
  await e.playing('Test SD');
  const setups = world.box.log('SETUP');
  const gap = setups[1].t - setups[0].t;
  assert.ok(gap >= 1950, 'SETUPs ' + gap + ' ms apart (500 asked for, 2000 the floor)');
  assert.ok(e.last('firstFrame').heldMs > 0, JSON.stringify(e.last('firstFrame')));
}));

test('E3 engine: a service launch made at page load is taken by the first start (no second launch)', { skip }, () => withEngine({ engine: { config: { pingMs: 1000 } } }, async (e, world) => {
  // a second engine on the same world, with an early launch and a tizen that records launches
  const launches = [];
  const tizen = {
    ApplicationControl: function (op) { this.operation = op; },
    application: {
      launchAppControl: (ctl, id, ok) => { launches.push(['appcontrol', id]); setTimeout(ok, 5); },
      launch: (id, ok) => { launches.push(['launch', id]); setTimeout(ok, 5); }
    }
  };
  const createEngine = require('../js/engine.js');
  const early = { at: Date.now() - 40, launch: Promise.resolve([{ how: 'appcontrol', ok: true, error: null, ms: 7, at: Date.now() - 40 }]) };
  const FAKE = require('../dev/fake-tv.js');
  const eng2 = createEngine({ avplay: FAKE.createAvPlay({}), doc: env.fakeDoc(), tizen, early, wasm: fs.readFileSync(env.WASM), config: { serviceBase: world.serviceBase, listBase: world.lists.base, pingMs: 1000 } });
  try {
    await env.waitFor(() => eng2.real.service.isReady(), 5000, 'service ready');
    const s = eng2.real.service.snapshot();
    assert.deepStrictEqual(launches, [], 'no second launch');
    assert.strictEqual(s.launches[0].early, true);
    assert.ok(s.early && s.early.sinceLoadMs >= 40, JSON.stringify(s.early));
    assert.strictEqual(s.starts[0].early, true);
  } finally { eng2.real.close(); }
}));

test('E3 engine: on the TV the service is launched when js/engine.js loads, not with ?engine=mock', () => {
  const root = path.join(__dirname, '..');
  const files = ['js/engine/net.js', 'js/engine/svc.js', 'js/engine.js'].map((f) => fs.readFileSync(path.join(root, f), 'utf8'));
  function load(search, withAv) {
    const launches = [];
    const ctx = {
      setTimeout, clearTimeout, Date, Promise, JSON, Math, console,
      location: { search },
      webapis: withAv ? { avplay: {} } : {},
      tizen: {
        ApplicationControl: function (op) { this.operation = op; },
        application: { launchAppControl: (ctl, id, ok) => { launches.push([ctl.operation, id]); ok(); }, launch: () => {} }
      }
    };
    vm.createContext(ctx);
    for (const src of files) vm.runInContext(src, ctx);
    return { early: ctx.FTV.engineEarly, launches };
  }
  const tv = load('', true);
  assert.ok(tv.early && typeof tv.early.at === 'number' && typeof tv.early.launch.then === 'function');
  assert.deepStrictEqual(tv.launches, [['http://tizen.org/appcontrol/operation/service', 'Fritizen01.Relay']]);
  assert.strictEqual(load('?engine=mock', true).early, null);
  assert.deepStrictEqual(load('?engine=mock', true).launches, []);
  assert.strictEqual(load('', false).early, null, 'no webapis.avplay: not the TV');
});

// ---- the page's key (security review before 1.0; service/test/guard.test.js has the service side)

const KEY = 'page-key-0123456789abcdef';

test('E3 engine: with a service that asks for the page\'s key the engine plays, and nobody else is served', { skip },
  () => withEngine({ world: { svc: { key: 'claim' } }, engine: { config: { serviceKey: KEY } } }, async (e, world) => {
    await e.boot();
    assert.strictEqual(world.svc.key, KEY, 'the engine\'s first request set the key');
    e.engine.send('tune', { channelId: e.channel('Test HD').id });
    await e.playing('Test HD');
    await e.wait((m) => m.type === 'stats', 4000, 'stats');
    // the player was given the stream with the key, and the snapshot does not show it
    const opened = e.av.calls().filter((c) => c[1] === 'open').map((c) => c[2][0]);
    assert.ok(opened.length >= 1 && opened.every((u) => u.endsWith('&k=' + KEY)), JSON.stringify(opened));
    assert.ok(!JSON.stringify(e.engine.real.snapshot()).includes(KEY), 'no key in the snapshot');
    assert.ok(!e.engine.real.log().join('\n').includes(KEY), 'no key in the engine log');
    assert.ok(!world.svc.logRing.lines.join('\n').includes(KEY), 'no key in the service log');
    // another client of the same host: nothing, with or without a key of its own
    const ask = (p) => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: world.port, path: p }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    for (const p of ['/status', '/log', '/events', '/av.ts', '/status?k=someone-elses-key-0123']) assert.strictEqual(await ask(p), 403, p);
    assert.strictEqual(await ask('/status?k=' + KEY), 200);
  }));

test('E3 engine: a service that holds another key answers nothing; the engine reports it as its service not answering', { skip },
  () => withEngine({ world: { svc: { key: 'the-key-of-someone-else-01' } }, engine: { config: { serviceKey: KEY, serviceWaitMs: 1500 } } }, async (e) => {
    e.engine.send('init', { box: '', profile: 'fast' });
    e.engine.send('loadChannels', { separate: false, radio: true });
    await e.wait((m) => m.type === 'channels' || m.type === 'error', 15000, 'channels or error');
    e.setMark();
    const ch = e.last('channels');
    assert.ok(ch && ch.channels.length > 0, 'the list comes from the box, not from the service');
    e.engine.send('tune', { channelId: e.channel('Test HD').id });
    const err = await e.wait((m) => m.type === 'error', 30000, 'an error');
    assert.strictEqual(err.payload.code, 'BOX_UNREACHABLE');
    assert.match(err.payload.detail, /service/i);
  }));
