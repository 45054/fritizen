// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Renderers of work package U4a (backdrop, osd, numpad, status, diag) against the real store
// and the mock engine, on a fake DOM built from the ids in index.html. Where a test has to say
// exactly what the engine reports, the engine is the fake one of state.helpers.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
global.self = global;   // the browser scripts share one FTV namespace through `self`
const { FakeClock, FakeEngine, fixture } = require('./state.helpers.js');
['js/state.js', 'js/engine.mock.js', 'js/main.js', 'js/ui/util.js', 'js/ui/marks.js', 'js/ui/backdrop.js', 'js/ui/osd.js',
  'js/ui/numpad.js', 'js/ui/status.js', 'js/ui/diag.js'].forEach((f) => require(path.join('..', f)));
const FTV = global.FTV;

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const CHIPS = (HTML.match(/class="ib-chip"/g) || []).length;   // chip places of the infobar

function fakeDoc() {
  const els = {};
  const writes = [];
  function make(id) {
    const el = {
      id, children: [], vars: {}, videoWidth: 0, videoHeight: 0,
      style: { setProperty(k, v) { writes.push(id + ' var ' + k); el.vars[k] = v; } },
      classes: new Set(),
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
  for (let i = 0; i < CHIPS; i++) els['ib-chips'].children.push(make('ib-chip-' + i));
  for (let i = 0; i < 5; i++) els['ib-marks'].children.push(make('ib-mark-' + i));
  return { els, writes, getElementById: (id) => els[id] || null };
}

function harness(clock, engine, store, done) {
  const doc = fakeDoc();
  FTV.app = null;
  const app = FTV.boot({ doc, engine, store, attachKeys: false });
  return { clock, store, engine, doc, e: doc.els, press: (...k) => k.forEach((x) => store.press(x)),
    s: () => store.getState(),
    on: (id) => doc.els[id].classes.has('is-on'),
    has: (id, c) => doc.els[id].classes.has(c),
    text: (id) => doc.els[id].textContent,
    // the buttons of the error box as they are read, '>' = the selected one
    buttons: () => [0, 1, 2].map((i) => [i ? doc.els['err-btn' + i].textContent : [doc.els['err-label0'].textContent, doc.els['err-secs'].textContent].join(' ').trim(), i])
      .filter((b) => b[0]).map((b) => (doc.els['err-btn' + b[1]].classes.has('is-sel') ? '>' : '') + b[0]),
    chips: () => doc.els['ib-chips'].children.map((c) => c.textContent).filter(Boolean),
    byNum: (num) => Object.keys(store.getState().channels).filter((id) => store.getState().channels[id].num === num)[0],
    done: () => { app.destroy(); if (done) done(); } };
}

function setup(settings) {
  const clock = new FakeClock();
  const timing = { now: () => clock.now(), setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id) };
  const engine = FTV.createMockEngine(Object.assign({ random: () => 0.5 }, timing));
  const store = FTV.createStore(Object.assign({ engine, settings: settings || {} }, timing));
  const t = harness(clock, engine, store, () => engine.mock.reset());
  clock.advance(3000);
  return t;
}

// The same renderers on an engine that only says what the test tells it to (state.helpers.js:
// channels h1 … h30, s1, s2, r1, r2; no programme data, tracks or figures unless emitted).
function setupFake() {
  const clock = new FakeClock();
  const timing = { now: () => clock.now(), setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id) };
  const engine = new FakeEngine();
  const store = FTV.createStore(Object.assign({ engine }, timing));
  const t = harness(clock, engine, store);
  engine.emit('channels', fixture());
  engine.emit('state', { phase: 'playing', channelId: store.getState().tuned });
  // programmes of a channel from now on: [title, minutes, description, marks] each
  t.epg = (id, list) => {
    let at = clock.now() - 10 * 60000;
    engine.emit('epg', { channelId: id, status: 'full', events: list.map((x) => {
      const ev = { start: at, end: at + x[1] * 60000, title: x[0], desc: x[2] || '' };
      if (x[3]) ev.marks = x[3];
      at = ev.end;
      return ev;
    }) });
  };
  return t;
}

test('U4a: all five renderers register', () => {
  assert.deepStrictEqual(FTV.ui.names().slice(0, 5), ['backdrop', 'osd', 'numpad', 'status', 'diag']);
});

test('U4a: playing channel: picture on, infobar filled, technical page off by default', () => {
  const t = setup();
  assert.strictEqual(t.s().phase, 'playing');
  assert.ok(!t.e.video.classes.has('is-off'));
  assert.ok(t.on('ov-infobar') && !t.on('ov-diag'));
  assert.ok(!t.on('ov-radio') && !t.on('ov-paused') && !t.on('ov-exited'));
  const [p0, p1] = t.store.programmes(t.s().cur, 2);
  assert.strictEqual(t.text('ib-num'), '1');
  assert.strictEqual(t.text('ib-badge'), 'ERSTE');
  assert.strictEqual(t.text('ib-name'), 'Das Erste HD');
  assert.deepStrictEqual(t.chips(), ['HD']);                  // no codec name, no TXT
  assert.strictEqual(t.text('ib-clock'), FTV.fmtTime(t.s().now));
  assert.strictEqual(t.text('ib-now-title'), p0.title);
  assert.strictEqual(t.text('ib-now-time'), FTV.fmtTime(p0.start));
  assert.strictEqual(t.text('ib-now-end'), FTV.fmtTime(p0.end));
  assert.strictEqual(t.text('ib-remain'), 'noch ' + Math.ceil((p0.end - t.s().now) / 60000) + ' Min');
  assert.strictEqual(t.e['ib-now-fill'].style.transform, 'scaleX(' + ((t.s().now - p0.start) / (p0.end - p0.start)).toFixed(3) + ')');
  assert.strictEqual(t.text('ib-next-time'), FTV.fmtTime(p1.start));
  assert.strictEqual(t.text('ib-next-title'), p1.title);
  // nothing to say: the channel plays and ▲ ▼ go through "Alle Sender"
  assert.strictEqual(t.text('ib-status'), '');
  assert.ok(!t.has('ib-status', 'is-info'));
  assert.ok(!t.has('ov-infobar', 'is-ext') && !t.has('ov-infobar', 'is-noepg'));
  t.clock.advance(4100);
  assert.ok(!t.on('ov-infobar'));
  t.done();
});

test('U4a: tuning hides the picture, infobar shows the switching state', () => {
  const t = setup();
  t.press('chup');
  assert.strictEqual(t.s().phase, 'tuning');
  assert.ok(t.e.video.classes.has('is-off'));
  assert.strictEqual(t.text('ib-status'), 'Schaltet um …');
  assert.ok(t.has('ib-status', 'is-info'));
  t.clock.advance(3000);                         // playing: the line is empty again
  assert.ok(t.on('ov-infobar'));
  assert.strictEqual(t.text('ib-status'), '');
  assert.ok(!t.has('ib-status', 'is-info'));
  t.done();
});

test('U4a: preview: the previewed channel with the preview line, no class is-browse, no chips of the tuned channel', () => {
  const t = setup({ arrowZap: false });
  t.press('green', 'right', 'right', 'up', 'up', 'right', 'back');   // audio description and subtitles on
  t.press('right');
  assert.deepStrictEqual(t.chips(), ['HD', 'AD', 'UT']);
  t.press('up');                                 // preview of the next channel
  assert.ok(t.s().browse && t.on('ov-infobar'));
  assert.strictEqual(t.text('ib-name'), t.s().channels[t.s().browse].name);
  assert.strictEqual(t.text('ib-status'), 'Vorschau – OK schaltet um');
  assert.ok(t.has('ib-status', 'is-info'));
  // sound and subtitles are only known for the channel that plays
  assert.deepStrictEqual(t.chips(), ['HD']);
  assert.deepStrictEqual(t.doc.writes.filter((w) => /is-browse/.test(w)), []);
  t.done();
});

test('U4a: the elements the rework removed are not in index.html, the new ones are', () => {
  const doc = fakeDoc();
  for (const id of ['ov-ext', 'ext-title', 'ext-meta', 'ext-desc', 'ib-hint', 'radio-eq', 'epg-d-hint']) {
    assert.strictEqual(doc.getElementById(id), null, id);
  }
  for (const id of ['ib-desc', 'ib-now-end', 'radio-glow', 'err-btn0', 'err-secs']) assert.ok(doc.getElementById(id), id);
});

test('U4a: chips say HD or Radio, AD, UT and Verschlüsselt, nothing about codecs or teletext', () => {
  const t = setup();
  assert.strictEqual(CHIPS, 4, 'four chip places in index.html');
  // Das Erste HD in the mock: MP2, AC3 and audio description; DVB subtitles and teletext
  assert.deepStrictEqual(t.chips(), ['HD']);
  t.press('green', 'right');                     // channel menu: second sound, AC3
  t.press('back', 'right');
  assert.deepStrictEqual(t.chips(), ['HD']);
  t.press('green', 'right', 'up', 'up', 'right');   // audio description, subtitles on
  assert.match(t.store.chanRows().filter((r) => r.key === 'audio')[0].values[t.s().opts.audio], /deskription/i);
  t.press('back', 'right');
  assert.ok(t.on('ov-infobar'));
  assert.deepStrictEqual(t.chips(), ['HD', 'AD', 'UT']);
  // an SD channel has no chip of its own
  t.store.zapTo(t.byNum(18));
  t.clock.advance(3000);
  assert.strictEqual(t.text('ib-name'), 'RTL Television');
  assert.deepStrictEqual(t.chips(), []);
  // radio
  t.store.zapTo(t.byNum(204));
  t.clock.advance(3000);
  assert.deepStrictEqual(t.chips(), ['Radio']);
  // an encrypted channel, before and after the engine found the scrambling
  t.store.zapTo(t.byNum(28));
  assert.deepStrictEqual(t.chips(), ['HD', 'Verschlüsselt']);
  t.clock.advance(3000);
  assert.strictEqual(t.s().phase, 'error');
  assert.deepStrictEqual(t.chips(), ['HD', 'Verschlüsselt']);
  assert.ok(t.has('ov-infobar', 'is-noepg'));
  assert.strictEqual(t.text('ib-noepg'), 'Verschlüsselter Sender – keine Wiedergabe möglich.');
  t.done();
});

test('U4a: a channel the list does not mark but the engine finds scrambled gets the chip', () => {
  const t = setupFake();
  assert.deepStrictEqual(t.chips(), ['HD']);
  t.engine.emit('tracks', { channelId: t.s().tuned, video: null, audio: [], subs: [], teletext: true, scrambled: true });
  assert.deepStrictEqual(t.chips(), ['HD', 'Verschlüsselt']);
  t.done();
});

test('U4a: infobar programme part: no data, only the running programme, both', () => {
  const t = setupFake();
  const id = t.s().tuned;
  assert.ok(t.on('ov-infobar'));
  assert.ok(t.has('ov-infobar', 'is-noepg'));
  assert.strictEqual(t.text('ib-noepg'), 'Für diesen Sender liegen noch keine Programmdaten vor. Sie kommen kurz nach dem Umschalten.');
  assert.strictEqual(t.text('ib-now-title'), '', 'the hidden part is not filled');
  t.epg(id, [['Nachrichten', 25, '']]);          // 10 of 25 minutes gone
  assert.ok(!t.has('ov-infobar', 'is-noepg'));
  assert.strictEqual(t.text('ib-now-title'), 'Nachrichten');
  assert.strictEqual(t.text('ib-now-time'), '11:50');
  assert.strictEqual(t.text('ib-now-end'), '12:15');
  assert.strictEqual(t.text('ib-remain'), 'noch 15 Min');
  assert.strictEqual(t.e['ib-now-fill'].style.transform, 'scaleX(0.400)');
  assert.strictEqual(t.text('ib-next-time'), '');
  assert.strictEqual(t.text('ib-next-title'), 'noch nicht bekannt');
  t.epg(id, [['Nachrichten', 25, ''], ['Wetter', 5, 'Die Aussichten.']]);
  assert.strictEqual(t.text('ib-next-time'), '12:15');
  assert.strictEqual(t.text('ib-next-title'), 'Wetter');
  t.done();
});

test('U4a: infobar: the marks of the running programme beside its time, none for a programme without', () => {
  const t = setupFake();
  const id = t.s().tuned;
  const marks = () => t.doc.els['ib-marks'].children.map((c) => c.textContent);
  t.epg(id, [['Krimi', 25, '', { subs: true, ad: true, surround: true, age: 12, genre: 0x11 }], ['Wetter', 5, '', { subs: true }]]);
  assert.deepStrictEqual(marks(), ['Krimi', 'ab 12', 'UT', 'AD', '5.1']);
  assert.ok(!t.has('ib-marks', 'is-none'));
  t.epg(id, [['Nachrichten', 25, '', { subs: true }]]);
  assert.deepStrictEqual(marks(), ['', '', 'UT', '', '']);
  t.epg(id, [['Nachrichten', 25, '']]);
  assert.deepStrictEqual(marks(), ['', '', '', '', '']);
  assert.ok(t.has('ib-marks', 'is-none'));
  t.done();
});

test('U4a: under the channel menu: the class is-ext and the description, written only when it changes', () => {
  const t = setupFake();
  const id = t.s().tuned;
  t.epg(id, [['Nachrichten', 25, 'Meldungen des Tages.'], ['Wetter', 5, '']]);
  t.clock.advance(5000);
  assert.ok(!t.on('ov-infobar'));
  t.press('right');                              // infobar
  assert.ok(t.on('ov-infobar') && !t.has('ov-infobar', 'is-ext'));
  assert.strictEqual(t.text('ib-desc'), '', 'not filled before it shows');
  t.doc.writes.length = 0;
  assert.ok(t.has('ov-infobar', 'has-more') && !t.has('ov-infobar', 'is-menu'), 'the hint: there is more');
  t.doc.writes.length = 0;
  t.press('right');                              // the channel menu, with the description
  assert.ok(t.on('ov-infobar') && t.has('ov-infobar', 'is-ext'));
  assert.strictEqual(t.text('ib-desc'), 'Meldungen des Tages.');
  assert.deepStrictEqual(t.doc.writes.slice().sort(), ['ib-desc text', 'ov-infobar class has-more', 'ov-infobar class is-ext', 'ov-infobar class is-menu', 'ov-paused class is-under']);
  t.doc.writes.length = 0;
  t.press('back');                               // away
  assert.ok(!t.on('ov-infobar'));
  assert.deepStrictEqual(t.doc.writes, ['ov-paused class is-under', 'ov-infobar class is-on']);
  // a programme without a description
  t.clock.advance(16 * 60000);                   // "Wetter" runs
  t.press('right', 'right');
  assert.strictEqual(t.text('ib-now-title'), 'Wetter');
  assert.ok(t.has('ov-infobar', 'is-ext'));
  assert.strictEqual(t.text('ib-desc'), 'Zu dieser Sendung gibt es keine Beschreibung.');
  // without programme data there is nothing to extend, under the menu either
  t.press('back');
  t.store.zapTo('h2');
  t.engine.emit('state', { phase: 'playing', channelId: 'h2' });
  assert.ok(t.on('ov-infobar') && t.has('ov-infobar', 'is-noepg') && !t.has('ov-infobar', 'is-ext'));
  t.press('right');
  assert.ok(t.on('ov-infobar') && t.has('ov-infobar', 'is-menu') && !t.has('ov-infobar', 'is-ext'));
  t.done();
});

test('U4a: radio screen and extended info', () => {
  const t = setup();
  t.store.zapTo(t.byNum(204));
  t.clock.advance(3000);
  assert.ok(t.on('ov-radio'));
  assert.ok(t.e.video.classes.has('is-off'));
  const p0 = t.store.programmes(t.s().tuned, 1)[0];
  assert.strictEqual(t.text('radio-name'), '1LIVE');
  assert.strictEqual(t.text('radio-badge'), '1LIVE');
  assert.strictEqual(t.text('radio-line'), p0.title);   // the programme, no number and no "Radio ·"
  // the glow behind the badge carries the badge colour
  assert.strictEqual(t.e['radio-glow'].vars['--badge'], FTV.ui.badgeColor('1LIVE'));
  assert.strictEqual(t.e['radio-badge'].vars['--badge'], FTV.ui.badgeColor('1LIVE'));
  t.clock.advance(5000);         // the infobar goes away
  t.press('right', 'right');     // infobar, then the description
  assert.ok(t.on('ov-infobar') && t.has('ov-infobar', 'is-ext'));
  assert.strictEqual(t.text('ib-desc'), p0.desc);
  t.done();
});

test('U4a: radio screen without programme data says "Radio"', () => {
  const t = setupFake();
  t.store.zapTo('r1');
  t.engine.emit('state', { phase: 'playing', channelId: 'r1' });
  assert.ok(t.on('ov-radio'));
  assert.strictEqual(t.text('radio-name'), 'Radio Eins');
  assert.strictEqual(t.text('radio-line'), 'Radio');
  assert.strictEqual(t.e['radio-glow'].vars['--badge'], FTV.ui.badgeColor('Radio Eins'));
  t.epg('r1', [['Musik am Abend', 60, '']]);
  assert.strictEqual(t.text('radio-line'), 'Musik am Abend');
  t.done();
});

test('U4a: radio screen: title and artist, or one line, or nothing; gone with the channel', () => {
  const t = setupFake();
  const shown = () => [t.has('ov-radio', 'has-text'), t.has('ov-radio', 'is-song'), t.text('radio-text-title'), t.text('radio-text-line')];
  const say = (channelId, text, title, artist) => t.engine.emit('radiotext', { channelId, text, title: title || '', artist: artist || '' });
  t.store.zapTo('r1');
  say('r1', 'Grüße aus Köln');                             // may come before the sound
  t.engine.emit('state', { phase: 'playing', channelId: 'r1' });
  assert.ok(t.on('ov-radio'));
  assert.deepStrictEqual(shown(), [true, false, '', 'Grüße aus Köln']);
  assert.strictEqual(t.text('radio-line'), 'Radio');
  say('r1', 'Die Ärzte: Schrei nach Liebe', 'Schrei nach Liebe', 'Die Ärzte');
  assert.deepStrictEqual(shown(), [true, true, 'Schrei nach Liebe', 'Die Ärzte']);
  say('r1', '');
  assert.deepStrictEqual([shown(), t.s().radiotext], [[false, false, '', ''], null]);
  // of another channel: not for this screen
  say('h1', 'Falscher Sender');
  assert.strictEqual(t.s().radiotext, null);
  // a channel change and hiding the app clear it without the engine's word
  say('r1', 'Nachrichten');
  t.store.zapTo('h1');
  assert.strictEqual(t.s().radiotext, null);
  t.store.zapTo('r1');
  say('r1', 'Nachrichten');
  assert.deepStrictEqual(t.s().radiotext, { text: 'Nachrichten', title: '', artist: '' });
  t.store.setVisible(false);
  assert.strictEqual(t.s().radiotext, null);
  t.done();
});

test('U4a: digit entry, unknown number, exit dialog, error box, toast', () => {
  const t = setup();
  t.press('d1', 'd2');
  assert.ok(t.on('ov-digits'));
  assert.strictEqual(t.text('dg-text'), '1 2 –');
  assert.strictEqual(t.text('dg-name'), 'NDR FS HH HD');
  t.press('d3');
  assert.strictEqual(t.text('dg-text'), '1 2 3');
  assert.strictEqual(t.text('dg-name'), 'Kein Sender');
  t.clock.advance(500);
  assert.ok(!t.on('ov-digits') && t.on('ov-toast'));
  assert.strictEqual(t.text('toast-text'), 'Kein Sender mit Nummer 123');
  t.clock.advance(3000);
  assert.ok(!t.on('ov-toast'));

  t.clock.advance(5000);
  t.press('back', 'up', 'ok');   // menu, its last entry "Beenden"
  assert.ok(t.on('ov-exit') && t.e['exit-btn0'].classes.has('is-sel'));
  t.press('right');
  assert.ok(t.e['exit-btn1'].classes.has('is-sel') && !t.e['exit-btn0'].classes.has('is-sel'));
  t.press('back');
  assert.ok(!t.on('ov-exit'));

  t.store.zapTo(t.byNum(28));
  t.clock.advance(3000);
  assert.ok(t.on('ov-error'));
  assert.strictEqual(t.text('err-title'), 'Sender verschlüsselt');
  assert.ok(t.e.video.classes.has('is-off'));
  t.done();
});

test('U4a: error box: the countdown writes only its number, a choice only the two buttons; three buttons for the box', () => {
  const t = setup();
  t.clock.advance(5000);
  t.engine.mock.scenario('nodata');
  t.clock.advance(0);
  assert.deepStrictEqual(t.buttons(), ['>Neu versuchen 10 s', 'App beenden']);
  t.doc.writes.length = 0;
  t.clock.advance(3000);
  assert.deepStrictEqual(t.doc.writes, ['err-secs text', 'err-secs text', 'err-secs text']);
  assert.deepStrictEqual(t.buttons(), ['>Neu versuchen 7 s', 'App beenden']);
  t.doc.writes.length = 0;
  t.press('right');
  assert.deepStrictEqual(t.doc.writes, ['err-btn0 class is-sel', 'err-btn1 class is-sel']);
  assert.deepStrictEqual(t.buttons(), ['Neu versuchen 7 s', '>App beenden']);
  t.clock.advance(7000);                         // tried by itself: the box goes, the infobar says what happens
  assert.ok(!t.on('ov-error') && t.on('ov-infobar'));
  assert.strictEqual(t.text('ib-status'), 'Schaltet um …');
  t.clock.advance(3000);
  assert.strictEqual(t.s().phase, 'playing');
  t.engine.mock.scenario('gone');
  t.clock.advance(0);
  assert.deepStrictEqual(t.buttons(), ['>Neu versuchen 10 s', 'Einstellungen', 'App beenden']);
  t.press('right', 'ok');
  assert.ok(!t.on('ov-error'));
  t.press('back');
  assert.ok(t.on('ov-error'));
  // a message with one button after it: nothing of the others is left
  t.engine.mock.scenario('list');
  t.clock.advance(10);
  assert.deepStrictEqual(t.buttons(), ['>Einstellungen öffnen']);
  t.done();
});

test('U4a: error box: what OK does is a button; without an action the hint line', () => {
  const t = setup();
  t.clock.advance(5000);
  // no action: the hint line, no button
  t.store.zapTo(t.byNum(28));
  t.clock.advance(3000);
  assert.ok(t.on('ov-error'));
  assert.deepStrictEqual(t.s().error.buttons, []);
  assert.ok(!t.has('ov-error', 'has-action'));
  assert.deepStrictEqual(t.buttons(), []);
  assert.strictEqual(t.text('err-hint'), '▲ ▼ oder ◄: anderer Sender · Zurück: Meldung schließen');
  // retry
  t.press('left');                               // back to the channel that plays
  t.clock.advance(3000);
  assert.ok(!t.on('ov-error'));
  t.engine.mock.scenario('busy');
  t.clock.advance(10);
  assert.ok(t.on('ov-error'));
  assert.strictEqual(t.text('err-title'), 'Alle Empfänger der FRITZ!Box belegt');
  assert.ok(t.has('ov-error', 'has-action'));
  assert.deepStrictEqual(t.buttons(), ['>Neu versuchen 10 s', 'App beenden']);
  assert.strictEqual(t.text('err-hint'), '▲ ▼: anderer Sender · Zurück: schließen, ohne neuen Versuch');
  t.press('ok');                                 // the button: tune again
  assert.ok(!t.on('ov-error'));
  t.clock.advance(3000);
  assert.strictEqual(t.s().phase, 'playing');
  // settings
  t.engine.mock.scenario('list');
  t.clock.advance(10);
  assert.ok(t.on('ov-error') && t.has('ov-error', 'has-action'));
  assert.strictEqual(t.text('err-title'), 'Keine Senderliste');
  assert.deepStrictEqual(t.buttons(), ['>Einstellungen öffnen']);
  assert.strictEqual(t.text('err-hint'), '');
  t.doc.writes.length = 0;
  t.clock.advance(3000);                         // stats go on: the box is not written again
  assert.deepStrictEqual(t.doc.writes.filter((w) => /^(ov-error|err-)/.test(w)), []);
  t.press('ok');
  assert.ok(!t.on('ov-error'));
  assert.strictEqual(t.s().overlay, 'settings');
  t.done();
});

test('U4a: sweep banner and paused screen, exited screen, technical page hidden during the sweep', () => {
  const t = setup({ diag: true });
  t.clock.advance(5000);
  // the menu entry "Programmdaten laden" starts the reading
  t.press('back');
  for (let i = t.store.menuRows().findIndex((r) => r.key === 'sweep'); i > 0; i--) t.press('down');
  t.press('ok');
  t.press('guide');
  t.clock.advance(100);
  assert.strictEqual(t.s().phase, 'paused');
  assert.ok(t.on('ov-paused') && !t.on('ov-sweep'));   // the guide shows its own progress
  assert.ok(t.has('ov-paused', 'is-under'));           // and the paused text does not show through it
  t.press('back');
  assert.ok(t.on('ov-sweep') && !t.on('ov-diag'));
  assert.ok(!t.has('ov-paused', 'is-under'));
  assert.match(t.text('sw-title'), /^Programmdaten werden geladen · Frequenz 1 von \d+$/);
  assert.match(t.text('sw-detail'), /^Noch etwa (\d+ Minuten|\d+0 Sekunden) · Zurück: abbrechen$/);
  t.press('right');                              // the infobar says why nothing plays
  assert.ok(t.on('ov-infobar'));
  assert.strictEqual(t.text('ib-status'), 'Pausiert – Programmdaten werden geladen');
  assert.ok(!t.has('ib-status', 'is-info'));
  t.press('d1');
  t.press('blue', 'up', 'up', 'up', 'right', 'back');
  assert.ok(!t.on('ov-diag'));
  // Back on the paused screen ends the reading: banner and paused screen go
  assert.ok(t.s().sweep && t.s().digits === '');
  t.press('back');
  t.clock.advance(3000);
  assert.ok(!t.on('ov-sweep') && !t.on('ov-paused'));
  assert.strictEqual(t.s().phase, 'playing');
  t.clock.advance(5000);
  t.press('back', 'up', 'ok', 'right', 'ok');   // menu › Beenden › Beenden
  assert.ok(t.s().exited);
  assert.ok(t.on('ov-exited') && !t.on('ov-infobar'));
  t.done();
});

test('U4a: picture format transforms', () => {
  const t = setup();
  t.press('green', 'down', 'right');           // 16:9, picture assumed 16:9: no change
  assert.strictEqual(t.e.video.style.transform, '');
  t.press('right');                            // zoom
  assert.strictEqual(t.e.video.style.transform, 'scale(1.3333)');
  t.e.video.videoWidth = 720; t.e.video.videoHeight = 576;   // a 4:3 picture
  t.press('left');                             // 16:9 stretches it
  assert.strictEqual(t.e.video.style.transform, 'scale(1.4222, 1.0000)');
  t.press('left');                             // automatic
  assert.strictEqual(t.e.video.style.transform, '');
  t.done();
});

test('U4a: a state change outside the five overlays writes nothing into them', () => {
  const t = setup();
  t.clock.advance(5000);
  t.press('list');
  assert.ok(t.doc.writes.length > 0);   // the fake DOM does record writes
  t.doc.writes.length = 0;
  t.press('down', 'down', 'down', 'up', 'right', 'left', 'down');
  t.clock.advance(1500);
  assert.deepStrictEqual(t.doc.writes, []);
  // the favourites editor is the same overlay
  t.press('right', 'ok');
  assert.strictEqual(t.s().overlay, 'favedit');
  t.press('ok', 'down', 'ok');                   // two stars: favourites change, nothing here does
  assert.strictEqual(Object.keys(t.s().favs).length, 2);
  t.clock.advance(1500);
  assert.deepStrictEqual(t.doc.writes, []);
  t.done();
});

test('U4a: while the infobar is hidden, minute ticks, programme data and figures write nothing into it', () => {
  const t = setup();
  t.clock.advance(5000);
  assert.ok(!t.on('ov-infobar'));
  t.doc.writes.length = 0;
  t.clock.advance(120000);                       // two minute ticks, programme data, figures
  assert.deepStrictEqual(t.doc.writes.filter((w) => /^(ov-infobar|ib-)/.test(w)), []);
  t.done();
});

test('main.js: with a frame scheduler, all changes before a frame render in one pass', () => {
  const clock = new FakeClock();
  const timing = { now: () => clock.now(), setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id) };
  const engine = FTV.createMockEngine(Object.assign({ random: () => 0.5 }, timing));
  const store = FTV.createStore(Object.assign({ engine }, timing));
  const doc = fakeDoc();
  const frames = [];
  const raf = (fn) => { frames.push(fn); return frames.length; };
  const frame = () => { const q = frames.splice(0); q.forEach((fn) => fn()); return q.length; };
  FTV.app = null;
  const calls = [];   // store changes
  const app = FTV.boot({ doc, engine, store, attachKeys: false, raf });
  const unsub = store.subscribe(() => calls.push(store.getState()));
  clock.advance(3000);
  frame();
  assert.strictEqual(store.getState().phase, 'playing');
  assert.strictEqual(doc.els['ib-name'].textContent, 'Das Erste HD');
  doc.writes.length = 0;
  calls.length = 0;
  store.press('chup');
  store.press('info');
  assert.ok(calls.length >= 2);                     // two store changes ...
  assert.deepStrictEqual(doc.writes, []);           // ... and nothing drawn yet
  assert.strictEqual(frames.length, 1);             // one pass scheduled
  assert.strictEqual(frame(), 1);
  assert.strictEqual(doc.els['ib-name'].textContent, store.getState().channels[store.getState().cur].name);
  // the pass drew the final state: the infobar with the description
  assert.ok(doc.els['ov-infobar'].classes.has('is-on') && doc.els['ov-infobar'].classes.has('is-ext'));
  assert.strictEqual(frame(), 0);                   // no change, no further pass
  // flush() draws a pending change at once; destroy() drops a pending pass
  store.press('info');
  assert.strictEqual(frames.length, 1);
  assert.ok(doc.els['ov-infobar'].classes.has('is-on'), 'not drawn yet');
  app.flush();
  assert.ok(!doc.els['ov-infobar'].classes.has('is-on'));
  store.press('list');
  doc.writes.length = 0;
  unsub();
  app.destroy();
  frame();
  assert.deepStrictEqual(doc.writes, []);
  engine.mock.reset();
});

test('U4a: technical page after a tune without a picture shows no zap figures of the previous channel', () => {
  const t = setup({ diag: true });
  assert.match(t.text('diag-v12'), /^\d+ ms · (gleicher|anderer) Multiplex$/);
  const s = t.s();
  const enc = Object.keys(s.channels).filter((id) => s.channels[id].enc)[0];
  t.store.zapTo(enc);
  t.clock.advance(3000);
  assert.strictEqual(t.s().phase, 'error');
  assert.ok(!t.on('ov-diag'), 'the error box is shown instead');
  t.press('blue');                             // settings sit beside the page
  assert.ok(t.on('ov-diag'));
  assert.strictEqual(t.text('diag-v12'), '–');
  assert.strictEqual(t.text('diag-v13'), '–');
  t.done();
});
