// SPDX-License-Identifier: GPL-3.0-or-later
// tools/release.js: what a release needs before its package is built.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { versionOf, sectionOf, problems, notes } = require('../tools/release.js');

const LOG = '# Changelog\n\n## [Unreleased]\n\n- later\n\n## [1.1.0] - 2027-01-02\n\n- new\n\n### More\n\n- text\n\n## [1.0.10] - 2026-12-24\n\n- old\n\n## [1.0.1] - 2026-12-24\n';
const files = (v) => ({ config: '<?xml version="1.0"?>\n<widget id="x"\n  version="' + v + '" viewmodes="maximized">', pkg: '{ "version": "' + v + '" }',
  state: "  var APP_VERSION = 'Fritizen " + v + "';",
  service: "'use strict';\nconst VERSION = '" + v + "';", changelog: LOG });

test('release: only a tag of a release candidate names a version', () => {
  assert.strictEqual(versionOf('v1.1.0-rc.1'), '1.1.0');
  assert.strictEqual(versionOf('v10.20.30-rc.12'), '10.20.30');
  for (const t of ['v1.1.0', '1.1.0-rc.1', 'v1.1-rc.1', 'v01.1.0-rc.1', 'v1.1.0-rc.0', 'v1.1.0-rc.1x', 'v1.1.0-rc', undefined, 'v1.1.0-rc.1\n']) assert.strictEqual(versionOf(t), null, String(t));
});

test('release: the notes are the section of the version and the checksum of the package', () => {
  assert.strictEqual(sectionOf(LOG, '1.1.0'), '- new\n\n### More\n\n- text');
  assert.strictEqual(sectionOf(LOG, '1.0.10'), '- old');
  for (const v of ['1.0.1', '1.0.0', 'Unreleased']) assert.strictEqual(sectionOf(LOG, v), null, v);
  assert.strictEqual(notes('1.0.10', LOG, Buffer.from('abc')),
    '- old\n\nPackage: `fritizen-1.0.10.wgt`, SHA-256\n`ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`.\n');
});

test('release: every place that names the version must name that of the tag', () => {
  assert.deepStrictEqual(problems('1.1.0', files('1.1.0')), []);
  assert.strictEqual(problems('1.0.10', files('1.1.0')).length, 4);
  assert.strictEqual(problems('1.2.0', files('1.2.0')).length, 1, 'no section in the change log');
});
