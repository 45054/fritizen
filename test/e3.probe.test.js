// SPDX-License-Identifier: GPL-3.0-or-later
// The service probe of the measurement packages (dev/e3/service-probe.js): its readings of
// memory, from a made-up /proc and /sys, with files that are missing or refused.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const childProcess = require('node:child_process');

const PROBE = path.join(__dirname, '..', 'dev', 'e3', 'service-probe.js');

function put(root, file, text) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
}
function stat(pid, comm, o) {
  const f = new Array(40).fill(0);
  f[0] = 'S'; f[11] = o.utime || 0; f[12] = o.stime || 0; f[19] = o.start || 0; f[20] = o.vsize === undefined ? 1e6 : o.vsize; f[21] = o.rss || 0;
  return pid + ' (' + comm + ') ' + f.join(' ') + '\n';
}
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });

// the probe as the package has it: service/probe.js beside a main.js
async function withProbe(t, fill, main) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fritizen-probe-test-'));
  const root = path.join(dir, 'root'), port = await freePort();
  fs.mkdirSync(path.join(root, 'proc'), { recursive: true });
  fill(root);
  fs.copyFileSync(PROBE, path.join(dir, 'probe.js'));
  fs.writeFileSync(path.join(dir, 'main.js'), main || 'module.exports = {};\n');
  const child = childProcess.spawn(process.execPath, [path.join(dir, 'probe.js')], { stdio: 'ignore', env: Object.assign({}, process.env, { FTV_PROBE_PORT: String(port), FTV_PROBE_ROOT: root }) });
  t.after(() => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  return async (p) => {
    for (let i = 0; ; i++) {
      try { return await (await fetch('http://127.0.0.1:' + port + p)).json(); } catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 50)); }
    }
  };
}

test('GET /mem: each file on its own, null with its reason when it cannot be read', async (t) => {
  const get = await withProbe(t, (root) => {
    put(root, 'proc/meminfo', 'MemTotal:        1825688 kB\nMemFree:          100000 kB\nActive(anon):      5000 kB\nHugePages_Total:       0\n');
    put(root, 'proc/vmstat', 'nr_free_pages 25000\npswpin 12\npswpout 34\noom_kill 0\n');
    put(root, 'proc/swaps', 'Filename\t\t\t\tType\t\tSize\tUsed\tPriority\n/dev/zram0                              partition\t700000\t1234\t100\n');
    put(root, 'sys/block/zram0/mm_stat', '  1000000   300000   400000        0   500000      7        0\n');
    put(root, 'sys/block/zram0/disksize', '716800000\n');
    put(root, 'sys/block/sda/size', '1\n');
  });
  const m = await get('/mem');
  assert.deepStrictEqual(m.meminfo, { MemTotal: 1825688, MemFree: 100000, 'Active(anon)': 5000, HugePages_Total: 0 });
  assert.deepStrictEqual(m.vmstat, { pswpin: 12, pswpout: 34, oom_kill: 0 });
  assert.deepStrictEqual(m.swaps, [{ name: '/dev/zram0', sizeKB: 700000, usedKB: 1234 }]);
  assert.deepStrictEqual(m.zram, [{ name: 'zram0', disksize: 716800000, orig: 1000000, compr: 300000, used: 400000, limit: 0, usedMax: 500000, same: 7 }]);
  assert.deepStrictEqual(m.errors, {});
  assert.ok(typeof m.ms === 'number' && typeof m.freemem === 'number' && m.pressure === undefined);
  const all = await get('/mem?all=1');
  assert.strictEqual(all.cgroup, null);
  assert.match(all.errors.cgroup, /ENOENT/);
  assert.match(all.errors.dmabuf, /ENOENT/);
});

test('GET /mem: nothing readable is no failure', async (t) => {
  const get = await withProbe(t, () => {});
  const m = await get('/mem');
  for (const k of ['meminfo', 'vmstat', 'swaps', 'zram']) { assert.strictEqual(m[k], null, k); assert.match(m.errors[k], /ENOENT/, k); }
  assert.ok(m.freemem > 0);
});

test('GET /procs: as before without a flag; with full=1 swap, kinds of memory and the command line', async (t) => {
  const get = await withProbe(t, (root) => {
    put(root, 'proc/10/stat', stat(10, 'media (x) serv', { utime: 5, stime: 6, rss: 1000, start: 99 }));
    put(root, 'proc/10/status', 'Name:\tmedia\nVmRSS:\t    4000 kB\nRssAnon:\t    3000 kB\nRssFile:\t     900 kB\nRssShmem:\t     100 kB\nVmSwap:\t     250 kB\n');
    put(root, 'proc/10/cmdline', '/usr/bin/media-server\0--all\0');
    put(root, 'proc/11/stat', stat(11, 'refused', { rss: 50 }));      // no status, no cmdline
    put(root, 'proc/12/stat', stat(12, 'kthread', { vsize: 0 }));     // not asked for either
    put(root, 'proc/notapid/stat', 'x');
  });
  const light = await get('/procs');
  assert.deepStrictEqual(light.list, [{ pid: 10, comm: 'media (x) serv', utime: 5, stime: 6, rss: 1000 }, { pid: 11, comm: 'refused', utime: 0, stime: 0, rss: 50 }, { pid: 12, comm: 'kthread', utime: 0, stime: 0, rss: 0 }]);
  assert.strictEqual(light.read, undefined);
  const full = await get('/procs?full=1');
  assert.deepStrictEqual(full.list[0], { pid: 10, comm: 'media (x) serv', utime: 5, stime: 6, rss: 1000, start: 99, swapKB: 250, anonKB: 3000, fileKB: 900, shmemKB: 100, cmd: '/usr/bin/media-server --all' });
  assert.deepStrictEqual([full.list[1].swapKB, full.list[1].anonKB, full.list[1].cmd], [null, null, null]);
  assert.deepStrictEqual([full.read.status.asked, full.read.status.ok, full.read.cmdline.asked, full.read.cmdline.ok], [2, 1, 2, 1]);
  assert.match(full.read.status.error, /ENOENT/);
  assert.ok(typeof full.ms === 'number');
});

test('GET /threads: the threads of one process; a pid that is no number reads nothing', async (t) => {
  const get = await withProbe(t, (root) => {
    put(root, 'proc/10/task/10/stat', stat(10, 'main', { utime: 5, stime: 6, rss: 7 }));
    put(root, 'proc/10/task/11/stat', stat(11, 'worker', { utime: 1, stime: 2, rss: 7 }));
    put(root, 'secret/task/1/stat', stat(1, 'secret', {}));
  });
  const r = await get('/threads?pid=10');
  assert.deepStrictEqual(r.list, [{ comm: 'main', utime: 5, stime: 6, rss: 7, tid: 10 }, { comm: 'worker', utime: 1, stime: 2, rss: 7, tid: 11 }]);
  assert.deepStrictEqual([r.pid, r.error], ['10', null]);
  for (const q of ['', '?pid=', '?pid=..%2Fsecret', '?pid=10%2F..%2F..%2Fsecret', '?pid=10&pid=11']) {
    const bad = await get('/threads' + q);
    assert.deepStrictEqual([bad.list, bad.error], [[], 'pid missing'], q);
  }
});

test('GET /relaunch: the wait is 3 s unless given, and between 0 and 60 s', async (t) => {
  const get = await withProbe(t, () => {});
  for (const [q, after] of [['', 3000], ['after=x', 3000], ['after=8000', 8000], ['after=-5', 0], ['after=1e9', 60000], ['after=Infinity', 60000]]) {
    assert.deepStrictEqual(await get('/relaunch?app=x&' + q), { ok: true, after }, q);
  }
});

test('GET /probe: a main.js that fails is named by its message, without the stack', async (t) => {
  const get = await withProbe(t, () => {}, "throw new Error('no such thing');\n");
  const p = await get('/probe');
  assert.strictEqual(p.mainError, 'no such thing');
  assert.ok(p.life.some((x) => x.what === 'main.js failed: no such thing'));
  assert.ok(!/main\.js:\d/.test(JSON.stringify(p)));
});
