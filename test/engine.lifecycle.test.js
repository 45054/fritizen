// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Work package E3 (step 6) on the PC: the lifecycle rows of docs/architecture.md §6 with the real engine
// (js/engine.js) against the relay service on a fake box and the fake AVPlay and fake
// webapis.network (dev/fake-tv.js): hide frees the tuner within 0.5 s and the return tunes the
// last channel again; network loss gives NETWORK_DOWN and the channel comes back by itself; a
// keep-alive that outlives the box's session timeout many times; the page ended by force (a held
// Back) leaves no session longer than the service's own clean-up. Service death and restart:
// test/engine.e3.test.js; a service killed hard (no TEARDOWN): service/test/cleanup.test.js.
// Skipped without wasm/channel_core.wasm (`make core`).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const env = require('./engine.env.js');
const FAKE = require('../dev/fake-tv.js');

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

const errorOf = (e) => e.since().filter((m) => m.type === 'error').map((m) => m.payload);
const stateMsgs = (e) => e.since().filter((m) => m.type === 'state').map((m) => m.payload.phase);
const boxAfter = (world, t) => world.box.log().filter((r) => r.t >= t && r.method !== 'OPTIONS');
// the box back: answers again, sends again (stall() and stopAnswering() of the fake box undone)
function boxBack(world) { world.box.mute = {}; world.box.resume(); }

test('channel list by the operator\'s numbers: `order` only when asked for; without known numbers the order of the box', { skip }, () => withEngine({}, async (e) => {
  const plain = await e.boot();
  assert.deepStrictEqual(Object.keys(plain).sort(), ['channels', 'lists']);
  e.setMark();
  e.engine.send('loadChannels', { separate: false, radio: true, numbers: true });
  const m = (await e.wait((x) => x.type === 'channels', 15000, 'channels')).payload;
  assert.deepStrictEqual(m.order, { applied: false, numbers: 0, unread: m.channels.length });
  assert.deepStrictEqual([m.channels, m.lists], [plain.channels, plain.lists]);
}));

test('E3 lifecycle: hide frees the tuner within 0.5 s (TEARDOWN at the box); the return tunes the last channel again', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  const hd = e.channel('Test HD');
  e.engine.send('tune', { channelId: hd.id });
  await e.playing('Test HD');
  e.setMark();
  const t0 = Date.now();
  e.doc.setHidden(true);
  assert.strictEqual(e.av.getState(), 'NONE', 'the player is closed at once');
  await env.waitFor(() => world.box.log('TEARDOWN').some((r) => r.t >= t0), 2000, 'TEARDOWN at the box');
  const teardownMs = world.box.log('TEARDOWN').find((r) => r.t >= t0).t - t0;
  assert.ok(teardownMs <= 500, 'TEARDOWN ' + teardownMs + ' ms after the hide');
  assert.deepStrictEqual(world.box.openSessions(), []);
  assert.deepStrictEqual(stateMsgs(e), ['idle']);
  await env.sleep(800);
  e.setMark();
  e.doc.setHidden(false);
  await e.playing('Test HD');
  assert.deepStrictEqual(stateMsgs(e), ['tuning', 'waitPsi', 'waitKeyframe', 'playing']);
  assert.deepStrictEqual(errorOf(e), []);
  assert.deepStrictEqual(boxAfter(world, t0).map((r) => r.method), ['TEARDOWN', 'SETUP', 'PLAY']);
}));

test('E3 lifecycle: hide during a tune that waits for the tune gap: no SETUP at all; the return tunes it', { skip }, () => withEngine({ engine: { config: { minTuneGapMs: 2000 } } }, async (e, world) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  const t0 = Date.now();
  e.engine.send('tune', { channelId: e.channel('Test SD').id });   // within the 2 s gap: waits
  await env.sleep(200);
  e.doc.setHidden(true);
  await env.sleep(2500);
  assert.deepStrictEqual(boxAfter(world, t0).map((r) => r.method), ['TEARDOWN'], 'only the stop of the playing channel');
  e.setMark();
  e.doc.setHidden(false);
  await e.playing('Test SD');
  assert.deepStrictEqual(errorOf(e), []);
}));

test('E3 lifecycle: network loss while playing: NETWORK_DOWN when the platform and the service agree; back by itself', { skip }, () => {
  const network = FAKE.createNetwork({ up: true });
  return withEngine({ world: { svc: { noDataMs: 1500 } }, engine: { network, config: { netPollMs: 300, netResumeDelayMs: 300 } } }, async (e, world) => {
    await e.boot();
    const hd = e.channel('Test HD');
    e.engine.send('tune', { channelId: hd.id });
    await e.playing('Test HD');
    assert.strictEqual(network.listeners(), 1, 'the engine listens to webapis.network');
    e.setMark();
    world.box.stall();
    world.box.stopAnswering();
    network.set(false);
    await e.wait((m) => m.type === 'error', 8000, 'the error');
    const err = errorOf(e);
    assert.deepStrictEqual(err.map((x) => [x.code, x.channelId]), [['NETWORK_DOWN', hd.id]]);
    assert.ok(/no data from the box .* and network state 5/.test(err[0].detail), err[0].detail);
    await e.wait((m) => m.type === 'state' && m.payload.phase === 'error', 2000, 'state error');
    assert.strictEqual(e.engine.real.snapshot().network.up, false);
    await env.sleep(1000);
    e.setMark();
    boxBack(world);
    network.set(true);
    await e.playing('Test HD', 20000);
    assert.deepStrictEqual(stateMsgs(e).slice(0, 1), ['tuning'], 'the store clears NETWORK_DOWN on this tuning');
    assert.deepStrictEqual(errorOf(e), []);
    assert.strictEqual(e.engine.real.snapshot().network.resumes, 1);
  });
});

test('E3 lifecycle: network loss found by a failing tune (no platform event): NETWORK_DOWN; back by asking the platform', { skip }, () => {
  const network = FAKE.createNetwork({ up: true });
  return withEngine({ engine: { network, config: { netPollMs: 300, netResumeDelayMs: 300 } } }, async (e, world) => {
    await e.boot();
    const sd = e.channel('Test SD');
    world.box.stopAnswering(['SETUP']);
    network.set(false, { silent: true });
    e.setMark();
    e.engine.send('tune', { channelId: sd.id });
    await e.wait((m) => m.type === 'error', 10000, 'the error');
    const err = errorOf(e);
    assert.deepStrictEqual(err.map((x) => x.code), ['NETWORK_DOWN']);
    assert.ok(/^BOX_UNREACHABLE \(.*\) and the platform reports no network \(isConnectedToGateway\)/.test(err[0].detail), err[0].detail);
    e.setMark();
    world.box.mute = {};
    network.set(true, { silent: true });
    await e.playing('Test SD', 15000);
    assert.deepStrictEqual(errorOf(e), []);
  });
});

test('E3 lifecycle: a platform loss report while data still flows stops nothing; without a platform API a loss stays NO_DATA', { skip }, async () => {
  const network = FAKE.createNetwork({ up: true });
  await withEngine({ engine: { network } }, async (e) => {
    await e.boot();
    e.engine.send('tune', { channelId: e.channel('Test HD').id });
    await e.playing('Test HD');
    e.setMark();
    network.set(false);
    await env.sleep(3000);
    assert.deepStrictEqual(errorOf(e), []);
    assert.strictEqual(e.av.getState(), 'PLAYING');
    assert.ok(e.since().some((m) => m.type === 'stats'), 'stats keep coming');
    network.set(true);
  });
  await withEngine({ world: { svc: { noDataMs: 1000, stallTeardownMs: 2000 } } }, async (e, world) => {
    await e.boot();
    e.engine.send('tune', { channelId: e.channel('Test HD').id });
    await e.playing('Test HD');
    e.setMark();
    world.box.stall();
    await e.wait((m) => m.type === 'error', 10000, 'the error');
    assert.deepStrictEqual(errorOf(e).map((x) => x.code), ['NO_DATA']);
    assert.strictEqual(e.engine.real.snapshot().network.api, false);
  });
});

test('E3 lifecycle: a stop while the network is down ends the automatic return', { skip }, () => {
  const network = FAKE.createNetwork({ up: true });
  return withEngine({ engine: { network, config: { netPollMs: 300, netResumeDelayMs: 300 } } }, async (e, world) => {
    await e.boot();
    world.box.stopAnswering(['SETUP']);
    network.set(false, { silent: true });
    e.engine.send('tune', { channelId: e.channel('Test SD').id });
    await e.wait((m) => m.type === 'error' && m.payload.code === 'NETWORK_DOWN', 10000, 'NETWORK_DOWN');
    e.setMark();
    e.engine.send('stop', {});
    world.box.mute = {};
    network.set(true);
    await env.sleep(2000);
    assert.deepStrictEqual(stateMsgs(e), ['idle']);
    assert.strictEqual(e.engine.real.snapshot().network.resumes, 0);
  });
});

test('E3 lifecycle: keep-alive: one session plays on far past the box\'s session timeout (OPTIONS with the session)', { skip }, () => withEngine({ world: { svc: { keepaliveMs: 1000 }, box: { sessionTimeoutMs: 2500 } } }, async (e, world) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  e.setMark();
  const t0 = Date.now();
  await env.sleep(12000);   // almost 5 box session timeouts
  const opts = world.box.log('OPTIONS').filter((r) => r.t >= t0);
  assert.ok(opts.length >= 10, opts.length + ' keep-alives');
  assert.ok(opts.every((r) => r.session), 'every keep-alive carries the session');
  assert.strictEqual(world.box.openSessions().length, 1);
  assert.deepStrictEqual(boxAfter(world, t0), [], 'no new SETUP, no TEARDOWN');
  assert.deepStrictEqual(errorOf(e), []);
  const stats = e.since().filter((m) => m.type === 'stats').map((m) => m.payload);
  assert.ok(stats.length >= 10 && stats[stats.length - 1].kbps > 0, 'stats ' + stats.length);
  assert.strictEqual(stats[stats.length - 1].rtpLoss, 0);
}));

test('E3 lifecycle: the page ended by force (no stop): the service tears the session down when the player\'s reader is gone', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  // what the platform does to an app ended at once: no POST /stop, the page's requests and the
  // player's HTTP read end
  const t0 = Date.now();
  e.engine.real.service.close();
  e.av.stop();
  e.av.close();
  await env.waitFor(() => world.box.log('TEARDOWN').some((r) => r.t >= t0), 8000, 'TEARDOWN at the box');
  const ms = world.box.log('TEARDOWN').find((r) => r.t >= t0).t - t0;
  assert.ok(ms <= 4000 + 500 + 400, 'TEARDOWN ' + ms + ' ms after the end (readerGoneMs 4000 + checkMs 500)');
  assert.ok(ms >= 3500, 'not before the reader-gone time: ' + ms);
  assert.deepStrictEqual(world.box.openSessions(), []);
  // the service says so once the box has answered the TEARDOWN
  await env.waitFor(() => /reader gone/.test(world.svc.status().state.reason || ''), 2000, 'the state "reader gone", not ' + world.svc.status().state.reason);
}));

test('E3 lifecycle: the page ended by force while the player\'s connection stays open: the page-silent rule ends the session', { skip }, () => withEngine({ world: { svc: { pageSilentMs: 2500 } } }, async (e, world) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  const t0 = Date.now();
  e.engine.real.service.close();   // the page is silent; AVPlay still reads
  await env.waitFor(() => world.box.log('TEARDOWN').some((r) => r.t >= t0), 8000, 'TEARDOWN at the box');
  const ms = world.box.log('TEARDOWN').find((r) => r.t >= t0).t - t0;
  assert.ok(ms <= 2500 + 500 + 400, 'TEARDOWN ' + ms + ' ms after the page went silent (pageSilentMs 2500 + checkMs 500)');
  // the service says so once the box has answered the TEARDOWN
  await env.waitFor(() => /page silent/.test(world.svc.status().state.reason || ''), 2000, 'the state "page silent", not ' + world.svc.status().state.reason);
}));

// ---- the service ends itself while a channel plays (the order of events recorded on the TV)
//
// The world replays what the TV showed (test/engine.env.js, quit 'tv'): POST /quit, the service
// tears the session down, says state idle "shutdown: ..." on its event stream and ends it; for
// 1.1 s it still answers with its old start time in state idle (a new /events gets a hello in
// that state), then every connection is reset; a new service comes only after a launch (the
// tizen stand-in asks the world), 300 ms late. The engine failed that tune with NO_DATA on the TV.

async function withQuit(o, fn) {
  const world = await env.startWorld(Object.assign({ quit: 'tv' }, o.world || {}));
  await world.late(300);
  const e = env.startEngine(world, { tizen: world.tizen(), config: Object.assign({ pingMs: 1000 }, o.config || {}) });
  try {
    await e.boot();
    await fn(e, world);
    assert.deepStrictEqual(e.of('handler-error'), []);
  } catch (err) {
    err.message += '\n--- engine log\n' + e.engine.real.log().slice(-60).join('\n');
    throw err;
  } finally {
    e.engine.real.close();
    await env.sleep(100);
    await world.close();
  }
}
const statusOf = (world) => fetch(world.serviceBase + '/status').then((r) => r.json(), () => null).catch(() => null);
// the phases after the mark: only the way to a picture, no error, no idle
function onlyTuning(e) {
  const bad = stateMsgs(e).filter((p) => ['tuning', 'waitPsi', 'waitKeyframe', 'playing'].indexOf(p) < 0);
  assert.deepStrictEqual(bad, [], 'phases ' + stateMsgs(e).join(' '));
}

test('E3 lifecycle: the service quits while a channel plays (it answers on for 1.1 s, as on the TV): started again, the channel again, no error', { skip }, () => withQuit({}, async (e, world) => {
  const hd = e.channel('Test HD');
  e.engine.send('tune', { channelId: hd.id });
  await e.playing('Test HD');
  const svc = e.engine.real.service;
  const before = svc.startedAt();
  e.setMark();
  const q0 = Date.now();
  const q = await svc.quit('test: the service quits');
  assert.strictEqual(q.status, 200);
  // the replay: the ending service is still readable, with its old start time, in state idle
  await env.sleep(300);
  const st = await statusOf(world);
  assert.ok(st && st.startedAt === before, 'the ending service answers with its old start time: ' + JSON.stringify(st && st.startedAt));
  assert.strictEqual(st.state.phase, 'idle');
  assert.match(st.state.reason, /^shutdown/);
  assert.ok(svc.ending(), 'the client knows it ends');
  await e.playing('Test HD', 15000);
  const backMs = Date.now() - q0;
  assert.deepStrictEqual(errorOf(e), []);
  onlyTuning(e);
  const snap = svc.snapshot();
  assert.strictEqual(snap.restarts, 1);
  assert.notStrictEqual(snap.startedAt, before);
  const end = snap.endings[snap.endings.length - 1];
  assert.match(end.how, /^gone/, JSON.stringify(end));
  assert.ok(end.goneAfterMs >= 1500 && end.goneAfterMs < 3000, 'counted as gone ' + end.goneAfterMs + ' ms after it said it ends');
  assert.ok(end.oldAnswers >= 1, 'answers with the old start time did not count: ' + end.oldAnswers);
  // the launch came after the old service was gone, and only one
  const E = world.endings[0];
  const asks = world.lateInfo.asks.filter((a) => a.at >= q0);
  assert.strictEqual(asks.length, 1, JSON.stringify(asks));
  assert.ok(asks[0].at >= E.goneAt, 'launched ' + (asks[0].at - E.goneAt) + ' ms after the old one was gone');
  assert.ok(backMs < 8000, 'playing again ' + backMs + ' ms after the quit');
  assert.deepStrictEqual(world.box.openSessions().length, 1);
  assert.ok(e.engine.real.log().some((l) => /service ends \(shutdown/.test(l)));
}));

test('E3 lifecycle: the shutdown is read from the hello of a stream opened meanwhile (its state event was missed): no NO_DATA, the channel again', { skip }, () => withQuit({}, async (e, world) => {
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  const svc = e.engine.real.service;
  e.setMark();
  // the engine's stream hears nothing more (as if it died just before): the shutdown's state
  // event does not reach it; its connection is reset afterwards
  const clients = world.svc.eventClients.splice(0);
  await svc.quit('test: state event missed');
  await env.sleep(50);
  for (const c of clients) { try { c.res.socket.destroy(); } catch (x) { /* ignore */ } }
  await e.playing('Test HD', 15000);
  assert.deepStrictEqual(errorOf(e), []);
  onlyTuning(e);
  const log = e.engine.real.log();
  assert.ok(log.some((l) => /service: ending \(shutdown/.test(l)), 'the client saw the shutdown in a hello');
  assert.ok(!log.some((l) => /ended by the service/.test(l)), 'no "session ended by the service"');
  assert.strictEqual(svc.snapshot().restarts, 1);
}));

test('E3 lifecycle: a launch lost while the old service still answers: the next launch brings it back, no error', { skip }, () => withQuit({ world: { quitLingerMs: 2500, askWhileEnding: 'drop' }, config: { startTimeoutMs: 2500 } }, async (e, world) => {
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  e.setMark();
  const q0 = Date.now();
  await e.engine.real.service.quit('test: slow end');
  await e.playing('Test HD', 20000);
  assert.deepStrictEqual(errorOf(e), []);
  onlyTuning(e);
  const asks = world.lateInfo.asks.filter((a) => a.at >= q0);
  assert.ok(asks.length >= 2 && asks[0].ending && !asks[asks.length - 1].ending, 'first launch lost, a later one started it: ' + JSON.stringify(asks));
  assert.strictEqual(e.engine.real.service.snapshot().restarts, 1);
}));

// A service that needs seconds to start holds the first request back: the engine's 2 s count from
// when it left, not from when it was asked for (the service's own gap is at its floor of 1.5 s,
// below the engine's, so the box shows the engine's).
async function withLateService(fn) {
  const world = await env.startWorld({ svc: { minTuneGapMs: 0 } });
  await world.late(3000);
  const e = env.startEngine(world, { tizen: world.tizen(), config: { minTuneGapMs: 2000 } });
  try {
    await e.boot();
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

test('E3 lifecycle: the tune gap counts from the request that left, not from before the service was ready', { skip }, () => withLateService(async (e, world) => {
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await env.waitFor(() => world.box.log('SETUP').length === 1, 10000, 'the first SETUP');
  e.engine.send('tune', { channelId: e.channel('Test SD').id });
  await env.waitFor(() => world.box.log('SETUP').length === 2, 10000, 'the second SETUP');
  const setups = world.box.log('SETUP');
  const gap = setups[1].t - setups[0].t;
  assert.ok(gap >= 1950, 'SETUPs ' + gap + ' ms apart');
}));

test('E3 lifecycle: the same for the sweep\'s first tune of a multiplex', { skip }, () => withLateService(async (e, world) => {
  e.engine.send('sweep', { action: 'start' });
  await env.waitFor(() => world.box.log('SETUP').length === 1, 10000, 'the sweep\'s SETUP');
  e.engine.send('tune', { channelId: e.channel('Test SD').id });
  await env.waitFor(() => world.box.log('SETUP').length === 2, 10000, 'the second SETUP');
  const setups = world.box.log('SETUP');
  const gap = setups[1].t - setups[0].t;
  assert.ok(gap >= 1950, 'SETUPs ' + gap + ' ms apart');
}));
