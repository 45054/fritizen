// SPDX-License-Identifier: GPL-3.0-or-later
//
// Recordings in fixtures/ (never committed; tests skip when they are absent)
// and ffprobe/ffmpeg helpers. Fixtures: $FIXTURES_DIR, else <repo>/fixtures,
// else the main checkout's fixtures/ when this is a git worktree.
// FFPROBE=none: behave as if ffprobe and ffmpeg were not installed.
'use strict';

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const EventEmitter = require('events');

function fixturesDir(names) {
  const repo = path.resolve(__dirname, '..', '..', '..');
  const cands = [];
  if (process.env.FIXTURES_DIR) cands.push(path.resolve(process.env.FIXTURES_DIR));
  cands.push(path.join(repo, 'fixtures'));
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(repo, '.git'), 'utf8'));
    if (m) cands.push(path.resolve(path.resolve(repo, m[1].trim()), '..', '..', '..', 'fixtures'));
  } catch (e) { /* not a worktree */ }
  for (const d of cands) {
    if (names.some(function (n) { return fs.existsSync(path.join(d, n + '.ts')); })) return d;
  }
  return null;
}

// The recording, or null when absent.
function fixture(name) {
  const d = fixturesDir([name]);
  const f = d ? path.join(d, name + '.ts') : null;
  return f && fs.existsSync(f) ? fs.readFileSync(f) : null;
}

const have = {};
function tool(name) {
  if (have[name] === undefined) {
    if (process.env.FFPROBE === 'none') { have[name] = false; return false; }
    try { have[name] = childProcess.spawnSync(name, ['-version'], { stdio: 'ignore' }).status === 0; } catch (e) { have[name] = false; }
  }
  return have[name];
}

function ffprobeJson(file, extra) {
  const r = childProcess.spawnSync('ffprobe', ['-v', 'error', '-of', 'json'].concat(extra, [file]), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(r.stdout);
}

// Decodes the audio of file completely. -> { ok, errors: stderr text }
function ffmpegDecodeAudio(file) {
  const r = childProcess.spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', file, '-map', '0:a:0', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return { ok: r.status === 0, errors: (r.stderr || '').trim() };
}

function fakeRes(chunks) {
  const res = new EventEmitter();
  res.write = function (c) { chunks.push(Buffer.from(c)); return true; };
  res.end = function () {};
  res.socket = { writableLength: 0 };
  return res;
}

function pidsOf(b) {
  const set = {};
  for (let o = 0; o + 188 <= b.length; o += 188) set[((b[o + 1] & 0x1f) << 8) | b[o + 2]] = true;
  return Object.keys(set).map(Number);
}

module.exports = { fixturesDir, fixture, tool, ffprobeJson, ffmpegDecodeAudio, fakeRes, pidsOf };
