// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// The box address between the engine and the relay service (POST /box): the service talks to
// one address, and the engine names the host of the channel's URL before it tunes whenever the
// service reports another one. Real engine, real service, fake box; skipped without
// wasm/channel_core.wasm (`make core`).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const env = require('./engine.env.js');

const skip = fs.existsSync(env.WASM) ? false : 'wasm/channel_core.wasm missing – build it with `make core`';
const OTHER = '192.168.0.1';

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

async function post(world, path, body) {
  const r = await fetch(world.serviceBase + path, { method: 'POST', body: JSON.stringify(body) });
  return { status: r.status, json: await r.json() };
}
const boxLines = (e) => e.engine.real.log().filter((l) => /box address/.test(l));

test('box address: a service on its default needs no word; nothing is asked', { skip }, () => withEngine({}, async (e, world) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  assert.strictEqual(world.svc.box.host, env.BOX);
  assert.deepStrictEqual(boxLines(e), []);
}));

test('box address: a service with another address is told the one of the channel list before the tune', { skip },
  () => withEngine({ world: { svc: { box: OTHER } } }, async (e, world) => {
    assert.strictEqual(world.svc.box.host, OTHER);
    await e.boot();
    e.engine.send('tune', { channelId: e.channel('Test HD').id });
    await e.playing('Test HD');
    assert.deepStrictEqual(e.of('error'), []);
    assert.strictEqual(world.svc.box.host, env.BOX);
    assert.strictEqual(boxLines(e).length, 1, boxLines(e).join('\n'));
    assert.match(boxLines(e)[0], new RegExp('box address ' + env.BOX.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&') + ' set'));
    // the next change asks nothing
    e.engine.send('tune', { channelId: e.channel('Test SD').id });
    await e.playing('Test SD');
    assert.strictEqual(boxLines(e).length, 1);
  }));

test('box address: changed behind the engine\'s back, the tune is refused once, named again and plays', { skip },
  // no ping in between, so the engine cannot learn the change before it tunes
  () => withEngine({ engine: { config: { pingMs: 60000 } } }, async (e, world) => {
  await e.boot();
  e.engine.send('tune', { channelId: e.channel('Test HD').id });
  await e.playing('Test HD');
  // as a service started again unnoticed would be: on another address than the engine assumes
  const r = await post(world, '/box', { box: OTHER });
  assert.deepStrictEqual([r.status, r.json.ok, r.json.changed], [200, true, true]);
  assert.strictEqual(world.svc.box.host, OTHER);
  e.setMark();
  e.engine.send('tune', { channelId: e.channel('Test SD').id });
  await e.playing('Test SD', 20000);
  assert.deepStrictEqual(e.since().filter((m) => m.type === 'error'), []);
  assert.strictEqual(world.svc.box.host, env.BOX);
  assert.ok(e.engine.real.log().some((l) => /BAD_TARGET.*naming the box address again/.test(l)));
}));

test('box address: a list that names an address outside a home network ends with BOX_UNREACHABLE', { skip },
  () => withEngine({ world: { channels: env.synthChannels().map((c) => Object.assign({}, c, { host: '8.8.8.8' })) } }, async (e, world) => {
    await e.boot();
    e.engine.send('tune', { channelId: e.channel('Test HD').id });
    const m = await e.wait((x) => x.type === 'error', 10000, 'error');
    assert.strictEqual(m.payload.code, 'BOX_UNREACHABLE');
    assert.match(m.payload.detail, /^BAD_BOX: /);
    assert.strictEqual(world.box.log().filter((x) => x.method === 'SETUP').length, 0);
  }));

test('box address: a change while a channel plays ends that session at the old address, then tunes at the new one', { skip },
  () => withEngine({ world: { channels: env.synthChannels().map((c) => (c.name === 'Test SD' ? Object.assign({}, c, { host: OTHER }) : c)) } }, async (e, world) => {
    await e.boot();
    e.engine.send('tune', { channelId: e.channel('Test HD').id });
    await e.playing('Test HD');
    e.setMark();
    e.engine.send('tune', { channelId: e.channel('Test SD').id });
    await e.playing('Test SD', 20000);
    assert.deepStrictEqual(e.since().filter((m) => m.type === 'error'), []);
    assert.strictEqual(world.svc.box.host, OTHER);
    // the fake box saw: the first channel, its TEARDOWN, and only then the SETUP of the second
    const methods = world.methods().filter((m) => m === 'SETUP' || m === 'TEARDOWN');
    assert.deepStrictEqual(methods, ['SETUP', 'TEARDOWN', 'SETUP']);
    const setups = world.box.log().filter((r) => r.method === 'SETUP');
    assert.match(setups[1].url || setups[1].uri || JSON.stringify(setups[1]), /192\.168\.0\.1/);
    // and back
    e.setMark();
    e.engine.send('tune', { channelId: e.channel('Test HD Zwei').id });
    await e.playing('Test HD Zwei', 20000);
    assert.deepStrictEqual(e.since().filter((m) => m.type === 'error'), []);
    assert.strictEqual(world.svc.box.host, env.BOX);
  }));
