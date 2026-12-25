#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Desktop run of E3 round A (dev/e3/round-a.html + dev/e3/tv-run.js), without TV and box:
//   - the relay service on a fake box (test/engine.env.js) with the recordings of fixtures/
//     (Bayern 1, QVC HD, Lilo.TV; synthetic stand-ins with --synth or without fixtures), plus a
//     synthetic "Bayern 2" on Bayern 1's multiplex and "wedotv Movies HD" (H.264, ADTS AAC);
//   - the round A page with the fake AVPlay and a fake tizen (dev/fake-tv.js) in headless
//     Chromium, waits shortened by FTV_E3.timeScale (the 4 s tune gap is not shortened);
//   - mode `keys`: the key robot dev/e3/demo.js answers; mode `none`: no key at all; mode
//     `resume`: as `keys`, but the page is reloaded once while the second radio plays (the app
//     closed and opened again; the run must continue with that case).
// Checks that the page gets to "Fertig", what the report holds, and the box side (methods,
// 4 s between SETUPs, no PLAY on an open session, nothing left open).
//
// usage: node dev/e3/desktop.js [--mode keys|none|resume|both|all] [--synth] [--scale 0.12] [--json] [--shots]
//                               [--package build/tv/e3/fritizen-e3-a.wgt] [--late-ms 2000]
//   --late-ms: the service is not running until the page asks for it (the fake tizen's launch),
//   then listens that much later, as on the TV (1.2-2.2 s measured); 0: it runs from the start.
//   --package: run the built package instead of the sources: its files are served as they are,
//   only the receiver URL in its index.html is pointed at this process (nothing goes to the
//   address built in) and the fakes (and the robot) are added.
//   Reports go to build/e3-desktop/<mode>.json (and .progress.jsonl). --shots: a screenshot of
//   the first screen of each kind (through the DevTools protocol; Node with WebSocket) to
//   build/e3-desktop/shots/. CHROMIUM (default chromium), RUN_TIMEOUT_MS (default 420000 per
//   mode), FIXTURES_DIR.
// Exit code 0 when every check passed.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const env = require('../../test/engine.env.js');
const synth = require('../../service/test/lib/synth.js');
const summary = require('./summary.js');

const args = process.argv.slice(2);
const opt = (name, def) => (args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : def);
const MODE = opt('--mode', 'both');
const SYNTH = args.includes('--synth');
const JSON_OUT = args.includes('--json');
const SCALE = Number(opt('--scale', '0.12'));
const TIMEOUT = Number(process.env.RUN_TIMEOUT_MS || 420000);
const OUT = path.join(env.ROOT, 'build', 'e3-desktop');
const SHOTS = args.includes('--shots');
const PACKAGE = opt('--package', null);
const LATE = Number(opt('--late-ms', '2000'));
const FAKES = '<script src="dev/fake-tv.js"></script>\n<script>FTV_FAKE.install(window, ' +
  JSON.stringify(Object.assign({ tizen: true, avplay: { prepareBytes: 65536 } }, LATE > 0 ? { launchUrl: env.LAUNCH_PATH } : {})) + ');</script>';
let packageDir = null;
function unpack() {
  if (!PACKAGE || packageDir) return packageDir;
  packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fritizen-e3pkg-'));
  childProcess.execFileSync('unzip', ['-q', path.resolve(PACKAGE), '-d', packageDir]);
  return packageDir;
}

// Screenshots through the DevTools protocol: the first screen of each kind (and page look).
async function shooter(wsUrl, mode, dir) {
  if (typeof WebSocket !== 'function') return { stop: async () => ['no WebSocket in this Node'] };
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); const answer = pending.get(m.id); if (typeof answer === 'function') { pending.delete(m.id); answer(m); } };
  const send = (method, params, sessionId) => new Promise((resolve) => {
    const n = ++id; pending.set(n, resolve);
    ws.send(JSON.stringify(Object.assign({ id: n, method, params: params || {} }, sessionId ? { sessionId } : {})));
  });
  let sessionId = null;
  for (let i = 0; i < 50 && !sessionId; i++) {
    const t = await send('Target.getTargets');
    const page = (t.result.targetInfos || []).find((x) => x.type === 'page');
    if (page) sessionId = (await send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).result.sessionId;
    else await env.sleep(100);
  }
  // the TV's page size, whatever the headless window has
  await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false }, sessionId);
  const taken = {}, files = [];
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      await env.sleep(250);
      const r = await send('Runtime.evaluate', { expression: 'JSON.stringify([window.FTV_E3_STATE ? FTV_E3_STATE() : null, document.body.className])', returnByValue: true }, sessionId);
      let st;
      try { st = JSON.parse(r.result.result.value); } catch (e) { continue; }
      if (!st[0]) continue;
      const key = st[0].name + (/is-plane/.test(st[1]) ? '-tv' : '') + (st[0].name === 'ask' && st[0].q ? '-' + st[0].q : '');
      if (taken[key] || Date.now() - st[0].at < 700) continue;
      taken[key] = true;
      const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
      if (shot.result && shot.result.data) {
        const f = path.join(dir, mode + '-' + String(files.length + 1).padStart(2, '0') + '-' + key + '.png');
        fs.writeFileSync(f, Buffer.from(shot.result.data, 'base64'));
        files.push(path.relative(env.ROOT, f));
      }
    }
  })();
  return { stop: async () => { stopped = true; await loop.catch(() => {}); try { ws.close(); } catch (e) { /* ignore */ } return files; } };
}

function synthTv(name, freq, v, audioType) {
  const c = synth.channel({ video: 'h264', v, seconds: 2, audio: [{ pid: 0x102, type: audioType, lang: 'deu', audioType: 0 }] });
  return { name, freq, kind: 'tv', pids: [0, 16, 17, 18, 20, 0x100, 0x101, 0x102], source: { data: c.data, bps: c.bps } };
}

function channels() {
  const fx = SYNTH ? null : env.fixturesDir();
  let list = [];
  if (fx) list = env.fixtureChannels(fx).filter((c) => ['Bayern 1', 'QVC HD', 'Lilo.TV', 'Das Erste HD'].includes(c.name));
  const have = (n) => list.some((c) => c.name === n);
  if (!have('Bayern 1')) {
    const r = synth.channel({ video: null, seconds: 2, audio: [{ pid: 0x102, type: 0x11, lang: 'deu', audioType: 0 }] });
    list.push({ name: 'Bayern 1', freq: 306, kind: 'radio', pids: [0, 16, 17, 18, 20, 0x100, 0x102], source: { data: r.data, bps: r.bps } });
  }
  if (!have('QVC HD')) list.push(synthTv('QVC HD', 354, { width: 1920, height: 1080, interlaced: true, fps: 25, aspect: '16:9' }, 0x81));
  if (!have('Lilo.TV')) list.push(synthTv('Lilo.TV', 362, { width: 720, height: 576, interlaced: true, fps: 25, aspect: '16:9' }, 0x04));
  const b1 = list.find((c) => c.name === 'Bayern 1');
  // the same multiplex as Bayern 1 (the fake box sends that recording); another PID list,
  // so another channel id
  list.push({ name: 'Bayern 2', freq: b1.freq, kind: 'radio', pids: b1.pids.concat([0x1ffe]), source: null });
  list.push(synthTv('wedotv Movies HD', 370, { width: 1920, height: 1080, interlaced: false, fps: 25, aspect: '16:9' }, 0x0f));
  return { list, source: (fx ? 'fixtures (' + fx + ') and synthetic' : 'synthetic') + (PACKAGE ? ', package ' + PACKAGE : ', sources') };
}

function commit() {
  try { return childProcess.execSync('git rev-parse --short HEAD', { cwd: env.ROOT }).toString().trim(); } catch (e) { return 'unknown'; }
}

function e3Config(mode, base) {
  const c = { report: base.replace(/\/$/, ''), timeScale: SCALE, demo: mode === 'none' ? 'none' : 'keys' };
  if (mode === 'resume') c.demoReload = 'r2-adts';
  return c;
}

function packagePage(mode, serviceBase, base) {
  const html = fs.readFileSync(path.join(unpack(), 'index.html'), 'utf8');
  const marker = '<link rel="stylesheet" href="dev/e3/round-a.css">';
  if (html.split(marker).length !== 2 || !/window\.FTV_E3=\{"report"/.test(html) || !/window\.FTV_BUILD=\{"commit"/.test(html)) throw new Error('the package index.html is not a round A page with its configuration');
  const cfg = '<script>window.FTV_ENGINE_CONFIG=' + JSON.stringify({ serviceBase, listBase: base }) + ';window.FTV_E3_BUILT=window.FTV_E3;window.FTV_E3=' +
    JSON.stringify(e3Config(mode, base)) + ';</script>\n' +
    FAKES + '\n' + (mode !== 'none' ? '<script src="dev/e3/demo.js"></script>\n' : '');
  return html.replace(marker, cfg + marker);
}

function pageHtml(mode, serviceBase, base) {
  if (PACKAGE) return packagePage(mode, serviceBase, base);
  const html = fs.readFileSync(path.join(env.ROOT, 'dev', 'e3', 'round-a.html'), 'utf8');
  const marker = '<!--FTV_E3_CONFIG-->';
  if (html.split(marker).length !== 2) throw new Error('marker not found in dev/e3/round-a.html');
  const cfg = '<script>window.FTV_ENGINE_CONFIG=' + JSON.stringify({ serviceBase, listBase: base }) + ';window.FTV_E3=' +
    JSON.stringify(e3Config(mode, base)) + ';window.FTV_BUILD=' +
    JSON.stringify({ commit: commit() + '-desktop', builtAt: new Date().toISOString() }) + ';</script>\n' +
    FAKES + (mode !== 'none' ? '\n<script src="dev/e3/demo.js"></script>' : '');
  return html.replace(marker, cfg);
}

async function runMode(mode) {
  const ch = channels();
  const world = await env.startWorld({ channels: ch.list });
  if (LATE > 0) await world.late(LATE);
  const progress = [];
  let gotReport;
  const reported = new Promise((r) => { gotReport = r; });
  let exited = null;
  const body = (req, cb) => { const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => cb(Buffer.concat(parts).toString('utf8'))); };
  const t0 = Date.now();
  const app = await env.listServer(ch.list, {
    staticRoot: PACKAGE ? unpack() : env.ROOT,
    extra: (req, res, u) => {
      if (env.serviceAsk(world, req, res, u)) return true;
      // with --package: the fakes and the robot come from the sources (not in the package)
      if (PACKAGE && (u.pathname === '/dev/fake-tv.js' || u.pathname === '/dev/e3/demo.js')) {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(fs.readFileSync(path.join(env.ROOT, u.pathname)));
        return true;
      }
      if (u.pathname === '/e3-run.html') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(pageHtml(mode, world.serviceBase, 'http://' + req.headers.host + '/'));
        return true;
      }
      if (u.pathname === '/progress' && req.method === 'POST') {
        body(req, (b) => {
          res.end('ok');
          try {
            const p = JSON.parse(b);
            progress.push(p);
            if (/^App wird beendet/.test(p.say)) exited = p;
            if (!JSON_OUT) console.log('  [' + mode + '] ' + String(Math.round((Date.now() - t0) / 100) / 10).padStart(6) + ' s  ' + String(p.say).slice(0, 200));
          } catch (e) { /* ignore */ }
        });
        return true;
      }
      if (u.pathname === '/report' && req.method === 'POST') {
        body(req, (b) => { res.end('ok'); try { gotReport(JSON.parse(b)); } catch (e) { gotReport({ ok: false, error: 'bad report: ' + e.message }); } });
        return true;
      }
      return false;
    }
  });
  const url = app.base + 'e3-run.html';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fritizen-e3a-'));
  const chrome = childProcess.spawn(process.env.CHROMIUM || 'chromium', [
    '--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--mute-audio', '--user-data-dir=' + profile,
    '--window-size=1920,1080', '--remote-debugging-port=0', '--autoplay-policy=no-user-gesture-required', url
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  chrome.stderr.on('data', (d) => { stderr += d; if (stderr.length > 20000) stderr = stderr.slice(-20000); });
  let shots = null;
  if (SHOTS) {
    const ws = await env.waitFor(() => (/DevTools listening on (ws:\/\/\S+)/.exec(stderr) || [])[1], 10000, 'DevTools URL');
    const dir = path.join(OUT, 'shots');
    fs.mkdirSync(dir, { recursive: true });
    shots = await shooter(ws, mode, dir);
  }
  let limitTimer = null;
  const report = await Promise.race([reported, new Promise((r) => { limitTimer = setTimeout(() => r({ ok: false, error: 'no report within ' + TIMEOUT + ' ms' }), TIMEOUT); })]);
  clearTimeout(limitTimer);
  // keys: the robot closes the app on "Fertig"
  if (mode !== 'none') { const until = Date.now() + 8000; while (!exited && Date.now() < until) await env.sleep(100); }
  else await env.sleep(2000);
  const wallMs = Date.now() - t0;
  const shotFiles = shots ? await shots.stop() : [];
  const boxLog = world.box.log();
  const open = world.box.openSessions();
  const svcPhase = world.svc.status().state;
  const late = env.lateSummary(world, boxLog);
  chrome.kill('SIGTERM');
  await env.sleep(800);
  await app.close();
  await world.close();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, mode + '.json'), JSON.stringify(report, null, 1));
  fs.writeFileSync(path.join(OUT, mode + '.progress.jsonl'), progress.map((p) => JSON.stringify(p)).join('\n') + '\n');
  return { mode, report, progress, boxLog, open, svcPhase, wallMs, exited, source: ch.source + (LATE > 0 ? ', service ' + LATE + ' ms late' : ''), stderr, shotFiles, late };
}

const CASE_FIELDS = ['id', 'attempt', 'channel', 'options', 'requestedAt', 'result', 'afterMs', 'phases', 'firstFrame', 'tracks', 'error', 'engine',
  'avTracks', 'streamInfo', 'facts', 'stats', 'watch', 'answers', 'outcome'];
const STAT_FIELDS = ['rtpLoss', 'ccErrors', 'ccAv', 'pauses100', 'maxPauseMs', 'holds', 'holdMs', 'bufferMs', 'svcCpuPctMean', 'svcCpuPctMax', 'svcUp', 'restarts'];
const REPORT_FIELDS = ['kind', 'ok', 'finished', 'finishReason', 'build', 'runId', 'startedAt', 'finishedAt', 'wallMs', 'ua', 'channels', 'list', 'cases',
  'summary', 'visibility', 'keys', 'errors', 'engine', 'service', 'reportPosts'];

function checksOf(run) {
  const checks = [];
  const check = (name, ok, info) => checks.push({ name, ok: !!ok, info: info === undefined ? '' : String(info) });
  const r = run.report || {};
  check('report arrived and the run finished', r.ok && r.finished && r.finishReason === 'all cases', (r.finishReason || r.error || '') + ', ' + Math.round((r.wallMs || 0) / 1000) + ' s');
  check('the service started late, as on the TV, and the page waited for it', run.late.ok, run.late.info);
  check('no page errors', (r.errors || []).length === 0, JSON.stringify(r.errors || []).slice(0, 400));
  const missing = REPORT_FIELDS.filter((f) => !(f in r));
  check('report has every top-level field', missing.length === 0, missing.join(','));
  const played = (r.cases || []).filter((c) => c.result === 'playing');
  const caseGaps = [];
  for (const c of played) {
    const m = CASE_FIELDS.filter((f) => !(f in c) || c[f] === undefined);
    const s = c.stats && c.stats.summary ? c.stats.summary : {};
    const ms = STAT_FIELDS.filter((f) => !(f in s));
    if (m.length || ms.length) caseGaps.push(c.id + '#' + c.attempt + ': ' + m.concat(ms.map((x) => 'stats.' + x)).join(','));
    if (!c.firstFrame || typeof c.firstFrame.zapMs !== 'number') caseGaps.push(c.id + ': no firstFrame.zapMs');
    if (!Array.isArray(c.avTracks) || !c.avTracks.length) caseGaps.push(c.id + ': no AVPlay track list');
    if (!c.stats || !c.stats.series.length) caseGaps.push(c.id + ': no stats series');
    if (c.options.minTuneGapMs !== 4000) caseGaps.push(c.id + ': tune gap ' + c.options.minTuneGapMs);
    if ((c.want.latm || null) !== (c.options.svcTune.latm || null)) caseGaps.push(c.id + ': latm ' + JSON.stringify(c.options.svcTune));
    if (c.want.latm && (!c.engine.svcAnswer || c.engine.svcAnswer.latm !== c.want.latm)) caseGaps.push(c.id + ': service answered latm ' + JSON.stringify(c.engine.svcAnswer));
    if (c.options.bufferMs !== c.want.bufferMs || !c.engine.buffer || c.engine.buffer.appliedMs !== c.want.bufferMs) caseGaps.push(c.id + ': buffer ' + JSON.stringify(c.engine.buffer));
    if (/^qvc/.test(c.id) && !(c.timing && c.timing.ok)) caseGaps.push(c.id + ': no /timing');
  }
  check('every played case has every field (options, firstFrame, tracks, stats, svc stats, AVPlay tracks, answers)', played.length >= 8 && caseGaps.length === 0, played.length + ' played; ' + caseGaps.join('; '));
  const ids = (r.cases || []).map((c) => c.id + '#' + c.attempt + ':' + c.outcome);
  if (run.mode === 'resume') {
    const loads = r.loads || [];
    check('reloaded while the second radio played: the run went on with that case', loads.length === 2 && loads[1].resumed &&
      JSON.stringify(loads[1].done) === JSON.stringify(['r1-pass', 'r1-adts', 'r1-adts2']), JSON.stringify(loads));
  }
  if (run.mode !== 'none') {
    check('cases as the robot answered (one repeat, one skip)', JSON.stringify(ids) === JSON.stringify([
      'r1-pass#1:answered', 'r1-adts#1:repeat', 'r1-adts#2:answered', 'r1-adts2#1:answered', 'r2-adts#1:answered', 'wedotv#1:answered',
      'qvc-1s#1:answered', 'qvc-2s#1:answered', 'lilo#1:skipped']), ids.join(' '));
    const w = (r.cases || []).find((c) => c.id === 'wedotv');
    check('picture without text once (wedotv), then answered', w && w.actions.length === 1 && w.answers.map((a) => a.answer).join(',') === 'good,blank,ok', w ? JSON.stringify(w.answers.map((a) => a.answer)) : '');
    const s = r.summary || {};
    check('suggestions: latm adts, buffer 2000', s.latm && s.latm.suggestion === 'adts' && s.buffer.suggestion === 2000, s.latm ? s.latm.suggestion + ', ' + s.buffer.suggestion + ' (' + s.latm.why + '; ' + s.buffer.why + ')' : '');
    const backs = (r.keys || []).filter((k) => k[1] === 10009).length;
    check('Back and an early OK were ignored, the run went on', backs >= 1, backs + ' Back');
    check('OK on "Fertig" closes the app', !!run.exited, run.exited ? run.exited.say : 'no exit');
  } else {
    check('no key: every case runs, every answer is "noAnswer", the second radio gets all three variants', JSON.stringify(ids) === JSON.stringify([
      'r1-pass#1:no answer', 'r1-adts#1:no answer', 'r1-adts2#1:no answer', 'r2-pass#1:no answer', 'r2-adts#1:no answer', 'r2-adts2#1:no answer',
      'wedotv#1:no answer', 'qvc-1s#1:no answer', 'qvc-2s#1:no answer', 'lilo#1:no answer']) &&
      (r.cases || []).every((c) => c.answers.every((a) => a.answer === 'noAnswer' && a.by === 'timeout')) && (r.keys || []).length === 0, ids.join(' '));
    const s = r.summary || {};
    check('no answers: no suggestion', s.latm && s.latm.suggestion === null && s.buffer.suggestion === null, s.latm ? s.latm.why + '; ' + s.buffer.why : '');
  }
  // the box: only these methods, at least 4 s between SETUPs, one PLAY per SETUP, nothing open
  const m = run.boxLog.map((e) => e.method).filter((x) => x !== 'OPTIONS');
  check('box methods only SETUP, PLAY, TEARDOWN', m.every((x) => /^(SETUP|PLAY|TEARDOWN)$/.test(x)), Array.from(new Set(m)).join(','));
  const playOk = m.every((x, i) => x !== 'PLAY' || m[i - 1] === 'SETUP');
  check('every PLAY right after its SETUP (no re-tune by PLAY)', playOk && m.filter((x) => x === 'PLAY').length === m.filter((x) => x === 'SETUP').length,
    m.filter((x) => x === 'SETUP').length + ' SETUP, ' + m.filter((x) => x === 'PLAY').length + ' PLAY, ' + m.filter((x) => x === 'TEARDOWN').length + ' TEARDOWN');
  const setups = run.boxLog.filter((e) => e.method === 'SETUP').map((e) => e.t);
  const gaps = setups.slice(1).map((t, i) => t - setups[i]);
  check('at least 4000 ms between two SETUPs', gaps.every((g) => g >= 4000), 'min ' + (gaps.length ? Math.min.apply(null, gaps) : '-') + ' ms over ' + gaps.length + ' gaps');
  check('no box session left open, service idle', run.open.length === 0 && run.svcPhase && run.svcPhase.phase === 'idle', JSON.stringify(run.open) + ' ' + JSON.stringify(run.svcPhase));
  return checks;
}

async function main() {
  const modes = MODE === 'both' ? ['keys', 'none'] : MODE === 'all' ? ['keys', 'none', 'resume'] : [MODE];
  let allOk = true;
  const out = [];
  for (const mode of modes) {
    const run = await runMode(mode);
    const checks = checksOf(run);
    allOk = allOk && checks.every((c) => c.ok);
    out.push({ mode, source: run.source, wallMs: run.wallMs, checks, file: path.join(OUT, mode + '.json') });
    if (!JSON_OUT) {
      console.log('\n== mode ' + mode + ' (' + run.source + ', ' + Math.round(run.wallMs / 1000) + ' s, report ' + path.relative(env.ROOT, path.join(OUT, mode + '.json')) + ')');
      if (run.report && run.report.cases) console.log(summary.lines(run.report).map((l) => '  ' + l).join('\n'));
      if (run.shotFiles.length) console.log('  screenshots: ' + run.shotFiles.join(', '));
      console.log('checks:');
      for (const c of checks) console.log('  ' + (c.ok ? 'ok  ' : 'FAIL') + ' ' + c.name + (c.info ? ' - ' + c.info : ''));
      if (!checks.every((c) => c.ok)) console.log('chromium stderr (tail):\n' + run.stderr.slice(-1500));
    }
  }
  if (JSON_OUT) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  process.exitCode = allOk ? 0 : 1;
}

// dev/e3/desktop-u.js (the unattended packages) takes the screenshots and the synthetic channels
module.exports = { shooter, synthTv };
if (require.main === module) {
  process.on('exit', () => { if (packageDir) { try { fs.rmSync(packageDir, { recursive: true, force: true }); } catch (e) { /* ignore */ } } });
  main().catch((e) => { console.error(e); process.exitCode = 1; });
}
