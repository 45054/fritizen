#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Desktop run of the real engine, without TV and box (work package E2, point 7):
//   - the relay service (service/lib/service.js) on a fake box (service/test/lib/fakebox.js)
//     playing the recordings of fixtures/ (or synthetic channels when there are none);
//   - a local HTTP server with the app files, the channel lists (/dvb/m3u/*.m3u) and an
//     index.html with the fake AVPlay (dev/fake-tv.js) and the driver (dev/engine-drive.js);
//   - headless Chromium on that page with ?engine=real.
// The driver lets the app tune the first channel, reads its teletext, zaps once, then hides the app (stop) and
// posts a report; this script prints it and checks the box side (SETUP/PLAY/TEARDOWN, no
// session left open).
//
// usage: node dev/engine-run.js [--synth] [--keep] [--json] [--late-ms 2000]
//   --late-ms: the service is not running until the page asks for it (a fake tizen's launch),
//   then listens that much later, as on the TV (1.2-2.2 s measured); 0: it runs from the start
//   (and the default run has no tizen).
//   CHROMIUM (default chromium), RUN_TIMEOUT_MS (default 90000), FIXTURES_DIR,
//   TEXT_MS (how long teletext is read, default 4000)
// The TV measurement packages have their own desktop runs (dev/e3/desktop.js, desktop-u.js).
// Exit code 0 when the run passed.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const env = require('../test/engine.env.js');

const args = process.argv.slice(2);
const SYNTH = args.includes('--synth');
const JSON_OUT = args.includes('--json');
const TIMEOUT = Number(process.env.RUN_TIMEOUT_MS || 90000);
const LATE = Number(args.includes('--late-ms') ? args[args.indexOf('--late-ms') + 1] : 2000);
const LAUNCH = LATE > 0 ? { launchUrl: env.LAUNCH_PATH } : {};

function pageHtml(serviceBase, listBase, zapTo) {
  let html = fs.readFileSync(path.join(env.ROOT, 'index.html'), 'utf8');
  const marker = '<meta charset="utf-8">';
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/;
  if (html.split(marker).length !== 2 || !policy.test(html)) throw new Error('marker or policy not found in index.html');
  // the page's Content-Security-Policy stays, widened by this run's scripts in the page and
  // by this process on its ports in place of the TV's fixed addresses
  html = html.replace(policy, (m, p) => '<meta http-equiv="Content-Security-Policy" content="' +
    p.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'").replace('connect-src ', 'connect-src http://127.0.0.1:* ').replace('img-src ', 'img-src http://127.0.0.1:* ') + '">');
  const cfg = { serviceBase, listBase, debug: false };
  const head = marker + '\n<script>window.FTV_ENGINE_CONFIG=' + JSON.stringify(cfg) + ';window.FTV_RUN=' +
    JSON.stringify({ report: '/report', zapTo, textMs: Number(process.env.TEXT_MS || 4000) }) + ';</script>\n<script src="dev/fake-tv.js"></script>\n' +
    '<script>FTV_FAKE.install(window, ' + JSON.stringify(Object.assign({ avplay: { prepareBytes: 65536 } }, LATE > 0 ? { tizen: true } : {}, LAUNCH)) + ');</script>';
  return html.replace(marker, head).replace('</body>', '<script src="dev/engine-drive.js"></script>\n</body>');
}

async function main() {
  const fx = SYNTH ? null : env.fixturesDir();
  const channels = fx ? env.fixtureChannels(fx) : env.synthChannels();
  const world = await env.startWorld({ channels });
  if (LATE > 0) await world.late(LATE);
  let report = null;
  let gotReport;
  const reported = new Promise((r) => { gotReport = r; });
  const app = await env.listServer(channels, {
    staticRoot: env.ROOT,
    extra: (req, res, u) => {
      if (env.serviceAsk(world, req, res, u)) return true;
      if (u.pathname === '/e2-run.html') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(pageHtml(world.serviceBase, 'http://' + req.headers.host + '/', fx ? 'ProSieben' : 'Test SD'));
        return true;
      }
      if (u.pathname === '/progress' && req.method === 'POST') {
        const parts = [];
        req.on('data', (d) => parts.push(d));
        req.on('end', () => {
          res.end('ok');
          try { const p = JSON.parse(Buffer.concat(parts).toString('utf8')); if (!JSON_OUT) console.log('  progress ' + String(p.t).padStart(6) + ' ms  ' + p.say); } catch (e) { /* ignore */ }
        });
        return true;
      }
      if (u.pathname === '/report' && req.method === 'POST') {
        const parts = [];
        req.on('data', (d) => parts.push(d));
        req.on('end', () => { res.end('ok'); try { gotReport(JSON.parse(Buffer.concat(parts).toString('utf8'))); } catch (e) { gotReport({ ok: false, error: 'bad report: ' + e.message }); } });
        return true;
      }
      return false;
    }
  });
  // the page's lists come from its own server (same origin), the box is never asked
  const url = app.base + 'e2-run.html?engine=real';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fritizen-e2run-'));
  const chrome = childProcess.spawn(process.env.CHROMIUM || 'chromium', [
    '--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--mute-audio', '--user-data-dir=' + profile,
    '--window-size=1920,1080', '--remote-debugging-port=0', '--autoplay-policy=no-user-gesture-required', url
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  chrome.stderr.on('data', (d) => { stderr += d; if (stderr.length > 20000) stderr = stderr.slice(-20000); });
  const t0 = Date.now();
  const timer = new Promise((r) => setTimeout(() => r({ ok: false, error: 'no report within ' + TIMEOUT + ' ms' }), TIMEOUT));
  report = await Promise.race([reported, timer]);
  const wallMs = Date.now() - t0;
  chrome.kill('SIGTERM');
  await env.sleep(1500);
  const methods = world.methods();
  const open = world.box.openSessions();
  const late = env.lateSummary(world);
  const result = {
    source: (fx ? 'fixtures (' + fx + ')' : 'synthetic channels') + (LATE > 0 ? ', service ' + LATE + ' ms late' : ''),
    page: url, wallMs, report,
    box: { methods, openSessions: open },
    service: world.events.filter((e) => e.type === 'state' || e.type === 'error').map((e) => e.type + ' ' + (e.phase || e.code) + ' tune ' + e.tuneId + (e.reason ? ' (' + e.reason + ')' : ''))
  };
  const checks = [];
  const check = (name, ok, info) => checks.push({ name, ok: !!ok, info: info === undefined ? '' : info });
  const r = report || {};
  check('the service started late, as on the TV, and the page waited for it', late.ok, late.info);
  check('report ok', r.ok, r.error || '');
  check('no page errors', (r.errors || []).length === 0, (r.errors || []).join('; '));
  const ffs = (r.msgs || []).filter((m) => m[1] === 'firstFrame');
  check('two firstFrame messages', ffs.length === 2, ffs.map((m) => m[2].zapMs + ' ms (' + m[2].method + ')').join(', '));
  const playing = (r.steps || []).filter((s) => s.step === 'playing');
  check('page transparent while a TV channel plays', playing.length === 2 && playing.every((s) => s.data.look.isPlane && s.data.look.bodyBg === 'rgba(0, 0, 0, 0)'),
    playing.map((s) => s.data.look.bodyBg).join(', '));
  // (the synthetic channels carry packets on the teletext PID, but no lines in them)
  const text = ((r.steps || []).find((s) => s.step === 'teletext') || {}).data;
  check('teletext of the first channel, where it has any', text && text.errors.length === 0 && (!text.has ? text.state === 'none' : fx ? text.state === 'on' && text.lines > 0 : text.bytes > 0),
    text ? (text.has ? text.lines + ' lines, ' + text.pages + ' pages, page 100 ' + (text.wantedMs === null ? 'not yet' : 'after ' + text.wantedMs + ' ms') + ', decoding ' + text.decodeMs + ' ms in ' + text.ms + ' ms' : 'it has none') : '');
  const gone = ((r.steps || []).find((s) => s.step === 'teletext after the zap') || {}).data;
  check('teletext ended with the channel change', gone && gone.state === 'off' && !gone.store, gone ? gone.state : '');
  // `stop` closes the player after the interface has drawn (state first): at once it may still be open
  const hidden = (r.steps || []).find((s) => /^hidden/.test(s.step));
  const drawn = (r.steps || []).find((s) => /^after hide/.test(s.step));
  check('player closed on hide', drawn && drawn.data.look.av === null,
    (hidden ? 'at once: ' + (hidden.data.look.av ? hidden.data.look.av.state : 'closed') : '') + (drawn ? ', 300 ms later: ' + (drawn.data.look.av ? JSON.stringify(drawn.data.look.av) : 'closed') : ''));
  check('box: SETUP PLAY TEARDOWN SETUP PLAY TEARDOWN', methods.filter((m) => m !== 'OPTIONS').join(' ') === 'SETUP PLAY TEARDOWN SETUP PLAY TEARDOWN', methods.join(' '));
  check('no box session left open', open.length === 0, open.join(','));
  result.checks = checks;
  if (JSON_OUT) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else printSummary(result);
  if (!args.includes('--keep')) { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
  await app.close();
  await world.close();
  const ok = checks.every((c) => c.ok);
  if (!ok && stderr && !JSON_OUT) console.log('\nchromium stderr (tail):\n' + stderr.slice(-1500));
  process.exit(ok ? 0 : 1);
}

function printSummary(res) {
  const r = res.report || {};
  console.log('desktop run: ' + res.source + ', ' + res.wallMs + ' ms');
  console.log('page: ' + res.page);
  for (const s of r.steps || []) {
    const d = s.data || {};
    let line = '  ' + String(s.t).padStart(6) + ' ms  ' + s.step;
    if (s.step === 'playing') line += ': ' + d.channel + ', zap ' + (d.zap ? d.zap.ms + ' ms ' + d.zap.method : '?') + ', AVPlay ' + d.look.av.method.replace('PLAYER_DISPLAY_MODE_', '') + ' ' + d.look.av.rect.join(',') + ', page ' + d.look.bodyBg + (d.tracks ? ', audio ' + d.tracks.join(' / ') : '');
    else if (s.step === 'format') line += ': 16:9 -> ' + d['16:9'].replace('PLAYER_DISPLAY_MODE_', '') + ', Automatisch -> ' + d.Automatisch.replace('PLAYER_DISPLAY_MODE_', '');
    else if (s.step === 'after 3 s') line += ': stats ' + JSON.stringify(d.stats) + ', epg ' + (d.epgOfFirst ? d.epgOfFirst.status + ' ' + d.epgOfFirst.events.map((e) => e.title).slice(0, 2).join(' | ') : 'none');
    else if (s.data !== null) line += ': ' + JSON.stringify(s.data).slice(0, 200);
    console.log(line);
  }
  console.log('engine messages:');
  let text = '';
  for (const m of r.msgs || []) {
    if (m[1] === 'stats' || m[1] === 'signal') continue;
    if (m[1] === 'teletext') { if (m[2].state === text) continue; text = m[2].state; } // only the changes of its state
    console.log('  ' + String(m[0]).padStart(6) + ' ms  ' + m[1] + ' ' + JSON.stringify(m[2]).slice(0, 170));
  }
  console.log('box (fake) RTSP: ' + res.box.methods.join(' ') + '; open sessions: ' + (res.box.openSessions.length || 'none'));
  console.log('service events: ' + res.service.join(' | '));
  console.log('checks:');
  for (const c of res.checks) console.log('  ' + (c.ok ? 'ok  ' : 'FAIL') + ' ' + c.name + (c.info ? ' - ' + c.info : ''));
}

main().catch((e) => { console.error(e); process.exit(1); });
