#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Generates the tables of docs/tasten.md (the German key overview for the user) from the key
// table in js/state.js (KEYMAP, the same rows that drive the key router and the in-app key
// help). Only the parts between "<!-- BEGIN generated: NAME -->" and
// "<!-- END generated: NAME -->" are written; the text around them is kept.
//
//   node tools/tasten-doc.js            print the generated sections
//   node tools/tasten-doc.js --write    rewrite them in docs/tasten.md
//   node tools/tasten-doc.js --check    exit 1 when docs/tasten.md differs (test/tasten-doc.test.js)
//   node tools/tasten-doc.js --paths    print the shortest way to every function with the base
//                                       keys alone, as tools/reach.js finds it (not in the document)
const fs = require('node:fs');
const path = require('node:path');
const createStore = require('../js/state.js');
const reach = require('./reach.js');

const DOC = path.join(__dirname, '..', 'docs', 'tasten.md');
const WHERE = { remote: 'Fernbedienung', pad: 'Taste 123', other: 'andere Fernbedienung' };

function cell(text) { return String(text).replace(/[\\|]/g, '\\$&'); }

// Section "keys": one table per screen, base keys first, then the shortcuts of this remote.
function keysSection() {
  const out = [];
  createStore.keyHelp().forEach((p) => {
    const extra = p.extra.filter((r) => r.where !== 'other');
    if (!p.base.length && !extra.length) return;
    out.push('### ' + p.title, '');
    out.push('| Taste | Funktion |', '|---|---|');
    p.base.forEach((r) => out.push('| ' + cell(r.label) + ' | ' + cell(r.text) + ' |'));
    out.push('');
    if (extra.length) {
      out.push('Abkürzungen:', '');
      out.push('| Taste | wo | Funktion |', '|---|---|---|');
      extra.forEach((r) => out.push('| ' + cell(r.label) + ' | ' + WHERE[r.where] + ' | ' + cell(r.text) + ' |'));
      out.push('');
    }
  });
  return out.join('\n').trim();
}

// Section "other": keys only other Samsung remotes have.
function otherSection() {
  const out = ['| Taste | wo in Fritizen | Funktion |', '|---|---|---|'];
  createStore.keyHelp().forEach((p) => {
    p.extra.filter((r) => r.where === 'other').forEach((r) => out.push('| ' + cell(r.label) + ' | ' + p.title + ' | ' + cell(r.text) + ' |'));
  });
  return out.join('\n');
}

// Every function with the shortest way through the base keys alone (--paths).
function pathsTable(result) {
  const r = result || reach.run();
  if (r.missing.length) throw new Error('not reachable with the base keys: ' + r.missing.join(', '));
  const out = ['| Funktion | Tasten | ab |', '|---|---|---|'];
  reach.FUNCTIONS.forEach((f) => {
    const hit = r.found[f.id];
    out.push('| ' + cell(f.name) + ' | ' + cell(reach.pathText(hit.path)) + ' | ' + cell(reach.STARTS[hit.start].title) + ' |');
  });
  return out.join('\n');
}

function sections() {
  return { keys: keysSection(), other: otherSection() };
}

// Replaces the generated sections of `text`; throws when a marker is missing.
function fill(text, secs) {
  Object.keys(secs).forEach((name) => {
    const begin = '<!-- BEGIN generated: ' + name + ' -->';
    const end = '<!-- END generated: ' + name + ' -->';
    const a = text.indexOf(begin), b = text.indexOf(end);
    if (a < 0 || b < a) throw new Error('docs/tasten.md: markers for "' + name + '" missing');
    text = text.slice(0, a + begin.length) + '\n' + secs[name] + '\n' + text.slice(b);
  });
  return text;
}

if (require.main === module) {
  const mode = process.argv[2] || '';
  const secs = sections();
  if (mode === '--paths') {
    console.log(pathsTable());
  } else if (mode === '--write' || mode === '--check') {
    const now = fs.readFileSync(DOC, 'utf8');
    const want = fill(now, secs);
    if (mode === '--write') { if (want !== now) fs.writeFileSync(DOC, want); console.log(DOC); }
    else if (want !== now) { console.error('docs/tasten.md is out of date: node tools/tasten-doc.js --write'); process.exit(1); }
    else console.log('docs/tasten.md: up to date');
  } else {
    Object.keys(secs).forEach((k) => console.log('<!-- ' + k + ' -->\n' + secs[k] + '\n'));
  }
}

module.exports = { sections, pathsTable, fill, DOC };
