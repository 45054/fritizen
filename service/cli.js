#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
//
// PC command-line tool for the relay service: tunes one channel on the real
// FRITZ!Box (by name from the box's M3U lists, or by URL), serves the
// transport stream on http://127.0.0.1 and/or writes it to a file for N
// seconds, prints the statistics, and always ends with TEARDOWN (also on
// Ctrl-C, SIGTERM and SIGHUP). It runs the same service code as the TV.
//
// One tune per run: no channel changes. Run it under tools/box-lock.
//   tools/box-lock node service/cli.js --channel "Das Erste HD" --seconds 20 --out /tmp/a.ts
//   node service/cli.js --describe
'use strict';

const fs = require('fs');
const os = require('os');
const http = require('http');
const { createService, VERSION } = require('./lib/service.js');
const { describeBox } = require('./lib/rtsp.js');
const { isIpv4 } = require('./lib/target.js');

const MAX_SECONDS = 900;

const HELP = [
  'usage: node service/cli.js [options]',
  '  --describe               sessionless DESCRIBE: list the streams the box serves (tunes nothing)',
  '  --channel <name>         tune the channel with this exact name from the box\'s M3U lists',
  '  --list <name>            list to search: tv, tvhd, tvsd or radio (default: tv, then radio)',
  '  --url <rtsp url>         tune this URL instead of --channel',
  '  --tables-only            tables-only tune (pids=0,16,17,18,20), as for the EPG sweep',
  '  --seconds <n>            hold the stream n seconds (default 20, at most ' + MAX_SECONDS + ')',
  '  --out <file>             write the AV stream (/av.ts) to a file (an in-process HTTP reader)',
  '  --tables-out <file>      write the tables stream (/tables.ts) to a file',
  '  --listen <ip:port>       HTTP listener (default 127.0.0.1:18791); readers may also come from outside',
  '  --stats-every <s>        print a statistics line every s seconds (default 10)',
  '  --json <file>            write the final summary as JSON',
  '  --box <ip>               box address (default 192.168.178.1)',
  '  --connect <ip:port>      send RTSP there instead of the box (fake box)',
  '  --state-dir <dir>        where the session file lives (default: the system temp directory)',
  '  --verbose                print the service log'
].join('\n');

function parseArgs(argv) {
  const o = { seconds: 20, statsEvery: 10, listen: { host: '127.0.0.1', port: 18791 }, box: '192.168.178.1' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    const need = function () { if (v === undefined) throw new Error(a + ' needs a value'); i++; return v; };
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--describe') o.describe = true;
    else if (a === '--channel') o.channel = need();
    else if (a === '--list') o.list = need();
    else if (a === '--url') o.url = need();
    else if (a === '--tables-only') o.tablesOnly = true;
    else if (a === '--seconds') o.seconds = parseFloat(need());
    else if (a === '--out') o.out = need();
    else if (a === '--tables-out') o.tablesOut = need();
    else if (a === '--listen') {
      const m = /^([0-9.]+):([0-9]{1,5})$/.exec(need());
      if (!m || !isIpv4(m[1])) throw new Error('bad --listen');
      o.listen = { host: m[1], port: parseInt(m[2], 10) };
    } else if (a === '--stats-every') o.statsEvery = parseFloat(need());
    else if (a === '--json') o.json = need();
    else if (a === '--box') o.box = need();
    else if (a === '--connect') {
      const m = /^([0-9.]+):([0-9]{1,5})$/.exec(need());
      if (!m || !isIpv4(m[1])) throw new Error('bad --connect');
      o.connect = { host: m[1], port: parseInt(m[2], 10) };
    } else if (a === '--state-dir') o.stateDir = need();
    else if (a === '--verbose') o.verbose = true;
    else throw new Error('unknown option ' + a);
  }
  if (!isIpv4(o.box)) throw new Error('--box must be an IPv4 literal');
  if (!(o.seconds > 0) || o.seconds > MAX_SECONDS) throw new Error('--seconds must be between 0 and ' + MAX_SECONDS);
  if (o.list && !/^(tv|tvhd|tvsd|radio)$/.test(o.list)) throw new Error('--list must be tv, tvhd, tvsd or radio');
  return o;
}

function httpGetText(url, timeoutMs, cb) {
  let done = false;
  function finish(err, text, code) { if (!done) { done = true; cb(err, text, code); } }
  const req = http.get(url, function (res) {
    const chunks = [];
    res.on('data', function (d) { chunks.push(d); });
    res.on('end', function () { finish(null, Buffer.concat(chunks).toString('utf8'), res.statusCode); });
    res.on('error', finish);
  });
  req.setTimeout(timeoutMs, function () { finish(new Error('timeout after ' + timeoutMs + ' ms')); req.abort(); });
  req.on('error', function (e) { finish(e); });
}

function parseM3u(text) {
  const out = [];
  let name = null;
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (l.indexOf('#EXTINF') === 0) { const c = l.indexOf(','); name = c >= 0 ? l.slice(c + 1).trim() : null; }
    else if (l.indexOf('rtsp://') === 0) { out.push({ name: name || l, url: l }); name = null; }
  }
  return out;
}

// cb(err, { name, url, list })
function findChannel(box, name, list, cb) {
  const lists = list ? [list] : ['tv', 'radio'];
  let i = 0;
  function next() {
    if (i >= lists.length) { cb(new Error('no channel named "' + name + '" in ' + lists.join(', '))); return; }
    const l = lists[i++];
    const url = 'http://' + box + '/dvb/m3u/' + l + '.m3u';
    httpGetText(url, 5000, function (err, text, code) {
      if (err || code !== 200) { cb(new Error(url + ': ' + (err ? err.message : 'HTTP ' + code))); return; }
      const ch = parseM3u(text).filter(function (c) { return c.name === name; })[0];
      if (ch) cb(null, { name: ch.name, url: ch.url, list: l }); else next();
    });
  }
  next();
}

function mb(n) { return Math.round(n / 1048576 * 10) / 10; }

function mem() { const m = process.memoryUsage(); return { rssMB: mb(m.rss), heapUsedMB: mb(m.heapUsed), externalMB: mb(m.external) }; }

function describeCli(o) {
  const target = o.connect || { host: o.box, port: 554 };
  describeBox(target, { host: o.box, port: 554 }, null, function (r) {
    if (!r.ok) { console.log('DESCRIBE failed: ' + r.error); process.exitCode = 1; return; }
    console.log(new Date().toISOString() + ' DESCRIBE ' + r.code + ': ' + r.streams.length + ' stream(s) on the box');
    for (let i = 0; i < r.streams.length; i++) {
      const s = r.streams[i];
      console.log('  ' + s.control + ' ' + s.mode + ' tuner=' + s.tuner + ' pids=' + s.pids);
    }
  });
}

function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message + '\n' + HELP); process.exitCode = 2; return; }
  if (o.help) { console.log(HELP); return; }
  if (o.describe) { describeCli(o); return; }
  if (!o.channel && !o.url) { console.error('--channel or --url is needed\n' + HELP); process.exitCode = 2; return; }

  const cpu0 = process.cpuUsage();
  const t0 = Date.now();
  let finishing = false;
  let tuneId = null;
  let statsTimer = null;
  let holdTimer = null;
  let cpuStreamStart = null;
  let lastState = null;
  const readers = [];
  const errors = [];
  // Events from the service, printed as they come (the same objects as on /events).
  function onEvent(ev) {
    if (ev.type === 'state' && ev.phase !== lastState) {
      lastState = ev.phase;
      log('state ' + ev.phase + (ev.reason ? ' (' + ev.reason + ')' : '') + (ev.timing ? ' timing ' + JSON.stringify(ev.timing) : ''));
    } else if (ev.type === 'facts') {
      log('facts ' + JSON.stringify(ev));
    } else if (ev.type === 'error') {
      errors.push(ev);
      log('error ' + ev.code + ': ' + ev.detail + (ev.fatal ? ' (session ends)' : ''));
      if (ev.fatal) setTimeout(function () { finish('error ' + ev.code); }, 50);
    }
  }
  const svc = createService({
    box: o.box, connect: o.connect || null, listen: [o.listen], allowRemote: false, stateDir: o.stateDir || os.tmpdir(),
    pageSilentMs: 0, readerWaitMs: 0, readerGoneMs: 0, logToConsole: !!o.verbose, onEvent: onEvent
  });
  const memStart = mem();
  let maxRss = memStart.rssMB;

  function log(line) { console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6) + ' s  ' + line); }

  function statsLine() {
    const st = svc.status();
    const s = st.tune && st.tune.session;
    if (!s) return;
    const r = s.rtp;
    const m = mem();
    if (m.rssMB > maxRss) maxRss = m.rssMB;
    log('rtp ' + r.packets + ' pkts, lost ' + r.lost + ' in ' + r.lossEvents + ' events, empty ' + r.empty +
      ', max gap ' + r.maxGapMs + ' ms, gaps >=100/200/500 ms ' + r.gaps.ge100 + '/' + r.gaps.ge200 + '/' + r.gaps.ge500 +
      ', cc errors ' + (s.ts ? s.ts.ccErrors : '-') + ', ' + r.mbps + ' Mbit/s, out ' +
      mb((s.output.av ? s.output.av.bytesOut : 0) + s.output.tables.bytesOut) + ' MB, rss ' + m.rssMB + ' MB');
  }

  function finish(why) {
    if (finishing) return;
    finishing = true;
    if (statsTimer) clearInterval(statsTimer);
    if (holdTimer) clearTimeout(holdTimer);
    log('finishing: ' + why);
    const before = svc.status();
    const memEnd = mem();
    const cpu = process.cpuUsage(cpu0);
    const cpuStream = cpuStreamStart ? process.cpuUsage(cpuStreamStart.cpu) : null;
    const streamMs = cpuStreamStart ? Date.now() - cpuStreamStart.at : 0;
    svc.stop('cli: ' + why, function (res) {
      // An error may have ended the session before (its TEARDOWN is the last one).
      const td = (res && res.teardown) || svc.lastTeardown;
      log('TEARDOWN -> ' + (td ? td.result + (td.rttMs !== null ? ' (' + td.rttMs + ' ms)' : '') : 'nothing to tear down'));
      const sess = before.tune && before.tune.session;
      const pkts = sess ? sess.rtp.packets : 0;
      const summary = {
        tool: 'fritizen-relay cli ' + VERSION, node: process.version, why: why,
        tune: before.tune ? { id: before.tune.id, url: before.tune.url, mode: before.tune.mode, timing: before.tune.timing } : null,
        state: before.state, facts: before.facts, lastError: before.lastError,
        session: sess, teardown: td || null,
        readers: readers.map(function (x) { return { path: x.path, bytes: x.bytes, status: x.status, file: x.file }; }),
        memory: { start: memStart, end: memEnd, maxRssMB: Math.max(maxRss, memEnd.rssMB) },
        cpu: {
          wholeRunMs: { user: Math.round(cpu.user / 1000), system: Math.round(cpu.system / 1000) },
          streamingMs: cpuStream ? { user: Math.round(cpuStream.user / 1000), system: Math.round(cpuStream.system / 1000), wallMs: streamMs,
            percentOfOneCore: streamMs ? Math.round((cpuStream.user + cpuStream.system) / 10 / streamMs * 100) / 100 : null,
            usPerRtpPacket: pkts ? Math.round((cpuStream.user + cpuStream.system) / pkts * 100) / 100 : null } : null
        },
        errors: errors
      };
      console.log('SUMMARY ' + JSON.stringify(summary));
      if (o.json) { try { fs.writeFileSync(o.json, JSON.stringify(summary, null, 2)); } catch (e) { console.error('--json: ' + e.message); } }
      for (let i = 0; i < readers.length; i++) if (readers[i].ws) readers[i].ws.end();
      svc.shutdown('cli done', function () {
        process.exitCode = !td || td.result === 200 ? (before.lastError ? 3 : 0) : 1;
        setTimeout(function () { process.exit(process.exitCode); }, 300).unref();
      });
    });
  }

  function addReader(path, file) {
    const port = svc.listenResults[0].port;
    const rec = { path: path, file: file, bytes: 0, status: null, ws: fs.createWriteStream(file) };
    readers.push(rec);
    const req = http.get({ host: o.listen.host, port: port, path: path + '?tune=' + tuneId }, function (res) {
      rec.status = res.statusCode;
      res.on('data', function (d) { rec.bytes += d.length; rec.ws.write(d); });
      res.on('end', function () { log(path + ' reader ended after ' + mb(rec.bytes) + ' MB'); });
    });
    req.on('error', function (e) { log(path + ' reader: ' + e.message); });
  }

  ['SIGINT', 'SIGTERM', 'SIGHUP'].forEach(function (sig) { process.on(sig, function () { finish('signal ' + sig); }); });

  svc.start(function (err) {
    if (err) { console.error('listen: ' + err.message); process.exitCode = 2; svc.shutdown('listen failed'); return; }
    log('fritizen-relay ' + VERSION + ' on node ' + process.version + ', http://' + o.listen.host + ':' + svc.listenResults[0].port +
      '/, memory ' + JSON.stringify(memStart));
    const go = function (ch) {
      log('tune ' + (ch.name ? '"' + ch.name + '" (' + ch.list + '.m3u) ' : '') + ch.url + (o.tablesOnly ? ' [tables only]' : ''));
      svc.tune({ url: ch.url, mode: o.tablesOnly ? 'tables' : 'av' }, function (r) {
        if (!r.ok) {
          log('tune failed: ' + r.error.code + ': ' + r.error.detail);
          errors.push(r.error);
          finish('tune failed');
          return;
        }
        tuneId = r.tuneId;
        cpuStreamStart = { cpu: process.cpuUsage(), at: Date.now() };
        log('tuned: session ' + r.sessionId + ', stream ' + r.streamId + ', timing ' + JSON.stringify(r.timing));
        log('readers: http://' + o.listen.host + ':' + svc.listenResults[0].port + '/' + (o.tablesOnly ? 'tables.ts' : 'av.ts') + '?tune=' + tuneId);
        if (o.out && !o.tablesOnly) addReader('/av.ts', o.out);
        if (o.tablesOut) addReader('/tables.ts', o.tablesOut);
        if (o.statsEvery > 0) statsTimer = setInterval(statsLine, o.statsEvery * 1000);
        holdTimer = setTimeout(function () { statsLine(); finish('held ' + o.seconds + ' s'); }, o.seconds * 1000);
      });
    };
    if (o.url) go({ url: o.url });
    else {
      findChannel(o.box, o.channel, o.list, function (e2, ch) {
        if (e2) { log(e2.message); errors.push({ code: 'NO_CHANNEL', detail: e2.message }); finish('no channel'); return; }
        go(ch);
      });
    }
  });
}

if (require.main === module) main();

module.exports = { parseArgs, parseM3u };
