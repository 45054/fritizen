// SPDX-License-Identifier: GPL-3.0-or-later
// The logo contact sheet: runs the app's logo names and loader over a list of channel names and
// shows every tile with what was measured (per candidate: how well it is seen on the dark tile /
// on the light tile, and the verdict). For tuning the rules of js/logos.js and for a look at what the server has. Dev only, not packaged. A PC page
// cannot read the logos' server (no CORS headers), so the sheet loads from a copy of its files:
//   node dev/logos/count.js --mock --save build/logos/mirror
//
//   sheet.html                       the channel names of dev/logos/names.txt
//   sheet.html?names=ZDF HD|3sat     these names instead (TV; "HD" in the name = an HD channel;
//                                    with kind=radio: radio stations)
//   sheet.html?mirror=/dir/          the copy (default: /build/logos/mirror/)
//   sheet.html?source=picons         the picons collection instead, from its server (which a PC
//                                    page may read) or from the copy that `mirror` names
//   sheet.html?size=sm               the tile of the lists (default: md, the infobar's)
//   sheet.html?part=1/3              the first third of the names (for pictures of a screen's size)
//
// When every logo is there: document.title = 'sheet:done'; the head line counts the outcomes.
'use strict';
(function () {
  var FTV = window.FTV;
  var q = new URLSearchParams(location.search);
  var size = q.get('size') === 'sm' ? 'badge-sm' : (q.get('size') === 'xl' ? 'badge-xl' : 'badge-md');
  var grid = document.getElementById('grid');
  if (size === 'badge-xl') grid.className = 'xl';

  function text(url) { return fetch(url).then(function (r) { if (!r.ok) throw new Error(url + ': ' + r.status); return r.text(); }); }

  var LN = FTV.logoNames;
  var PICONS = q.get('source') === 'picons', BASE = PICONS ? FTV.picons.base : LN.base;
  var mirror = q.get('mirror') || (PICONS ? '' : '/build/logos/mirror/');
  function kindOf(name, part) {
    return part === 'radio' ? 'radio' : (LN.fileName(name).split('_').indexOf('hd') >= 0 ? 'hd' : 'sd');
  }
  // dev/logos/names.txt: one name per line, "# tv" and "# radio" head the two parts
  function sampleNames(src) {
    var part = 'tv', out = [];
    src.split('\n').forEach(function (l) {
      l = l.trim();
      if (!l) return;
      if (l[0] === '#') { if (/^# (tv|radio)$/.test(l)) part = l.slice(2); return; }
      out.push({ name: l, kind: kindOf(l, part) });
    });
    return out;
  }

  Promise.all([q.get('names') ? null : text('names.txt')]).then(function (r) {
    var names = q.get('names') ? q.get('names').split('|').map(function (n) { return { name: n, kind: kindOf(n, q.get('kind') === 'radio' ? 'radio' : 'tv') }; }) : sampleNames(r[0]);
    var part = /^(\d+)\/(\d+)$/.exec(q.get('part') || '');
    if (part) {
      var n = Math.ceil(names.length / Number(part[2]));
      names = names.slice((Number(part[1]) - 1) * n, Number(part[1]) * n);
    }
    var cells = {}, traces = {}, all = [], left = 0, count = { free: 0, plate: 0, none: 0, failed: 0 };
    function done() {
      document.getElementById('head').textContent = names.length + ' names: ' + count.free + ' on the dark tile, ' +
        count.plate + ' on the light tile, ' + count.none + ' without a logo at the server, ' + count.failed + ' files failed';
      document.title = 'sheet:done';
    }
    var loader = FTV.createLogoLoader({
      cache: null, warmGapMs: 0, warmDelayMs: 0, flushMs: 0, warmFlushMs: 0,
      rewrite: function (url) { return mirror && url.indexOf(BASE) === 0 ? mirror + url.slice(BASE.length) : url; },
      drawnFor: function () { return PICONS ? 'dark' : 'light'; },
      trace: function (key, url, m, v) {
        (traces[key] = traces[key] || []).push((url.indexOf('/hd/') >= 0 ? 'hd/ ' : '') + (m ? m.onDark.toFixed(2) + '/' + m.onLight.toFixed(2) + (m.box ? ' ' + m.box : '') + ' ' : '') + v);
        if (v === 'failed') count.failed++;
      },
      onReady: function (patch) {
        Object.keys(patch).forEach(function (key) {
          (cells[key] || []).forEach(function (c) {
            var e = patch[key];
            if (e.u) {
              c.tile.classList.add('has-logo');
              if (e.p) c.tile.classList.add('is-plate');
              c.tile.style.setProperty('--logo', 'url("' + e.u + '")');
              c.tile.textContent = '';
              count[e.p ? 'plate' : 'free']++;
            } else count.none++;
            c.note.textContent = (traces[key] || ['failed']).join(' · ');
            left--;
          });
        });
        if (left === 0) done();
      }
    });
    names.forEach(function (ch) {
      var name = ch.name;
      var cell = document.createElement('div'), tile = document.createElement('div');
      var label = document.createElement('div'), note = document.createElement('div');
      cell.className = 'cell';
      tile.className = 'badge ' + size;
      tile.textContent = name.slice(0, 6);
      label.className = 'name'; label.textContent = name;
      note.className = 'note';
      cell.appendChild(tile); cell.appendChild(label); cell.appendChild(note);
      grid.appendChild(cell);
      var urls = PICONS ? FTV.picons.candidates(name) : LN.candidates(name, ch.kind);
      if (!urls.length) { note.textContent = 'no file name'; count.none++; return; }
      left++;
      (cells[urls[0]] = cells[urls[0]] || []).push({ tile: tile, note: note });
      all.push(urls);
    });
    loader.warm(all, 0);
    if (left === 0) done();
  }).catch(function (e) { document.getElementById('head').textContent = String(e); document.title = 'sheet:failed'; });
})();
