// SPDX-License-Identifier: GPL-3.0-or-later
// FTV.engineTracks: pure helpers of the real engine (no I/O), also loadable in Node.
//
//   tracksFromFacts(facts, channel)       -> the `tracks` message body (docs/engine-interface.md)
//   parseAvTracks(list)                   -> AVPlay's getTotalTrackInfo() split by type, extra_info parsed
//   mapAudio(pmtAudio, avAudio)           -> which PMT audio stream is which AVPlay audio track
//   displayFor(format, dar, mode, roiOk, place) -> AVPlay display method, rect and region of interest
//   audioLabel(stream)                    -> "Deutsch · AC3", "Audiodeskription", ...
//   addSubtitles(list, stream)            -> the subtitle pages of a teletext stream, added to `tracks.subs`
//   addDvbSubtitles(list, streams)        -> the DVB subtitles of the PMT, added to `tracks.subs`
//   indexOfSubs(list, entry)              -> where an entry of an earlier `tracks.subs` is now, or -1
//   pictureArea(format, dar, roiOk)       -> where on the stage the TV picture is, [x, y, w, h]
//
// The service's stream facts (`facts`, docs/service-interface.md /facts) list the PMT in PMT
// order. AVPlay lists its own tracks (TV, 2026-12-18: Das Erste HD showed two of its four
// audio streams, both MPEG audio "deu", and no AC-3). The mapping takes AVPlay's audio tracks
// in index order and gives each the first PMT audio stream not yet taken with the same codec
// family and language; the tracks left then take what is free (language relaxed). PMT streams
// without an AVPlay track cannot be selected and are left out of `tracks.audio` (they are kept
// in `unmapped`).
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  var LANG = {
    deu: 'Deutsch', ger: 'Deutsch', eng: 'Englisch', fra: 'Französisch', fre: 'Französisch',
    ita: 'Italienisch', spa: 'Spanisch', tur: 'Türkisch', pol: 'Polnisch', rus: 'Russisch',
    nld: 'Niederländisch', dut: 'Niederländisch', dan: 'Dänisch', swe: 'Schwedisch', nor: 'Norwegisch',
    por: 'Portugiesisch', ces: 'Tschechisch', cze: 'Tschechisch', hun: 'Ungarisch', gre: 'Griechisch',
    ell: 'Griechisch', ara: 'Arabisch', srp: 'Serbisch', hrv: 'Kroatisch', ron: 'Rumänisch', rum: 'Rumänisch',
    qaa: 'Originalton', qof: 'Originalton', org: 'Originalton', mul: 'Mehrsprachig', mis: 'Originalton', und: 'Ton'
  };
  var SAME_LANG = { ger: 'deu', fre: 'fra', dut: 'nld', cze: 'ces', gre: 'ell', rum: 'ron' };

  function normLang(l) {
    var s = String(l || '').toLowerCase().trim().slice(0, 3);
    return SAME_LANG[s] || s;
  }
  function langName(l) {
    var s = String(l || '').toLowerCase().trim().slice(0, 3);
    if (!s) return 'Ton';
    return LANG[s] || s.toUpperCase();
  }

  // Codec family as AVPlay names it in extra_info.fourCC, and as the service names it.
  function familyOfCodec(codec) {
    var c = String(codec || '').toLowerCase();
    if (c === 'mp2' || c === 'mp1' || c === 'mp3' || c === 'mpeg' || c === 'mpga') return 'mpeg';
    if (c === 'ac3' || c === 'ac-3') return 'ac3';
    if (c === 'eac3' || c === 'e-ac3' || c === 'ec3' || c === 'ec-3') return 'eac3';
    if (c === 'aac' || c === 'aac_latm' || c === 'latm' || c === 'heaac') return 'aac';
    if (c === 'dts') return 'dts';
    return null;
  }
  function familyOfFourCC(f) {
    var s = String(f || '').toLowerCase();
    if (!s) return null;
    if (/e-?ac-?3|ec-?3/.test(s)) return 'eac3';
    if (/ac-?3/.test(s)) return 'ac3';
    if (/aac|mp4a|latm|mpeg4/.test(s)) return 'aac';
    if (/dts/.test(s)) return 'dts';
    if (/audio\/mpeg|mpga|mp2|mp3|mpeg/.test(s)) return 'mpeg';
    return null;
  }
  function codecLabel(codec) {
    var c = String(codec || '').toLowerCase();
    if (c === 'eac3') return 'E-AC3';
    if (c === 'aac_latm') return 'AAC';
    if (c === 'mp2') return 'MP2';
    return c ? c.toUpperCase() : '';
  }

  function isAudioDescription(s) {
    return s.audioType === 'visual impaired' || s.editorial === 'audio description';
  }
  function isCleanAudio(s) {
    return s.audioType === 'hearing impaired' || s.editorial === 'clean audio';
  }

  // Codes that name no language: arte, 3sat and others mark their audio description with one.
  var NO_LANG = { mis: true, mul: true, und: true, qaa: true, qks: true };

  // Label of one PMT audio stream, German as shown in the options menu.
  function audioLabel(s) {
    var name = langName(s.lang);
    var foreign = normLang(s.lang) && normLang(s.lang) !== 'deu' && !NO_LANG[normLang(s.lang)];
    if (isAudioDescription(s)) return 'Audiodeskription' + (foreign ? ' (' + name + ')' : '');
    if (isCleanAudio(s)) return 'Klare Sprache' + (foreign ? ' (' + name + ')' : '');
    var c = codecLabel(s.codec);
    return name + (c ? ' · ' + c : '');
  }

  // The languages that have a character set of teletext (the header's national option) to
  // themselves. The others tell nothing: the German set is also that of the services' Danish pages.
  var LANG_OF_SET = { 3: 'ita', 4: 'fra' };

  // The subtitle pages of a teletext stream of the facts, added to `list` (`tracks.subs`): first
  // those the PMT names, with their language, then those seen in the stream (docs/fritzbox.md: the
  // PMT does not name all of them), whose language only the character set may tell. `text`:
  // the page has carried a subtitle since the tune. An entry never goes, and
  // moves only when DVB subtitles before it go (below); one that changes is a new object. Returns true if something is new.
  function addSubtitles(list, stream) {
    var news = false;
    function add(no, lang, text) {
      if (!(no >= 100 && no <= 899)) return;
      for (var i = 0; i < list.length; i++) {
        if (list[i].page !== String(no)) continue;
        if (text && !list[i].text) { list[i] = Object.assign({}, list[i], { text: true }); news = true; }
        return;
      }
      var name = LANG[lang] ? LANG[lang] + ' · ' : '';
      list.push({ kind: 'teletext', lang: LANG[lang] ? lang : '', langName: LANG[lang] || '', label: name + 'Teletext ' + no, page: String(no), text: !!text, pid: stream.pid });
      news = true;
    }
    if (!stream) return false;
    (stream.pages || []).forEach(function (p) { if (/^subtitle/.test(p.type)) add(p.page, normLang(p.lang), false); });
    (stream.subtitlePages || []).forEach(function (p) { add(p.page, LANG_OF_SET[p.nat] || '', p.text); });
    return news;
  }

  // The DVB subtitles of the facts' streams, added to `list` by the same rules, except that the PMT
  // names them all: one that it moved to another PID (the same language, kind and page ids) stays in
  // its place as a new object with its name, and one that it no longer names is taken out. `page` names the
  // stream and the page ids of the service in it. Left out: the subtitling types whose objects the
  // decoder does not draw (0x16, 0x26: the progressive coding) and those that are no DVB subtitles
  // (EN 300 468, table 26). `text`: it has shown a subtitle since the tune.
  function addDvbSubtitles(list, streams) {
    if (!streams) return false;
    var news = false, now = [], byPage = {};
    streams.forEach(function (s) {
      if (s.kind !== 'subtitle') return;
      (s.subtitles || []).forEach(function (d) {
        var type = d.subtitlingType, page = s.pid + ':' + d.compositionPage + ':' + d.ancillaryPage;
        if (byPage[page] || !((type >= 0x10 && type <= 0x15) || (type >= 0x20 && type <= 0x25))) return;
        var lang = normLang(d.lang);
        if (NO_LANG[lang]) lang = '';
        now.push(byPage[page] = { kind: 'dvb', lang: LANG[lang] ? lang : '', langName: LANG[lang] || '', label: (lang ? langName(lang) : 'Untertitel') + (type >= 0x20 ? ' · für Hörgeschädigte' : ''),
          page: page, text: !!d.text, pid: s.pid, composition: d.compositionPage, ancillary: d.ancillaryPage });
      });
    });
    function listed(n) { return list.some(function (o) { return o.page === n.page; }); }
    for (var i = 0; i < list.length; i++) {
      var o = list[i], n = byPage[o.page];
      if (o.kind !== 'dvb') continue;
      if (!n) {
        n = now.filter(function (x) { return x.composition === o.composition && x.ancillary === o.ancillary && x.label === o.label.replace(/ \d+$/, '') && !listed(x); })[0];
        news = true;
        if (!n) { list.splice(i--, 1); continue; }
      } else if (!n.text || o.text) continue;
      list[i] = Object.assign({}, o, { page: n.page, pid: n.pid, text: o.text || n.text });
      news = true;
    }
    now.forEach(function (n) {
      if (listed(n)) return;
      var label = n.label, k = 1;
      while (list.some(function (o) { return o.kind === 'dvb' && o.label === n.label; })) n.label = label + ' ' + (++k);
      list.push(n);
      news = true;
    });
    return news;
  }

  // By its page; DVB subtitles that moved to another PID by what they keep.
  function indexOfSubs(list, entry) {
    function find(same) { for (var i = 0; i < list.length; i++) if (same(list[i])) return i; return -1; }
    var i = find(function (o) { return o.page === entry.page; });
    return i >= 0 || entry.kind !== 'dvb' ? i : find(function (o) { return o.kind === 'dvb' && o.label === entry.label && o.composition === entry.composition && o.ancillary === entry.ancillary; });
  }

  function uniqueLabels(list) {
    var seen = {};
    list.forEach(function (a) {
      var n = (seen[a.label] || 0) + 1;
      seen[a.label] = n;
      if (n > 1) a.label = a.label + ' ' + n;
    });
    return list;
  }

  function parseExtra(t) {
    var e = t && t.extra_info;
    if (e && typeof e === 'object') return e;
    try { return JSON.parse(String(e)); } catch (x) { return {}; }
  }

  // AVPlay's getTotalTrackInfo() -> { audio: [{ index, lang, family, fourCC, bitRate, channels }],
  // video: [{ index, fourCC, width, height }], text: [{ index, lang, type }], raw: [...] }
  function parseAvTracks(list) {
    var out = { audio: [], video: [], text: [], raw: [] };
    if (!list || typeof list.length !== 'number') return out;
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (!t) continue;
      var e = parseExtra(t);
      out.raw.push({ type: t.type, index: t.index, extra: typeof t.extra_info === 'string' ? t.extra_info.slice(0, 200) : e });
      if (t.type === 'AUDIO') {
        out.audio.push({ index: t.index, lang: normLang(e.language), family: familyOfFourCC(e.fourCC), fourCC: e.fourCC || null,
          bitRate: e.bit_rate !== undefined ? Number(e.bit_rate) : null, channels: e.channels !== undefined ? Number(e.channels) : null });
      } else if (t.type === 'VIDEO') {
        out.video.push({ index: t.index, fourCC: e.fourCC || null, width: Number(e.Width) || null, height: Number(e.Height) || null });
      } else if (t.type === 'TEXT') {
        out.text.push({ index: t.index, lang: e.track_lang || '', type: e.subtitle_type !== undefined ? e.subtitle_type : null });
      }
    }
    out.audio.sort(function (a, b) { return a.index - b.index; });
    return out;
  }

  // pmtAudio: facts.streams of kind 'audio' (PMT order). avAudio: parseAvTracks(...).audio.
  // -> { pairs: [{ pmt, av }] in PMT order (av null if AVPlay has no track for it),
  //      extraAv: AVPlay tracks no PMT stream was given to, rule }
  function mapAudio(pmtAudio, avAudio) {
    var pmt = pmtAudio || [];
    var av = avAudio || [];
    var taken = [];
    var byPmt = pmt.map(function () { return null; });
    var extra = [];
    // family: 'same' (equal family), 'near' (also AAC for AVPlay's "audio/mpeg", which the TV
    // reports for AAC-LATM radio as well), 'any'
    function famOk(avFam, codec, how) {
      var f = familyOfCodec(codec);
      if (how === 'any' || !avFam || !f || f === avFam) return true;
      return how === 'near' && avFam === 'mpeg' && f === 'aac';
    }
    // exact: the stream has the track's language (one without a language does not do)
    function pick(track, useLang, how, exact) {
      for (var i = 0; i < pmt.length; i++) {
        if (taken[i]) continue;
        var s = pmt[i];
        if (!famOk(track.family, s.codec, how)) continue;
        if (exact && (!familyOfCodec(s.codec) || !track.family || normLang(s.lang) !== track.lang)) continue;
        if (useLang && track.lang && normLang(s.lang) && normLang(s.lang) !== track.lang) continue;
        return i;
      }
      return -1;
    }
    // first every track whose language and codec say which stream it is, so that one that does
    // not say it never takes a stream that belongs to a later one
    var sure = av.map(function (t) {
      var i = t.lang ? pick(t, true, 'same', true) : -1;
      if (i >= 0) { taken[i] = true; byPmt[i] = t; }
      return i >= 0;
    });
    av.forEach(function (t, n) {
      if (sure[n]) return;
      var i = pick(t, true, 'same');
      if (i < 0) i = pick(t, false, 'same');
      if (i < 0) i = pick(t, true, 'near');
      if (i < 0) i = pick(t, false, 'near');
      if (i < 0 && !t.family) i = pick(t, false, 'any');
      if (i < 0) { extra.push(t); return; }
      taken[i] = true;
      byPmt[i] = t;
    });
    return {
      pairs: pmt.map(function (s, i) { return { pmt: s, av: byPmt[i] }; }),
      extraAv: extra,
      rule: 'AVPlay audio tracks in index order; each takes the first free PMT audio stream of the same codec family and language, then those left over the first free one that fits best (language relaxed; AVPlay audio/mpeg may also be AAC)'
    };
  }

  // The `tracks` message from the service's facts (null facts: nothing known yet) and, when
  // AVPlay was prepared, its track list. channel: the engine's channel (kind, enc).
  function tracksFromFacts(facts, channel, avList) {
    var streams = facts && facts.streams ? facts.streams : [];
    var pmtAudio = streams.filter(function (s) { return s.kind === 'audio'; });
    var av = avList ? parseAvTracks(avList) : null;
    var map = av ? mapAudio(pmtAudio, av.audio) : null;
    var audio = [];
    var unmapped = [];
    pmtAudio.forEach(function (s, i) {
      var pair = map ? map.pairs[i] : null;
      var entry = { codec: s.codec || '', lang: s.lang || '', label: audioLabel(s), pid: s.pid,
        avIndex: pair && pair.av ? pair.av.index : null };
      if (s.audioType && s.audioType !== 'undefined') entry.audioType = s.audioType;
      if (s.editorial) entry.editorial = s.editorial;
      // without any AVPlay audio track the PMT list is shown as it is (nothing to select)
      if (!map || pair.av || !av.audio.length) audio.push(entry);
      else unmapped.push(entry);
    });
    // AVPlay knows audio the facts do not (facts missing): list AVPlay's own tracks.
    if (!pmtAudio.length && av && av.audio.length) {
      av.audio.forEach(function (t) {
        var codec = t.family === 'mpeg' ? 'mp2' : (t.family || '');
        audio.push({ codec: codec, lang: t.lang || '', label: audioLabel({ codec: codec, lang: t.lang }), pid: null, avIndex: t.index });
      });
    }
    uniqueLabels(audio);
    var v = facts && facts.video ? facts.video : null;
    var video = null;
    if (v) {
      video = { codec: v.codec || '', width: v.width || 0, height: v.height || 0, interlaced: !!v.interlaced,
        fps: v.fps || null, aspect: v.aspect || null, dar: v.dar || null, afd: v.afd === undefined ? null : v.afd };
    } else if (channel && channel.kind !== 'radio') {
      var avv = av && av.video.length ? av.video[0] : null;
      if (avv) video = { codec: String(avv.fourCC || '').replace(/^video\//, ''), width: avv.width || 0, height: avv.height || 0, interlaced: false, fps: null, aspect: null, dar: null, afd: null };
    }
    var out = {
      channelId: channel ? channel.id : null,
      video: video,
      audio: audio,
      subs: [],              // the engine adds the subtitle pages (addSubtitles); AVPlay offers none
      teletext: streams.some(function (s) { return s.kind === 'teletext'; }),
      // the engine sets it when the service reports SCRAMBLED; a CA descriptor alone is not
      // proof (facts.ca, kept in diag)
      scrambled: !!(channel && channel.enc)
    };
    out.diag = {
      pmtAudio: pmtAudio.map(function (s) { return { pid: s.pid, codec: s.codec, lang: s.lang, audioType: s.audioType, editorial: s.editorial || null }; }),
      avAudio: av ? av.audio : null,
      avText: av ? av.text : null,
      unmapped: unmapped,
      extraAv: map ? map.extraAv : [],
      subtitles: streams.filter(function (s) { return s.kind === 'subtitle'; }).map(function (s) { return { pid: s.pid, lang: s.lang }; }),
      ca: facts && facts.ca ? facts.ca : null
    };
    return out;
  }

  // ---- picture format

  var STAGE_W = 1920, STAGE_H = 1080;
  var ZOOM_MIN = 4 / 3;

  function darValue(dar) {
    if (dar && dar.length === 2 && dar[0] > 0 && dar[1] > 0) return dar[0] / dar[1];
    return null;
  }

  // format: 0 Automatisch, 1 16:9, 2 Zoom (docs/engine-interface.md `setFormat`).
  // dar: [n, d] of the picture (service facts) or null. mode: 'avplay' | 'rect' (how
  // Automatisch is done). roiOk: setVideoRoi works on this device (false: Zoom falls back).
  // place: [x, y, w, h], where on the stage the picture goes; none: all of it.
  // -> { method, rect: [x, y, w, h], roi: [x, y, w, h] (ratios) | null, why }
  function displayFor(format, dar, mode, roiOk, place) {
    var full = place ? place.slice() : [0, 0, STAGE_W, STAGE_H], W = full[2], H = full[3];
    var ar = darValue(dar);
    if (format === 1) return { method: 'PLAYER_DISPLAY_MODE_FULL_SCREEN', rect: full, roi: null, why: '16:9: stretched to the full screen' };
    if (format === 2) {
      if (roiOk) {
        var a = ar || 16 / 9;
        // the picture as Automatisch shows it (w x h of its place), then scaled by z
        var w = Math.min(W, H * a), h = Math.min(H, W / a);
        var z = Math.max(W / w, H / h, ZOOM_MIN);
        var rw = Math.min(1, W / (w * z)), rh = Math.min(1, H / (h * z));
        var roi = [round4((1 - rw) / 2), round4((1 - rh) / 2), round4(rw), round4(rh)];
        return { method: 'PLAYER_DISPLAY_MODE_FULL_SCREEN', rect: full, roi: roi, why: 'Zoom: region of interest ' + roi.join(',') };
      }
      // setVideoRoi is a B2B call (NotSupportedError on TV devices per Samsung's reference)
      return { method: 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO', rect: full, roi: null, why: 'Zoom: no setVideoRoi on this device, shown as Automatisch' };
    }
    if (mode === 'rect' && ar) {
      var rect = boxOf(ar, full);
      return { method: 'PLAYER_DISPLAY_MODE_FULL_SCREEN', rect: rect, roi: null, why: 'Automatisch (rect): ' + dar.join(':') + ' in ' + rect.join(',') };
    }
    return { method: 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO', rect: full, roi: null, why: 'Automatisch: AVPlay follows the stream\'s DAR/PAR' };
  }
  // The largest box of this shape in the middle of `r`.
  function boxOf(ar, r) {
    var w = Math.round(Math.min(r[2], r[3] * ar));
    var h = Math.round(Math.min(r[3], r[2] / ar));
    w -= w % 2;
    h -= h % 2;
    return [r[0] + Math.round((r[2] - w) / 2), r[1] + Math.round((r[3] - h) / 2), w, h];
  }
  // The arguments are displayFor's, for the picture on the whole stage: over a smaller one no
  // subtitles are drawn. A zoomed picture reaches over the stage; what is drawn on it
  // has to stay inside.
  function pictureArea(format, dar, roiOk) {
    var ar = darValue(dar);
    return !ar || format === 1 || (format === 2 && roiOk) ? [0, 0, STAGE_W, STAGE_H] : boxOf(ar, [0, 0, STAGE_W, STAGE_H]);
  }
  function round4(x) { return Math.round(x * 10000) / 10000; }

  FTV.engineTracks = {
    tracksFromFacts: tracksFromFacts, parseAvTracks: parseAvTracks, mapAudio: mapAudio,
    displayFor: displayFor, pictureArea: pictureArea, addSubtitles: addSubtitles, addDvbSubtitles: addDvbSubtitles, indexOfSubs: indexOfSubs, audioLabel: audioLabel, langName: langName,
    familyOfCodec: familyOfCodec, familyOfFourCC: familyOfFourCC
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FTV.engineTracks;
})(typeof self !== 'undefined' ? self : this);
