// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen logo loader: turns the candidate logo URLs of a channel (engine-interface.md,
// `Channel.logo`) into one small picture for the channel tile. Page only; classic script,
// ES2017. Rules and figures: docs/logos.md.
//
//   var loader = FTV.createLogoLoader({ onReady: function (patch) { … }, enabled: function () { … } });
//   loader.want(channel.logo);        // a tile is on the screen and has no logo yet
//   loader.warm([logo, logo, …]);     // the rest of the list, slowly, in this order
//   loader.stop();                    // the setting was switched off
//
// `onReady(patch)` gets { key: { u, s, p } }: key = the first candidate URL, u = a blob: URL of
// the picture ('' when the channel has no logo), s = the same picture in the size of a list
// row's tile ('' when there is none), p = true when the tile must be light.
//
// One logo, step by step:
//   1. What was kept from earlier runs (IndexedDB) is asked first: no request leaves the TV for
//      a logo it has loaded, or for a channel the server had no logo for, until `refreshMs`
//      (30 days, the lifetime the server names for its files) have passed.
//   2. Otherwise the candidates are asked for in their order, as files (XMLHttpRequest): the
//      server answers a name it does not know with status 404 AND a picture, and has a stand-in
//      picture (a grey TV set) under a few names, so "a picture came" says nothing. The first
//      candidate that is a logo is taken; if none is, the channel has none.
//   3. The picture is cut to what is drawn, scaled to the largest tile and measured: how well
//      what is drawn is seen on the light and on the dark tile. Its colours are not touched.
//      The box maker's logos are drawn for a light ground and stand on the light tile, those
//      of the picons collection on the dark one; a logo that would not be seen there gets the
//      other tile. Of a picons logo its other versions are tried first.
//   4. It is scaled a second time to the tile of the lists, which then draws it without
//      scaling. Both are stored.
//   5. The loader keeps an Image of every picture it hands out. A blob: picture that nothing
//      holds is loaded anew each time a tile shows it, and arrives a frame after the row (seen
//      in desktop Chromium: `complete` is false for a picture never loaded and again after a
//      garbage collection, true while an Image of it lives). A list scrolled with a held key
//      would draw every row twice.
// A load that fails (no answer, not 200 or 404) is tried again by the loader itself, `retryMs`
// later and `retries` times. Several failures in a row mean that the internet cannot be reached
// (a TV that is kept off it, an outage): the loader then stops asking, tries one logo after
// `retryMs`, and gives up for this run after `retries` such rounds. Kept pictures are shown all
// the same, also those that are due for a refresh.
// A file is a PNG or, under a name that ends in .svg, an SVG of a logo's size; an SVG with
// anything in it that a logo does not need is not drawn (`svgText`). After step 4 every logo is a
// PNG of at most 288 x 152 px and one of at most 74 x 38 px.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  // Content box of the largest tile (the radio screen: 320 x 180 less its padding).
  var OUT_W = 288, OUT_H = 152;
  var SVG_SCALE = 3;                  // an SVG is drawn at this multiple of it, then cut and scaled down
  var MAX_SIDE = 4096;                // a source picture wider or higher than this is not a logo
  var MAX_BYTES = 1048576;            // nor is a file larger than this (the largest seen: 969 kB)
  // Content box of the lists' tile (css/app.css: .badge-sm, 92 x 52 less its padding).
  var SM_W = 74, SM_H = 38;
  // A pixel counts as drawn from this alpha on.
  var ALPHA_MIN = 16;
  // Relative luminance of the two grounds (css/app.css: --tile-dark, --tile-light).
  var L_DARK_TILE = 0.008, L_LIGHT_TILE = 1;
  // How well a pixel is seen on a ground, from its contrast ratio to it: nothing at 1.6:1 or
  // less, fully at 4.5:1 or more (the ratio WCAG asks of text), linear in between. Logos are
  // read from across a room: a mid blue on the dark tile (about 3:1) is there but dull.
  var C_NONE = 1.6, C_FULL = 4.5;
  // A logo leaves the tile of its source when what is drawn of it is seen less well there than
  // this on average, and better on the other tile: by MARGIN for the light one, because black
  // letters beside a yellow sign would be lost on the dark tile.
  var SEEN_ON_LIGHT = 0.36, MARGIN = 0.4, SEEN_ON_DARK = 0.3;
  // The rules a kept picture was made by: what another version of them made is loaded anew.
  var RULES = 3;
  var DB_NAME = 'fritizen-logos', DB_STORE = 'logos', DB_VERSION = 1;
  // What is kept is asked for again after this time (the server: `max-age=2592000`).
  var REFRESH_MS = 30 * 24 * 3600 * 1000;
  // The server's stand-in pictures, as "<bytes>:<FNV-1a of the file>": the grey TV set it sends
  // with status 404, and the two it has under a few channel names (seen 2026-12-21 under
  // service_11000.png, service_65534.png and hd/ardtestr.png). Not logos: the tile keeps its
  // short name.
  var STAND_INS = { '1394:9b79a0d7': true, '1220:194760ae': true, '591:18577476': true };
  var PNG_HEAD = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

  var LIN = null;
  function lin(v) {
    if (!LIN) {
      LIN = new Float32Array(256);
      for (var i = 0; i < 256; i++) { var c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
    }
    return LIN[v];
  }
  function lumOf(r, g, b) { return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b); }
  function seen(contrast) {
    return contrast <= C_NONE ? 0 : (contrast >= C_FULL ? 1 : (contrast - C_NONE) / (C_FULL - C_NONE));
  }

  // What is drawn in an RGBA picture: -> null (nothing), or
  // { x0, y0, x1, y1 (the drawn box),
  //   onDark, onLight: how well the drawn area is seen on the dark and on the light tile, 0..1
  //     (weighted by alpha),
  //   box: 'light' | 'own' | null: the picture brings its own ground (all four corners of the
  //     drawn box are opaque): a light one, or another }
  function analyse(data, w, h) {
    var x0 = w, y0 = h, x1 = -1, y1 = -1, sum = 0, onDark = 0, onLight = 0;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var i = (y * w + x) * 4, a = data[i + 3];
        if (a < ALPHA_MIN) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        var l = lumOf(data[i], data[i + 1], data[i + 2]);
        sum += a;
        onDark += a * seen((l + 0.05) / (L_DARK_TILE + 0.05));
        onLight += a * seen((L_LIGHT_TILE + 0.05) / (l + 0.05));
      }
    }
    if (x1 < 0 || sum === 0) return null;
    var corners = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]], opaque = 0, cl = 0;
    for (var c = 0; c < 4; c++) {
      var j = (corners[c][1] * w + corners[c][0]) * 4;
      if (data[j + 3] >= 250) { opaque++; cl += lumOf(data[j], data[j + 1], data[j + 2]); }
    }
    return { x0: x0, y0: y0, x1: x1, y1: y1, onDark: onDark / sum, onLight: onLight / sum,
      box: opaque === 4 ? (cl / 4 > 0.7 ? 'light' : 'own') : null };
  }

  // The ground of a measured picture: 'dark' (the dark tile) or 'plate' (the light tile).
  // `drawnFor`: the ground its source draws for, 'light' or 'dark'.
  function verdict(m, drawnFor) {
    // saved on a white page: the light tile goes on with the page. (A white box with cut-out
    // letters has nothing to show there.)
    if (m.box === 'light') return m.onLight > 0.05 ? 'plate' : 'dark';
    // a picture with a ground of its own shows that ground; the tile is its margin
    if (m.box === 'own') return drawnFor === 'dark' ? 'dark' : 'plate';
    if (drawnFor === 'dark') return m.onDark < SEEN_ON_DARK && m.onLight > m.onDark ? 'plate' : 'dark';
    return m.onLight < SEEN_ON_LIGHT && m.onDark > m.onLight + MARGIN ? 'dark' : 'plate';
  }

  function fnv1a(u8) {
    var h = 0x811c9dc5;
    for (var i = 0; i < u8.length; i++) { h ^= u8[i]; h = Math.imul(h, 0x01000193) >>> 0; }
    return ('0000000' + h.toString(16)).slice(-8);
  }
  // What a file of the server is: 'logo', 'stand-in' (one of the server's own pictures for "no
  // logo"), or 'bad' (not a PNG, too large: nothing to draw).
  function fileKind(bytes) {
    var u8 = bytes ? new Uint8Array(bytes) : null;
    if (!u8 || u8.length < 33 || u8.length > MAX_BYTES) return 'bad';
    for (var i = 0; i < 8; i++) if (u8[i] !== PNG_HEAD[i]) return 'bad';
    // IHDR: width and height, before anything is decoded
    var w = ((u8[16] << 24) | (u8[17] << 16) | (u8[18] << 8) | u8[19]) >>> 0;
    var h = ((u8[20] << 24) | (u8[21] << 16) | (u8[22] << 8) | u8[23]) >>> 0;
    if (!w || !h || w > MAX_SIDE || h > MAX_SIDE) return 'bad';
    return STAND_INS[u8.length + ':' + fnv1a(u8)] ? 'stand-in' : 'logo';
  }

  // What no logo needs and an SVG file is not drawn with: scripts and handlers, pictures and
  // pages inside it, entities (a few of them can blow up to gigabytes), filters, and anything
  // that names another file. An SVG in an Image runs no script and loads nothing anyway; this
  // keeps a file that tries to out of the browser's drawing code as well.
  var SVG_BAD = /<!ENTITY|<\?xml-stylesheet|<(?:[\w-]+:)?(?:script|foreignObject|image|feImage|filter|iframe|object|embed|audio|video|animate\w*|set)\b|[\s"'\/]on[a-z]+\s*=|@import|url\((?!\s*["']?#)|\bhref\s*=(?!\s*["'](?:#|["']))/i;
  // Copies of a part may hold copies again: few of them can be a huge drawing.
  var SVG_USES = 16;
  // The bytes of an SVG file -> the text to draw it from, or null when it is not a logo. An SVG
  // has no size in pixels, or any: it gets one of a logo's size, from its viewBox, so that every
  // browser draws it alike and sharp.
  function svgText(bytes) {
    var u8 = bytes ? new Uint8Array(bytes) : null;
    if (!u8 || !u8.length || u8.length > MAX_BYTES) return null;
    var text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch (e) { return null; }
    if (SVG_BAD.test(text) || (text.match(/<(?:[\w-]+:)?use\b/gi) || []).length > SVG_USES) return null;
    // Past what may stand before the root, piece by piece: one expression for all of it could
    // take for ever on a file made for that.
    var from = 0, lead;
    while ((lead = /^(?:\s+|<\?xml[^>]*>|<!DOCTYPE[^>[]*>)/.exec(text.slice(from, from + 1024))) || text.substr(from, 4) === '<!--') {
      var end = lead ? from + lead[0].length : text.indexOf('-->', from + 4) + 3;
      if (end < from + 7 && !lead) return null;
      from = end;
    }
    text = text.slice(from);
    var m = /^<svg(?=[\s>])((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(text);
    if (!m) return null;
    var attrs = m[1];
    function attr(name) {
      var a = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')').exec(attrs);
      return a ? (a[1] === undefined ? a[2] : a[1]) : '';
    }
    var box = attr('viewBox').trim().split(/[\s,]+/).map(Number), w = box[2], h = box[3], add = '';
    if (box.length !== 4 || !(w > 0) || !(h > 0)) {
      w = parseFloat(attr('width')); h = parseFloat(attr('height'));
      if (!(w > 0) || !(h > 0) || /%/.test(attr('width') + attr('height'))) return null;
      add = ' viewBox="0 0 ' + w + ' ' + h + '"';
      attrs = attrs.replace(/\sviewBox\s*=\s*(?:"[^"]*"|'[^']*')/, '');
    }
    if (!isFinite(w) || !isFinite(h)) return null;
    var k = Math.min(SVG_SCALE * OUT_W / w, SVG_SCALE * OUT_H / h);
    attrs = attrs.replace(/\s(?:width|height|preserveAspectRatio)\s*=\s*(?:"[^"]*"|'[^']*')/g, '') + add +
      ' width="' + Math.max(1, Math.round(w * k)) + '" height="' + Math.max(1, Math.round(h * k)) + '"';
    var at = m.index + m[0].length - m[1].length - 1;
    // (a file that ends its root in "/>" draws nothing: not a logo)
    return /\/\s*$/.test(m[1]) ? null : text.slice(0, at) + attrs + text.slice(at + m[1].length);
  }
  function isSvg(url) { return /\.svg$/.test(url); }

  // ---- the page's side: load, measure, cut (needs Image, canvas, URL)

  function domRaster(doc, win, timeoutMs) {
    var setT = function (fn, ms) { return win.setTimeout(fn, ms); };
    // One file of the server. -> Promise<{ status, bytes: ArrayBuffer | null }>; rejected when
    // no answer came. Not an <img>: the status is needed, and the pixels must be readable,
    // which a picture of another origin without CORS headers is not.
    function fetchFile(url) {
      return new Promise(function (resolve, reject) {
        var x = new win.XMLHttpRequest();
        x.open('GET', url, true);
        x.responseType = 'arraybuffer';
        x.timeout = timeoutMs;
        x.onprogress = function (e) { if (e && e.loaded > MAX_BYTES) x.abort(); };
        x.onload = function () { resolve({ status: x.status, bytes: x.response || null }); };
        x.onerror = function () { reject(new Error('no answer')); };
        x.onabort = function () { reject(new Error('too large')); };
        x.ontimeout = function () { reject(new Error('timeout')); };
        x.send();
      });
    }
    function loadImage(url) {
      return new Promise(function (resolve, reject) {
        var img = new win.Image();
        var timer = setT(function () { img.onload = img.onerror = null; img.src = ''; reject(new Error('timeout')); }, timeoutMs);
        img.onload = function () { win.clearTimeout(timer); resolve(img); };
        img.onerror = function () { win.clearTimeout(timer); reject(new Error('not a picture')); };
        img.src = url;
      });
    }
    // The file of a logo (`svg`: the text of an SVG instead, svgText) ->
    // Promise<{ m (analyse), bytes: ArrayBuffer (PNG), w, h, small: ArrayBuffer (PNG), sw, sh }>
    function raster(file, svg) {
      var src = svg ? win.URL.createObjectURL(new win.Blob([svg], { type: 'image/svg+xml' })) : toUrl(file);
      function drop() { try { win.URL.revokeObjectURL(src); } catch (e) { /* ignore */ } }
      return loadImage(src).then(function (img) {
        var nw = img.naturalWidth || 1, nh = img.naturalHeight || 1;
        // a logo is some hundred pixels wide; a picture far larger is not drawn (memory)
        if (nw > MAX_SIDE || nh > MAX_SIDE) throw new Error('too large: ' + nw + ' x ' + nh);
        var s = Math.min(OUT_W / nw, OUT_H / nh);
        var w = Math.max(1, Math.round(nw * s)), h = Math.max(1, Math.round(nh * s));
        var c1 = doc.createElement('canvas');
        c1.width = w; c1.height = h;
        var g1 = c1.getContext('2d');
        g1.imageSmoothingQuality = 'high';
        g1.drawImage(img, 0, 0, w, h);
        var m = analyse(g1.getImageData(0, 0, w, h).data, w, h);
        if (!m) throw new Error('empty');
        // The drawn box in the picture's own units, one output pixel of margin.
        var bx = Math.max(0, m.x0 - 1), by = Math.max(0, m.y0 - 1);
        var bw = Math.min(w, m.x1 + 2) - bx, bh = Math.min(h, m.y1 + 2) - by;
        // not enlarged beyond its own pixels
        var k = Math.min(OUT_W / bw, OUT_H / bh, 1 / s);
        var ow = Math.max(1, Math.round(bw * k)), oh = Math.max(1, Math.round(bh * k));
        // The whole picture, moved and scaled so that the drawn box fills the canvas.
        function cut(cw, ch) {
          var c = doc.createElement('canvas');
          c.width = cw; c.height = ch;
          var g = c.getContext('2d');
          g.imageSmoothingQuality = 'high';
          g.drawImage(img, -bx * cw / bw, -by * ch / bh, w * cw / bw, h * ch / bh);
          return c;
        }
        // the lists' size: never larger than the large picture
        var ks = Math.min(SM_W / bw, SM_H / bh, k);
        var sw = Math.max(1, Math.round(bw * ks)), sh = Math.max(1, Math.round(bh * ks));
        return Promise.all([png(cut(ow, oh)), png(cut(sw, sh))]).then(function (r) {
          return { m: m, bytes: r[0], small: r[1], w: ow, h: oh, sw: sw, sh: sh };
        });
      }).then(function (out) { drop(); return out; }, function (e) { drop(); throw e; });
    }
    // -> Promise<ArrayBuffer>: the canvas as a PNG
    function png(canvas) {
      return new Promise(function (resolve, reject) {
        canvas.toBlob(function (blob) {
          if (!blob) { reject(new Error('encode')); return; }
          var fr = new win.FileReader();
          fr.onload = function () { resolve(fr.result); };
          fr.onerror = function () { reject(new Error('read')); };
          fr.readAsArrayBuffer(blob);
        }, 'image/png');
      });
    }
    // Keeps an Image of the picture for as long as the page lives (step 5 at the top), and
    // resolves when it is loaded: from then on a tile gets the picture with its row.
    var pins = {};
    function pin(url) {
      if (!url || pins[url]) return Promise.resolve();
      return new Promise(function (resolve) {
        var img = pins[url] = new win.Image();
        var timer = setT(function () { end(true); }, 5000);
        function end(ok) {
          win.clearTimeout(timer);
          img.onload = img.onerror = null;
          if (!ok) delete pins[url];
          resolve();
        }
        img.onload = function () { end(true); };
        img.onerror = function () { end(false); };
        img.src = url;
      });
    }
    function toUrl(bytes) {
      return win.URL.createObjectURL(new win.Blob([bytes], { type: 'image/png' }));
    }
    return { fetchFile: fetchFile, raster: raster, toUrl: toUrl, pin: pin };
  }

  // What is kept between runs: IndexedDB, one record per logo
  // { k: key, b: ArrayBuffer (PNG), s: ArrayBuffer (PNG, the lists' size), p: true for the light
  // tile, r: RULES (the rules the pictures were made by), t: stored at }, and { k: key, n: true,
  // t } for a channel the server has no logo for. Every
  // function resolves (null or undefined) when the database is missing or fails: the loader
  // then works from the network.
  function idbCache(win) {
    var idb = null;
    try { idb = win.indexedDB || null; } catch (e) { idb = null; }
    var opening = null;
    var closed = false;   // wipe() was called
    function open() {
      if (opening) return opening;
      opening = new Promise(function (resolve) {
        if (!idb) { resolve(null); return; }
        var req;
        try { req = idb.open(DB_NAME, DB_VERSION); } catch (e) { resolve(null); return; }
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE, { keyPath: 'k' });
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { resolve(null); };
        req.onblocked = function () { resolve(null); };
      });
      return opening;
    }
    function run(mode, fn, last) {
      return open().then(function (db) {
        if (!db || (closed && !last)) return null;
        return new Promise(function (resolve) {
          var out = null;
          try {
            var tx = db.transaction(DB_STORE, mode);
            tx.oncomplete = function () { resolve(out); };
            tx.onerror = tx.onabort = function () { resolve(null); };
            fn(tx.objectStore(DB_STORE), function (v) { out = v; });
          } catch (e) { resolve(null); }
        });
      });
    }
    return {
      get: function (key) {
        return run('readonly', function (st, set) {
          var r = st.get(key);
          r.onsuccess = function () { set(r.result || null); };
        });
      },
      put: function (rec) { return run('readwrite', function (st) { st.put(rec); }); },
      // drops every record whose key starts with none of `prefixes` (logos of another source)
      prune: function (prefixes) {
        return run('readwrite', function (st, set) {
          var n = 0, r = st.openKeyCursor();     // keys only: the pictures are not read
          r.onsuccess = function () {
            var cur = r.result;
            if (!cur) { set(n); return; }
            if (!prefixes.some(function (p) { return String(cur.key).indexOf(p) === 0; })) { st.delete(cur.primaryKey); n++; }
            cur.continue();
          };
        });
      },
      clear: function () { return run('readwrite', function (st) { st.clear(); }); },
      // The reset: empties the store and closes the database for good; nothing is read or
      // written afterwards. -> Promise<boolean>
      wipe: function () {
        closed = true;
        return run('readwrite', function (st, set) { st.clear(); set(true); }, true).then(function (ok) {
          return open().then(function (db) {
            if (db) { try { db.close(); } catch (e) { /* the page's end closes it */ } }
            return !!ok;
          });
        });
      }
    };
  }

  // opts: { onReady(patch), enabled() -> boolean,
  //         doc, win (default: the page), cache (default: IndexedDB; null = none),
  //         fetchFile(url) -> Promise<{ status, bytes }>  (default: XMLHttpRequest),
  //         raster(bytes, svg) -> Promise<{ m, bytes, small }>, toUrl(bytes) -> string
  //           (default: canvas; svg = the text to draw an SVG from),
  //         pin(url) -> Promise  keep the picture in memory (default: an Image per picture; with
  //           a `toUrl` of the caller: none),
  //         rewrite(url) -> url  where a candidate is asked for instead (a PC page: a copy of
  //           the files beside the page, dev/logos/count.js),
  //         drawnFor(url) -> 'light' | 'dark'  the ground the logos of a source are drawn for
  //           (default: 'light'). Of a source for the dark ground a candidate that is not seen
  //           there gives way to the next one that is,
  //         pinning (true; false = pictures are not kept in memory until pinning(true), for the
  //           measurement dev/q1),
  //         parallel (4), warmGapMs (120), warmDelayMs (4000), flushMs (80), warmFlushMs (600),
  //         retryMs (300000), retries (2), breakAfter (5), timeoutMs (20000),
  //         refreshMs (30 days), setTimeout, clearTimeout, now, log(text),
  //         trace(key, url, m, verdict)  every candidate asked for: m = what was measured
  //           (null without a logo), verdict = 'dark' | 'plate' | 'none' | 'stand-in' | 'failed'
  //           (dev/logos/sheet.html) }
  function createLogoLoader(opts) {
    opts = opts || {};
    var win = opts.win || root;
    var doc = opts.doc || win.document;
    var setT = opts.setTimeout || function (fn, ms) { return win.setTimeout(fn, ms); };
    var clearT = opts.clearTimeout || function (h) { win.clearTimeout(h); };
    var now = opts.now || function () { return Date.now(); };
    var log = opts.log || function () {};
    var trace = opts.trace || null;
    var enabled = opts.enabled || function () { return true; };
    var onReady = opts.onReady || function () {};
    var dom = opts.raster && opts.toUrl && opts.fetchFile ? null : domRaster(doc, win, opts.timeoutMs || 20000);
    var fetchFile = opts.fetchFile || dom.fetchFile;
    var raster = opts.raster || dom.raster;
    var toUrl = opts.toUrl || dom.toUrl;
    var pin = opts.pin || (dom && !opts.toUrl ? dom.pin : null);
    var rewrite = opts.rewrite || null;
    var drawnFor = opts.drawnFor || function () { return 'light'; };
    var pinOn = opts.pinning !== false;
    var cache = opts.cache === undefined ? idbCache(win) : opts.cache;
    var REFRESH = opts.refreshMs || REFRESH_MS;
    var PARALLEL = opts.parallel || 4;
    var WARM_GAP = opts.warmGapMs === undefined ? 120 : opts.warmGapMs;
    var WARM_DELAY = opts.warmDelayMs === undefined ? 4000 : opts.warmDelayMs;
    var FLUSH = opts.flushMs === undefined ? 80 : opts.flushMs;
    var WARM_FLUSH = opts.warmFlushMs === undefined ? 600 : opts.warmFlushMs;
    var RETRY_MS = opts.retryMs || 300000, RETRIES = opts.retries === undefined ? 2 : opts.retries;
    var BREAK_AFTER = opts.breakAfter || 5;

    var jobs = {};          // key -> { key, urls, state: 'queued' | 'running' | 'done' | 'failed', tries, urgent }
    var urgent = [];        // keys wanted by a tile, newest last (taken first)
    var slow = [];          // keys of the warm-up, in order
    var running = 0, slowRunning = false;
    var patch = null, flushTimer = null, flushAt = 0, warmTimer = null, gapTimer = null;
    var counts = { cached: 0, loaded: 0, plate: 0, none: 0, failed: 0, requests: 0 };
    var lastError = '';     // the last candidate without an answer, for the measurement dev/q1
    var stopped = false;
    var OFF = {};           // why a load was ended: the setting was switched off meanwhile
    // Failed loads in a row, the time until which no request is made (Infinity = given up for
    // this run), how often in a row that pause was begun.
    var failRun = 0, holdUntil = 0, rounds = 0, retryTimer = null;

    // The timer for the next failed logo that may be tried again.
    function armRetry() {
      if (retryTimer !== null || stopped) return;
      var at = Infinity, keys = Object.keys(jobs);
      for (var i = 0; i < keys.length; i++) {
        var j = jobs[keys[i]];
        if (j.state === 'failed' && j.tries <= RETRIES && j.retryAt < at) at = j.retryAt;
      }
      if (at === Infinity) return;
      retryTimer = setT(function () {
        retryTimer = null;
        if (stopped) return;
        var t = now(), ks = Object.keys(jobs), due = [];
        for (var n = 0; n < ks.length; n++) {
          var f = jobs[ks[n]];
          if (f.state === 'failed' && f.tries <= RETRIES && t >= f.retryAt) { f.state = 'queued'; due.push(f); }
        }
        // The least tried first: after a pause the one try is made with a logo that has not
        // failed yet, not again with one that may be broken itself.
        due.sort(function (a, b) { return a.tries - b.tries; });
        for (var d = 0; d < due.length; d++) slow.push(due[d].key);
        armRetry();
        pump();
      }, Math.max(0, at - now()));
    }
    // The internet is not reached: no request until `retryMs` have passed, or none any more.
    function trip() {
      rounds++;
      holdUntil = rounds > RETRIES ? Infinity : now() + RETRY_MS;
      Object.keys(jobs).forEach(function (k) {
        if (jobs[k].state === 'failed') jobs[k].retryAt = holdUntil;
      });
      log('logos: ' + failRun + ' loads failed in a row, ' +
        (holdUntil === Infinity ? 'no further try in this run' : 'next try in ' + Math.round(RETRY_MS / 1000) + ' s'));
    }
    // A load came through although the loader was pausing: the internet is back, go on now.
    function lift() {
      holdUntil = 0;
      Object.keys(jobs).forEach(function (k) {
        if (jobs[k].state === 'failed') jobs[k].retryAt = 0;
      });
      if (retryTimer !== null) { clearT(retryTimer); retryTimer = null; }
      armRetry();
    }
    // A new list or the setting switched on: whatever was given up gets a fresh start.
    function fresh() {
      if (!holdUntil && !failRun) return;
      failRun = 0; holdUntil = 0; rounds = 0;
      Object.keys(jobs).forEach(function (k) {
        if (jobs[k].state === 'failed') { jobs[k].tries = 0; jobs[k].retryAt = 0; }
      });
    }

    function flush() {
      flushTimer = null;
      var p = patch;
      patch = null;
      if (p && !stopped) onReady(p);
    }
    function publish(key, entry, quick) {
      if (!patch) patch = {};
      patch[key] = entry;
      var at = now() + (quick ? FLUSH : WARM_FLUSH);
      if (flushTimer !== null && flushAt <= at) return;
      if (flushTimer !== null) clearT(flushTimer);
      flushAt = at;
      flushTimer = setT(flush, Math.max(0, at - now()));
    }

    // Asks for the candidates in order until one is a logo. -> Promise<hit | null>: null =
    // the server has none; rejected when a candidate got no answer and none was a logo.
    function fromNetwork(job) {
      var errors = 0, second = null;     // second: a logo that the tile of its source does not suit
      function step(i) {
        if (i >= job.urls.length) {
          if (second && errors) second.keep = false;     // a version that got no answer might suit it better
          return Promise.resolve(second);
        }
        // switched off while this logo was at work: no further request
        if (i > 0 && (stopped || !enabled())) return Promise.reject(OFF);
        counts.requests++;
        var url = job.urls[i];
        return fetchFile(rewrite ? rewrite(url) : url).then(function (r) {
          // no file of this name: the server says so by the status and sends a picture with it
          if (r.status === 404) return { v: 'none' };
          if (r.status !== 200) throw new Error('status ' + r.status);
          var svg = isSvg(url) ? svgText(r.bytes) : null;
          var kind = isSvg(url) ? (svg ? 'logo' : 'bad') : fileKind(r.bytes);
          if (kind === 'bad') throw new Error('not a logo file');
          if (kind === 'stand-in') return { v: 'stand-in' };
          return raster(r.bytes, svg).then(function (p) { return { v: verdict(p.m, drawnFor(url)), p: p }; });
        }).then(function (a) {
          if (trace) trace(job.key, url, a.p ? a.p.m : null, a.v);
          if (!a.p) return step(i + 1);
          // `keep`: a candidate before this one got no answer, so this may not be the logo the
          // channel gets otherwise; it serves this run and is not kept
          var hit = { bytes: a.p.bytes, small: a.p.small, plate: a.v === 'plate', keep: errors === 0 };
          if (!hit.plate || drawnFor(url) !== 'dark') return hit;
          second = second || hit;
          return step(i + 1);
        }, function (e) {
          if (e === OFF) throw e;
          errors++;
          if (trace) trace(job.key, url, null, 'failed');
          lastError = url.slice(-48) + ': ' + String(e && e.message ? e.message : e).slice(0, 80);
          log('logo ' + lastError);
          return step(i + 1);
        });
      }
      return step(0).then(function (hit) {
        if (hit || !errors) return hit;
        throw new Error('no answer for ' + errors + ' of ' + job.urls.length + ' candidates');
      });
    }

    // Both pictures of an entry in memory (step 5 at the top). -> Promise, never rejected
    function hold(entry) {
      if (!pinOn || !pin || !entry.u) return Promise.resolve();
      return Promise.all([pin(entry.u), entry.s ? pin(entry.s) : null]).catch(function () {});
    }
    function finish(job, entry, quick) {
      job.state = 'done';
      job.entry = entry;
      publish(job.key, entry, quick);
    }
    // The pictures of a logo are there: hand them out once they are in memory. -> Promise
    function show(job, bytes, small, plate, quick) {
      var entry = { u: toUrl(bytes), s: small ? toUrl(small) : '', p: !!plate };
      return hold(entry).then(function () { finish(job, entry, quick); });
    }
    // The server answered: whatever pause was on is over.
    function answered() {
      failRun = 0;
      rounds = 0;
      if (holdUntil) lift();
    }
    // What the server has for this job, shown and kept. -> Promise; rejected without an answer
    function load(job, quick) {
      return fromNetwork(job).then(function (hit) {
        answered();
        if (!hit) {
          counts.none++;
          if (cache) cache.put({ k: job.key, n: true, t: now() });
          finish(job, { u: '', s: '', p: false }, quick);
          return null;
        }
        counts.loaded++;
        if (hit.plate) counts.plate++;
        if (cache && hit.keep) cache.put({ k: job.key, b: hit.bytes, s: hit.small || null, p: hit.plate, r: RULES, t: now() });
        return show(job, hit.bytes, hit.small, hit.plate, quick);
      });
    }
    function failed() {
      counts.failed++;
      failRun++;
      if (failRun >= BREAK_AFTER && now() >= holdUntil) trip();
    }

    function run(job) {
      job.state = 'running';
      running++;
      var quick = job.urgent;
      var cached = cache ? cache.get(job.key).catch(function () { return null; }) : Promise.resolve(null);
      return cached.then(function (rec) {
        // nothing usable, or a picture made by other rules (an update of the app)
        if (rec && (rec.b ? rec.r !== RULES : !rec.n)) rec = null;
        var due = !rec || !(now() - (rec.t || 0) < REFRESH);
        if (rec && rec.b) {
          counts.cached++;
          // A kept logo is shown at once; one that is due is then asked for anew, and stays
          // when no answer comes.
          return show(job, rec.b, rec.s, rec.p, quick).then(function () {
            if (!due || now() < holdUntil || stopped || !enabled()) return null;
            return load(job, false).catch(function (e) { if (e !== OFF) failed(); });
          });
        }
        if (rec && !due) {
          // the server had no logo for this channel, and that is not long ago
          counts.cached++;
          finish(job, { u: '', s: '', p: false }, quick);
          return null;
        }
        if (now() < holdUntil) {
          // not kept, and the internet is not reached at the moment: wait for the next round
          job.state = 'failed';
          job.retryAt = holdUntil;
          armRetry();
          return null;
        }
        return load(job, quick);
      }).catch(function (e) {
        if (e === OFF) { job.state = 'new'; return; }
        // the network, most likely: the tile keeps its short name, a later try may succeed
        job.tries++;
        job.state = 'failed';
        job.retryAt = now() + RETRY_MS;
        publish(job.key, { u: '', s: '', p: false }, quick);
        failed();
        armRetry();
      }).then(function () {
        running--;
        if (!job.urgent) {
          slowRunning = false;
          gapTimer = setT(function () { gapTimer = null; pump(); }, WARM_GAP);
        }
        pump();
      });
    }

    function pump() {
      if (stopped || !enabled()) return;
      while (running < PARALLEL && urgent.length) {
        var k = urgent.pop(), j = jobs[k];
        if (j && j.state === 'queued') { j.urgent = true; run(j); }
      }
      // the warm-up: one at a time, with a pause, and only while no tile waits
      if (!urgent.length && !slowRunning && gapTimer === null && warmTimer === null && running < PARALLEL) {
        while (slow.length) {
          var s = jobs[slow.shift()];
          if (s && s.state === 'queued') { slowRunning = true; s.urgent = false; run(s); break; }
        }
      }
    }

    function jobFor(urls) {
      if (!urls || !urls.length || typeof urls[0] !== 'string') return null;
      var key = urls[0], j = jobs[key];
      if (!j) { j = jobs[key] = { key: key, urls: urls.slice(0, 4), state: 'new', tries: 0, urgent: false, retryAt: 0 }; }
      if (j.state === 'failed' && j.tries <= RETRIES && now() >= j.retryAt) j.state = 'new';
      return j;
    }

    var api = {
      // A tile shows this channel and has no logo yet.
      want: function (urls) {
        if (stopped || !enabled()) return;
        var j = jobFor(urls);
        if (!j || (j.state !== 'new' && j.state !== 'queued')) return;
        j.state = 'queued';
        urgent.push(j.key);
        if (urgent.length > 64) urgent.splice(0, urgent.length - 64);
        pump();
      },
      // The rest of the list: replaces an earlier warm-up, starts after `delayMs` (default
      // `warmDelayMs`, so that the first channel plays before the background work begins).
      warm: function (list, delayMs) {
        if (stopped || !enabled()) return;
        fresh();
        slow = [];
        for (var i = 0; i < (list || []).length; i++) {
          var j = jobFor(list[i]);
          if (j && (j.state === 'new' || j.state === 'queued')) { j.state = 'queued'; slow.push(j.key); }
        }
        if (warmTimer !== null) clearT(warmTimer);
        warmTimer = setT(function () { warmTimer = null; pump(); }, delayMs === undefined ? WARM_DELAY : delayMs);
      },
      // The setting was switched off: nothing more is requested. What runs ends by itself, and
      // what is loaded stays, so switching on again needs no new request.
      pause: function () {
        urgent = [];
        slow = [];
        if (warmTimer !== null) { clearT(warmTimer); warmTimer = null; }
        Object.keys(jobs).forEach(function (k) { if (jobs[k].state === 'queued') jobs[k].state = 'new'; });
      },
      stop: function () {
        api.pause();
        stopped = true;
        if (flushTimer !== null) { clearT(flushTimer); flushTimer = null; }
        if (gapTimer !== null) { clearT(gapTimer); gapTimer = null; }
        if (retryTimer !== null) { clearT(retryTimer); retryTimer = null; }
      },
      // The reset (js/reset.js): ends the loader and empties its store. -> Promise<boolean>
      wipe: function () {
        api.stop();
        return cache && cache.wipe ? cache.wipe() : Promise.resolve(false);
      },
      // A PC page: where the candidates are asked for instead (`rewrite`, as in the options).
      configure: function (o) {
        if (o && o.rewrite !== undefined) rewrite = o.rewrite || null;
      },
      // Pictures in memory or not (the option `pinning`). Switched on, it takes in every
      // picture handed out so far; switched off, what is held stays. -> Promise (all are in)
      pinning: function (on) {
        pinOn = !!on;
        if (!pinOn) return Promise.resolve();
        return Promise.all(Object.keys(jobs).map(function (k) { return jobs[k].entry ? hold(jobs[k].entry) : null; }));
      },
      // Drops what was kept for another source of logos (the app was updated).
      prune: function (prefixes) { return cache && prefixes ? cache.prune(prefixes) : Promise.resolve(null); },
      stats: function () {
        return { cached: counts.cached, loaded: counts.loaded, plate: counts.plate, none: counts.none,
          failed: counts.failed, requests: counts.requests, running: running, waiting: urgent.length + slow.length };
      },
      lastError: function () { return lastError; }
    };
    return api;
  }

  createLogoLoader.analyse = analyse;
  createLogoLoader.verdict = verdict;
  createLogoLoader.svgText = svgText;
  createLogoLoader.RULES = RULES;
  createLogoLoader.fileKind = fileKind;
  createLogoLoader.fnv1a = fnv1a;
  createLogoLoader.STAND_INS = STAND_INS;
  createLogoLoader.idbCache = idbCache;
  createLogoLoader.OUT = { w: OUT_W, h: OUT_H };
  createLogoLoader.SMALL = { w: SM_W, h: SM_H };
  // Whether this page can load logos at all (a desktop test page without canvas cannot).
  createLogoLoader.supported = function (win) {
    win = win || root;
    try {
      var c = win.document && win.document.createElement('canvas');
      return !!(win.Image && win.URL && win.URL.createObjectURL && win.Blob && win.FileReader && c && c.getContext && c.toBlob);
    } catch (e) { return false; }
  };
  FTV.createLogoLoader = createLogoLoader;
  if (typeof module !== 'undefined' && module.exports) module.exports = createLogoLoader;
})(typeof self !== 'undefined' ? self : this);
