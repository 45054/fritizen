// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Reachability walk (work package U9): drives the real store (js/state.js) with nothing but the
// six base keys ▲ ▼ ◄ ► OK Zurück, breadth first from the plain TV picture, and records the
// shortest key sequence that reaches each function of its list (the U9 audit's list).
// A function counts as reached when its effect is seen (an engine message, a state change), not
// when a key is bound to it. Used by test/reach.test.js and tools/tasten-doc.js.
//
//   const reach = require('./tools/reach.js');
//   const r = reach.run();        // { found: { id: { path, start } }, missing: [id], nodes }
//
// The key table rows (js/state.js KEYMAP) name a function id in `fn`; FUNCTIONS below has the
// probe and the German name of each id.
const createStore = require('../js/state.js');
const createMockEngine = require('../js/engine.mock.js');

const BASE = createStore.BASE_KEYS;
// The order in which the walk tries the keys: among paths of equal length the first found is
// kept: OK before the arrows (switches in menu and settings), ► before ◄ ("Beenden" sits right).
const ORDER = ['ok', 'back', 'right', 'left', 'up', 'down'];
const sel = createStore.selectors;
const scr = (s) => sel.screen(s);
const both = (c, o) => c.b.overlay === o && c.a.overlay === o;
const tuneTo = (c) => { const t = c.sent.filter((m) => m.type === 'tune'); return t.length ? t[t.length - 1].payload.channelId : null; };
const sent = (c, type) => c.sent.some((m) => m.type === type);
const sweepSent = (c) => { const m = c.sent.filter((x) => x.type === 'sweep'); return m.length ? m[m.length - 1].payload.action : null; };
const ttxBoth = (c) => both(c, 'ttx') && !!c.b.ttx && !!c.a.ttx;
const ttxEntry = (c) => ttxBoth(c) && !!c.b.ttx.entry && !!c.a.ttx.entry;
const ttxToc = (c) => ttxBoth(c) && !!c.b.ttx.toc && !!c.a.ttx.toc;
const closed = (c, o) => c.b.overlay === o && c.a.overlay === null && !tuneTo(c);

// Every function of the audit with its probe. `c` = { key, b: state before, a: state after,
// sent: engine messages of this press, exits, resets: calls of exitApp and of the
// reset during this press }.
const FUNCTIONS = [
  // plain TV picture
  { id: 'tv.zap', name: 'Sender wechseln', test: (c) => (scr(c.b) === 'tv' || scr(c.b) === 'error') && (c.key === 'up' || c.key === 'down') && !!tuneTo(c) },
  // (▼ after ▲ also lands on the previous channel; the function is the jump back with ◄)
  { id: 'tv.prev', name: 'Voriger Sender', test: (c) => scr(c.b) === 'tv' && c.key === 'left' && !!c.b.prev && tuneTo(c) === c.b.prev },
  { id: 'tv.info', name: 'Infobar zeigen', test: (c) => scr(c.b) === 'tv' && !c.b.osd && c.a.osd && !tuneTo(c) },
  { id: 'tv.details', name: 'Beschreibung der laufenden Sendung', test: (c) => c.b.overlay !== 'chan' && c.a.overlay === 'chan' && sel.programmes(c.a, c.a.cur, 1).length > 0 },
  { id: 'tv.hide', name: 'Infobar ausblenden', test: (c) => (c.b.osd || c.b.overlay === 'chan') && !c.a.osd && !c.a.overlay && !tuneTo(c) },
  { id: 'tv.browseinfo', name: 'Beim Durchblättern: Beschreibung der Sendung', test: (c) => !!c.b.browse && !c.b.osdExt && c.a.osdExt },
  { id: 'tv.browse', name: 'Nur durchblättern, OK schaltet um (Einstellung „Pfeiltasten“)', test: (c) => !!c.b.browse && c.key === 'ok' && tuneTo(c) === c.b.browse },
  { id: 'tv.number', name: 'Sender nach Nummer', test: (c) => c.b.overlay === 'pick' && !!tuneTo(c) && tuneTo(c) !== c.b.tuned },
  // menu
  { id: 'menu.open', name: 'Menü öffnen', test: (c) => c.b.overlay !== 'menu' && c.a.overlay === 'menu' },
  { id: 'menu.move', name: 'Menü: Eintrag wählen', test: (c) => both(c, 'menu') && c.a.menuRow !== c.b.menuRow },
  { id: 'menu.enter', name: 'Menü: Eintrag öffnen', test: (c) => c.b.overlay === 'menu' && c.key === 'ok' && c.a.overlay !== 'menu' && c.a.overlay !== null },
  { id: 'menu.close', name: 'Menü schließen', test: (c) => c.b.overlay === 'menu' && c.a.overlay === null && c.key === 'back' },
  // channel list
  { id: 'list.open', name: 'Senderliste öffnen', test: (c) => c.b.overlay !== 'list' && c.a.overlay === 'list' },
  { id: 'list.favs', name: 'Favoritenliste', test: (c) => c.a.overlay === 'list' && c.a.listTab === 'fav' },
  { id: 'list.move', name: 'Senderliste: Sender wählen', test: (c) => both(c, 'list') && c.a.listTab === c.b.listTab && c.a.listCur !== c.b.listCur },
  { id: 'list.tab', name: 'Senderliste: Liste wechseln', test: (c) => both(c, 'list') && c.a.listTab !== c.b.listTab },
  { id: 'list.tune', name: 'Senderliste: umschalten', test: (c) => c.b.overlay === 'list' && !!tuneTo(c) },
  { id: 'list.close', name: 'Senderliste schließen', test: (c) => closed(c, 'list') },
  { id: 'fav.toggle', name: 'Favorit an oder aus', test: (c) => c.a.favs !== c.b.favs },
  // favourites editor
  { id: 'favedit.open', name: 'Favoriten bearbeiten öffnen', test: (c) => c.b.overlay !== 'favedit' && c.a.overlay === 'favedit' },
  { id: 'favedit.move', name: 'Favoriten bearbeiten: Sender wählen', test: (c) => both(c, 'favedit') && c.a.listCur !== c.b.listCur },
  { id: 'favedit.close', name: 'Favoriten bearbeiten schließen', test: (c) => closed(c, 'favedit') },
  // guide
  { id: 'epg.open', name: 'Programmübersicht öffnen', test: (c) => c.b.overlay !== 'epg' && c.a.overlay === 'epg' },
  { id: 'epg.move', name: 'Programmübersicht: Sender wählen', test: (c) => both(c, 'epg') && c.a.epgTab === c.b.epgTab && c.a.epgCur !== c.b.epgCur },
  { id: 'epg.tab', name: 'Programmübersicht: Liste wechseln', test: (c) => both(c, 'epg') && c.a.epgTab !== c.b.epgTab },
  { id: 'epg.pane', name: 'Programmübersicht: zu den Sendungen', test: (c) => both(c, 'epg') && !c.b.epgPane && c.a.epgPane },
  { id: 'epg.prog', name: 'Programmübersicht: Sendung wählen', test: (c) => both(c, 'epg') && c.b.epgPane && c.a.epgPane && c.a.epgProg !== c.b.epgProg },
  { id: 'epg.back', name: 'Programmübersicht: zurück zu den Sendern', test: (c) => both(c, 'epg') && c.b.epgPane && !c.a.epgPane },
  { id: 'epg.tune', name: 'Programmübersicht: umschalten', test: (c) => c.b.overlay === 'epg' && !!tuneTo(c) },
  { id: 'epg.close', name: 'Programmübersicht schließen', test: (c) => closed(c, 'epg') },
  { id: 'epg.load', name: 'Programmdaten laden', test: (c) => sweepSent(c) === 'start' },
  { id: 'epg.loadstop', name: 'Programmdaten laden: abbrechen', test: (c) => !!c.b.sweep && c.key === 'back' && sweepSent(c) === 'stop' },
  // number picker
  { id: 'pick.digit', name: 'Sender nach Nummer: Ziffer ändern', test: (c) => both(c, 'pick') && c.a.pick.digits !== c.b.pick.digits },
  { id: 'pick.pos', name: 'Sender nach Nummer: Stelle wechseln', test: (c) => both(c, 'pick') && c.a.pick.pos !== c.b.pick.pos },
  { id: 'pick.close', name: 'Sender nach Nummer: abbrechen', test: (c) => closed(c, 'pick') },
  // channel menu
  { id: 'chan.open', name: 'Sendermenü öffnen', test: (c) => c.b.overlay !== 'chan' && c.a.overlay === 'chan' },
  { id: 'chan.move', name: 'Sendermenü: Zeile wählen', test: (c) => both(c, 'chan') && sel.chanIndex(c.a) !== sel.chanIndex(c.b) },
  { id: 'chan.audio', name: 'Audiospur wählen', test: (c) => sent(c, 'selectAudio') },
  { id: 'chan.subs', name: 'Untertitel wählen', test: (c) => sent(c, 'selectSubs') },
  { id: 'chan.format', name: 'Bildformat wählen', test: (c) => c.a.opts.format !== c.b.opts.format },
  { id: 'chan.close', name: 'Sendermenü schließen', test: (c) => closed(c, 'chan') },
  // teletext
  { id: 'ttx.open', name: 'Teletext öffnen', test: (c) => c.b.overlay !== 'ttx' && c.a.overlay === 'ttx' },
  { id: 'ttx.move', name: 'Teletext: Seitennummer oder Feld wählen', test: (c) => ttxBoth(c) && c.a.ttx.page === c.b.ttx.page && c.a.ttx.focus !== c.b.ttx.focus },
  { id: 'ttx.page', name: 'Teletext: Seite aus dem Text öffnen', test: (c) => ttxBoth(c) && c.key === 'ok' && !c.b.ttx.entry && !c.b.ttx.bar.focus && c.a.ttx.page !== c.b.ttx.page },
  { id: 'ttx.step', name: 'Teletext: vorige und nächste Seite', test: (c) => ttxBoth(c) && c.key === 'ok' && /^(prev|next)$/.test(c.b.ttx.bar.focus) && c.a.ttx.page !== c.b.ttx.page },
  { id: 'ttx.sub', name: 'Teletext: Unterseite wählen', test: (c) => ttxBoth(c) && c.a.ttx.bar.sub !== c.b.ttx.bar.sub && c.a.ttx.page === c.b.ttx.page },
  { id: 'ttx.index', name: 'Teletext: zum Index', test: (c) => ttxBoth(c) && c.key === 'ok' && c.b.ttx.bar.focus === 'index' && c.a.ttx.page === c.b.ttx.bar.index && c.a.ttx.page !== c.b.ttx.page },
  // on a channel with TOP tables
  { id: 'ttx.topic', name: 'Teletext: voriges und nächstes Thema', start: 'ttxtop', test: (c) => ttxBoth(c) && c.key === 'ok' && /^t(prev|next)$/.test(c.b.ttx.bar.focus) && c.a.ttx.page === c.b.ttx.bar.topics[c.b.ttx.bar.focus.slice(1)].no && c.a.ttx.page !== c.b.ttx.page },
  { id: 'ttx.toc', name: 'Teletext: Übersicht öffnen', start: 'ttxtop', test: (c) => ttxBoth(c) && !c.b.ttx.toc && !!c.a.ttx.toc },
  { id: 'ttx.tocmove', name: 'Teletext, Übersicht: Bereich oder Thema wählen', start: 'ttxtop', test: (c) => ttxToc(c) && (c.a.ttx.toc.block !== c.b.ttx.toc.block || (!!c.b.ttx.toc.group && !!c.a.ttx.toc.group && c.a.ttx.toc.group !== c.b.ttx.toc.group)) },
  { id: 'ttx.tocgroup', name: 'Teletext, Übersicht: zu den Themen', start: 'ttxtop', test: (c) => ttxToc(c) && !c.b.ttx.toc.group && !!c.a.ttx.toc.group },
  { id: 'ttx.tocblock', name: 'Teletext, Übersicht: zurück zu den Bereichen', start: 'ttxtop', test: (c) => ttxToc(c) && !!c.b.ttx.toc.group && !c.a.ttx.toc.group },
  { id: 'ttx.tocpage', name: 'Teletext, Übersicht: Seite zeigen', start: 'ttxtop', test: (c) => ttxBoth(c) && c.key === 'ok' && !!c.b.ttx.toc && !c.a.ttx.toc && c.a.ttx.page === (c.b.ttx.toc.group || c.b.ttx.toc.block) && c.a.ttx.page !== c.b.ttx.page },
  { id: 'ttx.tocclose', name: 'Teletext, Übersicht: zurück zur Seite', start: 'ttxtop', test: (c) => ttxBoth(c) && c.key === 'back' && !!c.b.ttx.toc && !c.a.ttx.toc },
  { id: 'ttx.close', name: 'Teletext schließen', test: (c) => closed(c, 'ttx') },
  { id: 'ttx.entry', name: 'Teletext: Seitennummer eingeben', test: (c) => ttxBoth(c) && !c.b.ttx.entry && !!c.a.ttx.entry },
  { id: 'ttx.digit', name: 'Teletext, Eingabe: Ziffer ändern', test: (c) => ttxEntry(c) && c.a.ttx.entry.digits !== c.b.ttx.entry.digits },
  { id: 'ttx.pos', name: 'Teletext, Eingabe: Stelle wechseln', test: (c) => ttxEntry(c) && c.a.ttx.entry.pos !== c.b.ttx.entry.pos },
  { id: 'ttx.number', name: 'Teletext, Eingabe: Seite zeigen', test: (c) => ttxBoth(c) && c.key === 'ok' && !!c.b.ttx.entry && !c.a.ttx.entry && c.a.ttx.page === c.b.ttx.entry.digits && c.a.ttx.page !== c.b.ttx.page },
  { id: 'ttx.cancel', name: 'Teletext, Eingabe: abbrechen', test: (c) => ttxBoth(c) && c.key === 'back' && !!c.b.ttx.entry && !c.a.ttx.entry },
  { id: 'ttx.retry', name: 'Teletext: nach einem Fehler erneut versuchen', start: 'ttxerror', test: (c) => ttxBoth(c) && c.b.ttx.status === 'error' && c.a.ttx.status !== 'error' && sent(c, 'teletext') },
  // settings
  { id: 'set.open', name: 'Einstellungen öffnen', test: (c) => c.b.overlay !== 'settings' && c.a.overlay === 'settings' },
  { id: 'set.move', name: 'Einstellungen: Zeile wählen', test: (c) => both(c, 'settings') && c.a.setRow !== c.b.setRow },
  { id: 'set.separate', name: 'Einstellung Senderliste', test: (c) => c.a.set.separate !== c.b.set.separate },
  { id: 'set.netOrder', name: 'Einstellung Reihenfolge', test: (c) => c.a.set.netOrder !== c.b.set.netOrder },
  { id: 'set.radio', name: 'Einstellung Radiosender', test: (c) => c.a.set.radio !== c.b.set.radio },
  { id: 'set.logos', name: 'Einstellung Senderlogos', test: (c) => c.a.set.logos !== c.b.set.logos },
  { id: 'set.arrowZap', name: 'Einstellung Pfeiltasten', test: (c) => c.a.set.arrowZap !== c.b.set.arrowZap },
  { id: 'set.buffer', name: 'Einstellung Puffer', test: (c) => c.a.set.buffer !== c.b.set.buffer },
  { id: 'set.readDvb', name: 'Einstellung „Mitlesen“: Teletext oder DVB', test: (c) => c.a.set.readDvb !== c.b.set.readDvb },
  { id: 'set.close', name: 'Einstellungen schließen', test: (c) => closed(c, 'settings') },
  // address entry (from its settings row)
  { id: 'addr.digit', name: 'FRITZ!Box-Adresse: Ziffer ändern', test: (c) => both(c, 'addr') && c.a.addr.digits !== c.b.addr.digits },
  { id: 'addr.pos', name: 'FRITZ!Box-Adresse: Stelle wechseln', test: (c) => both(c, 'addr') && c.a.addr.pos !== c.b.addr.pos },
  { id: 'set.addr', name: 'FRITZ!Box-Adresse übernehmen', test: (c) => c.b.overlay === 'addr' && c.key === 'ok' && c.a.overlay === 'settings' && sent(c, 'init') },
  { id: 'addr.close', name: 'FRITZ!Box-Adresse: abbrechen', test: (c) => c.b.overlay === 'addr' && c.key === 'back' && c.a.overlay === 'settings' && !sent(c, 'init') },
  { id: 'diag.toggle', name: 'Technische Infos an oder aus', test: (c) => c.a.set.diag !== c.b.set.diag },
  // the reset (from its settings row); the walk ends there, as with the end of the app
  { id: 'reset.ask', name: 'Zurücksetzen: Frage öffnen', test: (c) => c.b.overlay === 'settings' && c.a.overlay === 'reset' },
  { id: 'reset.choose', name: 'Zurücksetzen: Abbrechen oder Zurücksetzen wählen', test: (c) => both(c, 'reset') && c.a.resetSel !== c.b.resetSel },
  { id: 'reset.cancel', name: 'Zurücksetzen: abbrechen', test: (c) => c.b.overlay === 'reset' && c.a.overlay === 'settings' && !c.resets },
  { id: 'reset.run', name: 'Auf den Auslieferungszustand zurücksetzen', test: (c) => c.b.overlay === 'reset' && c.key === 'ok' && c.resets > 0 },
  // the page "Über Fritizen" (from its settings row)
  { id: 'about.open', name: 'Über Fritizen öffnen', test: (c) => c.b.overlay === 'settings' && c.a.overlay === 'about' },
  { id: 'about.close', name: 'Über Fritizen schließen', test: (c) => c.b.overlay === 'about' && c.a.overlay === 'settings' },
  // "Mitlesen", the subtitles as a running text
  { id: 'read.open', name: '„Mitlesen“ öffnen', test: (c) => !c.b.read && scr(c.a) === 'read' },
  { id: 'read.move', name: '„Mitlesen“: zurücklesen', test: (c) => scr(c.b) === 'read' && scr(c.a) === 'read' && c.a.read.back !== 0 && c.a.read.back !== c.b.read.back },
  { id: 'read.now', name: '„Mitlesen“: vom Zurücklesen zu jetzt', test: (c) => scr(c.b) === 'read' && c.key === 'ok' && c.b.read.back !== 0 && c.a.read.back === 0 },
  { id: 'read.size', name: '„Mitlesen“: Schriftgröße', test: (c) => scr(c.b) === 'read' && c.a.set.readSize !== c.b.set.readSize },
  { id: 'read.ahead', name: '„Mitlesen“: Vorschau an oder aus', test: (c) => scr(c.b) === 'read' && c.a.set.readAhead !== c.b.set.readAhead },
  { id: 'read.close', name: '„Mitlesen“ schließen', test: (c) => !!c.b.read && !c.a.read && !tuneTo(c) },
  // key help
  { id: 'help.open', name: 'Tastenhilfe öffnen', test: (c) => c.b.overlay !== 'help' && c.a.overlay === 'help' },
  { id: 'help.page', name: 'Tastenhilfe: Seite wechseln', test: (c) => both(c, 'help') && c.a.helpPage !== c.b.helpPage },
  { id: 'help.close', name: 'Tastenhilfe schließen', test: (c) => closed(c, 'help') },
  // exit
  { id: 'exit.ask', name: 'Frage „Fritizen beenden?“', test: (c) => c.b.overlay !== 'exit' && c.a.overlay === 'exit' },
  { id: 'exit.choose', name: 'Frage: Abbrechen oder Beenden wählen', test: (c) => both(c, 'exit') && c.a.exitSel !== c.b.exitSel },
  { id: 'exit.cancel', name: 'Beenden abbrechen', test: (c) => closed(c, 'exit') && c.exits === 0 },
  { id: 'exit.quit', name: 'Fritizen beenden', test: (c) => c.exits > 0 },
  // error box (walks that start with the box shown, see STARTS)
  { id: 'error.retry', name: 'Meldung: erneut versuchen', start: 'busy', test: (c) => scr(c.b) === 'error' && c.key === 'ok' && !!tuneTo(c) },
  { id: 'error.choose', name: 'Meldung: Knopf wählen', start: 'busy', test: (c) => scr(c.b) === 'error' && scr(c.a) === 'error' && c.a.errSel !== c.b.errSel },
  { id: 'error.quit', name: 'Meldung: App beenden', start: 'busy', test: (c) => scr(c.b) === 'error' && c.exits > 0 },
  { id: 'error.boxsettings', name: 'Meldung: Einstellungen', start: 'nobox', test: (c) => scr(c.b) === 'error' && c.a.overlay === 'settings' },
  { id: 'error.settings', name: 'Meldung: Einstellungen öffnen', start: 'nolist', test: (c) => scr(c.b) === 'error' && c.a.overlay === 'settings' },
  { id: 'error.close', name: 'Meldung schließen', start: 'enc', test: (c) => scr(c.b) === 'error' && c.key === 'back' && !c.a.error }
];

// A step the walk does not take: OK in the empty favourites list opens the favourites editor,
// but only until the first star is set. A way that the first use ends is not one the overview
// should name, so the editor and what follows from it are proved from the menu.
const oneTime = (c) => c.b.overlay === 'list' && c.a.overlay === 'favedit';

// Where a walk starts: the plain TV picture, one of four error boxes over it, the teletext
// screen of a channel with TOP tables, or one whose reading failed.
const STARTS = {
  tv: { title: 'Fernsehbild', inject: null },
  busy: { title: 'Meldung „Alle Empfänger der FRITZ!Box belegt“', inject: (env) => env.engine.emit('error', { code: 'TUNERS_BUSY', channelId: env.store.getState().tuned, detail: '' }) },
  nobox: { title: 'Meldung „FRITZ!Box nicht erreichbar“', inject: (env) => env.engine.emit('error', { code: 'BOX_UNREACHABLE', channelId: env.store.getState().tuned, detail: '' }) },
  nolist: { title: 'Meldung „Keine Senderliste“', inject: (env) => env.engine.emit('error', { code: 'NO_CHANNEL_LIST', channelId: null, detail: '' }) },
  enc: { title: 'Meldung „Sender verschlüsselt“', inject: (env) => env.engine.emit('error', { code: 'SCRAMBLED', channelId: env.store.getState().tuned, detail: '' }) },
  ttxtop: { title: 'Teletext, Sender mit Übersicht', inject: (env) => { env.text.top = true; ['right', 'right', 'ok'].forEach((k) => env.store.press(k)); } },
  ttxerror: { title: 'Teletext „nicht lesbar“', inject: (env) => { ['right', 'right', 'ok'].forEach((k) => env.store.press(k)); env.text.state = 'error'; env.engine.emit('teletext', { channelId: env.store.getState().tuned, state: 'error', pages: 0, clock: '', detail: '' }); } }
};

// ---- a small world: 4 TV channels with programme data, 1 radio channel --------------------
const T0 = new Date(2026, 11, 19, 20, 14, 0).getTime();
function ch(id, num, name, kind) { return { id, num, name, short: name.slice(0, 6), kind, mux: 'm' + (num % 2), enc: false, logo: [] }; }
const CHANNELS = [ch('a1', 1, 'Eins HD', 'hd'), ch('a2', 2, 'Zwei HD', 'hd'), ch('a3', 3, 'Drei HD', 'hd'), ch('a4', 4, 'Vier', 'sd'), ch('r1', 201, 'Radio Eins', 'radio')];
const LISTS = { all: ['a1', 'a2', 'a3', 'a4'], hd: [], sd: [], radio: ['r1'] };
function programmes() {
  return [0, 1, 2].map((i) => ({ start: T0 - 600000 + i * 3600000, end: T0 + 3000000 + i * 3600000, title: 'Sendung ' + (i + 1), desc: 'Beschreibung' }));
}

// The teletext pages of the walk: the mock engine's sample pages, all received (its timers are
// run by hand). The viewer only reads them, so one store serves every step of the walk.
// top: those of a sample channel with TOP tables.
const stores = {};
function teletextStore(top) {
  const name = top ? 'ZDF HD' : 'Das Erste HD';
  if (stores[name]) return stores[name];
  let due = [], t = T0;
  const mock = createMockEngine({ now: () => t, random: () => 0.5, setTimeout: (fn, ms) => { const h = { fn, at: t + ms }; due.push(h); return h; }, clearTimeout: (h) => { due = due.filter((x) => x !== h); } });
  let first = null;
  mock.on('channels', (m) => { first = m.channels.find((c) => c.name === name).id; });
  const run = (ms) => {
    for (const end = t + ms; ;) {
      const next = due.filter((h) => h.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) { t = end; return; }
      due.splice(due.indexOf(next), 1);
      t = next.at;
      next.fn();
    }
  };
  mock.send('init', { box: '', profile: 'fast' });
  mock.send('loadChannels', { separate: false, radio: false });
  run(1000);
  mock.send('tune', { channelId: first });
  run(3000);
  mock.send('teletext', { on: true });
  run(6000);
  const pages = stores[name] = mock.teletext().store;
  if (!pages || !pages.pages['170'] || pages.pages['170'].nsubs !== 3 || pages.top.on !== !!top) throw new Error('reach: the mock engine gave no teletext pages');
  return pages;
}

function subtitleCells(text) {
  const A = require('../js/teletext/ttx.js').A, c = { chr: new Uint32Array(1000).fill(0x20), att: new Uint32Array(1000).fill(A.CLEAR) };
  for (let i = 0; i < text.length; i++) { c.chr[800 + i] = text.charCodeAt(i); c.att[800 + i] = 7; }
  return c;
}

function boot(startName) {
  let t = T0;
  const queue = [];
  const handlers = {};
  const log = [];
  const text = { on: false, state: 'off', top: false };
  const engine = {
    send(type, payload) {
      log.push({ type, payload }); queue.push({ type, payload });
      if (type === 'teletext') { text.on = payload.on; text.state = payload.on ? 'on' : 'off'; }
    },
    on(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    teletext() { return { channelId: text.on ? 'x' : null, state: text.state, store: text.on ? teletextStore(text.top) : null }; },
    off(type, fn) { handlers[type] = (handlers[type] || []).filter((f) => f !== fn); },
    emit(type, payload) { (handlers[type] || []).slice().forEach((f) => f(payload)); }
  };
  // the engine answers after the store's action, as a real engine does
  function flush() {
    while (queue.length) {
      const m = queue.shift();
      if (m.type === 'tune') {
        const id = m.payload.channelId;
        engine.emit('state', { phase: 'playing', channelId: id });
        engine.emit('tracks', { channelId: id, audio: [{ label: 'Deutsch', codec: 'mp2' }, { label: 'Englisch', codec: 'mp2' }], subs: [{ kind: 'teletext', label: 'Deutsch · Teletext 150', page: '150' }], teletext: true, scrambled: false });
      }
      // four subtitles, each over the one before
      if (m.type === 'selectSubs' && m.payload.index !== null) {
        for (let n = 1; n <= 4; n++) engine.emit('subtitle', { channelId: store.getState().tuned, page: '150', cells: subtitleCells('Untertitel ' + n), n });
      }
      // a sweep that stays at its first multiplex (the walk's timers never fire)
      if (m.type === 'sweep' && m.payload.action === 'start') {
        engine.emit('state', { phase: 'paused', channelId: store.getState().tuned });
        engine.emit('sweepProgress', { index: 0, total: 3, mux: 'm1', reason: 'missing', done: false });
      }
      if (m.type === 'sweep' && m.payload.action === 'stop') engine.emit('state', { phase: 'playing', channelId: store.getState().tuned });
    }
  }
  const counts = { exits: 0, resets: 0 };
  // Timers set while booting run once at its end (the infobar of the first channel goes away);
  // later timers never fire: every key comes before an infobar or a toast times out.
  let timers = [];
  const store = createStore({
    engine,
    now: () => t,
    setTimeout: (fn) => { if (timers) timers.push(fn); return 0; },
    clearTimeout: () => {},
    exitApp: () => { counts.exits++; },
    reset: () => { counts.resets++; return new Promise(() => {}); }
  });
  store.start();
  engine.emit('channels', { channels: CHANNELS, lists: LISTS });
  CHANNELS.filter((c) => c.kind !== 'radio').forEach((c) => engine.emit('epg', { channelId: c.id, status: 'full', events: programmes() }));
  flush();
  const due = timers;
  timers = null;
  t += 20000;
  due.forEach((fn) => fn());
  const env = { store, engine, log, counts, flush, text };
  const inject = STARTS[startName || 'tv'].inject;
  if (inject) { inject(env); flush(); }
  env.press = (key) => { t += 1000; store.press(key); store.keyUp(key); flush(); };
  return env;
}

// What makes two states different for the walk (coarse on purpose: only what changes what a
// base key does next).
function signature(s) {
  const sc = scr(s);
  const parts = [sc, s.set.arrowZap, s.set.radio, s.set.logos, s.set.separate, s.set.netOrder, s.tuned === 'a1', !!s.prev, s.exited, !!s.sweep];
  if (sc === 'tv' || sc === 'error') parts.push(s.osd, s.osdExt, !!s.browse, s.error ? s.error.code : '', s.error ? s.errSel : 0);
  else if (sc === 'menu') parts.push(s.menuRow, s.set.diag);
  else if (sc === 'list') parts.push(s.listTab, s.listCur);
  else if (sc === 'favedit') parts.push(s.listCur);
  else if (sc === 'epg') parts.push(s.epgTab, s.epgCur);
  else if (sc === 'epgprog') parts.push(s.epgTab, s.epgCur, s.epgProg);
  else if (sc === 'pick') parts.push(s.pick.digits, s.pick.pos);
  else if (sc === 'chan') parts.push(sel.chanIndex(s), s.opts.audio, s.opts.subs, s.opts.format, !!s.favs[s.cur], !!s.read);
  else if (sc === 'read') parts.push(s.osd, s.read.back, s.set.readSize, s.set.readAhead);
  // every place of the first page, on the others the bar alone
  else if (sc === 'ttx') parts.push(s.ttx.page, s.ttx.page === '100' ? s.ttx.focus : s.ttx.bar.focus, s.ttx.bar.sub, s.ttx.status);
  else if (sc === 'ttxtoc') parts.push(s.ttx.page, s.ttx.toc.block, s.ttx.toc.group);
  else if (sc === 'ttxnum') parts.push(s.ttx.entry.pos, s.ttx.entry.digits.charAt(0));
  else if (sc === 'settings') parts.push(s.setRow, s.set.buffer, s.set.readDvb, s.set.diag);
  // coarse: the walk needs one digit step and one position step, not every address
  else if (sc === 'addr') parts.push(s.addr.pos > 0, s.addr.digits.charAt(0));
  else if (sc === 'help') parts.push(s.helpPage);
  else if (sc === 'exit') parts.push(s.exitSel);
  else if (sc === 'reset') parts.push(s.resetSel);
  return JSON.stringify(parts);
}

// Breadth-first walk with the base keys from one start; `want` = function ids to look for.
function walk(startName, want, maxDepth) {
  const found = {};
  const seen = new Set();
  const env0 = boot(startName);
  seen.add(signature(env0.store.getState()));
  let frontier = [[]];
  let nodes = 0;
  const left = () => want.filter((f) => !found[f.id]);
  for (let depth = 0; depth < maxDepth && frontier.length && left().length; depth++) {
    const next = [];
    for (const path of frontier) {
      for (const key of ORDER) {
        const env = boot(startName);
        path.forEach(env.press);
        const b = env.store.getState();
        const n0 = env.log.length, e0 = env.counts.exits, r0 = env.counts.resets;
        env.press(key);
        nodes++;
        const c = { key, b, a: env.store.getState(), sent: env.log.slice(n0), exits: env.counts.exits - e0, resets: env.counts.resets - r0 };
        if (oneTime(c)) continue;
        const p = path.concat(key);
        for (const f of want) if (!found[f.id] && f.test(c)) found[f.id] = { path: p, start: startName };
        if (c.exits || c.resets) continue;         // the app has ended or starts anew: nothing follows
        const g = signature(c.a);
        if (!seen.has(g)) { seen.add(g); next.push(p); }
      }
    }
    frontier = next;
  }
  return { found, nodes };
}

// All walks. opts.functions: the list to prove (default FUNCTIONS); opts.maxDepth (default 16).
function run(opts) {
  opts = opts || {};
  const fns = opts.functions || FUNCTIONS;
  const maxDepth = opts.maxDepth || 16;
  const found = {};
  let nodes = 0;
  Object.keys(STARTS).forEach((name) => {
    const want = fns.filter((f) => (f.start || 'tv') === name);
    if (!want.length) return;
    const r = walk(name, want, maxDepth);
    Object.assign(found, r.found);
    nodes += r.nodes;
  });
  return { found, missing: fns.filter((f) => !found[f.id]).map((f) => f.id), nodes };
}

// "Zurück, 3× ▼, OK"
function pathText(path) {
  const out = [];
  for (let i = 0; i < path.length;) {
    let j = i;
    while (j < path.length && path[j] === path[i]) j++;
    const label = createStore.KEYS[path[i]].label;
    out.push(j - i > 1 ? (j - i) + '× ' + label : label);
    i = j;
  }
  return out.join(', ');
}

if (ORDER.slice().sort().join() !== BASE.slice().sort().join()) throw new Error('reach: ORDER must be the base keys');

module.exports = { FUNCTIONS, STARTS, ORDER, run, walk, boot, signature, pathText };
