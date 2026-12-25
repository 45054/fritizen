// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Channel logos (docs/logos.md): where the box maker's server has a channel's logo
// (js/logo-names.js), the loader's rules (js/logos.js) with a fake server and a fake store, and
// what the interface makes of a loaded logo (js/ui/util.js setTile, the technical page's row).
// Nothing here loads from the network.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const logoNames = require('../js/logo-names.js');
const createLogoLoader = require('../js/logos.js');
const picons = require('../js/picons.js');
const { FakeClock } = require('./state.helpers.js');

const ROOT = path.join(__dirname, '..');
const BASE = 'https://tv.avm.de/tvapp/logos/';

// ---------------------------------------------------------------- from a name to a file

test('logo names: the file name is the channel name in lower case, written out, signs dropped, gaps as "_"', () => {
  const f = logoNames.fileName;
  assert.strictEqual(f('BR Fernsehen Süd HD'), 'br_fernsehen_sued_hd');
  assert.strictEqual(f('Sat.1'), 'sat1');
  assert.strictEqual(f('1-2-3.tv HD'), '123tv_hd');
  assert.strictEqual(f('NICK/CC+1'), 'nick_cc_1');
  assert.strictEqual(f('zdf_neo HD'), 'zdf_neo_hd');
  assert.strictEqual(f('NDR 90,3'), 'ndr_903');
  assert.strictEqual(f('WDR Mediathek (Internet)'), 'wdr_mediathek_(internet)');
  assert.strictEqual(f('  ANIXE+ '), 'anixe');
  assert.strictEqual(f('Großes  Kino'), 'grosses_kino');
  assert.strictEqual(f('Канал'), '', 'no letter of the rule: no file name');
  assert.strictEqual(f(''), '');
  assert.strictEqual(f(null), '');
});

test('logo names: HD logos lie in hd/, radio logos in radio/, the other list is the second candidate', () => {
  const p = logoNames.paths;
  assert.deepStrictEqual(p('ZDF HD', 'hd'), ['hd/zdf_hd.png', 'zdf_hd.png']);
  assert.deepStrictEqual(p('VOX', 'sd'), ['vox.png', 'hd/vox.png']);
  assert.deepStrictEqual(p('TV5MONDE', 'hd'), ['hd/tv5monde.png', 'tv5monde.png'], 'an HD channel without "HD" in its name');
  assert.deepStrictEqual(p('radioeins', 'radio'), ['radio/radioeins.png']);
  assert.deepStrictEqual(p('Berliner Rundfunk 91.4', 'radio'), ['radio/berliner_rundfunk_914.png']);
  assert.deepStrictEqual(p('...', 'sd'), []);
  assert.deepStrictEqual(logoNames.candidates('Das Erste HD', 'hd'), [BASE + 'hd/das_erste_hd.png', BASE + 'das_erste_hd.png']);
  assert.deepStrictEqual(logoNames.candidates('', 'hd'), []);
  assert.strictEqual(logoNames.base, BASE);
  // a URL is nothing but the base and a file name of the rule's letters
  for (const name of ['WDR Mediathek (Internet)', 'STAR*SAT RADIO', 'a/../../b', 'x?y#z', 'ö%41']) {
    for (const u of logoNames.candidates(name, 'sd')) assert.match(u, /^https:\/\/tv\.avm\.de\/tvapp\/logos\/(hd\/)?[a-z0-9_*()]+\.png$/, u);
  }
});

test('logo names: the file names that do not follow the rule', () => {
  const first = (name, kind) => logoNames.paths(name, kind)[0];
  const sd = { 'ProSieben': 'pro7.png', 'Kabel Eins': 'kabel1.png', 'RTLZWEI': 'rtl2.png', 'TELE 5': 'tele5.png', 'SAT.1 Gold': 'sat1gold.png',
    'Pro7 MAXX': 'pro7maxx.png', 'SUPER RTL': 'superrtl.png', '1-2-3.tv': 'einszweidrei_tv.png', 'sonnenklar.TV': 'sonnenklar.png', 'ANIXE+': 'anixe_sd.png',
    // regional windows: the channel's logo, unless the server has a file for the window
    'RTL Bayern WÜ': 'rtl_television.png', 'SAT.1 HH/SH': 'sat1.png', 'SAT.1 NS/Bremen': 'sat1.png', 'SAT.1 NRW': 'sat1_nrw.png', 'RTL HH SH': 'rtl_hh_sh.png' };
  Object.keys(sd).forEach((n) => assert.strictEqual(first(n, 'sd'), sd[n], n));
  const hd = { 'hr-fernsehen HD': 'hd/hr_hd.png', 'SR Fernsehen HD': 'hd/sr_hd.png', 'ZDFinfo HD': 'hd/zdf_info_hd.png',
    // regional versions share one logo
    'WDR HD Köln': 'hd/wdr_hd.png', 'BR Fernsehen Süd HD': 'hd/br_hd.png', 'NDR FS HH HD': 'hd/ndr_hd.png', 'NDR FS MV HD': 'hd/ndr_hd.png',
    'rbb Berlin HD': 'hd/rbb_hd.png', 'rbb Brandenburg HD': 'hd/rbb_hd.png', 'MDR Sachsen HD': 'hd/mdr_hd.png',
    // and names that only look like an exception
    'Kabel Eins Doku': 'hd/kabel_eins_doku.png', 'sonnenklar.TV HD': 'hd/sonnenklartv_hd.png', '1-2-3.tv HD': 'hd/123tv_hd.png' };
  Object.keys(hd).forEach((n) => assert.strictEqual(first(n, 'hd'), hd[n], n));
  assert.strictEqual(first('NDR 90,3', 'radio'), 'radio/ndr903.png');
  assert.strictEqual(first('constructor', 'sd'), 'constructor.png', 'a name is looked up among the exceptions only');
});

// ---------------------------------------------------------------- what a file of the server is

// A file that begins like a PNG of w x h; `tag` makes it this file and no other.
function pngFile(tag, w, h) {
  const body = Buffer.from(String(tag), 'utf8');
  const u8 = new Uint8Array(33 + body.length);
  u8.set([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(u8.buffer).setUint32(16, w === undefined ? 320 : w);
  new DataView(u8.buffer).setUint32(20, h === undefined ? 120 : h);
  u8.set(body, 33);
  return u8.buffer;
}
const tagOf = (bytes) => Buffer.from(bytes).subarray(33).toString('utf8');

test('logos.js fileKind: a PNG of a logo\'s size is a logo; the server\'s stand-in pictures are not', () => {
  const { fileKind } = createLogoLoader;
  assert.strictEqual(fileKind(pngFile('a')), 'logo');
  assert.strictEqual(fileKind(null), 'bad');
  assert.strictEqual(fileKind(new ArrayBuffer(0)), 'bad');
  assert.strictEqual(fileKind(Buffer.from('<html><body>404 Not Found</body></html> and more text').buffer), 'bad', 'not a PNG');
  assert.strictEqual(fileKind(pngFile('a', 5000, 100)), 'bad', 'wider than a logo is');
  assert.strictEqual(fileKind(pngFile('a', 100, 0)), 'bad');
  assert.strictEqual(fileKind(pngFile('a', 0x80000000, 100)), 'bad');
  assert.strictEqual(fileKind(new Uint8Array(1048577).fill(1).buffer), 'bad', 'larger than a logo is');
  // a stand-in is known by its size and a checksum of the file
  const standIn = pngFile('the grey TV set');
  const key = standIn.byteLength + ':' + createLogoLoader.fnv1a(new Uint8Array(standIn));
  assert.match(key, /^48:[0-9a-f]{8}$/);
  createLogoLoader.STAND_INS[key] = true;
  try {
    assert.strictEqual(fileKind(standIn), 'stand-in');
    assert.strictEqual(fileKind(pngFile('the grey TV sat')), 'logo', 'one byte apart');
  } finally { delete createLogoLoader.STAND_INS[key]; }
  assert.deepStrictEqual(Object.keys(createLogoLoader.STAND_INS).sort(), ['1220:194760ae', '1394:9b79a0d7', '591:18577476']);
  assert.strictEqual(createLogoLoader.fnv1a(new Uint8Array([])), '811c9dc5');
  assert.strictEqual(createLogoLoader.fnv1a(new Uint8Array([0x61])), 'e40c292c', 'FNV-1a of "a"');
});

// ---------------------------------------------------------------- measuring a picture

function picture(w, h, paint) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = paint(x, y);
    if (c) d.set(c, (y * w + x) * 4);
  }
  return d;
}
const WHITE = [255, 255, 255, 255], BLACK = [0, 0, 0, 255], NAVY = [12, 44, 108, 255], RED = [220, 30, 40, 255];
const PALE = [200, 205, 210, 255];

test('logos.js analyse and verdict: the drawn box, how well the drawing is seen on each ground, and the tile it gets', () => {
  const { analyse, verdict } = createLogoLoader;
  const inBox = (x, y) => x >= 4 && x <= 15 && y >= 3 && y <= 8;
  const ring = (c) => (x, y) => (inBox(x, y) && !(x >= 6 && x <= 13 && y >= 5 && y <= 6) && !((x === 4 || x === 15) && (y === 3 || y === 8)) ? c : null);
  const of = (paint) => analyse(picture(20, 12, paint), 20, 12);
  const tiles = (m) => [verdict(m, 'light'), verdict(m, 'dark')];     // of a source that draws for a light / a dark ground
  assert.strictEqual(of(() => null), null, 'nothing drawn');

  const white = of(ring(WHITE));
  assert.deepStrictEqual([white.x0, white.y0, white.x1, white.y1, white.box], [4, 3, 15, 8, null]);
  assert.deepStrictEqual([white.onDark, white.onLight], [1, 0]);
  assert.deepStrictEqual(tiles(white), ['dark', 'dark'], 'a white logo never gets the light tile');
  const black = of(ring(BLACK));
  assert.deepStrictEqual([black.onDark, black.onLight], [0, 1]);
  assert.deepStrictEqual(tiles(black), ['plate', 'plate'], 'nor a black one the dark tile');
  assert.deepStrictEqual(tiles(of(ring(NAVY))), ['plate', 'plate']);
  assert.deepStrictEqual(tiles(of(ring(RED))), ['plate', 'dark'], 'seen on both: the tile of its source');
  assert.deepStrictEqual(tiles(of(ring(PALE))), ['dark', 'dark']);

  // black letters beside a yellow sign: poorly seen on the light tile, but the letters are lost on the dark one
  assert.strictEqual(verdict({ onDark: 0.64, onLight: 0.35, box: null }, 'light'), 'plate');
  assert.strictEqual(verdict({ onDark: 1, onLight: 0.35, box: null }, 'light'), 'dark');
  assert.strictEqual(verdict({ onDark: 0.35, onLight: 1, box: null }, 'dark'), 'dark');
  assert.strictEqual(verdict({ onDark: 0.25, onLight: 1, box: null }, 'dark'), 'plate');

  // faint pixels (alpha under 16) are not drawing
  const faint = of((x, y) => (inBox(x, y) ? WHITE : [255, 255, 255, 10]));
  assert.deepStrictEqual([faint.x0, faint.x1], [4, 15]);

  // a picture with a ground of its own: the tile is its margin; a white page goes on in the light tile
  const sign = (ground, c) => of((x, y) => (x > 5 && x < 14 && y > 3 && y < 8 ? c : ground));
  assert.strictEqual(sign(WHITE, BLACK).box, 'light');
  assert.deepStrictEqual(tiles(sign(WHITE, BLACK)), ['plate', 'plate']);
  assert.strictEqual(sign(RED, WHITE).box, 'own');
  assert.deepStrictEqual(tiles(sign(RED, WHITE)), ['plate', 'dark']);
  // a white box whose letters are cut out shows nothing on the light tile
  assert.deepStrictEqual(tiles(sign(WHITE, [0, 0, 0, 0])), ['dark', 'dark']);
});

// ---------------------------------------------------------------- an SVG file

const bytesOf = (text) => new TextEncoder().encode(text).buffer;
const svg = (attrs, inner) => '<svg xmlns="http://www.w3.org/2000/svg"' + attrs + '>' + (inner || '<path d="M0 0h9v9z"/>') + '</svg>';

test('logos.js svgText: an SVG gets a size of its own, from its viewBox or its width and height', () => {
  const of = (text) => createLogoLoader.svgText(bytesOf(text));
  const root = (text) => /<svg[^>]*>/.exec(of(text))[0];
  // 3 x the largest tile's content (288 x 152), in the picture's own proportions
  assert.strictEqual(root(svg(' viewBox="0 0 200 100"')), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" width="864" height="432">');
  assert.strictEqual(root(svg(' width="20mm" height="20mm" viewBox="0,0,50,50"')), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0,0,50,50" width="456" height="456">');
  assert.match(root(svg(" width='40' height='10'")), / viewBox="0 0 40 10" width="864" height="216">$/);
  assert.match(root(svg(' stroke-width="7" viewBox="0 0 2 1"')), / stroke-width="7" /);
  assert.ok(of('\uFEFF<?xml version="1.0"?>\n<!-- made by hand > -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/x.dtd">\n' + svg(' viewBox="0 0 2 1"')));
  for (const bad of ['', 'no svg', '<html><svg viewBox="0 0 1 1"></svg></html>', svg(''), svg(' width="100%" height="100%"'), svg(' viewBox="0 0 0 5"'),
    '<svg viewBox="0 0 2 1"/>']) assert.strictEqual(of(bad), null, bad);
  assert.strictEqual(createLogoLoader.svgText(null), null);
  assert.strictEqual(createLogoLoader.svgText(new Uint8Array([0x3C, 0xFF, 0xFE]).buffer), null, 'not UTF-8');
  assert.strictEqual(of(svg(' viewBox="0 0 2 1"', '<path d="' + 'M0 0'.repeat(300000) + '"/>')), null, 'over 1 MB');
});

test('logos.js svgText: an SVG with more in it than a logo needs is not drawn', () => {
  const ok = (inner) => createLogoLoader.svgText(bytesOf(svg(' viewBox="0 0 2 1"', inner))) !== null;
  for (const good of ['<style>.a{fill:url(#g)}</style><path class="a"/>', '<linearGradient id="g" xlink:href="#h"/><path fill="url(#g)"/>', '<path fill="url(\'#g\')"/>',
    '<use href="#a"/>', '<link href="" rel="stylesheet"/>', '<g id="one" transform="scale(2)"/>']) assert.ok(ok(good), good);
  for (const bad of ['<script>1</script>', '<svg:script/>', '<path onload="x()"/>', '<path\nonclick = "x()"/>', '<foreignObject/>', '<image href="#a"/>', '<filter id="f"/>',
    '<animate/>', '<animateTransform/>', '<set/>', '<use href="http://x/#a"/>', '<use xlink:href="data:image/png,x"/>', '<path fill="url(http://x)"/>', '<path fill="url( \'//x\')"/>',
    '<style>@import "x";</style>', '<use href="#a"/>'.repeat(17)]) assert.ok(!ok(bad), bad);
  assert.strictEqual(createLogoLoader.svgText(bytesOf('<!DOCTYPE svg [<!ENTITY a "b">]>' + svg(' viewBox="0 0 2 1"'))), null);
});

test('logos.js svgText: a file made to keep the check busy is decided at once', () => {
  const many = 120000, head = '<svg viewBox="0 0 2 1">';
  const files = { comments: '<!--' + '--><!--'.repeat(many) + 'x', closed: '<!---->'.repeat(many) + 'x',
    url: head + '<path fill="url(' + ' '.repeat(6 * many) + '#a)"/></svg>', attributes: '<svg' + ' a="b"'.repeat(many) + 'x', quotes: '<svg ' + '"\''.repeat(3 * many) };
  for (const k of Object.keys(files)) {
    const t0 = Date.now();
    createLogoLoader.svgText(bytesOf(files[k]));
    assert.ok(Date.now() - t0 < 2000, k + ': ' + (Date.now() - t0) + ' ms');
  }
});

// ---------------------------------------------------------------- the picons collection

test('picons: a channel name leads to the versions of its logo, best for a dark tile first', () => {
  const table = picons.parse('zdf dsws\nndrhd lsdsws ndrfshhhd\nswr3 dp\nBAD! ds\n../x ds\nq ld');
  const names = (n) => picons.find(table, n).map((u) => u.slice(picons.base.length));
  assert.deepStrictEqual(names('ZDF'), ['zdf.default.svg', 'zdf.white.svg']);
  assert.deepStrictEqual(names('ZDF HD'), ['zdf.default.svg', 'zdf.white.svg'], 'without the "HD" that the table does not have');
  assert.deepStrictEqual(names('NDR FS HH HD'), ['ndrhd.light.svg', 'ndrhd.default.svg', 'ndrhd.white.svg']);
  assert.deepStrictEqual(names('SWR3'), ['swr3.default.png']);
  for (const none of ['ZDF 3', '', null, 'constructor', '__proto__', 'HD', 'q', 'x']) assert.deepStrictEqual(names(none), [], String(none));
  assert.strictEqual(picons.key('BR Fernsehen Süd HD'), 'brfernsehensuedhd');
  assert.strictEqual(picons.key('TV5 Québec +1'), 'tv5quebecplus1');
  assert.strictEqual(picons.key('Канал 5'), '', 'not the logo of a channel called 5');
});

test('picons: the table finds most of the sample, and every address is one of the collection\'s logos', () => {
  const text = fs.readFileSync(path.join(ROOT, 'dev/logos/names.txt'), 'utf8');
  const names = text.split('\n').filter((l) => l && l[0] !== '#');
  const found = names.filter((n) => picons.candidates(n).length);
  assert.strictEqual(names.length, 211);
  assert.ok(found.length >= 180, String(found.length));
  const table = picons.parse(require('../js/picons-table.js'));
  for (const k of Object.keys(table)) {
    for (const u of table[k]) assert.match(u, /^https:\/\/raw\.githubusercontent\.com\/picons\/picons\/master\/build-source\/logos\/[a-z0-9_-]+\.(light|default|white)\.(svg|png)$/);
  }
  const file = (n) => picons.candidates(n)[0].slice(picons.base.length).split('.')[0];
  assert.deepStrictEqual(['Das Erste HD', 'WDR 2', 'NDR FS HH HD', 'RTL Television', 'Nick', 'Melodie TV', 'KiKA', 'Österreich 3'].map(file),
    ['daserstehd', 'wdr2', 'ndrhd', 'rtl', 'nick', 'melodietv', 'kika', 'oe3hitradio']);
});

test('the page may ask the two logo servers and no other of the internet', () => {
  const csp = /Content-Security-Policy" content="([^"]*)"/.exec(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'))[1];
  const https = csp.match(/https:[^ ;]*/g);
  assert.deepStrictEqual(https, ['https://tv.avm.de', 'https://raw.githubusercontent.com']);
  assert.ok(logoNames.base.startsWith(https[0] + '/') && picons.base.startsWith(https[1] + '/'));
});

// ---------------------------------------------------------------- the loader's rules

// What was measured of a picture: seen on the dark tile only, and on the light tile only.
const LIGHT_LOGO = { onDark: 1, onLight: 0, box: null }, DARK_LOGO = { onDark: 0.1, onLight: 1, box: null };
const RULES = createLogoLoader.RULES;
const GOOD = DARK_LOGO;
const NONE = 404, STAND_IN = 'stand-in';
const T0 = new FakeClock().now();        // when a test's clock starts

// `files`: url -> what the server has, as a map or a function: a measurement (a logo that
// measures so), NONE (status 404, with the picture the server sends then), STAND_IN, another
// number (that status), null or undefined (no answer).
function harness(files, opts) {
  opts = opts || {};
  const clock = new FakeClock();
  const requests = [], patches = [], stored = new Map(opts.kept || []), puts = [];
  let active = 0, peak = 0, on = true;
  const pending = [];
  const standIn = pngFile('stand-in');
  const standInKey = standIn.byteLength + ':' + createLogoLoader.fnv1a(new Uint8Array(standIn));
  const of = (url) => (typeof files === 'function' ? files(url) : files[url]);
  const loader = createLogoLoader(Object.assign({
    now: () => clock.now(), setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id),
    enabled: () => on,
    onReady: (p) => patches.push(p),
    toUrl: (bytes) => 'blob:' + bytes,
    fetchFile: (url) => {
      requests.push(url);
      active++; peak = Math.max(peak, active);
      return new Promise((resolve, reject) => {
        const settle = () => {
          active--;
          const f = of(url);
          if (f === null || f === undefined) reject(new Error('no answer'));
          else if (f === NONE) resolve({ status: 404, bytes: pngFile('the picture that comes with 404') });
          else if (f === STAND_IN) {
            createLogoLoader.STAND_INS[standInKey] = true;
            resolve({ status: 200, bytes: standIn });
          } else if (typeof f === 'number') resolve({ status: f, bytes: null });
          else resolve({ status: 200, bytes: pngFile(url) });
        };
        if (opts.hold) pending.push(settle); else settle();
      });
    },
    raster: (bytes) => {
      const url = tagOf(bytes), m = of(url);
      return m && typeof m === 'object' ? Promise.resolve({ m, bytes: 'png(' + url + ')', small: 'sm(' + url + ')' }) : Promise.reject(new Error('not a picture'));
    },
    cache: opts.cache === null ? null : {
      get: (k) => Promise.resolve(stored.get(k) || null),
      put: (rec) => { puts.push(rec); stored.set(rec.k, rec); return Promise.resolve(); },
      prune: (prefixes) => { let n = 0; for (const k of [...stored.keys()]) if (!prefixes.some((p) => k.startsWith(p))) { stored.delete(k); n++; } return Promise.resolve(n); }
    }
  }, opts.loader || {}));
  const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const all = () => Object.assign({}, ...patches);
  return { loader, clock, requests, patches, puts, stored, pending, settle, all, peak: () => peak, enable: (v) => { on = v; } };
}
test.after(() => { Object.keys(createLogoLoader.STAND_INS).forEach((k) => { if (/^41:/.test(k)) delete createLogoLoader.STAND_INS[k]; }); });

test('loader: the first candidate that the server has is the logo; it is measured, shown on its ground and kept', async () => {
  const h = harness({ 'hd/a': NONE, 'a': DARK_LOGO, 'hd/b': LIGHT_LOGO, 'b': DARK_LOGO });
  h.loader.want(['hd/a', 'a']);
  h.loader.want(['hd/b', 'b']);
  await h.settle();
  assert.deepStrictEqual(h.requests, ['hd/a', 'hd/b', 'a'], 'b needs no second request');
  assert.deepStrictEqual(h.patches, [], 'handed over in a batch a moment later');
  h.clock.advance(100);
  assert.deepStrictEqual(h.all(), {
    'hd/a': { u: 'blob:png(a)', s: 'blob:sm(a)', p: true },            // drawn dark: the light tile
    'hd/b': { u: 'blob:png(hd/b)', s: 'blob:sm(hd/b)', p: false }      // drawn light: the dark tile
  });
  assert.deepStrictEqual(h.puts.map((r) => [r.k, r.b, r.s, r.p, r.r, r.t]).sort(), [
    ['hd/a', 'png(a)', 'sm(a)', true, RULES, T0], ['hd/b', 'png(hd/b)', 'sm(hd/b)', false, RULES, T0]],
    'both sizes, the tile and the rules they were made by are kept');
  assert.deepStrictEqual(h.loader.stats(), { cached: 0, loaded: 2, plate: 1, none: 0, failed: 0, requests: 3, running: 0, waiting: 0 });
});

test('loader: of a source for the dark ground the first version that is seen there is taken, else the first one on the light tile', async () => {
  const run = async (files, urls, opts) => {
    const h = harness(files, opts || { loader: { drawnFor: () => 'dark' } });
    h.loader.want(urls);
    await h.settle();
    h.clock.advance(100);
    return h;
  };
  let h = await run({ 'a.default': DARK_LOGO, 'a.white': LIGHT_LOGO }, ['a.default', 'a.white']);
  assert.deepStrictEqual(h.all(), { 'a.default': { u: 'blob:png(a.white)', s: 'blob:sm(a.white)', p: false } });
  assert.strictEqual(h.loader.stats().plate, 0);
  h = await run({ 'a.light': LIGHT_LOGO, 'a.default': DARK_LOGO }, ['a.light', 'a.default']);
  assert.deepStrictEqual(h.requests, ['a.light'], 'no request more than needed');
  // a version was renamed or taken out of the collection: the others serve
  h = await run({ 'a.light': NONE, 'a.default': DARK_LOGO, 'a.white': NONE }, ['a.light', 'a.default', 'a.white']);
  assert.deepStrictEqual(h.all(), { 'a.light': { u: 'blob:png(a.default)', s: 'blob:sm(a.default)', p: true } });
  assert.strictEqual(h.puts.length, 1);
  // a version that got no answer might be the better one: shown, not kept
  h = await run({ 'a.default': DARK_LOGO, 'a.white': null }, ['a.default', 'a.white']);
  assert.strictEqual(h.all()['a.default'].p, true);
  assert.strictEqual(h.puts.length, 0);
  // a source for the light ground: the first file is the logo
  h = await run({ a: DARK_LOGO, b: LIGHT_LOGO }, ['a', 'b'], {});
  assert.deepStrictEqual(h.requests, ['a']);
});

test('loader: a name that ends in .svg is read as an SVG and drawn from the checked text', async () => {
  const drawn = [];
  const files = { 'a.svg': svg(' viewBox="0 0 2 1"'), 'b.svg': svg(' viewBox="0 0 2 1"', '<script/>'), 'c.png': svg(' viewBox="0 0 2 1"') };
  const h = harness({}, { loader: { fetchFile: (url) => Promise.resolve({ status: 200, bytes: bytesOf(files[url]) }),
    raster: (bytes, text) => { drawn.push(text); return Promise.resolve({ m: LIGHT_LOGO, bytes: 'png', small: 'sm' }); } } });
  Object.keys(files).forEach((u) => h.loader.want([u]));
  await h.settle();
  h.clock.advance(100);
  assert.strictEqual(drawn.length, 1);
  assert.match(drawn[0], / width="864" height="432">/);
  assert.deepStrictEqual(Object.keys(h.all()).filter((k) => h.all()[k].u), ['a.svg']);
  assert.strictEqual(h.loader.stats().failed, 2);
});

test('loader: status 404 and the stand-in picture mean "no logo"; that is kept too and not asked again for 30 days', async () => {
  const day = 24 * 3600 * 1000;
  const h = harness({ 'hd/a': NONE, 'a': NONE, 'hd/s': STAND_IN, 's': NONE, 'r': STAND_IN, 'hd/t': STAND_IN, 't': DARK_LOGO });
  h.loader.want(['hd/a', 'a']);
  h.loader.want(['hd/s', 's']);
  h.loader.want(['r']);
  h.loader.want(['hd/t', 't']);
  await h.settle();
  h.clock.advance(100);
  const none = { u: '', s: '', p: false };
  assert.deepStrictEqual(h.all(), { 'hd/a': none, 'hd/s': none, 'r': none, 'hd/t': { u: 'blob:png(t)', s: 'blob:sm(t)', p: true } });
  assert.deepStrictEqual(h.requests.length, 7);
  assert.deepStrictEqual(h.puts.filter((r) => r.n).map((r) => [r.k, r.n, r.t, r.b]).sort(), [['hd/a', true, T0, undefined], ['hd/s', true, T0, undefined], ['r', true, T0, undefined]]);
  assert.deepStrictEqual(h.loader.stats(), { cached: 0, loaded: 1, plate: 1, none: 3, failed: 0, requests: 7, running: 0, waiting: 0 }, 'no answer was a failure');

  // the next start, 29 days later: nothing is asked for
  const g = harness({ 'hd/a': DARK_LOGO }, { kept: [...h.stored] });
  g.clock.advance(29 * day);
  g.loader.want(['hd/a', 'a']);
  g.loader.want(['hd/t', 't']);
  await g.settle();
  g.clock.advance(100);
  assert.deepStrictEqual(g.requests, []);
  assert.deepStrictEqual(g.all(), { 'hd/a': none, 'hd/t': { u: 'blob:png(t)', s: 'blob:sm(t)', p: true } });
  assert.strictEqual(g.loader.stats().cached, 2);
  // 31 days later the server is asked again, and has a logo by now
  const f = harness({ 'hd/a': DARK_LOGO }, { kept: [...h.stored] });
  f.clock.advance(31 * day);
  f.loader.want(['hd/a', 'a']);
  await f.settle();
  f.clock.advance(100);
  assert.deepStrictEqual(f.requests, ['hd/a']);
  assert.deepStrictEqual(f.all(), { 'hd/a': { u: 'blob:png(hd/a)', s: 'blob:sm(hd/a)', p: true } });
  assert.deepStrictEqual(f.stored.get('hd/a').b, 'png(hd/a)');
});

test('loader: a logo kept from an earlier run needs no request, its tile is kept with it; one made by other rules is loaded anew', async () => {
  const kept = [['a', { k: 'a', b: 'kept', s: 'keptS', p: true, r: RULES, t: T0 }], ['b', { k: 'b', b: 'keptB', p: false, r: RULES, t: T0 }]];
  const h = harness({}, { kept });
  h.loader.want(['a', 'a2']);
  h.loader.want(['b']);
  await h.settle();
  h.clock.advance(100);
  assert.deepStrictEqual(h.requests, []);
  assert.deepStrictEqual(h.all(), { a: { u: 'blob:kept', s: 'blob:keptS', p: true }, b: { u: 'blob:keptB', s: '', p: false } });
  assert.strictEqual(h.loader.stats().cached, 2);
  // pictures of an earlier version of the app, made by other rules or before there were any:
  // not shown, asked for again
  const g = harness({ a: LIGHT_LOGO, b: LIGHT_LOGO }, { kept: [['a', { k: 'a', b: 'old', s: 'oldS', p: true, r: RULES - 1, t: T0 }], ['b', { k: 'b', b: 'oldB', m: DARK_LOGO, t: T0 }]] });
  g.loader.want(['a']);
  g.loader.want(['b']);
  await g.settle();
  g.clock.advance(100);
  assert.deepStrictEqual(g.requests, ['a', 'b']);
  assert.deepStrictEqual(g.all(), { a: { u: 'blob:png(a)', s: 'blob:sm(a)', p: false }, b: { u: 'blob:png(b)', s: 'blob:sm(b)', p: false } });
  assert.deepStrictEqual([g.stored.get('a').b, g.stored.get('a').r, g.stored.get('b').r], ['png(a)', RULES, RULES]);
  assert.strictEqual(g.loader.stats().cached, 0);
  // what was kept for another source is dropped on request
  h.stored.set('old/x', { k: 'old/x', b: 'x' });
  assert.strictEqual(await h.loader.prune(['a', 'q']), 2);
  assert.deepStrictEqual([...h.stored.keys()], ['a']);
});

test('loader: a kept logo that is due is shown at once and then asked for anew; without an answer it stays', async () => {
  const day = 24 * 3600 * 1000;
  const kept = () => [['a', { k: 'a', b: 'old', s: 'oldS', p: true, r: RULES, t: T0 }]];
  const h = harness({ a: LIGHT_LOGO }, { kept: kept(), hold: true });
  h.clock.advance(31 * day);
  h.loader.want(['a']);
  await h.settle();
  h.clock.advance(100);
  assert.deepStrictEqual(h.all(), { a: { u: 'blob:old', s: 'blob:oldS', p: true } }, 'before the server has answered');
  assert.deepStrictEqual(h.requests, ['a']);
  h.pending.shift()();
  await h.settle();
  h.clock.advance(700);
  assert.deepStrictEqual(h.all(), { a: { u: 'blob:png(a)', s: 'blob:sm(a)', p: false } }, 'the logo of today');
  assert.deepStrictEqual([h.stored.get('a').b, h.stored.get('a').t], ['png(a)', T0 + 31 * day + 100]);
  assert.strictEqual(h.loader.stats().running, 0);

  // no answer: the old picture stays, on the screen and in the store, and nothing is tried again in this run
  const g = harness({ a: null }, { kept: kept(), loader: { retryMs: 1000 } });
  g.clock.advance(31 * day);
  g.loader.want(['a']);
  await g.settle();
  g.clock.advance(100);
  assert.deepStrictEqual(g.all(), { a: { u: 'blob:old', s: 'blob:oldS', p: true } });
  assert.deepStrictEqual(g.requests, ['a']);
  assert.strictEqual(g.stored.get('a').b, 'old');
  assert.strictEqual(g.loader.stats().failed, 1);
  g.clock.advance(5000);
  await g.settle();
  assert.deepStrictEqual(g.requests, ['a']);
  assert.deepStrictEqual(g.all(), { a: { u: 'blob:old', s: 'blob:oldS', p: true } });

  // the server has none any more: the tile goes back to its short name
  const f = harness({ a: NONE }, { kept: kept() });
  f.clock.advance(31 * day);
  f.loader.want(['a']);
  await f.settle();
  f.clock.advance(700);
  assert.deepStrictEqual(f.all(), { a: { u: '', s: '', p: false } });
  assert.strictEqual(f.stored.get('a').n, true);
});

test('loader: a logo is handed out when its pictures are in memory; without pinning at once, and taken in later', async () => {
  const pinned = [], waiting = [];
  const pin = (url) => { pinned.push(url); return new Promise((resolve) => waiting.push(resolve)); };
  const h = harness({ a: GOOD }, { loader: { pin } });
  h.loader.want(['a']);
  await h.settle();
  h.clock.advance(100);
  assert.deepStrictEqual(pinned, ['blob:png(a)', 'blob:sm(a)']);
  assert.deepStrictEqual(h.patches, [], 'not before both are loaded');
  assert.strictEqual(h.loader.stats().running, 1);
  waiting.forEach((r) => r());
  await h.settle();
  h.clock.advance(100);
  assert.deepStrictEqual(h.all(), { a: { u: 'blob:png(a)', s: 'blob:sm(a)', p: true } });
  assert.strictEqual(h.loader.stats().running, 0);

  // pinning off (the measurement): nothing is taken in until it is switched on
  const pins2 = [];
  const g = harness({ a: GOOD, b: null }, { loader: { pinning: false, pin: (url) => { pins2.push(url); return Promise.resolve(); } } });
  g.loader.want(['a']);
  g.loader.want(['b']);
  await g.settle();
  g.clock.advance(100);
  assert.deepStrictEqual(g.all().a, { u: 'blob:png(a)', s: 'blob:sm(a)', p: true });
  assert.deepStrictEqual(pins2, []);
  await g.loader.pinning(true);
  assert.deepStrictEqual(pins2, ['blob:png(a)', 'blob:sm(a)'], 'every picture handed out, none for the failed logo');
});

test('loader: a load without an answer leaves the tile as it is and is tried again later, not for ever', async () => {
  let net = false;
  const h = harness((url) => (net ? GOOD : null), { loader: { retryMs: 1000, retries: 2 } });
  h.loader.want(['hd/a', 'a']);
  await h.settle();
  h.clock.advance(100);
  assert.deepStrictEqual(h.requests, ['hd/a', 'a']);
  assert.deepStrictEqual(h.all(), { 'hd/a': { u: '', s: '', p: false } });
  assert.deepStrictEqual(h.puts, [], 'not kept as "no logo"');
  h.loader.want(['hd/a', 'a']);
  await h.settle();
  assert.strictEqual(h.requests.length, 2, 'not before the pause is over');
  // the loader tries again by itself: the tile has its (empty) entry and does not ask
  h.clock.advance(1000);
  await h.settle();
  assert.strictEqual(h.requests.length, 4);
  net = true;
  h.clock.advance(1100);
  await h.settle();
  h.clock.advance(700);
  assert.deepStrictEqual(h.all()['hd/a'], { u: 'blob:png(hd/a)', s: 'blob:sm(hd/a)', p: true });
  // a logo that keeps failing is given up after the retries
  const g = harness(() => null, { loader: { retryMs: 10, retries: 1 } });
  for (let i = 0; i < 5; i++) { g.loader.want(['x']); await g.settle(); g.clock.advance(20); }
  assert.strictEqual(g.requests.length, 2);
  // another status than 200 or 404, a file that is no PNG, a PNG that cannot be drawn: failures as well
  const f = harness({ a: 503, b: 200, 'hd/c': NONE, c: 403 }, { loader: { raster: () => Promise.reject(new Error('not a picture')) } });
  f.loader.want(['a']);
  f.loader.want(['b']);
  f.loader.want(['hd/c', 'c']);
  await f.settle();
  f.clock.advance(100);
  assert.strictEqual(f.loader.stats().failed, 3);
  assert.deepStrictEqual(f.puts, [], 'one candidate without an answer: not "no logo"');
});

test('loader: failures in a row stop the asking; one try per round, then none in this run; kept pictures still show', async () => {
  let net = false;
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const h = harness(() => (net ? GOOD : null), {
    kept: [['k', { k: 'k', p: false, r: RULES, b: 'kept', t: T0 }]],
    loader: { retryMs: 1000, retries: 1, breakAfter: 5, warmGapMs: 0, parallel: 1 }
  });
  const run = async (ms) => { for (let t = 0; t < ms; t += 50) { h.clock.advance(50); await h.settle(); } };
  names.forEach((n) => h.loader.want([n]));
  await run(100);
  assert.strictEqual(h.requests.length, 5, 'after five failures the other three are not asked for');
  h.loader.want(['k']);
  h.loader.want(['z']);
  await run(200);
  assert.strictEqual(h.requests.length, 5, 'and neither is a new one');
  assert.deepStrictEqual(h.all().k, { u: 'blob:kept', s: '', p: false }, 'a kept picture needs no internet');
  // the next round: one try, it fails, the loader gives up for this run
  await run(1200);
  assert.strictEqual(h.requests.length, 6);
  net = true;
  await run(5000);
  assert.strictEqual(h.requests.length, 6);
  // a new list (or the setting switched on again) starts afresh
  h.loader.warm(names.map((n) => [n]), 0);
  await run(1000);
  assert.strictEqual(h.requests.length, 14);
  names.forEach((n) => assert.deepStrictEqual(h.all()[n], { u: 'blob:png(' + n + ')', s: 'blob:sm(' + n + ')', p: true }, n));
  assert.strictEqual(h.loader.stats().loaded, 8);

  // a pause that ends with a success: everything is loaded, the count of rounds starts anew
  net = false;
  const g = harness(() => (net ? GOOD : null), { loader: { retryMs: 1000, retries: 2, breakAfter: 3, warmGapMs: 0, parallel: 1 } });
  const runG = async (ms) => { for (let t = 0; t < ms; t += 50) { g.clock.advance(50); await g.settle(); } };
  names.forEach((n) => g.loader.want([n]));
  await runG(100);
  assert.strictEqual(g.requests.length, 3);
  net = true;
  await runG(1500);
  assert.strictEqual(g.loader.stats().loaded, 8, 'all eight after the pause, the three that failed among them');

  // "the server has no logo" is an answer: channels without a logo never stop the asking
  const f = harness(() => NONE, { loader: { breakAfter: 3, warmGapMs: 0, parallel: 1 } });
  names.forEach((n) => f.loader.want([n]));
  for (let t = 0; t < 200; t += 50) { f.clock.advance(50); await f.settle(); }
  assert.strictEqual(f.requests.length, 8);
  assert.deepStrictEqual([f.loader.stats().none, f.loader.stats().failed], [8, 0]);

  // kept logos that are due do not wait for a server that does not answer: they show, the asking stops after five
  const day = 24 * 3600 * 1000;
  const e = harness(() => null, { kept: names.map((n) => [n, { k: n, b: 'old' + n, p: true, r: RULES, t: T0 }]), loader: { breakAfter: 5, warmGapMs: 0, parallel: 1 } });
  e.clock.advance(31 * day);
  names.forEach((n) => e.loader.want([n]));
  for (let t = 0; t < 400; t += 50) { e.clock.advance(50); await e.settle(); }
  assert.strictEqual(Object.keys(e.all()).filter((n) => e.all()[n].u === 'blob:old' + n).length, 8);
  assert.strictEqual(e.requests.length, 5);
});

test('loader: a logo found after an earlier candidate got no answer is shown, not kept; switched off, no further candidate is asked for', async () => {
  const h = harness((url) => (url === 'hd/a' ? null : GOOD));
  h.loader.want(['hd/a', 'a']);
  h.loader.want(['hd/b']);
  await h.settle();
  h.clock.advance(100);
  assert.deepStrictEqual(h.all(), { 'hd/a': { u: 'blob:png(a)', s: 'blob:sm(a)', p: true }, 'hd/b': { u: 'blob:png(hd/b)', s: 'blob:sm(hd/b)', p: true } });
  assert.deepStrictEqual(h.puts.map((r) => r.k), ['hd/b'], 'the next start asks for the first candidate again');

  // the setting goes off while the first candidate is asked for: the second is not requested
  const g = harness({ 'hd/c': NONE, 'c': GOOD }, { hold: true });
  g.loader.want(['hd/c', 'c']);
  await g.settle();
  assert.deepStrictEqual(g.requests, ['hd/c']);
  g.enable(false);
  g.loader.pause();
  g.pending.shift()();
  await g.settle();
  g.clock.advance(1000);
  assert.deepStrictEqual(g.requests, ['hd/c']);
  assert.deepStrictEqual(g.patches, []);
  assert.deepStrictEqual(g.puts, [], 'and nothing is kept as "no logo"');
  assert.deepStrictEqual(g.loader.stats().failed, 0);
  // on again: the logo is loaded from the start
  g.enable(true);
  g.loader.want(['hd/c', 'c']);
  await g.settle();
  g.pending.shift()();
  await g.settle();
  g.pending.shift()();
  await g.settle();
  g.clock.advance(100);
  assert.deepStrictEqual(g.all(), { 'hd/c': { u: 'blob:png(c)', s: 'blob:sm(c)', p: true } });
});

test('loader: after a pause the one try is made with a logo that has not failed; a success ends the pause at once', async () => {
  // "bad" never loads; the others fail only while the net is down
  let net = false;
  const names = ['bad', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
  const h = harness((url) => (net && url !== 'bad' ? GOOD : null), { loader: { retryMs: 1000, retries: 2, breakAfter: 3, warmGapMs: 0, parallel: 1 } });
  const run = async (ms) => { for (let t = 0; t < ms; t += 50) { h.clock.advance(50); await h.settle(); } };
  h.loader.warm(names.map((n) => [n]), 0);
  await run(200);
  assert.deepStrictEqual(h.requests, ['bad', 'b', 'c'], 'three failures, then the pause');
  net = true;
  await run(1100);
  assert.notStrictEqual(h.requests[3], 'bad', 'the try after the pause is a logo that was not asked for yet');
  await run(4000);
  assert.strictEqual(h.loader.stats().loaded, 9, 'all but the broken one');
  assert.strictEqual(h.requests.filter((u) => u === 'bad').length, 3, 'which is given up after its own tries');

  // a load that comes through during the pause ends it
  net = false;
  const g = harness(() => (net ? GOOD : null), { hold: true, loader: { retryMs: 100000, retries: 2, breakAfter: 2, parallel: 3 } });
  ['a', 'b', 'c'].forEach((n) => g.loader.want([n]));
  await g.settle();
  assert.strictEqual(g.pending.length, 3);
  g.pending.shift()(); g.pending.shift()();          // two fail: the pause begins
  await g.settle();
  g.loader.want(['d']);
  await g.settle();
  assert.strictEqual(g.requests.length, 3, 'd waits');
  net = true;
  g.pending.shift()();                               // the third comes through
  await g.settle();
  for (let i = 0; i < 20; i++) { g.clock.advance(50); await g.settle(); while (g.pending.length) g.pending.shift()(); await g.settle(); }
  assert.strictEqual(g.loader.stats().loaded, 4, 'the two that failed and the one that waited follow without the long pause');
});

test('loader: the same logo is loaded once, at most four at a time, the newest request first', async () => {
  const h = harness(() => GOOD, { hold: true });
  for (const k of ['a', 'b', 'c', 'd', 'e', 'f']) h.loader.want([k]);
  h.loader.want(['a']);
  await h.settle();
  assert.deepStrictEqual(h.requests, ['a', 'b', 'c', 'd']);
  assert.strictEqual(h.loader.stats().waiting, 2);
  h.pending.shift()();
  await h.settle();
  assert.deepStrictEqual(h.requests, ['a', 'b', 'c', 'd', 'f'], 'the tile asked for last is the one on the screen');
  while (h.pending.length) { h.pending.shift()(); await h.settle(); }
  assert.strictEqual(h.requests.length, 6);
  assert.strictEqual(h.peak(), 4);
  h.clock.advance(100);
  h.loader.want(['a']);
  await h.settle();
  assert.strictEqual(h.requests.length, 6, 'a loaded logo is not asked for again');
});

test('loader: the warm-up waits, loads one logo at a time with a pause, and gives way to a tile', async () => {
  const h = harness(() => GOOD, { loader: { warmDelayMs: 4000, warmGapMs: 120, warmFlushMs: 600 } });
  h.loader.warm([['a'], ['b'], ['c'], ['d']]);
  await h.settle();
  h.clock.advance(3900);
  await h.settle();
  assert.deepStrictEqual(h.requests, [], 'the first channel plays before the background work begins');
  h.clock.advance(100);
  await h.settle();
  assert.deepStrictEqual(h.requests, ['a']);
  h.clock.advance(119);
  await h.settle();
  assert.deepStrictEqual(h.requests, ['a']);
  h.loader.want(['d']);
  await h.settle();
  assert.deepStrictEqual(h.requests, ['a', 'd'], 'a tile on the screen does not wait for the warm-up');
  h.clock.advance(1);
  await h.settle();
  assert.deepStrictEqual(h.requests, ['a', 'd', 'b']);
  h.clock.advance(120);
  await h.settle();
  h.clock.advance(120);
  await h.settle();
  assert.deepStrictEqual(h.requests, ['a', 'd', 'b', 'c']);
  h.clock.advance(600);
  assert.deepStrictEqual(Object.keys(h.all()).sort(), ['a', 'b', 'c', 'd']);
  assert.ok(h.patches.length <= 3, 'the warm-up hands its logos over in few batches: ' + h.patches.length);
});

test('loader: switched off it asks for nothing; what is loaded stays; stop ends it', async () => {
  const h = harness(() => GOOD);
  h.enable(false);
  h.loader.want(['a']);
  h.loader.warm([['b']], 0);
  h.clock.advance(5000);
  await h.settle();
  assert.deepStrictEqual(h.requests, []);
  h.enable(true);
  h.loader.warm([['a'], ['b'], ['c']], 0);
  h.clock.advance(0);
  await h.settle();
  assert.deepStrictEqual(h.requests, ['a']);
  h.loader.pause();                       // the setting goes off
  h.enable(false);
  h.clock.advance(5000);
  await h.settle();
  assert.deepStrictEqual(h.requests, ['a']);
  assert.deepStrictEqual(Object.keys(h.all()), ['a'], 'the logo that was on its way is still handed over');
  h.enable(true);                         // and on again: the rest is asked for anew
  h.loader.want(['b']);
  await h.settle();
  assert.deepStrictEqual(h.requests, ['a', 'b']);
  h.loader.stop();
  h.loader.want(['c']);
  h.clock.advance(5000);
  await h.settle();
  assert.deepStrictEqual(h.requests, ['a', 'b']);
  assert.strictEqual(Object.keys(h.all()).length, 1, 'nothing is handed over after stop');
});

test('loader: without a store of its own it works from the network alone; a PC page asks a copy of the files', async () => {
  const h = harness({ a: GOOD }, { cache: null });
  h.loader.want(['a']);
  await h.settle();
  h.clock.advance(100);
  assert.deepStrictEqual(h.all(), { a: { u: 'blob:png(a)', s: 'blob:sm(a)', p: true } });
  assert.strictEqual(await h.loader.prune(['x']), null);
  h.loader.want([]);
  h.loader.want(null);
  h.loader.want([42]);
  assert.strictEqual(h.requests.length, 1);

  const g = harness({ '/copy/hd/a.png': NONE, '/copy/a.png': GOOD }, { loader: { rewrite: (u) => u.replace(BASE, '/copy/') } });
  g.loader.want([BASE + 'hd/a.png', BASE + 'a.png']);
  await g.settle();
  g.clock.advance(100);
  assert.deepStrictEqual(g.requests, ['/copy/hd/a.png', '/copy/a.png']);
  assert.deepStrictEqual(Object.keys(g.all()), [BASE + 'hd/a.png'], 'the logo\'s key stays the server\'s address');
  g.loader.configure({ rewrite: null });
  g.loader.want([BASE + 'b.png']);
  await g.settle();
  assert.strictEqual(g.requests[2], BASE + 'b.png');
});

// ---------------------------------------------------------------- the interface

function makeDoc() {
  const els = {};
  function el(owner) {
    const kids = {}, classes = new Set(), vars = {};
    return {
      owner, classes, vars, kids,
      style: { setProperty(k, v) { vars[k] = v; }, set transform(v) { this._t = v; }, get transform() { return this._t; } },
      classList: { toggle(c, on) { if (on) classes.add(c); else classes.delete(c); return on; }, contains: (c) => classes.has(c) },
      set textContent(v) { this._text = String(v); }, get textContent() { return this._text || ''; },
      get firstChild() { return null; }, get lastChild() { return null; }, children: [], setAttribute() {},
      querySelector(sel) { return kids[sel] || (kids[sel] = el(owner + ' ' + sel)); }
    };
  }
  return { els, getElementById(id) { return els[id] || (els[id] = el(id)); } };
}

function app(settings) {
  const sandbox = { console, Math, Date, Object, Array, String, JSON, Number, Error };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  for (const f of ['store.js', 'main.js', 'state.js', 'engine.mock.js', 'picons-table.js', 'picons.js', 'ui/util.js', 'ui/marks.js', 'ui/backdrop.js', 'ui/osd.js', 'ui/diag.js', 'ui/list.js', 'ui/epg.js', 'ui/menu.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sandbox, { filename: f });
  }
  const FTV = sandbox.FTV;
  const clock = new FakeClock();
  const timing = { now: () => clock.now(), setTimeout: (f, ms) => clock.setTimeout(f, ms), clearTimeout: (id) => clock.clearTimeout(id) };
  const logos = { candidates: (name) => (/^(Das Erste HD|ZDF HD|WDR 2)$/.test(name) ? ['L/' + name + '.light', 'L/' + name + '.default'] : []) };
  const engine = FTV.createMockEngine(Object.assign({ random: () => 0.5, logos }, timing));
  const store = FTV.createStore(Object.assign({ engine, settings: Object.assign({ logos: 1 }, settings) }, timing));
  const doc = makeDoc();
  FTV.boot({ doc, engine, store, attachKeys: false, platform: false });
  const wanted = [];
  FTV.ui.logos = { want: (urls) => wanted.push(urls[0]), stats: () => ({ loaded: 2, failed: 1 }) };
  clock.advance(4000);
  const tile = (id, sel) => { const e = sel ? doc.getElementById(id).querySelector(sel) : doc.getElementById(id); return { text: e.textContent, logo: e.classes.has('has-logo'), plate: e.classes.has('is-plate'), img: e.vars['--logo'] || '' }; };
  return { FTV, store, clock, doc, wanted, tile, press: (...k) => k.forEach((x) => { store.press(x); store.keyUp(x); }) };
}

test('interface: the mock engine and the store carry the logo candidates of a channel', () => {
  const t = app();
  const s = t.store.getState();
  const byName = (n) => Object.values(s.channels).find((c) => c.name === n);
  assert.deepStrictEqual(Array.from(byName('Das Erste HD').logo), ['L/Das Erste HD.light', 'L/Das Erste HD.default']);
  assert.strictEqual(byName('3sat HD').logo.length, 0);
  assert.strictEqual(JSON.stringify(s.logos), '{}');
});

test('interface: a tile asks for its logo, shows the short name until it comes, then the picture', () => {
  const t = app();
  t.press('ok');                                    // the channel list, rows 1 … 11
  assert.deepStrictEqual(t.tile('list-row-0', '.badge'), { text: 'ERSTE', logo: false, plate: false, img: '' });
  assert.ok(t.wanted.includes('L/Das Erste HD.light') && t.wanted.includes('L/ZDF HD.light'));
  assert.ok(!t.wanted.some((u) => /3sat/.test(u)), 'a channel without candidates asks for nothing');
  t.store.setLogos({ 'L/Das Erste HD.light': { u: 'blob:1', p: false }, 'L/ZDF HD.light': { u: 'blob:2', p: true } });
  assert.deepStrictEqual(t.tile('list-row-0', '.badge'), { text: '', logo: true, plate: false, img: 'url("blob:1")' });
  assert.deepStrictEqual(t.tile('list-row-1', '.badge'), { text: '', logo: true, plate: true, img: 'url("blob:2")' });
  assert.deepStrictEqual(t.tile('list-row-2', '.badge'), { text: '3sat', logo: false, plate: false, img: '' });
  const asked = t.wanted.length;
  t.press('down', 'up');
  assert.strictEqual(t.wanted.length, asked, 'a loaded logo is not asked for again');
  // the same picture in the guide, the menu's head and the infobar
  t.press('back', 'guide');
  assert.strictEqual(t.tile('gc-row-0', '.badge').img, 'url("blob:1")');
  t.press('back', 'back');
  assert.strictEqual(t.tile('menu-badge').img, 'url("blob:1")');
  t.press('back', 'right');
  assert.deepStrictEqual(t.tile('ib-badge'), { text: '', logo: true, plate: false, img: 'url("blob:1")' });
});

test('interface: the tiles of the lists\' size take the small picture, the larger tiles the large one', () => {
  const t = app();
  t.store.setLogos({ 'L/Das Erste HD.light': { u: 'blob:1', s: 'blob:1s', p: false }, 'L/ZDF HD.light': { u: 'blob:2', s: '', p: false } });
  t.press('ok');
  assert.strictEqual(t.tile('list-row-0', '.badge').img, 'url("blob:1s")');
  assert.strictEqual(t.tile('list-row-1', '.badge').img, 'url("blob:2")', 'no small picture: the large one');
  t.press('back', 'guide');
  assert.strictEqual(t.tile('gc-row-0', '.badge').img, 'url("blob:1s")');
  t.press('back', 'back');
  assert.strictEqual(t.tile('menu-badge').img, 'url("blob:1s")', 'the menu\'s head has the lists\' tile');
  t.press('back', 'right');
  assert.strictEqual(t.tile('ib-badge').img, 'url("blob:1")', 'the infobar\'s tile is larger');
  // the measurement's switch: the large picture everywhere
  t.FTV.ui.logoSmall = false;
  t.store.setLogos({ 'L/Das Erste HD.light': { u: 'blob:1', s: 'blob:1t', p: false } });
  t.press('ok');
  assert.strictEqual(t.store.getState().overlay, 'list');
  assert.strictEqual(t.tile('list-row-0', '.badge').img, 'url("blob:1")');
});

test('interface: a channel whose logo could not be loaded keeps its short name; its tile goes on asking the loader', () => {
  const t = app();
  t.press('ok');
  t.store.setLogos({ 'L/Das Erste HD.light': { u: '', s: '', p: false }, 'L/ZDF HD.light': { u: 'blob:2', p: false } });
  assert.deepStrictEqual(t.tile('list-row-0', '.badge'), { text: 'ERSTE', logo: false, plate: false, img: '' });
  const count = (re) => t.wanted.filter((u) => re.test(u)).length;
  const erste = count(/Erste/), zdf = count(/ZDF/);
  t.press('down', 'up');
  assert.strictEqual(count(/Erste/), erste, 'a cursor step draws no tile anew');
  // drawn anew (the guide's rows): the loader is told, it knows when a new try is due
  t.press('back', 'guide');
  assert.ok(count(/Erste/) > erste);
  assert.strictEqual(count(/ZDF/), zdf, 'a loaded logo is not asked for');
});

test('interface: with the setting off no tile asks for a logo or shows one; on again they are back', () => {
  const t = app({ logos: 0 });
  t.press('ok');
  assert.deepStrictEqual(t.wanted, []);
  t.store.setLogos({ 'L/Das Erste HD.light': { u: 'blob:1', p: false } });
  assert.deepStrictEqual(t.tile('list-row-0', '.badge'), { text: 'ERSTE', logo: false, plate: false, img: '' });
  t.press('back', 'blue', 'down', 'down', 'down', 'down');
  assert.strictEqual(t.store.setRows()[t.store.getState().setRow].key, 'logos');
  assert.deepStrictEqual(Array.from(t.store.setRows()[4].values), ['Aus', 'Von FRITZ! (AVM)', 'Picons']);
  assert.match(t.store.setRows()[4].desc, /alles bleibt im Heimnetz/);
  t.press('ok');
  assert.strictEqual(t.store.getState().set.logos, 1);
  assert.match(t.store.setRows()[4].desc, /aus dem Internet.*FRITZ!Box-Herstellers \(tv\.avm\.de\)/);
  t.press('back', 'ok');
  assert.deepStrictEqual(t.tile('list-row-0', '.badge'), { text: '', logo: true, plate: false, img: 'url("blob:1")' });
  assert.ok(t.wanted.includes('L/ZDF HD.light'));
});

test('interface: with "Picons" a tile asks for the logos of that collection; each source keeps its own', () => {
  const t = app({ logos: 2, diag: true });
  t.press('ok');
  const key = picons.candidates('Das Erste HD')[0];
  assert.ok(t.wanted.includes(key));
  assert.ok(t.wanted.every((u) => u.startsWith(picons.base)), 'nothing of the other source');
  t.store.setLogos({ [key]: { u: 'blob:p', p: false }, 'L/Das Erste HD.light': { u: 'blob:1', p: true } });
  assert.deepStrictEqual(t.tile('list-row-0', '.badge'), { text: '', logo: true, plate: false, img: 'url("blob:p")' });
  t.press('back', 'blue', 'down', 'down', 'down', 'down');
  assert.match(t.store.setRows()[4].desc, /Picons.*raw\.githubusercontent\.com/);
  t.press('left', 'back', 'ok');
  assert.strictEqual(t.store.getState().set.logos, 1);
  assert.strictEqual(t.tile('list-row-0', '.badge').img, 'url("blob:1")');
});

test('interface: the radio screen shows the logo of the station', () => {
  const t = app();
  const s = t.store.getState();
  const wdr2 = Object.values(s.channels).find((c) => c.name === 'WDR 2');
  t.store.zapTo(wdr2.id);
  t.clock.advance(4000);
  assert.strictEqual(t.tile('radio-badge').text, 'WDR 2');
  t.store.setLogos({ 'L/WDR 2.light': { u: 'blob:w', p: false } });
  assert.deepStrictEqual(t.tile('radio-badge'), { text: '', logo: true, plate: false, img: 'url("blob:w")' });
});

test('store: setLogos merges, and an unchanged patch changes nothing', () => {
  const t = app();
  let n = 0;
  t.store.subscribe(() => { n++; });
  t.store.setLogos({ a: { u: 'blob:a', p: false } });
  t.store.setLogos({ b: { u: '', s: '', p: false } });
  const s = t.store.getState();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(s.logos)), { a: { u: 'blob:a', p: false }, b: { u: '', s: '', p: false } });
  assert.strictEqual(n, 2);
  t.store.setLogos({ a: { u: 'blob:a', p: false } });
  t.store.setLogos({ b: { u: '', s: '', p: false } });
  t.store.setLogos({});
  t.store.setLogos(null);
  assert.strictEqual(t.store.getState(), s);
  assert.strictEqual(n, 2);
  t.store.setLogos({ b: { u: '', s: 'blob:s', p: false } });
  assert.strictEqual(n, 3, 'a small picture alone is a change');
});

test('technical page: the row "Senderlogos" counts the logos of the list', () => {
  const t = app({ diag: true });
  const v = () => t.doc.getElementById('diag-v20').textContent;
  assert.strictEqual(v(), 'AVM · 0 von 3 · neu 2 · Fehler 1');
  t.store.setLogos({ 'L/Das Erste HD.light': { u: 'blob:1', p: false }, 'L/ZDF HD.light': { u: '', s: '', p: false } });
  assert.strictEqual(v(), 'AVM · 1 von 3 · neu 2 · Fehler 1');
  t.press('blue', 'down', 'down', 'down', 'down', 'ok');
  assert.match(v(), /^Picons · 0 von \d+ · neu 2 · Fehler 1$/);
  t.press('ok');
  assert.strictEqual(v(), 'aus');
});
