// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Work package E3 (step 6) on the PC: a tune that neither plays nor fails ends in a message.
// The real engine (js/engine.js) against the relay service on a fake box and the fake AVPlay
// (dev/fake-tv.js), as test/engine.e3.test.js. Every path that could leave a tune in tuning /
// waitPsi / waitKeyframe or with an open player and no running clock: a prepare whose callback
// never comes, a prepare that succeeds while the clock never runs, a prepare cut off by the next
// tune (radio to TV), a tune the service never answers, a tune answered with nothing twice
// while the service answers pings (before the limit this one waited for ever), a retry whose
// answer never comes, a service with no data from the box. The stage limits
// (prepareTimeoutMs, runTimeoutMs) count as a failed prepare (one silent retry first);
// tuneLimitMs ends everything else. Skipped without wasm/channel_core.wasm (`make core`).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const env = require('./engine.env.js');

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
function withSilent() {
  return env.synthChannels().concat([{ name: 'Test Stumm', freq: 370, kind: 'tv', pids: PIDS, source: 'silent' }]);
}
const errorOf = (e) => e.since().filter((m) => m.type === 'error').map((m) => m.payload);
const stateMsgs = (e) => e.since().filter((m) => m.type === 'state').map((m) => m.payload.phase);
const waitPhase = (e, phase, ms) => e.wait((m) => m.type === 'state' && m.payload.phase === phase, ms || 15000, 'state ' + phase);
// ms from the tune request (setMark) to the first message of `type`
const msTo = (e, type) => { const m = e.since().find((x) => x.type === type); return m ? m.at - e.since()[0].at : null; };

// short limits for the tests; the defaults are checked in the first test
const FAST = { prepareTimeoutMs: 800, runTimeoutMs: 600, tuneLimitMs: 6000 };

test('E3 limits: the defaults fit one stuck stage and one retry at the TV\'s measured maxima, and assume no tune gap', () => {
  // js/engine.js as the page loads it (a classic script): FTV.ENGINE_DEFAULTS
  const ctx = vm.createContext({ self: {} });
  vm.runInContext(fs.readFileSync(path.join(env.ROOT, 'js', 'engine.js'), 'utf8'), ctx);
  const D = ctx.self.FTV.ENGINE_DEFAULTS;
  // measured on the TV (50 first pictures)
  const M = { prepareMs: 4465, playToRunMs: 1983, tuneMs: 308, zapMs: 4918 };
  assert.ok(D.prepareTimeoutMs >= 1.5 * M.prepareMs, 'prepare limit ' + D.prepareTimeoutMs);
  assert.ok(D.runTimeoutMs >= 2 * M.playToRunMs, 'run limit ' + D.runTimeoutMs);
  const stuck = Math.max(D.prepareTimeoutMs, M.prepareMs + D.runTimeoutMs);
  const retry = M.tuneMs + M.prepareMs + M.playToRunMs;
  assert.ok(D.tuneLimitMs >= stuck + 600 + retry, 'tune limit ' + D.tuneLimitMs + ' < ' + (stuck + 600 + retry));
  assert.ok(D.tuneLimitMs <= 4 * M.zapMs, 'tune limit not far above the slowest zap');
  assert.strictEqual(D.minTuneGapMs, 2000, 'the default gap (the limit counts from POST /tune, not from the request)');
});

test('E3 limits: prepare callback never comes: one silent retry, then it plays', { skip }, () => withEngine({ engine: { config: FAST, avplay: { prepareNeverOnce: true } } }, async (e) => {
  await e.boot();
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  assert.deepStrictEqual(errorOf(e), []);
  assert.deepStrictEqual(stateMsgs(e), ['tuning', 'waitPsi', 'waitKeyframe', 'playing']);
  const cur = e.engine.real.current();
  assert.strictEqual(cur.prepRetries, 1);
  assert.ok(/prepareAsync: no callback within 800 ms/.test(cur.retryLog[0].error), cur.retryLog[0].error);
  assert.strictEqual(cur.retryLog[0].result, 'reopened');
  assert.strictEqual(e.av.stats().prepareHung, 1);
}));

test('E3 limits: prepare callback never comes, also after the retry: UNSUPPORTED_FORMAT well before the limit', { skip }, () => withEngine({ engine: { config: FAST, avplay: { prepareNever: true } } }, async (e) => {
  await e.boot();
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await waitPhase(e, 'error');
  const err = errorOf(e);
  assert.deepStrictEqual(err.map((x) => x.code), ['UNSUPPORTED_FORMAT']);
  assert.ok(/AVPlay prepare: prepareAsync: no callback within 800 ms \(after 1 retry\)/.test(err[0].detail), err[0].detail);
  assert.ok(msTo(e, 'error') < FAST.tuneLimitMs, 'error after ' + msTo(e, 'error') + ' ms');
  assert.strictEqual(e.av.stats().prepareHung, 2);
}));

test('E3 limits: prepare succeeds, the clock never runs: one silent retry, then it plays; every time: UNSUPPORTED_FORMAT', { skip }, () => withEngine({ engine: { config: FAST, avplay: { clockStuckOnce: true } } }, async (e) => {
  await e.boot();
  const hd = e.channel('Test HD'), sd = e.channel('Test SD');
  e.setMark();
  e.engine.send('tune', { channelId: hd.id });
  await e.playing('Test HD');
  assert.deepStrictEqual(errorOf(e), []);
  let cur = e.engine.real.current();
  assert.strictEqual(cur.prepRetries, 1);
  assert.strictEqual(cur.retryLog[0].stage, 'run');
  assert.ok(/no running picture within 600 ms after play\(\)/.test(cur.retryLog[0].error), cur.retryLog[0].error);

  e.av.setOpts({ clockStuck: true });
  e.setMark();
  e.engine.send('tune', { channelId: sd.id });
  await waitPhase(e, 'error');
  const err = errorOf(e);
  assert.deepStrictEqual(err.map((x) => [x.code, x.channelId]), [['UNSUPPORTED_FORMAT', sd.id]]);
  assert.ok(/AVPlay run: no running picture within 600 ms after play\(\) \(after 1 retry\)/.test(err[0].detail), err[0].detail);
  assert.ok(stateMsgs(e).indexOf('playing') < 0, 'never playing');
  assert.ok(e.av.stats().clockStuck >= 3);
}));

test('E3 limits: radio to TV, the prepare after the cut-off radio prepare never calls back: the retry plays it', { skip }, () => withEngine({ engine: { config: FAST, avplay: { radioPrepareDelayMs: 4000, hangAfterAbortedPrepare: true } } }, async (e) => {
  await e.boot();
  const radio = e.channel('Test Radio'), hd = e.channel('Test HD');
  e.engine.send('tune', { channelId: radio.id });
  await e.wait((m) => m.type === 'state' && m.payload.channelId === radio.id && m.payload.phase === 'waitKeyframe', 8000, 'radio waitKeyframe');
  e.setMark();
  e.engine.send('tune', { channelId: hd.id });   // held by the 2 s gap; the radio still prepares
  await e.playing('Test HD');
  assert.deepStrictEqual(errorOf(e), []);
  const cur = e.engine.real.current();
  assert.strictEqual(cur.prepRetries, 1);
  assert.ok(/no callback within 800 ms/.test(cur.retryLog[0].error), cur.retryLog[0].error);
  const st = e.av.stats();
  assert.ok(st.abortedPrepares >= 1 && st.prepareHung === 1, JSON.stringify(st));
}));

test('E3 limits: a tune the service never answers ends as BOX_UNREACHABLE at the limit, counted from POST /tune', { skip }, () => withEngine({ engine: { config: { tuneLimitMs: 1500 } } }, async (e) => {
  await e.boot();
  const svc = e.engine.real.service;
  const orig = svc.tune;
  svc.tune = () => new Promise(() => {});
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await waitPhase(e, 'error', 6000);
  svc.tune = orig;
  const err = errorOf(e);
  assert.deepStrictEqual(err.map((x) => x.code), ['BOX_UNREACHABLE']);
  assert.ok(/no answer to the tune within 2 s/.test(err[0].detail), err[0].detail);
  const ms = msTo(e, 'error');
  assert.ok(ms >= 1450 && ms < 3000, 'error after ' + ms + ' ms');
  assert.deepStrictEqual(stateMsgs(e), ['tuning', 'error']);
  const h = e.engine.real.snapshot().history.slice(-1)[0];
  assert.strictEqual(h.expired.stage, 'not open');
}));

test('E3 limits: no answer twice while the service answers pings (waited for ever before): BOX_UNREACHABLE at the limit', { skip }, () => withEngine({ engine: { config: { tuneLimitMs: 4500, serviceLostFailMs: 800 } } }, async (e) => {
  await e.boot();
  const svc = e.engine.real.service;
  const orig = svc.tune;
  let asked = 0;
  svc.tune = () => { asked += 1; return Promise.resolve({ ok: false, status: 0, json: null, error: 'timeout after 15000 ms', ms: 1 }); };
  // without the limit (as before it existed) nothing ends this tune
  e.engine.real.config.tuneLimitMs = 1e9;
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test SD').id });
  await env.sleep(5000);
  assert.deepStrictEqual(errorOf(e), []);
  assert.strictEqual(stateMsgs(e).slice(-1)[0], 'tuning');
  assert.strictEqual(asked, 2);
  e.engine.send('stop', {});
  e.engine.real.config.tuneLimitMs = 4500;
  asked = 0;
  await env.sleep(2100);
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  // the second ask waits for the 2 s tune gap; then past the service-lost rule's 0.8 s: that
  // rule leaves a tune alone while the service answers
  await env.sleep(3600);
  assert.deepStrictEqual(errorOf(e), [], 'nothing ended it before the limit');
  assert.strictEqual(asked, 2, 'asked twice (the second ask after a good ping)');
  await waitPhase(e, 'error', 5000);
  svc.tune = orig;
  const err = errorOf(e);
  assert.deepStrictEqual(err.map((x) => x.code), ['BOX_UNREACHABLE']);
  assert.ok(/no answer to the tune within 5 s \(the service answers pings\)/.test(err[0].detail), err[0].detail);
}));

test('E3 limits: the retry\'s answer never comes: UNSUPPORTED_FORMAT at the limit', { skip }, () => withEngine({ engine: { config: { tuneLimitMs: 2500 }, avplay: { failPrepareOnce: true } } }, async (e) => {
  await e.boot();
  const svc = e.engine.real.service;
  const orig = svc.tune;
  svc.tune = (url, o) => (o && o.reuse === 'only' ? new Promise(() => {}) : orig(url, o));
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await waitPhase(e, 'error', 6000);
  svc.tune = orig;
  const err = errorOf(e);
  assert.deepStrictEqual(err.map((x) => x.code), ['UNSUPPORTED_FORMAT']);
  assert.ok(/AVPlay closed for the retry: no running picture within 3 s \(after 1 retry\)/.test(err[0].detail), err[0].detail);
}));

test('E3 limits: no picture data from the box (the service\'s own limits off): NO_DATA at the limit', { skip }, () => withEngine({
  world: { channels: withSilent(), svc: { noDataMs: 60000, psiTimeoutMs: 60000 } },
  engine: { config: { tuneLimitMs: 2000, prepareTimeoutMs: 30000 } }
}, async (e) => {
  await e.boot();
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test Stumm').id });
  await waitPhase(e, 'error', 6000);
  const err = errorOf(e);
  assert.deepStrictEqual(err.map((x) => x.code), ['NO_DATA']);
  assert.ok(/no picture data from the box within 2 s \(service (waitPsi|tuning), AVPlay prepare\)/.test(err[0].detail), err[0].detail);
}));

test('E3 limits: a tune that plays, one that is superseded and one that is stopped get no late error; the gap hold is not counted', { skip }, () => withEngine({ engine: { config: { tuneLimitMs: 1500 } } }, async (e) => {
  await e.boot();
  const hd = e.channel('Test HD'), sd = e.channel('Test SD');
  e.setMark();
  e.engine.send('tune', { channelId: hd.id });
  e.engine.send('tune', { channelId: sd.id });   // supersedes HD; held by the 2 s gap, longer than the limit
  await e.playing('Test SD', 8000);
  await env.sleep(2000);
  assert.deepStrictEqual(errorOf(e), []);
  assert.ok(e.engine.real.current().heldMs > 1500, 'held ' + e.engine.real.current().heldMs + ' ms');
  e.setMark();
  e.engine.send('tune', { channelId: hd.id });
  await env.sleep(2100);   // the gap passed, the tune is sent: stop it at once
  e.engine.send('stop', {});
  await env.sleep(2000);
  assert.deepStrictEqual(errorOf(e), []);
}));

// ---- limits on what comes from outside (security review before 1.0)

test('net.lines: a line of more than 256 KiB is dropped up to its end; the lines after it come', () => {
  const net = require('../js/engine/net.js');
  const got = [];
  const feed = net.lines((l) => got.push(l.length > 20 ? l.length : l));
  feed('one\ntw');
  feed('o\n');
  for (let i = 0; i < 40; i++) feed('x'.repeat(10000));   // 400 000 characters without an end
  feed('tail of the long line\nthree\n\nfour\n');
  assert.deepStrictEqual(got, ['one', 'two', 'three', 'four']);
  // a long line that is complete is taken
  feed('y'.repeat(200000) + '\nfive\n');
  assert.deepStrictEqual(got.slice(4), [200000, 'five']);
});

// The rule stands three times, once on each side of a border that trusts nothing it is given:
// the store (what is entered and kept), the engine (what it is sent) and the relay service.
test('an address of a home network: the store, the engine and the service decide alike', () => {
  const rules = {
    'engine (net.isHomeIpv4)': require('../js/engine/net.js').isHomeIpv4,
    'store (selectors.homeIpv4)': require('./state.helpers.js').createStore.selectors.homeIpv4,
    'service (isPrivateIpv4)': require('../service/lib/target.js').isPrivateIpv4
  };
  const yes = ['192.168.178.1', '192.168.0.1', '192.168.255.255', '10.0.0.1', '10.255.255.254', '172.16.0.1', '172.31.255.254', '169.254.1.1'];
  const no = ['', '192.168.178', '192.168.178.1.1', '192.168.178.256', '192.168.178.01', '172.15.0.1', '172.32.0.1', '8.8.8.8', '127.0.0.1',
    '0.0.0.0', '11.0.0.1', '192.169.0.1', '169.253.1.1', '100.64.0.1', '0x7f.0.0.1', '192.168.178.1:80', ' 192.168.178.1', '192.168.178.1 ',
    'fritz.box', '[::1]', '1.1', null, undefined, 3232281089];
  for (const name of Object.keys(rules)) {
    for (const a of yes) assert.strictEqual(rules[name](a), true, name + ': ' + a);
    for (const a of no) assert.strictEqual(rules[name](a), false, name + ': ' + String(a));
  }
});
