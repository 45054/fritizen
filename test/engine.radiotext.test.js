// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// The text of a radio channel (docs/engine-interface.md, `radiotext`): the real engine against
// the relay service on a fake box whose radio channel carries RDS in its audio, and the mock
// engine's sample texts. The decoder: service/test/radiotext.test.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const env = require('./engine.env.js');
const radio = require('../service/test/lib/radio.js');
const createMockEngine = require('../js/engine.mock.js');

const NO_WASM = fs.existsSync(env.WASM) ? false : 'wasm/channel_core.wasm missing (make core)';
const PIDS = [0, 16, 17, 18, 20, radio.PMT_PID, radio.AUDIO_PID];
const SONG = { text: 'Die Ärzte: Schrei nach Liebe', title: 'Schrei nach Liebe', artist: 'Die Ärzte' };

function world() {
  const source = (o) => { const c = radio.channel(o); return { data: c.data, bps: c.bps }; };
  const channels = env.synthChannels().filter((c) => c.kind === 'tv').concat([
    { name: 'Radio Lied', freq: 306, kind: 'radio', pids: PIDS,
      source: source({ seconds: 3, texts: [[5, radio.rt(SONG.text)], [15, radio.rtplus([[4, 0, 9], [1, 11, 17]], true)]] }) },
    { name: 'Radio Zeile', freq: 314, kind: 'radio', pids: PIDS, source: source({ codec: 'mp2', seconds: 3, texts: [[20, radio.rt('Grüße aus Köln')]] }) },
    { name: 'Radio Stumm', freq: 322, kind: 'radio', pids: PIDS, source: source({ seconds: 3 }) }
  ]);
  return env.startWorld({ channels });
}
const EMPTY = { text: '', title: '', artist: '' };
const texts = (e) => e.since().filter((m) => m.type === 'radiotext').map((m) => m.payload);

test('real engine: the text comes with its channel, title and artist apart; a channel change, stop and hide clear it', { skip: NO_WASM, timeout: 60000 }, async () => {
  const w = await world();
  const e = env.startEngine(w);
  const id = (name) => e.channel(name).id;
  const said = (want, what) => e.wait((m) => m.type === 'radiotext' && m.payload.text === want.text && m.payload.title === want.title, 10000, what);
  try {
    await e.boot();
    e.engine.send('tune', { channelId: id('Radio Lied') });
    await said(SONG, 'title and artist');
    assert.deepStrictEqual(e.last('radiotext'), Object.assign({ channelId: id('Radio Lied') }, SONG));
    await e.playing('Radio Lied');
    // the recording repeats: the same text again is no message
    const n = e.of('radiotext').length;
    await env.sleep(3500);
    assert.ok(e.of('radiotext').length <= n + 2, 'messages: ' + JSON.stringify(e.of('radiotext')));

    e.setMark();
    e.engine.send('tune', { channelId: id('Radio Zeile') });
    await said({ text: 'Grüße aus Köln', title: '' }, 'the other channel');
    assert.deepStrictEqual(texts(e), [Object.assign({ channelId: id('Radio Lied') }, EMPTY),
      { channelId: id('Radio Zeile'), text: 'Grüße aus Köln', title: '', artist: '' }]);

    // channels without: one clearing message, then nothing
    e.setMark();
    e.engine.send('tune', { channelId: id('Radio Stumm') });
    await e.playing('Radio Stumm');
    e.engine.send('tune', { channelId: id('Test HD') });
    await e.playing('Test HD');
    await env.sleep(1500);
    assert.deepStrictEqual(texts(e), [Object.assign({ channelId: id('Radio Zeile') }, EMPTY)]);
    await env.waitFor(() => e.engine.real.lastStats().tuneId === w.svc.session.tune.id, 5000, 'stats of the TV channel');
    assert.strictEqual(e.engine.real.lastStats().radio, null);

    e.engine.send('tune', { channelId: id('Radio Lied') });
    e.setMark();
    await said(SONG, 'before stop');
    e.setMark();
    e.engine.send('stop', {});
    await said(EMPTY, 'cleared by stop');

    e.engine.send('tune', { channelId: id('Radio Lied') });
    e.setMark();
    await said(SONG, 'before hide');
    e.setMark();
    e.doc.setHidden(true);
    await said(EMPTY, 'cleared by hide');
    e.setMark();
    e.doc.setHidden(false);
    await said(SONG, 'again after the return');
    assert.strictEqual(e.of('handler-error').length, 0);
  } finally { e.engine.real.close(); await w.close(); }
});

test('real engine: a service started again does not bring back the text of its earlier life', { skip: NO_WASM, timeout: 60000 }, async () => {
  const w = await world();
  const e = env.startEngine(w);
  try {
    await e.boot();
    e.engine.send('tune', { channelId: e.channel('Radio Lied').id });          // tune 1 of the first service
    await e.wait((m) => m.type === 'radiotext' && m.payload.title === SONG.title, 10000, 'the text');
    e.engine.send('tune', { channelId: e.channel('Radio Stumm').id });
    await e.playing('Radio Stumm');
    e.setMark();
    await w.restartService(200);
    await e.playing('Radio Stumm', 25000);                                      // tune 1 of the second one
    await env.sleep(1500);
    assert.deepStrictEqual(texts(e), []);
  } finally { e.engine.real.close(); await w.close(); }
});

// ---------------------------------------------------------------- the mock engine

test('mock: sample texts of the radio channels, one after the other, cleared when the channel ends', () => {
  let t = 0, n = 0, timers = [];
  const msgs = [];
  const engine = createMockEngine({ now: () => t, random: () => 0.5, onError: (e) => { throw e; },
    setTimeout: (fn, ms) => { const h = { fn, at: t + ms, n: ++n }; timers.push(h); return h; }, clearTimeout: (h) => { timers = timers.filter((x) => x !== h); } });
  const go = (ms) => {
    const end = t + ms;
    for (;;) {
      const next = timers.filter((h) => h.at <= end).sort((a, b) => a.at - b.at || a.n - b.n)[0];
      if (!next) break;
      timers = timers.filter((h) => h !== next);
      t = next.at;
      next.fn();
    }
    t = end;
  };
  const id = (num) => engine.mock.channels().find((c) => c.num === num).id;
  const taken = () => msgs.splice(0);
  engine.on('radiotext', (m) => msgs.push(m));
  engine.send('tune', { channelId: id(205) });
  go(3000);
  assert.deepStrictEqual(taken(), [{ channelId: id(205), text: 'Tones And I: Dance Monkey', title: 'Dance Monkey', artist: 'Tones And I' }]);
  go(20000);
  assert.deepStrictEqual(taken(), [Object.assign({ channelId: id(205) }, SONG)]);
  engine.send('tune', { channelId: id(201) });
  assert.strictEqual(msgs.length, 0, 'no message from inside send');
  go(60000);
  assert.deepStrictEqual(taken(), [Object.assign({ channelId: id(205) }, EMPTY), { channelId: id(201), text: 'Informationen am Abend', title: '', artist: '' }]);
  engine.send('stop', {});
  go(1000);
  assert.deepStrictEqual(taken(), [Object.assign({ channelId: id(201) }, EMPTY)]);
  for (const num of [1, 206]) { engine.send('tune', { channelId: id(num) }); go(60000); }        // a TV channel, a station without
  engine.send('stop', {});
  go(1000);
  assert.deepStrictEqual(taken(), []);
});
