// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// A small IndexedDB for the Node tests: what js/engine/keep.js, js/logos.js and js/reset.js use
// of it, with real rules for the order of transactions, open connections and `blocked`. The
// data lives in `idb.dbs`, across "page loads". idb.opened: every name ever opened.
//   idb.fail = { deleteDatabase: true, clear: true, open: true }  makes these calls fail.
//   idb.closeAll()  the page has ended: its connections close
function createIdb() {
  const dbs = new Map();       // name -> { version, stores: Map(store -> { keyPath, recs: Map }) }
  const conns = new Map();     // name -> Set of open connections
  const deletions = [];        // deletions that wait for connections to close
  const idb = { dbs, opened: new Set(), fail: {} };
  const later = (fn) => setImmediate(fn);
  const fire = (r, name, result, error) => { r.result = result; r.error = error || null; if (typeof r['on' + name] === 'function') r['on' + name]({ target: r }); };

  function transaction(db, storeName) {
    const store = dbs.get(db.name).stores.get(storeName);
    const tx = { error: null };
    let open = 0, failed = false;
    const ask = (what, run) => {
      const r = {};
      open += 1;
      later(() => {
        if (idb.fail[what]) { failed = true; tx.error = new Error(what + ' failed'); open -= 1; if (tx.onabort) tx.onabort(); return; }
        fire(r, 'success', run());
        open -= 1;
        later(() => { if (!open && !failed && !tx.done) { tx.done = true; if (tx.oncomplete) tx.oncomplete(); } });
      });
      return r;
    };
    tx.objectStore = () => ({
      get: (k) => ask('get', () => store.recs.get(k)),
      put: (rec) => ask('put', () => { store.recs.set(rec[store.keyPath], rec); }),
      delete: (k) => ask('delete', () => { store.recs.delete(k); }),
      clear: () => ask('clear', () => { store.recs.clear(); }),
      openKeyCursor: () => ask('cursor', () => null)
    });
    return tx;
  }

  idb.open = (name, version) => {
    const r = {};
    idb.opened.add(name);
    later(() => {
      if (idb.fail.open) { fire(r, 'error', undefined, new Error('open failed')); return; }
      const isNew = !dbs.has(name);
      if (isNew) dbs.set(name, { version, stores: new Map() });
      const d = dbs.get(name);
      const c = {
        name,
        objectStoreNames: { contains: (s) => d.stores.has(s) },
        createObjectStore: (s, o) => { d.stores.set(s, { keyPath: o.keyPath, recs: new Map() }); },
        transaction: (s) => { if (c.closed) throw new Error('InvalidStateError'); return transaction(c, s); },
        close: () => { c.closed = true; conns.get(name).delete(c); later(finish); }
      };
      if (!conns.has(name)) conns.set(name, new Set());
      conns.get(name).add(c);
      r.result = c;
      if (isNew && r.onupgradeneeded) r.onupgradeneeded({ target: r });
      fire(r, 'success', c);
    });
    return r;
  };

  function finish() {
    for (const d of deletions.slice()) {
      if (conns.has(d.name) && conns.get(d.name).size) continue;
      deletions.splice(deletions.indexOf(d), 1);
      dbs.delete(d.name);
      fire(d.r, 'success', undefined);
    }
  }
  idb.deleteDatabase = (name) => {
    const r = {};
    later(() => {
      if (idb.fail.deleteDatabase) { fire(r, 'error', undefined, new Error('delete failed')); return; }
      deletions.push({ name, r });
      if (conns.has(name) && conns.get(name).size && r.onblocked) r.onblocked();
      finish();
    });
    return r;
  };
  idb.closeAll = () => { conns.forEach((s) => s.clear()); finish(); };
  idb.records = (name) => { let n = 0; if (dbs.has(name)) dbs.get(name).stores.forEach((s) => { n += s.recs.size; }); return n; };
  return idb;
}
module.exports = { createIdb };
