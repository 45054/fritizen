// SPDX-License-Identifier: GPL-3.0-or-later
// A stop of the channel module (a trap in channel_core) and what the engine does then: the
// module is loaded again, kept programme data that stopped it is removed, the error names the
// module and not the box, and after a stop while reading the channel list comes again by
// itself. No trapping input is known (docs/security.md); the trap is forced here by a call
// with a pointer outside the module's memory.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const WASM = path.join(ROOT, 'wasm/channel_core.wasm');
const skip = fs.existsSync(WASM) ? false : 'wasm/channel_core.wasm missing (make core)';

const { loadCore } = require('../js/core.js');
const createEngine = require('../js/engine.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const url = (freq, pids) => 'rtsp://192.168.178.1:554/?avm=1&freq=' + freq + '&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=0,16,17,18,20,' + pids;
const M3U = Buffer.from('#EXTM3U\n#EXTINF:0,Das Erste HD\n' + url(314, '5100,5101') + '\n#EXTINF:0,ZDF HD\n' + url(322, '650,6110') + '\n');

// the box: one TV list; nothing else answers (so a search for the box would show as an XHR to the service)
function fakeXhr(asked) {
  return class FakeXhr {
    open(m, u) { this.u = u; asked.push(u); }
    setRequestHeader() {}
    send() {
      setTimeout(() => {
        if (/\/dvb\/m3u\/tv\.m3u$/.test(this.u)) { this.status = 200; this.response = M3U.buffer.slice(M3U.byteOffset, M3U.byteOffset + M3U.length); this.onload(); }
        else if (/\/dvb\/m3u\//.test(this.u)) { this.status = 404; this.response = null; this.onload(); }
        else { this.status = 0; this.onerror(); }
      }, 1);
    }
  };
}

// method: a method of the module's wrapper that traps `times` times, then works again
async function world(method, times, fn) {
  const probe = await loadCore(WASM);
  const proto = Object.getPrototypeOf(probe);
  const orig = proto[method];
  let left = times, traps = 0;
  proto[method] = function () {
    if (left > 0) { left -= 1; traps += 1; return this._call('cc_plan_lists', [0x7ffffff0, 4096]); }
    return orig.apply(this, arguments);
  };
  const wasm = fs.readFileSync(WASM);
  const asked = [], seen = [];
  const keep = {
    record: { bytes: new TextEncoder().encode('{}').buffer, at: Date.now() }, cleared: 0,
    load() { return Promise.resolve(this.record ? { bytes: this.record.bytes.slice(0), at: this.record.at } : null); },
    save() { return Promise.resolve(true); },
    clear() { this.cleared += 1; this.record = null; return Promise.resolve(true); },
    info() { return null; }
  };
  const engine = createEngine({
    config: { useWorker: false, findBox: true, earlyStart: false, startTimeoutMs: 300, keepLoadMs: 1500 },
    env: { XMLHttpRequest: fakeXhr(asked) }, doc: null, tizen: null, avplay: null, Worker: null, raf: null,
    wasm: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.length), keep,
    network: null, navigator: null, win: null
  });
  ['channels', 'error'].forEach((t) => engine.on(t, (m) => seen.push(t === 'error' ? 'error ' + m.code + ' ' + m.detail : 'channels ' + m.channels.length)));
  const load = async () => { const n = seen.length; engine.send('loadChannels', { separate: false, radio: true }); for (let i = 0; i < 200 && seen.length === n; i++) await sleep(25); };
  try {
    engine.send('init', { box: '' });
    await fn({ engine, seen, asked, keep, load, traps: () => traps });
  } catch (e) {
    e.message += '\n--- engine log\n' + engine.real.log().slice(-30).join('\n');
    throw e;
  } finally {
    engine.real.close();
    proto[method] = orig;
  }
}

test('crash: kept programme data that stops the module is removed; the module starts again and the list comes', { skip },
  () => world('importStore', 1, async (w) => {
    await w.load();
    assert.deepStrictEqual(w.seen, ['channels 2']);
    assert.strictEqual(w.traps(), 1);
    assert.strictEqual(w.keep.cleared, 1, 'the kept data is gone, so the next start does not stop on it again');
    const snap = w.engine.real.snapshot();
    assert.strictEqual(snap.worker.crashes.length, 1);
    assert.strictEqual(snap.worker.crashes[0].during, 'import');
    assert.ok(!w.asked.some((u) => /\/find/.test(u)), 'no search for the box');
    await w.load();                              // and it stays usable
    assert.deepStrictEqual(w.seen, ['channels 2', 'channels 2']);
  }));

test('crash: kept programme data that comes late and stops the module is removed; the list comes again by itself', { skip },
  () => world('importStore', 1, async (w) => {
    const load = w.keep.load;
    w.keep.load = function () { return sleep(this.cleared ? 0 : 1800).then(() => load.call(this)); };
    await w.load();
    assert.deepStrictEqual([w.seen, w.traps()], [['channels 2'], 0], 'the start did not wait');
    for (let i = 0; i < 120 && w.seen.length < 2; i++) await sleep(25);
    assert.deepStrictEqual([w.seen, w.traps(), w.keep.cleared], [['channels 2', 'channels 2'], 1, 1]);
  }));

test('crash: a stop while the list is built is the module\'s error, not the box\'s; the next load works', { skip },
  () => world('buildChannels', 1, async (w) => {
    await w.load();
    assert.strictEqual(w.seen.length, 1);
    assert.match(w.seen[0], /^error BOX_UNREACHABLE channel_core: /);
    assert.ok(!w.asked.some((u) => /\/find/.test(u)), 'the box is not searched for: it answered');
    assert.strictEqual(w.keep.cleared, 0, 'the kept data had nothing to do with it');
    await w.load();
    assert.deepStrictEqual(w.seen.slice(1), ['channels 2']);
    assert.strictEqual(w.engine.real.snapshot().worker.crashes.length, 1);
  }));

test('crash: a module that stops at every start gives up with its error after four tries', { skip },
  () => world('importStore', 99, async (w) => {
    // the kept data is removed after the first stop; to stop again it is put back each time
    const clear = w.keep.clear;
    w.keep.clear = function () { const r = clear.call(this); this.record = { bytes: new TextEncoder().encode('{}').buffer, at: Date.now() }; return r; };
    await w.load();
    assert.strictEqual(w.seen.length, 1);
    assert.match(w.seen[0], /^error BOX_UNREACHABLE channel_core: /);
    assert.strictEqual(w.traps(), 4);
  }));

test('crash: a stop while programme data is read brings the channel list again by itself, twice at most', { skip },
  () => world('epgFor', 0, async (w) => {
    await w.load();
    assert.deepStrictEqual(w.seen, ['channels 2']);
    const stop = (during) => w.engine.real.workerMessage({ type: 'crashed', during, detail: 'unreachable' });
    stop('feed');
    for (let i = 0; i < 120 && w.seen.length < 2; i++) await sleep(25);
    assert.deepStrictEqual(w.seen, ['channels 2', 'channels 2']);
    stop('epg');
    for (let i = 0; i < 120 && w.seen.length < 3; i++) await sleep(25);
    assert.deepStrictEqual(w.seen, ['channels 2', 'channels 2', 'channels 2']);
    stop('feed');                                // the third time: not again by itself
    await sleep(1200);
    assert.strictEqual(w.seen.length, 3);
    await w.load();                              // but on request
    assert.deepStrictEqual(w.seen.slice(3), ['channels 2']);
    assert.strictEqual(w.engine.real.snapshot().worker.crashes.length, 3);
  }));
