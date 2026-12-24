// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// The programme data of every multiplex (the engine's `sweep`) and the programme data kept
// across starts, on the PC: the real engine (js/engine.js) against the relay service on a fake
// box and the fake AVPlay, as test/engine.e3.test.js. The fake box sends the same synthetic
// service on every frequency, so the tests look at which channels have programme data, not at
// whose it is. Skipped without wasm/channel_core.wasm (`make core`).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const env = require('./engine.env.js');

const skip = fs.existsSync(env.WASM) ? false : 'wasm/channel_core.wasm missing – build it with `make core`';
const PIDS = [0, 16, 17, 18, 20, 0x100, 0x101, 0x102];
// the reading time of the tests: long enough for the fake box's tables to come on a busy PC
const READ_MS = 1500;

async function withEngine(opts, fn) {
  const world = await env.startWorld(opts.world);
  const e = env.startEngine(world, Object.assign({}, opts.engine, { config: Object.assign({ tablesReadMs: READ_MS, keepEveryMs: 0 }, (opts.engine || {}).config) }));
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

// the synthetic channels without the one whose multiplex has no free receiver: 330 (two
// channels), 346 and 306 (radio)
const good = () => env.synthChannels().filter((c) => c.name !== 'Test Belegt');
const progress = (e) => e.since().filter((m) => m.type === 'sweepProgress').map((m) => m.payload);
const phases = (e) => e.since().filter((m) => m.type === 'state').map((m) => m.payload.phase);
const done = (e, ms) => e.wait((m) => m.type === 'sweepProgress' && m.payload.done, ms || 30000, 'the sweep\'s last message');
const tablesEnd = (e, n) => env.waitFor(() => e.engine.real.snapshot().tablesLog.filter((m) => m.event === 'end').length >= n, 8000, n + ' tables sessions ended');
const setups = (world) => world.box.log('SETUP').map((r) => ({ t: r.t, freq: (/[?&]freq=(\d+)/.exec(r.uri) || [])[1], pids: (/[?&]pids=([0-9,]+)/.exec(r.uri) || [])[1] }));

async function playHd(e) {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  await tablesEnd(e, 1);
  const first = e.engine.real.snapshot().tablesLog.find((m) => m.event === 'end');
  assert.strictEqual(first.read, true, 'the multiplex that plays was read: ' + JSON.stringify(first));
}

test('sweep: every multiplex that is due is read with the picture paused, then the channel plays again', { skip }, () => withEngine({ world: { channels: good() }, engine: { keep: env.memKeep() } }, async (e, world) => {
  await playHd(e);
  const hd = e.channel('Test HD').id;
  const before = setups(world).length;
  e.setMark();
  e.engine.send('sweep', { action: 'start' });
  const last = await done(e);
  await e.playing('Test HD');

  // the messages: paused first, a progress message per multiplex, the last one, the channel again
  const order = e.since().filter((m) => m.type === 'state' || m.type === 'sweepProgress')
    .map((m) => m.type === 'state' ? m.payload.phase : (m.payload.done ? 'done' : 'mux ' + m.payload.index + '/' + m.payload.total));
  assert.deepStrictEqual(order.slice(0, 5), ['paused', 'mux 0/2', 'mux 1/2', 'done', 'tuning'], order.join(' '));
  assert.strictEqual(e.since().find((m) => m.type === 'state').payload.channelId, hd);
  assert.deepStrictEqual([last.payload.index, last.payload.total], [2, 2]);
  const steps = progress(e).filter((p) => !p.done);
  assert.deepStrictEqual(steps.map((p) => p.reason), ['missing', 'missing']);
  assert.deepStrictEqual(steps.map((p) => p.mux.split('/')[0]).sort(), ['306', '346'], 'the multiplex that played is not read again');
  assert.deepStrictEqual([last.payload.mux, last.payload.reason], [steps[1].mux, steps[1].reason]);

  // the box: a tables-only session per multiplex, each after a TEARDOWN, never two SETUPs
  // within the tune gap; then the channel's own session
  const s = setups(world).slice(before);
  assert.deepStrictEqual(s.map((x) => x.pids === '0,16,17,18,20'), [true, true, false]);
  assert.strictEqual(s[2].freq, '330');
  const all = setups(world);
  // (the gap is counted between the requests to the service; 1950 as in test/engine.e3.test.js)
  for (let i = 1; i < all.length; i++) assert.ok(all[i].t - all[i - 1].t >= 1950, 'SETUPs ' + (all[i].t - all[i - 1].t) + ' ms apart');
  const methods = world.methods().filter((m) => m === 'SETUP' || m === 'TEARDOWN').join(' ');
  assert.doesNotMatch(methods, /SETUP SETUP/, methods);
  assert.doesNotMatch(world.methods().join(' '), /GET_PARAMETER/);

  // every channel has programme data now; it was handed out to be kept
  const withData = {};
  e.of('epg').forEach((m) => { withData[m.channelId] = m.status; });
  for (const c of e.engine.real.channels()) assert.notStrictEqual(withData[c.id] || 'none', 'none', c.name);
  const snap = e.engine.real.snapshot();
  assert.strictEqual(snap.sweep, null);
  assert.deepStrictEqual([snap.sweeps[0].read, snap.sweeps[0].failed, snap.sweeps[0].ended], [2, 0, 'done']);
  assert.ok(snap.sweeps[0].steps.every((x) => x.result === 'read' && x.tables.ms >= READ_MS), JSON.stringify(snap.sweeps[0].steps));
  await env.waitFor(() => e.engine.real.snapshot().kept.saved && e.engine.real.snapshot().kept.saved.read === 3, 3000, 'the snapshot with three multiplexes read');

  // nothing is due right after it: one message, the picture stays
  e.setMark();
  e.engine.send('sweep', { action: 'start' });
  const none = await done(e, 3000);
  assert.deepStrictEqual(none.payload, { index: 0, total: 0, mux: '', reason: 'refresh', done: true });
  await env.sleep(300);
  assert.deepStrictEqual(phases(e), []);
  assert.strictEqual(setups(world).length, all.length);
}));

test('sweep: a tune, `sweep stop`, a stop and hiding the app end it without a last message', { skip }, () => withEngine({ world: { channels: good() } }, async (e, world) => {
  await playHd(e);
  const first = () => e.wait((m) => m.type === 'sweepProgress' && !m.payload.done, 5000, 'the first progress message');

  // a tune: the channel asked for plays, the sweep is over
  e.setMark();
  e.engine.send('sweep', { action: 'start' });
  await first();
  e.engine.send('tune', { channelId: e.channel('Test SD').id });
  await e.playing('Test SD');
  assert.deepStrictEqual(progress(e).filter((p) => p.done), []);
  assert.match(e.engine.real.snapshot().sweeps[0].ended, /^cancelled \(tune\)/);
  await tablesEnd(e, e.engine.real.snapshot().tablesLog.filter((m) => m.event === 'end').length + 1);

  // sweep stop: the channel that played comes back (one multiplex is still due: 306)
  e.setMark();
  e.engine.send('sweep', { action: 'start' });
  await first();
  assert.deepStrictEqual(phases(e), ['paused']);
  e.engine.send('sweep', { action: 'stop' });
  await e.playing('Test SD');
  assert.deepStrictEqual(progress(e).filter((p) => p.done), []);

  // stop: idle, the tuner released
  e.setMark();
  e.engine.send('sweep', { action: 'start' });
  await first();
  e.engine.send('stop', {});
  await e.wait((m) => m.type === 'state' && m.payload.phase === 'idle', 3000, 'idle');
  await env.waitFor(() => world.box.sessions.size === 0, 5000, 'no box session');
  await env.sleep(2600);
  assert.deepStrictEqual(progress(e).filter((p) => p.done), []);
  assert.strictEqual(e.engine.real.snapshot().sweep, null);

  // hidden while it runs: idle and no session; visible again: the channel of before
  e.engine.send('tune', { channelId: e.channel('Test SD').id });
  await e.playing('Test SD');
  e.setMark();
  e.engine.send('sweep', { action: 'start' });
  await first();
  e.doc.setHidden(true);
  await e.wait((m) => m.type === 'state' && m.payload.phase === 'idle', 3000, 'idle when hidden');
  await env.waitFor(() => world.box.sessions.size === 0, 5000, 'no box session while hidden');
  e.doc.setHidden(false);
  await e.playing('Test SD');
  assert.deepStrictEqual(progress(e).filter((p) => p.done), []);
  // a sweep asked for while hidden does not start
  assert.doesNotMatch(world.methods().join(' '), /GET_PARAMETER/);
}));

test('sweep: a multiplex without data is passed over; no free receiver ends the sweep early', { skip }, async () => {
  // 370 sends nothing after PLAY: it counts as failed, the sweep goes on
  const silent = good().concat([{ name: 'Test Stumm', freq: 370, kind: 'tv', pids: PIDS, source: 'silent' }]);
  await withEngine({ world: { channels: silent } }, async (e) => {
    await playHd(e);
    e.setMark();
    e.engine.send('sweep', { action: 'start' });
    const last = await done(e, 40000);
    assert.deepStrictEqual([last.payload.index, last.payload.total], [3, 3]);
    await e.playing('Test HD');
    const sw = e.engine.real.snapshot().sweeps[0];
    assert.deepStrictEqual([sw.read, sw.failed, sw.ended], [2, 1, 'done']);
    const bad = sw.steps.find((x) => x.mux.indexOf('370/') === 0);
    assert.match(bad.result, /^no tables/, JSON.stringify(bad));
    // it is due again at once (it was never read), the others are not
    e.setMark();
    e.engine.send('sweep', { action: 'start' });
    const again = await e.wait((m) => m.type === 'sweepProgress', 5000, 'a second sweep');
    assert.deepStrictEqual([again.payload.total, again.payload.mux.split('/')[0], again.payload.done], [1, '370', false]);
    e.engine.send('sweep', { action: 'stop' });
    await e.playing('Test HD');
  });

  // 354 answers 503: the box has no free receiver. The sweep ends with multiplexes left
  // (index < total) and the channel is tuned again.
  await withEngine({ world: { channels: env.synthChannels() } }, async (e) => {
    await playHd(e);
    e.setMark();
    e.engine.send('sweep', { action: 'start' });
    const last = await done(e, 40000);
    assert.ok(last.payload.index < last.payload.total, JSON.stringify(last.payload));
    assert.match(e.engine.real.snapshot().sweeps[0].ended, /^ended early \(TUNERS_BUSY/);
    await e.playing('Test HD');
    assert.deepStrictEqual(e.since().filter((m) => m.type === 'error'), []);
  });
});

test('kept programme data: what was read is there after a new start, before any tune', { skip }, async () => {
  const keep = env.memKeep();
  const world = await env.startWorld({ channels: good() });
  const cfg = { config: { tablesReadMs: READ_MS, keepEveryMs: 0 }, keep };
  try {
    const a = env.startEngine(world, cfg);
    try {
      await a.boot();
      assert.strictEqual(a.of('epg').length, 0);
      assert.deepStrictEqual(a.engine.real.snapshot().kept.loaded.bytes, 0);
      a.engine.send('tune', { channelId: a.channel('Test HD').id });
      await a.playing('Test HD');
      await env.waitFor(() => keep.saves.length >= 1, 5000, 'a snapshot handed out');
      assert.deepStrictEqual([keep.saves[0].muxes, keep.saves[0].read], [3, 1]);
      assert.ok(keep.saves[0].bytes > 100);
    } finally { a.engine.real.close(); }
    await env.sleep(300);

    const b = env.startEngine(world, cfg);
    try {
      await b.boot();
      // the channels of the multiplex read before the start have their programmes with the list
      await b.wait((m) => m.type === 'epg', 3000, 'programme data from the snapshot');
      const hd = b.of('epg').find((m) => m.channelId === b.channel('Test HD').id);
      assert.ok(hd && hd.events.length >= 1 && /jetzt$/.test(hd.events[0].title), JSON.stringify(hd));
      const kept = b.engine.real.snapshot().kept;
      assert.ok(kept.loaded.bytes > 100 && kept.loaded.muxes === 1 && kept.loaded.channels >= 1, JSON.stringify(kept));
      assert.strictEqual(world.box.log('SETUP').length, 1, 'nothing was tuned for it');
      // a sweep after that start reads the two other multiplexes only
      b.engine.send('sweep', { action: 'start' });
      const p = await b.wait((m) => m.type === 'sweepProgress', 5000, 'progress');
      assert.strictEqual(p.payload.total, 2);
      b.engine.send('stop', {});
      await env.sleep(300);
    } finally { b.engine.real.close(); }

    // a store that never answers: the start goes on without it
    const never = { load: () => new Promise(() => {}), save: () => Promise.resolve(false) };
    const c = env.startEngine(world, { config: { tablesReadMs: READ_MS, keepLoadMs: 200 }, keep: never });
    try {
      await c.boot();
      assert.strictEqual(c.engine.real.channels().length, good().length);
      assert.match(c.engine.real.snapshot().kept.error, /not read within 200 ms/);
    } finally { c.engine.real.close(); }
    // a record that is no snapshot: refused, the list comes
    const junk = { load: () => Promise.resolve({ bytes: new TextEncoder().encode('{"x":1}').buffer, at: 1 }), save: () => Promise.resolve(true) };
    const d = env.startEngine(world, { config: { tablesReadMs: READ_MS }, keep: junk });
    try {
      await d.boot();
      assert.strictEqual(d.engine.real.channels().length, good().length);
      assert.match(d.engine.real.snapshot().kept.error, /BAD_SNAPSHOT/);
    } finally { d.engine.real.close(); }
  } finally {
    await env.sleep(100);
    await world.close();
  }
});

// The stored copy (all three multiplexes) comes after the start gave up waiting for it: whatever
// is read or handed out before, during and after, it is never replaced by less.
test('kept programme data that comes late is taken in; no order of events stores less than there was', { skip }, async () => {
  const world = await env.startWorld({ channels: good() });
  const cfg = (keep, more) => ({ config: Object.assign({ tablesReadMs: READ_MS, keepEveryMs: 0, keepLoadMs: 50 }, more), keep });
  const muxes = (rec) => JSON.parse(new TextDecoder().decode(rec.bytes)).scans.map((s) => s[0].split('/')[0]).sort();
  const ALL = ['306', '330', '346'];
  // a store whose first `load` is answered when the test says so
  const gated = (rec) => {
    const k = env.memKeep(), load = k.load;
    k.rec = rec;
    k.open = null;
    const gate = new Promise((resolve) => { k.open = resolve; });
    let n = 0;
    k.load = () => { const r = load(); return n++ ? r : gate.then((v) => (v === undefined ? r : v.value)); };
    return k;
  };
  const run = async (keep, fn, more) => {
    const e = env.startEngine(world, cfg(keep, more));
    try {
      await e.boot();
      await fn(e);
    } catch (err) {
      err.message += '\n--- engine log\n' + e.engine.real.log().slice(-40).join('\n');
      throw err;
    } finally { e.engine.real.close(); await env.sleep(100); }
  };
  const tune = (e) => { e.engine.send('tune', { channelId: e.channel('Test HD').id }); return e.playing('Test HD'); };
  const radio = (e) => e.of('epg').some((m) => m.channelId === e.engine.real.channels().find((c) => c.kind === 'radio').id && m.events.length);
  try {
    const full = env.memKeep();
    await run(full, async (e) => {
      e.engine.send('sweep', { action: 'start' });
      await done(e);
    }, { keepLoadMs: 1500 });
    assert.deepStrictEqual(muxes(full.rec), ALL);

    // 1. a reading ends and its snapshot is handed out, then the copy comes
    let k = gated(full.rec);
    await run(k, async (e) => {
      await tune(e);
      await tablesEnd(e, 1);
      await env.sleep(100);
      assert.deepStrictEqual(k.saves, [], 'nothing is stored while the copy is not known');
      assert.ok(!radio(e));
      k.open();
      await env.waitFor(() => k.saves.length === 1, 3000, 'both together stored');
      assert.deepStrictEqual([k.saves[0].read, muxes(k.rec)], [3, ALL]);
      assert.ok(radio(e), 'its programmes reach the page');
      assert.strictEqual(e.engine.real.snapshot().kept.loaded.muxes, 3);
    });
    // 2. it comes while a reading runs: that goes on, and its end stores both
    k = gated(full.rec);
    await run(k, async (e) => {
      await tune(e);
      assert.strictEqual(e.engine.real.snapshot().tablesLog.filter((m) => m.event === 'end').length, 0);
      k.open();
      await env.waitFor(() => radio(e), 3000, 'the kept programmes');
      await tablesEnd(e, 1);
      assert.strictEqual(e.engine.real.snapshot().tablesLog.find((m) => m.event === 'end').read, true);
      await env.waitFor(() => k.saves.length >= 1, 3000, 'stored');
      assert.deepStrictEqual(muxes(k.rec), ALL);
    });
    // 3. it comes before anything is read; 4. never, also when the app is hidden
    k = gated(full.rec);
    await run(k, async (e) => {
      k.open();
      await env.waitFor(() => radio(e), 3000, 'the kept programmes');
      assert.deepStrictEqual(k.saves, [], 'nothing new');
      await tune(e);
      await tablesEnd(e, 1);
      await env.waitFor(() => k.saves.length >= 1, 3000, 'stored');
      assert.deepStrictEqual(muxes(k.rec), ALL);
    });
    k = gated(full.rec);
    await run(k, async (e) => {
      await tune(e);
      await tablesEnd(e, 1);
      e.doc.setHidden(true);
      await env.sleep(200);
      assert.deepStrictEqual([k.saves, muxes(k.rec)], [[], ALL]);
    });
    // 5. there was none, or none that can be used: what was read by then is stored
    for (const value of [null, { bytes: new TextEncoder().encode('{"x":1}').buffer, at: 1 }]) {
      k = gated(null);
      await run(k, async (e) => {
        await tune(e);
        await tablesEnd(e, 1);
        await env.sleep(100);
        assert.deepStrictEqual(k.saves, []);
        k.open({ value });
        await env.waitFor(() => k.saves.length === 1, 3000, 'what waited is stored');
        assert.deepStrictEqual(muxes(k.rec), ['330']);
      });
    }
    // 6. the database failed at the start: asked once more before anything is stored
    k = gated(full.rec);
    k.open({ value: undefined });
    await run(k, async (e) => {
      await tune(e);
      await tablesEnd(e, 1);
      await env.waitFor(() => k.saves.length >= 1, 3000, 'stored');
      assert.deepStrictEqual([k.loads, muxes(k.rec)], [2, ALL]);
    });
  } finally {
    await env.sleep(100);
    await world.close();
  }
});
