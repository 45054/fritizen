// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Feeds the SI PIDs (0, 16, 17, 18, 20) of recorded transport streams (fixtures/README.md) into
// the channel core and prints the service mapping and now/next. Enabled with FIXTURES_DIR.
//
// The channel lists come from FIXTURES_DIR/{tv,tvhd,radio}.m3u if present, otherwise from the
// box when FRITZ_BOX_LIVE=1 (plain HTTP GETs). Without lists the recordings are read in a
// session without channels: PAT, SDT and the events per service are still shown.
//
//   FIXTURES_DIR=fixtures FRITZ_BOX_LIVE=1 node --test --test-reporter=spec test/core.fixture.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { loadCore } = require('../js/core.js');
const { BOX, loadLists } = require('./core.box.js');

const WASM = path.join(__dirname, '..', 'wasm', 'channel_core.wasm');
const DIR = process.env.FIXTURES_DIR ? path.resolve(process.env.FIXTURES_DIR) : '';
const RECORDINGS = DIR && fs.existsSync(DIR)
  ? fs.readdirSync(DIR).filter((f) => f.endsWith('.ts')).sort() : [];
const skip = !DIR ? 'set FIXTURES_DIR to a directory with recordings (fixtures/README.md)'
  : (!RECORDINGS.length ? 'no recordings (*.ts) in ' + DIR
    : (!fs.existsSync(WASM) ? 'wasm/channel_core.wasm missing – build it with channel_core/build.sh' : false));

// The channels of fixtures/README.md.
const CHANNELS = {
  'h264-720p50-daserste': 'Das Erste HD',
  'h264-1080i-qvchd': 'QVC HD',
  'h264-576i-lilotv': 'Lilo.TV',
  'mpeg2-576i-prosieben': 'ProSieben',
  'radio-aaclatm-bayern1': 'Bayern 1',
};
const SI_PIDS = [0, 16, 17, 18, 20];
// All recordings are 20 s long; the time of a packet is interpolated from its file offset.
const DURATION_MS = Number(process.env.FIXTURE_SECONDS || 20) * 1000;
const STEP = 188 * 7 * 64;

function siPackets(ts) {
  const out = Buffer.alloc(ts.length);
  let n = 0;
  for (let i = 0; i + 188 <= ts.length; i += 188) {
    const pid = ((ts[i + 1] & 0x1f) << 8) | ts[i + 2];
    if (ts[i] === 0x47 && SI_PIDS.indexOf(pid) >= 0) {
      ts.copy(out, n, i, i + 188);
      n += 188;
    }
  }
  return out.subarray(0, n);
}

// The broadcast time at the start of the recording, from its first TDT/TOT.
async function startTime(si) {
  const probe = await loadCore(fs.readFileSync(WASM));
  probe.tune('probe', 0);
  for (let at = 0; at < si.length; at += STEP) {
    const time = probe.feed(si.subarray(at, at + STEP), 0).find((c) => c.type === 'time');
    if (time) return { utc: time.utc, at, change: time };
  }
  return null;
}

async function lists(core) {
  const file = (name) => path.join(DIR, name);
  if (fs.existsSync(file('tv.m3u'))) {
    const read = (name) => (fs.existsSync(file(name)) ? fs.readFileSync(file(name)) : null);
    return { source: DIR, lists: { tv: read('tv.m3u'), hd: read('tvhd.m3u'), radio: read('radio.m3u') } };
  }
  if (process.env.FRITZ_BOX_LIVE === '1') {
    const loaded = await loadLists(core, core.planLists(BOX, { separate: false, radio: true }));
    return { source: 'http://' + BOX, lists: loaded.lists };
  }
  return null;
}

const clock = (ms) => new Date(ms).toISOString().slice(11, 16);
const day = (ms) => new Date(ms).toISOString().slice(5, 10) + ' ';
// UTC; the date is shown when the programme does not start on the day of the recording
const show = (p, t0) => (p ? (day(p.start) !== day(t0) ? day(p.start) : '') + clock(p.start) + '–' +
  clock(p.end) + ' ' + JSON.stringify(p.title) : '–');

test('fixtures: service mapping and now/next from recorded SI', { skip }, async (t) => {
  const core = await loadCore(fs.readFileSync(WASM));
  const source = await lists(core);
  let channels = [];
  if (source) {
    channels = core.buildChannels(source.lists, { separate: false, radio: true }).channels;
    t.diagnostic('channel lists from ' + source.source + ': ' + channels.length + ' channels');
  } else {
    t.diagnostic('no channel lists (FIXTURES_DIR/tv.m3u or FRITZ_BOX_LIVE=1): sessions without channels');
  }

  for (const file of RECORDINGS) {
    const slug = file.replace(/\.ts$/, '');
    const ts = fs.readFileSync(path.join(DIR, file));
    const si = siPackets(ts);
    const start = await startTime(si);
    t.diagnostic('');
    t.diagnostic('== ' + file + ': ' + ts.length + ' B, SI PIDs ' + si.length + ' B (' +
      (100 * si.length / ts.length).toFixed(1) + ' %)');
    assert.ok(start, file + ': no TDT/TOT');
    const t0 = start.utc - Math.round(DURATION_MS * start.at / si.length);
    t.diagnostic('broadcast time at start ' + new Date(t0).toISOString() +
      (start.change.offsetMin !== null ? ', local offset ' + start.change.offsetMin + ' min' : ''));

    const channel = channels.find((c) => c.name === CHANNELS[slug]);
    const mux = core.tune(channel ? channel.id : slug, t0).mux;
    t.diagnostic('tuned ' + (channel ? channel.name + ' (' + channel.id + ')' : 'no channel') +
      ', multiplex ' + mux);

    const seen = {};
    let complete = null;
    const began = process.hrtime.bigint();
    for (let at = 0; at < si.length; at += STEP) {
      const nowMs = t0 + Math.round(DURATION_MS * at / si.length);
      for (const change of core.feed(si.subarray(at, at + STEP), nowMs)) {
        seen[change.type] = (seen[change.type] || 0) + 1;
        if (change.type === 'service' && change.channelId === (channel && channel.id)) {
          t.diagnostic('+' + (nowMs - t0) + ' ms service ' + JSON.stringify(change));
        }
        if (change.type === 'mux' && change.complete && complete === null) complete = nowMs - t0;
      }
    }
    const elapsed = Number(process.hrtime.bigint() - began) / 1e6;
    const end = t0 + DURATION_MS;
    const session = core.session();
    t.diagnostic('fed in ' + elapsed.toFixed(1) + ' ms; changes ' + JSON.stringify(seen) +
      '; sections ' + JSON.stringify(session.sections) + ', EIT sections ' + session.eitSections);
    t.diagnostic('PAT: tsid ' + session.transportStreamId + ', onid ' + session.originalNetworkId + ', ' +
      session.programs.length + ' programs; SDT: ' +
      session.services.map((s) => s[0] + '=' + JSON.stringify(s[1])).join(', '));
    t.diagnostic('complete: ' + (complete === null ? 'no (deadline +' + (session.deadline - t0) + ' ms)'
      : '+' + complete + ' ms'));

    if (channel) {
      for (const pair of session.mapped) {
        const c = channels.find((x) => x.id === pair[0]);
        const nn = core.nowNext(pair[0], end);
        t.diagnostic((pair[0] === channel.id ? '* ' : '  ') + c.name.padEnd(18) + ' → ' +
          pair[1].onid + '/' + pair[1].tsid + '/' + pair[1].sid + '  ' + core.status(pair[0], end).status.padEnd(4) +
          ' now ' + show(nn.now, t0) + ', next ' + show(nn.next, t0));
      }
      const nn = core.nowNext(channel.id, end);
      const epg = core.epgFor(channel.id, end, 8);
      t.diagnostic(channel.name + ': ' + epg.events.length + ' programmes within 12 h: ' +
        epg.events.map((p) => clock(p.start) + ' ' + p.title).join(' | ') + ' (UTC)');
      assert.ok(session.mapped.some((pair) => pair[0] === channel.id), channel.name + ' is not mapped');
      assert.ok(nn.now, channel.name + ': no current programme');
    } else {
      for (const program of session.programs.filter((p) => p[0] !== 0)) {
        const events = core.serviceEvents(session.originalNetworkId, session.transportStreamId, program[0], end);
        const name = (session.services.find((s) => s[0] === program[0]) || [0, '?'])[1];
        t.diagnostic('  service ' + program[0] + ' ' + JSON.stringify(name) + ' (PMT ' + program[1] + '): ' +
          events.length + ' programmes' + (events.length ? ', first ' + show(events[0], t0) : ''));
      }
      assert.ok(session.programs.length > 0, file + ': no PAT');
    }
    core.untune(end);
  }
});
