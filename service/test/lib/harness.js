// SPDX-License-Identifier: GPL-3.0-or-later
//
// Test harness: node:test where it exists (Node 18+, `node --test
// service/test/`), otherwise a small sequential runner with the same shape
// (Node 12.16.3, the TV's service runtime; service/test/run-all.js runs each
// file in its own process). test(name, [opts], fn): fn(t) may return a
// promise; t.skip(reason) marks the test skipped (return after it);
// opts.timeout in ms (default 30000).
'use strict';

const assert = require('assert').strict;

let nodeTest = null;
try { nodeTest = require('node:test'); } catch (e) { nodeTest = null; }

let test;
if (nodeTest && !process.env.SERVICE_TEST_MINI) {
  test = function (name, opts, fn) {
    if (typeof opts === 'function') { fn = opts; opts = {}; }
    return nodeTest.test(name, { timeout: opts.timeout || 30000 }, fn);
  };
} else {
  const queue = [];
  let scheduled = false;
  test = function (name, opts, fn) {
    if (typeof opts === 'function') { fn = opts; opts = {}; }
    queue.push({ name: name, opts: opts, fn: fn });
    if (!scheduled) { scheduled = true; setImmediate(run); }
  };
  const run = function () {
    let n = 0, failed = 0, skipped = 0;
    const file = require('path').basename(process.argv[1] || '');
    function next() {
      if (!queue.length) {
        console.log('# ' + file + ': ' + n + ' tests, ' + (n - failed - skipped) + ' passed, ' + failed + ' failed, ' + skipped + ' skipped');
        process.exitCode = failed ? 1 : 0;
        return;
      }
      const tc = queue.shift();
      n += 1;
      let skip = null;
      const t = { skip: function (why) { skip = why || 'skipped'; }, diagnostic: function (m) { console.log('# ' + m); } };
      let done = false;
      const timeoutMs = tc.opts.timeout || 30000;
      const timer = setTimeout(function () { finish(new Error('timed out after ' + timeoutMs + ' ms')); }, timeoutMs);
      function finish(err) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (err) { failed += 1; console.log('not ok ' + n + ' - ' + tc.name + '\n  ' + String(err && err.stack || err).split('\n').join('\n  ')); }
        else if (skip) { skipped += 1; console.log('ok ' + n + ' - ' + tc.name + ' # SKIP ' + skip); }
        else console.log('ok ' + n + ' - ' + tc.name);
        setImmediate(next);
      }
      try {
        const r = tc.fn(t);
        if (r && typeof r.then === 'function') r.then(function () { finish(null); }, finish);
        else finish(null);
      } catch (e) { finish(e); }
    }
    next();
  };
}

module.exports = { test, assert, usingNodeTest: !!(nodeTest && !process.env.SERVICE_TEST_MINI) };
