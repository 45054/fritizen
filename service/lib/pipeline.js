// SPDX-License-Identifier: GPL-3.0-or-later
//
// Per-tune transport stream path: the RTP payloads of one channel in, the AV
// stream, the tables stream, the teletext stream and the subtitle stream (DVB
// subtitles) out. This is the hot path; per TS packet it does a PID lookup in a
// typed array, the continuity and scrambling checks, and appends the packet to
// a copy run. Table sections are assembled only on PID 0 and the PMT PID, and
// the video PID is inspected only at PES starts (a few hundred bytes per
// picture) to find keyframes and the picture format.
//
// What the AV stream carries (per tune, POST /tune options, E3):
//   psi 'box'    the box's PAT (every programme of the multiplex) and the
//                channel's PMT as they come (E1/E2);
//       'pat'    a PAT of our own that names only the tuned programme;
//       'patpmt' that PAT and a PMT that lists only the streams passed on.
//   latm 'adts'  AAC in LATM/LOAS (stream type 0x11) rewrapped as ADTS with
//                stream type 0x0F (service/lib/latm.js; the PMT is ours then);
//        'adts2' the same with the ADTS ID bit for MPEG-2 AAC;
//        'pass'  LATM passed on unchanged (the service's default; AVPlay
//                gives no sound then, so the app's engine asks for 'adts').
//   text 'drop'  the teletext and DVB subtitle streams of the PMT (AVPlay
//                draws neither; the app reads them from the two streams
//                below) are left out of the AV stream, and the PMT is ours
//                without them; the SETUP's PIDs stay as they are, so the box
//                still sends them;
//        'pass'  passed on (the default: leaving them out gained nothing on
//                the TV).
//   fill         bytes without content ahead of the first picture (fill.js; the
//                stream output adds them, 'es*' needs the start packet from here).
// The teletext stream gets the packets of the PMT's teletext PIDs as they come,
// whatever `text` says, and only while somebody reads it (StreamOut 'live').
// Their page headers are looked at all the time, for the subtitle pages the
// facts name, and for their first text (ttxpages.js).
// The subtitle stream does the same with the PMT's DVB subtitle PIDs; of those
// the start of each PES is looked at, for the first subtitle (dvbsubs.js).
// The radio text (radiotext.js) is read from the audio of a channel without
// video whose PMT announces RDS, for the page; the stream stays as it is.
// Timing as the service sees it (cheap: PES starts and PCR packets only):
// per video/audio PID the lead of DTS over the last PCR, audio PTS gaps and
// steps back, PCR jumps; a ring of (arrival, PTS) of the main audio PID.
'use strict';

const { SectionAssembler, parsePat, parsePmt } = require('./ts.js');
const { AuScanner } = require('./video.js');
const { LatmToAdts } = require('./latm.js');
const { RadioText } = require('./radiotext.js');
const psi = require('./psi.js');
const { SubtitlePages } = require('./ttxpages.js');
const { shownPages } = require('./dvbsubs.js');
const { mono } = require('./util.js');

const MAX_LATM_PES = 65536 + 188;   // the largest PES a 16-bit PES_packet_length describes, and one packet

// PID roles. Those from R_PMT up are passed to the player (CC errors on them
// count in ccAv); R_DROP is below on purpose.
const R_NONE = 0;
const R_PAT = 1;
const R_SI = 2;
const R_DROP = 3;              // a teletext or subtitle PID left out (text 'drop')
const R_PMT_CAND = 4;
const R_PMT = 5;
const R_VIDEO = 6;
const R_AUDIO_MAIN = 7;
const R_AV = 8;
const R_LATM = 9;
const SI_PIDS = [16, 17, 18, 20];
const PSI_MODES = ['box', 'pat', 'patpmt'];
const LATM_MODES = ['adts', 'adts2', 'pass'];
const TEXT_MODES = ['pass', 'drop'];
const TS_WRAP = 8589934592;    // 2^33
const RING = 512;
const MAX_SUB_PAGES = 16;      // subtitle pages named per teletext PID

function readTs(b, p) {
  return ((b[p] >> 1) & 7) * 1073741824 + ((b[p + 1] << 22) | ((b[p + 2] >> 1) << 15) | (b[p + 3] << 7) | (b[p + 4] >> 1));
}
function wrapDiff(d) {
  if (d > TS_WRAP / 2) return d - TS_WRAP;
  if (d < -TS_WRAP / 2) return d + TS_WRAP;
  return d;
}
function r1(x) { return Math.round(x * 10) / 10; }

class Pipeline {
  // opts: { mode: 'av' | 'tables', urlPids: number[], av: StreamOut | null,
  //   tables: StreamOut | null, teletext: StreamOut | null, subtitles: StreamOut | null, onPhase(phase), onFacts(facts), log(line),
  //   guardMs: drop everything that long, then until the next PAT (re-tune by PLAY),
  //   psi: 'box' | 'pat' | 'patpmt', latm: 'adts' | 'adts2' | 'pass', text: 'pass' | 'drop',
  //   keepHead: hand the start packet of a keyframe's PES to the AV stream's marks }
  constructor(opts) {
    this.mode = opts.mode;
    this.urlPids = opts.urlPids || [];
    this.av = opts.av || null;
    this.tables = opts.tables || null;
    this.teletext = opts.teletext || null;
    this.ttxPids = [];                     // the PMT's teletext PIDs among those asked for
    this.isTtx = new Uint8Array(8192);     // 1: one of them
    this.subPages = {};                    // teletext pid -> SubtitlePages: those seen in the stream
    this.subtitles = opts.subtitles || null;
    this.subPids = [];                     // the PMT's DVB subtitle PIDs among those asked for
    this.isSub = new Uint8Array(8192);     // 1: one of them
    this.subShown = {};                    // 'pid/page id': that service has shown a subtitle
    this.onPhase = opts.onPhase || function () {};
    this.onFacts = opts.onFacts || function () {};
    this.log = opts.log || function () {};
    this.psiMode = PSI_MODES.indexOf(opts.psi) >= 0 ? opts.psi : 'box';
    this.latmMode = LATM_MODES.indexOf(opts.latm) >= 0 ? opts.latm : 'pass';
    this.textMode = TEXT_MODES.indexOf(opts.text) >= 0 ? opts.text : 'pass';
    this.keepHead = !!opts.keepHead;
    this.head = null;                      // the packet the video PES being scanned starts in
    this.textPids = [];                    // the PIDs left out by text 'drop' (current PMT)
    this.role = new Uint8Array(8192);
    this.ccLast = new Uint8Array(8192).fill(0xff);
    this.tk = new Uint8Array(8192);        // 1: PTS tracked on this PID (video and audio)
    this.role[0] = R_PAT;
    for (let i = 0; i < SI_PIDS.length; i++) this.role[SI_PIDS[i]] = R_SI;
    const self = this;
    this.patAsm = new SectionAssembler(function (s, raw) { self._onPat(s, raw); });
    this.pmtAsm = {};
    this.patRaw = [];
    this.pmtRaw = [];
    this.patCrc = -1;
    this.pmtCrc = -1;
    this.pat = null;
    this.pmt = null;
    this.pmtSec = null;
    this.pmtPid = -1;
    this.videoPid = -1;
    this.videoCodec = null;
    this.mainPid = -1;
    this.mainNotAsked = null;              // 'video' | 'audio': the main stream is on a PID the URL lacks
    this.pcrPid = -1;
    this.scanner = null;
    this.format = null;
    this.formatKey = '';
    this.factsKey = '';
    this.phase = 'waitPsi';
    this.forceStart = false;
    this.guardUntil = opts.guardMs ? mono() + opts.guardMs : 0;
    this.waitPat = !!opts.guardMs;
    this.dropped = 0;
    // own tables (psi modes, LATM)
    this.ownPat = this.psiMode !== 'box';
    this.ownPmt = false;
    this.patOut = null;                    // { key, sec } of the own PAT
    this.pmtOut = null;                    // { key, sec } of the own PMT
    this.pmtBump = 0;
    this.occ = {};                         // pid -> next continuity counter of our own packets
    this.copies = {};                      // pid -> cached prefix copies of an own table
    this.secDone = false;
    this.latm = {};                        // pid -> rewrap state
    this.radio = null;                     // RadioText of a radio channel that announces RDS
    this.radioPid = -1;
    // counters (since the tune)
    this.tsPackets = 0;
    this.syncErrors = 0;
    this.ccErrors = 0;
    this.ccAv = 0;                         // CC errors on PIDs passed to the player
    this.scrambled = 0;
    this.mainPackets = 0;
    this.mainScrambled = 0;
    this.keyframes = 0;
    this.datagrams = 0;
    this.dgNoAv = 0;                       // datagrams without a packet for the player (PAT, PMT, the channel's streams)
    this.pkAv = 0;
    this.pkSi = 0;
    this.pkOther = 0;
    this.pkText = 0;                       // of pkOther: packets of the PIDs left out by text 'drop'
    this.t = { pat: null, pmt: null, start: null };
    this.startBy = null;
    this.firstStartOffset = -1;
    // timing
    this.pcr = -1;
    this.pcrN = 0;
    this.pcrJumps = 0;
    this.pcrDisc = 0;
    this.tim = {};
    this.ring = [];
    this.ringPid = -1;
    this.startPts = { video: null, audio: null };
  }

  // b[start, end): RTP payload, whole TS packets.
  feed(b, start, end) {
    if (this.guardUntil) {
      if (mono() < this.guardUntil) { this.dropped += 1; return; }
      this.guardUntil = 0;
    }
    if (this.waitPat) {
      let o = start;
      while (o + 188 <= end && !(b[o] === 0x47 && b[o + 2] === 0 && (b[o + 1] & 0x5f) === 0x40)) o += 188;
      if (o + 188 > end) { this.dropped += 1; return; }
      this.waitPat = false;
      start = o;
    }
    const role = this.role;
    const ccLast = this.ccLast;
    const tk = this.tk;
    const av = this.av;
    const tb = this.tables;
    const tbOn = tb !== null && !tb.paused;
    const tx = this.teletext;
    const txOn = tx !== null && !tx.paused;
    const isTtx = this.isTtx;
    const sx = this.subtitles;
    const sxOn = sx !== null && !sx.paused;
    const isSub = this.isSub;
    let newPage = false;
    let avOpen = av !== null && this.pmt !== null;
    let avRun = -1;
    let tbRun = -1;
    let txRun = -1;
    let sxRun = -1;
    let anyAv = false;
    let o = start;
    this.datagrams += 1;
    for (; o + 188 <= end; o += 188) {
      if (b[o] !== 0x47) { this.syncErrors += 1; break; }
      const pid = ((b[o + 1] & 0x1f) << 8) | b[o + 2];
      const b3 = b[o + 3];
      const r = role[pid];
      this.tsPackets += 1;
      let ccBad = false;
      if (b3 & 0x10) {
        const cc = b3 & 0x0f;
        const last = ccLast[pid];
        if (last !== 0xff && cc !== ((last + 1) & 0x0f) && cc !== last &&
            !((b3 & 0x20) && b[o + 4] > 0 && (b[o + 5] & 0x80))) {
          this.ccErrors += 1;
          ccBad = true;
          if (r === R_PAT || r >= R_PMT) this.ccAv += 1;
        }
        ccLast[pid] = cc;
      }
      if (r === R_VIDEO || r === R_AUDIO_MAIN || pid === this.mainPid) {
        this.mainPackets += 1;
        if (b3 & 0xc0) this.mainScrambled += 1;
      }
      if (b3 & 0xc0) this.scrambled += 1;
      if (pid === this.pcrPid && (b3 & 0x20) && b[o + 4] >= 7 && (b[o + 5] & 0x10)) this._pcr(b, o);
      if (tk[pid] && (b[o + 1] & 0x40)) this._pes(b, o, pid);
      if (isTtx[pid]) {
        if (ccBad) this.subPages[pid].lost();
        if (this.subPages[pid].push(b, o)) newPage = true;
      } else if (isSub[pid] && (b[o + 1] & 0x40) && this._shown(b, o, pid)) newPage = true;
      let toAv = false;
      let toTb = false;
      if (r === R_NONE) {
        this.pkOther += 1;   // not part of this channel's output
      } else if (r === R_DROP) {
        this.pkOther += 1;
        this.pkText += 1;
      } else if (r === R_SI) {
        this.pkSi += 1;
        toTb = true;
      } else if (r === R_PAT) {
        this.pkAv += 1;
        toTb = true;
        if (this.ownPat) {
          if (avRun >= 0) { av.write(b, avRun, o); avRun = -1; }
          this.secDone = false;
          this.patAsm.push(b, o);
          if (this.secDone && avOpen) this._writeOwn(0, this._patSec());
        } else {
          toAv = avOpen;
          this.patAsm.push(b, o);
        }
      } else if (r === R_PMT_CAND || r === R_PMT) {
        this.pkAv += 1;
        if (avRun >= 0) { av.write(b, avRun, o); avRun = -1; }
        this.secDone = false;
        this._pmtPacket(b, o, pid);
        if (!avOpen && av !== null && this.pmt !== null) avOpen = true;   // the rest of this datagram already counts
        if (this.ownPmt) {
          if (this.secDone && avOpen && pid === this.pmtPid) this._writeOwn(pid, this._pmtSec());
        } else {
          toAv = avOpen && r === R_PMT;
        }
      } else if (r === R_VIDEO) {
        this.pkAv += 1;
        toAv = avOpen;
        if (avOpen) this._video(b, o, av.pos + (avRun >= 0 ? o - avRun : 0));
      } else if (r === R_AUDIO_MAIN) {
        this.pkAv += 1;
        toAv = avOpen;
        if (avOpen && (b[o + 1] & 0x40)) this._mark(av.pos + (avRun >= 0 ? o - avRun : 0), 'audio pes');
        if (this.radio !== null) this._radioPacket(b, o, pid, ccBad);
      } else if (r === R_LATM) {
        this.pkAv += 1;
        if (avRun >= 0) { av.write(b, avRun, o); avRun = -1; }
        if (avOpen) this._latmPacket(b, o, pid, ccBad);
      } else {
        this.pkAv += 1;
        toAv = avOpen;
      }
      if (r === R_PAT || r >= R_PMT) anyAv = true;
      if (toAv) { if (avRun < 0) avRun = o; } else if (avRun >= 0) { av.write(b, avRun, o); avRun = -1; }
      if (toTb && tbOn) { if (tbRun < 0) tbRun = o; } else if (tbRun >= 0) { tb.write(b, tbRun, o); tbRun = -1; }
      if (txOn) { if (isTtx[pid]) { if (txRun < 0) txRun = o; } else if (txRun >= 0) { tx.write(b, txRun, o); txRun = -1; } }
      if (sxOn) { if (isSub[pid]) { if (sxRun < 0) sxRun = o; } else if (sxRun >= 0) { sx.write(b, sxRun, o); sxRun = -1; } }
    }
    if (avRun >= 0) av.write(b, avRun, o);
    if (tbRun >= 0) tb.write(b, tbRun, o);
    if (txRun >= 0) tx.write(b, txRun, o);
    if (sxRun >= 0) sx.write(b, sxRun, o);
    if (!anyAv) this.dgNoAv += 1;
    if (newPage && this.phase === 'playing') this._facts();   // before that the first facts name it
  }

  // ---------------------------------------------------------------- tables

  _onPat(s, raw) {
    this.patRaw = raw;
    this.secDone = true;
    const crc = s.readUInt32BE(s.length - 4);
    if (crc === this.patCrc) return;
    const pat = parsePat(s);
    if (!pat || !pat.current) return;
    this.patCrc = crc;
    this.pat = pat;
    if (this.t.pat === null) this.t.pat = Date.now();
    for (let i = 0; i < pat.programs.length; i++) {
      const pid = pat.programs[i].pid;
      if (this.role[pid] === R_NONE && this.pmtPid < 0) this.role[pid] = R_PMT_CAND;
    }
    if (this.mode === 'tables' && this.phase === 'waitPsi') this._phase('playing', 'pat');
  }

  _pmtPacket(b, o, pid) {
    let asm = this.pmtAsm[pid];
    if (!asm) {
      const self = this;
      asm = this.pmtAsm[pid] = new SectionAssembler(function (s, raw) { self._onPmt(pid, s, raw); });
    }
    asm.push(b, o);
  }

  _onPmt(pid, s, raw) {
    if (this.pmtPid >= 0 && pid !== this.pmtPid) return;
    const crc = s.readUInt32BE(s.length - 4);
    if (this.pmtPid === pid && crc === this.pmtCrc) { this.pmtRaw = raw; this.secDone = true; return; }
    const pmt = parsePmt(s);
    if (!pmt) return;
    if (this.pmtPid < 0) {
      // The channel's PMT: the first one whose streams were asked for (the box
      // sends only the requested PIDs; a PMT PID can be shared by services).
      const want = this.urlPids;
      const score = pmt.streams.filter(function (x) { return want.indexOf(x.pid) >= 0; }).length;
      if (score === 0) return;
    } else if (this.pmt && pmt.program !== this.pmt.program) {
      return;
    }
    this.pmtRaw = raw;
    this.pmtCrc = crc;
    this.pmtSec = Buffer.from(s);
    this.secDone = true;
    const first = this.pmt === null;
    this._applyPmt(pid, pmt);
    if (first) {
      this.t.pmt = Date.now();
      if (this.mode === 'av') this._phase('waitKeyframe', 'pmt');
    } else {
      this.log('PMT changed: version ' + pmt.version);
      this._facts();
    }
  }

  _applyPmt(pid, pmt) {
    const role = this.role;
    for (let p = 0; p < 8192; p++) {
      const r = role[p];
      if (r === R_PMT_CAND || r === R_PMT || r === R_VIDEO || r === R_AUDIO_MAIN || r === R_AV || r === R_LATM || r === R_DROP) role[p] = R_NONE;
    }
    this.tk.fill(0);
    const keep = {};
    keep[pid] = this.pmtAsm[pid];
    this.pmtAsm = keep;
    this.pmtPid = pid;
    this.pmt = pmt;
    role[pid] = R_PMT;
    let video = null;
    let audio = null;
    const latmPids = [];
    for (let i = 0; i < pmt.streams.length; i++) {
      const st = pmt.streams[i];
      if (role[st.pid] !== R_NONE) continue;
      if (st.kind === 'video' && !video) { video = st; role[st.pid] = R_VIDEO; this.tk[st.pid] = 1; }
      else if (st.kind === 'audio') {
        if (!audio) audio = st;
        role[st.pid] = R_AV;
        this.tk[st.pid] = 1;
        if (st.codec === 'aac_latm' && st.type === 0x11 && this.latmMode !== 'pass' && !(this.latm[st.pid] && this.latm[st.pid].failed)) latmPids.push(st.pid);
      } else if (st.kind === 'video' || st.kind === 'subtitle' || st.kind === 'teletext') role[st.pid] = R_AV;
    }
    if (pmt.pcrPid !== 0x1fff && role[pmt.pcrPid] === R_NONE) role[pmt.pcrPid] = R_AV;
    this.pcrPid = pmt.pcrPid;
    if (!video && audio) role[audio.pid] = R_AUDIO_MAIN;
    for (let i = 0; i < latmPids.length; i++) {
      const lp = latmPids[i];
      role[lp] = R_LATM;
      if (!this.latm[lp]) this.latm[lp] = { conv: new LatmToAdts({ id: this.latmMode === 'adts2' ? 1 : 0 }), cur: null, need: -1, have: 0, pts: null, sid: 0xc0, failed: null, lost: 0, pcrs: 0 };
    }
    const latmOld = Object.keys(this.latm);
    for (let i = 0; i < latmOld.length; i++) if (latmPids.indexOf(Number(latmOld[i])) < 0 && !this.latm[latmOld[i]].failed) delete this.latm[latmOld[i]];
    this._radioStream(video ? null : audio);
    this.textPids = this.textMode === 'drop' ? this._textPids(pmt) : [];
    for (let i = 0; i < this.textPids.length; i++) role[this.textPids[i]] = R_DROP;
    this._teletextPids(pmt);
    this._subtitlePids(pmt);
    // A channel without such streams keeps the box's PMT (no own PMT for nothing).
    this.ownPmt = this.psiMode === 'patpmt' || latmPids.length > 0 || this.textPids.length > 0;
    this.pmtOut = null;
    if (audio && this.ringPid !== audio.pid) { this.ringPid = audio.pid; this.ring = []; }
    const vcodec = video ? (video.codec === 'mpeg1video' ? 'mpeg2video' : video.codec) : null;
    if (!video || video.pid !== this.videoPid || vcodec !== this.videoCodec) {
      this.videoPid = video ? video.pid : -1;
      this.videoCodec = vcodec;
      this.scanner = video && (vcodec === 'h264' || vcodec === 'mpeg2video') ? new AuScanner(vcodec) : null;
      this.format = null;
      this.formatKey = '';
    }
    this.mainPid = video ? video.pid : audio ? audio.pid : -1;
    // The box sends the PIDs of the URL and no other. A picture or a sound that the PMT has
    // on another PID (moved by the broadcaster since the box's channel search) never comes.
    const asked = this.urlPids;
    const missing = asked.length ? [video, audio].filter(function (st) { return st && asked.indexOf(st.pid) < 0; }) : [];
    this.mainNotAsked = missing.length && missing[0].pid === this.mainPid ? missing[0].kind : null;
    if (missing.length) {
      this.log('the PMT has ' + missing.map(function (st) { return st.kind + ' on PID ' + st.pid; }).join(' and ') +
        ', which the URL does not ask for: the box will not send it');
    }
  }

  // The PIDs of the teletext stream: the PMT's teletext entries (descriptor
  // 0x56, VBI 0x46) whose PID the URL asks for (the box sends no other). A
  // reader of a channel that has lost its teletext gets the end of the stream.
  _teletextPids(pmt) {
    this.isTtx.fill(0);
    this.ttxPids = [];
    for (let i = 0; i < pmt.streams.length; i++) {
      const st = pmt.streams[i];
      if (st.kind !== 'teletext' || this.isTtx[st.pid] || (this.urlPids.length && this.urlPids.indexOf(st.pid) < 0)) continue;
      this.isTtx[st.pid] = 1;
      this.ttxPids.push(st.pid);
      if (!this.subPages[st.pid]) this.subPages[st.pid] = new SubtitlePages(MAX_SUB_PAGES);
    }
    if (!this.ttxPids.length && this.teletext) this.teletext.endReaders('no teletext in the new PMT');
  }

  // The PIDs of the subtitle stream: the PMT's DVB subtitle entries (descriptor
  // 0x59), by the same rules.
  _subtitlePids(pmt) {
    this.isSub.fill(0);
    this.subPids = [];
    for (let i = 0; i < pmt.streams.length; i++) {
      const st = pmt.streams[i];
      if (st.kind !== 'subtitle' || this.isSub[st.pid] || this.isTtx[st.pid] || (this.urlPids.length && this.urlPids.indexOf(st.pid) < 0)) continue;
      this.isSub[st.pid] = 1;
      this.subPids.push(st.pid);
    }
    if (!this.subPids.length && this.subtitles) this.subtitles.endReaders('no DVB subtitles in the new PMT');
  }

  // The start of a subtitle PES. Returns true if one of its services shows
  // something for the first time.
  _shown(b, o, pid) {
    const pages = shownPages(b, o);
    let news = false;
    for (let i = 0; i < pages.length; i++) {
      const key = pid + '/' + pages[i];
      if (this.subShown[key]) continue;
      const known = this.pmt.streams.some(function (x) { return x.pid === pid && x.subtitles && x.subtitles.some(function (d) { return d.compositionPage === pages[i]; }); });
      if (known) { this.subShown[key] = true; news = true; }
    }
    return news;
  }

  // text 'drop': the teletext (descriptor 0x56, VBI 0x46) and DVB subtitle
  // (0x59) PIDs of the PMT that carry nothing else the player gets: not the
  // PCR PID, and no PID that another PMT entry also names.
  _textPids(pmt) {
    const out = [];
    const st = pmt.streams;
    for (let i = 0; i < st.length; i++) {
      const pid = st[i].pid;
      if ((st[i].kind !== 'teletext' && st[i].kind !== 'subtitle') || pid === pmt.pcrPid || this.role[pid] !== R_AV || out.indexOf(pid) >= 0) continue;
      let shared = false;
      for (let k = 0; k < st.length; k++) if (st[k].pid === pid && st[k].kind !== 'teletext' && st[k].kind !== 'subtitle') shared = true;
      if (!shared) out.push(pid);
    }
    return out;
  }

  // The own PAT section (cached while PAT and PMT stay).
  _patSec() {
    const pat = this.pat;
    const key = this.patCrc + '/' + (this.pmt ? this.pmt.program : -1) + '/' + this.pmtPid;
    if (this.patOut && this.patOut.key === key) return this.patOut.sec;
    const sec = psi.patSection(pat ? pat.tsid : 1, pat ? pat.version : 0, this.pmt.program, this.pmtPid);
    this.patOut = { key: key, sec: sec };
    return sec;
  }

  // The own PMT section: LATM streams as ADTS (type 0x0F); without the PIDs
  // left out by text 'drop'; with 'patpmt' only the streams passed on.
  _pmtSec() {
    const key = this.pmtCrc + '/' + this.pmtBump;
    if (this.pmtOut && this.pmtOut.key === key) return this.pmtOut.sec;
    const self = this;
    const only = this.psiMode === 'patpmt';
    const sec = psi.editPmt(this.pmtSec, function (pid, type) {
      if (self.role[pid] === R_DROP) return -1;
      const L = self.latm[pid];
      if (L && !L.failed && self.role[pid] === R_LATM) return 0x0f;
      if (only && self.role[pid] === R_NONE) return -1;
      return type;
    }, (this.pmt.version + this.pmtBump) & 0x1f);
    this.pmtOut = { key: key, sec: sec };
    return sec;
  }

  // Own table packets into the AV stream with our own continuity counters.
  _writeOwn(pid, sec) {
    const pk = psi.sectionPackets(pid, sec);
    let cc = this.occ[pid] || 0;
    for (let i = 0; i < pk.length; i++) { psi.setCc(pk[i], cc); cc = (cc + 1) & 0x0f; this.av.write(pk[i], 0, 188); }
    this.occ[pid] = cc;
  }

  // Copies for a reader's start, numbered so that the next table of the
  // stream continues them.
  // (Asked for at every video PES: cached while table and counter stay.)
  _ownCopies(pid, sec) {
    const next = this.occ[pid] || 0;
    const c = this.copies[pid];
    if (c && c.sec === sec && c.next === next) return c.pk;
    const pk = psi.sectionPackets(pid, sec);
    let cc = (next - pk.length + 64) & 0x0f;
    for (let i = 0; i < pk.length; i++) { psi.setCc(pk[i], cc); cc = (cc + 1) & 0x0f; }
    this.copies[pid] = { sec: sec, next: next, pk: pk };
    return pk;
  }

  // ---------------------------------------------------------------- LATM

  _latmPacket(b, o, pid, ccBad) {
    const L = this.latm[pid];
    const afc = (b[o + 3] >> 4) & 3;
    let p = o + 4;
    if (afc & 2) {
      const al = b[o + 4];
      if (al >= 7 && (b[o + 5] & 0x10)) {
        // the PCR stays where it was, in a packet without payload
        L.pcrs += 1;
        this.av.write(psi.pcrPacket(pid, b, o, ((this.occ[pid] || 0) + 15) & 0x0f), 0, 188);
      }
      p += 1 + al;
    }
    if (ccBad) { if (L.cur) L.lost += 1; L.cur = null; L.conv.drop(); }
    if (!(afc & 1) || p >= o + 188) return;
    if (b[o + 1] & 0x40) {
      if (L.cur) this._latmPes(pid, L);
      if (p + 9 > o + 188 || b[p] !== 0 || b[p + 1] !== 0 || b[p + 2] !== 1) { L.cur = null; return; }
      const plen = (b[p + 4] << 8) | b[p + 5];
      const hl = b[p + 8];
      const ps = p + 9 + hl;
      L.sid = b[p + 3];
      L.pts = (b[p + 7] & 0x80) && p + 14 <= o + 188 ? readTs(b, p + 9) : null;
      L.need = plen ? plen - 3 - hl : -1;
      L.cur = [];
      L.have = 0;
      if (ps < o + 188) { L.cur.push(Buffer.from(b.subarray(ps, o + 188))); L.have += o + 188 - ps; }
    } else if (L.cur) {
      L.cur.push(Buffer.from(b.subarray(p, o + 188)));
      L.have += o + 188 - p;
    } else return;
    // an audio PES is a few kilobytes; one that never ends is dropped, not collected
    if (L.have > MAX_LATM_PES) { L.cur = null; L.lost += 1; L.conv.drop(); return; }
    if (L.need >= 0 && L.have >= L.need) this._latmPes(pid, L);
  }

  _latmPes(pid, L) {
    let payload = L.cur.length === 1 ? L.cur[0] : Buffer.concat(L.cur);
    if (L.need >= 0 && payload.length > L.need) payload = payload.subarray(0, L.need);
    L.cur = null;
    const r = L.conv.convert(payload);
    if (r === null) { this._latmFail(pid, L); return; }
    if (!r.data.length) return;
    let pts = L.pts;
    if (pts !== null && r.carried) pts = (pts - L.conv.frameTicks() + TS_WRAP) % TS_WRAP;
    const pes = Buffer.concat([psi.pesHeader(L.sid, pts === null ? null : psi.ptsBytes(pts), r.data.length), r.data]);
    const pk = psi.pesPackets(pid, pes, this.occ[pid] || 0);
    this.occ[pid] = pk.cc;
    if (pid === this.mainPid) this._mark(this.av.pos, 'audio pes');
    this.av.write(pk.buf, 0, pk.buf.length);
  }

  // The LATM stream cannot be rewrapped: pass it on as it is, with a new PMT.
  _latmFail(pid, L) {
    L.failed = L.conv.error || 'unsupported';
    this.log('LATM on PID ' + pid + ' cannot be rewrapped (' + L.failed + '): passed on unchanged');
    this.role[pid] = pid === this.mainPid ? (this.videoPid < 0 ? R_AUDIO_MAIN : R_AV) : R_AV;
    const any = Object.keys(this.latm).some(function (k) { return !this.latm[k].failed; }, this);
    if (!any && this.psiMode !== 'patpmt' && !this.textPids.length) this.ownPmt = false;
    this.pmtBump += 1;
    this.pmtOut = null;
    if (this.ownPmt) this._writeOwn(this.pmtPid, this._pmtSec());
    this._facts();
  }

  // ---------------------------------------------------------------- radio text

  // st: the audio stream of a channel without video, or null. AAC frames come
  // from the rewrapping (so not with latm 'pass'), MPEG Layer II bytes from
  // the packets.
  _radioStream(st) {
    const L = st ? this.latm[st.pid] : null;
    const on = !!st && (st.ancillary & 0x40) !== 0 && (st.codec === 'mp2' || (!!L && !L.failed));
    if (!on) { this.radio = null; this.radioPid = -1; }
    else if (!this.radio || this.radioPid !== st.pid || this.radio.codec !== st.codec) {
      this.radio = new RadioText(st.codec, st.ancillary);
      this.radioPid = st.pid;
    }
    const pids = Object.keys(this.latm);
    for (let i = 0; i < pids.length; i++) this.latm[pids[i]].conv.tap = this.latm[pids[i]] === L ? this.radio : null;
  }

  // A packet of the Layer II audio: its payload without the PES header.
  _radioPacket(b, o, pid, ccBad) {
    if (pid !== this.radioPid || this.radio.codec !== 'mp2') return;
    const damaged = (b[o + 1] & 0x80) !== 0;
    if (ccBad || damaged) this.radio.drop();
    if (damaged) return;
    const b3 = b[o + 3];
    if (!(b3 & 0x10) || (b3 & 0xc0)) return;
    let p = o + 4;
    if (b3 & 0x20) p += 1 + b[o + 4];
    if ((b[o + 1] & 0x40) && p + 9 <= o + 188) p += 9 + b[p + 8];
    if (p < o + 188) this.radio.mp2(b, p, o + 188);
  }

  // What the radio text has come to, or null: { text, title, artist, station, changedAt }.
  radioText() {
    if (!this.radio) return null;
    const o = this.radio.current();
    o.changedAt = this.radio.changedAt;
    return o;
  }

  // Counters for the stats event; null on a channel whose audio announces no RDS.
  radioInfo() { return this.radio ? this.radio.info() : null; }

  // ---------------------------------------------------------------- timing

  _pcr(b, o) {
    const pcr = b[o + 6] * 33554432 + ((b[o + 7] << 17) | (b[o + 8] << 9) | (b[o + 9] << 1) | (b[o + 10] >> 7));
    if (b[o + 5] & 0x80) this.pcrDisc += 1;
    else if (this.pcr >= 0) {
      const d = wrapDiff(pcr - this.pcr);
      if (d < 0 || d > 9000) this.pcrJumps += 1;   // backwards, or more than 100 ms between PCRs
    }
    this.pcr = pcr;
    this.pcrN += 1;
  }

  _pes(b, o, pid) {
    let p = o + 4;
    if (b[o + 3] & 0x20) p += 1 + b[o + 4];
    if (p + 14 > o + 188 || b[p] !== 0 || b[p + 1] !== 0 || b[p + 2] !== 1 || !(b[p + 7] & 0x80)) return;
    const pts = readTs(b, p + 9);
    const dts = (b[p + 7] & 0x40) && p + 19 <= o + 188 ? readTs(b, p + 14) : pts;
    let t = this.tim[pid];
    if (!t) {
      t = this.tim[pid] = { pid: pid, video: pid === this.videoPid, n: 0, lMin: Infinity, lMax: -Infinity, lSum: 0, lN: 0,
        iMin: Infinity, iMax: -Infinity, last: null, step: 0, gaps: 0, gapMax: 0, missing: 0, back: 0 };
    }
    t.n += 1;
    if (this.pcr >= 0) {
      const lead = wrapDiff(dts - this.pcr) / 90;
      if (lead < t.lMin) t.lMin = lead;
      if (lead > t.lMax) t.lMax = lead;
      if (lead < t.iMin) t.iMin = lead;
      if (lead > t.iMax) t.iMax = lead;
      t.lSum += lead;
      t.lN += 1;
    }
    if (!t.video && t.last !== null) {
      const d = wrapDiff(pts - t.last);
      if (d <= 0) t.back += 1;
      else {
        if (!t.step || d < t.step) t.step = d;
        if (d > t.step * 1.5 + 900) { t.gaps += 1; t.missing += (d - t.step) / 90; if (d / 90 > t.gapMax) t.gapMax = d / 90; }
      }
    }
    t.last = t.video ? dts : pts;
    if (pid === this.ringPid) {
      if (this.ring.length >= RING) this.ring.shift();
      this.ring.push([Date.now(), Math.round(pts / 90)]);
      if (this.startPts.audio === null && this.phase === 'playing') this.startPts.audio = Math.round(pts / 90);
    }
  }

  // Timing since the tune; `interval: true` also returns and resets the
  // per-interval lead ranges.
  timing(interval) {
    const out = { pcr: { n: this.pcrN, jumps: this.pcrJumps, disc: this.pcrDisc, pid: this.pcrPid }, pids: [], skewMs: null,
      startPts: { video: this.startPts.video, audio: this.startPts.audio, reader: this.av ? this.av.readerPts : null } };
    const keys = Object.keys(this.tim);
    let vLead = null;
    let aLead = null;
    for (let i = 0; i < keys.length; i++) {
      const t = this.tim[keys[i]];
      const e = { pid: t.pid, kind: t.video ? 'video' : 'audio', pes: t.n,
        leadMs: t.lN ? [r1(t.lMin), r1(t.lSum / t.lN), r1(t.lMax)] : null };
      if (interval) { e.lastLeadMs = t.iMin <= t.iMax ? [r1(t.iMin), r1(t.iMax)] : null; t.iMin = Infinity; t.iMax = -Infinity; }
      if (!t.video) { e.gaps = t.gaps; e.gapMaxMs = r1(t.gapMax); e.missingMs = r1(t.missing); e.back = t.back; e.stepMs = t.step ? r1(t.step / 90) : null; }
      out.pids.push(e);
      if (t.lN) {
        if (t.video && t.pid === this.videoPid) vLead = t.lSum / t.lN;
        else if (!t.video && t.pid === this.ringPid) aLead = t.lSum / t.lN;
      }
    }
    if (vLead !== null && aLead !== null) out.skewMs = Math.round(vLead - aLead);
    return out;
  }

  // Arrival time and PTS (ms) of the main audio PID's PES (newest last).
  audioRing() { return { pid: this.ringPid, list: this.ring.slice() }; }

  latmInfo() {
    const keys = Object.keys(this.latm);
    if (!keys.length) return null;
    const self = this;
    return keys.map(function (k) {
      const L = self.latm[k];
      const i = L.conv.info();
      i.pid = Number(k);
      i.failed = L.failed;
      i.lostPes = L.lost;
      i.pcrPackets = L.pcrs;
      return i;
    });
  }

  // text 'drop' on an AV tune: { pids: the PIDs left out (null until the
  // PMT is known), packets: their TS packets since the tune }; else null.
  textInfo() {
    if (this.textMode !== 'drop' || this.mode !== 'av') return null;
    return { pids: this.pmt ? this.textPids.slice() : null, packets: this.pkText };
  }

  // ---------------------------------------------------------------- video

  // A video TS packet; offset is where it lands in the AV stream.
  _video(b, o, offset) {
    const afc = (b[o + 3] >> 4) & 3;
    if (!(afc & 1)) return;
    let p = o + 4;
    if (afc & 2) p += 1 + b[o + 4];
    const end = o + 188;
    if (p >= end) return;
    const sc = this.scanner;
    if (b[o + 1] & 0x40) {
      if (sc && sc.active) this._scanDone();
      if (!sc) {
        // No scanner for this codec: start at a PES with random_access_indicator.
        const rai = (afc & 2) && b[o + 4] > 0 && (b[o + 5] & 0x40);
        if (rai || this.forceStart) this._mark(offset, this.forceStart ? 'timeout' : 'random access indicator');
        return;
      }
      if (p + 9 > end || b[p] !== 0 || b[p + 1] !== 0 || b[p + 2] !== 1) return;
      const es = p + 9 + b[p + 8];
      if (this.forceStart) { this._mark(offset, 'timeout'); this.forceStart = false; }
      sc.begin(offset, this._prefix());
      if (this.keepHead) this.head = Buffer.from(b.subarray(o, end));
      if (b[p + 7] & 0x80) sc.pts = readTs(b, p + 9);
      if (es < end) sc.push(b, es, end);
      if (sc.done) this._scanDone();
    } else if (sc && sc.active) {
      sc.push(b, p, end);
      if (sc.done) this._scanDone();
    }
  }

  _scanDone() {
    const res = this.scanner.result();
    if (res.format) {
      const f = res.format;
      const key = [f.codec, f.width, f.height, f.interlaced, f.frameRate, f.dar, f.sar, f.afd].join('|');
      const changed = key !== this.formatKey;
      this.format = f;
      this.formatKey = key;
      if (changed && this.phase === 'playing') {
        this.log('video format changed: ' + f.width + 'x' + f.height + ' ' + (f.aspect || '?'));
        this._facts();
      }
    }
    if (res.keyframe) {
      this.keyframes += 1;
      if (this.phase !== 'playing' && typeof this.scanner.pts === 'number') this.startPts.video = Math.round(this.scanner.pts / 90);
      this._mark(res.offset, res.by, res.ctx, typeof this.scanner.pts === 'number' ? Math.round(this.scanner.pts / 90) : null, this.head);
    }
  }

  _prefix() {
    const pat = this.ownPat && this.pmt ? this._ownCopies(0, this._patSec()) : this.patRaw;
    const pmt = this.ownPmt && this.pmtSec ? this._ownCopies(this.pmtPid, this._pmtSec()) : this.pmtRaw;
    return pat.concat(pmt);
  }

  _mark(offset, by, prefix, pts, head) {
    if (!this.av) return;
    this.av.mark(offset, prefix || this._prefix(), pts, head);
    if (this.phase !== 'playing') {
      this.t.start = Date.now();
      this.startBy = by;
      this.firstStartOffset = offset;
      this._phase('playing', by);
      this._facts();
    }
  }

  _phase(p, why) {
    this.phase = p;
    try { this.onPhase(p, why); } catch (e) { this.log('onPhase failed: ' + (e && e.message)); }
  }

  _facts() {
    const f = this.facts();
    const key = JSON.stringify(f);
    if (key === this.factsKey) return;
    this.factsKey = key;
    try { this.onFacts(f); } catch (e) { this.log('onFacts failed: ' + (e && e.message)); }
  }

  // The keyframe did not come: start the AV stream at the next video PES.
  startWithoutKeyframe() {
    if (this.phase === 'waitKeyframe') this.forceStart = true;
  }

  facts() {
    const pmt = this.pmt;
    if (!pmt) return null;
    let video = null;
    for (let i = 0; i < pmt.streams.length; i++) {
      if (pmt.streams[i].pid === this.videoPid) {
        const st = pmt.streams[i];
        const f = this.format;
        video = {
          pid: st.pid, index: st.index, codec: st.codec,
          profile: f ? f.profile : null, level: f ? f.level : null,
          width: f ? f.width : null, height: f ? f.height : null,
          interlaced: f ? f.interlaced : null,
          frameRate: f ? f.frameRate : null, fps: f ? f.fps : null,
          sar: f ? f.sar : null, dar: f ? f.dar : null, aspect: f ? f.aspect : null,
          afd: f && f.afd !== undefined ? f.afd : null
        };
      }
    }
    const self = this;
    return {
      tsid: this.pat ? this.pat.tsid : null,
      program: pmt.program,
      pmtPid: this.pmtPid,
      pcrPid: pmt.pcrPid,
      pmtVersion: pmt.version,
      ca: pmt.ca || pmt.streams.some(function (x) { return x.ca; }),
      psi: this.psiMode,
      video: video,
      streams: pmt.streams.map(function (x) {
        const o = { index: x.index, pid: x.pid, type: x.type, kind: x.kind, codec: x.codec, lang: x.lang,
          audioType: x.audioType, componentTag: x.componentTag };
        if (x.editorial) o.editorial = x.editorial;
        if (x.ancillary & 0x40) o.rds = true;
        if (x.subtitles) {
          o.subtitles = x.subtitles.map(function (d) { return Object.assign({}, d, { text: self.subShown[x.pid + '/' + d.compositionPage] === true }); });
        }
        if (x.pages) o.pages = x.pages;
        if (self.isTtx[x.pid] && self.subPages[x.pid].list.length) o.subtitlePages = self.subPages[x.pid].list.map(function (g) { return { page: g.no, nat: g.nat, text: g.text }; });
        if (self.role[x.pid] === R_LATM) o.out = self.latmMode;
        else if (self.role[x.pid] === R_DROP) o.out = 'drop';
        return o;
      })
    };
  }
}

module.exports = { Pipeline, PSI_MODES, LATM_MODES, TEXT_MODES };
