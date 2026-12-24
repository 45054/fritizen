// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Teletext on request (docs/engine-interface.md, `teletext`): js/engine/teletext.js alone with
// a stand-in stream, the real engine against the relay service on a fake box whose channel
// carries teletext, and the mock engine's sample pages.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const env = require('./engine.env.js');
const enc = require('./teletext.enc.js');
const ttx = require('../js/teletext/ttx.js');
const createTeletext = require('../js/engine/teletext.js');
const createMockEngine = require('../js/engine.mock.js');

const NO_WASM = fs.existsSync(env.WASM) ? false : 'wasm/channel_core.wasm missing (make core)';
const PID = 0x104;             // the teletext PID of the synthetic HD channel

function text(cells, y) {
  let s = '';
  for (let x = 0; x < 40; x++) s += (cells.att[y * 40 + x] & ttx.A.MOSAIC) ? '#' : String.fromCharCode(cells.chr[y * 40 + x]);
  return s.replace(/\s+$/, '');
}
function carousel(clock) {
  const o = (x) => Object.assign({ serial: true, text: 'Test             ' + '       ' + clock }, x || {});
  return [].concat(enc.page('200', { 4: 'Sport 100' }, o()), enc.page('100', { 2: 'Nachrichten 200' }, o()),
    enc.page('300', { 1: 'eins' }, o({ sub: 1 })), enc.page('300', { 1: 'zwei' }, o({ sub: 2 })),
    [enc.header('8FF', o())]);       // a header without a page: it ends the last one
}

// ---------------------------------------------------------------- the reader alone

// A reader with a clock of its own, timers run by hand and streams opened by hand.
function rig(config) {
  const r = { t: 1000, timers: [], msgs: [], subs: [], streams: [], perf: 0 };
  r.net = { openStream(o) {
    const s = { o, aborted: false, via: 'fetch', url: o.url, data: (b) => o.onData(new Uint8Array(b)) };
    s.end = (why) => { if (!s.over) { s.over = true; o.onEnd(why); } };
    s.abort = () => { s.aborted = true; s.end('aborted'); };
    r.streams.push(s);
    return s;
  } };
  r.tx = createTeletext({ net: r.net, ttx, url: (p) => 'svc' + p, emit: (m) => r.msgs.push(m), now: () => r.t, perf: () => (r.perf += 0.5),
    // what goes to the subtitles (js/engine/subtitles.js)
    onPage: (pg) => r.subs.push(pg.no), onBreak: () => r.subs.push('break'), onSubsEnd: (why, error) => r.subs.push('end: ' + why + (error ? ' (' + error + ')' : '')),
    config: Object.assign({ teletextNotifyMs: 200, teletextRetryMs: 1000, teletextRetries: 3 }, config || {}),
    env: { setTimeout: (fn, ms) => { const h = { fn, at: r.t + ms }; r.timers.push(h); return h; }, clearTimeout: (h) => { r.timers = r.timers.filter((x) => x !== h); } } });
  r.go = (ms) => {
    const end = r.t + ms;
    for (;;) {
      const next = r.timers.filter((h) => h.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      r.timers = r.timers.filter((h) => h !== next);
      r.t = next.at;
      next.fn();
    }
    r.t = end;
  };
  r.states = () => r.msgs.map((m) => m.state);
  r.tune = { tuneId: 7, channelId: 'c1', ended: false, facts: { streams: [{ kind: 'teletext', codec: 'vbi_teletext', pid: 9 }, { kind: 'teletext', codec: 'dvb_teletext', pid: PID }] } };
  return r;
}

test('reader: nothing is opened before it is asked for; then one stream, and pages out of chunks cut anywhere', () => {
  const r = rig();
  r.tx.tune(r.tune);
  r.tx.end('channel change');
  assert.deepStrictEqual([r.streams.length, r.msgs.length, r.timers.length], [0, 0, 0]);
  assert.deepStrictEqual(r.tx.view(), { channelId: null, state: 'off', store: null });
  r.tx.ask(r.tune, '200');
  assert.strictEqual(r.streams.length, 1);
  assert.strictEqual(r.streams[0].url, 'svc/text.ts?tune=7');
  assert.deepStrictEqual(r.msgs, [{ channelId: 'c1', state: 'wait', pages: 0, clock: '', detail: '' }]);
  const store = r.tx.view().store;
  assert.ok(store instanceof ttx.Decoder);
  const b = enc.ts(carousel('12:00:00'), 1, PID);
  for (let o = 0; o < b.length; o += 101) { r.t += 5; r.streams[0].data(b.subarray(o, o + 101)); }
  r.go(300);
  assert.deepStrictEqual(store.list, [100, 200, 300]);
  assert.strictEqual(store.stats.dropped, 0);
  assert.strictEqual(r.tx.view().state, 'on');
  const last = r.msgs[r.msgs.length - 1];
  assert.deepStrictEqual([last.state, last.pages, last.clock], ['on', 3, '12:00:00']);
  const f = r.tx.snapshot().current;
  assert.strictEqual(f.bytes, b.length);
  assert.strictEqual(f.lines, store.stats.lines);
  assert.strictEqual(f.pid, PID);
  assert.ok(f.decodeMs > 0 && f.maxChunkMs > 0);
  assert.ok(f.firstPageMs > 0 && f.wantedMs === f.firstPageMs && f.page100Ms > f.wantedMs, JSON.stringify(f));
  assert.deepStrictEqual([f.store.pages, f.store.subpages], [3, 4]);
});

test('reader: at most one message per 200 ms, none when nothing changed', () => {
  const r = rig();
  r.tx.ask(r.tune);
  const lines = carousel('12:00:00');
  r.streams[0].data(enc.ts(lines, 7, PID));
  const n = r.msgs.length;
  for (let i = 0; i < 100; i++) { r.go(10); r.streams[0].data(enc.ts(lines, 7, PID)); }     // 1 s
  assert.ok(r.msgs.length - n >= 4 && r.msgs.length - n <= 6, String(r.msgs.length - n));
  r.go(500);
  const m = r.msgs.length;
  r.go(5000);
  assert.strictEqual(r.msgs.length, m);
  assert.strictEqual(r.timers.length, 0);
  const s = r.tx.snapshot().current.lastSec;
  assert.ok(s.lines > 500 && s.chunks > 90 && s.ms > 0, JSON.stringify(s));
});

test('reader: off keeps the pages for a second look, the end of the tune forgets them', () => {
  const r = rig();
  r.tx.ask(r.tune);
  r.streams[0].data(enc.ts(carousel('12:00:00'), 7, PID));
  const store = r.tx.view().store;
  r.tx.leave('off');
  assert.ok(r.streams[0].aborted);
  assert.strictEqual(r.timers.length, 0);
  assert.strictEqual(r.tx.view().state, 'off');
  assert.strictEqual(r.tx.view().store, store);
  r.streams[0].data(enc.ts(carousel('12:00:01'), 7, PID));         // late bytes count for nothing
  assert.strictEqual(store.stats.pages, 4);
  r.tx.leave('off');
  assert.deepStrictEqual(r.states().filter((s) => s === 'off'), ['off']);
  r.tx.ask(r.tune, '100');
  assert.strictEqual(r.tx.view().store, store);
  assert.strictEqual(r.streams.length, 2);
  assert.deepStrictEqual([r.tx.snapshot().current.wantedMs, r.tx.snapshot().past.length], [0, 1]);
  r.tx.end('channel change');
  assert.ok(r.streams[1].aborted);
  assert.deepStrictEqual(r.tx.view(), { channelId: null, state: 'off', store: null });
  const other = Object.assign({}, r.tune, { tuneId: 8, channelId: 'c2' });
  r.tx.ask(other);
  assert.notStrictEqual(r.tx.view().store, store);
  assert.deepStrictEqual(r.tx.view().store.list, []);
});

test('reader: waits for the tune and its facts; a channel without teletext is "none"; a PID that moves is followed', () => {
  const r = rig();
  const t = { tuneId: null, channelId: 'c1', ended: false, facts: null };
  r.tx.ask(t);
  t.tuneId = 9; r.tx.tune(t);
  assert.strictEqual(r.streams.length, 0);
  t.facts = { streams: [{ kind: 'audio', pid: 5 }] }; r.tx.tune(t);
  assert.deepStrictEqual([r.streams.length, r.states()], [0, ['wait', 'none']]);
  t.facts = { streams: [{ kind: 'teletext', codec: 'dvb_teletext', pid: 300 }] }; r.tx.tune(t);
  assert.deepStrictEqual([r.streams.length, r.states()], [1, ['wait', 'none', 'wait']]);
  t.facts = { streams: [{ kind: 'teletext', codec: 'dvb_teletext', pid: PID }] }; r.tx.tune(t);
  assert.strictEqual(r.streams.length, 1);
  r.streams[0].data(enc.ts(carousel('12:00:00'), 7, PID));
  assert.deepStrictEqual(r.tx.view().store.list, [100, 200, 300]);
});

test('reader: a stream that breaks off is opened again, three times in a row at most; asked again it starts anew', () => {
  const r = rig();
  r.tx.ask(r.tune);
  r.streams[0].data(enc.ts(carousel('12:00:00'), 7, PID));
  r.streams[0].end('ended');
  assert.strictEqual(r.tx.view().state, 'wait');
  r.go(999); assert.strictEqual(r.streams.length, 1);
  r.go(1); assert.strictEqual(r.streams.length, 2);
  r.streams[1].data(enc.ts(carousel('12:00:02'), 7, PID));         // data: the count starts again
  for (let i = 1; i <= 4; i++) { r.streams[i].end('http 404'); r.go(1000); }
  assert.strictEqual(r.streams.length, 5);
  const last = r.msgs[r.msgs.length - 1];
  assert.deepStrictEqual([last.state, last.detail, last.pages], ['error', 'http 404', 3]);
  assert.strictEqual(r.tx.snapshot().current.errors.length, 5);
  r.go(10000); assert.strictEqual(r.streams.length, 5);
  r.tx.ask(r.tune);
  assert.deepStrictEqual([r.streams.length, r.tx.view().state], [6, 'wait']);
  // the fallback's new response is no error
  r.streams[5].end('recycle');
  assert.deepStrictEqual([r.streams.length, r.tx.snapshot().current.recycles, r.tx.snapshot().current.errors.length], [7, 1, 0]);
});

test('reader: asked for while nothing plays, or twice, it answers with the state', () => {
  const r = rig();
  r.tx.ask(null);
  r.tx.ask({ tuneId: 1, channelId: 'c1', ended: true, facts: null });
  assert.deepStrictEqual(r.states(), ['off', 'off']);
  r.tx.ask(r.tune); r.tx.ask(r.tune);
  assert.deepStrictEqual([r.states().slice(2), r.streams.length], [['wait', 'wait'], 1]);
});

// The carousel with a subtitle page in it.
function withSubs(rows) {
  return enc.page('150', rows, { serial: true, subtitle: true, erase: true }).concat(carousel('12:00:00'));
}

test('reader: for the subtitles alone it reads without a word about the screen, and gives them their page only', () => {
  const r = rig();
  assert.strictEqual(r.tx.subs(r.tune, '150'), true);
  assert.deepStrictEqual([r.streams.length, r.msgs, r.tx.view().state], [1, [], 'off']);
  r.streams[0].data(enc.ts(withSubs({ 22: 'Hallo' }), 7, PID));
  r.go(1000);
  assert.deepStrictEqual([r.subs.length, r.msgs, r.timers.length], [1, [], 0]);
  assert.deepStrictEqual([r.tx.snapshot().state, r.tx.snapshot().reading, r.tx.snapshot().subtitles, r.tx.snapshot().current.wanted], ['off', true, '150', '150']);
  r.tx.subs(r.tune, '777');                                       // another page: the same stream
  r.streams[0].data(enc.ts(withSubs({ 22: 'Hallo' }), 7, PID));
  assert.deepStrictEqual([r.streams.length, r.subs.length], [1, 1]);
  r.tx.subs(r.tune, null);
  assert.ok(r.streams[0].aborted);
  assert.deepStrictEqual([r.tx.snapshot().reading, r.tx.snapshot().subtitles, r.subs.length, r.msgs], [false, null, 1, []]);
  assert.strictEqual(r.tx.subs(null, '150'), false);
  assert.strictEqual(r.tx.subs(Object.assign({}, r.tune, { ended: true }), '150'), false);
});

test('reader: for the subtitles alone the store takes in their page only; the screen fills it, and keeps its pages', () => {
  const r = rig();
  const more = () => r.streams[0].data(enc.ts(withSubs({ 22: 'Hallo' }), 7, PID));
  r.tx.subs(r.tune, '150');
  more();
  const store = r.tx.view().store;
  assert.deepStrictEqual([store.list, r.subs.length], [[150], 1]);
  r.tx.ask(r.tune, '100');
  more();
  assert.deepStrictEqual([store.list, r.subs.length], [[100, 150, 200, 300], 2]);
  r.tx.leave('off');
  const n = store.pages['100'].last.rev;
  more();
  assert.deepStrictEqual([store.list, store.pages['100'].last.rev, r.subs.length], [[100, 150, 200, 300], n, 3]);
  r.tx.subs(r.tune, '200');                                       // another choice: that one is taken in
  const m = store.pages['200'].seen, k = store.pages['150'].seen;
  more();
  assert.deepStrictEqual([store.pages['200'].seen, store.pages['150'].seen], [m + 1, k]);
});

test('reader: screen and subtitles share one stream and one store; it ends with the last of them, in any order', () => {
  for (const screenFirst of [true, false]) {
    for (const screenLeavesFirst of [true, false]) {
      const r = rig(), what = JSON.stringify({ screenFirst, screenLeavesFirst });
      if (screenFirst) { r.tx.ask(r.tune, '100'); r.tx.subs(r.tune, '150'); } else { r.tx.subs(r.tune, '150'); r.tx.ask(r.tune, '100'); }
      assert.strictEqual(r.states()[0], 'wait', what);
      r.streams[0].data(enc.ts(withSubs({ 22: 'Hallo' }), 7, PID));
      const store = r.tx.view().store;
      assert.deepStrictEqual([r.tx.view().state, store.list, r.subs.length], ['on', [100, 150, 200, 300], 1], what);
      if (screenLeavesFirst) {
        r.tx.leave('off');
        assert.deepStrictEqual([r.tx.view().state, r.states().slice(-1)[0], r.streams[0].aborted], ['off', 'off', false], what);
        r.streams[0].data(enc.ts(withSubs({}), 7, PID));
        assert.strictEqual(r.subs.length, 2, what);
        r.tx.ask(r.tune, '200');                                  // and once more: there at once
        assert.deepStrictEqual([r.tx.view().state, r.tx.view().store === store, r.tx.snapshot().current.wantedMs], ['on', true, 0], what);
        r.tx.leave('off');
        r.tx.subs(r.tune, null);
      } else {
        r.tx.subs(r.tune, null);
        assert.deepStrictEqual([r.tx.view().state, r.streams[0].aborted], ['on', false], what);
        r.tx.leave('off');
      }
      assert.deepStrictEqual([r.streams.length, r.streams[0].aborted, r.tx.snapshot().reading, r.timers.length], [1, true, false, 0], what);
    }
  }
});

test('reader: the end of the tune, a break and a stream that cannot be read are told to the subtitles', () => {
  const r = rig();
  r.tx.subs(r.tune, '150');
  r.streams[0].data(enc.ts(withSubs({ 22: 'Hallo' }), 7, PID));
  r.subs = [];
  r.streams[0].end('ended');
  assert.deepStrictEqual(r.subs, ['break']);
  r.go(1000);
  assert.strictEqual(r.streams.length, 2);
  for (let i = 1; i <= 3; i++) { r.streams[i].end('http 404'); r.go(1000); }
  assert.deepStrictEqual([r.streams.length, r.subs.slice(-1), r.tx.snapshot().reading, r.msgs], [4, ['end: not readable (http 404)'], false, []]);
  // chosen again it starts anew
  assert.strictEqual(r.tx.subs(r.tune, '150'), true);
  assert.strictEqual(r.streams.length, 5);
  r.subs = [];
  r.tx.end('channel change');
  assert.deepStrictEqual([r.subs, r.streams[4].aborted, r.tx.view().store], [['end: channel change'], true, null]);
  // chosen before the streams are known: read when they are
  const t = { tuneId: null, channelId: 'c1', ended: false, facts: null };
  assert.strictEqual(r.tx.subs(t, '150'), true);
  assert.strictEqual(r.streams.length, 5);
  t.tuneId = 9; t.facts = r.tune.facts; r.tx.tune(t);
  assert.strictEqual(r.streams.length, 6);
});

// ---------------------------------------------------------------- the real engine

// The synthetic channels, the first with real teletext pages in place of its filler.
function world(opts) {
  const channels = env.synthChannels();
  const hd = channels[0].source;
  const parts = [];
  const tt = enc.ts(carousel('12:34:56'), 4, PID);
  let at = 0;
  for (let o = 0, n = 0; o < hd.data.length; o += 188, n++) {
    const p = hd.data.subarray(o, o + 188);
    if ((((p[1] & 0x1f) << 8) | p[2]) !== PID) parts.push(p);
    if (n % 60 === 59) { parts.push(tt.subarray(at, at + 188)); at = (at + 188) % tt.length; }
  }
  channels[0].source = { data: Buffer.concat(parts), bps: hd.bps };
  return env.startWorld(Object.assign({ channels }, opts || {}));
}
const paths = (fetched) => fetched.filter((u) => /\/text\.ts/.test(u));

test('real engine: teletext on request, read from the service, shown by the viewer; off, a channel change, stop and hide end it', { skip: NO_WASM, timeout: 60000 }, async () => {
  const w = await world();
  const e = env.startEngine(w);
  const fetched = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (u, i) => { fetched.push(String(u)); return realFetch(u, i); };
  const reading = () => w.svc.session && w.svc.session.teletext && w.svc.session.teletext.readers.length;
  try {
    await e.boot();
    e.engine.send('tune', { channelId: e.channel('Test HD').id });
    await e.playing('Test HD');
    const id = e.channel('Test HD').id;
    assert.strictEqual(e.last('tracks').teletext, true);
    // never asked for: no request, nothing copied, no message
    assert.deepStrictEqual([paths(fetched), e.of('teletext'), w.svc.session.teletext.info().bytesIn], [[], [], 0]);
    assert.deepStrictEqual(e.engine.teletext(), { channelId: null, state: 'off', store: null });
    const rtsp = w.methods().length;

    e.engine.send('teletext', { on: true });
    assert.strictEqual(e.of('teletext').length, 0, 'no message from inside send');
    const store = e.engine.teletext().store;
    const view = new ttx.Viewer(store, '100');
    const whole = (no) => store.pages[no] && store.pages[no].last;
    await e.wait((m) => m.type === 'teletext' && m.payload.pages === 3 && whole('100') && whole('200'), 8000, 'three pages');
    assert.deepStrictEqual(e.of('teletext')[0], { channelId: id, state: 'wait', pages: 0, clock: '', detail: '' });
    assert.strictEqual(e.last('teletext').clock, '12:34:56');
    assert.strictEqual(view.refresh(), true);
    assert.strictEqual(text(view.cells, 2), 'Nachrichten 200');
    view.key('ok');
    assert.strictEqual(text(view.cells, 4), 'Sport 100');
    assert.strictEqual(paths(fetched).length, 1);
    assert.strictEqual(w.methods().filter((m) => m !== 'OPTIONS').length, rtsp, 'no request to the box');
    await env.waitFor(() => e.engine.real.snapshot().teletext.current.page100Ms !== null, 5000, 'page 100 complete');
    const s = e.engine.real.snapshot().teletext;
    assert.ok(s.reading && s.current.lines > 0 && s.current.page100Ms > 0 && s.current.errors.length === 0, JSON.stringify(s));
    JSON.stringify(s);

    e.engine.send('teletext', { on: false });
    await env.waitFor(() => !reading(), 3000, 'the service sees the reader leave');
    assert.strictEqual(w.svc.session.teletext.info().paused, true);
    assert.strictEqual(e.engine.teletext().store, store);
    assert.strictEqual(e.last('state').phase, 'playing');

    // a channel change ends it, and the next channel is not read by itself
    e.engine.send('teletext', { on: true });
    await env.waitFor(reading, 3000, 'reading again');
    e.setMark();
    e.engine.send('tune', { channelId: e.channel('Test SD').id });
    assert.deepStrictEqual(e.engine.teletext(), { channelId: null, state: 'off', store: null });
    await e.playing('Test SD');
    assert.deepStrictEqual(e.since().filter((m) => m.type === 'teletext').map((m) => [m.payload.state, m.payload.channelId]), [['off', id]]);
    const n = paths(fetched).length;
    // a channel without teletext
    e.engine.send('teletext', { on: true });
    await e.wait((m) => m.type === 'teletext' && m.payload.state === 'none', 3000, 'none');
    assert.strictEqual(paths(fetched).length, n);

    // asked for while the channel is still being tuned
    e.engine.send('tune', { channelId: id });
    e.engine.send('teletext', { on: true });
    e.setMark();
    await e.wait((m) => m.type === 'teletext' && m.payload.state === 'on', 15000, 'pages after the tune');
    e.engine.send('stop', {});
    await e.wait((m) => m.type === 'teletext' && m.payload.state === 'off', 3000, 'off after stop');
    assert.strictEqual(e.engine.teletext().store, null);

    // hidden: stopped at once, not read again after the return
    e.setMark();
    e.engine.send('tune', { channelId: id });
    await e.playing('Test HD');
    e.engine.send('teletext', { on: true });
    await env.waitFor(reading, 3000, 'reading before the hide');
    e.doc.setHidden(true);
    assert.strictEqual(e.engine.teletext().state, 'off');
    e.setMark();
    e.doc.setHidden(false);
    await e.playing('Test HD');
    assert.strictEqual(reading(), 0);
    assert.strictEqual(e.of('handler-error').length, 0);
  } finally { globalThis.fetch = realFetch; e.engine.real.close(); await w.close(); }
});

test('real engine: the service dies while teletext is read: off, no stream left, and it can be asked for again', { skip: NO_WASM, timeout: 60000 }, async () => {
  const w = await world();
  const e = env.startEngine(w);
  try {
    await e.boot();
    e.engine.send('tune', { channelId: e.channel('Test HD').id });
    await e.playing('Test HD');
    e.engine.send('teletext', { on: true });
    await e.wait((m) => m.type === 'teletext' && m.payload.state === 'on', 8000, 'on');
    e.setMark();
    await w.restartService(200);
    await e.wait((m) => m.type === 'teletext' && m.payload.state === 'off', 15000, 'off');
    await e.playing('Test HD', 25000);
    e.engine.send('teletext', { on: true });
    await e.wait((m) => m.type === 'teletext' && m.payload.state === 'on' && m.payload.pages > 0, 8000, 'on again');
  } finally { e.engine.real.close(); await w.close(); }
});

test('real engine: teletext needs a boolean', { skip: NO_WASM, timeout: 30000 }, async () => {
  const w = await world();
  const e = env.startEngine(w);
  try { assert.throws(() => e.engine.send('teletext', {}), TypeError); } finally { e.engine.real.close(); await w.close(); }
});

// ---------------------------------------------------------------- the mock engine

function mockRig() {
  const r = { t: new Date(2026, 0, 2, 20, 15, 0).getTime(), timers: [], n: 0, msgs: [] };
  r.engine = createMockEngine({ now: () => r.t, random: () => 0.5, onError: (e) => { throw e; },
    setTimeout: (fn, ms) => { const h = { fn, at: r.t + ms, n: ++r.n }; r.timers.push(h); return h; }, clearTimeout: (h) => { r.timers = r.timers.filter((x) => x !== h); } });
  r.go = (ms) => {
    const end = r.t + ms;
    for (;;) {
      const next = r.timers.filter((h) => h.at <= end).sort((a, b) => a.at - b.at || a.n - b.n)[0];
      if (!next) break;
      r.timers = r.timers.filter((h) => h !== next);
      r.t = next.at;
      next.fn();
    }
    r.t = end;
  };
  r.engine.on('teletext', (m) => r.msgs.push(m));
  r.engine.on('tracks', (m) => { r.tracks = m; });
  r.id = (num) => r.engine.mock.channels().find((c) => c.num === num).id;
  r.play = (num) => { r.engine.send('tune', { channelId: r.id(num) }); r.go(2000); };
  return r;
}

test('mock: sample pages come one by one, with a clock, subpages and links; the viewer shows them', () => {
  const r = mockRig();
  r.play(1);
  assert.deepStrictEqual([r.msgs, r.engine.teletext()], [[], { channelId: null, state: 'off', store: null }]);
  r.engine.send('teletext', { on: true });
  assert.strictEqual(r.msgs.length, 0);
  const view = new ttx.Viewer(r.engine.teletext().store, '100');
  view.refresh();
  assert.strictEqual(view.shown, null);
  r.go(1);
  assert.deepStrictEqual(r.msgs, [{ channelId: r.id(1), state: 'wait', pages: 0, clock: '', detail: '' }]);
  r.go(3000);
  const last = r.msgs[r.msgs.length - 1];
  assert.deepStrictEqual([last.state, last.pages, last.channelId], ['on', 8, r.id(1)]);
  assert.match(last.clock, /^20:15:0\d$/);
  assert.strictEqual(view.refresh(), true);
  assert.strictEqual(text(view.cells, 7), dotted(' Nachrichten ', '101'));
  assert.strictEqual(text(view.cells, 1).trim(), 'Das Erste HD');
  assert.deepStrictEqual(view.items.filter((i) => i.key).map((i) => i.key + ':' + i.page), ['red:100', 'green:101', 'yellow:170', 'blue:300']);
  assert.deepStrictEqual(r.engine.teletext().store.subs('170'), [1, 2, 3]);
  // what the pages are there for
  const cells = (no) => ttx.layout(r.engine.teletext().store.pages[no].last, ttx.newCells(), null);
  const has = (no, bit) => cells(no).att.some((a) => a & bit);
  for (const bit of ['MOSAIC', 'SEPARATED', 'DOUBLE']) assert.ok(has('400', ttx.A[bit]), bit);
  for (let c = 0; c < 8; c++) assert.ok(cells('400').att.some((a) => ((a >> 3) & 7) === c || (a & 7) === c), 'colour ' + c);
  assert.ok(has('200', ttx.A.FLASH) && has('300', ttx.A.CONCEAL));
  assert.strictEqual(r.engine.teletext().store.pages['150'].last.subtitle, true);
  assert.strictEqual(r.engine.teletext().store.stats.ham + r.engine.teletext().store.stats.parity, 0);
});
function dotted(s, no) { while (s.length < 35) s += '.'; return s + ' ' + no; }

test('mock: off keeps the pages, a channel change and a stop end it, a channel without teletext says "none"', () => {
  const r = mockRig();
  const states = () => { const l = r.msgs.map((m) => m.state); r.msgs = []; return l.filter((s, i) => s !== l[i - 1]); };
  r.play(1);
  r.engine.send('teletext', { on: true });
  r.go(2000);
  const store = r.engine.teletext().store;
  r.engine.send('teletext', { on: false });
  r.go(2000);
  assert.deepStrictEqual(states(), ['wait', 'on', 'off']);
  assert.strictEqual(r.engine.teletext().store, store);
  r.engine.send('teletext', { on: true });
  r.play(2);
  assert.deepStrictEqual(states(), ['wait', 'off']);
  assert.strictEqual(r.engine.teletext().store, null);
  r.play(27);
  assert.strictEqual(r.tracks.teletext, false);
  r.engine.send('teletext', { on: true });
  r.go(1000);
  assert.deepStrictEqual(states(), ['wait', 'none']);
  // asked for while tuning
  r.engine.send('tune', { channelId: r.id(3) });
  r.engine.send('teletext', { on: true });
  r.go(3000);
  assert.deepStrictEqual(states(), ['off', 'wait', 'on']);
  r.engine.send('stop', {});
  r.go(1000);
  r.engine.send('teletext', { on: true });
  r.go(1000);
  assert.deepStrictEqual(states(), ['off']);
  assert.throws(() => r.engine.send('teletext', {}), TypeError);
});
