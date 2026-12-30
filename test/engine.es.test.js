// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Language level of the real engine: the page and worker scripts parse as ES2017 (Chromium 85
// on the TV; the repo's rule), the TV service probe of the measurement packages (dev/e3/service-probe.js) as ES2019
// without Node APIs newer than 12.16.3, like service/test/check-es.js does for service/.
// acorn is tools/vendor/acorn/acorn.js (6.0.5), or ACORN=<path>; without it the parse tests
// skip.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const acornPath = [process.env.ACORN, path.join(repo, 'tools', 'vendor', 'acorn', 'acorn.js')]
  .filter(Boolean).filter((p) => fs.existsSync(p))[0];
const skip = acornPath ? false : 'acorn not found (tools/vendor/acorn/ or ACORN=)';

const PAGE = ['js/engine.js', 'js/engine.worker.js', 'js/engine/net.js', 'js/engine/tracks.js', 'js/engine/svc.js', 'js/engine/keep.js', 'js/engine/avplayer.js',
  'js/engine/teletext.js', 'js/engine/subtitles.js', 'js/engine/dvbsubs.js', 'js/teletext/ttx.js', 'js/teletext/top.js', 'js/teletext/draw.js',
  'js/dvbsub/dvbsub.js'];
const SERVICE = ['dev/e3/service-probe.js'];

test('engine scripts and the TV drivers parse as ES2017 classic scripts', { skip }, () => {
  const acorn = require(acornPath);
  for (const f of PAGE.concat(['dev/e3/tv-run.js', 'dev/e3/common.js', 'dev/e3/round-b.js', 'dev/e3/gap.js', 'dev/e3/round-c.js', 'dev/e3/zap.js', 'dev/e3/readalong.js'])) {
    const src = fs.readFileSync(path.join(repo, f), 'utf8');
    assert.doesNotThrow(() => acorn.parse(src, { ecmaVersion: 2017, sourceType: 'script' }), f);
  }
});

test('the TV service probe parses as ES2019 and uses no API newer than Node 12', { skip }, () => {
  const acorn = require(acornPath);
  const NEWER = [/\?\.|\?\?/, /\bPromise\.(allSettled|any)\b/, /\.replaceAll\(/, /\bstructuredClone\b|\bAbortController\b/,
    /\bfs\.promises\b/, /require\(['"]node:/, /\bprocess\.exit\(/, /\bimport\s*\(|^\s*import\s|^\s*export\s/m];
  for (const f of SERVICE) {
    const src = fs.readFileSync(path.join(repo, f), 'utf8');
    assert.doesNotThrow(() => acorn.parse(src, { ecmaVersion: 2019, sourceType: 'script' }), f);
    const code = src.replace(/\/\/.*$/gm, '');
    for (const re of NEWER) assert.ok(!re.test(code), f + ': ' + re);
  }
});

test('every engine script has the SPDX header and is loaded by index.html in order', () => {
  const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
  const order = Array.from(html.matchAll(/<script src="([^"]+)">/g)).map((m) => m[1]);
  for (const f of PAGE.concat(['js/core.js'])) {
    assert.ok(/^\/\/ SPDX-License-Identifier: GPL-3\.0-or-later/.test(fs.readFileSync(path.join(repo, f), 'utf8')), f);
    assert.ok(order.indexOf(f) >= 0, f + ' in index.html');
    assert.ok(order.indexOf(f) < order.indexOf('js/main.js'), f + ' before js/main.js');
  }
  assert.ok(order.indexOf('js/engine.js') > order.indexOf('js/engine/avplayer.js'));
});

test('config.xml declares the service the engine starts, and the privilege to start it', () => {
  const xml = fs.readFileSync(path.join(repo, 'config.xml'), 'utf8');
  const id = /serviceAppId: '([^']+)'/.exec(fs.readFileSync(path.join(repo, 'js/engine.js'), 'utf8'))[1];
  assert.ok(xml.indexOf('<tizen:service id="' + id + '">') >= 0, id);
  assert.ok(/<tizen:content src="service\/main.js"\/>/.test(xml));
  assert.ok(/privilege\/application\.launch"/.test(xml));
  const pkg = /package="([^"]+)"/.exec(xml)[1];
  assert.strictEqual(id.split('.')[0], pkg);
});
