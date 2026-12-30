// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Day boundaries of the generated programmes depend on the local time zone; pin it.
process.env.TZ = 'UTC';

const test = require('node:test');
const assert = require('node:assert');
const createMockEngine = require('../js/engine.mock.js');

const T0 = Date.UTC(2026, 11, 17, 20, 7, 0);
const OUT_TYPES = ['channels', 'state', 'tracks', 'firstFrame', 'epg', 'signal', 'stats', 'error', 'sweepProgress', 'radiotext', 'subtitle', 'subtitleNext'];

// ---- fake clock and timers, fixed random

function makeEnv(opts) {
  opts = opts || {};
  let t = opts.start === undefined ? T0 : opts.start;
  let seq = 0;
  const pending = [];
  const env = {
    rand: opts.random === undefined ? 0 : opts.random,
    log: [],
    now: () => t,
    pending: () => pending.length,
    advance(ms) {
      const target = t + ms;
      for (;;) {
        let best = -1;
        for (let i = 0; i < pending.length; i++) {
          if (pending[i].at <= target &&
              (best < 0 || pending[i].at < pending[best].at ||
               (pending[i].at === pending[best].at && pending[i].seq < pending[best].seq))) best = i;
        }
        if (best < 0) break;
        const job = pending.splice(best, 1)[0];
        t = job.at;
        job.fn();
      }
      t = target;
    }
  };
  env.engine = createMockEngine({
    now: () => t,
    setTimeout: (fn, ms) => { const id = ++seq; pending.push({ id, seq: id, at: t + ms, fn }); return id; },
    clearTimeout: (id) => { const i = pending.findIndex((p) => p.id === id); if (i >= 0) pending.splice(i, 1); },
    random: () => env.rand
  });
  OUT_TYPES.forEach((type) => env.engine.on(type, (payload) => env.log.push({ type, payload, t })));
  env.of = (type) => env.log.filter((m) => m.type === type).map((m) => m.payload);
  env.clearLog = () => { env.log.length = 0; };
  return env;
}

// ---- shape checker for the documented messages

const isStr = (v) => typeof v === 'string';
const optional = (check) => Object.assign((v) => check(v), { optional: true });
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isBool = (v) => typeof v === 'boolean';
const isArr = (f) => (v) => Array.isArray(v) && v.every(f);
const orNull = (f) => (v) => v === null || f(v);
const oneOf = (...vals) => (v) => vals.indexOf(v) >= 0;

const Channel = { id: isStr, num: isNum, name: isStr, short: (v) => isStr(v) && v.length <= 7, kind: oneOf('hd', 'sd', 'radio'), mux: (v) => /^\d+\/dvbc\/\w+\/\d+$/.test(v), enc: isBool, logo: isArr(isStr) };
const Marks = { subs: isBool, ad: isBool, surround: isBool, age: isNum, genre: isNum };       // each only when there is something to say
const Programme = { start: isNum, end: isNum, title: isStr, desc: isStr };
const isProgramme = (e) => {
  const marks = e.marks, rest = Object.assign({}, e);
  delete rest.marks;
  return shapeErrors(rest, Programme).length === 0 &&
    (marks === undefined || (Object.keys(marks).length > 0 && Object.keys(marks).every((k) => Marks[k] && Marks[k](marks[k]) && marks[k])));
};

const SHAPES = {
  channels: { channels: isArr((c) => shapeErrors(c, Channel).length === 0), lists: (l) => shapeErrors(l, { all: isArr(isStr), hd: isArr(isStr), sd: isArr(isStr), radio: isArr(isStr) }).length === 0 },
  state: { phase: oneOf('idle', 'tuning', 'waitPsi', 'waitKeyframe', 'playing', 'paused', 'error'), channelId: orNull(isStr) },
  tracks: {
    channelId: isStr,
    video: orNull((v) => shapeErrors(v, { codec: isStr, width: isNum, height: isNum, interlaced: isBool }).length === 0),
    audio: isArr((a) => shapeErrors(a, { codec: isStr, lang: isStr, label: isStr }).length === 0),
    subs: isArr((s) => shapeErrors(s, { kind: oneOf('teletext'), lang: isStr, langName: isStr, label: isStr, page: (v) => /^[1-8]\d\d$/.test(v), text: isBool }).length === 0),
    teletext: isBool, scrambled: isBool
  },
  subtitle: { channelId: isStr, page: isStr, cells: orNull((c) => c.chr.length === 1000 && c.att.length === 1000), n: optional(isNum) },
  subtitleNext: { channelId: isStr, page: isStr, cells: (c) => c.chr.length === 1000 && c.att.length === 1000, n: isNum },
  firstFrame: { channelId: isStr, zapMs: isNum, sameMux: isBool, method: isStr },
  epg: { channelId: isStr, status: oneOf('none', 'pf', 'full'), events: isArr(isProgramme) },
  signal: { lock: isBool, level: (v) => isNum(v) && v >= 0 && v <= 100, quality: (v) => isNum(v) && v >= 0 && v <= 100 },
  stats: { kbps: isNum, rtpLoss: isNum, ccErrors: isNum, pauses100: isNum, maxPauseMs: isNum, holds: isNum, holdMs: isNum, bufferMs: isNum, svcCpuPct: isNum, svcUp: isNum, restarts: isNum },
  error: { code: oneOf('TUNERS_BUSY', 'UNKNOWN_CHANNEL', 'NO_CHANNEL_LIST', 'DVBC_UNAVAILABLE', 'BOX_UNREACHABLE', 'NETWORK_DOWN', 'SCRAMBLED', 'NO_DATA', 'UNSUPPORTED_FORMAT'), detail: isStr, channelId: orNull(isStr) },
  radiotext: { channelId: isStr, text: isStr, title: isStr, artist: isStr },
  sweepProgress: { index: isNum, total: isNum, mux: isStr, reason: oneOf('missing', 'refresh'), done: isBool }
};

function shapeErrors(obj, shape) {
  const errs = [];
  if (obj === null || typeof obj !== 'object') return ['not an object'];
  Object.keys(shape).forEach((k) => {
    if (!(k in obj)) { if (!shape[k].optional) errs.push('missing ' + k); }
    else if (!shape[k](obj[k])) errs.push('bad ' + k + ': ' + JSON.stringify(obj[k]));
  });
  Object.keys(obj).forEach((k) => { if (!(k in shape)) errs.push('extra ' + k); });
  return errs;
}

function assertShape(type, payload) {
  assert.ok(SHAPES[type], 'unknown message type ' + type);
  assert.deepStrictEqual(shapeErrors(payload, SHAPES[type]), [], type + ' ' + JSON.stringify(payload).slice(0, 200));
}

// ---- helpers

function load(env, separate, radio) {
  env.engine.send('loadChannels', { separate, radio });
  env.advance(150);
  const msg = env.of('channels').pop();
  env.clearLog();
  return msg;
}
const byNum = (env, num) => env.engine.mock.channels().find((c) => c.num === num);
function tuneAndWait(env, num, ms) {
  env.engine.send('tune', { channelId: byNum(env, num).id });
  env.advance(ms === undefined ? 2000 : ms);
}

// ---------------------------------------------------------------- tests

test('module exports the factory and attaches nothing global in Node', () => {
  assert.strictEqual(typeof createMockEngine, 'function');
  assert.strictEqual(createMockEngine.createMockEngine, createMockEngine);
  const e = createMockEngine();
  assert.strictEqual(typeof e.send, 'function');
  assert.strictEqual(typeof e.on, 'function');
  assert.strictEqual(typeof e.off, 'function');
  assert.strictEqual(typeof e.mock.scenario, 'function');
  assert.strictEqual(typeof e.mock.reset, 'function');
});

test('every outgoing message type is emitted with exactly the documented fields', () => {
  const env = makeEnv({ random: 0.5 });
  env.engine.send('init', { box: '', profile: 'fast' });
  env.engine.send('loadChannels', { separate: false, radio: true });
  env.advance(150);
  tuneAndWait(env, 1, 3500);                    // tracks, firstFrame, state, epg, stats, signal
  env.engine.send('selectSubs', { index: 0 }); env.advance(2000);
  tuneAndWait(env, 28, 1500);                   // tracks (scrambled), error SCRAMBLED, state error
  tuneAndWait(env, 201, 3000);                  // radiotext
  env.engine.mock.scenario('busy'); env.advance(10);
  env.engine.mock.scenario('list'); env.advance(10);
  tuneAndWait(env, 1, 1500);
  env.engine.send('sweep', { action: 'start' });
  env.advance(900 * 12);                        // sweepProgress
  env.engine.send('stop', {});
  env.advance(10);
  env.log.forEach((m) => assertShape(m.type, m.payload));
  const seen = new Set(env.log.map((m) => m.type));
  OUT_TYPES.forEach((type) => assert.ok(seen.has(type), 'never emitted: ' + type));
});

test('send never calls a handler synchronously', () => {
  const env = makeEnv();
  const calls = [];
  OUT_TYPES.forEach((type) => env.engine.on(type, () => calls.push(type)));
  const msgs = [
    ['init', { box: 'fritz.box', profile: 'stable' }],
    ['loadChannels', { separate: false, radio: true }],
    ['tune', { channelId: byNum(env, 1).id }],
    ['selectAudio', { index: 1 }],
    ['selectSubs', { index: null }],
    ['sweep', { action: 'start' }],
    ['sweep', { action: 'stop' }],
    ['stop', {}]
  ];
  msgs.forEach((m) => {
    env.engine.send(m[0], m[1]);
    assert.strictEqual(calls.length, 0, m[0] + ' delivered synchronously');
  });
  ['busy', 'nodata', 'format', 'gone', 'gone', 'net', 'list', 'enc', 'loss'].forEach((name) => {
    env.engine.mock.scenario(name);
    assert.strictEqual(calls.length, 0, 'scenario ' + name + ' delivered synchronously');
  });
  env.advance(10);
  assert.ok(calls.length > 0);
});

test('on/off: several handlers per type, off removes only the given one', () => {
  const env = makeEnv();
  let a = 0; let b = 0;
  const ha = () => { a++; };
  const hb = () => { b++; };
  env.engine.on('state', ha);
  env.engine.on('state', hb);
  env.engine.send('stop', {});
  env.advance(1);
  env.engine.off('state', ha);
  env.engine.send('stop', {});
  env.advance(1);
  assert.deepStrictEqual([a, b], [1, 2]);
});

test('a throwing handler does not stop the others or the engine', () => {
  const errors = [];
  const base = makeEnv();
  const e = createMockEngine({ now: base.now, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {}, random: () => 0, onError: (x) => errors.push(x) });
  let ok = 0;
  e.on('state', () => { throw new Error('boom'); });
  e.on('state', () => { ok++; });
  e.send('stop', {});
  assert.strictEqual(errors.length, 1);
  assert.strictEqual(ok, 1);
});

test('unknown messages and scenarios are rejected', () => {
  const env = makeEnv();
  assert.throws(() => env.engine.send('bogus', {}), TypeError);
  assert.throws(() => env.engine.send('sweep', { action: 'x' }), TypeError);
  assert.throws(() => env.engine.mock.scenario('bogus'));
});

// ---- loadChannels

test('loadChannels answers after about 150 ms', () => {
  const env = makeEnv();
  env.engine.send('loadChannels', { separate: false, radio: true });
  env.advance(149);
  assert.strictEqual(env.of('channels').length, 0);
  env.advance(1);
  assert.strictEqual(env.of('channels').length, 1);
});

test('loadChannels, separate=false radio=true: all 1-29 and radio 201-208', () => {
  const env = makeEnv();
  const m = load(env, false, true);
  const nums = (ids) => ids.map((id) => m.channels.find((c) => c.id === id).num);
  assert.deepStrictEqual(nums(m.lists.all), Array.from({ length: 29 }, (_, i) => i + 1));
  assert.deepStrictEqual(nums(m.lists.radio), [201, 202, 203, 204, 205, 206, 207, 208]);
  assert.deepStrictEqual([m.lists.hd.length, m.lists.sd.length], [0, 0]);
  assert.strictEqual(m.channels.length, 37);
});

test('loadChannels, separate=false radio=false: no radio', () => {
  const env = makeEnv();
  const m = load(env, false, false);
  assert.strictEqual(m.lists.all.length, 29);
  assert.deepStrictEqual([m.lists.hd, m.lists.sd, m.lists.radio], [[], [], []]);
  assert.strictEqual(m.channels.length, 29);
});

test('loadChannels, separate=true radio=true: hd, sd with duplicates 101-103, radio', () => {
  const env = makeEnv();
  const m = load(env, true, true);
  const nums = (ids) => ids.map((id) => m.channels.find((c) => c.id === id).num);
  assert.deepStrictEqual(m.lists.all, []);
  assert.deepStrictEqual(nums(m.lists.hd), [].concat(Array.from({ length: 17 }, (_, i) => i + 1), [28, 29]));
  assert.deepStrictEqual(nums(m.lists.sd), [18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 101, 102, 103]);
  assert.strictEqual(m.lists.radio.length, 8);
  assert.strictEqual(m.channels.length, 29 + 3 + 8);
  m.lists.hd.forEach((id) => assert.strictEqual(m.channels.find((c) => c.id === id).kind, 'hd'));
  m.lists.sd.forEach((id) => assert.strictEqual(m.channels.find((c) => c.id === id).kind, 'sd'));
});

test('loadChannels by the operator\'s numbers: the order of the box until every multiplex was read, then by number', () => {
  const env = makeEnv();
  const ask = () => { env.engine.send('loadChannels', { separate: false, radio: true, numbers: true }); env.advance(150); return env.of('channels').pop(); };
  const plain = load(env, false, true);
  assert.ok(!('order' in plain));
  const a = ask();
  assert.strictEqual(a.order.applied, false);
  assert.ok(a.order.unread > 0 && a.order.numbers > 0);
  assert.deepStrictEqual([a.channels, a.lists], [plain.channels, plain.lists]);
  env.engine.send('sweep', { action: 'start' });
  env.advance(900 * 12);
  const b = ask();
  assert.deepStrictEqual([b.order.applied, b.order.unread], [true, 0]);
  const num = (id) => b.channels.find((c) => c.id === id).num;
  for (const l of [b.lists.all.map(num), b.lists.radio.map(num)]) assert.deepStrictEqual(l, l.slice().sort((x, y) => x - y));
  assert.deepStrictEqual(b.channels.map((c) => c.id).sort(), plain.channels.map((c) => c.id).sort());
  assert.strictEqual(new Set(b.channels.map((c) => c.num)).size, b.channels.length);
});

test('loadChannels, separate=true radio=false', () => {
  const env = makeEnv();
  const m = load(env, true, false);
  assert.deepStrictEqual([m.lists.all.length, m.lists.hd.length, m.lists.sd.length, m.lists.radio.length], [0, 19, 13, 0]);
  assert.strictEqual(m.channels.length, 32);
});

test('channel ids are unique, stable query strings; lists reference known ids', () => {
  const env = makeEnv();
  const m = load(env, true, true);
  const ids = m.channels.map((c) => c.id);
  assert.strictEqual(new Set(ids).size, ids.length);
  ids.forEach((id) => {
    assert.match(id, /^avm=1&freq=\d+&bw=8&msys=dvbc&mtype=\w+&sr=6900&specinv=0&pids=0,16,17,18,20,\d+(,\d+)*$/);
  });
  const again = load(makeEnv(), true, true);
  assert.deepStrictEqual(again.channels.map((c) => c.id), ids);
  const all = [].concat(m.lists.all, m.lists.hd, m.lists.sd, m.lists.radio);
  assert.strictEqual(all.length, ids.length);
  all.forEach((id) => assert.ok(ids.indexOf(id) >= 0));
  // the id carries the multiplex
  m.channels.forEach((c) => {
    const q = c.id.match(/freq=(\d+)&.*msys=(\w+)&mtype=(\w+)&sr=(\d+)/);
    assert.strictEqual(c.mux, q[1] + '/' + q[2] + '/' + q[3] + '/' + q[4]);
  });
});

test('channel data: enc only on 28 and 29, kinds, mux strings, empty logo', () => {
  const env = makeEnv();
  const m = load(env, true, true);
  assert.deepStrictEqual(m.channels.filter((c) => c.enc).map((c) => c.num), [28, 29]);
  const c1 = m.channels.find((c) => c.num === 1);
  assert.deepStrictEqual([c1.name, c1.short, c1.kind, c1.mux, c1.logo], ['Das Erste HD', 'ERSTE', 'hd', '330/dvbc/256qam/6900', []]);
  assert.strictEqual(m.channels.find((c) => c.num === 18).kind, 'sd');
  assert.strictEqual(m.channels.find((c) => c.num === 101).mux, '113/dvbc/64qam/6900');
  assert.strictEqual(m.channels.find((c) => c.num === 201).kind, 'radio');
  assert.ok(m.channels.every((c) => c.short.length <= 7));
});

// ---- tune

test('tune: state tuning at once (async), then tracks, firstFrame, state playing', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  const c1 = byNum(env, 1);
  env.engine.send('tune', { channelId: c1.id });
  assert.strictEqual(env.log.length, 0);
  env.advance(0);
  assert.deepStrictEqual(env.log.map((m) => m.type), ['state']);
  assert.deepStrictEqual(env.log[0].payload, { phase: 'tuning', channelId: c1.id });
  env.advance(879);
  assert.strictEqual(env.of('firstFrame').length, 0);
  env.advance(1);
  assert.deepStrictEqual(env.log.slice(3, 6).map((m) => m.type), ['tracks', 'firstFrame', 'state']);
  assert.deepStrictEqual(env.of('firstFrame')[0], { channelId: c1.id, zapMs: 880, sameMux: false, method: 'TEARDOWN → SETUP → PLAY' });
  assert.deepStrictEqual(env.of('state').pop(), { phase: 'playing', channelId: c1.id });
});

test('tune: intermediate phases waitPsi at 40 % and waitKeyframe at 75 % of the delay', () => {
  const env = makeEnv({ random: 0.5 });                           // delay 1070 ms
  load(env, false, true);
  const c1 = byNum(env, 1);
  const t0 = env.now();
  env.engine.send('tune', { channelId: c1.id });
  env.advance(1070);
  const phases = env.log.filter((m) => m.type === 'state').map((m) => [m.payload.phase, m.t - t0, m.payload.channelId]);
  assert.deepStrictEqual(phases, [
    ['tuning', 0, c1.id], ['waitPsi', 428, c1.id], ['waitKeyframe', 803, c1.id], ['playing', 1070, c1.id]
  ]);
  env.log.forEach((m) => assertShape(m.type, m.payload));
});

test('tune: same-mux delay of 480 ms also passes through the intermediate phases', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 1);
  env.clearLog();
  const t0 = env.now();
  tuneAndWait(env, 4, 480);
  assert.deepStrictEqual(env.of('state').map((s) => s.phase), ['tuning', 'waitPsi', 'waitKeyframe', 'playing']);
  assert.deepStrictEqual(env.log.filter((m) => m.type === 'state').map((m) => m.t - t0), [0, 192, 360, 480]);
});

test('intermediate phases are cancelled by a newer tune, stop, sweep and scenarios', () => {
  [
    (env) => env.engine.send('tune', { channelId: byNum(env, 11).id }),
    (env) => env.engine.send('stop', {}),
    (env) => env.engine.send('sweep', { action: 'start' }),
    (env) => env.engine.mock.scenario('busy'),
    (env) => env.engine.mock.scenario('net')
  ].forEach((interrupt, n) => {
    const env = makeEnv({ random: 0 });
    load(env, false, true);
    const c1 = byNum(env, 1);
    env.engine.send('tune', { channelId: c1.id });
    env.advance(100);
    interrupt(env);
    env.advance(3400);
    const stale = env.log.filter((m) => m.type === 'state' && m.payload.channelId === c1.id &&
      (m.payload.phase === 'waitPsi' || m.payload.phase === 'waitKeyframe' || m.payload.phase === 'playing'));
    assert.strictEqual(stale.length, 0, 'interrupt #' + n);
  });
});

test('tune timing: other mux 880, same mux 480, jitter up to 380, stable +450', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 1);
  assert.strictEqual(env.of('firstFrame').pop().zapMs, 880);
  env.clearLog();
  tuneAndWait(env, 4);                            // c4 is on the same mux A as c1
  let ff = env.of('firstFrame').pop();
  assert.deepStrictEqual([ff.zapMs, ff.sameMux, ff.method], [480, true, 'PLAY mit neuen PIDs (Session bleibt)']);
  env.rand = 0.5;
  tuneAndWait(env, 2);                            // mux B
  assert.strictEqual(env.of('firstFrame').pop().zapMs, 880 + 190);
  env.rand = 0.999;
  tuneAndWait(env, 3);                            // same mux B
  ff = env.of('firstFrame').pop();
  assert.deepStrictEqual([ff.zapMs, ff.sameMux], [480 + 380, true]);
  env.engine.send('init', { box: '', profile: 'stable' });
  env.rand = 0;
  tuneAndWait(env, 11);                           // mux C
  assert.strictEqual(env.of('firstFrame').pop().zapMs, 880 + 450);
  tuneAndWait(env, 12);                           // same mux
  assert.strictEqual(env.of('firstFrame').pop().zapMs, 480 + 450);
  env.engine.send('init', { box: '', profile: 'fast' });
  tuneAndWait(env, 13);
  assert.strictEqual(env.of('firstFrame').pop().zapMs, 480);
});

test('tune timing: firstFrame arrives exactly zapMs after the tune', () => {
  const env = makeEnv({ random: 0.25 });
  load(env, false, true);
  env.engine.send('tune', { channelId: byNum(env, 1).id });
  env.advance(5000);
  const ff = env.log.find((m) => m.type === 'firstFrame');
  assert.strictEqual(ff.payload.zapMs, 880 + 95);
  assert.strictEqual(ff.t - T0 - 150, ff.payload.zapMs);
});

test('retune of the same channel is not "same mux"', () => {
  const env = makeEnv();
  load(env, false, true);
  tuneAndWait(env, 1);
  tuneAndWait(env, 1);
  assert.strictEqual(env.of('firstFrame').pop().sameMux, false);
});

test('a tune while still tuning is never "same mux"', () => {
  const env = makeEnv();
  load(env, false, true);
  tuneAndWait(env, 1);
  env.engine.send('tune', { channelId: byNum(env, 2).id });
  env.advance(100);
  env.clearLog();
  tuneAndWait(env, 3, 3000);                      // c2 and c3 share mux B but c2 never played
  assert.strictEqual(env.of('firstFrame').pop().sameMux, false);
});

test('a newer tune cancels an older pending one', () => {
  const env = makeEnv();
  load(env, false, true);
  const a = byNum(env, 1); const b = byNum(env, 11);
  env.engine.send('tune', { channelId: a.id });
  env.advance(300);
  env.engine.send('tune', { channelId: b.id });
  env.advance(5000);
  assert.deepStrictEqual(env.of('state').map((s) => s.channelId + ':' + s.phase),
    [a.id + ':tuning', b.id + ':tuning', b.id + ':waitPsi', b.id + ':waitKeyframe', b.id + ':playing']);
  assert.deepStrictEqual(env.of('tracks').map((x) => x.channelId), [b.id]);
  assert.deepStrictEqual(env.of('firstFrame').map((x) => x.channelId), [b.id]);
});

test('tune and stop in a row: nothing is emitted afterwards but idle', () => {
  const env = makeEnv();
  load(env, false, true);
  env.engine.send('tune', { channelId: byNum(env, 1).id });
  env.engine.send('stop', {});
  env.advance(5000);
  assert.deepStrictEqual(env.log.map((m) => m.type + ':' + (m.payload.phase || '')), ['state:idle']);
  assert.strictEqual(env.engine.mock.snapshot().phase, 'idle');
});

test('tune of an unknown channel id reports an error', () => {
  const env = makeEnv();
  env.engine.send('tune', { channelId: 'nope' });
  env.advance(5);
  assert.deepStrictEqual(env.log.map((m) => m.type), ['error', 'state']);
  assert.strictEqual(env.of('error')[0].code, 'UNKNOWN_CHANNEL');
  assert.strictEqual(env.of('error')[0].channelId, 'nope');
  assert.deepStrictEqual(env.of('state').pop(), { phase: 'error', channelId: 'nope' });
});

test('tracks: HD, SD, radio', () => {
  const env = makeEnv();
  load(env, false, true);
  tuneAndWait(env, 1);
  let tr = env.of('tracks').pop();
  assert.deepStrictEqual(tr.video, { codec: 'h264', width: 1280, height: 720, interlaced: false });
  assert.deepStrictEqual(tr.audio.slice(0, 2).map((a) => a.label), ['Deutsch · MP2', 'Deutsch · AC3']);
  assert.deepStrictEqual(tr.subs.map((s) => s.kind), ['teletext']);
  assert.deepStrictEqual([tr.teletext, tr.scrambled], [true, false]);
  tuneAndWait(env, 18);
  tr = env.of('tracks').pop();
  assert.deepStrictEqual([tr.video.width, tr.video.height, tr.video.interlaced], [720, 576, true]);
  assert.ok(['mpeg2video', 'h264'].indexOf(tr.video.codec) >= 0);
  assert.strictEqual(tr.audio[0].codec, 'mp2');
  tuneAndWait(env, 201);
  tr = env.of('tracks').pop();
  assert.deepStrictEqual([tr.video, tr.audio.length, tr.subs.length], [null, 1, 0]);
  assert.strictEqual(tr.audio[0].codec, 'aac');
});

test('encrypted channel: tracks scrambled, then error SCRAMBLED and state error after the delay', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  const c28 = byNum(env, 28);
  env.engine.send('tune', { channelId: c28.id });
  env.advance(879);
  assert.strictEqual(env.of('error').length, 0);
  env.advance(1);
  assert.deepStrictEqual(env.log.map((m) => m.type), ['state', 'state', 'tracks', 'error', 'state']);
  assert.deepStrictEqual(env.of('state').map((s) => s.phase), ['tuning', 'waitPsi', 'error']);   // no waitKeyframe
  assert.strictEqual(env.of('tracks')[0].scrambled, true);
  assert.deepStrictEqual(env.of('error')[0].code, 'SCRAMBLED');
  assert.strictEqual(env.of('error')[0].channelId, c28.id);
  assert.deepStrictEqual(env.of('state')[2], { phase: 'error', channelId: c28.id });
  assert.strictEqual(env.of('firstFrame').length, 0);
  env.advance(5000);
  assert.strictEqual(env.of('stats').length, 0);
  assert.strictEqual(env.engine.mock.snapshot().epg.H, 'none');     // nothing is learned from a scrambled channel
});

test('stats and signal about once per second while playing; kbps by kind; stop ends them', () => {
  const env = makeEnv({ random: 0.5 });
  load(env, false, true);
  tuneAndWait(env, 1, 880 + 190);
  env.clearLog();
  env.advance(3000);
  assert.strictEqual(env.of('stats').length, 3);
  assert.strictEqual(env.of('signal').length, 3);
  assert.deepStrictEqual(env.log.filter((m) => m.type === 'stats').map((m) => m.t - T0 - 150 - 1070), [1000, 2000, 3000]);
  assert.deepStrictEqual(env.of('stats')[0], { kbps: 9800, rtpLoss: 0, ccErrors: 0, pauses100: 0, maxPauseMs: 0, holds: 0, holdMs: 0, bufferMs: 1000, svcCpuPct: 13, svcUp: 2, restarts: 0 });
  const sig = env.of('signal')[0];
  assert.strictEqual(sig.lock, true);
  assert.ok(sig.level >= 80 && sig.level <= 95 && sig.quality >= 80 && sig.quality <= 95);
  tuneAndWait(env, 18, 880 + 190 + 1000);
  assert.strictEqual(env.of('stats').pop().kbps, 3600);
  tuneAndWait(env, 201, 880 + 190 + 1000);
  assert.strictEqual(env.of('stats').pop().kbps, 300);
  env.engine.send('stop', {});
  env.advance(1);
  env.clearLog();
  env.advance(5000);
  assert.strictEqual(env.log.length, 0);
});

test('no stats while tuning', () => {
  const env = makeEnv();
  load(env, false, true);
  tuneAndWait(env, 1, 3000);
  env.engine.send('tune', { channelId: byNum(env, 11).id });
  env.clearLog();
  env.advance(800);
  assert.strictEqual(env.of('stats').length, 0);
});

test('selectAudio, selectSubs and init are remembered without any message', () => {
  const env = makeEnv();
  env.engine.send('init', { box: '192.168.178.1', profile: 'stable' });
  let s = env.engine.mock.snapshot();
  assert.deepStrictEqual([s.box, s.profile], ['192.168.178.1', 'stable']);
  env.engine.send('selectAudio', { index: 1 });
  env.engine.send('selectSubs', { index: 0 });
  s = env.engine.mock.snapshot();
  assert.deepStrictEqual([s.audio, s.subs], [1, 0]);
  env.engine.send('selectSubs', { index: null });
  assert.strictEqual(env.engine.mock.snapshot().subs, null);
  env.advance(1000);
  assert.strictEqual(env.log.length, 0);                          // no message needed
});

// ---- EPG

test('epg knowledge: none, then pf for A-D when a mux of the group is tuned, then full', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  assert.strictEqual(env.engine.mock.snapshot().epg.A, 'none');
  tuneAndWait(env, 1);                                            // mux A
  let epg = env.of('epg');
  const status = (num) => epg.filter((e) => e.channelId === byNum(env, num).id).map((e) => e.status);
  assert.deepStrictEqual(status(1), ['full']);
  assert.deepStrictEqual(status(4), ['full']);                    // same mux
  assert.deepStrictEqual(status(2), ['pf']);                      // B
  assert.deepStrictEqual(status(11), ['pf']);                     // C
  assert.deepStrictEqual(status(15), ['pf']);                     // D
  assert.deepStrictEqual(status(18), []);                         // E: unknown, nothing sent
  assert.deepStrictEqual(status(201), []);
  epg.forEach((e) => assert.strictEqual(e.events.length, e.status === 'full' ? 6 : 2));
  assert.strictEqual(epg.length, 5 + 5 + 4 + 3);                  // muxes A, B, C, D
});

test('epg knowledge progression across tunes sends only what changed', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 1);                                            // A full, B C D pf
  const snap = env.engine.mock.snapshot().epg;
  assert.deepStrictEqual([snap.A, snap.B, snap.C, snap.D, snap.E], ['full', 'pf', 'pf', 'pf', 'none']);
  env.clearLog();
  tuneAndWait(env, 4);                                            // same mux: nothing changed
  assert.strictEqual(env.of('epg').length, 0);
  tuneAndWait(env, 2);                                            // B pf -> full
  const ids = env.of('epg').map((e) => e.channelId).sort();
  const bIds = [2, 3, 5, 7, 8].map((n) => byNum(env, n).id).sort();
  assert.deepStrictEqual(ids, bIds);
  env.of('epg').forEach((e) => { assert.strictEqual(e.status, 'full'); assert.strictEqual(e.events.length, 6); });
  env.clearLog();
  tuneAndWait(env, 18);                                           // E none -> full, no group effect
  assert.deepStrictEqual(env.of('epg').map((e) => e.status), ['full', 'full', 'full', 'full']);
  assert.strictEqual(env.engine.mock.snapshot().epg.F, 'none');
  tuneAndWait(env, 201);                                          // radio mux R, outside the group
  assert.strictEqual(env.engine.mock.snapshot().epg.R, 'full');
  assert.strictEqual(env.engine.mock.snapshot().epg.Q, 'none');
});

test('epg events: sorted, current programme first, nothing in the past, deterministic', () => {
  const run = () => {
    const env = makeEnv({ random: 0 });
    load(env, false, true);
    tuneAndWait(env, 1);
    return env.of('epg');
  };
  const a = run(); const b = run();
  assert.deepStrictEqual(a, b);
  a.forEach((e) => {
    assert.ok(e.events.length >= 1);
    assert.ok(e.events[0].start <= T0 + 2200 && e.events[0].end > T0);
    e.events.forEach((p, i) => {
      assert.ok(p.end > T0 + 150 + 880 - 1000);
      if (i > 0) assert.strictEqual(p.start, e.events[i - 1].end);   // contiguous, hence sorted
    });
  });
});

test('epg golden: Das Erste at 2026-12-17 20:07 UTC', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 1);
  const e = env.of('epg').find((x) => x.channelId === byNum(env, 1).id);
  const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);
  assert.deepStrictEqual(e.events.map((p) => hhmm(p.start) + '-' + hhmm(p.end) + ' ' + p.title), [
    '20:07-21:07 Tierdoku: Wildes Land',
    '21:07-22:37 Nachrichten',
    '22:37-23:02 Magazin am Abend',
    '23:02-23:52 Dokumentation: Küsten im Norden',
    '23:52-00:12 Krimi: Spur im Hafen',
    '00:12-00:52 Wetter'
  ]);
  assert.strictEqual(e.events[0].desc, 'Füchse, Biber und Kraniche im Lauf eines Jahres.');
  assert.strictEqual(e.status, 'full');
});

test('epg is re-emitted when the current programme of a known channel ends', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 1);
  env.clearLog();
  const id = byNum(env, 1).id;
  env.advance(3 * 3600000);                                       // coarse 30 s check, three hours
  const msgs = env.log.filter((m) => m.type === 'epg' && m.payload.channelId === id);
  assert.ok(msgs.length >= 2, 'expected several re-emissions, got ' + msgs.length);
  msgs.forEach((m, i) => {
    assert.strictEqual(m.payload.status, 'full');
    assert.strictEqual(m.payload.events.length, 6);
    assert.ok(m.payload.events[0].start <= m.t && m.payload.events[0].end > m.t);   // current one first
    if (i > 0) assert.ok(m.payload.events[0].start >= msgs[i - 1].payload.events[0].end);
  });
  // emitted within one check interval after the old programme ended (21:07 and 22:37)
  assert.ok(msgs[0].t >= Date.UTC(2026, 11, 17, 21, 7) && msgs[0].t < Date.UTC(2026, 11, 17, 21, 7) + 30000);
});

test('epg is not re-emitted while nothing changes', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 1);
  env.clearLog();
  env.advance(25000);
  assert.strictEqual(env.of('epg').length, 0);
});

test('reloading the list does not repeat unchanged epg', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 201);                                          // radio mux R learned
  env.clearLog();
  load(env, false, false);                                        // radio hidden
  env.clearLog();
  env.engine.send('loadChannels', { separate: false, radio: true });
  env.advance(150);
  assert.strictEqual(env.of('epg').length, 0);                    // already sent, unchanged
});

// ---- sweep

function sweepEnv() {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 1);                                            // A full, B C D pf
  env.clearLog();
  return env;
}

test('sweep: pauses playback, none-muxes first, 900 ms per mux, progress means "now reading", done flag, re-tunes previous channel', () => {
  const env = sweepEnv();
  const c1 = byNum(env, 1);
  const t0 = env.now();
  env.engine.send('sweep', { action: 'start' });
  assert.strictEqual(env.log.length, 0);
  env.advance(0);
  // state paused, then the first progress in the same step, so the banner shows at once
  assert.deepStrictEqual(env.log.map((m) => m.type), ['state', 'sweepProgress']);
  assert.deepStrictEqual(env.of('state'), [{ phase: 'paused', channelId: c1.id }]);
  assert.deepStrictEqual(env.of('sweepProgress')[0],
    { index: 0, total: 9, mux: '426/dvbc/256qam/6900', reason: 'missing', done: false });
  assert.strictEqual(env.engine.mock.snapshot().sweeping, true);
  env.advance(899);
  assert.strictEqual(env.of('sweepProgress').length, 1);
  env.advance(1);
  assert.strictEqual(env.of('sweepProgress').length, 2);
  env.advance(900 * 8);
  const prog = env.of('sweepProgress');
  assert.strictEqual(prog.length, 10);                            // n + 1 messages
  assert.deepStrictEqual(prog.map((p) => p.index), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  prog.forEach((p) => assert.strictEqual(p.total, 9));
  assert.deepStrictEqual(prog.map((p) => p.done), [false, false, false, false, false, false, false, false, false, true]);
  assert.deepStrictEqual(prog.map((p) => p.mux), [
    '426/dvbc/256qam/6900', '434/dvbc/256qam/6900', '442/dvbc/256qam/6900', '538/dvbc/256qam/6900',
    '346/dvbc/256qam/6900', '354/dvbc/256qam/6900',                                         // none: E F G H R Q
    '450/dvbc/256qam/6900', '338/dvbc/256qam/6900', '362/dvbc/256qam/6900',                 // pf: B C D
    '362/dvbc/256qam/6900'                                                                  // done: repeats the last
  ]);
  assert.deepStrictEqual(prog.map((p) => p.reason), ['missing', 'missing', 'missing', 'missing', 'missing', 'missing', 'refresh', 'refresh', 'refresh', 'refresh']);
  const times = env.log.filter((m) => m.type === 'sweepProgress').map((m) => m.t - t0);
  assert.deepStrictEqual(times, [0, 900, 1800, 2700, 3600, 4500, 5400, 6300, 7200, 8100]);
  // the previous channel is tuned again by the engine
  assert.strictEqual(env.engine.mock.snapshot().sweeping, false);
  env.advance(2000);
  assert.deepStrictEqual(env.of('state').slice(-4).map((s) => s.phase), ['tuning', 'waitPsi', 'waitKeyframe', 'playing']);
  assert.strictEqual(env.of('firstFrame').pop().channelId, c1.id);
  const snap = env.engine.mock.snapshot().epg;
  Object.keys(snap).forEach((m) => { if (m !== 'H' && m !== 'S') assert.strictEqual(snap[m], 'full', m); });
  env.log.forEach((m) => assertShape(m.type, m.payload));
});

test('sweep: epg for the channels of each finished mux, then the progress for the next one', () => {
  const env = sweepEnv();
  env.engine.send('sweep', { action: 'start' });
  env.advance(900);
  assert.deepStrictEqual(env.log.map((m) => m.type).slice(-5), ['epg', 'epg', 'epg', 'epg', 'sweepProgress']);
  assert.strictEqual(env.of('sweepProgress')[1].index, 1);
  const ids = env.of('epg').map((e) => e.channelId).sort();
  assert.deepStrictEqual(ids, [18, 21, 23, 24].map((n) => byNum(env, n).id).sort());      // mux E
  env.of('epg').forEach((e) => { assert.strictEqual(e.status, 'full'); assert.strictEqual(e.events.length, 6); });
  env.clearLog();
  env.advance(900 * 5);                                           // F, G, H (encrypted only), R, Q
  const eps = env.of('epg');
  assert.ok(!eps.some((e) => e.channelId === byNum(env, 28).id));
  assert.strictEqual(env.of('sweepProgress').length, 5);
});

test('sweep: no stats or signal while paused', () => {
  const env = sweepEnv();
  env.engine.send('sweep', { action: 'start' });
  env.advance(900 * 9 - 1);
  assert.strictEqual(env.of('stats').length, 0);
  assert.strictEqual(env.of('signal').length, 0);
});

test('sweep: aborted by a tune, no further progress, no done message', () => {
  const env = sweepEnv();
  env.engine.send('sweep', { action: 'start' });
  env.advance(900 * 3 + 100);
  assert.strictEqual(env.of('sweepProgress').length, 4);
  const other = byNum(env, 11);
  env.engine.send('tune', { channelId: other.id });
  env.clearLog();
  env.advance(900 * 10);
  assert.strictEqual(env.of('sweepProgress').length, 0);
  assert.deepStrictEqual(env.of('state').map((s) => s.phase + ':' + s.channelId),
    ['tuning:' + other.id, 'waitPsi:' + other.id, 'waitKeyframe:' + other.id, 'playing:' + other.id]);
  assert.strictEqual(env.engine.mock.snapshot().sweeping, false);
});

test('sweep: sweep stop aborts and re-tunes the previous channel', () => {
  const env = sweepEnv();
  const c1 = byNum(env, 1);
  env.engine.send('sweep', { action: 'start' });
  env.advance(900 * 2 + 10);
  env.clearLog();
  env.engine.send('sweep', { action: 'stop' });
  env.advance(5000);
  assert.strictEqual(env.of('sweepProgress').length, 0);
  assert.deepStrictEqual(env.of('state').map((s) => s.phase + ':' + s.channelId),
    ['tuning:' + c1.id, 'waitPsi:' + c1.id, 'waitKeyframe:' + c1.id, 'playing:' + c1.id]);
});

test('sweep: stop message during a sweep ends it with idle', () => {
  const env = sweepEnv();
  env.engine.send('sweep', { action: 'start' });
  env.advance(1000);
  env.clearLog();
  env.engine.send('stop', {});
  env.advance(10000);
  assert.deepStrictEqual(env.log.map((m) => m.type + ':' + m.payload.phase), ['state:idle']);
});

test('sweep: nothing to do answers with one sweepProgress and does not interrupt playback', () => {
  const env = sweepEnv();
  env.engine.send('sweep', { action: 'start' });
  env.advance(900 * 9 + 3000);                                    // first sweep, then playback again
  env.clearLog();
  env.engine.send('sweep', { action: 'start' });
  env.advance(0);
  assert.deepStrictEqual(env.log.map((m) => m.type), ['sweepProgress']);
  assert.deepStrictEqual(env.of('sweepProgress')[0], { index: 0, total: 0, mux: '', reason: 'refresh', done: true });
  env.advance(1000);
  assert.deepStrictEqual(env.log.map((m) => m.type), ['sweepProgress', 'stats', 'signal']);   // playback goes on
  assert.strictEqual(env.engine.mock.snapshot().phase, 'playing');
});

test('sweep without a channel: ends in idle', () => {
  const env = makeEnv();
  load(env, false, false);
  env.engine.send('sweep', { action: 'start' });
  env.advance(0);
  assert.deepStrictEqual(env.of('state'), [{ phase: 'paused', channelId: null }]);
  env.advance(900 * 8);
  assert.strictEqual(env.of('sweepProgress').length, 9);          // A-H, radio off, plus done
  assert.deepStrictEqual(env.of('state').pop(), { phase: 'idle', channelId: null });
});

test('sweep order follows the loaded list: duplicates add mux S, radio off removes R and Q', () => {
  const env = makeEnv();
  load(env, true, false);
  env.engine.send('sweep', { action: 'start' });
  env.advance(900 * 20);
  const prog = env.of('sweepProgress');
  assert.strictEqual(prog.length, 10);                            // A-H and S, plus done
  assert.strictEqual(prog[8].mux, '113/dvbc/64qam/6900');
  assert.deepStrictEqual([prog[9].index, prog[9].total, prog[9].done, prog[9].mux], [9, 9, true, '113/dvbc/64qam/6900']);
  assert.ok(prog.every((p) => p.reason === 'missing'));
});

test('sweep start while a sweep runs is ignored', () => {
  const env = sweepEnv();
  env.engine.send('sweep', { action: 'start' });
  env.advance(1000);
  env.engine.send('sweep', { action: 'start' });
  env.advance(900 * 9);
  assert.strictEqual(env.of('sweepProgress').length, 10);
});

// ---- scenarios

test('scenario busy: error TUNERS_BUSY and state error, the next tune works again', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 1);
  env.clearLog();
  env.engine.mock.scenario('busy');
  assert.strictEqual(env.log.length, 0);
  env.advance(0);
  assert.deepStrictEqual(env.log.map((m) => m.type), ['error', 'state']);
  assert.strictEqual(env.of('error')[0].code, 'TUNERS_BUSY');
  assert.strictEqual(env.of('error')[0].channelId, byNum(env, 1).id);
  assert.deepStrictEqual(env.of('state')[0], { phase: 'error', channelId: byNum(env, 1).id });
  env.advance(10000);
  assert.strictEqual(env.log.length, 2);                          // stays in error, no stats
  env.clearLog();
  tuneAndWait(env, 2);
  assert.strictEqual(env.of('state').pop().phase, 'playing');
  assert.strictEqual(env.of('error').length, 0);
});

test('scenario busy during a pending tune cancels it', () => {
  const env = makeEnv();
  load(env, false, true);
  env.engine.send('tune', { channelId: byNum(env, 1).id });
  env.advance(100);
  env.clearLog();
  env.engine.mock.scenario('busy');
  env.advance(5000);
  assert.deepStrictEqual(env.log.map((m) => m.type), ['error', 'state']);
});

test('scenario nodata: error NO_DATA and state error, the next tune works again', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 1, 880);
  const id = byNum(env, 1).id;
  env.clearLog();
  env.engine.mock.scenario('nodata');
  env.advance(0);
  assert.deepStrictEqual(env.of('error').map((e) => [e.code, e.channelId]), [['NO_DATA', id]]);
  assert.deepStrictEqual(env.of('state'), [{ phase: 'error', channelId: id }]);
  env.advance(5000);
  assert.deepStrictEqual(env.of('stats'), []);
  tuneAndWait(env, 1, 880);
  assert.strictEqual(env.engine.mock.snapshot().phase, 'playing');
});

test('scenario gone: what plays ends, tunes and lists fail until it is called again', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 1, 880);
  const id = byNum(env, 1).id;
  env.clearLog();
  assert.strictEqual(env.engine.mock.scenario('gone'), true);
  env.advance(0);
  assert.deepStrictEqual(env.of('error').map((e) => [e.code, e.channelId]), [['BOX_UNREACHABLE', id]]);
  env.clearLog();
  env.engine.send('tune', { channelId: id });
  env.advance(3000);
  assert.deepStrictEqual(env.of('state').map((s) => s.phase), ['tuning', 'error']);
  assert.deepStrictEqual(env.of('error').map((e) => [e.code, e.channelId]), [['BOX_UNREACHABLE', id]]);
  env.clearLog();
  env.engine.send('loadChannels', { separate: false, radio: true });
  env.advance(1000);
  assert.deepStrictEqual(env.of('channels'), []);
  assert.deepStrictEqual(env.of('error').map((e) => [e.code, e.channelId]), [['BOX_UNREACHABLE', null]]);
  assert.strictEqual(env.engine.mock.scenario('gone'), false);
  tuneAndWait(env, 1, 880);
  assert.strictEqual(env.engine.mock.snapshot().phase, 'playing');
});

test('scenario net: error NETWORK_DOWN, recovers after 3.5 s by re-tuning the last channel', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 11);
  env.clearLog();
  const c = byNum(env, 11);
  env.engine.mock.scenario('net');
  env.advance(0);
  assert.deepStrictEqual(env.log.map((m) => m.type), ['error', 'state']);
  assert.strictEqual(env.of('error')[0].code, 'NETWORK_DOWN');
  assert.deepStrictEqual(env.of('state')[0], { phase: 'error', channelId: c.id });
  env.advance(3499);
  assert.strictEqual(env.log.length, 2);
  env.advance(1);
  assert.deepStrictEqual(env.of('state').pop(), { phase: 'tuning', channelId: c.id });
  env.advance(900);
  assert.deepStrictEqual(env.of('state').pop(), { phase: 'playing', channelId: c.id });
});

test('scenario net: a tune before the recovery takes over, no double retune', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 11);
  env.engine.mock.scenario('net');
  env.advance(1000);
  env.clearLog();
  tuneAndWait(env, 1, 4000);
  assert.deepStrictEqual(env.of('state').map((s) => s.channelId), new Array(4).fill(byNum(env, 1).id));
  assert.strictEqual(env.of('firstFrame').length, 1);
});

test('scenario list: error NO_CHANNEL_LIST, playback continues', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 1);
  env.clearLog();
  env.engine.mock.scenario('list');
  env.advance(0);
  assert.deepStrictEqual(env.log.map((m) => m.type), ['error']);
  assert.strictEqual(env.of('error')[0].code, 'NO_CHANNEL_LIST');
  assert.strictEqual(env.of('error')[0].channelId, null);
  env.advance(2000);
  assert.strictEqual(env.of('stats').length, 2);
  assert.strictEqual(env.engine.mock.snapshot().phase, 'playing');
});

test('scenario enc: behaves like a tune of channel 28', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 1);
  env.clearLog();
  env.engine.mock.scenario('enc');
  env.advance(0);
  const c28 = byNum(env, 28);
  assert.deepStrictEqual(env.of('state'), [{ phase: 'tuning', channelId: c28.id }]);
  env.advance(880);
  assert.deepStrictEqual(env.log.map((m) => m.type), ['state', 'state', 'tracks', 'error', 'state']);
  assert.strictEqual(env.of('tracks')[0].channelId, c28.id);
  assert.strictEqual(env.of('error')[0].code, 'SCRAMBLED');
});

test('scenario loss: rtpLoss grows while on, toggles off, counts reset on tune', () => {
  const env = makeEnv({ random: 0.5 });
  load(env, false, true);
  tuneAndWait(env, 1, 880 + 190);
  env.clearLog();
  env.advance(2000);
  assert.deepStrictEqual(env.of('stats').map((s) => s.rtpLoss), [0, 0]);
  assert.strictEqual(env.engine.mock.scenario('loss'), true);
  env.clearLog();
  env.advance(3000);
  const loss = env.of('stats').map((s) => s.rtpLoss);
  assert.deepStrictEqual(loss, [37, 74, 111]);
  assert.ok(env.of('stats').every((s) => s.ccErrors > 0));
  assert.strictEqual(env.engine.mock.scenario('loss'), false);
  env.clearLog();
  env.advance(2000);
  assert.deepStrictEqual(env.of('stats').map((s) => s.rtpLoss), [111, 111]);
  env.engine.mock.scenario('loss');
  tuneAndWait(env, 2, 880 + 190 + 1000);
  assert.strictEqual(env.of('stats').pop().rtpLoss, 37);          // reset by the tune, then growing again
});

test('mock.reset clears timers, knowledge, loss and sessions', () => {
  const env = makeEnv({ random: 0 });
  load(env, false, true);
  tuneAndWait(env, 1);
  env.engine.mock.scenario('loss');
  env.engine.send('sweep', { action: 'start' });
  env.engine.mock.reset();
  env.clearLog();
  env.advance(60000);
  assert.strictEqual(env.log.length, 0);
  assert.strictEqual(env.pending(), 0);
  const s = env.engine.mock.snapshot();
  assert.deepStrictEqual([s.phase, s.channelId, s.loss, s.sweeping, s.epg.A], ['idle', null, false, false, 'none']);
  // handlers survive a reset
  load(env, false, true);
  tuneAndWait(env, 1);
  assert.strictEqual(env.of('firstFrame').length, 1);
  assert.strictEqual(env.of('stats').length > 0, true);
  assert.strictEqual(env.of('stats')[0].rtpLoss, 0);
});

test('defaults: real clock and timers are used when nothing is injected', async () => {
  const e = createMockEngine();
  const got = await new Promise((resolve) => {
    e.on('channels', resolve);
    e.send('loadChannels', { separate: false, radio: false });
  });
  assert.strictEqual(got.channels.length, 29);
});

// ---- the two engines side by side (read from the real engine's source: it needs a TV to run)

test('the mock takes every message the real engine takes, and throws on any other', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'js', 'engine.js'), 'utf8');
  const body = /\n    function send\(type, payload\) \{([\s\S]*?)\n        default:/.exec(src);
  assert.ok(body, 'send() of js/engine.js');
  const types = Array.from(body[1].matchAll(/\n        case '(\w+)':/g)).map((m) => m[1]);
  assert.ok(types.length >= 9 && types.indexOf('setFormat') >= 0, types.join(' '));
  const env = makeEnv();
  load(env, false, true);
  const sample = {
    init: { box: '', profile: 'fast' },
    loadChannels: { separate: false, radio: true },
    tune: { channelId: byNum(env, 1).id },
    stop: {},
    selectAudio: { index: 0 },
    selectSubs: { index: null },
    teletext: { on: false },
    sweep: { action: 'stop' },
    setFormat: { format: 1 }
  };
  for (const type of types) {
    assert.ok(sample[type], 'a message of the real engine without an example here: ' + type);
    assert.doesNotThrow(() => { env.engine.send(type, sample[type]); env.advance(3000); }, type);
  }
  assert.deepStrictEqual(Object.keys(sample).sort(), types.slice().sort());
  assert.throws(() => env.engine.send('setFormt', { format: 1 }), /unknown engine message/);
});

test('the mock reports the buffer the real engine would set for the profile', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'js', 'engine.js'), 'utf8');
  const def = /\n    bufferMs: \{ fast: (\d+), stable: (\d+) \},/.exec(src);
  assert.ok(def, 'config.bufferMs of js/engine.js');
  for (const [profile, ms] of [['fast', Number(def[1])], ['stable', Number(def[2])]]) {
    const env = makeEnv();
    env.engine.send('init', { box: '', profile: profile });
    load(env, false, true);
    tuneAndWait(env, 1, 5000);
    assert.strictEqual(env.of('stats').pop().bufferMs, ms, profile);
  }
});
