// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// The reader of the service's own log in the unattended E3 pages (dev/e3/common.js,
// FTV_E3U.rtspLog): RTSP requests and their answers from GET /log, what counts as a request
// without an answer (the stop rules of round B and the tune-gap run), the overlap of two polls,
// the lines of before the run, midnight.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load() {
  const window = {};
  const ctx = vm.createContext({ window, Date, Math, JSON, Promise, setTimeout, clearTimeout, Object, Array, Number, String, Error, isFinite });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'dev', 'e3', 'common.js'), 'utf8'), ctx);
  return window.FTV_E3U;
}

// arrays made inside the vm context are of another realm: compare plain copies
function plain(x) { return JSON.parse(JSON.stringify(x)); }

// a log line as service/lib/util.js LogRing writes it
function line(ms, text) { return new Date(ms).toISOString().slice(11, 23) + ' ' + text; }

function feed() {
  const answers = [];
  const get = () => Promise.resolve(answers.shift());
  return { get, push: (lines) => answers.push({ ok: true, status: 200, json: { ok: true, lines } }), fail: () => answers.push({ ok: false, status: 0, error: 'timeout' }) };
}

test('requests and answers are paired by method and round trip; the unanswered one is found after 3 s', async () => {
  const U = load();
  const f = feed();
  const t0 = Date.now() - 10000;
  const L = U.rtspLog(f.get, t0 - 5000);
  const lines = [
    line(t0, 'rtsp >>> TEARDOWN rtsp://192.168.178.1:554/stream=5 (Session 501)'),
    line(t0 + 1, 'rtsp <<< 200 OK (TEARDOWN, 0.9 ms)'),
    line(t0 + 2, 'rtsp >>> SETUP rtsp://192.168.178.1:554/?avm=1&freq=330&pids=0,16'),
    line(t0 + 40, 'rtsp <<< 200 OK (SETUP, 38.2 ms)'),
    line(t0 + 41, 'rtsp >>> PLAY rtsp://192.168.178.1:554/stream=6 (Session 502)'),
    line(t0 + 60, 'rtsp <<< 200 OK (PLAY, 19 ms)'),
    line(t0 + 2000, 'rtsp >>> TEARDOWN rtsp://192.168.178.1:554/stream=6 (Session 502)')
  ];
  f.push(lines);
  assert.strictEqual(await L.poll(), true);
  assert.strictEqual(L.reqs.length, 4);
  assert.deepStrictEqual(plain(L.reqs.map((r) => [r.method, r.code, r.rttMs, r.session])), [
    ['TEARDOWN', 200, 0.9, '501'], ['SETUP', 200, 38.2, null], ['PLAY', 200, 19, '502'], ['TEARDOWN', null, null, '502']]);
  // the TEARDOWN is 8 s old at the poll: without an answer for 3 s
  assert.strictEqual(L.unanswered(3000).method, 'TEARDOWN');
  assert.strictEqual(L.pending().length, 1);
  assert.strictEqual(L.of('SETUP').length, 1);
});

test('a request younger than 3 s at the poll is pending, not yet unanswered', async () => {
  const U = load();
  const f = feed();
  const now = Date.now();
  const L = U.rtspLog(f.get, now - 60000);
  f.push([line(now - 1000, 'rtsp >>> SETUP rtsp://192.168.178.1:554/?freq=346')]);
  await L.poll();
  assert.strictEqual(L.unanswered(3000), null);
  assert.strictEqual(L.pending().length, 1);
});

test('two polls: only the new lines count, even when more came than the ring holds; lines from before the run are kept apart', async () => {
  const U = load();
  const f = feed();
  const t0 = Date.now() - 20000;
  const L = U.rtspLog(f.get, t0);
  const old = [line(t0 - 3000, 'rtsp >>> TEARDOWN rtsp://192.168.178.1:554/stream=2 (Session 9)')];   // before the run, no answer
  const a = old.concat([line(t0 + 10, 'rtsp >>> SETUP rtsp://x/?freq=330'), line(t0 + 12, 'rtsp <<< 200 OK (SETUP, 2 ms)')]);
  f.push(a);
  await L.poll();
  assert.strictEqual(L.before, 1);
  assert.strictEqual(L.unanswered(3000), null, 'a request of before the run does not count');
  // the ring moved on: the first lines are gone, two new ones came
  const b = a.slice(1).concat([line(t0 + 20, 'rtsp >>> PLAY rtsp://x/stream=3 (Session 10)'), line(t0 + 21, 'rtsp <<< 200 OK (PLAY, 1 ms)')]);
  f.push(b);
  await L.poll();
  assert.strictEqual(L.reqs.filter((r) => !r.before).length, 2);
  // a poll whose lines do not overlap the last one at its end (the ring overflowed): no request twice
  const c = [line(t0 + 12, 'rtsp <<< 200 OK (SETUP, 2 ms)'), line(t0 + 30, 'rtsp >>> TEARDOWN rtsp://x/stream=3 (Session 10)'), line(t0 + 31, 'rtsp <<< 200 OK (TEARDOWN, 1 ms)')];
  f.push(c);
  await L.poll();
  assert.strictEqual(L.overflows, 1);
  assert.deepStrictEqual(plain(L.reqs.filter((r) => !r.before).map((r) => r.method + ' ' + r.code)), ['SETUP 200', 'PLAY 200', 'TEARDOWN 200']);
  assert.strictEqual(L.pending().length, 0);
});

test('a failed /log request is recorded as the first failure', async () => {
  const U = load();
  const f = feed();
  const L = U.rtspLog(f.get, Date.now());
  f.fail();
  assert.strictEqual(await L.poll(), false);
  assert.strictEqual(L.failed, 1);
  assert.strictEqual(L.firstFailure.error, 'timeout');
});

test('a line written just before midnight UTC is read as yesterday', async () => {
  const U = load();
  const f = feed();
  const L = U.rtspLog(f.get, 0);
  const now = Date.now();
  const d = new Date(now);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  // 23:59:59.900 of the day before today (UTC)
  f.push(['23:59:59.900 rtsp >>> SETUP rtsp://x/?freq=330']);
  await L.poll();
  const t = L.reqs[0].t;
  assert.ok(Math.abs(t - (midnight - 100)) < 1 || Math.abs(t - (midnight + 86400000 - 100)) < 1);
  assert.ok(Math.abs(t - now) <= 43200000, 'within 12 h of now');
});

test('a service that has not answered yet is still starting: no failure within the grace time, a failure after it or once it had answered', async () => {
  const U = load();
  const t0 = Date.now();
  // within the grace time: two refused requests, then the log
  let f = feed();
  let L = U.rtspLog(f.get, t0, 5000);
  f.fail(); f.fail(); f.push([line(t0, 'state idle')]);
  assert.strictEqual(await L.poll(500), true);
  assert.strictEqual(L.failed, 0);
  assert.strictEqual(L.firstFailure, null);
  assert.strictEqual(L.startRetries, 2);
  assert.ok(L.firstOkAfterMs >= 550, 'asked again every 300 ms: ' + L.firstOkAfterMs);
  // once it had answered, a refused request is a failure at once
  f.fail();
  assert.strictEqual(await L.poll(500), false);
  assert.strictEqual(L.failed, 1);
  assert.strictEqual(plain(L.firstFailure).error, 'timeout');
  // without a grace time (and after it) the first refused request is a failure
  f = feed();
  L = U.rtspLog(f.get, t0);
  f.fail();
  assert.strictEqual(await L.poll(500), false);
  assert.strictEqual(L.failed, 1);
  f = feed();
  L = U.rtspLog(f.get, t0, 400);
  f.fail(); f.fail(); f.fail();
  assert.strictEqual(await L.poll(500), false, 'the grace time ends');
  assert.strictEqual(L.failed, 1);
  assert.ok(L.startRetries >= 1);
});
