#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Counts which channel names have a logo at the box maker's server: asks for every candidate
// of js/logo-names.js and looks at the status. Dev only; the requests carry a file name made
// from a channel name and nothing else.
//
//   node dev/logos/count.js [names.txt] [--mock] [--json out.json] [--save dir]
//
// names.txt: one name per line, "# tv" and "# radio" head the two parts (default:
// dev/logos/names.txt). A TV name counts as HD when it has the word "HD", as the channel
// module does for the combined list. --mock: the channels of the mock engine as well.
// --save keeps the files that were found, under the server's paths: a copy that a PC page
// can load its logos from (dev/drive.html?logos=1&mirror=/<dir>/, dev/logos/sheet.html).
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const names = require('../../js/logo-names.js');
const fileKind = require('../../js/logos.js').fileKind;

const args = process.argv.slice(2);
function opt(flag) { const i = args.indexOf(flag); return i >= 0 ? args.splice(i, 2)[1] : null; }
const jsonOut = opt('--json'), saveDir = opt('--save');
const mockAt = args.indexOf('--mock');
if (mockAt >= 0) args.splice(mockAt, 1);
const file = args[0] || path.join(__dirname, 'names.txt');

const agent = new https.Agent({ keepAlive: true, maxSockets: 4 });
function get(url) {
  return new Promise((resolve) => {
    const req = https.get(url, { agent, headers: { 'user-agent': 'logo-count' }, timeout: 20000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', modified: res.headers['last-modified'] || '', body: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ status: 0, error: e.message, body: Buffer.alloc(0) }));
  });
}

function sample(text) {
  let part = 'tv';
  const out = [];
  text.split('\n').forEach((l) => {
    l = l.trim();
    if (!l) return;
    if (l[0] === '#') { if (/^# (tv|radio)$/.test(l)) part = l.slice(2); return; }
    const kind = part === 'radio' ? 'radio' : (names.fileName(l).split('_').indexOf('hd') >= 0 ? 'hd' : 'sd');
    out.push({ name: l, kind });
  });
  return out;
}

// The mock engine's channels, with separate HD and SD lists (every channel it has).
function mockChannels() {
  const engine = require('../../js/engine.mock.js')({ logos: null });
  return new Promise((resolve) => {
    engine.on('channels', (m) => { engine.mock.reset(); resolve(m.channels.map((c) => ({ name: c.name, kind: c.kind }))); });
    engine.send('loadChannels', { separate: true, radio: true });
  });
}

(async () => {
  let list = sample(fs.readFileSync(file, 'utf8'));
  if (mockAt >= 0) {
    const have = new Set(list.map((c) => c.kind + '|' + c.name));
    list = list.concat((await mockChannels()).filter((c) => !have.has(c.kind + '|' + c.name)));
  }
  const rows = [];
  let next = 0;
  async function worker() {
    while (next < list.length) {
      const ch = list[next++];
      const row = { name: ch.name, kind: ch.kind, hit: null, tried: [] };
      for (const url of names.candidates(ch.name, ch.kind)) {
        const r = await get(url);
        const p = url.slice(names.base.length);
        row.tried.push(p + ' ' + (r.status || r.error));
        if (r.status !== 200) continue;
        if (saveDir && /^[a-z]*\/?[\w()*]+\.png$/.test(p)) {
          fs.mkdirSync(path.dirname(path.join(saveDir, p)), { recursive: true });
          fs.writeFileSync(path.join(saveDir, p), r.body);
        }
        // as the app's loader sees the file (js/logos.js)
        const kind = fileKind(r.body.buffer.slice(r.body.byteOffset, r.body.byteOffset + r.body.length));
        if (kind === 'stand-in') { row.standIn = p; continue; }
        if (kind === 'logo') { row.hit = p; row.bytes = r.body.length; row.modified = r.modified; break; }
        row.tried[row.tried.length - 1] += ' ' + kind;
      }
      rows.push(row);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  agent.destroy();
  rows.sort((a, b) => list.findIndex((c) => c.name === a.name && c.kind === a.kind) - list.findIndex((c) => c.name === b.name && c.kind === b.kind));
  const by = (k) => rows.filter((r) => (k === 'tv' ? r.kind !== 'radio' : r.kind === 'radio'));
  const hits = (rs) => rs.filter((r) => r.hit).length;
  const second = rows.filter((r) => r.hit && r.tried.length > 1).length;
  console.log(rows.length + ' names: ' + hits(rows) + ' with a logo (' + hits(by('tv')) + ' of ' + by('tv').length + ' TV, ' +
    hits(by('radio')) + ' of ' + by('radio').length + ' radio), ' + second + ' by the second candidate, ' +
    new Set(rows.filter((r) => r.hit).map((r) => r.hit)).size + ' different files, ' +
    rows.reduce((s, r) => s + (r.bytes || 0), 0) + ' bytes');
  console.log('without: ' + rows.filter((r) => !r.hit).map((r) => r.name + (r.standIn ? ' (stand-in picture)' : '')).join(' | '));
  const errors = rows.filter((r) => r.tried.some((t) => !/ (200|404)$/.test(t)));
  const years = {};
  rows.filter((r) => r.hit).forEach((r) => { const y = (/\d{4}/.exec(r.modified) || ['?'])[0]; years[y] = (years[y] || 0) + 1; });
  console.log('files by year: ' + Object.keys(years).sort().map((y) => y + ' ' + years[y]).join(', '));
  if (errors.length) console.log('other answers: ' + errors.map((r) => r.tried.join(', ')).join(' | '));
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(rows, null, 1) + '\n');
})();
