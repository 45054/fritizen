// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// When a subtitle is due (subtitleDue() and pictureLag() in js/engine.js): the real engine with a
// stand-in player, service and worker, and two clocks run by hand: the time of day (which somebody may set)
// and the monotonic one. What is done with the answer: test/subtitles.test.js.
const test = require('node:test');
const assert = require('node:assert');
global.self = global;
const FTV = global.FTV = {};
const createEngine = require('../js/engine.js');

const WRAP = 8589934592 / 90;
const LEAD = 600;              // a subtitle's stamp arrives this long before its picture is on the screen
const tick = () => new Promise((r) => setTimeout(r, 5));

// A channel that plays since `wall` 1e12, whose keyframe had the stamp `start` (ms).
async function playing(start, config) {
  const r = { wall: 1e12, mono: 5e5, player: { nHolds: 1, holdMs: 0 }, clock: 40, on: false };
  const none = () => {};
  FTV.createServiceClient = (d) => { r.event = d.onEvent; return { isReady: () => true, start: none, stop: none, close: none, wake: none, box: () => '192.168.178.1', url: (p) => p, restarts: () => 0,
    snapshot: () => null, tune: () => Promise.resolve({ ok: true, status: 200, json: { ok: true, tuneId: 1, phase: 'playing' } }) }; };
  FTV.createAvPlayer = () => ({ ensureObject: none, isOpen: () => false, setDisplay: () => null, stop: () => ({}), display: none, generation: () => 1, currentTime: () => r.clock,
    snapshot: () => Object.assign({ gen: 1, buffer: { appliedMs: 1000 } }, r.player), start: (url, o, cb) => { r.say = cb; return 1; } });
  FTV.createSubtitles = (d) => { r.subs = d; return { start: none, page: none, clear: none, stop: none, snapshot: () => ({ on: r.on }) }; };
  FTV.createTeletext = () => ({ end: none, tune: none, subs: () => true, snapshot: none, view: none });
  function Worker() { this.terminate = none; }
  Worker.prototype.postMessage = function (m) {
    const c = { id: 'c1', num: 1, name: 'Eins', short: 'Eins', kind: 'tv', mux: 'm', url: 'rtsp://192.168.178.1:554/?freq=330' };
    const result = m.type === 'plan' ? { steps: [] } : m.type === 'build' ? { channels: [c], lists: { all: ['c1'] }, muxes: 1 } : {};
    setTimeout(() => this.onmessage({ data: { type: 'reply', id: m.id, ok: true, result } }), 0);
  };
  const e = r.engine = createEngine({ avplay: {}, Worker, wasm: new ArrayBuffer(8), tizen: null, doc: null, network: null, navigator: null, win: null, keep: null, raf: null,
    now: () => r.wall, mono: () => r.mono, config: config || {} });
  await new Promise((ok) => { e.on('channels', ok); e.send('loadChannels', {}); });
  e.send('tune', { channelId: 'c1' });
  await tick();
  r.say('running', { playAt: r.wall, runAt: r.wall, runMono: r.mono, runClock: r.clock, by: 'getCurrentTime', prepareMs: 0 });
  r.begin = r.mono;
  // ms go by, the player's clock with them unless it stands
  r.go = (ms, stands) => { r.wall += ms; r.mono += ms; if (!stands) r.clock += ms; };
  r.stats = (missingMs) => r.event({ type: 'stats', tuneId: 1, timing: { startPts: { reader: start }, pids: [{ kind: 'video' }, { kind: 'audio', missingMs: missingMs || 0 }] } });
  r.stats();
  // A subtitle that arrives now and whose picture comes in LEAD ms, while the picture on the screen
  // is `behind` ms behind a player that never stopped: -> how late it would be shown, and by what
  // that was reckoned
  r.due = (behind) => {
    const at = r.subs.now(), pts = (start + (r.mono - r.begin) + LEAD - (behind || 0)) % WRAP, d = r.subs.due(pts, at);
    return [Math.round(d.at - at - LEAD), d.by];
  };
  return r;
}

test('due: by the time stamps for as long as a channel plays, over every wrap of them', async () => {
  for (const start of [5000, WRAP - 1000, WRAP / 2]) {
    const r = await playing(start);
    for (const h of [0, 1, 13, 13.25, 13.3, 20, 26.4, 26.5, 26.6, 30, 39.8, 53.1, 100]) {
      r.go(h * 3600e3 - (r.mono - r.begin));
      assert.deepStrictEqual(r.due(), [0, 'pts'], h + ' h, start ' + start);
    }
    // stamps that belong to nothing here: the rough value
    assert.strictEqual(r.subs.due(start + 3600e3, r.subs.now()).by, 'buffer');
    r.engine.real.close();
  }
});

test('due: DVB subtitles that come long before their picture, after any holds; the rough value counts the holds too', async () => {
  for (const ahead of [1800, 5600, 7500]) for (const holdMs of [0, 2500, 4000, 12000]) {
    const r = await playing(5000);
    r.go(60000);
    r.player.holdMs = holdMs;
    const at = r.subs.now(), pts = 5000 + (r.mono - r.begin) + ahead, d = r.subs.due(pts, at, 3500);
    assert.deepStrictEqual([Math.round(d.at - at), d.by], [ahead + holdMs, 'pts'], ahead + ' ms ahead, held ' + holdMs);
    for (const none of [null, 5000 + 3600e3, 5000 + 60000 + 14000, 5000 + 60000 - holdMs - 3000]) {
      const b = r.subs.due(none, at, 3500);
      assert.deepStrictEqual([b.at - at, b.by], [3500 + 1000 + holdMs, 'buffer'], 'stamps that began anew: ' + none + ', held ' + holdMs);
    }
    r.engine.real.close();
  }
});

test('due: a clock of the TV that is set makes no difference', async () => {
  for (const step of [3600e3, -3600e3, 5000, -1500]) {
    const r = await playing(5000);
    r.go(60000);
    r.wall += step;
    assert.deepStrictEqual(r.due(), [0, 'pts'], 'set by ' + step);
    r.engine.real.close();
  }
});

// A gap of 4 s in the arrival, during which the player stands. lost: the pictures of the gap are gone,
// the stamps go on 4 s further; jumps: the player goes on with the new ones at once, and its clock with them.
async function gap(config, lost, jumps) {
  const r = await playing(5000, config);
  r.go(10000);
  r.go(4000, true);
  r.player.holdMs = 4000;
  if (lost && jumps) r.clock += 4000;
  r.go(1000);
  const late = r.due(lost && jumps ? 0 : 4000);
  r.engine.real.close();
  return late;
}

test('due after a gap: data that came late is counted once in both readings; for lost data they differ', async () => {
  for (const subsLag of ['holds', 'clock']) {
    assert.deepStrictEqual(await gap({ subsLag }, false, false), [0, 'pts'], subsLag + ': only late');
    assert.deepStrictEqual(await gap({ subsLag }, true, false), [0, 'pts'], subsLag + ': lost, the player waits for the stamps');
  }
  assert.deepStrictEqual(await gap({ subsLag: 'clock' }, true, true), [0, 'pts'], 'lost, the player goes on at once');
  assert.deepStrictEqual(await gap({}, true, true), [4000, 'pts'], 'the same by the holds: late by the gap (docs/known-issues.md, issue 4)');
});

test('snapshot: the player\'s clock, its holds and what is missing in the stream, on both sides of a gap', async () => {
  const r = await playing(5000);
  const points = () => r.engine.real.snapshot().subtitleClock.points;
  r.go(1000); r.stats();
  assert.deepStrictEqual(points(), [], 'not without subtitles');
  r.on = true;
  for (let i = 0; i < 5; i++) { r.go(1000); r.stats(); }
  assert.deepStrictEqual(points(), [{ ms: 2000, clock: 2000, holdMs: 0, missingMs: 0 }]);
  r.go(1000, true); r.player.holdMs = 1000; r.stats(1020);
  r.clock += 1000; r.go(1000); r.stats(1020);
  r.go(1000); r.stats(1020);
  assert.deepStrictEqual(points().slice(1), [{ ms: 6000, clock: 6000, holdMs: 0, missingMs: 0 }, { ms: 7000, clock: 6000, holdMs: 1000, missingMs: 1020 },
    { ms: 8000, clock: 8000, holdMs: 1000, missingMs: 1020 }]);
  assert.strictEqual(r.engine.real.snapshot().subtitleClock.lag, 'holds');
  for (let i = 0; i < 100; i++) { r.go(1000, i % 2); r.stats(1020); }
  assert.strictEqual(points().length, 40);
  r.engine.real.close();
});

test('player: a hold is measured with the monotonic clock', () => {
  delete FTV.createAvPlayer;
  delete require.cache[require.resolve('../js/engine/avplayer.js')];
  const create = require('../js/engine/avplayer.js');
  let wall = 1e12, mono = 100, l = null, ready = null;
  const av = {};
  ['open', 'stop', 'close', 'setDisplayRect', 'setDisplayMethod', 'setBufferingParam', 'play'].forEach((k) => { av[k] = () => {}; });
  Object.assign(av, { setListener: (x) => { l = x; }, prepareAsync: (ok) => { ready = ok; }, getTotalTrackInfo: () => [], getCurrentTime: () => 0 });
  const heard = [];
  const p = create({ avplay: () => av, doc: null, env: { setTimeout: () => 1, clearTimeout: () => {} }, now: () => wall, mono: () => mono, log: () => {}, net: { errText: String }, hide: String });
  p.start('u', { bufferMs: 1000 }, (kind, d) => heard.push([kind, d]));
  ready();
  mono = 1000; l.oncurrentplaytime(0); l.oncurrentplaytime(500);
  const run = heard.find((h) => h[0] === 'running')[1];
  assert.deepStrictEqual([run.runMono, run.runClock], [1000, 500]);
  l.onbufferingstart(); wall -= 3600e3; mono += 700;
  assert.strictEqual(p.snapshot().holdOpenMs, 700);
  l.onbufferingcomplete();
  assert.deepStrictEqual([p.snapshot().holdMs, p.snapshot().holds], [700, [[900, 1600]]]);
});
