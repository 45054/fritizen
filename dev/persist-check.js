// SPDX-License-Identifier: GPL-3.0-or-later
// End-to-end check of what the app keeps, in headless Chromium with its real localStorage and
// IndexedDB, dev only. Two runs, each with a fresh browser profile:
//   1. mock engine: sets a favourite, changes a setting, changes the channel, reloads the page, and
//      prints the state of the app and the stored values before and after the reload;
//   2. real engine, relay service with the TV's key rule, fake box and fake AVPlay: uses the app
//      until programme data is kept, resets it (settings row "Zurücksetzen"), and looks at what is
//      left and at the start that follows.
//
//   node dev/persist-check.js              serves the checkout itself, needs wasm/channel_core.wasm
//   node dev/persist-check.js <url>        run 1 only, on a page served elsewhere
//
// Needs Node 22+ (global WebSocket and fetch) and `chromium` in the path. The browser gets a
// fresh profile and is stopped at the end. Exit code 1 when something did not come back.
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const env = require('../test/engine.env.js');
const P = require('../js/store.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function browser(run) {
  const port = 9300 + Math.floor(Math.random() * 500);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fritizen-persist.'));
  const chrome = spawn('chromium', ['--headless', '--no-sandbox', '--disable-gpu', '--user-data-dir=' + profile,
    '--remote-debugging-port=' + port, '--window-size=1920,1080', 'about:blank'], { stdio: 'ignore' });
  try {
    let targets = null;
    for (let i = 0; i < 100 && !targets; i++) {
      try { targets = await (await fetch('http://127.0.0.1:' + port + '/json')).json(); } catch (e) { await sleep(100); }
    }
    const page = targets.find((t) => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let id = 0; const wait = new Map();
    ws.onmessage = (m) => { const d = JSON.parse(m.data); const answer = wait.get(d.id); if (typeof answer === 'function') { wait.delete(d.id); answer(d); } };
    const send = (method, params) => new Promise((r) => { const n = ++id; wait.set(n, r); ws.send(JSON.stringify({ id: n, method, params: params || {} })); });
    const evalJs = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
      return r.result.result.value;
    };
    await send('Page.enable');
    const r = await run({ send, evalJs });
    ws.close();
    return r;
  } finally {
    chrome.kill();
    await sleep(200);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

function report(checks) {
  let bad = 0;
  Object.keys(checks).forEach((k) => { console.log((checks[k] ? 'PASS ' : 'FAIL ') + k); if (!checks[k]) bad++; });
  return bad;
}

async function persistence(url) {
  try { await fetch(url); } catch (e) { throw new Error('nothing answers at ' + url + ' (tools/serve.sh serves the checkout)'); }
  return browser(async ({ send, evalJs }) => {
    // what the page reports: the interface state and what localStorage holds
    const REPORT = `(() => { const s = FTV.app.store.getState(); const c = s.channels[s.tuned];
      const ls = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); ls[k] = localStorage.getItem(k); }
      return JSON.stringify({ tuned: s.tuned, tunedName: c && c.name, zapTab: s.zapTab, favs: Object.keys(s.favs), set: s.set, phase: s.phase, localStorage: ls }); })()`;
    const ready = async () => {
      for (let i = 0; i < 100; i++) {
        const ok = await evalJs(`!!(window.FTV && FTV.app && FTV.app.store.getState().phase === 'playing')`).catch(() => false);
        if (ok) return;
        await sleep(100);
      }
      throw new Error('the app did not reach playing');
    };

    await send('Page.navigate', { url });
    await sleep(500);
    await ready();
    const first = JSON.parse(await evalJs(REPORT));
    console.log('first load (nothing stored yet):', JSON.stringify({ tuned: first.tunedName, zapTab: first.zapTab, favs: first.favs, set: first.set, stored: Object.keys(first.localStorage) }));

    // drive the real key path of the store: channel menu -> favourite, two settings, another channel
    await evalJs(`(() => { const s = FTV.app.store;
      const closeAll = () => { for (let i = 0; i < 4 && s.getState().overlay; i++) s.press('back'); };
      s.zapTo(s.listFor('all')[2].id); closeAll();                       // a channel
      const setting = (key) => { s.press('blue'); for (let i = s.setRows().findIndex((r) => r.key === key); i > 0; i--) s.press('down'); s.press('right'); closeAll(); };
      s.press('right'); s.press('right'); s.press('up'); s.press('ok'); closeAll();   // channel menu, last row: "Favorit"
      setting('buffer'); setting('diag');
      s.zapTo(s.listFor('all')[6].id); return 'ok'; })()`);
    await sleep(1500);
    const before = JSON.parse(await evalJs(REPORT));
    console.log('after favourite, two settings, channel change:', JSON.stringify({ tuned: before.tunedName, favs: before.favs, buffer: before.set.buffer, diag: before.set.diag }));
    console.log('localStorage before the reload:');
    Object.keys(before.localStorage).sort().forEach((k) => console.log('  ' + k + ' = ' + before.localStorage[k]));

    // before the reload: a script that snapshots the state the moment FTV.app exists (the mock
    // engine delivers the channel list 150 ms later), so "before the first render" is measured
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(function () { var t = setInterval(function () {
      if (window.FTV && FTV.app) { clearInterval(t); var s = FTV.app.store.getState();
        window.__early = JSON.stringify({ channels: Object.keys(s.channels).length, phase: s.phase, tuned: s.tuned, favs: Object.keys(s.favs), set: s.set, zapTab: s.zapTab }); } }, 1); })();` });
    await send('Page.reload');
    await sleep(500);
    const early = JSON.parse(await evalJs('window.__early'));
    console.log('reloaded, state when FTV.app appeared (channels in the list: ' + early.channels + '):', JSON.stringify({ favs: early.favs, buffer: early.set && early.set.buffer, diag: early.set && early.set.diag, tuned: early.tuned }));
    await ready();
    const after = JSON.parse(await evalJs(REPORT));
    console.log('reloaded, playing:', JSON.stringify({ tuned: after.tunedName, favs: after.favs, buffer: after.set.buffer, diag: after.set.diag, zapTab: after.zapTab }));

    const checks = {
      'favourite is back': JSON.stringify(after.favs) === JSON.stringify(before.favs) && before.favs.length === 1,
      'favourite is there before the list comes (list empty)': JSON.stringify(early.favs) === JSON.stringify(before.favs) && early.channels === 0,
      'settings are back': JSON.stringify(after.set) === JSON.stringify(before.set) && before.set.buffer === 1 && before.set.diag === true,
      'settings are there before the list comes': JSON.stringify(early.set) === JSON.stringify(before.set),
      'last channel is tuned again': after.tuned === before.tuned && after.tunedName === before.tunedName
    };
    return report(checks);
  });
}

// The whole reset with the browser's own storage: the worker, the open databases, the reload.
async function reset() {
  const world = await env.startWorld({ svc: { key: 'claim', minTuneGapMs: 2000 }, listServer: { staticRoot: env.ROOT } });
  try {
    return await browser(async ({ send, evalJs }) => {
      const cfg = { serviceBase: world.serviceBase, listBase: world.lists.base, tablesReadMs: 300, keepEveryMs: 0 };
      await send('Page.addScriptToEvaluateOnNewDocument', { source: fs.readFileSync(path.join(env.ROOT, 'dev/fake-tv.js'), 'utf8') +
        ';window.FTV_ENGINE_CONFIG=' + JSON.stringify(cfg) + ';FTV_FAKE.install(window,{avplay:{prepareBytes:65536},tizen:true});window.__load=Math.random();' });
      const until = async (expr, what, ms) => {
        for (const end = Date.now() + (ms || 20000); Date.now() < end;) { if (await evalJs(expr).catch(() => false)) return; await sleep(50); }
        throw new Error('waited in vain: ' + what);
      };
      const STATE = `(async () => { const s = FTV.app.store.getState(), n = FTV.app.engine.real.snapshot();
        return { keys: Object.keys(localStorage).sort(), dbs: (await indexedDB.databases()).map((d) => d.name).sort(), session: sessionStorage.length,
          set: s.set, favs: Object.keys(s.favs), tuned: s.channels[s.tuned].name, zapTab: s.zapTab, worker: n.worker.mode, kept: n.kept.loaded && n.kept.loaded.bytes,
          key: localStorage.getItem('` + P.KEPT.relayKey + `'), load: window.__load }; })()`;
      const playing = "FTV.app && FTV.app.store.getState().phase === 'playing'";
      // the page's policy names the TV's fixed addresses, not this run's ports
      await send('Page.setBypassCSP', { enabled: true });
      await send('Page.navigate', { url: world.lists.base + 'index.html?engine=real' });
      await until(playing, 'the first picture');
      const first = await evalJs(STATE);
      await evalJs(`(() => { const s = FTV.app.store, p = (...k) => k.forEach((x) => s.press(x));
        p('right', 'right', 'up', 'ok', 'back', 'blue'); while (s.setRows()[s.getState().setRow].key !== 'buffer') p('down'); p('right', 'back');
        s.zapTo(s.listFor('all').find((c) => c.name === 'Test SD').id); })()`);
      await until(playing + ' && FTV.app.engine.real.snapshot().kept.saves > 0', 'kept programme data');
      // one logo kept, by a store like the loader's own (the fake TV loads none from the internet);
      // its connection stays open, so that database goes only with the page
      await evalJs(`FTV.createLogoLoader.idbCache(window).put({ k: 'x', n: true, t: 1 })`);
      const used = await evalJs(STATE);
      console.log('used:', JSON.stringify(used));
      await evalJs(`(() => { const s = FTV.app.store; s.press('blue'); while (s.setRows()[s.getState().setRow].key !== 'reset') s.press('down');
        s.press('ok'); s.press('right'); s.press('ok'); })()`);
      const t0 = Date.now();
      await until('window.__load !== ' + used.load, 'the reload');
      const ms = Date.now() - t0;
      await until(playing, 'the first picture after the reset');
      const after = await evalJs(STATE);
      console.log('after the reset (page loaded again after ' + ms + ' ms):', JSON.stringify(after));
      const same = (k) => JSON.stringify(after[k]) === JSON.stringify(first[k]);
      const setups = world.box.log().filter((r) => r.method === 'SETUP').map((r) => r.at || r.t);
      return report({
        'before: settings, favourites, programme data and logos are kept': used.keys.length >= 4 && used.dbs.length === 2 && used.favs.length === 1 && used.set.buffer === 1,
        'the module ran in a worker': used.worker === 'worker',
        'after: keys as after a first start': same('keys') && after.session === 0,
        'after: no programme data was read back': after.kept === 0,
        'after: settings, favourites, list and channel of a first start': same('set') && same('favs') && same('zapTab') && same('tuned'),
        'the service took a new key': after.key !== used.key,
        'two seconds between the tunes across the reload': setups[setups.length - 1] - setups[setups.length - 2] >= 1990,
        'one session at the box': world.box.openSessions().length === 1
      });
    });
  } finally { await world.close(); }
}

async function main() {
  if (process.argv[2]) return (await persistence(process.argv[2])) ? 1 : 0;
  const own = await env.listServer([], { staticRoot: env.ROOT });
  let bad;
  try { bad = await persistence(own.base + 'index.html'); } finally { await own.close(); }
  console.log('');
  bad += await reset();
  return bad ? 1 : 0;
}
main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(2); });
