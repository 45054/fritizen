// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen interface logic: application state, key router, timers. No DOM access.
// Port of the `Component` of the design mockup the interface started from; everything the
// mockup simulated is delegated to the injected engine (docs/engine-interface.md).
// API and state shape: docs/ui-store.md.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  // What is stored and how a changed channel list is matched: js/store.js. In a page it is a
  // script before this one; in Node it is required.
  var P = FTV.store || (typeof module !== 'undefined' && module.exports && typeof require === 'function' ? require('./store.js') : null);
  if (!P) throw new Error('js/store.js must be loaded before js/state.js');
  // The viewer of the teletext screen (js/teletext/ttx.js), a later script of the page: looked
  // up when the screen opens.
  function ttxLib() {
    return FTV.ttx || (typeof module !== 'undefined' && module.exports && typeof require === 'function' ? require('./teletext/ttx.js') : null);
  }

  function readLib() {
    return FTV.readalong || (typeof module !== 'undefined' && module.exports && typeof require === 'function' ? require('./readalong.js') : null);
  }

  // ---- timings (ms), identical to the mockup -------------------------------------------
  var T = {
    OSD: 4000, OSD_BROWSE: 6000, OSD_EXT: 8000,
    DIGITS: 1500, DIGITS_FULL: 400,
    TOAST: 2600, LIST_DIGITS: 1200,
    ZAP_WINDOW: 350, ZAP_DEFER: 300,
    TTX_LIGHT: 650, TTX_DARK: 350,   // flashing letters of a teletext page: shown, not shown
    READ_BACK: 15000,                // "Mitlesen": after this long without a key it is at now again
    EXIT_WAIT: 3000,  // not in the mockup: exited screen when deps.exitApp did not end the app
    RELOAD_WAIT: 5000 // the reset is done, but the page was not loaded again
  };
  // "Neu versuchen" in an error message: the seconds until the store tries again by itself, for
  // the first, second, ... attempt in a row; the last value repeats without end. Every value
  // must stay above the box's 2 s between two channel changes (docs/fritzbox.md).
  var RETRY_STEPS = [10, 20, 40, 60];
  var LIST_PAGE = 11;
  var DEFAULT_BOX = '192.168.178.1';   // the FRITZ!Box factory address; `set.box` '' means this one
  var TTX_START = '100';   // the teletext page the screen opens with
  var READ_PLACE = [56, 150, 1096, 616];   // where the picture is beside "Mitlesen", 16:9
  var READ_SIZES = 4;                      // sizes of its letters (js/ui/readalong.js)
  var READ_KEEP = 80;                      // subtitles that can be read back
  var READ_BYTES = 8 * 1024 * 1024;        // and the pixels of pictures among them
  var GUIDE_PAGE = 11;
  var GUIDE_PROGS = 8;   // programmes of a channel the guide shows
  var LOSS_TOAST_THRESHOLD = 20;   // rtpLoss at which the "packet loss" hint is shown once per tune
  // Overlays an engine error closes so that its box shows (settings and the exit dialog stay).
  var CLOSED_BY_ERROR = { list: true, favedit: true, epg: true, chan: true, ttx: true, menu: true, pick: true, help: true, about: true };

  // `zap` before the first frame of a tune (diagnostics show "–")
  function noZap() { return { ms: 0, same: false, method: '–' }; }

  var K_SETTINGS = P.KEYS.settings;
  var K_FAVS = P.KEYS.favs;
  var K_LAST = P.KEYS.last;
  var K_TAB = P.KEYS.tab;

  // `diag`: the technical information page (js/ui/diag.js), off until the user asks for it.
  // `netOrder`: the channel lists by the cable operator's channel numbers, not as the box has them.
  // `buffer`: index into BUFFER_MS.
  // `logos`: channel logos in the tiles, loaded from the internet (js/logos.js, docs/logos.md):
  // 0 = none, no request leaves the home network; 1 = the box maker's; 2 = the picons collection.
  // `readDvb`: "Mitlesen" takes DVB subtitles before teletext when it chooses.
  // `readAhead`, `readSize`: "Mitlesen" shows the next subtitle early; the size of its letters. Set
  // there with OK and ◄ ►, not in the settings.
  var DEFAULT_SET = {
    box: '', separate: false, netOrder: false, radio: true, logos: 0, arrowZap: true, buffer: 0, diag: false,
    readDvb: false, readAhead: true, readSize: 1
  };
  var BUFFER_MS = [1000, 2000, 3000];
  // Which stored value is accepted for each setting; anything else leaves the default.
  var SETTINGS_SCHEMA = {
    box: { type: 'string', max: 200 }, separate: { type: 'boolean' }, netOrder: { type: 'boolean' }, radio: { type: 'boolean' },
    logos: { type: 'choice', values: [0, 1, 2] }, arrowZap: { type: 'boolean' },
    buffer: { type: 'choice', values: [0, 1, 2] },
    diag: { type: 'boolean' },
    readDvb: { type: 'boolean' }, readAhead: { type: 'boolean' }, readSize: { type: 'choice', values: [0, 1, 2, 3] }
  };
  var TAB_IDS = ['all', 'hd', 'sd', 'fav', 'radio'];
  // errors of a channel that do not pass by themselves
  var PERMANENT_ERRORS = { SCRAMBLED: true, UNSUPPORTED_FORMAT: true };
  // errors about the channel list when they name no channel
  var LIST_ERRORS = { NO_CHANNEL_LIST: true, DVBC_UNAVAILABLE: true, BOX_UNREACHABLE: true };
  var APP_VERSION = 'Fritizen 1.4.0';

  // ---- pure helpers ----------------------------------------------------------------------
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function fmtTime(t) { var d = new Date(t); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }

  var TAB_LABELS = { all: 'Alle Sender', hd: 'HD', sd: 'SD', fav: 'Favoriten', radio: 'Radio' };
  var TAB_SOURCES = { all: 'tv.m3u', hd: 'tvhd.m3u', sd: 'tvsd.m3u', fav: 'lokal gespeichert', radio: 'radio.m3u' };

  // ---- key table ---------------------------------------------------------------------------
  // One source for the key router below, the key help page (js/ui/help.js) and the German key
  // overview docs/tasten.md (generated by tools/tasten-doc.js). The store's key names come from
  // js/keys.js. test/reach.test.js walks the store with BASE_KEYS only and proves that the
  // function (`fn`) of every row below is reached that way (ids and probes: tools/reach.js).
  //
  // Where a key is (`where`):
  //   base    the six keys every function must be reachable with: ▲ ▼ ◄ ► OK Zurück
  //   remote  further keys of the user's Samsung Smart Remote (Frame 2023): the CH rocker, and the
  //           rocker pressed in the middle, which sends Guide (both reported by the user)
  //   pad     keys of the TV's on-screen pad behind the remote's 123 key: digits, colours, INFO
  //           (measured with the key test, build/tv/u9/results/keytest*.json; a pad key comes
  //           with keyup 1-3 ms after keydown, so it can never be held)
  //   other   keys of other Samsung remotes and of the desktop keyboard (a held INFO needs a
  //           real INFO key)
  // Rows with `act: null` document what a key does without reaching the router (a held INFO is
  // turned into `diag` by js/keys.js; a held Back ends the app through the TV itself).
  var BASE_KEYS = ['up', 'down', 'left', 'right', 'ok', 'back'];
  var DIGIT_KEYS = ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8', 'd9'];
  var KEYS = {
    up: { label: '▲', where: 'base' }, down: { label: '▼', where: 'base' },
    left: { label: '◄', where: 'base' }, right: { label: '►', where: 'base' },
    ok: { label: 'OK', where: 'base' }, back: { label: 'Zurück', where: 'base' },
    chup: { label: 'CH ▲', where: 'remote' }, chdown: { label: 'CH ▼', where: 'remote' },
    guide: { label: 'CH drücken', where: 'remote' },
    backhold: { label: 'Zurück lange', where: 'remote' },
    info: { label: 'INFO', where: 'pad' }, infohold: { label: 'INFO lange', where: 'other' },
    red: { label: 'Rot', where: 'pad' }, green: { label: 'Grün', where: 'pad' },
    yellow: { label: 'Gelb', where: 'pad' }, blue: { label: 'Blau', where: 'pad' },
    list: { label: 'CH LIST', where: 'other' }, prech: { label: 'PRE-CH', where: 'other' },
    diag: { label: 'TTX', where: 'other' }, exit: { label: 'EXIT', where: 'other' }
  };
  DIGIT_KEYS.forEach(function (k) { KEYS[k] = { label: k.charAt(1), where: 'pad' }; });

  // Screens in the order of the help pages and the overview. `help: false`: no page of its own
  // in the key help (its keys are in its footer, or it is the "everywhere" list).
  var SCREENS = [
    { id: 'tv', title: 'Fernsehbild' },
    { id: 'menu', title: 'Menü' },
    { id: 'list', title: 'Senderliste' },
    { id: 'favedit', title: 'Favoriten bearbeiten' },
    { id: 'epg', title: 'Programmübersicht' },
    { id: 'epgprog', title: 'Programmübersicht: Sendungen' },
    { id: 'pick', title: 'Sender nach Nummer' },
    { id: 'chan', title: 'Sendermenü' },
    { id: 'read', title: 'Mitlesen' },
    { id: 'ttx', title: 'Teletext' },
    { id: 'ttxtoc', title: 'Teletext: Übersicht' },
    { id: 'ttxnum', title: 'Teletext: Seite eingeben' },
    { id: 'settings', title: 'Einstellungen' },
    { id: 'addr', title: 'FRITZ!Box-Adresse' },
    { id: 'error', title: 'Meldung' },
    { id: 'exit', title: 'Frage „Fritizen beenden?“' },
    { id: 'reset', title: 'Frage „Fritizen zurücksetzen?“' },
    { id: 'about', title: 'Über Fritizen', help: false },
    { id: 'help', title: 'Tastenhilfe', help: false },
    { id: 'all', title: 'Überall', help: false }
  ];

  var KEYMAP = {
    tv: [
      { keys: ['up', 'down'], act: 'tvArrow', fn: 'tv.zap', text: 'Sender wechseln (mit der Einstellung „Pfeiltasten ▲▼: Durchblättern“: nur ansehen, OK schaltet um)' },
      { keys: ['left'], act: 'lastChannel', fn: 'tv.prev', text: 'Voriger Sender' },
      { keys: ['right'], act: 'tvInfo', fn: 'tv.info', text: 'Infobar; noch einmal: Sendermenü mit der Beschreibung der Sendung (beim Durchblättern nur die Beschreibung)' },
      { keys: ['ok'], act: 'tvOk', fn: 'list.open', text: 'Senderliste (beim Durchblättern: umschalten)' },
      { keys: ['back'], act: 'tvBack', fn: 'menu.open', text: 'Hauptmenü (bricht eine Nummerneingabe, das Durchblättern oder das Laden der Programmdaten ab)' },
      { keys: ['chup', 'chdown'], act: 'tvChannel', fn: 'tv.zap', text: 'Sender wechseln' },
      { keys: ['guide'], act: 'openEpg', fn: 'epg.open', text: 'Programmübersicht' },
      { keys: ['backhold'], act: null, text: 'Beendet Fritizen sofort, ohne Rückfrage (das macht der Fernseher)' },
      { keys: DIGIT_KEYS, act: 'digit', fn: 'tv.number', text: 'Sender nach Nummer; OK oder kurz warten' },
      { keys: ['info'], act: 'tvInfo', fn: 'tv.info', text: 'Wie ►' },
      { keys: ['infohold'], act: null, fn: 'diag.toggle', text: 'Technische Infos an oder aus' },
      { keys: ['red'], act: 'openFavList', fn: 'list.favs', text: 'Favoritenliste' },
      { keys: ['green'], act: 'openAudio', fn: 'chan.open', text: 'Sendermenü: Audiospur' },
      { keys: ['yellow'], act: 'openSubs', fn: 'chan.open', text: 'Sendermenü: Untertitel' },
      { keys: ['blue'], act: 'openSettings', fn: 'set.open', text: 'Einstellungen' },
      { keys: ['list'], act: 'openList', fn: 'list.open', text: 'Senderliste' },
      { keys: ['prech'], act: 'lastChannel', fn: 'tv.prev', text: 'Voriger Sender' },
      { keys: ['diag'], act: 'toggleDiag', fn: 'diag.toggle', text: 'Technische Infos an oder aus' }
    ],
    menu: [
      { keys: ['up', 'down'], act: 'menuMove', fn: 'menu.move', text: 'Eintrag wählen (oben geht es unten weiter)' },
      { keys: ['ok'], act: 'menuOk', fn: 'menu.enter', text: 'Eintrag öffnen; bei Technische Infos: umschalten; bei „Programmdaten laden“: das Laden beginnt' },
      { keys: ['left', 'right'], act: 'menuToggle', fn: 'diag.toggle', text: 'Technische Infos umschalten' },
      { keys: ['back'], act: 'close', fn: 'menu.close', text: 'Menü schließen' }
    ],
    list: [
      { keys: ['up', 'down'], act: 'listMove', fn: 'list.move', text: 'Sender wählen (gedrückt halten: schnell; vom ersten Sender geht es zum letzten)' },
      { keys: ['left', 'right'], act: 'listTab', fn: 'list.tab', text: 'Liste wechseln: Alle Sender, Favoriten, Radio' },
      { keys: ['ok'], act: 'listOk', fn: 'list.tune', text: 'Umschalten und Liste schließen (in der leeren Favoritenliste: Favoriten bearbeiten)' },
      { keys: ['back'], act: 'close', fn: 'list.close', text: 'Liste schließen' },
      { keys: ['chup', 'chdown'], act: 'listPage', fn: 'list.move', text: 'Seitenweise blättern (11 Sender)' },
      { keys: ['guide'], act: 'openEpg', fn: 'epg.open', text: 'Programmübersicht' },
      { keys: DIGIT_KEYS, act: 'listDigit', fn: 'list.move', text: 'Zum Sender mit dieser Nummer springen' },
      { keys: ['red'], act: 'listFav', fn: 'fav.toggle', text: 'Favorit an oder aus für den markierten Sender' },
      { keys: ['blue'], act: 'openSettings', fn: 'set.open', text: 'Einstellungen' },
      { keys: ['list'], act: 'close', fn: 'list.close', text: 'Liste schließen' }
    ],
    favedit: [
      { keys: ['up', 'down'], act: 'listMove', fn: 'favedit.move', text: 'Sender wählen (gedrückt halten: schnell; vom ersten Sender geht es zum letzten)' },
      { keys: ['ok'], act: 'listFav', fn: 'fav.toggle', text: 'Stern setzen oder entfernen' },
      { keys: ['back'], act: 'close', fn: 'favedit.close', text: 'Fertig: schließen' },
      { keys: ['chup', 'chdown'], act: 'listPage', fn: 'favedit.move', text: 'Seitenweise blättern (11 Sender)' },
      { keys: DIGIT_KEYS, act: 'listDigit', fn: 'favedit.move', text: 'Zum Sender mit dieser Nummer springen' },
      { keys: ['red'], act: 'listFav', fn: 'fav.toggle', text: 'Wie OK' }
    ],
    epg: [
      { keys: ['up', 'down'], act: 'epgMove', fn: 'epg.move', text: 'Sender wählen (gedrückt halten: schnell)' },
      { keys: ['left'], act: 'epgTab', fn: 'epg.tab', text: 'Liste wechseln: Alle Sender, Favoriten, Radio' },
      { keys: ['right'], act: 'epgPaneIn', fn: 'epg.pane', text: 'Zu den Sendungen des Senders' },
      { keys: ['ok'], act: 'epgOk', fn: 'epg.tune', text: 'Auf den Sender umschalten' },
      { keys: ['back'], act: 'close', fn: 'epg.close', text: 'Programmübersicht schließen' },
      { keys: ['chup', 'chdown'], act: 'epgPage', fn: 'epg.move', text: 'Seitenweise blättern (11 Sender)' },
      { keys: ['guide'], act: 'close', fn: 'epg.close', text: 'Programmübersicht schließen' },
      { keys: ['blue'], act: 'openSettings', fn: 'set.open', text: 'Einstellungen' }
    ],
    epgprog: [
      { keys: ['up', 'down'], act: 'epgProg', fn: 'epg.prog', text: 'Sendung wählen' },
      { keys: ['left', 'back'], act: 'epgPaneOut', fn: 'epg.back', text: 'Zurück zu den Sendern' },
      { keys: ['ok'], act: 'epgOk', fn: 'epg.tune', text: 'Auf den Sender umschalten' },
      { keys: ['guide'], act: 'close', fn: 'epg.close', text: 'Programmübersicht schließen' }
    ],
    pick: [
      { keys: ['up', 'down'], act: 'pickDigit', fn: 'pick.digit', text: 'Ziffer ändern' },
      { keys: ['left', 'right'], act: 'pickPos', fn: 'pick.pos', text: 'Stelle wechseln' },
      { keys: ['ok'], act: 'pickOk', fn: 'tv.number', text: 'Auf den Sender mit dieser Nummer umschalten' },
      { keys: ['back'], act: 'close', fn: 'pick.close', text: 'Abbrechen' },
      { keys: DIGIT_KEYS, act: 'pickType', fn: 'pick.digit', text: 'Ziffer eingeben' }
    ],
    // a key without a row here closes the menu and does what it does in the TV picture (press());
    // the rows with `act: null` say so
    chan: [
      { keys: ['up', 'down'], act: 'chanMove', fn: 'chan.move', text: 'Zeile wählen' },
      { keys: ['left', 'right'], act: 'chanChange', fn: 'chan.audio', text: 'Wert ändern: Untertitel, Audiospur, Bildformat, Favorit' },
      { keys: ['ok'], act: 'chanOk', fn: 'ttx.open', text: 'Teletext oder „Mitlesen“ öffnen; Favorit an oder aus; in den anderen Zeilen: schließen' },
      { keys: ['back'], act: 'close', fn: 'chan.close', text: 'Schließen' },
      { keys: ['chup', 'chdown'], act: null, fn: 'tv.zap', text: 'Schließen und Sender wechseln' },
      { keys: ['guide'], act: null, fn: 'epg.open', text: 'Programmübersicht' },
      { keys: DIGIT_KEYS, act: null, fn: 'tv.number', text: 'Schließen und Sender nach Nummer' },
      { keys: ['info'], act: 'close', fn: 'chan.close', text: 'Schließen' },
      { keys: ['red'], act: null, fn: 'list.favs', text: 'Favoritenliste' },
      { keys: ['green'], act: 'chanAudio', fn: 'chan.move', text: 'Zur Zeile Audiospur' },
      { keys: ['yellow'], act: 'chanSubs', fn: 'chan.move', text: 'Zur Zeile Untertitel' },
      { keys: ['blue'], act: null, fn: 'set.open', text: 'Einstellungen' }
    ],
    // the subtitles as a running text beside the picture; a key without a row here does what it
    // does in the TV picture, and the text stays open
    read: [
      { keys: ['up', 'down'], act: 'readMove', fn: 'read.move', text: 'Zurücklesen, wieder vor (nach 15 Sekunden ohne Taste läuft der Text wieder mit)' },
      { keys: ['left', 'right'], act: 'readSize', fn: 'read.size', text: 'Schrift kleiner, größer (solange die Infobar zu sehen ist: ► öffnet das Sendermenü)' },
      { keys: ['ok'], act: 'readOk', fn: 'read.ahead', text: 'Vorschau auf den nächsten Untertitel an oder aus; beim Zurücklesen: zu jetzt' },
      { keys: ['back'], act: 'readClose', fn: 'read.close', text: '„Mitlesen“ schließen' },
      { keys: ['chup', 'chdown'], act: null, fn: 'tv.zap', text: 'Sender wechseln, „Mitlesen“ bleibt offen' },
      { keys: ['guide'], act: null, fn: 'epg.open', text: 'Programmübersicht' },
      { keys: DIGIT_KEYS, act: null, fn: 'tv.number', text: 'Sender nach Nummer' },
      { keys: ['info'], act: null, fn: 'tv.info', text: 'Infobar; noch einmal: Sendermenü' }
    ],
    ttx: [
      { keys: ['up', 'down', 'left', 'right'], act: 'ttxKey', fn: 'ttx.move', text: 'Seitennummer auf der Seite wählen; darunter: vorige Seite, nächste Seite, Unterseite, Index, Seite eingeben; je nach Sender auch voriges und nächstes Thema und Übersicht statt Index' },
      { keys: ['ok'], act: 'ttxKey', fn: 'ttx.page', text: 'Zeigen, was markiert ist; „Index“: Inhaltsseite des Teletextes; „Übersicht“: Liste seiner Bereiche und Themen; „Seite“: Nummer eingeben; nach einem Fehler: neu versuchen' },
      { keys: ['back'], act: 'ttxKey', fn: 'ttx.close', text: 'Teletext schließen' },
      { keys: ['chup', 'chdown'], act: 'ttxKey', fn: 'ttx.step', text: 'Nächste und vorige Seite' },
      { keys: DIGIT_KEYS, act: 'ttxKey', fn: 'ttx.entry', text: 'Seitennummer eingeben (drei Ziffern)' },
      { keys: ['red', 'green', 'yellow', 'blue'], act: 'ttxKey', fn: 'ttx.page', text: 'Die Seite zum farbigen Wort in der untersten Zeile' }
    ],
    ttxtoc: [
      { keys: ['up', 'down'], act: 'ttxKey', fn: 'ttx.tocmove', text: 'Bereich oder Thema wählen' },
      { keys: ['right'], act: 'ttxKey', fn: 'ttx.tocgroup', text: 'Zu den Themen des Bereichs' },
      { keys: ['left'], act: 'ttxKey', fn: 'ttx.tocblock', text: 'Zurück zu den Bereichen' },
      { keys: ['ok'], act: 'ttxKey', fn: 'ttx.tocpage', text: 'Die Seite des Bereichs oder Themas zeigen' },
      { keys: ['back'], act: 'ttxKey', fn: 'ttx.tocclose', text: 'Zurück zur Seite' },
      { keys: DIGIT_KEYS, act: 'ttxKey', fn: 'ttx.entry', text: 'Seitennummer eingeben (drei Ziffern)' }
    ],
    ttxnum: [
      { keys: ['up', 'down'], act: 'ttxKey', fn: 'ttx.digit', text: 'Ziffer ändern' },
      { keys: ['left', 'right'], act: 'ttxKey', fn: 'ttx.pos', text: 'Stelle wechseln' },
      { keys: ['ok'], act: 'ttxKey', fn: 'ttx.number', text: 'Diese Seite zeigen' },
      { keys: ['back'], act: 'ttxKey', fn: 'ttx.cancel', text: 'Abbrechen' },
      { keys: DIGIT_KEYS, act: 'ttxKey', fn: 'ttx.digit', text: 'Ziffer eingeben; nach der dritten erscheint die Seite' }
    ],
    settings: [
      { keys: ['up', 'down'], act: 'setMove', fn: 'set.move', text: 'Zeile wählen' },
      { keys: ['left', 'right', 'ok'], act: 'setChange', fn: 'set.arrowZap', text: 'Wert ändern; bei der FRITZ!Box-Adresse: Eingabe öffnen; bei „Zurücksetzen“: Frage öffnen; bei „Über Fritizen“: Seite öffnen' },
      { keys: ['back'], act: 'close', fn: 'set.close', text: 'Schließen' },
      { keys: ['blue'], act: 'close', fn: 'set.close', text: 'Schließen' }
    ],
    addr: [
      { keys: ['up', 'down'], act: 'addrDigit', fn: 'addr.digit', text: 'Ziffer ändern' },
      { keys: ['left', 'right'], act: 'addrPos', fn: 'addr.pos', text: 'Stelle wechseln' },
      { keys: ['ok'], act: 'addrOk', fn: 'set.addr', text: 'Adresse übernehmen; die Senderliste wird neu geladen' },
      { keys: ['back'], act: 'addrBack', fn: 'addr.close', text: 'Abbrechen, zurück zu den Einstellungen' },
      { keys: DIGIT_KEYS, act: 'addrType', fn: 'addr.digit', text: 'Ziffer eingeben' }
    ],
    error: [
      { keys: ['left', 'right'], act: 'errorMove', fn: 'error.choose', text: 'Knopf wählen: Neu versuchen, Einstellungen, App beenden (hat die Meldung keine Auswahl: wie im Fernsehbild)' },
      { keys: ['ok'], act: 'errorOk', fn: 'error.retry', text: 'Gewählten Knopf ausführen (ohne Knopf: Meldung schließen)' },
      { keys: ['back'], act: 'errorClose', fn: 'error.close', text: 'Meldung schließen, es folgt kein neuer Versuch; alle anderen Tasten wirken wie im Fernsehbild' }
    ],
    exit: [
      { keys: ['left', 'right'], act: 'exitToggle', fn: 'exit.choose', text: 'Abbrechen oder Beenden wählen' },
      { keys: ['ok'], act: 'exitOk', fn: 'exit.quit', text: 'Auswahl bestätigen' },
      { keys: ['back'], act: 'close', fn: 'exit.cancel', text: 'Abbrechen' }
    ],
    reset: [
      { keys: ['left', 'right'], act: 'resetToggle', fn: 'reset.choose', text: 'Abbrechen oder Zurücksetzen wählen' },
      { keys: ['ok'], act: 'resetOk', fn: 'reset.run', text: 'Auswahl bestätigen' },
      { keys: ['back'], act: 'resetBack', fn: 'reset.cancel', text: 'Abbrechen, zurück zu den Einstellungen' }
    ],
    about: [
      { keys: ['ok', 'back'], act: 'aboutClose', fn: 'about.close', text: 'Zurück zu den Einstellungen' }
    ],
    help: [
      { keys: ['left', 'right', 'up', 'down'], act: 'helpPage', fn: 'help.page', text: 'Seite wechseln' },
      { keys: ['ok', 'back'], act: 'close', fn: 'help.close', text: 'Tastenhilfe schließen' }
    ],
    all: [
      { keys: ['exit'], act: 'openExit', fn: 'exit.ask', text: 'Frage „Fritizen beenden?“' }
    ]
  };

  // Router lookup: ROUTES[screen][key] = row (rows with an action only). A key twice in one
  // screen is a mistake in the table.
  var ROUTES = {};
  Object.keys(KEYMAP).forEach(function (scr) {
    var r = ROUTES[scr] = {};
    KEYMAP[scr].forEach(function (row) {
      if (!row.act) return;
      row.keys.forEach(function (k) {
        if (r[k]) throw new Error('key table: ' + scr + '/' + k + ' bound twice');
        r[k] = row;
      });
    });
  });

  // Label of a row's keys: "▲ ▼", "CH ▲ ▼", "0–9", "◄ ► / OK", "OK / Zurück".
  function keysLabel(keys) {
    if (keys.length === DIGIT_KEYS.length && keys[0] === 'd0') return '0–9';
    if (keys.length === 2 && keys[0] === 'chup' && keys[1] === 'chdown') return 'CH ▲ ▼';
    var out = [], arrows = [];
    keys.forEach(function (k) {
      if (k === 'up' || k === 'down' || k === 'left' || k === 'right') arrows.push(KEYS[k].label);
      else out.push(KEYS[k].label);
    });
    if (arrows.length) out.unshift(arrows.join(' '));
    return out.join(' / ');
  }
  function rowWhere(row) {
    var w = KEYS[row.keys[0]].where;
    for (var i = 1; i < row.keys.length; i++) {
      if (KEYS[row.keys[i]].where !== w) throw new Error('key table: mixed row ' + row.keys.join(','));
    }
    return w;
  }

  // The key overview per screen: [{ id, title, help, base: [row], extra: [row] }] with
  // row = { label, text, where, fn }. `wheres` limits the extra rows (default: all).
  function keyHelp(wheres) {
    return SCREENS.map(function (scr) {
      var base = [], extra = [];
      (KEYMAP[scr.id] || []).forEach(function (row) {
        var w = rowWhere(row);
        var r = { label: keysLabel(row.keys), text: row.text, where: w, fn: row.fn || null, keys: row.keys.slice() };
        if (w === 'base') base.push(r);
        else if (!wheres || wheres.indexOf(w) >= 0) extra.push(r);
      });
      return { id: scr.id, title: scr.title, help: scr.help !== false, base: base, extra: extra };
    });
  }
  // The pages of the in-app key help: base keys and the keys of the user's remote and pad.
  var HELP_PAGES = keyHelp(['remote', 'pad']).filter(function (p) { return p.help; });

  // ---- main menu: Back in the plain TV picture opens it -------------------------------------
  // `group`: the row starts a group (a hairline above it): the channels and their programmes,
  // the favourites and the app. What is about the channel that plays is in the channel menu (► ►).
  var MENU = [
    { key: 'epg', label: 'Programmübersicht' },
    { key: 'list', label: 'Senderliste' },
    { key: 'pick', label: 'Sender nach Nummer' },
    { key: 'sweep', label: 'Programmdaten laden' },
    { key: 'favlist', label: 'Favoriten', group: true },
    { key: 'favedit', label: 'Favoriten bearbeiten' },
    { key: 'settings', label: 'Einstellungen', group: true },
    { key: 'diag', label: 'Technische Infos' },
    { key: 'help', label: 'Tastenhilfe' },
    { key: 'exit', label: 'Beenden' }
  ];

  // Texts per engine error code (German, mockup tone). `buttons`: what the message offers, in
  // the order on the screen: 'retry' (with the countdown; only where a new attempt can help),
  // 'settings', 'exit'. None: OK closes the message.
  var HINT_CLOSE = '▲ ▼ oder ◄: anderer Sender · Zurück: Meldung schließen';
  var HINT_RETRY = '▲ ▼: anderer Sender · Zurück: schließen, ohne neuen Versuch';
  var HINT_RETRY_NO_LIST = 'Zurück: schließen, ohne neuen Versuch';     // no channel to go to
  var HINT_SETTINGS = 'OK: Einstellungen öffnen · Zurück: schließen';
  var ERRORS = {
    TUNERS_BUSY: {
      title: 'Alle Empfänger der FRITZ!Box belegt',
      text: 'Alle vier Empfänger der FRITZ!Box sind belegt. Die Box liefert höchstens vier Sender gleichzeitig ins Heimnetz. Sobald eine andere Wiedergabe endet, läuft der Sender.',
      hint: HINT_RETRY, buttons: ['retry', 'exit']
    },
    NO_CHANNEL_LIST: {
      title: 'Keine Senderliste',
      text: 'Die FRITZ!Box hat keine Senderliste geliefert, vermutlich antwortet stattdessen ihre Anmeldeseite. Adresse in den Einstellungen und Kabel-Einstellungen der Box prüfen.',
      hint: HINT_SETTINGS, buttons: ['settings']
    },
    DVBC_UNAVAILABLE: {
      title: 'Kabelempfang nicht verfügbar',
      text: 'Die FRITZ!Box liefert keine Senderliste. Der Kabelempfang ist auf der Box vermutlich nicht aktiviert oder nicht eingerichtet.',
      hint: HINT_SETTINGS, buttons: ['settings']
    },
    BOX_UNREACHABLE: {
      title: 'FRITZ!Box nicht erreichbar',
      text: 'Die Verbindung zur FRITZ!Box ist fehlgeschlagen oder hat zu lange gedauert. Nach einem Neustart braucht die Box einige Minuten. Sonst die Adresse prüfen und ob Fernseher und Box im selben Netz sind.',
      hint: HINT_RETRY, buttons: ['retry', 'settings', 'exit']
    },
    NETWORK_DOWN: {
      title: 'Keine Netzwerkverbindung',
      text: 'Der Fernseher ist nicht mit dem Netzwerk verbunden. Sobald die Verbindung zurück ist, schaltet Fritizen den letzten Sender automatisch wieder ein.',
      hint: 'Wird automatisch fortgesetzt …', buttons: []
    },
    UNKNOWN_CHANNEL: {
      title: 'Sender nicht gefunden',
      text: 'Dieser Sender steht nicht mehr in der Senderliste der FRITZ!Box. Die Liste wurde möglicherweise geändert.',
      hint: HINT_CLOSE, buttons: []
    },
    SCRAMBLED: {
      title: 'Sender verschlüsselt',
      text: 'Dieser Sender ist verschlüsselt und kann nicht wiedergegeben werden. Die FRITZ!Box gibt verschlüsselte Sender nur an Fernseher mit CI+-Modul weiter.',
      hint: HINT_CLOSE, buttons: []
    },
    NO_DATA: {
      title: 'Kein Empfang',
      text: 'Von der FRITZ!Box kommen keine Daten an. Oft ist nur das WLAN kurz gestört, dann hilft ein neuer Versuch. Bleibt es dabei, die Netzwerk- oder WLAN-Verbindung prüfen.',
      hint: HINT_RETRY, buttons: ['retry', 'exit']
    },
    UNSUPPORTED_FORMAT: {
      title: 'Format nicht unterstützt',
      text: 'Dieser Fernseher kann das Video- oder Audioformat des Senders nicht wiedergeben. Einzelheiten zeigt „Technische Infos“ im Menü.',
      hint: HINT_CLOSE, buttons: []
    }
  };

  // The box lists a service it has no name for as "Service" and a number (docs/fritzbox.md,
  // "Faults in the lists"). Such an entry stays in the list as the box gives it; when it
  // brings no data, the message says so instead of pointing at the network.
  var NO_PROGRAMME = {
    title: 'Kein Programm unter diesem Eintrag',
    text: 'Die FRITZ!Box führt diesen Eintrag ohne Sendernamen in ihrer Liste. Unter solchen Einträgen wird meist nichts gesendet; mit dem Netzwerk hat das nichts zu tun.',
    hint: HINT_CLOSE, buttons: []
  };
  function isNamelessEntry(name) { return /^Service [0-9]{1,5}$/.test(String(name || '')); }

  // `list`: the error is about the channel list (the engine names no channel), not about a tune.
  // `alone`: there is no channel list, so the hint names no other channel.
  function errorInfo(code, detail, nameless, list, alone) {
    var e = (code === 'NO_DATA' && nameless ? NO_PROGRAMME : null) ||
      (Object.prototype.hasOwnProperty.call(ERRORS, String(code)) ? ERRORS[code] : null) || {
      title: 'Unbekannter Fehler',
      text: 'Es ist ein unerwarteter Fehler aufgetreten.',
      hint: 'Zurück: Meldung schließen', buttons: []
    };
    return { code: code, title: e.title, text: e.text, hint: alone && e.hint === HINT_RETRY ? HINT_RETRY_NO_LIST : e.hint, buttons: e.buttons, list: !!list, detail: detail || '' };
  }

  function canRetry(e) { return !!e && e.buttons.indexOf('retry') >= 0; }

  // ---- selectors (pure functions of a state object) ---------------------------------------
  var sel = {};

  sel.tabs = function (set) {
    var t = set.separate ? ['hd', 'sd'] : ['all'];
    t.push('fav');
    if (set.radio) t.push('radio');
    return t;
  };
  sel.tabLabel = function (t) { return TAB_LABELS[t]; };
  sel.tabSource = function (t) { return TAB_SOURCES[t]; };

  function idsToChannels(state, ids) {
    var out = [];
    for (var i = 0; i < (ids || []).length; i++) {
      var c = state.channels[ids[i]];
      if (c) out.push(c);
    }
    return out;
  }

  // All channels reachable with the current tab set, deduplicated, in tab order (no favourites).
  sel.visible = function (state) {
    var tabs = sel.tabs(state.set), seen = {}, out = [];
    for (var i = 0; i < tabs.length; i++) {
      if (tabs[i] === 'fav') continue;
      var l = idsToChannels(state, state.lists[tabs[i]]);
      for (var j = 0; j < l.length; j++) {
        if (!seen[l[j].id]) { seen[l[j].id] = true; out.push(l[j]); }
      }
    }
    return out;
  };
  // `edit` is the list of the favourites editor: every channel once, radio included.
  sel.listFor = function (state, tab) {
    if (tab === 'edit') return sel.visible(state);
    if (tab === 'fav') return sel.visible(state).filter(function (c) { return !!state.favs[c.id]; });
    return idsToChannels(state, state.lists[tab]);
  };
  // The tab ▲ ▼ and the guide go through (what the screen names): `zapTab`, or the first tab
  // while that one holds fewer than two channels. A list of one channel is nothing to go
  // through; it must not lock the user in.
  sel.zapListTab = function (state) {
    return sel.listFor(state, state.zapTab).length > 1 ? state.zapTab : sel.tabs(state.set)[0];
  };
  sel.zapList = function (state) { return sel.listFor(state, sel.zapListTab(state)); };
  // The guide has a list of its own (`epgTab`), changed there like in the channel list.
  sel.epgList = function (state) { return sel.listFor(state, state.epgTab); };

  // Upcoming programmes of a channel (end > now), at most n. [] for scrambled channels.
  sel.programmes = function (state, channel, n) {
    var c = typeof channel === 'string' ? state.channels[channel] : channel;
    if (!c || c.enc) return [];
    var e = state.epg[c.id];
    if (!e || e.status === 'none' || !e.events) return [];
    var out = [];
    for (var i = 0; i < e.events.length && out.length < n; i++) {
      if (e.events[i].end > state.now) out.push(e.events[i]);
    }
    return out;
  };
  sel.epgStatus = function (state, channel) {
    var id = typeof channel === 'string' ? channel : (channel && channel.id);
    var e = id ? state.epg[id] : null;
    return e ? e.status : 'none';
  };

  // ---- channel menu (`chan`): what the channel shown offers
  var NO_TEXT_YET = ' · noch kein Text';
  // Phases in which the engine reads no teletext.
  var NO_TELETEXT_IN = { idle: true, paused: true, error: true, off: true };

  // One subtitle choice per teletext page and DVB stream. Those that have carried a subtitle since
  // the channel was tuned come first; the others say so, for one may stay empty for hours (and one
  // that is empty now may still get text: none is left out). The language alone (`langName`, the
  // engine's word for it) names a teletext page that is the only one with it. `opts`: the value of `opts.subs` for each (0 = off, i = tracks.subs[i - 1]).
  // `must`: without "Aus".
  function subChoices(tr, must) {
    var subs = (tr && tr.subs) || [], out = must ? { values: [], opts: [] } : { values: ['Aus'], opts: [0] };
    [false, true].forEach(function (empty) {
      subs.forEach(function (t, i) {
        if ((t.text === false) !== empty) return;
        var name = t.langName, one = t.kind !== 'dvb' && subs.filter(function (o) { return o.lang === t.lang; }).length === 1;
        out.values.push((name && one ? name : t.label || t.lang) + (empty ? NO_TEXT_YET : ''));
        out.opts.push(i + 1);
      });
    });
    return out;
  }
  // Rows of the channel menu, [{ key, label, values, at, opts }]: `at` the current index into
  // `values`, `opts` the option value of each (null: the index itself). `values` is null for the
  // row that opens something. A row the channel has no use for is left out.
  sel.chanRows = function (state) {
    var c = state.cur ? state.channels[state.cur] : null, rows = [];
    if (!c) return rows;
    var tr = state.tracks && state.tracks.channelId === c.id ? state.tracks : null;
    if (tr && tr.teletext && !NO_TELETEXT_IN[state.phase]) rows.push({ key: 'ttx', label: 'Teletext', values: null, at: 0, opts: null });
    // "Mitlesen" needs one, and is closed in its own way
    var subs = subChoices(tr, !!state.read);
    if (tr && tr.subs && tr.subs.length) {
      rows.push({ key: 'subs', label: 'Untertitel', values: subs.values, at: Math.max(0, subs.opts.indexOf(state.opts.subs)), opts: subs.opts });
      if (c.kind !== 'radio' && !NO_TELETEXT_IN[state.phase]) rows.push({ key: 'read', label: 'Mitlesen', values: null, at: 0, opts: null });
    }
    if (tr && tr.audio && tr.audio.length > 1) {
      rows.push({ key: 'audio', label: 'Audiospur', values: tr.audio.map(function (a) { return a.label; }), at: state.opts.audio, opts: null });
    }
    if (c.kind !== 'radio') rows.push({ key: 'format', label: 'Bildformat', values: ['Automatisch', '16:9', 'Zoom'], at: state.opts.format, opts: null });
    rows.push({ key: 'fav', label: 'Favorit', values: ['Nein', 'Ja'], at: state.favs[c.id] ? 1 : 0, opts: null });
    return rows;
  };
  // The subtitle to draw, teletext cells { chr, att } or a picture { width, height, area,
  // regions }, or null: in the plain picture only. The infobar and every overlay lie where
  // subtitles are (or, as the menus do, beside them and over their ends); the digits, the toast,
  // the box of a list error and the technical page do not take them away.
  sel.subtitle = function (state) {
    return state.phase === 'playing' && !state.osd && !state.overlay && !state.exited && !state.read ? state.subtitle : null;
  };
  // "Mitlesen" is on the screen, under whatever is open over it: the picture has its place beside
  // the text (`place()`), also while a channel is being tuned. Not with an error box, a sweep or a radio channel.
  sel.reading = function (state) {
    var c = state.tuned ? state.channels[state.tuned] : null;
    return !!state.read && !!c && c.kind !== 'radio' && !state.exited && !state.error && !NO_TELETEXT_IN[state.phase];
  };
  // Where on the stage the picture is, [x, y, w, h]; null: all of it.
  sel.place = function (state) { return sel.reading(state) ? READ_PLACE : null; };
  // What "Mitlesen" shows: { cues, now (the id of the one that is said now, 0: none), focus (of the one
  // read back, 0: it runs along), soon (the next one or null), when, isBack, none (a text in place of
  // the subtitles, or ''), size, ahead }
  sel.readView = function (state) {
    var r = state.read, said = state.said, last = said[said.length - 1], none = '', playing = state.phase === 'playing';
    var tr = state.tracks && state.tracks.channelId === state.tuned ? state.tracks : null;
    var soon = state.set.readAhead && !r.back ? state.soon : null;
    if (!said.length && !soon) {
      if (!playing) none = 'Schaltet um …';
      else if (tr && !(tr.subs && tr.subs.length)) none = 'Dieser Sender hat keine Untertitel.';
      else if (tr && !state.opts.subs) none = 'Die Untertitel kommen gerade nicht an.';
      else none = 'Hier läuft der Text mit, sobald gesprochen wird.';
    }
    return {
      cues: said, now: last && !last.ended ? last.id : 0, focus: r.back, soon: soon,
      when: r.back ? agoText(r.ago) : none ? '' : playing ? 'läuft mit' : 'Schaltet um …', isBack: !!r.back,
      none: none, size: state.set.readSize, ahead: state.set.readAhead
    };
  };
  function agoText(s) {
    if (s < 60) return s <= 1 ? 'vor 1 Sekunde' : 'vor ' + s + ' Sekunden';
    return 'vor ' + Math.floor(s / 60) + ':' + pad2(s % 60) + ' Minuten';
  }
  // The row in focus: the one chosen or asked for (`chanRow`), the first while the channel does
  // not have that one. Rows come when the tracks are known, so an index would not hold.
  sel.chanIndex = function (state) {
    var rows = sel.chanRows(state);
    for (var i = 0; i < rows.length; i++) if (rows[i].key === state.chanRow) return i;
    return 0;
  };
  // The description of "Reihenfolge". The numbers are learned from the broadcast, and which
  // channel has which only once its multiplex was read: until then it says what is missing (at
  // most one channel in ten may be unread, channel_core/src/order.rs). `loaded`: the list came
  // after a complete "Programmdaten laden", which could not read the rest either.
  function orderText(state) {
    var o = state.set.netOrder ? state.order : null;
    if (o && !o.applied) {
      var many = o.unread * 10 > Object.keys(state.channels).length;
      if (many && o.loaded) return 'Gilt nicht: Von zu vielen Sendern kam auch mit „Programmdaten laden“ keine Nummer. Es bleibt bei der Reihenfolge der FRITZ!Box. Ein späterer Versuch kann helfen.';
      return many ?
        'Gilt noch nicht: Erst von einem Teil der Sender ist die Nummer bekannt. „Programmdaten laden“ im Menü liest die übrigen, danach wird die Senderliste neu geordnet.' :
        'Gilt noch nicht: Die Nummern kommen einige Sekunden nach dem Umschalten mit dem Sender, die neue Reihenfolge dann beim nächsten Start von Fritizen.';
    }
    return '„Sendernummern des Kabelnetzes“ zeigt und ordnet die Sender nach den Nummern des Kabelanbieters. Sender ohne eine solche Nummer stehen am Ende.';
  }
  // The description of "Senderlogos": what the chosen source is and which server is asked.
  function logosText(state) {
    if (state.set.logos === 1) return 'Fritizen lädt die Logos aus dem Internet, vom Server des FRITZ!Box-Herstellers (tv.avm.de), wie die FRITZ!Box selbst. Einige zeigen ein älteres Aussehen.';
    if (state.set.logos === 2) return 'Fritizen lädt die Logos aus dem Internet, aus der freien Sammlung „Picons“ (raw.githubusercontent.com). Sie sind meist aktueller, örtliche Sender fehlen öfter.';
    return 'Die Sender zeigen farbige Kürzel, und alles bleibt im Heimnetz. Logos lädt Fritizen aus dem Internet: von FRITZ! (AVM) oder aus der freien Sammlung „Picons“.';
  }
  sel.setRows = function (state) {
    return [
      { key: 'addr', label: 'FRITZ!Box-Adresse', values: [state.set.box || DEFAULT_BOX], desc: 'Adresse der FRITZ!Box im Heimnetz. OK öffnet die Eingabe. Kommt von dort keine Senderliste, sucht Fritizen die FRITZ!Box selbst. Die Werkseinstellung der FRITZ!Box ist ' + DEFAULT_BOX + '.' },
      { key: 'separate', label: 'Senderliste', values: ['Jeder Sender einmal', 'HD und SD getrennt'], desc: '„Jeder Sender einmal“ zeigt von Sendern, die es in HD und SD gibt, nur die bessere Fassung.' },
      { key: 'netOrder', label: 'Reihenfolge', values: ['Wie die FRITZ!Box', 'Sendernummern des Kabelnetzes'], desc: orderText(state) },
      { key: 'radio', label: 'Radiosender', values: ['Anzeigen', 'Ausblenden'], desc: 'Zeigt die Radiosender der FRITZ!Box als eigene Liste.' },
      { key: 'logos', label: 'Senderlogos', values: ['Aus', 'Von FRITZ! (AVM)', 'Picons'], desc: logosText(state) },
      { key: 'arrowZap', label: 'Pfeiltasten ▲▼', values: ['Umschalten', 'Durchblättern'], desc: 'Durchblättern zeigt im Fernsehbild erst, was auf den anderen Sendern läuft. OK schaltet dann um.' },
      { key: 'buffer', label: 'Puffer', values: ['1 Sekunde', '2 Sekunden', '3 Sekunden'], desc: 'Ein größerer Puffer überbrückt kurze Lücken im WLAN. Dafür dauert das Umschalten entsprechend länger. Eine Änderung gilt ab dem nächsten Umschalten.' },
      { key: 'readDvb', label: 'Mitlesen', values: ['Teletext zuerst', 'DVB zuerst'], desc: 'Welche Untertitel „Mitlesen“ nimmt, wenn ein Sender beide hat und keine eingeschaltet sind. Teletext ist Text und passt sich der Spalte an. DVB-Untertitel sind Bilder des Senders, lange Zeilen werden kleiner.' },
      { key: 'diag', label: 'Technische Infos', values: ['An', 'Aus'], desc: 'Blendet links eine Seite mit Sender-, Empfangs- und Systemwerten ein, zum Beispiel für die Fehlersuche.' },
      { key: 'reset', label: 'Zurücksetzen', values: ['Auslieferungszustand'], desc: 'Löscht Einstellungen, FRITZ!Box-Adresse, Favoriten, Programmdaten und Senderlogos. Fritizen startet dann wie beim ersten Mal. OK fragt vorher nach.' },
      { key: 'about', label: 'Über Fritizen', values: [APP_VERSION.replace(/^Fritizen\s*/, 'Version ')], desc: 'Was Fritizen ist, was davon ins Internet geht und unter welcher Lizenz es steht. OK öffnet die Seite.' }
    ];
  };
  // Index into `values` of a settings row for the current setting (mockup `setIdx`).
  sel.setIdx = function (state, key) {
    var v = state.set[key];
    if (key === 'addr' || key === 'reset' || key === 'about') return 0;
    if (key === 'buffer' || key === 'logos') return v;
    if (key === 'separate' || key === 'netOrder' || key === 'readDvb') return v ? 1 : 0;
    return v ? 0 : 1;
  };
  function setFromIdx(key, i) {
    if (key === 'buffer' || key === 'logos') return i;
    if (key === 'separate' || key === 'netOrder' || key === 'readDvb') return i === 1;
    return i === 0;
  }

  // The screen the keys act on (a key table section): the open overlay, else the error box,
  // else the plain TV picture (with infobar, number entry or preview).
  // The guide is two screens: its channels, and (`epgPane`) the programmes of one channel. So is
  // the teletext: its pages, the entry of a page number, and the overview of its topics.
  sel.screen = function (state) {
    if (state.overlay === 'epg' && state.epgPane) return 'epgprog';
    if (state.overlay === 'ttx' && state.ttx && state.ttx.entry) return 'ttxnum';
    if (state.overlay === 'ttx' && state.ttx && state.ttx.toc) return 'ttxtoc';
    if (state.overlay || state.error) return state.overlay || 'error';
    return sel.reading(state) && !state.digits && !state.browse ? 'read' : 'tv';
  };
  // The dialog of the reset (overlay `reset`): the question, what goes on, what went wrong.
  // -> { title, text, buttons: [label], sel }
  var RESET_NAMES = { settings: 'Einstellungen und Favoriten', epg: 'Programmdaten', logos: 'Senderlogos', service: 'Zwischenspeicher des Hintergrunddienstes' };
  sel.resetView = function (state) {
    var r = state.reset;
    if (!r) {
      return {
        title: 'Fritizen zurücksetzen?',
        text: 'Gelöscht werden Einstellungen, FRITZ!Box-Adresse, Favoriten, der zuletzt gesehene Sender, Programmdaten und Senderlogos. Fritizen startet danach wie beim ersten Mal. Die App bleibt installiert, und an der FRITZ!Box ändert sich nichts.',
        buttons: ['Abbrechen', 'Zurücksetzen'], sel: state.resetSel
      };
    }
    if (r.phase === 'run') return { title: 'Fritizen wird zurückgesetzt …', text: 'Danach startet Fritizen von selbst neu.', buttons: [], sel: 0 };
    if (r.phase === 'stay') {
      return {
        title: 'Fritizen startet nicht von selbst neu',
        text: 'Das Zurücksetzen ist abgeschlossen. Fritizen bitte beenden (Zurück lange drücken) und wieder öffnen.',
        buttons: ['Neu starten'], sel: 0
      };
    }
    return {
      title: 'Nicht alles wurde gelöscht',
      text: 'Noch vorhanden: ' + r.failed.map(function (f) { return RESET_NAMES[f] || f; }).join(', ') + '. Alles andere ist gelöscht. Nach dem Neustart lässt sich Fritizen weiter benutzen; ein weiterer Versuch kann dann helfen.',
      buttons: ['Neu starten'], sel: 0
    };
  };
  // Menu rows `[{ key, icon, label, value, group }]`; `value` only for the technical page's switch.
  sel.menuRows = function (state) {
    return MENU.map(function (m) {
      return { key: m.key, icon: m.key, label: m.label, value: m.key === 'diag' ? (state.set.diag ? 'An' : 'Aus') : '', group: !!m.group };
    });
  };
  // Address entry (`addr`): twelve digits, three per part of the IPv4 address. The service
  // talks only to an IPv4 address of a home network (docs/service-interface.md, POST /box), so
  // the entry takes nothing else: { ok: true, text: '192.168.178.1' } or { ok: false, why }.
  sel.addrDigits = function (text) {
    var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(text || '').trim());
    if (!m) return null;
    var out = '';
    for (var i = 1; i <= 4; i++) out += ('00' + m[i]).slice(-3);
    return out;
  };
  // An IPv4 address of a home network in plain decimals: what the address entry produces and
  // the only kind of FRITZ!Box address the app keeps or uses. The engine and the relay service
  // each test what they are given by the same rule (js/engine/net.js, service/lib/target.js);
  // test/engine.limits.test.js holds the three against one list of addresses.
  function homeIpv4(text) {
    var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(text));
    if (!m) return false;
    var n = [+m[1], +m[2], +m[3], +m[4]];
    for (var i = 0; i < 4; i++) if (n[i] > 255 || String(n[i]) !== m[i + 1]) return false;
    return n[0] === 10 || (n[0] === 172 && n[1] >= 16 && n[1] <= 31) || (n[0] === 192 && n[1] === 168) || (n[0] === 169 && n[1] === 254);
  }
  sel.homeIpv4 = homeIpv4;
  sel.addrCheck = function (state) {
    var a = state.addr, n = [];
    if (!a) return { ok: false, why: '' };
    for (var i = 0; i < 4; i++) n.push(parseInt(a.digits.substr(i * 3, 3), 10));
    for (var j = 0; j < 4; j++) {
      if (n[j] > 255) return { ok: false, why: 'Kein Teil der Adresse darf größer als 255 sein (hier: ' + n[j] + ')' };
    }
    if (!homeIpv4(n.join('.'))) return { ok: false, why: 'Keine Heimnetz-Adresse (10.x, 172.16–31.x, 192.168.x, 169.254.x)' };
    return { ok: true, text: n.join('.') };
  };
  // Number picker (`pick`): the number it shows and the visible channel with that number.
  sel.pickNumber = function (state) { return state.pick ? parseInt(state.pick.digits, 10) : 0; };
  sel.pickMatch = function (state) {
    if (!state.pick) return null;
    var num = sel.pickNumber(state);
    return sel.visible(state).filter(function (x) { return x.num === num; })[0] || null;
  };

  // The full list for a channel: Alle Sender, or HD / SD by the channel's kind.
  function baseTab(set, channel) {
    var tabs = sel.tabs(set);
    var z = set.separate ? (channel && channel.kind === 'sd' ? 'sd' : 'hd') : 'all';
    return tabs.indexOf(z) >= 0 ? z : tabs[0];
  }
  // Tab to use for zapping so that it exists in the current tab set (mockup `keySettings`).
  function correctZapTab(set, zapTab, channel) {
    return sel.tabs(set).indexOf(zapTab) >= 0 ? zapTab : baseTab(set, channel);
  }

  // The favourites are the zap list but hold fewer than two channels.
  function narrowFavs(state) { return state.zapTab === 'fav' && sel.listFor(state, 'fav').length < 2; }

  function memoryStorage() {
    var m = {};
    return {
      get: function (k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
      set: function (k, v) { m[k] = v; }
    };
  }

  // ---- the store -------------------------------------------------------------------------
  function createStore(deps) {
    deps = deps || {};
    var engine = deps.engine;
    var nowFn = deps.now || function () { return Date.now(); };
    var setT = deps.setTimeout || function (fn, ms) { return setTimeout(fn, ms); };
    var clearT = deps.clearTimeout || function (id) { clearTimeout(id); };
    var storage = deps.storage || memoryStorage();

    // Stored values are restored before the first render. `favRefs` (favourites, with what is
    // needed to find a channel again after a new scan) and `lastRef` are what is written back;
    // `state.favs` only holds the ids of the favourites found in the current list.
    var rawSet = storage.get(K_SETTINGS), settingsStored = !!rawSet;
    var storedSet = P.sanitizeSettings(rawSet, SETTINGS_SCHEMA);
    // the address entry writes nothing else; a stored value of another kind is not used
    if (storedSet.box !== undefined && storedSet.box !== '' && !homeIpv4(storedSet.box)) delete storedSet.box;
    // builds before 1.0 stored a buffer profile instead: "Stabil" (1) had the 2 s of buffer 1
    if (storedSet.buffer === undefined && rawSet && typeof rawSet === 'object' && rawSet.profile === 1) storedSet.buffer = 1;
    // Builds before 1.1 knew "Senderlogos" as on or off, on as delivered. On stays the box maker's
    // logos, also where no setting was ever changed: then only the last channel is stored
    // (`saveLast` stores the settings with it since).
    if (rawSet && typeof rawSet === 'object' ? rawSet.logos === true : storage.get(K_LAST) !== null && storage.get(K_LAST) !== undefined) storedSet.logos = 1;
    var initialSet = Object.assign({}, DEFAULT_SET, deps.settings || {}, storedSet);
    var favRefs = P.cleanRefs(storage.get(K_FAVS)) || [];
    var lastRef = P.cleanRef(storage.get(K_LAST));
    // the last channel that reached a picture or sound: what the start channel falls back to when
    // the tuned channel ends in an error that will not pass by itself (PERMANENT_ERRORS)
    var goodRef = lastRef;
    var storedTab = storage.get(K_TAB);
    var listCounted = false;   // the favourites' missing starts are counted once per run
    var initialFavs = {};
    favRefs.forEach(function (r) { initialFavs[r.id] = true; });

    var state = {
      cur: null, tuned: null, prev: null, browse: null, zapTab: 'all',
      phase: 'idle', zap: noZap(), loss: 0,
      osd: false, osdExt: false, overlay: null,
      listTab: 'all', listCur: 0, favs: initialFavs,
      digits: '', chanRow: '', ttx: null, subtitle: null,
      // "Mitlesen": null or { back, ago, auto, was }: the id of the cue read back (0: none) and how many
      // seconds ago it was said; auto: the store chose the subtitles; was: they were on before.
      // said: the subtitles shown so far, cues (cueOf), soon: the next one
      read: null, said: [], soon: null, opts: { audio: 0, subs: 0, format: 0 },
      setRow: 0, set: initialSet,
      epgTab: 'all', epgPane: false, epgCur: 0, epgProg: 0,
      menuRow: 0, pick: null, addr: null, helpPage: 0,
      sweep: null, error: null, lastError: null, errSel: 0, retryIn: 0, exitSel: 0, exited: false, resetSel: 0, reset: null, toast: '', now: nowFn(),
      channels: {}, lists: { all: [], hd: [], sd: [], radio: [] },
      // { applied, numbers, unread } of a list asked for by the operator's numbers; `loaded: true`
      // when it is the list that a complete "Programmdaten laden" asked for
      order: null,
      epg: {}, tracks: null, stats: null, signal: null,
      radiotext: null,   // { text, title, artist } of the tuned radio channel, null: none
      // loaded logos: first candidate URL of a channel ->
      // { u: picture URL ('' = none), s: the picture in a list tile's size ('' = none), p: light tile }
      logos: {}
    };
    // A stored favourites tab with fewer than two stored favourites (a build before 1.0 kept it)
    // starts on the full list, as the screen would show it, and is stored as that: favourites
    // added later must not narrow zapping without the user choosing that list.
    var startTab = TAB_IDS.indexOf(storedTab) >= 0 ? storedTab : 'all';
    var narrowStart = startTab === 'fav' && favRefs.length < 2;
    if (narrowStart) startTab = 'all';
    state.zapTab = correctZapTab(initialSet, startTab, null);
    state.listTab = state.zapTab;
    state.epgTab = state.zapTab;
    if (narrowStart) storage.set(K_TAB, state.zapTab);

    var subscribers = [];
    var timers = {};
    var handlers = {};
    var depth = 0;
    var pendingPrev = null;
    var listAsked = false; // the next `channels` answers the list load of a finished "Programmdaten laden"
    var heldList = null;   // that answer, while a list is open or a number is typed
    var lastStep = 0;
    var pendingHeld = false;
    var listDigits = '';
    var started = false;
    var exiting = false;   // exitApp was called, the app has not ended (yet)
    var destroyed = false;
    var hidden = false;
    var lossShown = false;
    var ttxView = null;    // the viewer of the open teletext screen (FTV.ttx.Viewer)
    var readKey = 0;       // "Mitlesen": the clock at the last key while reading back
    var ttxClock = '';     // the clock of its header when it was last looked at
    // What the user chose in the channel menu for the channel tuned, found again by it when that
    // channel is tuned again: { subs: teletext page, audio: audioKey() }, null: as a tune sets it
    var chosen = { subs: null, audio: null };
    var retries = 0;       // attempts by "Neu versuchen" (pressed or by itself) since the last picture

    // ---- state plumbing ----
    function notify(prev) {
      var subs = subscribers.slice();
      for (var i = 0; i < subs.length; i++) subs[i](state, prev);
    }
    function setState(patch) {
      var changed = false, k;
      for (k in patch) { if (state[k] !== patch[k]) { changed = true; break; } }
      if (!changed) return;
      var prev = state;
      state = Object.assign({}, state, patch);
      // The favourites editor closes, however it does: favourites that were the zap list and
      // hold fewer than two channels now give way to the full list for good (see toggleFav).
      if (prev.overlay === 'favedit' && state.overlay !== 'favedit' && narrowFavs(state)) {
        state.zapTab = baseTab(state.set, state.channels[state.tuned]);
      }
      // The teletext screen closes, however it does: nothing reads teletext without it.
      if (prev.overlay === 'ttx' && state.overlay !== 'ttx') {
        state.ttx = null;
        ttxView = null;
        clear('ttx');
        send('teletext', { on: false });
      }
      if (state.zapTab !== prev.zapTab) storage.set(K_TAB, state.zapTab);
      if (depth > 0) { if (pendingPrev === null) pendingPrev = prev; } else notify(prev);
      if (state.error !== prev.error || state.overlay !== prev.overlay) armRetry();
    }
    // Run fn; subscribers are notified once at the end of the outermost batch.
    function batch(fn) {
      depth++;
      try {
        var r = fn();
        if (depth === 1 && heldList && !listInUse()) applyChannels(heldList);
        return r;
      } finally {
        depth--;
        if (depth === 0 && pendingPrev !== null) {
          var p = pendingPrev;
          pendingPrev = null;
          if (p !== state) notify(p);
        }
      }
    }

    // ---- named timers ----
    function clear(name) {
      if (timers[name] !== undefined) { clearT(timers[name]); delete timers[name]; }
    }
    function clearAll() { Object.keys(timers).forEach(clear); }
    function later(name, ms, fn) {
      clear(name);
      timers[name] = setT(function () {
        delete timers[name];
        if (!destroyed) batch(fn);
      }, ms);
    }
    function toast(msg, ms) {
      setState({ toast: msg });
      later('toast', ms || T.TOAST, function () { setState({ toast: '' }); });
    }

    function send(type, payload) { if (engine) engine.send(type, payload); }
    // bufferMs is the setting "Puffer"; `profile` says it to an engine that knows only the two profiles of 0.6
    function initPayload() {
      var set = state.set;
      return {
        box: set.box || '', profile: set.buffer > 0 ? 'stable' : 'fast',
        bufferMs: BUFFER_MS[set.buffer] || BUFFER_MS[0]
      };
    }
    function loadPayload() {
      var p = { separate: !!state.set.separate, radio: !!state.set.radio };
      if (state.set.netOrder) p.numbers = true;
      return p;
    }

    // `after`: a finished "Programmdaten laden" asks, not the user. A later load takes its place.
    function loadList(after) {
      listAsked = !!after;
      heldList = null;
      send('loadChannels', loadPayload());
    }
    function listInUse() { return !hidden && !state.exited && (!!state.overlay || !!state.digits); }

    function channelOf(id) { return id ? state.channels[id] : undefined; }

    // ---- tuning ----
    // `zap` describes the last first frame; every tune starts without one, so a tune that never
    // reaches a picture (encrypted, error) does not show the previous channel's figures.
    // `again`: a new attempt after an error; any other tune starts the countdown's steps afresh.
    function tune(id, again) {
      var s = state, other = id !== s.tuned, read = s.read;
      if (!channelOf(id)) return;
      if (read) read = channelOf(id).kind === 'radio' ? null : { back: 0, ago: 0, auto: other || read.auto, was: !other && read.was };
      if (!again) retries = 0;
      if (other) chosen = { subs: null, audio: null };
      send('tune', { channelId: id });
      lossShown = false;
      setState({
        tuned: id, prev: s.tuned !== id ? s.tuned : s.prev, phase: 'tuning', sweep: null, error: null,
        tracks: null, stats: null, signal: null, radiotext: null, loss: 0, zap: noZap(), subtitle: null,
        read: read, said: other ? [] : ended(s.said), soon: null,
        opts: Object.assign({}, s.opts, { audio: 0, subs: 0 })
      });
      lastRef = P.refOf(channelOf(id), state.set.separate);
      saveLast();
    }
    function osdTimer(ms) {
      later('osd', ms || T.OSD, function () { setState({ osd: false, osdExt: false, browse: null }); });
    }
    function showOsd() { setState({ osd: true }); osdTimer(); }
    function clearDigits() { clear('digits'); }
    function zapTo(id, again) {
      if (!channelOf(id)) return;
      clear('tune'); clearDigits();
      // what is about the channel before goes with it
      var overlay = state.overlay === 'chan' || state.overlay === 'ttx' ? null : state.overlay;
      setState({ cur: id, browse: null, digits: '', osd: true, osdExt: false, overlay: overlay });
      osdTimer();
      tune(id, again);
    }
    function lastChannel() {
      var p = state.prev;
      if (!p || p === state.tuned || !channelOf(p)) return toast('Kein vorheriger Sender');
      zapTo(p);
    }
    // ▲ ▼ / CH when the box has only the channel shown: no tune of the same channel, but the
    // infobar.
    function onlyChannel() {
      clearDigits();
      setState({ digits: '', osd: true, osdExt: false });
      osdTimer(state.browse ? T.OSD_BROWSE : T.OSD);
    }
    function step(dir, held) {
      var list = sel.zapList(state);
      if (!list.length) return;
      var i = -1, k;
      for (k = 0; k < list.length; k++) { if (list[k].id === state.cur) { i = k; break; } }
      if (i < 0) i = 0;
      var next = list[(i + dir + list.length) % list.length];
      if (next.id === state.cur) return onlyChannel();
      clearDigits();
      setState({ cur: next.id, browse: null, digits: '', osd: true, osdExt: false });
      osdTimer();
      clear('tune');
      if (held) { pendingHeld = true; return; }
      var now = nowFn();
      if (now - lastStep > T.ZAP_WINDOW) tune(next.id);
      else later('tune', T.ZAP_DEFER, function () { tune(state.cur); });
      lastStep = now;
    }
    function browseStep(dir) {
      var l = sel.zapList(state);
      if (!l.length) return;
      var base = state.browse || state.cur, i = -1, k;
      for (k = 0; k < l.length; k++) { if (l[k].id === base) { i = k; break; } }
      if (i < 0) i = 0;
      var nx = l[(i + dir + l.length) % l.length];
      if (nx.id === base) return onlyChannel();
      setState({ browse: nx.id === state.tuned ? null : nx.id, osd: true, osdExt: false });
      osdTimer(T.OSD_BROWSE);
    }
    function digit(d) {
      var digits = (state.digits + d).slice(-3);
      setState({ digits: digits, osd: false });
      later('digits', digits.length === 3 ? T.DIGITS_FULL : T.DIGITS, commitDigits);
    }
    function commitDigits() {
      clearDigits();
      if (!state.digits) return;
      var num = parseInt(state.digits, 10);
      var c = sel.visible(state).filter(function (x) { return x.num === num; })[0];
      setState({ digits: '' });
      if (!c) return toast('Kein Sender mit Nummer ' + num);
      zapTo(c.id);
    }

    // ---- overlays ----
    function indexOfId(list, id) {
      for (var i = 0; i < list.length; i++) { if (list[i].id === id) return i; }
      return -1;
    }
    function openList(tab) {
      var tabs = sel.tabs(state.set);
      var t = tab && tabs.indexOf(tab) >= 0 ? tab : (tabs.indexOf(state.zapTab) >= 0 ? state.zapTab : tabs[0]);
      var l = sel.listFor(state, t);
      clear('osd'); clearDigits(); clear('ld');
      listDigits = '';
      setState({ overlay: 'list', listTab: t, listCur: Math.max(0, indexOfId(l, state.tuned)), osd: false, osdExt: false, browse: null, digits: '' });
    }
    // The favourites editor: the list of all channels, where OK sets or removes the star.
    function openFavEdit() {
      clear('osd'); clearDigits(); clear('ld');
      listDigits = '';
      setState({ overlay: 'favedit', listTab: 'edit', listCur: Math.max(0, indexOfId(sel.listFor(state, 'edit'), state.tuned)), osd: false, osdExt: false, browse: null, digits: '' });
    }
    // The guide opens on the list ▲ ▼ go through; when the playing channel is not in it (a
    // radio station chosen by number, say), on the first list that has it.
    function openEpg() {
      var tabs = sel.tabs(state.set), t = sel.zapListTab(state);
      if (indexOfId(sel.listFor(state, t), state.tuned) < 0) {
        for (var i = 0; i < tabs.length; i++) {
          if (tabs[i] !== 'fav' && indexOfId(sel.listFor(state, tabs[i]), state.tuned) >= 0) { t = tabs[i]; break; }
        }
      }
      clear('osd'); clearDigits();
      setState({
        overlay: 'epg', epgTab: t, epgPane: false, epgCur: Math.max(0, indexOfId(sel.listFor(state, t), state.tuned)), epgProg: 0,
        osd: false, osdExt: false, digits: ''
      });
    }
    function openSettings() { clear('osd'); clearDigits(); setState({ overlay: 'settings', setRow: 0, osd: false, osdExt: false, browse: null, digits: '' }); }
    // The channel menu, above the infobar, which it holds on the screen with the description of
    // the programme (`osd` is false meanwhile: no timer takes it away). `row`: the row asked for.
    // It is about the channel shown, which a tune about to be sent may still be behind.
    function openChan(row) {
      if (!channelOf(state.cur)) return toast('Es läuft kein Sender');
      var rows = sel.chanRows(state), known = !!state.tracks && state.tracks.channelId === state.cur;
      // a row asked for that the channel does not have (its tracks are known): said, and the menu as usual
      if (row && known && !rows.some(function (r) { return r.key === row; })) {
        toast(row === 'subs' ? 'Dieser Sender hat keine Untertitel' : 'Dieser Sender hat nur eine Tonspur');
        row = '';
      }
      clear('osd'); clearDigits();
      // without a row asked for, the one that is first now: rows that come later (teletext,
      // subtitles, once the tracks are known) do not take the focus away
      setState({ overlay: 'chan', chanRow: row || (rows.length ? rows[0].key : ''), osd: false, osdExt: false, browse: null, digits: '' });
    }
    function openMenu() {
      clear('osd'); clearDigits();
      setState({ overlay: 'menu', menuRow: 0, osd: false, osdExt: false, browse: null, digits: '' });
    }
    // Number picker: starts with the tuned channel's number, first digit selected.
    function openPick() {
      var c = channelOf(state.tuned);
      var digits = ('00' + (c && c.num >= 0 && c.num < 1000 ? c.num : 1)).slice(-3);
      setState({ overlay: 'pick', pick: { digits: digits, pos: 0 } });
    }
    function openHelp() { setState({ overlay: 'help', helpPage: 0 }); }
    function openExit() {
      clear('osd'); clearDigits();
      setState({ overlay: 'exit', exitSel: 0, osd: false, osdExt: false, browse: null, digits: '' });
    }
    function close() { setState({ overlay: null, pick: null, addr: null }); }
    // Direct switch of the technical information page (setting `diag`).
    function toggleDiag() {
      var set = Object.assign({}, state.set, { diag: !state.set.diag });
      setState({ set: set });
      storage.set(K_SETTINGS, set);
      toast(set.diag ? 'Technische Infos an' : 'Technische Infos aus');
    }
    function toggleFav(ch, listCur) {
      var favs = Object.assign({}, state.favs), on = !favs[ch.id];
      favRefs = favRefs.filter(function (r) { return r.id !== ch.id; });
      if (on) { favs[ch.id] = true; favRefs.push(P.refOf(ch, state.set.separate)); } else delete favs[ch.id];
      var patch = { favs: favs };
      if (listCur !== undefined) patch.listCur = listCur;
      setState(patch);
      storage.set(K_FAVS, favRefs);
      // in the editor the star in the row says it, and the zap list is looked at when it closes
      if (state.overlay === 'favedit') return;
      // The favourites were the zap list and fewer than two are left: zapping goes back to the
      // full list for good, so the stored tab says what the screen shows and a new favourite
      // later does not narrow zapping without the user choosing that list.
      if (!on && narrowFavs(state)) setState({ zapTab: baseTab(state.set, channelOf(state.tuned)) });
      toast((on ? 'Favorit hinzugefügt: ' : 'Favorit entfernt: ') + ch.name);
    }

    // ---- key router: KEYMAP above names the action of every key per screen ----
    function press(key, held) {
      var s = state;
      if (s.reset) return key === 'ok' && s.reset.phase !== 'run' ? reload() : undefined;
      if (s.exited || exiting) return restart();
      var scr = sel.screen(s);
      var r = ROUTES[scr] && ROUTES[scr][key];
      if (!r && scr === 'error') r = ROUTES.tv[key];   // the error box leaves the other keys to the picture
      if (!r && scr === 'read') r = ROUTES.tv[key];
      if (!r && scr === 'chan' && ROUTES.tv[key]) {    // so does the channel menu, which closes
        close();
        r = ROUTES.tv[key];
      }
      if (!r) r = ROUTES.all[key];
      if (r) ACT[r.act](key, held);
    }

    // Infobar, then the channel menu. While browsing the infobar is about a channel that does not
    // play: then the programme's description (when a programme is known), then nothing.
    function tvInfo() {
      var s = state;
      if (!s.osd) return showOsd();
      if (!s.browse && channelOf(s.cur)) return openChan();
      if (!s.osdExt && sel.programmes(s, s.browse || s.cur, 1).length) {
        setState({ osdExt: true });
        return osdTimer(T.OSD_EXT);
      }
      clear('osd');
      setState({ osd: false, osdExt: false, browse: null });
    }
    function tvOk() {
      var s = state;
      if (s.digits) return commitDigits();
      if (s.browse) return zapTo(s.browse);
      // no channel list (its message was closed without a new attempt): OK asks for it again
      if (!Object.keys(s.channels).length) { loadList(); return toast('Senderliste wird neu geladen'); }
      return openList();
    }
    function tvBack() {
      var s = state;
      if (s.digits) { clearDigits(); return setState({ digits: '' }); }
      if (s.browse) { clear('osd'); return setState({ osd: false, osdExt: false, browse: null }); }
      if (s.sweep) return stopSweep();
      return openMenu();
    }

    // "Programmdaten laden": the engine reads the programme data of every multiplex that is
    // due, with the picture paused (the box gives one stream per device), and tunes the
    // channel again. Its `sweepProgress` messages set and clear `sweep`. Back ends it; so does
    // any change of channel (the engine ends it on a tune).
    function startSweep() {
      if (state.sweep) return;
      send('sweep', { action: 'start' });
    }
    function stopSweep() {
      if (!state.sweep) return;
      send('sweep', { action: 'stop' });
      setState({ sweep: null });
      toast('Laden abgebrochen – was gelesen ist, bleibt');
    }

    function menuOk() {
      var s = state, m = MENU[s.menuRow];
      if (!m) return;
      switch (m.key) {
        case 'epg': return openEpg();
        case 'list': return openList();
        case 'favlist': return openList('fav');
        case 'favedit': return openFavEdit();
        case 'pick': return openPick();
        case 'diag': return toggleDiag();
        case 'settings': return openSettings();
        case 'sweep': close(); return startSweep();
        case 'help': return openHelp();
        case 'exit': return openExit();
      }
    }
    function menuToggle() {
      var m = MENU[state.menuRow];
      if (m && m.key === 'diag') toggleDiag();
    }

    function pickDigit(key) {
      var p = state.pick;
      if (!p) return;
      var d = (parseInt(p.digits.charAt(p.pos), 10) + (key === 'up' ? 1 : 9)) % 10;
      setState({ pick: { digits: p.digits.slice(0, p.pos) + d + p.digits.slice(p.pos + 1), pos: p.pos } });
    }
    function pickPos(key) {
      var p = state.pick;
      if (!p) return;
      setState({ pick: { digits: p.digits, pos: (p.pos + (key === 'right' ? 1 : 2)) % 3 } });
    }
    function pickType(key) {
      var p = state.pick;
      if (!p) return;
      setState({ pick: { digits: p.digits.slice(0, p.pos) + key.charAt(1) + p.digits.slice(p.pos + 1), pos: Math.min(2, p.pos + 1) } });
    }
    // Address entry: opened from its settings row with the address in use, first digit selected.
    function openAddr() {
      var digits = sel.addrDigits(state.set.box) || sel.addrDigits(DEFAULT_BOX);
      setState({ overlay: 'addr', addr: { digits: digits, pos: 0 } });
    }
    function addrSet(digits, pos) { setState({ addr: { digits: digits, pos: pos } }); }
    function addrDigit(key) {
      var a = state.addr;
      if (!a) return;
      var d = (parseInt(a.digits.charAt(a.pos), 10) + (key === 'up' ? 1 : 9)) % 10;
      addrSet(a.digits.slice(0, a.pos) + d + a.digits.slice(a.pos + 1), a.pos);
    }
    function addrPos(key) {
      var a = state.addr;
      if (a) addrSet(a.digits, (a.pos + (key === 'right' ? 1 : 11)) % 12);
    }
    function addrType(key) {
      var a = state.addr;
      if (a) addrSet(a.digits.slice(0, a.pos) + key.charAt(1) + a.digits.slice(a.pos + 1), Math.min(11, a.pos + 1));
    }
    function addrBack() { setState({ overlay: 'settings', addr: null }); }
    // The question "Fritizen zurücksetzen?": opened from its settings row, "Abbrechen" first.
    function openReset() { setState({ overlay: 'reset', resetSel: 0 }); }
    function resetBack() { setState({ overlay: 'settings' }); }
    // The page "Über Fritizen": opened from the last settings row, closed back to it.
    function openAbout() { setState({ overlay: 'about' }); }
    function aboutClose() { setState({ overlay: 'settings' }); }
    function addrOk() {
      if (!state.addr) return;
      var c = sel.addrCheck(state);
      if (!c.ok) return toast(c.why);
      var changed = c.text !== (state.set.box || DEFAULT_BOX);
      batch(function () {
        addrBack();
        // the factory address stays "not set", so the row and the engine keep their default
        setBox(c.text === DEFAULT_BOX ? '' : c.text);
      });
      toast(changed ? 'FRITZ!Box-Adresse ' + c.text + ' – Senderliste wird neu geladen' : 'FRITZ!Box-Adresse unverändert: ' + c.text);
    }
    function pickOk() {
      if (!state.pick) return;
      var c = sel.pickMatch(state);
      if (!c) return toast('Kein Sender mit Nummer ' + sel.pickNumber(state));
      close();
      zapTo(c.id);
    }

    function listMove(key) {
      var s = state, n = sel.listFor(s, s.listTab).length;
      if (n) setState({ listCur: (s.listCur + (key === 'down' ? 1 : n - 1)) % n });
    }
    function listPage(key) {
      var s = state, n = sel.listFor(s, s.listTab).length;
      if (!n) return;
      setState({ listCur: key === 'chup' ? Math.max(0, s.listCur - LIST_PAGE) : Math.min(n - 1, s.listCur + LIST_PAGE) });
    }
    function listTab(key) {
      var s = state, tabs = sel.tabs(s.set);
      var t = tabs[(tabs.indexOf(s.listTab) + (key === 'right' ? 1 : -1) + tabs.length) % tabs.length];
      setState({ listTab: t, listCur: Math.max(0, indexOfId(sel.listFor(s, t), s.tuned)) });
    }
    function listOk() {
      var s = state, lst = sel.listFor(s, s.listTab), n = lst.length;
      // the empty favourites list offers the editor
      if (!n) return s.listTab === 'fav' ? openFavEdit() : undefined;
      var c = lst[Math.min(s.listCur, n - 1)];
      // a list of one channel does not become the zap list (sel.zapListTab)
      setState(n > 1 ? { overlay: null, zapTab: s.listTab } : { overlay: null });
      zapTo(c.id);
    }
    function listDigit(key) {
      var s = state, lst = sel.listFor(s, s.listTab);
      listDigits = (listDigits + key.charAt(1)).slice(-3);
      later('ld', T.LIST_DIGITS, function () { listDigits = ''; });
      for (var i = 0; i < lst.length; i++) {
        if (String(lst[i].num).indexOf(listDigits) === 0) { setState({ listCur: i }); break; }
      }
    }
    function listFav() {
      var s = state, lst = sel.listFor(s, s.listTab), n = lst.length;
      if (!n) return;
      var ch = lst[Math.min(s.listCur, n - 1)];
      var removing = !!s.favs[ch.id];
      toggleFav(ch, s.listTab === 'fav' && removing ? Math.max(0, Math.min(s.listCur, n - 2)) : s.listCur);
    }

    function epgCursor() {
      var s = state, el = sel.epgList(s), n = el.length, c = el[Math.min(s.epgCur, Math.max(0, n - 1))];
      var progs = c ? sel.programmes(s, c, GUIDE_PROGS) : [];
      return { n: n, c: c, progs: progs, ei: Math.min(s.epgProg, Math.max(0, progs.length - 1)) };
    }
    function epgMove(key) {
      var s = state, n = sel.epgList(s).length;
      if (n) setState({ epgCur: (s.epgCur + (key === 'down' ? 1 : n - 1)) % n, epgProg: 0 });
    }
    function epgPage(key) {
      var s = state, n = sel.epgList(s).length;
      if (!n) return;
      setState({ epgCur: key === 'chup' ? Math.max(0, s.epgCur - GUIDE_PAGE) : Math.min(n - 1, s.epgCur + GUIDE_PAGE), epgProg: 0 });
    }
    // ◄ in the channels: the list before this one, as in the channel list. A list without
    // channels (no favourites yet) has nothing to show here and is passed over.
    function epgTab() {
      var s = state, tabs = sel.tabs(s.set), at = Math.max(0, tabs.indexOf(s.epgTab)), t = s.epgTab;
      for (var i = 1; i < tabs.length; i++) {
        var c = tabs[(at + tabs.length - i) % tabs.length];
        if (sel.listFor(s, c).length) { t = c; break; }
      }
      if (t === s.epgTab) return;
      setState({ epgTab: t, epgCur: Math.max(0, indexOfId(sel.listFor(s, t), s.tuned)), epgProg: 0 });
    }
    // ► in the channels: to the programmes of the channel, when it has any
    function epgPaneIn() {
      if (epgCursor().progs.length) setState({ epgPane: true, epgProg: 0 });
    }
    function epgPaneOut() { setState({ epgPane: false, epgProg: 0 }); }
    function epgProg(key) {
      var s = state, g = epgCursor();
      if (key === 'up') return setState({ epgProg: Math.max(0, g.ei - 1) });
      setState({ epgProg: Math.min(Math.max(0, g.progs.length - 1), s.epgProg + 1) });
    }
    function epgOk() {
      var g = epgCursor();
      if (!g.c) return;
      // OK switches to the channel, whichever programme is marked (reminders are not built);
      // its list becomes the zap list, as in the channel list
      setState(g.n > 1 ? { overlay: null, epgPane: false, zapTab: state.epgTab } : { overlay: null, epgPane: false });
      return zapTo(g.c.id);
    }

    // ---- channel menu ----
    function chanMove(key) {
      var rows = sel.chanRows(state), n = rows.length;
      if (n) setState({ chanRow: rows[(sel.chanIndex(state) + (key === 'down' ? 1 : n - 1)) % n].key });
    }
    // Green and yellow: to their row, when the channel has it.
    function chanTo(row) {
      if (sel.chanRows(state).some(function (r) { return r.key === row; })) setState({ chanRow: row });
    }
    function chanChange(key) {
      var r = sel.chanRows(state)[sel.chanIndex(state)];
      if (!r || !r.values) return;
      if (r.key === 'fav') return chanFav();
      var n = r.values.length, i = (r.at + (key === 'right' ? 1 : n - 1)) % n;
      var patch = { chanRow: r.key, opts: Object.assign({}, state.opts) };
      patch.opts[r.key] = r.opts ? r.opts[i] : i;
      if (r.key === 'subs') {                            // those of the choice before
        Object.assign(patch, { subtitle: null, said: [], soon: null });
        if (state.read) patch.read = Object.assign({}, state.read, { back: 0, auto: false });
      }
      setState(patch);
      if (r.key === 'audio') {
        chosen.audio = audioKey(state.tracks.audio[patch.opts.audio]);
        send('selectAudio', { index: patch.opts.audio });
      } else if (r.key === 'subs') {
        chosen.subs = patch.opts.subs === 0 ? null : state.tracks.subs[patch.opts.subs - 1].page || null;
        send('selectSubs', { index: patch.opts.subs === 0 ? null : patch.opts.subs - 1 });
      }
    }
    // What tells an audio track from the others in every list of its channel.
    function audioKey(a) { return a.pid !== undefined && a.pid !== null ? 'pid ' + a.pid : a.label; }
    // Where an entry of the list before is in the new one, -1: gone. By its page, else as DVB
    // subtitles that moved to another PID.
    function subsAt(list, old) {
      function find(same) { for (var i = 0; i < list.length; i++) if (same(list[i])) return i; return -1; }
      var i = find(function (s) { return s.page === old.page; });
      return i >= 0 || old.kind !== 'dvb' ? i : find(function (s) { return s.kind === 'dvb' && s.label === old.label && s.composition === old.composition && s.ancillary === old.ancillary; });
    }
    // Selects again what was chosen, as far as the list has it; a subtitle page may come with a
    // later, longer list.
    function chooseAgain(first) {
      var tr = state.tracks, opts = Object.assign({}, state.opts), i;
      for (i = 0; first && chosen.audio !== null && i < (tr.audio || []).length; i++) {
        if (audioKey(tr.audio[i]) === chosen.audio) { opts.audio = i; break; }
      }
      for (i = 0; chosen.subs !== null && !opts.subs && i < (tr.subs || []).length; i++) {
        if (tr.subs[i].page === chosen.subs) opts.subs = i + 1;
      }
      var was = state.opts;
      if (opts.audio === was.audio && opts.subs === was.subs) return;
      setState({ opts: opts });
      if (opts.audio !== was.audio) send('selectAudio', { index: opts.audio });
      if (opts.subs !== was.subs) send('selectSubs', { index: opts.subs - 1 });
    }
    function chanFav() {
      setState({ chanRow: 'fav' });
      toggleFav(channelOf(state.cur));
    }
    function chanOk() {
      var r = sel.chanRows(state)[sel.chanIndex(state)];
      if (r && r.key === 'ttx') return openTtx();
      if (r && r.key === 'read') return state.read ? close() : openRead();
      if (r && r.key === 'fav') return chanFav();
      close();
    }

    // ---- "Mitlesen": the subtitles as a running text beside a smaller picture ----
    // The best is one that has carried text, and of two the kind of the setting: as delivered
    // teletext, whose text takes the column's own breaks and letters.
    function readRank(t) { return (t.text === false ? 2 : 0) + ((t.kind === 'dvb') === state.set.readDvb ? 0 : 1); }
    // Chooses the subtitles unless the viewer did; again when a better one turns up in the list.
    function readPick() {
      var tr = state.tracks, subs = (tr && tr.channelId === state.tuned && tr.subs) || [], at = state.opts.subs - 1, best = at;
      if (!state.read || !state.read.auto) return;
      subs.forEach(function (t, i) { if (best < 0 || readRank(t) < readRank(subs[best])) best = i; });
      if (best === at) return;
      setState({ opts: Object.assign({}, state.opts, { subs: best + 1 }), subtitle: null, soon: null });
      send('selectSubs', { index: best });
    }
    function openRead() {
      var on = state.opts.subs > 0;
      clear('osd');
      setState({ overlay: null, osd: false, osdExt: false, read: { back: 0, ago: 0, auto: !on, was: on } });
      readPick();
    }
    function readClose() {
      var off = state.read && !state.read.was && state.opts.subs > 0;
      clear('read');
      setState({ read: null });
      if (!off) return;
      chosen.subs = null;
      setState({ opts: Object.assign({}, state.opts, { subs: 0 }), subtitle: null, said: [], soon: null });
      send('selectSubs', { index: null });
    }
    function readAt(id) {
      for (var i = state.said.length - 1; i >= 0; i--) if (state.said[i].id === id) return i;
      return -1;
    }
    // id 0: to now. The infobar lies over the text: it goes.
    function readTo(id) {
      clear('osd'); clear('read');
      readAgo(id);
      setState({ osd: false, osdExt: false });
      if (id) { readKey = nowFn(); later('read', 1000, readTick); }
    }
    function readAgo(id) {
      var c = state.said[readAt(id)];
      setState({ read: Object.assign({}, state.read, { back: c ? id : 0, ago: c ? Math.max(1, Math.round((nowFn() - c.at) / 1000)) : 0 }) });
    }
    function readTick() {
      if (!state.read || !state.read.back) return;
      if (nowFn() - readKey >= T.READ_BACK) return readTo(0);
      readAgo(state.read.back);
      later('read', 1000, readTick);
    }
    function readMove(key) {
      var n = state.said.length, at = state.read.back ? readAt(state.read.back) : n - 1;
      // down to the newest: at now again
      if (!n || (key === 'down' && at >= n - 2)) return readTo(0);
      readTo(state.said[Math.max(0, at + (key === 'down' ? 1 : -1))].id);
    }
    function readSet(patch) {
      var set = Object.assign({}, state.set, patch);
      setState({ set: set });
      storage.set(K_SETTINGS, set);
    }
    // The infobar (after a channel change) says that ► opens the channel menu, so it does.
    function readSize(key) {
      if (state.osd && key === 'right') return tvInfo();
      var n = Math.max(0, Math.min(READ_SIZES - 1, state.set.readSize + (key === 'right' ? 1 : -1)));
      if (n !== state.set.readSize) readSet({ readSize: n });
      if (state.read.back) readTo(state.read.back);
    }
    function readOk() { return state.read.back ? readTo(0) : readSet({ readAhead: !state.set.readAhead }); }

    // A subtitle as a part of the running text: { id, n (the engine's number of its last step), at (the
    // clock when it came), ended, whole (its lines on the screen), lines (those new with it), picture };
    // null: nothing to read in it.
    function cueOf(m) {
      var lib = readLib(), lines = m.cells && lib ? lib.linesOf(m.cells) : null;
      if (!m.picture && !(lines && lines.length)) return null;
      return { id: m.n, n: m.n, at: nowFn(), ended: false, whole: lines, lines: lines, picture: m.picture || null };
    }
    // What of a cue follows the last one, when that is still on the screen.
    function followed(c) {
      var last = state.said[state.said.length - 1];
      return c.whole && last && last.whole && !last.ended ? readLib().follow(last.whole, c.whole) : { lines: c.lines, grown: false };
    }
    function ended(said) {
      var last = said[said.length - 1];
      return last && !last.ended ? said.slice(0, -1).concat(Object.assign({}, last, { ended: true })) : said;
    }
    // `said` after a `subtitle` message
    function saidNow(m) {
      var said = state.said, last = said[said.length - 1];
      if (!m.cells && !m.picture) return ended(said);
      if (last && last.n === m.n) return said;             // the same one again, in another place
      var c = cueOf(m);
      if (!c) return ended(said);
      var f = followed(c);
      if (f.grown || !f.lines && !c.picture || f.lines && !f.lines.length) {
        // it says more in the last line, or nothing new
        return said.slice(0, -1).concat(Object.assign({}, last, { n: c.n, whole: c.whole, lines: f.grown ? last.lines.slice(0, -1).concat(f.lines) : last.lines }));
      }
      c.lines = f.lines;
      said = ended(said).concat(c);
      var bytes = 0, from = said.length;
      while (from > 0 && said.length - from < READ_KEEP) {
        if (said[from - 1].picture) said[from - 1].picture.regions.forEach(function (r) { bytes += r.pix.length; });
        if (bytes > READ_BYTES && from < said.length) break;
        from--;
      }
      return from ? said.slice(from) : said;
    }

    // ---- teletext ----
    // The pages are in the engine's store; the viewer (js/teletext/ttx.js) looks into it, keeps
    // page, focus and number entry, and changes in place. `state.ttx` is a new object whenever
    // something about them may be new, with what the store's own logic and the tests need of it.
    function ttxStore() { return engine && typeof engine.teletext === 'function' ? engine.teletext() : null; }
    function ttxSync(patch) {
      var v = ttxView, old = state.ttx || { status: 'wait', dark: false }, bar = v.bar();
      var next = {
        view: v, status: old.status, dark: old.dark, page: v.page, found: !!v.shown, focus: v.focus, bar: bar,
        entry: v.entry ? { digits: v.entry.digits.join(''), pos: v.entry.pos } : null, toc: v.toc
      };
      if (patch) Object.assign(next, patch);
      if (!(next.found && v.cells.flash)) { clear('ttx'); next.dark = false; } else if (timers.ttx === undefined) armFlash(next.dark);
      setState({ overlay: 'ttx', ttx: next });
    }
    function armFlash(dark) {
      later('ttx', dark ? T.TTX_DARK : T.TTX_LIGHT, function () { if (state.ttx) ttxSync({ dark: !dark }); });
    }
    function openTtx() {
      var lib = ttxLib();
      send('teletext', { on: true, page: TTX_START });
      var e = ttxStore();
      if (!lib || !e || !e.store) {
        send('teletext', { on: false });
        close();
        return toast('Teletext ist gerade nicht verfügbar');
      }
      ttxView = new lib.Viewer(e.store, TTX_START);
      ttxView.refresh(true);
      ttxClock = '';
      setState({ osd: false, osdExt: false, browse: null, digits: '' });
      ttxSync({ status: e.state === 'off' ? 'wait' : e.state });
    }
    function ttxKey(key) {
      if (!state.ttx) return;
      if (state.ttx.status === 'none' || state.ttx.status === 'error') {
        // a message in place of the page: OK is its button
        if (key === 'back' || (key === 'ok' && state.ttx.status === 'none')) return close();
        if (key !== 'ok') return;
        send('teletext', { on: true, page: ttxView.page });
        return ttxSync({ status: 'wait' });
      }
      var res = ttxView.key(/^d[0-9]$/.test(key) ? key.charAt(1) : key);
      if (res === 'close') return close();
      if (res) ttxSync();
    }
    function onTeletext(m) {
      if (!state.ttx) return;
      // the engine's state of now: an `off` of the channel before may still be on its way
      var e = ttxStore();
      if (!e || e.state === 'off' || !e.store) return close();
      var ticked = m.clock !== ttxClock;
      ttxClock = m.clock;
      ttxView.refresh(ticked);
      ttxSync({ status: e.state });
    }

    // The last channel, and the settings with it when none are stored: see `initialSet`.
    function saveLast() {
      storage.set(K_LAST, lastRef);
      if (!settingsStored) { settingsStored = true; storage.set(K_SETTINGS, state.set); }
    }

    function setMove(key) {
      var s = state, n = sel.setRows(s).length;
      setState({ setRow: (s.setRow + (key === 'down' ? 1 : n - 1)) % n });
    }
    function setChange(key) {
      var s = state, r = sel.setRows(s)[s.setRow];
      if (r.key === 'addr') return openAddr();
      if (r.key === 'about') return openAbout();
      if (r.key === 'reset') return openReset();
      var n = r.values.length, i = (sel.setIdx(s, r.key) + (key === 'left' ? -1 : 1) + n) % n;
      var set = Object.assign({}, s.set);
      set[r.key] = setFromIdx(r.key, i);
      var patch = { set: set };
      var tab = correctZapTab(set, s.zapTab, channelOf(s.tuned));
      if (tab !== s.zapTab) patch.zapTab = tab;
      setState(patch);
      storage.set(K_SETTINGS, set);
      if (r.key === 'separate' || r.key === 'netOrder' || r.key === 'radio') loadList();
      else if (r.key === 'buffer') send('init', initPayload());
      else if (r.key === 'readDvb') readPick();
      if (r.key === 'separate') toast(set.separate ? 'Senderliste wird neu geladen: HD und SD getrennt' : 'Senderliste wird neu geladen');
      if (r.key === 'netOrder') toast('Senderliste wird neu geladen');
    }

    function helpPage(key) {
      var n = HELP_PAGES.length, back = key === 'left' || key === 'up';
      setState({ helpPage: (state.helpPage + (back ? n - 1 : 1)) % n });
    }

    // ---- "Neu versuchen": the countdown in an error message ----
    // It runs exactly while a message that offers a new attempt is on the screen: an overlay
    // opened over it, the app hidden or the exit stop it, and it starts again from the same
    // step when the message is back. Called whenever one of these changes (setState).
    function armRetry() {
      clear('retry');
      var on = canRetry(state.error) && !state.overlay && !hidden && !exiting && !state.exited;
      setState({ retryIn: on ? RETRY_STEPS[Math.min(retries, RETRY_STEPS.length - 1)] : 0 });
      if (on) later('retry', 1000, retryTick);
    }
    function retryTick() {
      // it waits while a channel is being chosen (number, preview, a zap not tuned yet)
      var choosing = !!state.digits || !!state.browse || pendingHeld || timers.tune !== undefined;
      if (!choosing) {
        if (state.retryIn <= 1) return retry();
        setState({ retryIn: state.retryIn - 1 });
      }
      later('retry', 1000, retryTick);
    }
    // The same channel through the usual tune; without a channel list, or when that is what
    // failed, the list again.
    function retry() {
      var e = state.error, id = channelOf(state.tuned) ? state.tuned : null;
      retries++;
      if (e.list || !id) {
        setState({ error: null });
        loadList();
        toast('Senderliste wird neu geladen');
      }
      if (id && (!e.list || state.phase === 'error')) zapTo(id, true);
    }

    function exitOk() { return state.exitSel === 1 ? doExit() : close(); }

    // Actions of the key table (KEYMAP `act`), called as act(key, held).
    var ACT = {
      tvArrow: function (key, held) {
        var d = key === 'up' ? 1 : -1;
        return state.set.arrowZap ? step(d, held) : browseStep(d);
      },
      tvChannel: function (key, held) { return step(key === 'chup' ? 1 : -1, held); },
      tvInfo: tvInfo, tvOk: tvOk, tvBack: tvBack,
      lastChannel: lastChannel,
      digit: function (key) { return digit(key.charAt(1)); },
      openEpg: openEpg,
      openList: function () { return openList(); },
      openFavList: function () { return openList('fav'); },
      openAudio: function () { return openChan('audio'); },
      openSubs: function () { return openChan('subs'); },
      openSettings: openSettings,
      openExit: openExit,
      toggleDiag: toggleDiag,
      close: close,
      menuMove: function (key) { setState({ menuRow: (state.menuRow + (key === 'down' ? 1 : MENU.length - 1)) % MENU.length }); },
      menuOk: menuOk, menuToggle: menuToggle,
      pickDigit: pickDigit, pickPos: pickPos, pickType: pickType, pickOk: pickOk,
      addrDigit: addrDigit, addrPos: addrPos, addrType: addrType, addrOk: addrOk, addrBack: addrBack,
      listMove: listMove, listPage: listPage, listTab: listTab, listOk: listOk, listDigit: listDigit, listFav: listFav,
      epgMove: epgMove, epgPage: epgPage, epgTab: epgTab, epgPaneIn: epgPaneIn, epgPaneOut: epgPaneOut, epgProg: epgProg, epgOk: epgOk,
      chanMove: chanMove, chanChange: chanChange, chanOk: chanOk,
      chanAudio: function () { return chanTo('audio'); }, chanSubs: function () { return chanTo('subs'); },
      ttxKey: ttxKey,
      readMove: readMove, readSize: readSize, readOk: readOk, readClose: readClose,
      setMove: setMove, setChange: setChange,
      helpPage: helpPage, aboutClose: aboutClose,
      exitToggle: function () { setState({ exitSel: 1 - state.exitSel }); },
      exitOk: exitOk,
      resetToggle: function () { setState({ resetSel: 1 - state.resetSel }); },
      resetOk: function () { return state.resetSel === 1 ? doReset() : resetBack(); }, resetBack: resetBack,
      errorMove: errorMove, errorOk: errorOk,
      // a number entry or a preview goes first, as with Zurück in the picture
      errorClose: function () { return state.digits || state.browse ? tvBack() : setState({ error: null }); }
    };
    Object.keys(ROUTES).forEach(function (scr) {
      Object.keys(ROUTES[scr]).forEach(function (k) {
        if (typeof ACT[ROUTES[scr][k].act] !== 'function') throw new Error('key table: no action ' + ROUTES[scr][k].act);
      });
    });
    // With deps.exitApp the app should end now. If exitApp throws or returns false, or the app
    // is still visible after T.EXIT_WAIT, the exited screen appears instead, so the user is not
    // left with a black screen; any key restarts, also while waiting (`exiting`). The engine
    // answers `stop` with a `state` message, so `phase` cannot tell whether an exit is pending.
    function doExit() {
      clearAll();
      pendingHeld = false;
      send('stop', {});
      setState({ overlay: null, exited: !deps.exitApp, phase: 'off', osd: false, osdExt: false, browse: null, sweep: null, error: null, digits: '', subtitle: null, read: null, said: [], soon: null, toast: '' });
      if (!deps.exitApp) return;
      exiting = true;
      var ended;
      try { ended = deps.exitApp(); } catch (e) { ended = false; }
      if (ended === false) return setState({ exited: true });
      later('exit', T.EXIT_WAIT, function () {
        if (exiting && !hidden) setState({ exited: true });
      });
    }
    // The reset to the delivery state (js/reset.js, deps.reset). From here to the end of the page
    // the store stands still (`state.reset`): keys, engine messages, the app's visibility and
    // timers change nothing and store nothing, so that nothing comes back. deps.reset ends the
    // stream and removes what is kept; then the page is loaded again and starts like the first
    // time. When something could not be removed, the viewer is told what before that.
    function doReset() {
      clearAll();
      pendingHeld = false;
      heldList = null;
      setState({ reset: { phase: 'run', failed: [] }, phase: 'off', osd: false, osdExt: false, browse: null, sweep: null, error: null, retryIn: 0, digits: '', subtitle: null, radiotext: null, toast: '' });
      var p;
      try { p = Promise.resolve(deps.reset ? deps.reset() : { failed: ['settings', 'epg', 'logos', 'service'] }); } catch (e) { p = Promise.reject(e); }
      p.then(function (r) { resetDone((r && r.failed) || []); }, function () { resetDone(['settings', 'epg', 'logos', 'service']); });
    }
    function resetDone(failed) {
      if (destroyed) return;
      if (failed.length) return setState({ reset: { phase: 'failed', failed: failed } });
      reload();
    }
    // The page again. When it is still here a while later, the viewer is told what to do.
    function reload() {
      setState({ reset: { phase: 'run', failed: [] } });
      var ok = false;
      try { ok = deps.reload ? deps.reload() !== false : false; } catch (e) { ok = false; }
      if (!ok) return setState({ reset: { phase: 'stay', failed: [] } });
      later('reset', T.RELOAD_WAIT, function () { setState({ reset: { phase: 'stay', failed: [] } }); });
    }
    function restart() {
      clear('exit');
      exiting = false;
      setState({ exited: false, phase: 'idle' });
      armClock();
      if (!resume() && !Object.keys(state.channels).length) loadList();   // ended from the message about a missing list
    }
    // Back after a hide or an exit: the tuned channel again. When a channel list that arrived
    // meanwhile put a channel in the infobar without tuning it (none was tuned yet, or the tuned
    // one is not in that list), that one.
    function resume() {
      var id = channelOf(state.tuned) ? state.tuned : state.cur;
      if (id) zapTo(id);
      return id;
    }
    // ◄ ► between the buttons of the message (no wrap). A message without a choice leaves them to
    // the picture. A preview ends, so that OK means the button.
    function errorMove(key) {
      var n = state.error.buttons.length;
      if (n < 2) return ACT[ROUTES.tv[key].act](key);
      if (state.browse) { clear('osd'); setState({ browse: null, osd: false, osdExt: false }); }
      setState({ errSel: Math.max(0, Math.min(n - 1, state.errSel + (key === 'right' ? 1 : -1))) });
    }
    function errorOk() {
      if (state.digits) return commitDigits();
      if (state.browse) return zapTo(state.browse);
      switch (state.error.buttons[state.errSel]) {
        case 'retry': return retry();
        case 'exit': return doExit();
        // a message that also offers a new attempt stays under the settings and goes on after them
        case 'settings': return setState({ error: canRetry(state.error) ? state.error : null, overlay: 'settings', setRow: 0 });
        default: return setState({ error: null });
      }
    }
    function keyUp(key) {
      if (!pendingHeld) return;
      if (key && key !== 'chup' && key !== 'chdown' && key !== 'up' && key !== 'down') return;
      pendingHeld = false;
      lastStep = nowFn();
      if (state.cur) tune(state.cur);
    }

    // ---- settings that talk to the engine ----
    function setBox(value) {
      var box = String(value || '').trim();
      var changed = box !== (state.set.box || '');
      var set = Object.assign({}, state.set, { box: box });
      setState({ set: set });
      storage.set(K_SETTINGS, set);
      send('init', initPayload());
      // another box has another list; an unchanged address only retries a list that is missing
      if (changed || !Object.keys(state.channels).length) loadList();
    }

    // ---- clock ----
    function tick() { setState({ now: nowFn() }); }
    // From outside (shell after a pause, setVisible): timers may have been held back while the
    // app was hidden, so the minute timer is re-armed from the new time.
    function retick() {
      tick();
      if (started && !state.exited && !exiting) armClock();
    }
    function armClock() {
      var n = nowFn();
      later('clock', 60000 - (n % 60000) + 20, function () { tick(); armClock(); });
    }

    // ---- engine messages ----
    function forThisChannel(id) { return !id || !state.tuned || id === state.tuned; }

    // The stored favourites and last channel against a new channel list (rule: store.js
    // resolveRefs, docs/ui-store.md). Updates and writes `favRefs` and `lastRef`; returns the
    // favourites that are in the list (the same object as before when nothing changed) and the
    // id of the last channel in the list (or null).
    function mapStored(channels) {
      var ctx = { count: false, radio: !!state.set.radio, separate: !!state.set.separate };
      var out = { favs: state.favs, last: null };
      if (!channels.length) return out;
      ctx.count = !listCounted;   // an empty list says nothing about the channels
      listCounted = true;
      var res = P.resolveRefs(favRefs, channels, ctx);
      favRefs = res.refs;
      if (res.changed) storage.set(K_FAVS, favRefs);
      var favs = {}, same = true;
      res.matched.forEach(function (x) { favs[x.channel.id] = true; });
      Object.keys(favs).forEach(function (id) { if (!state.favs[id]) same = false; });
      Object.keys(state.favs).forEach(function (id) { if (!favs[id]) same = false; });
      if (!same) out.favs = favs;
      if (lastRef) {
        var lr = P.resolveRefs([lastRef], channels, { radio: ctx.radio, separate: ctx.separate });
        if (lr.matched.length) {
          out.last = lr.matched[0].channel.id;
          if (lr.changed) { lastRef = lr.refs[0]; goodRef = lastRef; saveLast(); }
        }
      }
      return out;
    }
    // The list that comes after a finished "Programmdaten laden" has another order: it waits while
    // an overlay is open or a number is typed (batch() applies it after that). Any other list is
    // applied at once, and drops one that waits.
    function onChannels(m) {
      var after = listAsked && !!m.order;
      listAsked = false;
      heldList = null;
      if (after) m = Object.assign({}, m, { order: Object.assign({ loaded: true }, m.order) });
      if (after && listInUse()) heldList = m; else applyChannels(m);
    }
    function applyChannels(m) {
      heldList = null;
      var byId = {}, i;
      for (i = 0; i < m.channels.length; i++) byId[m.channels[i].id] = m.channels[i];
      var lists = Object.assign({ all: [], hd: [], sd: [], radio: [] }, m.lists);
      var found = mapStored(m.channels);
      // a list on the screen may come back in another order: its cursor stays on the channel
      var o = state.overlay, open = o === 'list' || o === 'favedit' ? sel.listFor(state, state.listTab)[state.listCur] :
        o === 'epg' ? sel.epgList(state)[state.epgCur] : null;
      setState({ channels: byId, lists: lists, favs: found.favs, order: m.order || null });
      // the list is there: a message that it is missing is over
      if (state.error && state.error.list) { retries = 0; setState({ error: null }); }
      var s = state;
      var target = s.tuned && byId[s.tuned] ? s.tuned : null;
      if (!target) {
        target = found.last;
        if (!target) { var v = sel.visible(s); target = v.length ? v[0].id : null; }
      }
      var tab = correctZapTab(s.set, s.zapTab, byId[target]);
      var patch = { zapTab: tab };
      if (s.cur && !byId[s.cur]) patch.cur = s.tuned && byId[s.tuned] ? s.tuned : null;
      if (s.browse && !byId[s.browse]) patch.browse = null;
      if (s.prev && !byId[s.prev]) patch.prev = null;
      if ((s.overlay === 'chan' || s.overlay === 'ttx') && !byId[s.cur]) patch.overlay = null;
      if (s.overlay === 'list' || s.overlay === 'favedit') {
        var tabs = sel.tabs(s.set);
        var lt = s.overlay === 'favedit' || tabs.indexOf(s.listTab) >= 0 ? s.listTab : tabs[0];
        var ll = sel.listFor(state, lt);
        patch.listTab = lt;
        var li = open ? indexOfId(ll, open.id) : -1;
        patch.listCur = li >= 0 ? li : Math.max(0, Math.min(s.listCur, ll.length - 1));
      }
      if (s.overlay === 'epg') {
        // the guide keeps its list while that exists; the cursor is clamped when it is drawn
        if (sel.tabs(s.set).indexOf(s.epgTab) < 0) { patch.epgTab = sel.tabs(s.set)[0]; patch.epgCur = 0; }
        else if (open && indexOfId(sel.epgList(state), open.id) >= 0) patch.epgCur = indexOfId(sel.epgList(state), open.id);
        patch.epgPane = false;
        patch.epgProg = 0;
      }
      setState(patch);
      if (target && target !== state.tuned && !hidden && !state.exited) zapTo(target);
      else if (target && !state.cur) setState({ cur: target });
    }
    function onState(m) {
      if (!forThisChannel(m.channelId)) return;
      if (m.phase === 'playing' && channelOf(state.tuned)) {
        goodRef = P.refOf(channelOf(state.tuned), state.set.separate);
        if (!lastRef || lastRef.id !== goodRef.id) { lastRef = goodRef; saveLast(); }
      }
      var patch = { phase: m.phase };
      if (m.phase !== 'playing') Object.assign(patch, { subtitle: null, said: ended(state.said), soon: null });
      if (m.phase === 'playing') {
        retries = 0;
        patch.lastError = null;
        // the engine brought the channel back by itself: nothing to try again
        if (canRetry(state.error) && !state.error.list) patch.error = null;
      }
      if ((m.phase === 'tuning' || m.phase === 'waitPsi' || m.phase === 'waitKeyframe' || m.phase === 'playing') && state.error && state.error.code === 'NETWORK_DOWN') {
        patch.error = null;
        setState(patch);
        return toast('Verbindung wiederhergestellt');
      }
      setState(patch);
    }
    function onTracks(m) {
      if (!forThisChannel(m.channelId)) return;
      // the same tune's list with a subtitle page more or a changed entry: what was chosen stays
      if (m.update) {
        var old = state.tracks && state.tracks.subs ? state.tracks.subs[state.opts.subs - 1] : null, at = old ? subsAt(m.subs || [], old) : -1;
        // DVB subtitles that moved to another PID have another page, and one that is gone moves the rest
        if (at >= 0 && chosen.subs === old.page) chosen.subs = m.subs[at].page;
        setState({ tracks: m, opts: at + 1 === state.opts.subs ? state.opts : Object.assign({}, state.opts, { subs: at + 1 }) });
        chooseAgain(false);
        return readPick();
      }
      setState({ tracks: m, subtitle: null, soon: null, opts: Object.assign({}, state.opts, { audio: 0, subs: 0 }) });
      chooseAgain(true);
      readPick();
    }
    // What the chosen subtitles show from now on (neither cells nor a picture: nothing).
    function ofChoice(m) {
      var now = state.tracks && state.tracks.subs ? state.tracks.subs[state.opts.subs - 1] : null;
      return forThisChannel(m.channelId) && !!now && !(m.page && now.page && m.page !== now.page);
    }
    function onSubtitle(m) {
      if (!ofChoice(m)) return;                          // of a choice before
      setState({ subtitle: m.cells || m.picture || null, said: saidNow(m), soon: state.soon && state.soon.n === m.n ? null : state.soon });
      if (!m.error) return;
      chosen.subs = null;
      setState({ opts: Object.assign({}, state.opts, { subs: 0 }) });
      toast('Die Untertitel kommen gerade nicht an');
    }
    // The next one, which waits for its picture.
    function onSubtitleNext(m) {
      if (!ofChoice(m)) return;
      var c = m.cells || m.picture ? cueOf(m) : null, f = c ? followed(c) : null;
      // one that only makes the last line longer is not shown early; it would stand there twice
      if (c && f.grown) c = null;
      else if (c && f.lines && f.lines.length) c.lines = f.lines;
      setState({ soon: c });
    }
    function onFirstFrame(m) {
      if (!forThisChannel(m.channelId)) return;
      setState({ zap: { ms: m.zapMs, same: !!m.sameMux, method: m.method } });
    }
    function onEpg(m) {
      var epg = Object.assign({}, state.epg);
      epg[m.channelId] = { status: m.status, events: m.events || [] };
      setState({ epg: epg });
    }
    function onSignal(m) { setState({ signal: m }); }
    function onRadiotext(m) {
      if (!forThisChannel(m.channelId)) return;
      setState({ radiotext: m.text ? { text: m.text, title: m.title, artist: m.artist } : null });
    }
    function onStats(m) {
      setState({ stats: m, loss: m.rtpLoss });
      if (m.rtpLoss >= LOSS_TOAST_THRESHOLD && !lossShown) {
        lossShown = true;
        // not the setting "Puffer": it bridges data that comes late; a lost RTP packet is not sent again
        toast('Datenverluste im Netz erkannt – ein LAN-Kabel oder besseres WLAN kann helfen');
      }
    }
    function onError(m) {
      if (m.channelId && state.tuned && m.channelId !== state.tuned) return;
      // An encrypted or unplayable channel must not become the start channel (the same error box
      // at every start): the stored last channel goes back to the last one that played. Errors
      // that pass (no free receiver, network, no data) leave it.
      // An entry without a name that brings no data is the same case.
      var ch = m.channelId && Object.prototype.hasOwnProperty.call(state.channels, m.channelId) ? state.channels[m.channelId] : null;
      var nameless = m.code === 'NO_DATA' && !!ch && isNamelessEntry(ch.name);
      if ((PERMANENT_ERRORS[m.code] === true || nameless) && m.channelId && m.channelId === state.tuned && goodRef && goodRef.id !== state.tuned &&
          lastRef && lastRef.id === state.tuned) {
        lastRef = goodRef;
        saveLast();
      }
      // `phase` is not touched: playback errors are followed by `state {phase:'error'}`, list and
      // box errors are not (a channel may keep playing).
      var list = !m.channelId && LIST_ERRORS[m.code] === true;
      var patch = { error: errorInfo(m.code, m.detail, nameless, list, !Object.keys(state.channels).length), errSel: 0, sweep: null };
      // for the technical page: the message may be closed before anyone looks there
      patch.lastError = patch.error;
      if (CLOSED_BY_ERROR[state.overlay]) { patch.overlay = null; patch.pick = null; }
      setState(patch);
    }
    // The engine found the box at another address (it asked the home network after the channel
    // list did not come) and uses that one from now on: the setting follows, so the next
    // start asks there at once. The list of that box comes with the next `channels`.
    function onBox(m) {
      var address = String(m.address || '').trim();
      if (!homeIpv4(address)) return;
      var set = Object.assign({}, state.set, { box: address === DEFAULT_BOX ? '' : address });
      setState({ set: set, error: null });
      storage.set(K_SETTINGS, set);
      toast((String(m.name || '').trim() || 'FRITZ!Box') + ' gefunden unter ' + address);
    }
    function onSweepProgress(m) {
      if (m.done) {
        setState({ sweep: null });
        // total 0: nothing was due; index < total: the engine ended it with multiplexes left
        toast(m.total === 0 ? 'Programmdaten sind aktuell' : m.index < m.total ? 'Programmdaten nur zum Teil geladen' : 'Programmdaten geladen');
        // The load may have brought the channel numbers the setting "Reihenfolge" waited for: the
        // list again, unless one is open (then with the next start). Not after a load that ended
        // early: the box may not answer.
        if (m.index >= m.total && state.set.netOrder && state.order && !state.order.applied && !state.overlay) loadList(true);
        return;
      }
      setState({ sweep: { index: m.index, total: m.total, mux: m.mux, reason: m.reason } });
    }

    var ENGINE_HANDLERS = {
      channels: onChannels, state: onState, tracks: onTracks, firstFrame: onFirstFrame, epg: onEpg,
      signal: onSignal, stats: onStats, error: onError, sweepProgress: onSweepProgress, box: onBox, teletext: onTeletext, radiotext: onRadiotext, subtitle: onSubtitle, subtitleNext: onSubtitleNext
    };

    // ---- public API ----
    var api = {
      getState: function () { return state; },
      subscribe: function (fn) {
        subscribers.push(fn);
        return function () {
          var i = subscribers.indexOf(fn);
          if (i >= 0) subscribers.splice(i, 1);
        };
      },
      press: function (key, held) { if (!destroyed) batch(function () { press(key, !!held); }); },
      keyUp: function (key) { if (!destroyed && !state.reset) batch(function () { keyUp(key); }); },
      start: function () {
        if (started || destroyed) return;
        started = true;
        batch(function () {
          if (engine) {
            Object.keys(ENGINE_HANDLERS).forEach(function (type) {
              handlers[type] = function (payload) { if (!destroyed && !state.reset) batch(function () { ENGINE_HANDLERS[type](payload); }); };
              engine.on(type, handlers[type]);
            });
          }
          setState({ now: nowFn() });
          armClock();
          send('init', initPayload());
          loadList();
        });
      },
      destroy: function () {
        if (destroyed) return;
        destroyed = true;
        clearAll();
        if (engine) Object.keys(handlers).forEach(function (type) { engine.off(type, handlers[type]); });
        handlers = {};
        subscribers = [];
      },
      // App went to background (false) or foreground (true).
      setVisible: function (visible) {
        if (destroyed || state.reset) return;
        batch(function () {
          if (!visible) {
            if (hidden) return;
            hidden = true;
            clear('tune'); clearDigits(); pendingHeld = false;
            // the engine forgets the teletext pages; the return begins with the infobar
            if (state.overlay === 'ttx') close();
            send('stop', {});
            setState({ phase: 'idle', sweep: null, digits: '', radiotext: null, subtitle: null, said: ended(state.said), soon: null });
            armRetry();
          } else {
            if (!hidden) return;
            hidden = false;
            retick();
            if (exiting) restart();   // the app was not ended but came back: play again
            else if (!state.exited) resume();
            armRetry();   // a message still there (no channel yet) goes on counting
          }
        });
      },
      tick: function () { if (!destroyed && !state.reset) batch(retick); },
      // Logos that the loader (js/logos.js) has finished: { key: { u, s, p } }, merged into `logos`.
      setLogos: function (patch) {
        if (destroyed || state.reset || !patch) return;
        var next = null, k;
        for (k in patch) {
          var a = state.logos[k], b = patch[k];
          if (a && b && a.u === b.u && a.s === b.s && a.p === b.p) continue;
          if (!next) next = Object.assign({}, state.logos);
          next[k] = b;
        }
        if (next) setState({ logos: next });
      },
      zapTo: function (id) { if (!destroyed && !state.reset) batch(function () { zapTo(id); }); },
      // Set the box address (text entry is done by the shell); sends `init`.
      setBox: function (value) { if (!destroyed && !state.reset) batch(function () { setBox(value); }); },
      // selectors bound to the current state
      tabs: function (set) { return sel.tabs(set || state.set); },
      tabLabel: sel.tabLabel,
      tabSource: sel.tabSource,
      visible: function () { return sel.visible(state); },
      listFor: function (tab) { return sel.listFor(state, tab); },
      zapList: function () { return sel.zapList(state); },
      zapListTab: function () { return sel.zapListTab(state); },
      epgList: function () { return sel.epgList(state); },
      programmes: function (channel, n) { return sel.programmes(state, channel, n); },
      chanRows: function () { return sel.chanRows(state); },
      chanIndex: function () { return sel.chanIndex(state); },
      subtitle: function () { return sel.subtitle(state); },
      reading: function () { return sel.reading(state); },
      readView: function () { return state.read ? sel.readView(state) : null; },
      setRows: function () { return sel.setRows(state); },
      setIdx: function (key) { return sel.setIdx(state, key); },
      screen: function () { return sel.screen(state); },
      resetView: function () { return sel.resetView(state); },
      menuRows: function () { return sel.menuRows(state); },
      pickMatch: function () { return sel.pickMatch(state); },
      addrCheck: function () { return sel.addrCheck(state); }
    };
    return api;
  }

  createStore.selectors = sel;
  createStore.fmtTime = fmtTime;
  createStore.errorInfo = errorInfo;
  createStore.VERSION = APP_VERSION;
  createStore.TIMINGS = T;
  createStore.RETRY_STEPS = RETRY_STEPS;
  createStore.LIST_PAGE = LIST_PAGE;
  createStore.GUIDE_PAGE = GUIDE_PAGE;
  createStore.GUIDE_PROGS = GUIDE_PROGS;
  createStore.LOSS_TOAST_THRESHOLD = LOSS_TOAST_THRESHOLD;
  createStore.BASE_KEYS = BASE_KEYS;
  createStore.DEFAULT_BOX = DEFAULT_BOX;
  createStore.KEYS = KEYS;
  createStore.SCREENS = SCREENS;
  createStore.KEYMAP = KEYMAP;
  createStore.MENU = MENU;
  createStore.keyHelp = keyHelp;
  createStore.keysLabel = keysLabel;
  createStore.HELP_PAGES = HELP_PAGES;

  FTV.createStore = createStore;
  FTV.selectors = sel;
  FTV.fmtTime = fmtTime;

  if (typeof module !== 'undefined' && module.exports) module.exports = createStore;
})(typeof self !== 'undefined' ? self : this);
