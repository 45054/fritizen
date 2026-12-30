// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen mock engine: implements docs/engine-interface.md with the data and the timing of
// the design mockup's simulation, so the interface can be built and tested
// without a TV or a FRITZ!Box. Classic script (global namespace FTV), also loadable in Node.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  // ---------------------------------------------------------------- data (from the mockup)

  var MUX = {
    A: '330/dvbc/256qam/6900', B: '450/dvbc/256qam/6900', C: '338/dvbc/256qam/6900',
    D: '362/dvbc/256qam/6900', E: '426/dvbc/256qam/6900', F: '434/dvbc/256qam/6900',
    G: '442/dvbc/256qam/6900', H: '538/dvbc/256qam/6900', S: '113/dvbc/64qam/6900',
    R: '346/dvbc/256qam/6900', Q: '354/dvbc/256qam/6900'
  };

  // [num, name, short, kind ('sddup' = SD duplicate of an HD channel), mux letter, genre, encrypted]
  var RAW = [
    [1, 'Das Erste HD', 'ERSTE', 'hd', 'A', 'pub'], [2, 'ZDF HD', 'ZDF', 'hd', 'B', 'pub'],
    [3, '3sat HD', '3sat', 'hd', 'B', 'pub'], [4, 'arte HD', 'arte', 'hd', 'A', 'pub'],
    [5, 'KiKA HD', 'KiKA', 'hd', 'B', 'kids'], [6, 'phoenix HD', 'phoenix', 'hd', 'A', 'pub'],
    [7, 'ZDFinfo HD', 'ZDFinfo', 'hd', 'B', 'pub'], [8, 'zdf_neo HD', 'neo', 'hd', 'B', 'pub'],
    [9, 'tagesschau24 HD', 'ts24', 'hd', 'A', 'pub'], [10, 'ONE HD', 'ONE', 'hd', 'A', 'pub'],
    [11, 'WDR HD Köln', 'WDR', 'hd', 'C', 'pub'], [12, 'NDR FS HH HD', 'NDR', 'hd', 'C', 'pub'],
    [13, 'BR Fernsehen Süd HD', 'BR', 'hd', 'C', 'pub'], [14, 'hr-fernsehen HD', 'hr', 'hd', 'C', 'pub'],
    [15, 'MDR Sachsen HD', 'MDR', 'hd', 'D', 'pub'], [16, 'rbb Berlin HD', 'rbb', 'hd', 'D', 'pub'],
    [17, 'SWR BW HD', 'SWR', 'hd', 'D', 'pub'], [18, 'RTL Television', 'RTL', 'sd', 'E', 'priv'],
    [19, 'Sat.1', 'SAT.1', 'sd', 'F', 'priv'], [20, 'ProSieben', 'Pro7', 'sd', 'F', 'priv'],
    [21, 'VOX', 'VOX', 'sd', 'E', 'priv'], [22, 'Kabel Eins', 'kabel1', 'sd', 'F', 'priv'],
    [23, 'RTLZWEI', 'RTL2', 'sd', 'E', 'priv'], [24, 'SUPER RTL', 'SRTL', 'sd', 'E', 'kids'],
    [25, 'sixx', 'sixx', 'sd', 'F', 'priv'], [26, 'DMAX', 'DMAX', 'sd', 'G', 'priv'],
    [27, 'TELE 5', 'TELE 5', 'sd', 'G', 'priv'], [28, 'RTL HD', 'RTL', 'hd', 'H', 'priv', true],
    [29, 'ProSieben HD', 'Pro7', 'hd', 'H', 'priv', true],
    [101, 'Das Erste', 'ERSTE', 'sddup', 'S', 'pub'], [102, 'ZDF', 'ZDF', 'sddup', 'S', 'pub'],
    [103, 'arte', 'arte', 'sddup', 'S', 'pub'],
    [201, 'Dlf', 'Dlf', 'radio', 'R', 'radio'], [202, 'Dlf Kultur', 'Dlf K', 'radio', 'R', 'radio'],
    [203, 'WDR 2', 'WDR 2', 'radio', 'R', 'radio'], [204, '1LIVE', '1LIVE', 'radio', 'Q', 'radio'],
    [205, 'BAYERN 3', 'B3', 'radio', 'Q', 'radio'], [206, 'SWR3', 'SWR3', 'radio', 'Q', 'radio'],
    [207, 'NDR 2 NDS', 'NDR 2', 'radio', 'R', 'radio'], [208, 'hr3', 'hr3', 'radio', 'Q', 'radio']
  ];

  // Title, description and, for some, the marks (`marks` of an `epg` event).
  var POOLS = {
    pub: [['Nachrichten', 'Meldungen aus Deutschland und der Welt, anschließend das Wetter.', { subs: true, genre: 0x20 }], ['Magazin am Abend', 'Hintergründe und Gespräche zu den Themen des Tages.', { subs: true }], ['Dokumentation: Küsten im Norden', 'Eine Reise entlang von Watt, Dünen und Steilküsten.', { subs: true, ad: true, genre: 0x91 }], ['Krimi: Spur im Hafen', 'Eine Kommissarin ermittelt nach einem Fund im Containerhafen.', { subs: true, ad: true, surround: true, age: 12, genre: 0x11 }], ['Wetter', 'Die Aussichten für die nächsten Tage.'], ['Reportage: Nachtschicht', 'Menschen, die arbeiten, wenn andere schlafen.', { subs: true, genre: 0x80 }], ['Spielfilm: Der lange Sommer', 'Drama über drei Geschwister und ein Erbe am See.', { subs: true, ad: true, surround: true, age: 6, genre: 0x10 }], ['Wissen kompakt', 'Alltagsfragen, wissenschaftlich beantwortet.', { subs: true, genre: 0x90 }], ['Kulturzeit', 'Ausstellungen, Bücher und Bühnen der Woche.', { genre: 0x70 }], ['Tierdoku: Wildes Land', 'Füchse, Biber und Kraniche im Lauf eines Jahres.', { subs: true, ad: true, genre: 0x91 }]],
    kids: [['Trickfilm', 'Zeichentrick für Kinder ab vier Jahren.', { subs: true, genre: 0x55 }], ['Wissen für Kinder', 'Warum ist der Himmel blau? Antworten zum Mitmachen.', { subs: true, genre: 0x50 }], ['Abenteuer im Wald', 'Zwei Freunde bauen ein Baumhaus.', { subs: true, ad: true, age: 6, genre: 0x50 }], ['Gute-Nacht-Geschichte', 'Eine kurze Geschichte vor dem Schlafengehen.'], ['Basteln mit Lea', 'Heute: Laternen aus Papier.']],
    priv: [['Serie: Familienalltag', 'Chaos am Frühstückstisch.', { genre: 0x15 }], ['Show: Das große Quiz', 'Kandidaten raten um den Wochengewinn.', { genre: 0x31 }], ['Spielfilm: Nachtfahrt', 'Thriller um einen Taxifahrer und einen geheimnisvollen Fahrgast.', { age: 16, genre: 0x10 }], ['Doku-Soap: Umzug aufs Land', 'Eine Familie verlässt die Großstadt.'], ['Nachrichten', 'Kurz und kompakt.'], ['Comedy am Abend', 'Stand-up aus der Hauptstadt.', { genre: 0x30 }], ['Magazin: Auto und Technik', 'Tests, Tipps und Neuheiten.']],
    radio: [['Musik am Abend', 'Pop und Rock aus fünf Jahrzehnten.'], ['Nachrichten', 'Stündlich das Wichtigste.'], ['Hörspiel', 'Ein Krimi in drei Akten.'], ['Konzert', 'Mitschnitt aus der Philharmonie.', { genre: 0x62 }], ['Nachtmix', 'Elektronische Musik bis zum Morgen.']]
  };
  // The operator's channel numbers, for a list asked for by them (`numbers`): known once every
  // multiplex was read; a channel that is not here has none and comes last.
  var NET_NUMBERS = {
    'Das Erste HD': 1, 'ZDF HD': 2, 'RTL HD': 3, 'ProSieben HD': 5, 'rbb Berlin HD': 39, 'MDR Sachsen HD': 41, 'WDR HD Köln': 44,
    'NDR FS HH HD': 45, 'BR Fernsehen Süd HD': 46, 'SWR BW HD': 47, 'hr-fernsehen HD': 48, 'arte HD': 50, 'zdf_neo HD': 51,
    'ZDFinfo HD': 52, '3sat HD': 53, 'ONE HD': 54, 'KiKA HD': 60, 'phoenix HD': 80, 'tagesschau24 HD': 82,
    'RTL Television': 302, 'Sat.1': 303, 'ProSieben': 304, 'VOX': 305, 'RTLZWEI': 306, 'Kabel Eins': 307, 'SUPER RTL': 308,
    'DMAX': 309, 'sixx': 311, 'BAYERN 3': 602, 'hr3': 610, 'NDR 2 NDS': 622, 'SWR3': 646, '1LIVE': 651, 'WDR 2': 652,
    'Dlf Kultur': 660, 'Dlf': 661
  };
  var DURS = [30, 45, 15, 60, 90, 25, 50, 20, 40];

  var MUX_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'S', 'R', 'Q'];
  var GROUP = ['A', 'B', 'C', 'D'];     // multiplexes that also broadcast now/next of each other

  var DELAY_SAME = 480;
  var DELAY_OTHER = 880;
  var DELAY_JITTER = 380;
  var GONE_AFTER = 3000;     // a tune while the box is away (scenario 'gone') ends after this long
  var DELAY_STABLE = 450;
  var DELAY_CHANNELS = 150;
  var SWEEP_STEP = 900;
  var NET_RECOVERY = 3500;
  var EPG_TICK = 30000;
  var STATS_TICK = 1000;
  var LOSS_PER_TICK = 37;               // the mockup's packet-loss figure
  // Optional `stats` fields the real engine sends (docs/engine-interface.md): a short delivery
  // pause every PAUSE_EVERY ticks, a player hold per lossy tick, the buffer by profile, and
  // the relay service's run time and processor use.
  var PAUSE_EVERY = 23;
  var PAUSE_MS = 140;
  var HOLD_MS = 180;
  var BUFFER_MS = { fast: 1000, stable: 2000 };   // as the real engine's config.bufferMs

  var KBPS = { hd: 9800, sd: 3600, radio: 300 };
  var METHOD_SAME = 'PLAY mit neuen PIDs (Session bleibt)';
  var METHOD_OTHER = 'TEARDOWN → SETUP → PLAY';

  // Build the channel identity like a real stream URL query (channel_core/README.md). PIDs are derived
  // from the channel number, so ids are unique and stable.
  function buildId(num, kind, mux) {
    var m = mux.split('/');
    var base = 100 + num * 10;
    var pids = [0, 16, 17, 18, 20, base, base + 1, base + 2];     // SI, PMT, video/audio
    if (kind === 'hd') pids.push(base + 3, base + 4, base + 5);   // AC3, DVB subtitles, teletext
    else if (kind === 'sd') pids.push(base + 3);                  // teletext
    else pids = [0, 16, 17, 18, 20, base, base + 1];              // radio: PMT, audio
    return 'avm=1&freq=' + m[0] + '&bw=8&msys=' + m[1] + '&mtype=' + m[2] + '&sr=' + m[3] +
      '&specinv=0&pids=' + pids.join(',');
  }

  function buildTable() {
    var table = [];
    var i;
    for (i = 0; i < RAW.length; i++) {
      var r = RAW[i];
      var dup = r[3] === 'sddup';
      var kind = dup ? 'sd' : r[3];
      table.push({
        num: r[0], name: r[1], short: r[2], kind: kind, dup: dup, muxL: r[4], mux: MUX[r[4]],
        genre: r[5], enc: !!r[6], id: buildId(r[0], kind, MUX[r[4]])
      });
    }
    return table;
  }

  var TABLE = buildTable();
  var BY_ID = {};
  var BY_NUM = {};
  TABLE.forEach(function (c) { BY_ID[c.id] = c; BY_NUM[c.num] = c; });

  // `logos`: the logo names (js/logo-names.js) or null.
  function publicChannel(c, logos) {
    return { id: c.id, num: c.num, name: c.name, short: c.short, kind: c.kind, mux: c.mux, enc: c.enc,
      logo: logos ? logos.candidates(c.name, c.kind) : [] };
  }

  // Public channels with the operator's numbers, in their order, the others from the next hundred on.
  function byNetNumber(chans) {
    var next = 701;
    chans.forEach(function (c) { c.num = NET_NUMBERS[c.name] || next++; });
    return chans.sort(function (a, b) { return a.num - b.num; });
  }

  // Programmes the way the mockup's progs() generates them: deterministic per channel and clock.
  function progs(c, n, now) {
    var pool = POOLS[c.genre];
    var d0 = new Date(now);
    d0.setHours(0, 0, 0, 0);
    var t = d0.getTime() - 6 * 3600000 + ((c.num * 7) % 25) * 60000;
    var i = c.num % pool.length;
    var j = c.num % DURS.length;
    var guard = 0;
    var out = [];
    while (out.length < n && guard++ < 400) {
      var end = t + DURS[j % DURS.length] * 60000;
      if (end > now) {
        var p = pool[i % pool.length], e = { start: t, end: end, title: p[0], desc: p[1] };
        if (p[2]) e.marks = p[2];
        out.push(e);
      }
      t = end;
      i++;
      j++;
    }
    return out;
  }

  // Channels whose list of streams names no subtitle page: the pages are found a moment after the
  // picture, [page, language, whether it carries text]. The first text of a page comes later still.
  var SUBS_FOUND = {
    'ZDF HD': [['777', '', true]],
    'arte HD': [['150', '', false], ['151', '', false], ['888', 'fra', true]]
  };
  function subtitleTrack(page, lang, text) {
    var name = { deu: 'Deutsch', fra: 'Französisch' }[lang] || '';
    return { kind: 'teletext', lang: lang, langName: name, label: (name ? name + ' · ' : '') + 'Teletext ' + page, page: page, text: text };
  }

  // DVB subtitles beside the teletext page: one that shows something, one that has not yet.
  var DVB_SUBS = {
    'KiKA HD': [dvbTrack(5101, 'deu', 'Deutsch', true), dvbTrack(5102, 'deu', 'Deutsch · für Hörgeschädigte', false)]
  };
  function dvbTrack(pid, lang, label, text) {
    return { kind: 'dvb', lang: lang, langName: { deu: 'Deutsch' }[lang] || '', label: label, page: pid + ':1:1', text: text };
  }

  // a TV channel without teletext
  var NO_TELETEXT = { 'TELE 5': true };
  // channels whose teletext has more pages and the TOP tables that list them
  var TOP_TELETEXT = { 'ZDF HD': true, 'arte HD': true };

  function tracksFor(c) {
    var tr;
    if (c.kind === 'radio') {
      return { channelId: c.id, video: null, audio: [{ codec: 'aac', lang: 'deu', label: 'Deutsch · AAC' }], subs: [], teletext: false, scrambled: false };
    }
    if (c.enc) {
      return { channelId: c.id, video: { codec: 'h264', width: 1280, height: 720, interlaced: false }, audio: [{ codec: 'mp2', lang: 'deu', label: 'Deutsch · MP2' }], subs: [], teletext: false, scrambled: true };
    }
    if (c.kind === 'hd') {
      tr = { channelId: c.id, video: { codec: 'h264', width: 1280, height: 720, interlaced: false },
        audio: [{ codec: 'mp2', lang: 'deu', label: 'Deutsch · MP2' }, { codec: 'ac3', lang: 'deu', label: 'Deutsch · AC3' }],
        subs: SUBS_FOUND[c.name] ? [] : (DVB_SUBS[c.name] || []).concat([subtitleTrack('150', 'deu', true)]),
        teletext: true, scrambled: false };
      if (c.genre === 'pub') tr.audio.push({ codec: 'mp2', lang: 'deu', label: 'Audiodeskription' });
      return tr;
    }
    // SD: duplicates of HD channels and the public/kids channels are MPEG-2, private ones H.264
    return { channelId: c.id,
      video: { codec: (c.dup || c.genre !== 'priv') ? 'mpeg2video' : 'h264', width: 720, height: 576, interlaced: true },
      audio: [{ codec: 'mp2', lang: 'deu', label: 'Deutsch · MP2' }],
      subs: NO_TELETEXT[c.name] ? [] : [subtitleTrack('150', 'deu', true)],
      teletext: !NO_TELETEXT[c.name], scrambled: false };
  }

  // Radio text of the radio channels, one after the other every RADIO_STEP: a title with its
  // artist, or one line. The others send none. The longest there are: 64 characters, and 128 in
  // the long form of the standard; a title and its artist are parts of one text.
  var RADIO_TEXTS = {
    'Dlf': [{ text: 'Informationen am Abend' }],
    'Dlf Kultur': [{ text: 'Donaudampfschifffahrtsgesellschaft und WWWWWWWWWWWWWWWW: Folge 4' },
      { text: 'Gewinnen Sie Karten für die lange Nacht der Museen am kommenden Samstag: Rufen Sie jetzt an, die Nummer steht auf unserer Seite!' },
      { title: 'Wenn du morgen früh über die alte Brücke gehst, denk an unser Lied vom Meer', artist: 'Die Fürstlichen Nachtschwärmer & Orchester WDR Köln' }],
    'WDR 2': [{ text: 'Jetzt: „Kölner Gespräche“ über Brücken, Bäume und große Pläne' }],
    '1LIVE': [{ title: 'Blinding Lights', artist: 'The Weeknd' }, { text: '1LIVE – Nachrichten um halb' }],
    'BAYERN 3': [{ title: 'Dance Monkey', artist: 'Tones And I' }, { title: 'Schrei nach Liebe', artist: 'Die Ärzte' }],
    'NDR 2 NDS': [{ text: 'NDR 2 - ndr.de/ndr2' }]
  };
  var RADIO_FIRST = 600;                // after the sound starts
  var RADIO_STEP = 20000;

  // ---------------------------------------------------------------- teletext
  // Sample pages, made as broadcast lines and pushed through the app's decoder: colours, the
  // mosaics (contiguous and separated), double height, page numbers in the text, links for the
  // colour keys, subpages, flashing and concealed text, a subtitle page, a clock in the header.
  // In the rows, characters below 0x20 are the spacing attributes of EN 300 706 (0x01-0x07
  // letters red to white, 0x11-0x17 mosaics, 0x0C/0x0D normal/double height, 0x1D new background).

  function ttxLib() {
    return FTV.ttx || (typeof module !== 'undefined' && module.exports && typeof require === 'function' ? require('./teletext/ttx.js') : null);
  }
  var GERMAN = { 'ä': '{', 'ö': '|', 'ü': '}', 'ß': '~', 'Ä': '[', 'Ö': '\\', 'Ü': ']', '§': '@', '°': '`' };

  function ttxHam(v) { return ttxLib().HAM_CODES[v & 15]; }
  function ttxHams(digits) { return digits.split('').map(function (d) { return ttxHam(parseInt(d, 16)); }); }
  function ttxChars(s, n) {
    var out = [];
    for (var i = 0; i < n; i++) {
      var ch = i < s.length ? s.charAt(i) : ' ';
      var c = (GERMAN[ch] || ch).charCodeAt(0) & 0x7F, ones = 0;
      for (var b = 0; b < 7; b++) ones += (c >> b) & 1;
      out.push(ones % 2 ? c : c | 0x80);
    }
    return out;
  }
  function ttxAddress(mag, y) { return [ttxHam((mag & 7) | ((y & 1) << 3)), ttxHam(y >> 1)]; }
  // One page as lines of 42 bytes. p: { no, sub, rows: { y: text, or its 40 bytes }, links: [red, green, yellow, blue], subtitle }
  function ttxLines(p, head) {
    var mag = +p.no[0], sub = p.sub || 0, h = ttxHam, out = [];
    out.push(ttxAddress(mag, 0).concat([h(parseInt(p.no[2], 16)), h(parseInt(p.no[1], 16)), h(sub), h(8), h(0), h(p.subtitle ? 8 : 0), h(0), h(1 | 8)], ttxChars(head, 32)));
    Object.keys(p.rows).forEach(function (y) { out.push(ttxAddress(mag, +y).concat(typeof p.rows[y] === 'string' ? ttxChars(p.rows[y], 40) : p.rows[y])); });
    if (p.links) {
      var l = ttxAddress(mag, 27).concat([h(0)]);
      for (var i = 0; i < 6; i++) {
        var to = p.links[i];
        if (!to) { l.push(h(15), h(15), h(15), h(7), h(15), h(3)); continue; }
        var x = (+to[0] & 7) ^ (mag & 7);
        l.push(h(+to[2]), h(+to[1]), h(15), h(7 | ((x & 1) << 3)), h(15), h(3 | ((x >> 1) << 2)));
      }
      l.push(h(8), 0, 0);
      out.push(l);
    }
    return out.map(function (a) { return new Uint8Array(a); });
  }

  function dotted(name, no) {
    var s = ' ' + name + ' ';
    while (s.length < 35) s += '.';
    return s + ' ' + no;
  }
  function mosaics(from) {            // the 64 patterns, 32 in a row
    var s = '';
    for (var i = 0; i < 32; i++) { var v = from + i; s += String.fromCharCode(v < 32 ? 0x20 + v : 0x40 + v); }
    return s;
  }
  function title(text) { return '\x04\x1D\x07\x0D' + text; }
  var TTX_FOOT = '\x01Übersicht\x02Nachrichten\x03Wetter\x06Programm';
  var TTX_LINKS = ['100', '101', '170', '300'];
  function ttxPage(no, rows, sub) { rows[24] = TTX_FOOT; return { no: no, sub: sub || 0, rows: rows, links: TTX_LINKS }; }

  function ttxPages(name) {
    return [
      ttxPage('100', { 1: title(name), 4: '\x06Beispielseiten für die Entwicklung', 7: dotted('Nachrichten', '101'), 8: dotted('Wetter', '170'),
        9: dotted('Sport', '200'), 10: dotted('Programm heute', '300'), 11: dotted('Farben und Grafik', '400'),
        13: '\x03Untertitel: Seite 150', 15: ' Nicht gesendet: Seite 899' }),
      ttxPage('101', { 1: title('Nachrichten'), 4: '\x03Musterstadt', 5: ' Die neue Brücke über den Fluss ist', 6: ' seit heute für den Verkehr frei.',
        8: dotted('Mehr dazu', '102'), 9: dotted('Wetter', '170') }),
      ttxPage('102', { 1: title('Nachrichten'), 4: '\x03Brücke eröffnet', 5: ' Nach drei Jahren Bauzeit rollen die', 6: ' ersten Busse über die neue Brücke.',
        8: dotted('Zurück zu den Nachrichten', '101') }),
      { no: '150', subtitle: true, rows: { 20: '      \x0D\x0B\x0B\x07Guten Abend, meine Damen\x0A\x0A', 22: '      \x0D\x0B\x0B\x03und Herren.\x0A\x0A' } },
      ttxPage('170', { 1: title('Wetter'), 3: ' Heute' + new Array(29).join(' ') + '1/3', 5: '\x03Wolkig, am Abend etwas Schnee.', 6: ' Höchstwerte um 2°.', 8: dotted('Übersicht', '100') }, 1),
      ttxPage('170', { 1: title('Wetter'), 3: ' Morgen' + new Array(28).join(' ') + '2/3', 5: '\x03Erst Nebel, dann sonnig.', 6: ' Bis 4°.', 8: dotted('Übersicht', '100') }, 2),
      ttxPage('170', { 1: title('Wetter'), 3: ' Übermorgen' + new Array(24).join(' ') + '3/3', 5: '\x03Regen von Westen.', 6: ' Bis 7°.', 8: dotted('Übersicht', '100') }, 3),
      ttxPage('200', { 1: title('Sport'), 4: '\x03Wintersport', 5: ' Die Ergebnisse folgen am Abend.', 7: '\x08\x01Eilmeldung:\x09\x07Rennen verschoben', 9: dotted('Nachrichten', '101') }),
      ttxPage('300', { 1: title('Programm heute'), 4: '\x0320:15\x07Dokumentation', 5: '\x0321:45\x07Nachrichten', 6: '\x0322:15\x07Spielfilm',
        8: ' Lösung des Rätsels:\x18Teletext', 10: dotted('Übersicht', '100') }),
      ttxPage('400', { 1: title('Farben und Grafik'),
        3: '\x01rot \x02grün \x03gelb \x04blau \x05lila \x06cyan \x07weiß',
        4: '\x01\x1D\x07rot \x02\x1D\x04grün \x03\x1D\x04gelb \x04\x1D\x07blau \x07\x1D\x04weiß',
        6: '\x12' + mosaics(0), 7: '\x12' + mosaics(32), 9: '\x13\x1A' + mosaics(0), 10: '\x13\x1A' + mosaics(32),
        12: '\x0D\x06Doppelte Höhe', 15: dotted('Übersicht', '100') })
    ];
  }

  // The TOP tables of such a service (js/teletext/top.js): the basic table 1F0, the numbers of
  // subpages 1F1 and the titles 1F2. topics: [page number, title, begins a block].
  function ttxTables(pages, topics) {
    var btt = [], mpt = [], codes = {}, subs = {}, rows = [{}, {}, {}], i, y;
    pages.forEach(function (p) { subs[p.no] = (subs[p.no] || 0) + 1; codes[p.no] = p.subtitle ? 1 : 8; });
    topics.forEach(function (t) { codes[t[0]] = t[2] ? 4 : 6; });
    for (i = 100; i < 900; i++) {
      var many = subs[i] > 1;
      btt.push(codes[i] === 8 ? (many ? 'a' : '8') : codes[i] > 1 && many ? codes[i] + 1 : codes[i] || 0);
      mpt.push(many ? subs[i] : 0);
    }
    for (y = 1; y <= 20; y++) {
      rows[0][y] = ttxHams(btt.slice((y - 1) * 40, y * 40).join(''));
      rows[1][y] = ttxHams(mpt.slice((y - 1) * 40, y * 40).join(''));
    }
    rows[0][21] = ttxHams('1f1000011f200002e0000000e0000000f0000000');
    for (i = 0; i < topics.length; i += 2) {
      rows[2][i / 2 + 1] = [0, 1].reduce(function (b, k) {
        var t = topics[i + k];
        return b.concat(ttxHams(t ? t[0] + '00000' : 'f0000000'), ttxChars(t ? t[1] : '', 12));
      }, []);
    }
    return rows.map(function (r, n) { return { no: '1F' + n, rows: r }; });
  }
  var TOPICS = [['100', 'Startseite', true], ['101', 'Nachrichten', true], ['110', 'Stadtleben'], ['120', 'Wirtschaft'], ['130', 'Wissenschaft'],
    ['170', 'Wetter', true], ['175', 'Pollenflug'], ['200', 'Sport', true], ['210', 'Fußball'], ['230', 'Wintersport'], ['300', 'Programm', true],
    ['301', 'Heute'], ['333', 'Jetzt im TV'], ['350', 'Morgen'], ['400', 'Grafik', true], ['777', 'Untertitel', true], ['790', 'Hilfe']];
  // The pages of a channel with TOP tables: the sample pages, and one for each topic without one.
  function ttxTopPages(name) {
    var list = ttxPages(name), have = {};
    list.forEach(function (p) { have[p.no] = true; });
    TOPICS.forEach(function (t) {
      if (have[t[0]]) return;
      list.push(ttxPage(t[0], { 1: title(t[1]), 4: '\x03Beispielseite zum Thema', 5: ' ' + t[1], 8: dotted('Startseite', '100') }));
    });
    return ttxTables(list, TOPICS).concat(list);
  }

  // What the subtitle page says, over and over: [for how long (ms), rows; none: the page is empty].
  // A row as the broadcasters send it: double height, the text in a box, a colour per speaker.
  function boxed(text, colour) {
    var pad = Math.max(0, Math.floor((36 - text.length) / 2));
    return new Array(pad + 1).join(' ') + '\x0D' + colour + '\x0B\x0B' + text + '\x0A\x0A';
  }
  var SUBTITLES = [
    [1500, {}],
    [2500, { 22: boxed('Guten Abend, meine Damen und Herren.', '\x07') }],
    [3000, { 20: boxed('Ist die Brücke schon offen?', '\x03'), 22: boxed('Ich möchte zum Bahnhof.', '\x03') }],
    [1000, {}],
    [2500, { 22: boxed('Seit heute früh, ja.', '\x06') }],
    [2000, { 22: boxed('* Musik *', '\x02') }]
  ];
  // The same as DVB subtitles, [for how long (ms), lines, colour (Y, Cr, Cb)]: drawn with a small
  // font of 5 x 7 dots, made as a broadcast display set and decoded like one.
  var DVB_SUBTITLES = [
    [1500, [], null],
    [2500, ['Guten Abend, meine Damen', 'und Herren.'], [235, 128, 128]],
    [3000, ['Ist die Brücke offen?'], [210, 146, 16]],
    [1000, [], null],
    [2000, ['* Musik *'], [145, 34, 54]]
  ];
  // seven rows per letter, five bits each, as digits of base 32
  var DOTS = {
    'G': 'ehgnhhe', 'u': '00hhhjd', 't': '88s8896', 'e': '00ehvge', 'n': '00mphhh', 'A': 'ehhvhhh', 'b':
    'ggmphhu', 'd': '11djhhf', ',': '0000c48', 'm': '00qllll', 'i': '40c444e', 'D': 'uhhhhhu', 'a': '00e1fhf',
    'H': 'hhhvhhh', 'r': '00mpggg', '.': '00000cc', 'I': 'e44444e', 's': '00fge1u', 'B': 'uhhuhhu', 'ü':
    'a0hhhjd', 'c': '00egghe', 'k': 'ggikoki', 'o': '00ehhhe', 'f': '698s888', '?': 'eh12404', '*': '04lel40',
    'M': 'hrllhhh'
  };
  function dvbPicture(lines, colour) {
    var L = root.FTV && FTV.dvbsub || (typeof require === 'function' ? require('./dvbsub/dvbsub.js') : null);
    if (!lines.length || !L) return null;
    var DOT = 4, W = 1280, body = [], page = [30, 4], regions = [], objects = [], pic = null;
    function w16(v) { return [v >> 8 & 255, v & 255]; }
    function segment(type, data) { body = body.concat([0x0f, type, 0, 1], w16(data.length), data); }
    lines.forEach(function (text, k) {
      var w = (text.length * 6 + 5) * DOT, rows = [], y, i, x;
      page = page.concat([k, 0], w16(Math.floor((W - w) / 2)), w16(650 - (lines.length - k) * 44));
      // depth 4 bit, filled with colour 8, one object
      regions.push([k, 0x18].concat(w16(w), w16(44), [0x48, 0, 0, 0x80, 0, k, 0, 3 * DOT, 0, 2 * DOT]));
      for (y = 0; y < 14; y++) {
        var nibbles = [];                               // a dot: four pixels of one colour, 0000 1000 CCCC
        for (i = 0; i < text.length; i++) {
          var row = parseInt((DOTS[text[i]] || '0000000')[y >> 1], 32);
          for (x = 5; x >= 0; x--) nibbles.push(0, 8, x && row >> (x - 1) & 1 ? 1 : 8);
        }
        nibbles.push(0, 0);
        if (nibbles.length & 1) nibbles.push(0);
        rows.push(0x11);
        for (i = 0; i < nibbles.length; i += 2) rows.push(nibbles[i] << 4 | nibbles[i + 1]);
        rows.push(0xf0);
      }
      objects.push([0, k, 0].concat(w16(rows.length), [0, 0], rows));    // the second field is as the first
    });
    segment(0x14, [0].concat(w16(W - 1), w16(719)));
    segment(0x10, page);
    regions.forEach(function (r) { segment(0x11, r); });
    segment(0x12, [0, 0, 1, 0x41].concat(colour, [0], [8, 0x41, 16, 128, 128, 64]));
    objects.forEach(function (o) { segment(0x13, o); });
    segment(0x80, []);
    var dec = new L.Decoder({ page: 1 });
    dec.onpicture = function (p) { pic = p; };
    dec.pushPes(new Uint8Array([0, 0, 1, 0xbd].concat(w16(body.length + 11), [0x84, 0x80, 5, 0x21, 0, 1, 0, 1, 0x20, 0], body, [0xff])));
    return pic && { width: pic.width, height: pic.height, area: [0, 0, 1920, 1080], regions: pic.regions };
  }
  var SUBS_FIND = 1200;                 // the pages the list of streams does not name turn up
  var SUBS_TEXT = 2000;                 // and their first text, that much later

  var TTX_STEP = 150;                   // one page of the carousel per step
  function hasTeletext(c) { return !NO_TELETEXT[c.name] && tracksFor(c).teletext; }

  // ---------------------------------------------------------------- engine

  FTV.createMockEngine = function (deps) {
    deps = deps || {};
    var now = deps.now || function () { return Date.now(); };
    var setT = deps.setTimeout || function (fn, ms) { return setTimeout(fn, ms); };
    var clearT = deps.clearTimeout || function (h) { clearTimeout(h); };
    var random = deps.random || Math.random;
    var onError = deps.onError || function (e) {
      if (typeof console !== 'undefined') console.error(e);
    };
    // Logo candidates of the channels: `deps.logos` = the logo names (js/logo-names.js), null =
    // none. By default a page has them from its script, Node has none.
    var logos = deps.logos !== undefined ? deps.logos : (root.document && FTV.logoNames ? FTV.logoNames : null);
    function pub(c) { return publicChannel(c, logos); }

    var handlers = {};
    var timers = {};       // name -> handle. 'p:' = playback timers, 'a:' = answers, 'e:' = EPG tick
    var anon = 0;
    var S = freshState();
    var X = { state: 'off', channelId: null, store: null, page: 0, list: null };     // teletext
    var radioShown = null;                                                           // channel id

    function freshState() {
      var epg = {};
      MUX_LETTERS.forEach(function (m) { epg[m] = 'none'; });
      return {
        box: '', profile: 'fast', separate: false, radio: true,
        phase: 'idle', tuned: null, audio: 0, subs: null, subsOn: null, subTracks: [],
        loss: false, gone: false, rtpLoss: 0, ccErrors: 0,
        ticks: 0, pauses100: 0, maxPauseMs: 0, holds: 0, holdMs: 0, started: now(),
        epg: epg, sent: {}, sweep: null
      };
    }

    // ---- timers and emitting

    function clear(name) {
      if (timers[name] !== undefined) { clearT(timers[name]); delete timers[name]; }
    }
    function later(name, ms, fn) {
      clear(name);
      timers[name] = setT(function () { delete timers[name]; fn(); }, ms);
    }
    function fire(prefix, ms, fn) { later(prefix + (++anon), ms, fn); }
    function clearPrefix(prefix) {
      Object.keys(timers).forEach(function (k) { if (k.indexOf(prefix) === 0) clear(k); });
    }
    function clearPlayback() { clearPrefix('p:'); ttxEnd(); radioEnd(); }

    function emit(type, payload) {
      var list = (handlers[type] || []).slice();
      for (var i = 0; i < list.length; i++) {
        try { list[i](payload); } catch (e) { onError(e); }
      }
    }

    // ---- knowledge about programme data

    function visible() {
      return TABLE.filter(function (c) {
        return (!c.dup || S.separate) && (c.kind !== 'radio' || S.radio);
      });
    }

    function learn(ch) {
      S.epg[ch.muxL] = 'full';
      if (GROUP.indexOf(ch.muxL) >= 0) {
        GROUP.forEach(function (m) { if (S.epg[m] === 'none') S.epg[m] = 'pf'; });
      }
    }

    function statusOf(c) { return c.enc ? 'none' : S.epg[c.muxL]; }

    function eventsOf(c, status, t) {
      if (status === 'none') return [];
      return progs(c, status === 'pf' ? 2 : 6, t);
    }

    // Emit `epg` for every visible channel whose knowledge changed since the last emission.
    function publishEpg() {
      var t = now();
      visible().forEach(function (c) {
        var status = statusOf(c);
        var events = eventsOf(c, status, t);
        var sig = status + '|' + events.map(function (e) { return e.start + '-' + e.end; }).join(',');
        if (sig === (S.sent[c.id] || 'none|')) return;
        S.sent[c.id] = sig;
        emit('epg', { channelId: c.id, status: status, events: events });
      });
    }

    function armEpgTick() {
      if (timers['e:tick'] !== undefined) return;
      later('e:tick', EPG_TICK, function () {
        publishEpg();
        armEpgTick();
      });
      // do not keep a Node process alive just for this check
      if (timers['e:tick'] && typeof timers['e:tick'].unref === 'function') timers['e:tick'].unref();
    }

    // ---- teletext

    function ttxClock() { return X.store && X.store.clock ? String.fromCharCode.apply(null, X.store.clock) : ''; }
    function ttxSay(state) {
      X.state = state;
      var m = { channelId: X.channelId, state: state, pages: X.store ? X.store.list.length : 0, clock: ttxClock(), detail: '' };
      fire('a:', 0, function () { emit('teletext', m); });
    }
    function ttxLeave() {
      clear('t:page');
      if (X.state !== 'off') ttxSay('off');
    }
    // the tune is over: the pages are forgotten, and the subtitles end
    function ttxEnd() {
      if (S.subsOn) subsSelect(null);
      ttxLeave();
      X.channelId = null; X.store = null; X.list = null;
    }
    function ttxAsk() {
      var ch = S.tuned ? BY_ID[S.tuned] : null, T = ttxLib();
      if (!ch || S.phase === 'error' || S.phase === 'paused' || S.phase === 'idle') { ttxSay('off'); return; }
      if (X.state !== 'off') { ttxSay(X.state); return; }
      X.channelId = ch.id;
      if (!X.store) X.store = new T.Decoder();
      ttxSay('wait');
      if (S.phase === 'playing') ttxStart(ch);
    }
    // the streams of the channel are known
    function ttxStart(ch) {
      if (X.state !== 'wait') return;
      if (!hasTeletext(ch)) { ttxSay('none'); return; }
      if (!X.list) { X.list = (TOP_TELETEXT[ch.name] ? ttxTopPages : ttxPages)(ch.name); X.page = X.list.length - 2; }     // page 100 comes third
      later('t:page', TTX_STEP, ttxStep);
    }
    // The next page of the carousel; the header carries the time of `now`.
    function ttxStep() {
      var d = new Date(now()), two = function (n) { return (n < 10 ? '0' : '') + n; };
      var head = 'Mustertext   ' + two(d.getDate()) + '.' + two(d.getMonth() + 1) + '.     ' +
        two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds());
      X.store.now = now();
      ttxLines(X.list[X.page], head).forEach(function (l) { X.store.pushLine(l); });
      X.store.flush();
      X.page = (X.page + 1) % X.list.length;
      ttxSay('on');
      later('t:page', TTX_STEP, ttxStep);
    }

    // ---- radio text

    function radioStart(ch) {
      var list = ch.kind === 'radio' && RADIO_TEXTS[ch.name], i = 0;
      if (!list) return;
      function next() {
        var r = list[i % list.length];
        i++;
        radioShown = ch.id;
        emit('radiotext', { channelId: ch.id, text: r.text || r.artist + ': ' + r.title, title: r.title || '', artist: r.artist || '' });
        if (list.length > 1) later('p:radio', RADIO_STEP, next);
      }
      later('p:radio', RADIO_FIRST, next);
    }
    function radioEnd() {
      if (!radioShown) return;
      var id = radioShown;
      radioShown = null;
      fire('a:', 0, function () { emit('radiotext', { channelId: id, text: '', title: '', artist: '' }); });
    }

    // ---- subtitles

    var SUBS_LEAD = 1500;          // `subtitleNext` comes this long before its `subtitle`
    var subsN = 0;
    function subsSay(page, cells, picture) {
      var m = { channelId: S.tuned, page: page, cells: cells };
      if (cells || picture) m.n = subsN += 1;
      if (page.indexOf(':') > 0) m.picture = picture || null;
      fire('a:', 0, function () { emit('subtitle', m); });
    }
    // What comes in `ms`, as far ahead as the real engine knows it.
    function subsNext(page, ms, viewOf) {
      later('p:subsnext', Math.max(0, ms - SUBS_LEAD), function () {
        var v = viewOf(), dvb = page.indexOf(':') > 0, m = { channelId: S.tuned, page: page, cells: dvb ? null : v };
        if (dvb) m.picture = v;
        if (!v) return;
        m.n = subsN + 1;
        emit('subtitleNext', m);
      });
    }
    function subsSelect(index) {
      var ch = S.tuned ? BY_ID[S.tuned] : null, track = ch && index !== null ? S.subTracks[index] : null;
      clear('p:subs'); clear('p:subsnext');
      if (S.subsOn) { subsSay(S.subsOn, null); S.subsOn = null; }
      if (track && S.phase === 'playing') { S.subsOn = track.page; if (track.kind === 'dvb') dvbStep(0); else subsStep(0); }
    }
    // One step of the text: made as a broadcast copy of the page and decoded like one.
    function subsStep(i) {
      var page = S.subsOn, after = (i + 1) % SUBTITLES.length;
      // (a page that never carries text stays empty)
      if (!S.subTracks.some(function (s) { return s.page === page && s.text; })) { later('p:subs', 500, function () { subsStep(0); }); return; }
      subsSay(page, subsCells(page, SUBTITLES[i][1]));
      subsNext(page, SUBTITLES[i][0], function () { return subsCells(page, SUBTITLES[after][1]); });
      later('p:subs', SUBTITLES[i][0], function () { subsStep(after); });
    }
    function subsCells(page, rows) {
      var T = ttxLib(), dec = new T.Decoder();
      if (!Object.keys(rows).length) return null;
      ttxLines({ no: page, rows: rows, subtitle: true }, '').forEach(function (l) { dec.pushLine(l); });
      dec.flush();
      var c = T.layout(dec.pages[page].last, T.newCells(), null);
      return { chr: c.chr, att: c.att };
    }

    function dvbStep(i) {
      var step = DVB_SUBTITLES[i], page = S.subsOn;
      if (!S.subTracks.some(function (s) { return s.page === page && s.text; })) return;
      subsSay(page, null, dvbPicture(step[1], step[2]));
      var after = (i + 1) % DVB_SUBTITLES.length;
      subsNext(page, step[0], function () { return dvbPicture(DVB_SUBTITLES[after][1], DVB_SUBTITLES[after][2]); });
      later('p:subs', step[0], function () { dvbStep(after); });
    }

    // ---- playback

    function armStats(c) {
      later('p:stats', STATS_TICK, function () {
        S.ticks++;
        if (S.loss) {
          S.rtpLoss += LOSS_PER_TICK; S.ccErrors += Math.floor(LOSS_PER_TICK / 3);
          S.holds++; S.holdMs += HOLD_MS;
        }
        if (S.ticks % PAUSE_EVERY === 0) {
          S.pauses100++;
          S.maxPauseMs = Math.max(S.maxPauseMs, PAUSE_MS + Math.floor(random() * 80));
        }
        emit('stats', {
          kbps: Math.round(KBPS[c.kind] * (0.96 + random() * 0.08)),
          rtpLoss: S.rtpLoss, ccErrors: S.ccErrors,
          pauses100: S.pauses100, maxPauseMs: S.maxPauseMs, holds: S.holds, holdMs: S.holdMs,
          bufferMs: S.bufferMs || BUFFER_MS[S.profile] || BUFFER_MS.fast,
          svcCpuPct: 9 + Math.floor(random() * 8), svcUp: Math.round((now() - S.started) / 1000), restarts: 0
        });
        emit('signal', {
          lock: true,
          level: 80 + Math.floor(random() * 16),
          quality: 80 + Math.floor(random() * 16)
        });
        armStats(c);
      });
    }

    function failTune(code, detail, channelId) {
      S.phase = 'error';
      ttxEnd();
      radioEnd();
      emit('error', { code: code, detail: detail, channelId: channelId });
      emit('state', { phase: 'error', channelId: channelId });
    }

    function finishTune(ch, ms, same) {
      var tr = tracksFor(ch);
      if (ch.enc) {
        emit('tracks', tr);
        failTune('SCRAMBLED', 'Scrambling-Bits im Transportstrom gesetzt (PID ' + (100 + ch.num * 10 + 1) + ')', ch.id);
        return;
      }
      learn(ch);
      S.phase = 'playing';
      S.subTracks = tr.subs;
      emit('tracks', tr);
      ttxStart(ch);
      if (SUBS_FOUND[ch.name]) {
        later('p:find', SUBS_FIND, function () {
          var found = function (seen) {
            S.subTracks = SUBS_FOUND[ch.name].map(function (p) { return subtitleTrack(p[0], p[1], seen && p[2]); });
            emit('tracks', Object.assign({}, tr, { subs: S.subTracks, update: true }));
          };
          found(false);
          later('p:find', SUBS_TEXT, function () { found(true); });
        });
      }
      emit('firstFrame', { channelId: ch.id, zapMs: ms, sameMux: same, method: same ? METHOD_SAME : METHOD_OTHER });
      emit('state', { phase: 'playing', channelId: ch.id });
      publishEpg();
      armEpgTick();
      armStats(ch);
      radioStart(ch);
    }

    function doTune(channelId) {
      clearPlayback();
      S.sweep = null;
      var ch = BY_ID[channelId];
      if (!ch) {
        S.tuned = null;
        S.phase = 'error';
        fire('p:', 0, function () {
          failTune('UNKNOWN_CHANNEL', 'channel id not in the current channel list: ' + channelId, channelId);
        });
        return;
      }
      var from = S.tuned ? BY_ID[S.tuned] : null;
      var same = S.phase === 'playing' && !!from && from.mux === ch.mux && from.id !== ch.id;
      var ms = Math.round((same ? DELAY_SAME : DELAY_OTHER) + random() * DELAY_JITTER +
        (S.profile === 'stable' ? DELAY_STABLE : 0));
      S.tuned = ch.id;
      S.phase = 'tuning';
      S.rtpLoss = 0;
      S.ccErrors = 0;
      S.ticks = 0; S.pauses100 = 0; S.maxPauseMs = 0; S.holds = 0; S.holdMs = 0;
      S.audio = 0;
      S.subs = null; S.subsOn = null; S.subTracks = [];
      later('p:head', 0, function () { emit('state', { phase: 'tuning', channelId: ch.id }); });
      if (S.gone) {
        later('p:tuned', GONE_AFTER, function () { failTune('BOX_UNREACHABLE', 'SETUP: no answer', ch.id); });
        return;
      }
      later('p:psi', Math.round(ms * 0.4), function () { emit('state', { phase: 'waitPsi', channelId: ch.id }); });
      if (!ch.enc) {
        later('p:key', Math.round(ms * 0.75), function () { emit('state', { phase: 'waitKeyframe', channelId: ch.id }); });
      }
      later('p:tuned', ms, function () { finishTune(ch, ms, same); });
    }

    // After a sweep (or when a sweep is stopped) the previous channel plays again.
    function resume() {
      if (S.tuned) return doTune(S.tuned);
      S.phase = 'idle';
      fire('p:', 0, function () { emit('state', { phase: 'idle', channelId: null }); });
    }

    function doStop() {
      clearPlayback();
      S.sweep = null;
      S.tuned = null;
      S.phase = 'idle';
      fire('p:', 0, function () { emit('state', { phase: 'idle', channelId: null }); });
    }

    // ---- sweep

    function startSweep() {
      if (S.sweep) return;
      var seen = {};
      var order = [];
      visible().forEach(function (c) {
        if (!seen[c.muxL]) { seen[c.muxL] = true; order.push(c); }
      });
      var todo = order.filter(function (c) { return S.epg[c.muxL] !== 'full'; }).map(function (c) {
        return { muxL: c.muxL, mux: c.mux, reason: S.epg[c.muxL] === 'none' ? 'missing' : 'refresh' };
      });
      var list = todo.filter(function (x) { return x.reason === 'missing'; })
        .concat(todo.filter(function (x) { return x.reason !== 'missing'; }));
      if (!list.length) {
        fire('a:', 0, function () {
          emit('sweepProgress', { index: 0, total: 0, mux: '', reason: 'refresh', done: true });
        });
        return;
      }
      clearPlayback();
      S.sweep = { list: list, i: 0 };
      S.phase = 'paused';
      var channelId = S.tuned;
      later('p:head', 0, function () {
        emit('state', { phase: 'paused', channelId: channelId });
        sweepProgress(false);
      });
      later('p:sweep', SWEEP_STEP, sweepStep);
    }

    // `index` is the multiplex being read now; after the last one index === total and done is true.
    function sweepProgress(done) {
      var sw = S.sweep;
      var it = sw.list[done ? sw.list.length - 1 : sw.i];
      emit('sweepProgress', {
        index: sw.i, total: sw.list.length, mux: it.mux, reason: it.reason, done: done
      });
    }

    function sweepStep() {
      var sw = S.sweep;
      if (!sw) return;
      S.epg[sw.list[sw.i].muxL] = 'full';
      publishEpg();
      armEpgTick();
      sw.i++;
      if (sw.i >= sw.list.length) {
        sweepProgress(true);
        S.sweep = null;
        resume();
      } else {
        sweepProgress(false);
        later('p:sweep', SWEEP_STEP, sweepStep);
      }
    }

    function stopSweep() {
      if (!S.sweep) return;
      clearPlayback();
      S.sweep = null;
      resume();
    }

    // ---- scenarios (mock only)

    function interrupt() {
      clearPlayback();
      S.sweep = null;
    }

    var stuck = false;    // scenario 'stuck': the reset of the relay service fails
    var scenarios = {
      stuck: function () { stuck = !stuck; return stuck; },
      busy: function () {
        interrupt();
        S.phase = 'error';
        var id = S.tuned;
        fire('p:', 0, function () {
          failTune('TUNERS_BUSY', 'RTSP/1.0 503 Service Unavailable (SETUP)', id);
        });
      },
      // the data stop for good (on Wi-Fi); the next tune works again
      nodata: function () {
        interrupt();
        S.phase = 'error';
        var id = S.tuned;
        fire('p:', 0, function () {
          failTune('NO_DATA', 'no RTP for 10 s while playing', id);
        });
      },
      // the player does not take the channel's format, as the real engine words it
      format: function () {
        interrupt();
        S.phase = 'error';
        var id = S.tuned;
        fire('p:', 0, function () {
          failTune('UNSUPPORTED_FORMAT', 'AVPlay prepare: PLAYER_ERROR_NOT_SUPPORTED_FORMAT (after 1 retry)', id);
        });
      },
      // the box is away (switched off, or it starts again) until the next call: what plays ends,
      // and every tune and channel list fails. Returns whether it is away now.
      gone: function () {
        S.gone = !S.gone;
        if (S.gone && S.tuned) {
          interrupt();
          S.phase = 'error';
          var id = S.tuned;
          fire('p:', 0, function () { failTune('BOX_UNREACHABLE', 'connection closed', id); });
        }
        return S.gone;
      },
      net: function () {
        interrupt();
        S.phase = 'error';
        var id = S.tuned;
        fire('p:', 0, function () {
          failTune('NETWORK_DOWN', 'webapis.network: connection lost', id);
        });
        later('p:net', NET_RECOVERY, function () { if (S.tuned) doTune(S.tuned); });
      },
      list: function () {
        fire('a:', 0, function () {
          emit('error', { code: 'NO_CHANNEL_LIST', detail: 'GET /dvb/m3u/tv.m3u: response does not start with #EXTM3U', channelId: null });
        });
      },
      enc: function () { doTune(BY_NUM[28].id); },
      loss: function () { S.loss = !S.loss; return S.loss; }
    };

    // ---- public object

    function send(type, payload) {
      payload = payload || {};
      switch (type) {
        case 'init':
          S.box = typeof payload.box === 'string' ? payload.box : '';
          S.profile = payload.profile === 'stable' ? 'stable' : 'fast';
          S.bufferMs = typeof payload.bufferMs === 'number' ? payload.bufferMs : null;
          return;
        case 'loadChannels': {
          var separate = !!payload.separate;
          var radio = !!payload.radio;
          var byNumber = !!payload.numbers;
          fire('a:', DELAY_CHANNELS, function () {
            if (S.gone) {
              emit('error', { code: 'BOX_UNREACHABLE', detail: 'GET /dvb/m3u/tv.m3u: no answer', channelId: null });
              return;
            }
            S.separate = separate;
            S.radio = radio;
            var shown = visible();
            var chans = shown.map(pub);
            var unread = shown.filter(function (c) { return S.epg[c.muxL] !== 'full'; }).length;
            if (byNumber && !unread) byNetNumber(chans);
            var lists = { all: [], hd: [], sd: [], radio: [] };
            chans.forEach(function (c) {
              if (c.kind === 'radio') lists.radio.push(c.id);
              else if (!separate) lists.all.push(c.id);
              else if (c.kind === 'hd') lists.hd.push(c.id);
              else lists.sd.push(c.id);
            });
            var m = { channels: chans, lists: lists };
            if (byNumber) m.order = { applied: !unread, numbers: Object.keys(NET_NUMBERS).length, unread: unread };
            emit('channels', m);
            publishEpg();
          });
          return;
        }
        case 'tune':
          if (typeof payload.channelId !== 'string') throw new TypeError('tune: channelId must be a string');
          doTune(payload.channelId);
          return;
        case 'stop':
          doStop();
          return;
        case 'selectAudio':
          S.audio = payload.index;
          return;
        case 'selectSubs':
          S.subs = payload.index === undefined ? null : payload.index;
          subsSelect(S.subs);
          return;
        case 'teletext':
          if (typeof payload.on !== 'boolean') throw new TypeError('teletext: on must be true or false');
          if (payload.on) ttxAsk(); else ttxLeave();
          return;
        case 'sweep':
          if (payload.action === 'start') startSweep();
          else if (payload.action === 'stop') stopSweep();
          else throw new TypeError('sweep: action must be "start" or "stop"');
          return;
        case 'setFormat':
          // a message of the contract, for engines that draw the picture themselves; the
          // mock's picture is an element the interface scales, so there is nothing to do
          return;
        default:
          // a typing mistake shows at once here; the real engine logs and goes on
          throw new TypeError('unknown engine message: ' + type);
      }
    }

    function on(type, handler) {
      (handlers[type] = handlers[type] || []).push(handler);
    }

    function off(type, handler) {
      var list = handlers[type];
      if (!list) return;
      var i = list.indexOf(handler);
      if (i >= 0) list.splice(i, 1);
    }

    var mock = {
      scenario: function (name) {
        if (!Object.prototype.hasOwnProperty.call(scenarios, name)) throw new Error('unknown scenario: ' + name);
        return scenarios[name]();
      },
      reset: function () {
        Object.keys(timers).forEach(clear);
        S = freshState();
        X = { state: 'off', channelId: null, store: null, page: 0, list: null };
        radioShown = null;
      },
      channels: function () { return visible().map(pub); },
      snapshot: function () {
        return {
          box: S.box, profile: S.profile, separate: S.separate, radio: S.radio,
          phase: S.phase, channelId: S.tuned, audio: S.audio, subs: S.subs, loss: S.loss, gone: S.gone,
          sweeping: !!S.sweep, epg: Object.assign({}, S.epg)
        };
      }
    };

    return {
      send: send, on: on, off: off, mock: mock,
      // The reset (js/reset.js). The mock keeps nothing but what is in memory; its service has
      // forgotten everything after a moment. `mock.scenario('stuck')` makes that fail.
      reset: function () {
        mock.reset();
        return new Promise(function (resolve) {
          setT(function () { resolve({ keep: false, service: !stuck, detail: stuck ? 'failed: mock' : 'reset' }); }, 600);
        });
      },
      teletext: function () { return { channelId: X.channelId, state: X.state, store: X.store }; }
    };
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = FTV.createMockEngine;
    module.exports.createMockEngine = FTV.createMockEngine;
  }
})(typeof self !== 'undefined' ? self : this);
