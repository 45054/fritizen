#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Prints the result of an E3 round A run (dev/e3/tv-run.js): one line per case and the
// suggestions for svcTune.latm and the buffer (the rules are in dev/e3/RUN.md).
//   node dev/e3/summary.js <report.json> [--case <id>[#attempt]]
// --case prints that case record in full (JSON). Also require()d by dev/e3/desktop.js.
'use strict';
const fs = require('node:fs');

function pad(v, n) { const s = v === null || v === undefined ? '-' : String(v); return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length); }

function caseLine(c) {
  const s = c.stats && c.stats.summary ? c.stats.summary : {};
  const ans = (c.answers || []).map((a) => a.q + '=' + a.answer + (a.by === 'timeout' ? '(t)' : '')).join(' ');
  const opt = c.options || {};
  const lat = opt.svcTune && opt.svcTune.latm ? opt.svcTune.latm : '-';
  const ff = c.firstFrame || {};
  const retry = c.engine && c.engine.prepRetries ? ' retry ' + c.engine.prepRetries : '';
  return pad(c.id + '#' + c.attempt, 12) + pad(c.channel ? c.channel.name : '-', 18) + pad(c.result + (c.error ? ' ' + c.error.code : '') + retry, 22) +
    pad(ff.zapMs, 6) + pad(lat, 6) + pad(opt.bufferMs, 5) + pad(s.rtpLoss, 5) + pad(s.pauses100 === undefined ? '-' : s.pauses100 + '/' + s.maxPauseMs, 10) +
    pad(s.holds === undefined ? '-' : s.holds + '/' + s.holdMs, 10) + pad(s.ccAv, 5) + pad(s.svcCpuPctMean === undefined ? '-' : s.svcCpuPctMean + '/' + s.svcCpuPctMax, 10) +
    pad(c.outcome, 10) + ' ' + ans;
}

function lines(r) {
  const out = [];
  out.push('run ' + r.runId + ', build ' + (r.build ? r.build.commit + ' ' + r.build.builtAt : '-') + ', ' + (r.finished ? 'finished (' + r.finishReason + ')' : 'NOT finished') +
    ', ' + Math.round((r.wallMs || 0) / 1000) + ' s' + (r.error ? ', error: ' + r.error : ''));
  out.push('channels: ' + Object.keys(r.channels || {}).map((k) => k + '=' + (r.channels[k] ? r.channels[k].name + ' (' + r.channels[k].mux + ')' : '-')).join(', '));
  out.push(pad('case', 12) + pad('channel', 18) + pad('result', 22) + pad('zapMs', 6) + pad('latm', 6) + pad('buf', 5) + pad('loss', 5) + pad('pause/max', 10) +
    pad('hold/ms', 10) + pad('ccAv', 5) + pad('cpu m/max', 10) + pad('outcome', 10) + ' answers');
  for (const c of r.cases || []) out.push(caseLine(c));
  const s = r.summary;
  if (s) {
    out.push('latm: Bayern 1 ' + JSON.stringify(s.latm.scoresBayern1) + ', radio 2 (' + s.latm.radio2 + ', ' + JSON.stringify(s.latm.radio2Variants) + ') ' + JSON.stringify(s.latm.scoresRadio2) +
      ' -> suggestion ' + s.latm.suggestion + ' (' + s.latm.why + ')');
    out.push('buffer: drop-outs 1 s ' + s.buffer.dropouts1s + ', 2 s ' + s.buffer.dropouts2s + ', compare ' + s.buffer.compare + ' -> suggestion ' + s.buffer.suggestion + ' (' + s.buffer.why + ')');
    out.push('  measured 1 s ' + JSON.stringify(s.buffer.measured1s) + ', 2 s ' + JSON.stringify(s.buffer.measured2s));
    out.push('picture: ' + JSON.stringify(s.picture));
    out.push('wedotv: ' + JSON.stringify(s.wedotv) + ', Lilo.TV sound ' + s.liloSound);
    out.push('answers ' + s.answers + ', no answer ' + s.noAnswer + ', skipped ' + JSON.stringify(s.skipped) + ', repeats ' + JSON.stringify(s.repeats) +
      ', errors ' + JSON.stringify(s.errors) + ', prepare retries ' + JSON.stringify(s.retriesAfterPrepare));
  }
  out.push('page errors: ' + ((r.errors || []).length ? JSON.stringify(r.errors).slice(0, 600) : 'none') + '; visibility ' + JSON.stringify(r.visibility || []) + '; keys ' + (r.keys || []).length);
  return out;
}

module.exports = { lines, caseLine };

if (require.main === module) {
  const args = process.argv.slice(2);
  if (!args[0]) { process.stderr.write('usage: node dev/e3/summary.js <report.json> [--case <id>[#attempt]]\n'); process.exitCode = 2; return; }
  const r = JSON.parse(fs.readFileSync(args[0], 'utf8'));
  const ci = args.indexOf('--case');
  if (ci >= 0) {
    const [id, att] = String(args[ci + 1] || '').split('#');
    const c = (r.cases || []).filter((x) => x.id === id && (!att || String(x.attempt) === att)).pop();
    process.stdout.write(JSON.stringify(c || null, null, 2) + '\n');
    return;
  }
  process.stdout.write(lines(r).join('\n') + '\n');
}
