// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Work package E3 (step 7) on the PC: every error of docs/architecture.md §6 end to end:
// the fake box (or list server, or fake player, or fake webapis.network) provokes it, the real
// engine (js/engine.js) reports it, the real store (js/state.js) and the real renderers
// (js/main.js, js/ui/*.js) put it into the interface on a fake DOM built from index.html.
// Checked: the error code, the box it lands in (#ov-error, or the toast), its German title and
// text, the button that says what OK does (retry / settings) or else the hint line, all without
// technical terms, the technical detail only with "Technische Infos" on, and what OK does.
// Skipped without wasm/channel_core.wasm (`make core`).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
global.self = global;   // the browser scripts share one FTV namespace through `self`
const env = require('./engine.env.js');
const synth = require('../service/test/lib/synth.js');
const FAKE = require('../dev/fake-tv.js');
['js/store.js', 'js/state.js', 'js/keys.js', 'js/main.js', 'js/ui/util.js', 'js/ui/marks.js', 'js/ui/backdrop.js', 'js/ui/osd.js', 'js/ui/numpad.js',
  'js/ui/status.js', 'js/ui/diag.js'].forEach((f) => require(path.join('..', f)));
const FTV = global.FTV;
const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

const skip = fs.existsSync(env.WASM) ? false : 'wasm/channel_core.wasm missing – build it with `make core`';

// No technical terms in what the user reads (the U8 list and the words of the engine's details).
const TECHNICAL = /\bEIT\b|televido|sweep|SETUP|scrambl|RTSP|\bMux|SAT>IP|Kap\.|tizen\.|webapis|\.m3u|#EXTM3U|\bPID|\bTuner|TEARDOWN|Konzept|Diagnose|AVPlay|HTTP|\bPMT\b|\bPAT\b|\bRTP\b|Relay|Codec|Stream|Session|Timeout|prepare|\b\d+ ?ms\b|\b503\b|BOX_|_DATA|NETWORK_|UNSUPPORTED|TUNERS|SCRAMBLED/i;

// The buttons of the error box per code (js/ui/status.js).
const RETRY = ['Neu versuchen', 'App beenden'], RETRY_BOX = ['Neu versuchen', 'Einstellungen', 'App beenden'], SETTINGS = ['Einstellungen öffnen'];
const BUTTONS = { NO_DATA: RETRY, TUNERS_BUSY: RETRY, BOX_UNREACHABLE: RETRY_BOX, NO_CHANNEL_LIST: SETTINGS, DVBC_UNAVAILABLE: SETTINGS };

const PIDS = [0, 16, 17, 18, 20, 0x100, 0x101, 0x102];
function channels() {
  const enc = synth.channel({ video: 'h264', v: { width: 1280, height: 720, interlaced: false, fps: 50, aspect: '16:9' }, seconds: 2, scrambled: true, ca: true });
  return env.synthChannels().concat([
    { name: 'Test Stumm', freq: 370, kind: 'tv', pids: PIDS, source: 'silent' },
    { name: 'Test Verschlüsselt', freq: 378, kind: 'tv', pids: PIDS, source: { data: enc.data, bps: enc.bps } }
  ]);
}

function fakeDoc() {
  const els = {};
  function make(id) {
    const el = {
      id, children: [], style: { setProperty() {} }, videoWidth: 0, videoHeight: 0, classes: new Set(),
      classList: { toggle(c, on) { if (on) el.classes.add(c); else el.classes.delete(c); } }
    };
    el.textContent = '';
    return el;
  }
  HTML.replace(/\sid="([^"]+)"/g, (m, id) => { els[id] = make(id); return m; });
  for (let i = 0; i < 5; i++) els['ib-chips'].children.push(make('ib-chip-' + i));
  for (let i = 0; i < 5; i++) els['ib-marks'].children.push(make('ib-mark-' + i));
  return { els, getElementById: (id) => els[id] || null };
}

// The world, the engine, then the store and the interface on top. `last`: the channel the
// store tunes at its start (as if it had played last time); the engine has read the list once
// before so that its id is known.
async function withApp(opts, fn) {
  const world = await env.startWorld(Object.assign({ channels: channels() }, opts.world || {}));
  const e = env.startEngine(world, opts.engine);
  let app = null;
  try {
    let lastId = null;
    if (opts.last) { await e.boot(); lastId = e.channel(opts.last).id; }
    const doc = fakeDoc();
    const storage = { get: (k) => (k === 'ftv.last' ? lastId : null), set() {} };
    FTV.app = null;
    app = FTV.boot({ doc, engine: e.engine, storeDeps: { storage, settings: opts.settings || {} }, attachKeys: false, platform: false, raf: false });
    const t = {
      e, world, app, doc, els: doc.els, store: app.store,
      s: () => app.store.getState(),
      on: (id) => doc.els[id].classes.has('is-on'),
      text: (id) => doc.els[id].textContent,
      press: (...k) => k.forEach((x) => app.store.press(x)),
      // the error box as the user sees it
      box: () => ({
        on: t.on('ov-error'), title: t.text('err-title'), text: t.text('err-text'), detail: t.text('err-detail'),
        buttons: ['err-label0', 'err-btn1', 'err-btn2'].map(t.text).filter(Boolean), secs: t.text('err-secs'), action: doc.els['ov-error'].classes.has('has-action'), hint: t.text('err-hint')
      }),
      until: (cond, ms, what) => env.waitFor(cond, ms || 15000, what)
    };
    await fn(t);
    assert.deepStrictEqual(e.of('handler-error'), []);
  } catch (err) {
    err.message += '\n--- engine log\n' + e.engine.real.log().slice(-40).join('\n');
    throw err;
  } finally {
    if (app) app.destroy();
    e.engine.real.close();
    await env.sleep(100);
    await world.close();
  }
}

// The error box shows `code` with its German texts, free of technical terms: an error that
// offers something shows that as buttons, with the seconds where the app tries again by
// itself; the hint line is there unless one button says it all. The detail only with "Technische Infos" on. -> the box
// `alone`: no channel list is there, so the hint names no other channel
function expectBox(t, code, alone) {
  const s = t.s();
  assert.ok(s.error, 'store error');
  assert.strictEqual(s.error.code, code);
  const info = FTV.createStore.errorInfo(code, '', false, false, !!alone);
  const buttons = BUTTONS[code] || [];
  const b = t.box();
  assert.ok(b.on, '#ov-error shown');
  assert.deepStrictEqual([b.title, b.text, b.buttons, b.action, b.hint], [info.title, info.text, buttons, buttons.length > 0, buttons.length === 1 ? '' : info.hint]);
  assert.strictEqual(/^\d+ s$/.test(b.secs), buttons.length > 1, 'seconds: ' + b.secs);
  [b.title, b.text, b.hint || b.buttons[0]].concat(b.buttons).forEach((x) => assert.ok(x && !TECHNICAL.test(x), code + ': technical term in "' + x + '": ' + (TECHNICAL.exec(x) || [])[0]));
  if (s.set.diag) assert.strictEqual(b.detail, s.error.detail);
  else assert.strictEqual(b.detail, '', 'no technical detail without "Technische Infos"');
  assert.ok(s.error.detail.length > 0, 'the engine gave a detail');
  return b;
}
const waitError = (t, code, ms) => t.until(() => t.s().error && t.s().error.code === code, ms, code);

test('E3 errors: TUNERS_BUSY (503 at SETUP): box with "Neu versuchen"; OK tunes again and plays once a receiver is free', { skip }, () => withApp({ last: 'Test Belegt' }, async (t) => {
  await waitError(t, 'TUNERS_BUSY');
  assert.strictEqual(t.s().phase, 'error');
  assert.strictEqual(expectBox(t, 'TUNERS_BUSY').secs, '10 s');
  t.press('ok');
  await waitError(t, 'TUNERS_BUSY');   // still busy: the same box again, with a longer countdown
  assert.strictEqual(expectBox(t, 'TUNERS_BUSY').secs, '20 s');
  t.world.box.sources[354] = t.world.channels[0].source;   // a receiver is free now
  t.press('ok');
  await t.until(() => t.s().phase === 'playing', 15000, 'playing after OK');
  assert.strictEqual(t.s().error, null);
  assert.ok(!t.on('ov-error'));
}));

test('E3 errors: NO_CHANNEL_LIST (login page) and DVBC_UNAVAILABLE (empty lists): box with the button "Einstellungen öffnen", OK opens them, no channel touched', { skip }, async () => {
  let body = '';
  const lists = http.createServer((req, res) => { res.setHeader('Access-Control-Allow-Origin', '*'); res.end(body); });
  await new Promise((r) => lists.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + lists.address().port + '/';
  try {
    for (const [text, code] of [['<html><body>FRITZ!Box Anmeldung</body></html>', 'NO_CHANNEL_LIST'], ['#EXTM3U\n', 'DVBC_UNAVAILABLE']]) {
      body = text;
      await withApp({ engine: { config: { listBase: base } } }, async (t) => {
        await waitError(t, code);
        expectBox(t, code);
        assert.strictEqual(t.s().phase, 'idle');
        assert.deepStrictEqual(t.world.box.log().filter((r) => r.method !== 'OPTIONS'), []);
        t.press('ok');
        assert.strictEqual(t.s().overlay, 'settings');
        assert.ok(!t.on('ov-error'));
      });
    }
  } finally {
    await new Promise((r) => lists.close(r));
  }
});

test('E3 errors: SCRAMBLED, NO_DATA, UNSUPPORTED_FORMAT: box with "anderer Sender"; a step to the next channel plays it', { skip }, () => withApp({ last: 'Test Verschlüsselt', settings: { diag: true } }, async (t) => {
  await waitError(t, 'SCRAMBLED');
  const scrambled = expectBox(t, 'SCRAMBLED');   // diag on: the detail line is shown
  assert.ok(t.els['ov-error'].classes.has('has-detail'));
  // nothing to offer: no button, the hint line names the keys
  assert.deepStrictEqual([scrambled.buttons, scrambled.action, scrambled.hint], [[], false, '▲ ▼ oder ◄: anderer Sender · Zurück: Meldung schließen']);
  t.press('back');
  assert.ok(!t.on('ov-error'));
  // the next channels through the interface: the channel number by digits
  const num = (id) => t.s().channels[id].num;
  const digits = (id) => String(num(id)).split('').map((d) => 'd' + d);
  t.press(...digits(t.e.channel('Test Stumm').id));
  await waitError(t, 'NO_DATA', 20000);
  const b = expectBox(t, 'NO_DATA');
  assert.ok(/no RTP|no data/i.test(b.detail), b.detail);
  t.press('back');
  t.e.av.setOpts({ failPrepare: true });
  t.press(...digits(t.e.channel('Test HD').id));
  await waitError(t, 'UNSUPPORTED_FORMAT', 20000);
  expectBox(t, 'UNSUPPORTED_FORMAT');
  t.e.av.setOpts({ failPrepare: false });
  t.press('up');                             // ▲: the next channel (Test HD Zwei), the box goes
  await t.until(() => t.s().phase === 'playing', 15000, 'playing after a step');
  assert.strictEqual(t.s().channels[t.s().tuned].name, 'Test HD Zwei');
  assert.strictEqual(t.s().error, null);
  assert.ok(!t.on('ov-error'));
}));

test('E3 errors: BOX_UNREACHABLE: the list (box address wrong) and a tune (no answer to SETUP): box with "Neu versuchen" and "Einstellungen"', { skip }, async () => {
  await withApp({ engine: { config: { listBase: 'http://127.0.0.1:9/' } } }, async (t) => {
    await waitError(t, 'BOX_UNREACHABLE', 20000);
    expectBox(t, 'BOX_UNREACHABLE', true);
    assert.strictEqual(t.s().error.hint, 'Zurück: schließen, ohne neuen Versuch');
    t.press('right', 'ok');
    assert.strictEqual(t.s().overlay, 'settings');
  });
  await withApp({ last: 'Test SD', world: { svc: { rtspTimeoutMs: 2000 } }, engine: { config: { tuneLimitMs: 6000 } } }, async (t) => {
    await t.until(() => t.s().phase === 'playing', 15000, 'playing');
    t.world.box.stopAnswering(['SETUP']);
    t.press('down');
    await waitError(t, 'BOX_UNREACHABLE', 20000);
    expectBox(t, 'BOX_UNREACHABLE');
    assert.strictEqual(t.s().phase, 'error');
  });
});

test('E3 errors: NETWORK_DOWN: box "Wird automatisch fortgesetzt", gone with "Verbindung wiederhergestellt" when the channel is back', { skip }, () => {
  const network = FAKE.createNetwork({ up: true });
  return withApp({ last: 'Test HD', world: { svc: { noDataMs: 1500 } }, engine: { network, config: { netPollMs: 300, netResumeDelayMs: 300 } } }, async (t) => {
    await t.until(() => t.s().phase === 'playing', 15000, 'playing');
    t.world.box.stall();
    t.world.box.stopAnswering();
    network.set(false);
    await waitError(t, 'NETWORK_DOWN', 10000);
    const b = expectBox(t, 'NETWORK_DOWN');
    assert.deepStrictEqual([b.buttons, b.action, b.hint], [[], false, 'Wird automatisch fortgesetzt …']);
    t.world.box.mute = {};
    t.world.box.resume();
    network.set(true);
    await t.until(() => t.s().toast === 'Verbindung wiederhergestellt', 15000, 'toast');
    assert.ok(t.on('ov-toast'));
    assert.strictEqual(t.text('toast-text'), 'Verbindung wiederhergestellt');
    assert.strictEqual(t.s().error, null);
    assert.ok(!t.on('ov-error'));
    await t.until(() => t.s().phase === 'playing', 15000, 'playing again');
  });
});

test('E3 errors: packet loss: no box, one toast that suggests a larger buffer', { skip }, () => withApp({ last: 'Test HD', world: { box: { drop: (n) => n % 40 === 7 } } }, async (t) => {
  await t.until(() => t.s().phase === 'playing', 15000, 'playing');
  await t.until(() => /Datenverluste/.test(t.s().toast), 15000, 'loss toast');
  assert.strictEqual(t.s().toast, 'Datenverluste im Netz erkannt – ein größerer Puffer in den Einstellungen kann helfen');
  assert.ok(t.on('ov-toast'));
  assert.strictEqual(t.text('toast-text'), t.s().toast);
  assert.ok(!TECHNICAL.test(t.s().toast));
  assert.strictEqual(t.s().error, null);
  assert.ok(!t.on('ov-error'));
  assert.ok(t.s().loss >= FTV.createStore.LOSS_TOAST_THRESHOLD, 'loss ' + t.s().loss);
  assert.strictEqual(t.s().phase, 'playing');
}));

test('E3 errors: UNKNOWN_CHANNEL and an unknown code: texts without technical terms (the store tunes only channels of the list)', () => {
  ['UNKNOWN_CHANNEL', 'SOMETHING_NEW'].forEach((code) => {
    const e = FTV.createStore.errorInfo(code, 'detail');
    [e.title, e.text, e.hint].forEach((x) => assert.ok(x && !TECHNICAL.test(x), code + ': ' + x));
  });
  // every code the engine may send has its own German text
  ['TUNERS_BUSY', 'UNKNOWN_CHANNEL', 'NO_CHANNEL_LIST', 'DVBC_UNAVAILABLE', 'BOX_UNREACHABLE', 'NETWORK_DOWN', 'SCRAMBLED', 'NO_DATA',
    'UNSUPPORTED_FORMAT'].forEach((code) => assert.notStrictEqual(FTV.createStore.errorInfo(code).title, 'Unbekannter Fehler', code));
});
