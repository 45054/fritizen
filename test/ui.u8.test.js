// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Work package U8: plain wording and the technical information page (js/ui/diag.js), against the
// real store and the mock engine on a fake DOM built from the ids in index.html.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
global.self = global;   // the browser scripts share one FTV namespace through `self`
const { FakeClock } = require('./state.helpers.js');
['js/state.js', 'js/keys.js', 'js/engine.mock.js', 'js/main.js', 'js/ui/util.js', 'js/ui/marks.js', 'js/ui/backdrop.js', 'js/ui/osd.js',
  'js/ui/numpad.js', 'js/ui/status.js', 'js/ui/diag.js'].forEach((f) => require(path.join('..', f)));
const FTV = global.FTV;
const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function fakeDoc() {
  const els = {};
  const writes = [];
  function make(id) {
    const el = {
      id, children: [], style: { setProperty() {} }, videoWidth: 0, videoHeight: 0, classes: new Set(),
      classList: { toggle(c, on) { writes.push(id + ' class ' + c); if (on) el.classes.add(c); else el.classes.delete(c); } }
    };
    let text = '';
    Object.defineProperty(el, 'textContent', { get: () => text, set: (v) => { writes.push(id + ' text'); text = v; } });
    let tf = '';
    Object.defineProperty(el.style, 'transform', { get: () => tf, set: (v) => { writes.push(id + ' transform'); tf = v; } });
    let vis = '';
    Object.defineProperty(el.style, 'visibility', { get: () => vis, set: (v) => { writes.push(id + ' visibility'); vis = v; } });
    return el;
  }
  HTML.replace(/\sid="([^"]+)"/g, (m, id) => { els[id] = make(id); return m; });
  const chips = (HTML.match(/class="ib-chip"/g) || []).length;
  for (let i = 0; i < chips; i++) els['ib-chips'].children.push(make('ib-chip-' + i));
  for (let i = 0; i < 5; i++) els['ib-marks'].children.push(make('ib-mark-' + i));
  return { els, writes, getElementById: (id) => els[id] || null };
}

// A platform whose system watcher records starts and stops and delivers a reading by hand.
function fakePlatform() {
  const p = { starts: 0, stops: 0, cb: null };
  p.watchSystem = (cb) => { p.starts++; p.cb = cb; return () => { p.stops++; p.cb = null; }; };
  return p;
}

function setup(settings, opts) {
  opts = opts || {};
  const clock = new FakeClock();
  const timing = { now: () => clock.now(), setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id) };
  const engine = FTV.createMockEngine(Object.assign({ random: () => 0.5 }, timing));
  const store = FTV.createStore(Object.assign({ engine, settings: settings || {} }, timing));
  const doc = fakeDoc();
  const platform = opts.platform || fakePlatform();
  FTV.platform = platform;
  FTV.app = null;
  const app = FTV.boot({ doc, engine, store, attachKeys: false, platform: false });
  clock.advance(3000);
  return {
    clock, store, doc, e: doc.els, platform, engine,
    press: (...k) => k.forEach((x) => store.press(x)),
    on: (id) => doc.els[id].classes.has('is-on'),
    v: (i) => doc.els['diag-v' + i].textContent,
    done: () => { app.destroy(); engine.mock.reset(); }
  };
}

test('U8: the technical page is off after a fresh start and has 21 labelled rows, and five of the teletext', () => {
  const t = setup();
  assert.strictEqual(t.store.getState().set.diag, false);
  assert.ok(!t.on('ov-diag'));
  assert.strictEqual(t.platform.starts, 0, 'no system readings while the page is off');
  const labels = HTML.slice(HTML.indexOf('id="ov-diag"'), HTML.indexOf('id="ov-list"')).match(/class="td-label">([^<]+)</g)
    .map((m) => m.replace(/.*>([^<]+)</, '$1'));
  assert.deepStrictEqual(labels, ['Sender', 'Multiplex', 'Video', 'Audio', 'Programmdaten', 'Signal', 'Datenrate', 'Paketverlust',
    'Übertragungsfehler', 'Pausen der Lieferung', 'Aussetzer der Wiedergabe', 'Puffer', 'Umschaltzeit', 'Umschaltverfahren',
    'Dienst', 'Prozessorlast (Dienst)', 'Prozessorlast (Fernseher)', 'Freier Speicher', 'Senderlogos', 'App', 'Meldung',
    'Teletext', 'Teletext: erste Seiten', 'Teletext: Aufbereitung', 'Teletext: Seite zeichnen', 'Teletext: Zeilen zeichnen']);
  for (let i = 0; i < 26; i++) assert.ok(t.e['diag-v' + i], 'diag-v' + i);
  t.done();
});

test('U8: the settings entry "Technische Infos" switches the page on and off', () => {
  const t = setup();
  t.press('blue', 'up', 'up', 'up');           // wraps to the last row; the third from below
  const rows = t.store.setRows();
  assert.strictEqual(rows[t.store.getState().setRow].label, 'Technische Infos');
  t.press('ok');
  assert.strictEqual(t.store.getState().set.diag, true);
  assert.ok(t.on('ov-diag'), 'visible at once, next to the settings panel');
  t.press('ok');
  assert.strictEqual(t.store.getState().set.diag, false);
  assert.ok(!t.on('ov-diag'));
  t.press('right');                            // on again, then leave the settings
  assert.ok(t.on('ov-diag'));
  t.press('back');
  assert.ok(t.on('ov-diag'));
  t.press('blue', 'up', 'up', 'up', 'left', 'back');
  assert.ok(!t.on('ov-diag'));
  assert.strictEqual(t.platform.starts, t.platform.stops + 0, 'every system watcher was stopped again');
  t.done();
});

test('U8: the page is not drawn over the channel list, the favourites editor and the guide', () => {
  const t = setup({ diag: true });
  assert.ok(t.on('ov-diag'));
  t.press('list');
  assert.ok(!t.on('ov-diag'));
  t.press('back', 'guide');
  assert.ok(!t.on('ov-diag'));
  t.press('back');
  assert.ok(t.on('ov-diag'));
  t.press('green');                            // the channel menu sits at the right: the page stays
  assert.ok(t.on('ov-diag'));
  t.press('back', 'back');                     // the channel menu closed; the menu
  for (let i = t.store.menuRows().findIndex((r) => r.key === 'favedit'); i > 0; i--) t.press('down');
  t.press('ok');                               // the favourites editor is the list overlay
  assert.strictEqual(t.store.getState().overlay, 'favedit');
  assert.ok(!t.on('ov-diag'));
  t.press('back');
  assert.ok(t.on('ov-diag'));
  t.done();
});

test('U8: direct key: diag key in the plain TV view, Teletext key code, long press of INFO', () => {
  const t = setup();
  t.press('diag');
  assert.strictEqual(t.store.getState().set.diag, true);
  assert.strictEqual(t.store.getState().toast, 'Technische Infos an');
  assert.ok(t.on('ov-diag'));
  t.press('diag');
  assert.strictEqual(t.store.getState().set.diag, false);
  assert.strictEqual(t.store.getState().toast, 'Technische Infos aus');
  t.press('list', 'diag');                     // no effect inside an overlay
  assert.strictEqual(t.store.getState().set.diag, false);
  t.press('back');

  const ev = (o) => Object.assign({ key: '', keyCode: 0, repeat: false, ctrlKey: false, altKey: false, metaKey: false,
    target: { tagName: 'BODY' }, preventDefault() {} }, o);
  assert.strictEqual(FTV.keys.fromEvent(ev({ key: 'd' })), 'diag');
  assert.strictEqual(FTV.keys.fromEvent(ev({ key: 'Unidentified', keyCode: 10200 })), 'diag');
  assert.ok(FTV.keys.TIZEN_KEYS.includes('Teletext'));

  // long press of INFO: repeating keydowns for HOLD_MS
  const listeners = {};
  const target = { addEventListener: (n, f) => { listeners[n] = f; }, removeEventListener() {} };
  let now = 1000;
  const detach = FTV.keys.attach(target, t.store, { now: () => now });
  const info = (repeat) => listeners.keydown(ev({ key: 'i', repeat }));
  info(false);
  now += 500; info(true);
  assert.strictEqual(t.store.getState().set.diag, false, 'too early');
  now += FTV.keys.HOLD_MS; info(true);
  assert.strictEqual(t.store.getState().set.diag, true);
  now += 200; info(true);
  assert.strictEqual(t.store.getState().set.diag, true, 'once per press');
  listeners.keyup(ev({ key: 'i' }));
  info(false);
  now += FTV.keys.HOLD_MS + 1; info(true);
  assert.strictEqual(t.store.getState().set.diag, false, 'a second long press switches it off');
  // a short press does only what INFO does
  listeners.keyup(ev({ key: 'i' }));
  info(false); now += 300; info(true);
  assert.strictEqual(t.store.getState().set.diag, false);
  detach();
  t.done();
});

test('U8: every field has a value from the mock engine, and the buffer and service figures', () => {
  const t = setup({ diag: true });
  t.clock.advance(25000);                      // one delivery pause (every 23 s)
  assert.ok(t.on('ov-diag'));
  assert.strictEqual(t.v(0), '1 · Das Erste HD');
  assert.match(t.v(1), /^\d+\/dvbc\/\w+\/\d+$/);
  assert.match(t.v(2), /^H\.264 · 1280×720p$/);
  assert.strictEqual(t.v(3), 'Deutsch · MP2');
  // the channel's own state, and how many channels of the list have programme data
  assert.match(t.v(4), /^(vollständig|nur Jetzt\/Danach|keine) · \d+ von \d+ Sendern$/);
  assert.match(t.v(5), /^Pegel \d+ % · Qualität \d+ % · verriegelt$/);
  assert.strictEqual(t.v(6), '9,8 Mbit/s');
  assert.strictEqual(t.v(7), '0');
  assert.strictEqual(t.v(8), '0');
  assert.strictEqual(t.v(9), '1 · längste 180 ms');
  assert.strictEqual(t.v(10), '0');
  assert.strictEqual(t.v(11), '1000 ms', 'the figure, no profile name');
  assert.match(t.v(12), /^\d+ ms · (gleicher|anderer) Multiplex$/);
  assert.strictEqual(t.v(13), 'TEARDOWN → SETUP → PLAY');
  assert.match(t.v(14), /^läuft seit \d+ s · 0 Neustarts$/);
  assert.strictEqual(t.v(15), '13 %');
  assert.strictEqual(t.v(16), '–', 'no reading of the TV yet');
  assert.strictEqual(t.v(17), '–');
  assert.strictEqual(t.v(18), 'Fritizen 1.0.1');
  assert.strictEqual(t.v(19), '–');
  t.engine.mock.scenario('loss');
  t.clock.advance(2000);
  assert.strictEqual(t.v(10), '2 · zusammen 360 ms');
  assert.ok(Number(t.v(7)) > 0 && Number(t.v(8)) > 0);
  t.done();
});

test('U8: the buffer row follows the setting "Puffer"', () => {
  let t = setup({ diag: true, buffer: 1 });
  t.clock.advance(2000);
  assert.strictEqual(t.v(11), '2000 ms');
  t.done();
  t = setup({ diag: true });
  t.clock.advance(2000);
  assert.strictEqual(t.v(11), '1000 ms');
  t.press('blue');
  for (let i = t.store.setRows().findIndex((r) => r.key === 'buffer'); i > 0; i--) t.press('down');
  t.press('left');                             // wraps to the largest
  assert.strictEqual(t.store.getState().set.buffer, 2);
  t.clock.advance(1100);                       // the next figures of the mock engine
  assert.ok(t.on('ov-diag'), 'the settings sit beside the page');
  assert.strictEqual(t.v(11), '3000 ms');
  t.done();
});

test('U8: fields without a value show a dash; audio, video size and frame rate come from tracks', () => {
  const t = setup({ diag: true });
  t.store.press('chup');                       // a tune without stats, signal, tracks yet
  assert.strictEqual(t.v(2), '–');
  assert.strictEqual(t.v(3), '–');
  for (const i of [5, 6, 7, 8, 9, 10, 14, 15]) assert.strictEqual(t.v(i), '–', 'row ' + i);
  assert.strictEqual(t.v(12), 'läuft …');
  assert.strictEqual(t.v(13), '–');

  // values by hand: the real engine's tracks fields and a stats message without the optional fields
  const s = t.store.getState();
  const v = FTV.ui.techValues(Object.assign({}, s, {
    tracks: { channelId: s.tuned, video: { codec: 'mpeg2video', width: 720, height: 576, interlaced: true, fps: 25 },
      audio: [{ codec: 'mp2', lang: 'deu', label: 'Deutsch · MP2' }, { codec: 'ac3', lang: 'deu', label: 'Deutsch · AC3' }] },
    opts: Object.assign({}, s.opts, { audio: 1 }),
    stats: { kbps: 3600, rtpLoss: 4, ccErrors: 0 },
    signal: { lock: false, level: 71.4, quality: 64.6 }
  }), { cpuPct: 17, freeMemMB: 412 });
  assert.strictEqual(v[2], 'MPEG-2 · 720×576i · 25 Bilder/s');
  assert.strictEqual(v[3], 'Deutsch · AC3');
  assert.strictEqual(v[5], 'Pegel 71 % · Qualität 65 % · nicht verriegelt');
  assert.strictEqual(v[6], '3,6 Mbit/s');
  assert.strictEqual(v[7], '4');
  for (const i of [9, 10, 14, 15]) assert.strictEqual(v[i], '–', 'optional field ' + i);
  assert.strictEqual(v[11], '–', 'no bufferMs: a dash, no profile name');
  assert.strictEqual(v[16], '17 %');
  assert.strictEqual(v[17], '412 MB');
  // restarts and run time alone, and a long run time
  const w = FTV.ui.techValues(Object.assign({}, s, { stats: { kbps: 1, rtpLoss: 0, ccErrors: 0, svcUp: 3725, restarts: 1, bufferMs: 1500 } }), null);
  assert.strictEqual(w[14], 'läuft seit 1 h 2 min · 1 Neustart');
  assert.strictEqual(w[11], '1500 ms');
  // the App row: the version, with a build stamp of a test package also commit and build time
  assert.strictEqual(w[18], FTV.createStore.VERSION);
  const built = new Date(2026, 11, 19, 14, 5);
  FTV.BUILD = { commit: 'a1b2c3d', builtAt: built.toISOString() };
  try {
    assert.strictEqual(FTV.ui.techValues(s, null)[18], FTV.createStore.VERSION + ' · a1b2c3d · 19.12.2026 14:05');
  } finally { delete FTV.BUILD; }
  t.done();
});

test('U8: the TV readings are only taken while the page is shown and written change-only', () => {
  const t = setup();
  assert.strictEqual(t.platform.starts, 0);
  t.press('diag');
  assert.strictEqual(t.platform.starts, 1);
  t.platform.cb({ cpuPct: 17, freeMemMB: 412 });
  assert.strictEqual(t.v(16), '17 %');
  assert.strictEqual(t.v(17), '412 MB');
  t.doc.writes.length = 0;
  t.platform.cb({ cpuPct: 17, freeMemMB: 412 });
  assert.deepStrictEqual(t.doc.writes, [], 'an unchanged reading writes nothing');
  t.press('list');                             // page hidden behind the list
  assert.strictEqual(t.platform.stops, 1);
  t.press('back');
  assert.strictEqual(t.platform.starts, 2, 'a new watcher when the page returns');
  assert.strictEqual(t.v(16), '17 %', 'the last reading is shown at once');
  t.press('diag');
  assert.strictEqual(t.platform.stops, 2);
  t.done();
});

test('U8: while the page is off, stats and signal write nothing into it', () => {
  const t = setup();
  t.clock.advance(2000);
  t.doc.writes.length = 0;
  t.clock.advance(5000);
  assert.deepStrictEqual(t.doc.writes.filter((w) => /^(ov-diag|diag-)/.test(w)), []);
  assert.deepStrictEqual(t.doc.writes, [], 'no write anywhere: nothing on screen changes');
  t.done();
});

test('U8: the technical detail of an error is a line of the error box and a row of the page, only with the setting on', () => {
  let t = setup();
  t.engine.mock.scenario('busy');
  t.clock.advance(10);
  assert.ok(t.on('ov-error'));
  assert.strictEqual(t.e['err-title'].textContent, 'Alle Empfänger der FRITZ!Box belegt');
  assert.ok(t.e['err-text'].textContent.indexOf('503') < 0 && t.e['err-text'].textContent.indexOf('SETUP') < 0);
  assert.strictEqual(t.e['err-detail'].textContent, '', 'no detail line while the setting is off');
  assert.ok(!t.e['ov-error'].classes.has('has-detail'));
  t.press('diag');                             // the direct key also works while the error box is open
  assert.ok(t.e['ov-error'].classes.has('has-detail'));
  assert.match(t.e['err-detail'].textContent, /^RTSP\/1\.0 503 Service Unavailable/);
  assert.ok(!t.on('ov-diag'), 'the page does not sit under the error box');
  t.press('blue');                             // settings: the error stays pending, the page shows it
  assert.ok(t.on('ov-diag'));
  assert.match(t.v(19), /^TUNERS_BUSY: RTSP.*503/);
  t.done();
  t = setup({ diag: true });
  t.clock.advance(10);
  t.press('back');
  assert.ok(t.on('ov-diag'));
  t.done();
});

test('U8: an error without buttons has the detail line too, also on a radio channel; closed, it stays in the row "Meldung" until something plays', () => {
  for (const radio of [false, true]) {
    const t = setup();
    if (radio) { t.store.zapTo(t.engine.mock.channels().find((c) => c.kind === 'radio').id); t.clock.advance(3000); }
    t.engine.mock.scenario('format');
    t.clock.advance(10);
    assert.strictEqual(t.e['err-title'].textContent, 'Format nicht unterstützt');
    assert.deepStrictEqual([t.e['ov-error'].classes.has('has-action'), t.e['ov-error'].classes.has('has-detail')], [false, false]);
    // as the message says: Technische Infos in the menu; Zurück closes the message first
    t.press('back');
    assert.ok(!t.on('ov-error'));
    t.press('diag');
    assert.ok(t.on('ov-diag'));
    assert.strictEqual(t.v(19), 'UNSUPPORTED_FORMAT: AVPlay prepare: PLAYER_ERROR_NOT_SUPPORTED_FORMAT (after 1 retry)');
    // with the setting on the next one shows it in the box
    t.engine.mock.scenario('format');
    t.clock.advance(10);
    assert.deepStrictEqual([t.on('ov-error'), t.e['ov-error'].classes.has('has-detail')], [true, true]);
    assert.match(t.e['err-detail'].textContent, /^AVPlay prepare: /);
    t.press('back', 'up');
    t.clock.advance(3000);
    assert.strictEqual(t.v(19), '–', 'over with the next channel that plays');
    t.done();
  }
});

// removes every match, also one that only the removal of another put together
function strip(text, re) {
  let before;
  do { before = text; text = text.replace(re, ''); } while (text !== before);
  return text;
}

test('U8: no technical terms or project references in the interface texts', () => {
  const FORBIDDEN = /\bEIT\b|televido|sweep|SETUP|scrambl|RTSP|\bMux|SAT>IP|Kap\.|\btizen\.|webapis|\.m3u|#EXTM3U|\bPID|\bTuner|TEARDOWN|Konzept|Diagnose/i;
  // index.html without the technical page, comments and scripts
  let html = strip(HTML, /<!--[\s\S]*?--!?>/g);
  html = html.slice(0, html.indexOf('id="ov-diag"')) + html.slice(html.indexOf('id="ov-list"'));
  // the page "Über Fritizen" names the projects and licences it has to name; its own check is below
  const about = html.slice(html.indexOf('id="ov-about"'), html.indexOf('id="ov-infobar"')).replace(/<[^>]+>/g, ' ');
  html = html.slice(0, html.indexOf('id="ov-about"')) + html.slice(html.indexOf('id="ov-infobar"'));
  assert.ok(/GNU General Public License, Version 3/.test(about) && /ohne jede Gewährleistung/.test(about) && /COPYING/.test(about), 'licence, no warranty, where the text is');
  assert.ok(/kein Produkt von FRITZ! \(früher AVM\) oder von Samsung/.test(about) && /Server des FRITZ!Box-Herstellers \(tv\.avm\.de\).*raw\.githubusercontent\.com/.test(about));
  assert.ok(/Inter und JetBrains Mono/.test(about) && /serde/.test(about) && /FFmpeg \(LGPL/.test(about) && /NOTICE\.txt/.test(about), 'what else the package holds, as NOTICE.txt names it');
  assert.ok(/Den Quelltext gibt es unter github\.com\/45054\/fritizen\./.test(about), 'where the source is');
  assert.ok(!/\bEIT\b|sweep|SETUP|scrambl|RTSP|\bMux|SAT>IP|\btizen\.|webapis|\.m3u|\bPID|\bTuner|Diagnose/i.test(about), 'no technical terms there either');
  html = strip(strip(html, /<script\b[\s\S]*?<\/script\b[^>]*>/gi), /<style\b[\s\S]*?<\/style\b[^>]*>/gi);
  const text = html.replace(/<[^>]+>/g, ' ');
  assert.ok(!FORBIDDEN.test(text), 'index.html: ' + (FORBIDDEN.exec(text) || [])[0]);
  // errors and settings
  Object.keys({ TUNERS_BUSY: 1, NO_CHANNEL_LIST: 1, DVBC_UNAVAILABLE: 1, BOX_UNREACHABLE: 1, NETWORK_DOWN: 1, UNKNOWN_CHANNEL: 1,
    SCRAMBLED: 1, NO_DATA: 1, UNSUPPORTED_FORMAT: 1, OTHER: 1 }).forEach((code) => {
    const e = FTV.createStore.errorInfo(code, 'technical detail');
    [e.title, e.text, e.hint].forEach((x) => assert.ok(!FORBIDDEN.test(x), code + ': ' + x));
    assert.strictEqual(e.detail, 'technical detail');
  });
  const state = FTV.createStore({ engine: null }).getState();
  FTV.selectors.setRows(state).forEach((r) => {
    [r.label, r.desc].concat(r.values).forEach((x) => assert.ok(!FORBIDDEN.test(x) || r.key === 'diag', r.key + ': ' + x));
  });
  const playing = Object.assign({}, state, { cur: 'c', phase: 'playing', channels: { c: { id: 'c', name: 'C', kind: 'hd' } }, tracks: { channelId: 'c', teletext: true,
    audio: [{ label: 'Deutsch · MP2' }, { label: 'Deutsch · AC3' }], subs: [{ kind: 'dvb', lang: 'deu', label: 'DVB · Deutsch' }] } });
  const rows = FTV.selectors.chanRows(playing);
  assert.strictEqual(rows.length, 5);
  rows.forEach((r) => assert.ok(!FORBIDDEN.test(r.label + ' ' + (r.key === 'subs' ? r.values.join(' ') : ''))));
  FTV.selectors.menuRows(state).forEach((r) => assert.ok(!FORBIDDEN.test(r.label + ' ' + r.value), r.key + ': ' + r.label));
});
