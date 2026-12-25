// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderer helpers shared by all js/ui/*.js files. Loaded after main.js.
// Every helper writes to the DOM only when the value changes, so an unchanged state causes
// no mutation (docs/ui-dom.md, rule D5).
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};
  var ui = FTV.ui = FTV.ui || {};

  // Text without HTML parsing. When the element already holds exactly one Text node, its data
  // is changed in place: replacing the node (what `textContent =` does) makes Blink remove and
  // re-create the layout object and recalculate the style of the new node, which costs about
  // as much again as the layout of the changed line (found in the U7 performance pass). An empty string
  // removes the node, so `:empty` rules keep working.
  ui.setText = function (el, text) {
    text = text === null || text === undefined ? '' : String(text);
    if (el.__ftvText === text) return;
    el.__ftvText = text;
    var node = el.firstChild;
    if (text !== '' && node && node.nodeType === 3 && node === el.lastChild) node.data = text;
    else el.textContent = text;
  };

  ui.setClass = function (el, cls, on) {
    on = !!on;
    var key = '__ftvC_' + cls;
    if (el[key] !== on) { el[key] = on; el.classList.toggle(cls, on); }
  };

  // Overlay visibility: the single class `is-on` on the #ov-… root.
  ui.show = function (el, on) { ui.setClass(el, 'is-on', on); };

  ui.setTransform = function (el, value) {
    if (el.__ftvTf !== value) { el.__ftvTf = value; el.style.transform = value; }
  };

  ui.setVar = function (el, name, value) {
    var key = '__ftvV_' + name;
    if (el[key] !== value) { el[key] = value; el.style.setProperty(name, value); }
  };

  // Badge colour of a channel: stable hash of the name to a hue, dark enough for white
  // text. "Das Erste HD" and "Das Erste" get the same colour.
  ui.badgeColor = function (name) {
    var s = String(name || '').toLowerCase().replace(/\s+(u?hd)$/, '').replace(/\s+/g, ' ').trim();
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return 'hsl(' + (h % 360) + ', 48%, 32%)';
  };

  ui.setBadge = function (el, channel) {
    ui.setVar(el, '--badge', channel ? ui.badgeColor(channel.name) : '');
  };

  // The logo loader of the page (js/logos.js), set by js/main.js; null: tiles show short names.
  ui.logos = null;

  // Whether a tile of the lists' size (`badge-sm`) takes the logo's small picture, which has
  // the tile's size and is drawn without scaling. false: the large one everywhere (the
  // measurement dev/q1).
  ui.logoSmall = true;

  // Where the logo of a channel may be, from the source that the setting "Senderlogos" names
  // (js/state.js: 0 = none, 1 = the box maker's server, 2 = the picons collection): candidate
  // URLs, best first, the first one also the logo's key in `state.logos`. Or null.
  ui.logoUrls = function (state, channel) {
    if (!channel || !state.set.logos) return null;
    var urls = state.set.logos === 2 ? (FTV.picons ? FTV.picons.candidates(channel.name) : null) : channel.logo;
    return urls && urls.length ? urls : null;
  };

  // The tile of a channel: its logo when the setting is on and the logo is loaded (`has-logo`,
  // on a light tile with `is-plate`), else the short name on the channel's colour. A tile that
  // has no logo yet asks the loader for it; the logo arrives as a change of `state.logos`.
  // `small`: the tile has the lists' size (`badge-sm` in the markup).
  ui.setTile = function (el, state, channel, small) {
    var urls = ui.logoUrls(state, channel);
    var entry = urls ? state.logos[urls[0]] : null;
    // Also for a logo that failed to load: the loader knows when another try is due.
    if (urls && !(entry && entry.u) && ui.logos) ui.logos.want(urls);
    var has = !!(entry && entry.u);
    ui.setClass(el, 'has-logo', has);
    ui.setClass(el, 'is-plate', has && !!entry.p);
    ui.setVar(el, '--logo', has ? 'url("' + (small && ui.logoSmall && entry.s ? entry.s : entry.u) + '")' : '');
    ui.setText(el, channel && !has ? channel.short : '');
    ui.setBadge(el, channel);
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = ui;
})(typeof self !== 'undefined' ? self : this);
