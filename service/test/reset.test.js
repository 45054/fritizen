// SPDX-License-Identifier: GPL-3.0-or-later
//
// POST /reset: the service's part of the app's reset to the delivery state
// (docs/service-interface.md): the session ends, what is held of the page and of what was
// played is forgotten, the key included; the tune gap and the session file stay.
'use strict';

const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const { test } = require('./lib/harness.js');
const synth = require('./lib/synth.js');
const { setup, waitFor, request, tmpDir, rmDir } = require('./lib/env.js');

const SRC = { data: synth.channel({ seconds: 1 }).data, bps: 2000000 };
const KEY = 'k_0123456789abcdefABCDEF-_';
const NEXT = 'another-key-0123456789';
const HOME = '192.168.178.1';

test('reset: ends the session with a TEARDOWN, forgets the page and what was played, takes the next key', async function () {
  const dir = tmpDir();
  const env = await setup({ box: { sources: { 442: SRC } }, svc: { key: 'claim', stateDir: dir } });
  try {
    const post = function (p, body, key) { return request(env.port, 'POST', p + '?k=' + (key || KEY), body); };
    assert.equal((await post('/tune', { url: synth.url(442) })).status, 200);
    await waitFor(function () { return env.svc.facts; }, 3000, 'facts');
    const ev = env.svc.eventClients;
    const tunedAt = env.svc.lastTuneAt, seq = env.svc.tuneSeq;
    const r = await post('/reset', {});
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, box: env.svc.opt.box });
    assert.equal(env.box.log().pop().method, 'TEARDOWN');
    assert.equal(env.box.openSessions().length, 0);
    assert.equal(ev.length, 0);
    assert.equal(env.svc.key, null);
    assert.equal(env.svc.lastTuneAt, tunedAt, 'the time of the last tune stays: the gap holds across the reset');
    assert.equal(env.svc.tuneSeq, seq);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'fritizen-relay-sessions.json'), 'utf8')).sessions, []);
    // the next page has a new key; the old one is a stranger's then
    const st = await env.get('/status?k=' + NEXT);
    assert.equal(st.status, 200);
    assert.deepEqual([st.json.tune, st.json.facts, st.json.lastError, st.json.lastTeardown, st.json.staleSessions, st.json.state.phase, st.json.state.reason],
      [null, null, null, null, [], 'idle', null]);
    // without the time in front of each line: its milliseconds can be 442 as well
    const lines = (await env.get('/log?k=' + NEXT)).json.lines.map(function (l) { return l.replace(/^\d\d:\d\d:\d\d\.\d{3} /, ''); });
    assert.ok(lines.length > 0 && !/freq=|442/.test(lines.join('\n')), 'the log says nothing of what was tuned: ' + lines.join(' | '));
    assert.equal((await env.get('/ping?k=' + KEY)).status, 403);
    assert.equal((await post('/tune', { url: synth.url(442) }, NEXT)).status, 200);
    const setups = env.box.log().filter(function (x) { return x.method === 'SETUP'; });
    assert.equal(setups.length, 2);
  } finally { await env.close(); rmDir(dir); }
});

test('reset: the box address is the default again; without a session nothing goes to the box', async function () {
  const env = await setup({ svc: { box: HOME } });
  try {
    assert.equal((await request(env.port, 'POST', '/box', { box: '10.1.2.3' })).json.changed, true);
    env.svc.lastFind = { at: Date.now(), result: {} };
    const r = await request(env.port, 'POST', '/reset', {});
    assert.deepEqual([r.status, r.json], [200, { ok: true, box: HOME }]);
    assert.equal(env.svc.box.host, HOME);
    assert.equal(env.svc.lastFind, null);
    assert.equal(env.box.log().length, 0);
    assert.equal((await request(env.port, 'POST', '/reset', {})).status, 200, 'once more is harmless');
  } finally { await env.close(); }
});

test('reset: guarded like every request; GET is refused; a waiting tune is replaced', async function () {
  const env = await setup({ box: { sources: { 442: SRC } }, svc: { key: 'claim', minTuneGapMs: 1500 } });
  try {
    await env.get('/ping?k=' + KEY);
    const bad = await Promise.all([
      request(env.port, 'POST', '/reset', {}), request(env.port, 'POST', '/reset?k=' + NEXT, {}),
      request(env.port, 'POST', '/reset?k=' + KEY, {}, { Origin: 'http://example.org' }), request(env.port, 'POST', '/reset?k=' + KEY, {}, { Host: 'rebind.example' })]);
    assert.deepEqual(bad.map(function (r) { return r.json.error.code; }), ['FORBIDDEN_KEY', 'FORBIDDEN_KEY', 'FORBIDDEN_ORIGIN', 'FORBIDDEN_HOST']);
    assert.equal(env.svc.key, KEY);
    assert.equal((await env.get('/reset?k=' + KEY)).status, 405);
    await request(env.port, 'POST', '/tune?k=' + KEY, { url: synth.url(442) });
    const waiting = request(env.port, 'POST', '/tune?k=' + KEY, { url: synth.url(442), force: true });
    await waitFor(function () { return env.svc.want; }, 1000, 'the waiting tune');
    const r = await request(env.port, 'POST', '/reset?k=' + KEY, {});
    assert.equal(r.status, 200);
    assert.equal((await waiting).json.error.code, 'SUPERSEDED');
    assert.equal(env.box.log().filter(function (x) { return x.method === 'SETUP'; }).length, 1);
  } finally { await env.close(); }
});
