// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Compatibility checker for the Fritizen interface (Chromium 76 / ES2017 baseline).
//
// CSS: forbids `inset` (and inset-*), and any `gap` declaration (gap, row-gap, column-gap,
//      grid-gap, ...) on a line that does not carry the comment `/* grid */`.
// JS:  every file under js/ parses as an ES2017 classic script (acorn); forbids `?.`, `??`
//      (outside strings, comments, regex literals; named for a readable message, and used
//      for the service's code, whose language level service/test/check-es.js checks) and
//      innerHTML / outerHTML / insertAdjacentHTML.
// HTML (index.html): <style> blocks get the CSS checks, <script> blocks the JS checks.
//
// acorn is tools/vendor/acorn/acorn.js, or ACORN=<path to acorn.js>; without it the check
// fails.
//
// usage: node tools/check-compat.js [root=.]   -> exit 1 and file:line list on violations

const fs = require('fs');
const path = require('path');

const NL = /\n/g;

// Replace every character except newlines by a space (keeps line numbers).
function blank(s) {
  return s.replace(/[^\n]/g, ' ');
}

// Blank comments (and optionally strings) of CSS, keeping line structure.
function stripCss(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      out += blank(src.slice(i, stop));
      i = stop;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += (src[j] === '\\' ? 2 : 1);
      j = Math.min(j + 1, src.length);
      out += blank(src.slice(i, j));
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

// Returns { code, text }: `code` has comments, strings and regex literals blanked;
// `text` has only comments blanked (strings kept) for identifier checks.
function stripJs(src) {
  let code = '';
  let text = '';
  let i = 0;
  let lastSig = '';      // last significant (non-space) char of code
  let lastWord = '';     // last identifier/keyword seen
  const regexAfterWord = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete',
    'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
  const emit = (c, t) => { code += c; text += (t === undefined ? c : t); };
  const emitBlank = (s, keepText) => {
    code += blank(s);
    text += keepText ? s : blank(s);
  };
  // Template literal: text blanked, ${ ... } contents treated as code (recursive).
  function template(start) {
    let j = start + 1;
    let depth;
    emitBlank('`', true);
    while (j < src.length && src[j] !== '`') {
      if (src[j] === '\\') { emitBlank(src.slice(j, j + 2), true); j += 2; continue; }
      if (src[j] === '$' && src[j + 1] === '{') {
        emitBlank('${', true);
        j += 2;
        depth = 1;
        while (j < src.length && depth > 0) {
          const ch = src[j];
          if (ch === '{') { depth++; emit(ch); j++; }
          else if (ch === '}') { depth--; if (depth === 0) { emitBlank('}', true); j++; } else { emit(ch); j++; } }
          else if (ch === '`') { j = template(j); }
          else if (ch === '"' || ch === "'") { j = stringLit(j); }
          else if (ch === '/' && src[j + 1] === '/') { const e = src.indexOf('\n', j); const stop = e < 0 ? src.length : e; emitBlank(src.slice(j, stop), false); j = stop; }
          else if (ch === '/' && src[j + 1] === '*') { const e = src.indexOf('*/', j + 2); const stop = e < 0 ? src.length : e + 2; emitBlank(src.slice(j, stop), false); j = stop; }
          else { emit(ch); j++; }
        }
        continue;
      }
      emitBlank(src[j], true);
      j++;
    }
    if (j < src.length) { emitBlank('`', true); j++; }
    return j;
  }
  function stringLit(start) {
    const q = src[start];
    let j = start + 1;
    while (j < src.length && src[j] !== q && src[j] !== '\n') j += (src[j] === '\\' ? 2 : 1);
    j = Math.min(j + 1, src.length);
    emitBlank(src.slice(start, j), true);
    return j;
  }
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      const e = src.indexOf('\n', i);
      const stop = e < 0 ? src.length : e;
      emitBlank(src.slice(i, stop), false);
      i = stop;
    } else if (c === '/' && n === '*') {
      const e = src.indexOf('*/', i + 2);
      const stop = e < 0 ? src.length : e + 2;
      emitBlank(src.slice(i, stop), false);
      i = stop;
    } else if (c === '"' || c === "'") {
      i = stringLit(i);
      lastSig = '"'; lastWord = '';
    } else if (c === '`') {
      i = template(i);
      lastSig = '"'; lastWord = '';
    } else if (c === '/') {
      const regexAllowed = lastSig === '' || '(,=:[!&|?{};+-*%<>~^'.includes(lastSig) ||
        (lastWord !== '' && regexAfterWord.has(lastWord));
      if (regexAllowed) {
        let j = i + 1;
        let inClass = false;
        while (j < src.length && src[j] !== '\n') {
          if (src[j] === '\\') { j += 2; continue; }
          if (src[j] === '[') inClass = true;
          else if (src[j] === ']') inClass = false;
          else if (src[j] === '/' && !inClass) break;
          j++;
        }
        if (j < src.length && src[j] === '/') {
          j++;
          while (j < src.length && /[a-z]/i.test(src[j])) j++;
          emitBlank(src.slice(i, j), true);
          i = j;
          lastSig = '"'; lastWord = '';
          continue;
        }
      }
      emit(c); i++; lastSig = c; lastWord = '';
    } else {
      emit(c);
      if (/[A-Za-z_$]/.test(c)) {
        let j = i;
        while (j < src.length && /[\w$]/.test(src[j])) j++;
        // emit the rest of the word at once
        const word = src.slice(i, j);
        code += word.slice(1);
        text += word.slice(1);
        lastWord = word;
        lastSig = word[word.length - 1];
        i = j;
        continue;
      }
      if (!/\s/.test(c)) { lastSig = c; lastWord = ''; }
      i++;
    }
  }
  return { code, text };
}

function lineOf(s, idx) {
  let n = 1;
  for (let i = 0; i < idx; i++) if (s.charCodeAt(i) === 10) n++;
  return n;
}

function checkCss(src) {
  const issues = [];
  const stripped = stripCss(src);
  const rawLines = src.split('\n');
  const lines = stripped.split('\n');
  lines.forEach((line, k) => {
    if (/(^|[^\w-])inset(-[a-z-]+)?\s*:/.test(line)) {
      issues.push({ line: k + 1, msg: 'CSS property `inset` is not supported (Chromium 76); use top/right/bottom/left' });
    }
    if (/(^|[^\w-])((grid|row|column)-)*gap\s*:/.test(line) && !/\/\*\s*grid\s*\*\//.test(rawLines[k])) {
      issues.push({ line: k + 1, msg: '`gap` is only allowed for grid and must carry the comment /* grid */; use margins for flexbox' });
    }
  });
  return issues;
}

function checkJs(src) {
  const issues = [];
  const { code, text } = stripJs(src);
  let m;
  const opt = /\?\.(?!\d)/g;
  while ((m = opt.exec(code))) issues.push({ line: lineOf(code, m.index), msg: 'optional chaining `?.` is not allowed (ES2017)' });
  const nul = /\?\?/g;
  while ((m = nul.exec(code))) issues.push({ line: lineOf(code, m.index), msg: 'nullish coalescing `??` is not allowed (ES2017)' });
  const html = /\b(innerHTML|outerHTML|insertAdjacentHTML)\b/g;
  while ((m = html.exec(text))) issues.push({ line: lineOf(text, m.index), msg: '`' + m[1] + '` is forbidden; use textContent / DOM methods' });
  return issues;
}

// For HTML: keep only <style> / <script> block contents, blank everything else.
function extractBlocks(html, tag) {
  let out = '';
  let pos = 0;
  const re = new RegExp('(<' + tag + '\\b[^>]*>)([\\s\\S]*?)(</' + tag + '\\s*>)', 'gi');
  let m;
  while ((m = re.exec(html))) {
    const bodyStart = m.index + m[1].length;
    out += blank(html.slice(pos, bodyStart)) + m[2];
    pos = bodyStart + m[2].length;
  }
  out += blank(html.slice(pos));
  return out;
}

function checkHtml(src) {
  return checkCss(extractBlocks(src, 'style')).concat(checkPageJs(extractBlocks(src, 'script')));
}

// The language level of the page: what the TV's browser parses for certain.
const PAGE_ES = 2017;

let acornLib;
function acorn() {
  if (acornLib === undefined) {
    const found = [process.env.ACORN, path.join(__dirname, 'vendor', 'acorn', 'acorn.js')]
      .filter(Boolean).filter((p) => fs.existsSync(p))[0];
    acornLib = found ? require(found) : null;
  }
  return acornLib;
}

// The source parses as a classic script of the given language level. A line the named rules
// (`seen`) already reported is not reported a second time.
function checkSyntax(src, ecmaVersion, seen) {
  const lib = acorn();
  if (!lib) return [{ line: 1, msg: 'acorn not found (tools/vendor/acorn/acorn.js or ACORN=<path>): the syntax is not checked' }];
  const level = ecmaVersion || PAGE_ES;
  try {
    lib.parse(src, { ecmaVersion: level, sourceType: 'script' });
  } catch (e) {
    const line = e.loc ? e.loc.line : 1;
    if ((seen || []).some((i) => i.line === line)) return [];
    return [{ line: line, msg: 'does not parse as ES' + level + ': ' + String(e.message).split('\n')[0] }];
  }
  return [];
}

// A page script: the named rules, then the parse.
function checkPageJs(src) {
  const issues = checkJs(src);
  return issues.concat(checkSyntax(src, PAGE_ES, issues));
}

function checkSource(kind, src) {
  if (kind === 'css') return checkCss(src);
  if (kind === 'js') return checkPageJs(src);
  if (kind === 'html') return checkHtml(src);
  return [];
}

function walk(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function checkTree(root) {
  const targets = [];
  walk(path.join(root, 'css'), targets);
  walk(path.join(root, 'js'), targets);
  const idx = path.join(root, 'index.html');
  if (fs.existsSync(idx)) targets.push(idx);
  const results = [];
  for (const file of targets) {
    const ext = path.extname(file).toLowerCase();
    const kind = ext === '.css' ? 'css' : ext === '.js' ? 'js' : ext === '.html' ? 'html' : null;
    if (!kind) continue;
    const src = fs.readFileSync(file, 'utf8');
    for (const issue of checkSource(kind, src)) {
      results.push({ file: path.relative(root, file), line: issue.line, msg: issue.msg });
    }
  }
  return results;
}

if (require.main === module) {
  const root = process.argv[2] || '.';
  const results = checkTree(root);
  for (const r of results) console.error(r.file + ':' + r.line + ': ' + r.msg);
  if (results.length) {
    console.error('check-compat: ' + results.length + ' problem(s)');
    process.exit(1);
  }
  console.log('check-compat: ok');
}

module.exports = { checkCss, checkJs, checkPageJs, checkSyntax, checkHtml, checkSource, checkTree, stripJs, stripCss };
