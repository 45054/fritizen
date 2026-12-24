// SPDX-License-Identifier: GPL-3.0-or-later
//
// Stream facts and stream start for the recordings in fixtures/ (never
// committed; the tests skip when they are absent). The reference is ffprobe:
// run live when it is installed, otherwise the ffprobe output stored next to
// each recording (<name>.ffprobe.txt). The output stream must start at PAT,
// PMT and a keyframe (ffprobe: first video frame key_frame=1, pict_type=I);
// radio at PAT, PMT and the first audio PES.
//
// Fixtures: $FIXTURES_DIR, else <repo>/fixtures, else the main checkout's
// fixtures/ when this is a git worktree. FFPROBE=none: use the stored output.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');
const EventEmitter = require('events');
const { test, assert } = require('./lib/harness.js');
const { Pipeline } = require('../lib/pipeline.js');
const { StreamOut } = require('../lib/output.js');

const FIXTURES = [
  // name, AFD from ffprobe -show_frames side data
  ['h264-720p50-daserste', 8],
  ['h264-1080i-qvchd', 8],
  ['h264-576i-lilotv', 15],
  ['mpeg2-576i-prosieben', 8],
  ['radio-aaclatm-bayern1', null]
];

function fixturesDir() {
  const repo = path.resolve(__dirname, '..', '..');
  const cands = [];
  if (process.env.FIXTURES_DIR) cands.push(path.resolve(process.env.FIXTURES_DIR));
  cands.push(path.join(repo, 'fixtures'));
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(repo, '.git'), 'utf8'));
    if (m) cands.push(path.resolve(path.resolve(repo, m[1].trim()), '..', '..', '..', 'fixtures'));
  } catch (e) { /* not a worktree */ }
  for (const d of cands) {
    if (FIXTURES.some(function (f) { return fs.existsSync(path.join(d, f[0] + '.ts')); })) return d;
  }
  return null;
}

const DIR = fixturesDir();

let ffprobeOk = null;
function haveFfprobe() {
  if (ffprobeOk === null) {
    if (process.env.FFPROBE === 'none') { ffprobeOk = false; return false; }   // use the stored .ffprobe.txt
    try { ffprobeOk = childProcess.spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0; } catch (e) { ffprobeOk = false; }
  }
  return ffprobeOk;
}

function ffprobeJson(file, extra) {
  const r = childProcess.spawnSync('ffprobe', ['-v', 'error', '-of', 'json'].concat(extra, [file]), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(r.stdout);
}

function ratioText(r) { return r ? r[0] + ':' + r[1] : null; }

// ffprobe streams, normalized: { pid, kind, codec, lang, width, height, sar, dar, interlaced, fps }
function referenceStreams(file, txt) {
  const out = [];
  if (haveFfprobe()) {
    const j = ffprobeJson(file, ['-show_streams']);
    for (const s of j.streams) {
      const kind = s.codec_type === 'video' ? 'video' : s.codec_type === 'audio' ? 'audio' : s.codec_type === 'subtitle' ? 'subtitle' : null;
      if (!kind) continue;
      const fr = s.r_frame_rate ? s.r_frame_rate.split('/').map(Number) : null;
      out.push({
        pid: parseInt(s.id, 16), kind: kind, codec: s.codec_name, lang: s.tags && s.tags.language ? s.tags.language.split(',')[0] : '',
        width: s.width, height: s.height, sar: s.sample_aspect_ratio, dar: s.display_aspect_ratio,
        interlaced: s.field_order ? s.field_order !== 'progressive' : null, fps: fr ? fr[0] / fr[1] : null
      });
    }
    return { from: 'ffprobe', streams: out };
  }
  if (!fs.existsSync(txt)) return null;
  const re = /^\s*Stream #\d+:\d+\[0x([0-9a-f]+)\](?:\(([a-z]{3})[^)]*\))?: (Video|Audio|Subtitle): (\w+)(.*)$/;
  for (const line of fs.readFileSync(txt, 'utf8').split('\n')) {
    const m = re.exec(line);
    if (!m) continue;
    const st = { pid: parseInt(m[1], 16), kind: m[3].toLowerCase(), codec: m[4], lang: m[2] || '' };
    if (st.kind === 'video') {
      const v = /, (\d+)x(\d+) \[SAR (\d+:\d+) DAR (\d+:\d+)\], ([0-9.]+) fps/.exec(m[5]);
      st.width = +v[1]; st.height = +v[2]; st.sar = v[3]; st.dar = v[4]; st.fps = +v[5];
      st.interlaced = /(top|bottom) first/.test(m[5]) ? true : /progressive/.test(m[5]) ? false : null;
    }
    out.push(st);
  }
  return { from: path.basename(txt), streams: out };
}

function pidsOf(b) {
  const set = {};
  for (let o = 0; o + 188 <= b.length; o += 188) set[((b[o + 1] & 0x1f) << 8) | b[o + 2]] = true;
  return Object.keys(set).map(Number);
}

function fakeRes(chunks) {
  const res = new EventEmitter();
  res.write = function (c) { chunks.push(Buffer.from(c)); return true; };
  res.end = function () {};
  res.socket = { writableLength: 0 };
  return res;
}

// The recording through the pipeline in RTP-sized pieces (7 TS packets), as
// the box sends it; the PIDs of the URL are those in the file (the box sent them).
function play(b, lateAt) {
  const av = new StreamOut({ name: 'av', startPolicy: 'mark', maxBytes: 64 * 1024 * 1024 });
  const tb = new StreamOut({ name: 'tables', startPolicy: 'all' });
  const phases = [];
  let facts = null;
  const p = new Pipeline({ mode: 'av', urlPids: pidsOf(b), av: av, tables: tb,
    onPhase: function (ph, why) { phases.push(ph + ':' + why); }, onFacts: function (f) { facts = f; } });
  const first = [];
  const late = [];
  av.addReader(fakeRes(first));
  let lateAdded = false;
  for (let o = 0; o < b.length; o += 1316) {
    p.feed(b, o, Math.min(o + 1316, b.length));
    if (!lateAdded && o >= lateAt) { av.flush(); av.addReader(fakeRes(late)); lateAdded = true; }
  }
  av.flush();
  av.close('end');
  return { p: p, facts: facts, phases: phases, first: Buffer.concat(first), late: Buffer.concat(late) };
}

function pidAt(b, i) { return ((b[i * 188 + 1] & 0x1f) << 8) | b[i * 188 + 2]; }

// PAT (one or more packets: a radio mux's PAT can take two), PMT, then the
// first packet of the start PES.
function checkStart(out, f, what) {
  assert.ok(out.length > 188 * 4, what + ': output too short');
  let i = 0;
  assert.equal(pidAt(out, 0), 0, what + ': first packet is not the PAT');
  while (pidAt(out, i) === 0) i++;
  assert.equal(pidAt(out, i), f.pmtPid, what + ': the PAT is not followed by the PMT');
  while (pidAt(out, i) === f.pmtPid) i++;
  const mainPid = f.video ? f.video.pid : f.streams.filter(function (s) { return s.kind === 'audio'; })[0].pid;
  assert.equal(pidAt(out, i), mainPid, what + ': stream does not start at the ' + (f.video ? 'keyframe' : 'audio') + ' PES');
  assert.ok(out[i * 188 + 1] & 0x40, what + ': no PES start');
}

for (const fx of FIXTURES) {
  const name = fx[0];
  test('fixture ' + name + ': stream facts as ffprobe sees them; output starts at PAT, PMT, ' + (name.indexOf('radio') === 0 ? 'audio PES' : 'keyframe'), function (t) {
    const file = DIR ? path.join(DIR, name + '.ts') : null;
    if (!file || !fs.existsSync(file)) { t.skip('fixture ' + name + '.ts not present (FIXTURES_DIR)'); return; }
    const ref = referenceStreams(file, path.join(DIR, name + '.ffprobe.txt'));
    if (!ref) { t.skip('neither ffprobe nor ' + name + '.ffprobe.txt'); return; }
    const b = fs.readFileSync(file);
    const r = play(b, Math.floor(b.length * 0.6));
    const f = r.facts;
    assert.ok(f, 'no facts');
    assert.equal(r.p.syncErrors, 0);
    let compared = 0;
    for (const s of ref.streams) {
      const mine = f.streams.filter(function (x) { return x.pid === s.pid; })[0];
      if (!mine && f.pmtPid !== undefined && s.kind !== 'video' && s.kind !== 'audio' && s.kind !== 'subtitle') continue;
      assert.ok(mine, 'PID ' + s.pid + ' (' + s.codec + ') missing in the facts');
      assert.equal(mine.codec, s.codec, 'PID ' + s.pid + ' codec (' + ref.from + ')');
      assert.equal(mine.lang, s.lang, 'PID ' + s.pid + ' language');
      if (s.kind === 'video') {
        const v = f.video;
        assert.equal(v.pid, s.pid);
        assert.equal(v.width, s.width, 'width');
        assert.equal(v.height, s.height, 'height');
        assert.equal(ratioText(v.sar), s.sar, 'SAR');
        assert.equal(ratioText(v.dar), s.dar, 'DAR');
        if (s.interlaced !== null) assert.equal(v.interlaced, s.interlaced, 'interlaced');
        assert.equal(v.fps, s.fps, 'frame rate');
        assert.equal(v.afd, fx[1], 'AFD');
      }
      compared += 1;
    }
    assert.ok(compared >= 1);
    if (!ref.streams.some(function (s) { return s.kind === 'video'; })) assert.equal(f.video, null);
    checkStart(r.first, f, 'first reader');
    checkStart(r.late, f, 'late reader');
    if (haveFfprobe() && f.video) {
      const tmp = path.join(os.tmpdir(), 'fritizen-fixture-' + process.pid + '-' + name + '.ts');
      try {
        fs.writeFileSync(tmp, r.late.subarray(0, Math.min(r.late.length, 4 * 1024 * 1024)));
        const fr = ffprobeJson(tmp, ['-select_streams', 'v:0', '-show_frames', '-read_intervals', '%+#1', '-show_entries', 'frame=key_frame,pict_type']);
        assert.equal(fr.frames[0].key_frame, 1, 'first frame of the late reader is a keyframe');
        assert.equal(fr.frames[0].pict_type, 'I');
        const st = ffprobeJson(tmp, ['-show_streams']).streams.filter(function (x) { return x.codec_type === 'video'; })[0];
        assert.equal(st.width, f.video.width);
        assert.equal(st.display_aspect_ratio, ratioText(f.video.dar));
      } finally { try { fs.unlinkSync(tmp); } catch (e) { /* ignore */ } }
    }
    t.diagnostic(name + ': ' + compared + ' streams compared with ' + ref.from + ', start by ' + r.p.startBy + ', ' + r.p.keyframes + ' keyframes, CC errors ' + r.p.ccErrors);
  });
}
