// SPDX-License-Identifier: GPL-3.0-or-later
//
// Small helpers shared by the relay service modules. Node 12.16.3 (the TV's
// service runtime): CommonJS, ES2019 at most, no dependencies.
'use strict';

function errText(e) {
  if (!e) return String(e);
  const s = (e.code ? e.code + ': ' : '') + (e.message || String(e));
  return s.slice(0, 400);
}

function round1(x) { return Math.round(x * 10) / 10; }

function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }

// Monotonic milliseconds (not wall clock): for gaps and timeouts.
function mono() {
  const t = process.hrtime();
  return t[0] * 1000 + t[1] / 1e6;
}

function gcd(a, b) {
  a = Math.abs(a); b = Math.abs(b);
  while (b) { const t = a % b; a = b; b = t; }
  return a || 1;
}

function ratio(n, d) {
  if (!n || !d) return null;
  const g = gcd(n, d);
  return [n / g, d / g];
}

// A bounded log of recent lines (diagnostics endpoint /log).
const MAX_LOG_LINE = 600;

class LogRing {
  constructor(max, toConsole) {
    this.max = max || 300;
    this.lines = [];
    this.toConsole = !!toConsole;
  }
  add(line) {
    // one line, at most MAX_LOG_LINE characters: texts from the box or a request are in it
    const s = new Date().toISOString().slice(11, 23) + ' ' + String(line).replace(/[\r\n]+/g, ' ').slice(0, MAX_LOG_LINE);
    if (this.lines.length >= this.max) this.lines.shift();
    this.lines.push(s);
    if (this.toConsole) { try { console.log('[svc] ' + s); } catch (e) { /* ignore */ } }
  }
}

module.exports = { errText, round1, clamp, mono, gcd, ratio, LogRing };
