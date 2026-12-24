// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Work package U9: the renderers of the menu, the number picker and the key help
// (js/ui/menu.js, js/ui/help.js) against a fake DOM that logs every write, and the on-screen
// hints: none may name only a key outside the six base keys.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { FakeClock, FakeEngine } = require('./state.helpers.js');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

// Fake DOM: elements are created on demand; kids by selector, owner "<id> <selector>"; every
// write is logged. `same` marks a write of the value the element already had.
function makeDom(log) {
  function el(owner) {
    const kids = {};
    const classes = new Set();
    const attrs = {};
    return {
      owner,
      style: {
        setProperty() { log.push({ owner, kind: 'style' }); },
        set transform(v) { log.push({ owner, kind: 'transform', v, same: this._t === v }); this._t = v; },
        get transform() { return this._t; }
      },
      classList: {
        toggle(c, on) { log.push({ owner, kind: 'class', c, on, same: classes.has(c) === !!on }); if (on) classes.add(c); else classes.delete(c); return on; },
        contains: (c) => classes.has(c)
      },
      set textContent(v) { log.push({ owner, kind: 'text', v: String(v), same: (this._text || '') === String(v) }); this._text = String(v); },
      get textContent() { return this._text || ''; },
      setAttribute(k, v) { log.push({ owner, kind: 'attr', v: k + '=' + v, same: attrs[k] === String(v) }); attrs[k] = String(v); },
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      querySelector(sel) { return kids[sel] || (kids[sel] = el(owner + ' ' + sel)); }
    };
  }
  const byId = {};
  return { getElementById(id) { return byId[id] || (byId[id] = el(id)); } };
}

// opts.fake: an engine that says nothing by itself (state.helpers.js); no channel list arrives.
function setup(opts) {
  opts = opts || {};
  const sandbox = { console, Math, Date, Object, Array, String, JSON, Number, Error };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  for (const f of ['store.js', 'main.js', 'state.js', 'engine.mock.js', 'ui/util.js', 'ui/menu.js', 'ui/help.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sandbox, { filename: f });
  }
  const FTV = sandbox.FTV;
  const clock = new FakeClock();
  const timing = { now: () => clock.now(), setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id) };
  const engine = opts.fake ? new FakeEngine() : FTV.createMockEngine(Object.assign({ random: () => 0.5 }, timing));
  const store = FTV.createStore(Object.assign({ engine }, timing));
  const log = [];
  const doc = makeDom(log);
  FTV.boot({ doc, engine, store, attachKeys: false, platform: false });
  clock.advance(5000);
  const mine = /^(ov-menu|menu-|ov-pick|pick-|ov-help|help-)/;
  const t = {
    FTV, clock, store, doc, log,
    e: (id) => doc.getElementById(id),
    on: (id) => doc.getElementById(id).classList.contains('is-on'),
    // a menu row: label, value, icon reference and the classes
    row(i) {
      const el = doc.getElementById('menu-row-' + i);
      return { label: el.querySelector('.menu-label').textContent, val: el.querySelector('.menu-val').textContent,
        icon: el.querySelector('use').getAttribute('href'), is: (c) => el.classList.contains(c) };
    },
    press: (...keys) => keys.forEach((k) => { store.press(k); clock.advance(150); }),
    mark() { log.length = 0; },
    mine() { return log.filter((w) => mine.test(w.owner)); },
    // the writes as lines: "kind owner value"
    lines() { return t.mine().map((w) => w.kind + ' ' + w.owner + ' ' + (w.kind === 'class' ? w.c + ' ' + w.on : w.v)).sort(); },
    done() { store.destroy(); if (engine.mock) engine.mock.reset(); }
  };
  return t;
}

const MENU_ROWS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

test('U9 menu: closed overlays get no writes; opening fills the head, 11 rows and the focus bar', () => {
  const t = setup();
  assert.deepStrictEqual(t.mine().filter((w) => w.kind === 'text' || w.kind === 'attr'), [], 'nothing is filled while closed');
  t.mark();
  t.store.zapTo(Object.keys(t.store.getState().channels)[3]);
  t.clock.advance(5000);
  assert.deepStrictEqual(t.mine(), [], 'zapping writes nothing into the new overlays');
  t.press('back');
  assert.ok(t.on('ov-menu'));
  // the head: what plays now
  const c = t.store.getState().channels[t.store.getState().tuned];
  assert.strictEqual(c.name, 'arte HD');
  assert.strictEqual(t.e('menu-chan').textContent, 'arte HD');
  assert.strictEqual(t.e('menu-badge').textContent, 'arte');
  assert.strictEqual(t.e('menu-now').textContent, t.store.programmes(c, 1)[0].title);
  // the rows
  assert.deepStrictEqual(Array.from(t.store.menuRows(), (r) => r.key),
    ['epg', 'list', 'pick', 'sweep', 'favlist', 'favedit', 'chan', 'settings', 'diag', 'help', 'exit']);
  assert.deepStrictEqual(MENU_ROWS.map((i) => t.row(i).label), ['Programmübersicht', 'Senderliste', 'Sender nach Nummer', 'Programmdaten laden', 'Favoriten',
    'Favoriten bearbeiten', 'Teletext, Untertitel, Ton', 'Einstellungen', 'Technische Infos', 'Tastenhilfe', 'Beenden']);
  // a value only where a row is a switch that shows its state
  assert.deepStrictEqual(MENU_ROWS.map((i) => t.row(i).val), ['', '', '', '', '', '', '', '', 'Aus', '', '']);
  // an icon per row, each one drawn in index.html
  const icons = ['epg', 'list', 'pick', 'sweep', 'favlist', 'favedit', 'chan', 'settings', 'diag', 'help', 'exit'];
  assert.deepStrictEqual(MENU_ROWS.map((i) => t.row(i).icon), icons.map((k) => '#m-' + k));
  for (const k of icons) assert.ok(HTML.includes('<symbol id="m-' + k + '"'), 'symbol m-' + k);
  assert.strictEqual((HTML.match(/<div class="menu-row" id="menu-row-\d+"><svg class="menu-ico" aria-hidden="true"><use href="#m-[a-z]+"\/><\/svg><span class="menu-label"><\/span><span class="menu-val"><\/span><\/div>/g) || []).length, 11);
  // groups: the favourites, the channel that plays and the app
  assert.deepStrictEqual(MENU_ROWS.filter((i) => t.row(i).is('is-group')), [4, 6]);
  // the head shows a star while the channel that plays is a favourite
  assert.ok(/<svg class="ico ico-star" id="menu-fav"/.test(HTML));
  assert.strictEqual(t.e('ov-menu').classList.contains('is-fav'), false);
  assert.deepStrictEqual(MENU_ROWS.filter((i) => t.row(i).is('is-off')), []);
  assert.deepStrictEqual(MENU_ROWS.filter((i) => t.row(i).is('is-sel')), [0]);
  assert.strictEqual(t.e('menu-focus').style.transform, 'translateY(0px)');
  t.done();
});

test('U9 menu: without a channel the head says Fritizen', () => {
  const t = setup({ fake: true });
  t.press('back');
  assert.ok(t.on('ov-menu'));
  assert.strictEqual(t.e('menu-chan').textContent, 'Fritizen');
  assert.strictEqual(t.e('menu-now').textContent, '');
  assert.strictEqual(t.e('menu-badge').textContent, '');
  t.done();
});

test('U9 menu: a step moves the bar and two row classes, nothing else; a switch writes what it changes', () => {
  const t = setup();
  t.press('back');
  t.mark();
  t.press('up');
  assert.deepStrictEqual(t.lines(), ['class menu-row-0 is-sel false', 'class menu-row-10 is-sel true', 'transform menu-focus translateY(640px)']);
  // the technical page: one value
  t.press('up', 'up');
  assert.strictEqual(t.store.menuRows()[t.store.getState().menuRow].key, 'diag');
  t.mark();
  t.press('ok');
  assert.deepStrictEqual(t.lines(), ['text menu-row-8 .menu-val An']);
  t.mark();
  t.press('left');
  assert.deepStrictEqual(t.lines(), ['text menu-row-8 .menu-val Aus']);
  // minutes and figures going by: at most the programme in the head
  t.mark();
  t.clock.advance(120000);
  assert.ok(t.mine().every((w) => w.kind === 'text' && w.owner === 'menu-now' && !w.same), JSON.stringify(t.mine()));
  t.press('back');
  assert.ok(!t.on('ov-menu'));
  t.done();
});

test('U9 picker: digits, focus box and the matching channel name', () => {
  const t = setup();
  t.press('back');
  for (let i = t.store.menuRows().findIndex((r) => r.key === 'pick'); i > 0; i--) t.press('down');
  t.press('ok');
  assert.ok(t.on('ov-pick') && !t.on('ov-menu'));
  const ids = ['pick-d0', 'pick-d1', 'pick-d2'];
  const marked = () => ids.filter((id) => t.e(id).classList.contains('is-sel'));
  assert.deepStrictEqual(ids.map((id) => t.e(id).textContent), ['0', '0', '1']);
  assert.strictEqual(t.e('pick-focus').style.transform, 'translateX(0px)');
  assert.deepStrictEqual(marked(), ['pick-d0'], 'the digit under the box');
  assert.strictEqual(t.e('pick-name').textContent, 'Das Erste HD');
  // a position step: the box and two digits, no text
  t.mark();
  t.press('left');
  assert.deepStrictEqual(t.lines(), ['class pick-d0 is-sel false', 'class pick-d2 is-sel true', 'transform pick-focus translateX(168px)']);
  // a digit step: the digit and the name
  t.mark();
  t.press('up');
  assert.deepStrictEqual(t.lines(), ['text pick-d2 2', 'text pick-name ZDF HD']);
  t.press('up');
  assert.strictEqual(t.e('pick-d2').textContent, '3');
  assert.strictEqual(t.e('pick-name').textContent, '3sat HD');
  t.press('left', 'up', 'up', 'up', 'up', 'up', 'up', 'up', 'up', 'up');   // 093: no such channel
  assert.deepStrictEqual(marked(), ['pick-d1']);
  assert.strictEqual(t.e('pick-name').textContent, 'Kein Sender mit Nummer 93');
  assert.ok(t.e('pick-name').classList.contains('is-warn'));
  t.press('back');
  assert.ok(!t.on('ov-pick'));
  t.done();
});

test('U9 help: pages from the key table; a page step only rewrites row texts', () => {
  const t = setup();
  t.press('back', 'up', 'up', 'ok');
  assert.ok(t.on('ov-help'));
  const pages = t.FTV.createStore.HELP_PAGES;
  assert.strictEqual(t.e('help-page').textContent, 'Fernsehbild');
  assert.strictEqual(t.e('help-count').textContent, '1 / ' + pages.length);
  assert.strictEqual(t.e('help-b-0').querySelector('.help-key').textContent, '▲ ▼');
  assert.strictEqual(t.e('help-b-4').querySelector('.help-key').textContent, 'Zurück');
  assert.ok(t.e('help-b-5').classList.contains('is-off'));
  assert.strictEqual(t.e('help-x-1').querySelector('.help-key').textContent, 'CH drücken');
  assert.strictEqual(t.e('help-x-1').querySelector('.help-text').textContent, 'Programmübersicht');
  t.mark();
  t.press('right');
  assert.strictEqual(t.e('help-page').textContent, 'Menü');
  assert.ok(t.e('ov-help').classList.contains('is-noextra'), 'the menu has no shortcuts');
  assert.ok(t.mine().every((w) => w.kind === 'text' || w.kind === 'class'));
  t.press('ok');
  assert.ok(!t.on('ov-help'));
  t.done();
});

// ---- hints ------------------------------------------------------------------------------

// Keys outside the base set, as hints name them; and what counts as naming a base-key way.
const SHORTCUT = /\b(Rot|Grün|Gelb|Blau|INFO|GUIDE|Taste Teletext|TTX|EXIT|CH|CH LIST|PRE-CH|MTS|red|yellow)\b|●/;
const BASE_WAY = /[▲▼◄►]|#t-[lrud]|\bOK\b|Zurück|Menü|Grundtasten/;

// The hint-like texts of a page (footers, hint lines, the paragraphs that explain keys), each
// split into its items: the spans of a footer, the parts between " · ". An item that names a
// shortcut must name a base-key way itself; a shortcut elsewhere in the line does not count.
function htmlHints(html) {
  const out = [];
  const re = /<(div|span)[^>]*(class="[^"]*(foot|hint|note|empty|paused-text)[^"]*"|id="(list-empty|epg-none-text)")[^>]*>([\s\S]*?)<\/\1>/g;
  let m;
  while ((m = re.exec(html))) {
    const text = m[0]
      .replace(/<svg[^>]*><use href="#t-l"\/><\/svg>/g, '◄').replace(/<svg[^>]*><use href="#t-r"\/><\/svg>/g, '►')
      .replace(/<svg[^>]*><use href="#t-u"\/><\/svg>/g, '▲').replace(/<svg[^>]*><use href="#t-d"\/><\/svg>/g, '▼')
      .replace(/<span class="dot dot-(red|yellow)"><\/span>/g, '● $1 ')
      .replace(/<\/span>/g, ' · ').replace(/<[^>]+>/g, ' ');
    out.push.apply(out, items(text));
  }
  return out;
}
function items(text) { return text.split('·').map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean); }
// the rule
function lacksBaseWay(hint) { return SHORTCUT.test(hint) && !BASE_WAY.test(hint.replace(SHORTCUT, '')); }

test('U9 hints: every hint that names a shortcut also names a way with the base keys', () => {
  // the check itself, on markup of the kinds it reads: it finds the items and catches the ones
  // that name only a shortcut (so it does not depend on how many hints index.html has)
  const sample = '<div class="foot list-foot"><span><b>◄ ►</b>Liste</span><span><span class="dot dot-red"></span>Favorit</span>' +
    '<span><b>OK</b> oder <b>CH</b> Umschalten</span></div><div class="ib-hint">INFO: Details · <svg class="tri"><use href="#t-l"/></svg> letzter Sender</div>' +
    '<div class="help-note">Gelb oder Menü: Programmdaten</div><div class="other">Rot: Favorit</div>';
  assert.deepStrictEqual(htmlHints(sample), ['◄ ► Liste', '● red Favorit', 'OK oder CH Umschalten', 'INFO: Details', '◄ letzter Sender', 'Gelb oder Menü: Programmdaten']);
  assert.deepStrictEqual(htmlHints(sample).filter(lacksBaseWay), ['● red Favorit', 'INFO: Details']);
  // the old infobar hint, item by item
  assert.deepStrictEqual(items('INFO: Details · ◄ letzter Sender · OK: Kanalliste · GUIDE: Programm').filter(lacksBaseWay), ['INFO: Details', 'GUIDE: Programm']);

  // index.html: most footers with key hints are gone on purpose (the key help and
  // docs/tasten.md carry the keys). The rule holds for every hint that is left.
  const hints = htmlHints(HTML);
  assert.deepStrictEqual(hints.filter(lacksBaseWay), [], 'index.html');
  // What is left that names a shortcut at all: the note of the key help about the 123 pad. If
  // none is left one day, assert exactly that here, so the rule above does not pass on nothing
  // without anybody noticing.
  const named = hints.filter((h) => SHORTCUT.test(h));
  assert.ok(named.length > 0, 'no hint in index.html names a shortcut any more');
  assert.ok(named.some((h) => /^Taste 123: .*Grundtasten\.$/.test(h)), JSON.stringify(named));
  // the footers that are left name base keys only
  const foots = htmlHints((HTML.match(/<div class="foot[^>]*>.*<\/div>/g) || []).join('\n'));
  assert.ok(foots.length > 0 && foots.every((h) => !SHORTCUT.test(h) && BASE_WAY.test(h)), JSON.stringify(foots));

  // texts set by the scripts
  const createStore = require('../js/state.js');
  const st = createStore({ engine: null }).getState();
  const texts = [];
  ['TUNERS_BUSY', 'NO_CHANNEL_LIST', 'DVBC_UNAVAILABLE', 'BOX_UNREACHABLE', 'NETWORK_DOWN', 'UNKNOWN_CHANNEL', 'SCRAMBLED',
    'NO_DATA', 'UNSUPPORTED_FORMAT', 'OTHER'].forEach((c) => { const e = createStore.errorInfo(c); texts.push(e.text, e.hint); });
  createStore.selectors.setRows(st).forEach((r) => texts.push(r.desc));
  createStore.selectors.menuRows(st).forEach((r) => texts.push(r.label));
  const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const osd = src('js/ui/osd.js');
  texts.push(/NOEPG_TEXT = '([^']+)'/.exec(osd)[1]);
  // every German sentence the renderers set themselves (string literals with a space)
  const UI = ['backdrop', 'osd', 'numpad', 'status', 'list', 'epg', 'chan', 'teletext', 'settings', 'menu', 'help'].map((n) => src('js/ui/' + n + '.js'));
  for (const code of UI) {
    const lits = code.replace(/(^|\s)\/\/.*$/gm, '').match(/'(?:[^'\\\n]|\\.)*'/g) || [];
    texts.push.apply(texts, lits.map((x) => x.slice(1, -1)).filter((x) => x.includes(' ')));
  }
  assert.ok(texts.includes('Vorschau – OK schaltet um') && texts.includes('Noch keine Favoriten.'), 'found the renderers\' texts');
  assert.deepStrictEqual([].concat.apply([], texts.map(items)).filter(lacksBaseWay), []);
  // the hints the audit listed are gone
  const all = HTML + UI.join('') + src('js/state.js');
  ['INFO: Details', 'GUIDE: Programm', 'mit Rot', 'GUIDE › Gelb', 'Taste Teletext oder INFO lange drücken', 'Gelb: Programmdaten',
    'OK: Erinnerung setzen', 'Programmdaten aktualisieren'].forEach((old) => {
    assert.ok(!all.includes(old), 'still there: ' + old);
  });
});
