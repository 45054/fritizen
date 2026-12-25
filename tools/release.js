#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Checks that the repository is ready for the release a tag asks for, and writes its notes.
// Called by .github/workflows/release.yml; docs/development.md section 9.
//
//   node tools/release.js v1.1.0-rc.1                     # checks; prints "1.1.0"
//   node tools/release.js v1.1.0-rc.1 --notes <package>   # prints the notes of the release: the
//                                                         # change log's section and the SHA-256
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// 'v1.1.0-rc.1' -> '1.1.0'; null for any other tag
function versionOf(tag) {
  const m = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))-rc\.[1-9]\d*$/.exec(String(tag));
  return m ? m[1] : null;
}

// The text below "## [<version>] - <date>" in the change log, up to the next version; null
// without such a heading or without text.
function sectionOf(changelog, version) {
  const lines = String(changelog).split('\n');
  const at = lines.findIndex((l) => l.startsWith('## [' + version + '] - ') && /^\d{4}-\d{2}-\d{2}$/.test(l.slice(version.length + 8)));
  if (at < 0) return null;
  let end = lines.findIndex((l, i) => i > at && l.startsWith('## '));
  if (end < 0) end = lines.length;
  return lines.slice(at + 1, end).join('\n').trim() || null;
}

// What is not ready. files: { config, pkg, state, service, changelog } as text. -> [sentence, …]
function problems(version, files) {
  const out = [];
  const is = (where, text, re) => {
    const m = re.exec(text);
    if (!m || m[1] !== version) out.push(where + ' has version ' + (m ? m[1] : '?') + ', the tag asks for ' + version);
  };
  is('config.xml', files.config, /<widget\b[^>]*\sversion="([^"]*)"/);
  is('package.json', files.pkg, /"version":\s*"([^"]*)"/);
  is('js/state.js (APP_VERSION)', files.state, /APP_VERSION = 'Fritizen ([^']*)'/);
  is('service/lib/service.js (VERSION)', files.service, /^const VERSION = '([^']*)'/m);
  if (!sectionOf(files.changelog, version)) out.push('CHANGELOG.md has no section "## [' + version + '] - <date>"');
  return out;
}

function notes(version, changelog, bytes) {
  return sectionOf(changelog, version) + '\n\nPackage: `fritizen-' + version + '.wgt`, SHA-256\n`' +
    crypto.createHash('sha256').update(bytes).digest('hex') + '`.\n';
}

module.exports = { versionOf, sectionOf, problems, notes };

if (require.main === module) {
  const [tag, option, file] = process.argv.slice(2);
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const version = versionOf(tag);
  if (!version || (option && (option !== '--notes' || !file))) {
    console.error('usage: node tools/release.js v<x.y.z>-rc.<n> [--notes <package>]');
    process.exit(2);
  }
  const changelog = read('CHANGELOG.md');
  const wrong = problems(version, { config: read('config.xml'), pkg: read('package.json'), state: read('js/state.js'),
    service: read('service/lib/service.js'), changelog });
  if (wrong.length) {
    wrong.forEach((w) => console.error('release.js: ' + w));
    process.exit(1);
  }
  process.stdout.write(option ? notes(version, changelog, fs.readFileSync(file)) : version + '\n');
}
