// SPDX-License-Identifier: GPL-3.0-or-later
//
// The box sessions this service has open, persisted in a small JSON file so
// that a start after a crash can tear them down first (docs/fritzbox.md §4: a session
// outlives its TCP connection and the box keeps streaming until its 60 s
// timeout; a killed client leaves its session open that long).
//
// An entry is written when SETUP answers, refreshed by PLAY and every
// keep-alive, and removed when TEARDOWN is answered. Entries older than
// 75 s (session timeout 60 s plus margin) are expired at the box and ignored.
// An entry is known by box address and session id: the box address can change
// at run time (POST /box), and two boxes may hand out the same session id.
// The file also keeps the time of the last tune command, so that the 1.5 s
// between two tunes hold across a restart of the service.
'use strict';

const fs = require('fs');
const path = require('path');
const { errText } = require('./util.js');
const { isIpv4 } = require('./target.js');

const FILE = 'fritizen-relay-sessions.json';
const MAX_AGE_MS = 75000;

function sameEntry(x, session, host) { return x.session === session && x.host === host; }

class StateFile {
  constructor(dir) {
    this.path = dir ? path.join(dir, FILE) : null;
    this.sessions = [];
    this.lastTuneAt = 0;     // wall clock of the last SETUP/PLAY sent (any run)
    this.ok = null;
    this.error = null;
    this.writes = 0;
  }

  // Entries that may still be alive at the box.
  load() {
    if (!this.path) return [];
    let rec = null;
    try { rec = JSON.parse(fs.readFileSync(this.path, 'utf8')); } catch (e) {
      if (e && e.code !== 'ENOENT') this.error = 'read: ' + errText(e);
      return [];
    }
    const now = Date.now();
    if (rec && typeof rec.lastTuneAt === 'number' && rec.lastTuneAt <= now) this.lastTuneAt = rec.lastTuneAt;
    const list = rec && Array.isArray(rec.sessions) ? rec.sessions : [];
    // The file is in a directory other programs can write to, and its values go into
    // requests to the box: only what a session of this service can look like is taken.
    this.sessions = list.filter(function (x) {
      return x && typeof x.session === 'string' && /^[0-9A-Za-z]{1,32}$/.test(x.session) &&
        typeof x.host === 'string' && isIpv4(x.host) &&
        (x.streamId === undefined || x.streamId === null || /^[0-9]{1,6}$/.test(String(x.streamId))) &&
        (x.port === undefined || (typeof x.port === 'number' && x.port > 0 && x.port < 65536)) &&
        typeof x.t === 'number' && x.t <= now && now - x.t < MAX_AGE_MS;
    }).slice(0, 8);
    return this.sessions.slice();
  }

  // The entries kept now that may still be alive at the box (for the clean-up
  // when the box address changes).
  alive() {
    const now = Date.now();
    return this.sessions.filter(function (x) { return now - x.t < MAX_AGE_MS; });
  }

  // entry: { host, port, session, streamId }.
  add(entry) {
    entry.t = Date.now();
    this.sessions = this.sessions.filter(function (x) { return !sameEntry(x, entry.session, entry.host); });
    this.sessions.push(entry);
    this._write();
  }

  // A tune command goes to the box now.
  tuned() { this.lastTuneAt = Date.now(); this._write(); }

  touch(session, host) {
    for (let i = 0; i < this.sessions.length; i++) if (sameEntry(this.sessions[i], session, host)) this.sessions[i].t = Date.now();
    this._write();
  }

  remove(session, host) {
    const n = this.sessions.length;
    this.sessions = this.sessions.filter(function (x) { return !sameEntry(x, session, host); });
    if (this.sessions.length !== n) this._write();
  }

  _write() {
    if (!this.path) return;
    const now = Date.now();
    this.sessions = this.sessions.filter(function (x) { return now - x.t < MAX_AGE_MS; });
    try {
      const tmp = this.path + '.tmp';
      // not through a link someone put there, and readable by this user only
      const C = fs.constants;
      const fd = fs.openSync(tmp, C.O_WRONLY | C.O_CREAT | C.O_TRUNC | (C.O_NOFOLLOW || 0), 0o600);
      try { fs.writeSync(fd, JSON.stringify({ v: 1, lastTuneAt: this.lastTuneAt, sessions: this.sessions })); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, this.path);
      this.ok = true;
      this.writes += 1;
    } catch (e) {
      this.ok = false;
      this.error = 'write: ' + errText(e);
    }
  }

  info() { return { path: this.path, ok: this.ok, error: this.error, sessions: this.sessions.length, writes: this.writes, lastTuneAt: this.lastTuneAt || null }; }
}

module.exports = { StateFile, MAX_AGE_MS };
