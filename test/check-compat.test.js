// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { checkCss, checkJs, checkPageJs, checkSyntax, checkHtml } = require('../tools/check-compat.js');

const lines = (issues) => issues.map((i) => i.line);

test('css: inset is flagged', () => {
  assert.deepStrictEqual(lines(checkCss('.a {\n  inset: 0;\n}\n')), [2]);
  assert.deepStrictEqual(lines(checkCss('.a { inset-inline: 0 }')), [1]);
});

test('css: top/left and box-shadow inset are fine', () => {
  assert.strictEqual(checkCss('.a { top: 0; left: 0; box-shadow: inset 0 0 4px #000; }').length, 0);
});

test('css: gap without marker is flagged (gap, row-gap, column-gap, grid-gap)', () => {
  for (const d of ['gap: 8px', 'row-gap: 8px', 'column-gap: 8px', 'grid-gap: 8px']) {
    assert.deepStrictEqual(lines(checkCss('.a {\n  display: flex;\n  ' + d + ';\n}')), [3], d);
  }
});

test('css: gap with /* grid */ marker on the same line is allowed', () => {
  assert.strictEqual(checkCss('.a { display: grid; gap: 8px; /* grid */ }').length, 0);
  assert.strictEqual(checkCss('.a {\n  gap: 8px; /* grid */\n}').length, 0);
});

test('css: marker on another line does not count; gap in a comment is ignored', () => {
  assert.deepStrictEqual(lines(checkCss('/* grid */\n.a { gap: 4px; }')), [2]);
  assert.strictEqual(checkCss('/* gap: 4px; inset: 0 */\n.a { top: 0 }').length, 0);
});

test('js: optional chaining is flagged', () => {
  assert.deepStrictEqual(lines(checkJs('var a = 1;\nvar b = a?.c;\n')), [2]);
  assert.deepStrictEqual(lines(checkJs('x = f?.(1);')), [1]);
});

test('js: nullish coalescing is flagged', () => {
  assert.deepStrictEqual(lines(checkJs('var a = b ?? c;')), [1]);
  assert.deepStrictEqual(lines(checkJs('\n\na ??= 1;')), [3]);
});

test('js: ?. and ?? in strings, comments, templates, regex are ignored', () => {
  const src = [
    "var a = 'x?.y ?? z';",
    'var b = "x?.y";',
    '// a?.b ?? c',
    '/* a?.b\n ?? c */',
    'var c = `t?.u ?? v`;',
    'var d = /a?.b/.test(s);',
  ].join('\n');
  assert.strictEqual(checkJs(src).length, 0);
});

test('js: code inside template ${} is checked', () => {
  assert.deepStrictEqual(lines(checkJs('var s = `a ${x?.y} b`;')), [1]);
});

test('js: ternary with a leading-dot number is not flagged', () => {
  assert.strictEqual(checkJs('var o = a ?.5 : 1;').length, 0);
  assert.strictEqual(checkJs('var o = a?.5:1;').length, 0);
  assert.strictEqual(checkJs('var o = a ? .5 : 1;').length, 0);
});

test('js: innerHTML / outerHTML / insertAdjacentHTML are flagged', () => {
  assert.deepStrictEqual(lines(checkJs('el.innerHTML = "x";')), [1]);
  assert.deepStrictEqual(lines(checkJs('\nvar h = el.outerHTML;')), [2]);
  assert.deepStrictEqual(lines(checkJs('el.insertAdjacentHTML("beforeend", s);')), [1]);
  assert.strictEqual(checkJs('// innerHTML is forbidden\nel.textContent = "x";').length, 0);
});

test('js: a page script has to parse as ES2017, whatever the newer syntax is', () => {
  for (const src of ['var a = {...b};', 'try { x(); } catch { }', 'var n = 1_000;', 'a ||= 2;', 'class K { f = 1 }',
    'async function f() { for await (const y of z) {} }', 'var big = 10n;', 'var o = { a: 1,, };']) {
    assert.deepStrictEqual(lines(checkPageJs('\n' + src)), [2], src);
    assert.match(checkPageJs(src)[0].msg, /does not parse as ES2017/, src);
  }
  assert.strictEqual(checkPageJs('async function f(a, b,) { await g(); return 2 ** 3; }\nvar o = Object.entries({ a: 1 });').length, 0);
});

test('js: a line a named rule reported is reported once; the level can be given', () => {
  const issues = checkPageJs('var x = 1;\nvar y = a?.b;');
  assert.deepStrictEqual(lines(issues), [2]);
  assert.match(issues[0].msg, /optional chaining/);
  assert.strictEqual(checkSyntax('try { x(); } catch { }', 2019).length, 0);
  assert.strictEqual(checkSyntax('try { x(); } catch { }', 2017).length, 1);
});

test('html: style and script blocks are checked, markup is not', () => {
  const html = '<html><style>\n.a { inset: 0 }\n</style>\n<body>gap: 1 a?.b</body>\n<script>\nvar x = a?.b;\n</script></html>';
  assert.deepStrictEqual(lines(checkHtml(html)), [2, 6]);
});

test('cli: passes on empty directories and on the repository', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-'));
  fs.mkdirSync(path.join(root, 'css'));
  fs.mkdirSync(path.join(root, 'js'));
  const script = path.join(__dirname, '..', 'tools', 'check-compat.sh');
  const r = spawnSync(script, [root], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  execFileSync(script, [], { stdio: 'pipe' });
});

test('cli: fails with file:line on a bad tree', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-'));
  fs.mkdirSync(path.join(root, 'css'));
  fs.mkdirSync(path.join(root, 'js'));
  fs.writeFileSync(path.join(root, 'css', 'a.css'), '.a {\n  inset: 0;\n}\n');
  fs.writeFileSync(path.join(root, 'js', 'a.js'), 'var a = b ?? c;\n');
  const script = path.join(__dirname, '..', 'tools', 'check-compat.sh');
  const r = spawnSync(script, [root], { encoding: 'utf8' });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /css\/a\.css:2:/);
  assert.match(r.stderr, /js\/a\.js:1:/);
  fs.writeFileSync(path.join(root, 'js', 'a.js'), 'var a = 1;\nvar b = {...a};\n');
  const r2 = spawnSync(script, [root], { encoding: 'utf8' });
  assert.strictEqual(r2.status, 1);
  assert.match(r2.stderr, /js\/a\.js:2: does not parse as ES2017/);
});
