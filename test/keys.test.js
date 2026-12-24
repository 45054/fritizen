// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const keys = require('../js/keys.js');
const { setup } = require('./state.helpers.js');

const ev = (o) => Object.assign({ key: '', keyCode: 0, repeat: false, ctrlKey: false, altKey: false, metaKey: false, target: { tagName: 'BODY' }, prevented: false, preventDefault() { this.prevented = true; } }, o);

test('keyboard map as in the mockup', () => {
  const map = {
    ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'ok', Escape: 'back', Backspace: 'back',
    PageUp: 'chup', PageDown: 'chdown', '+': 'chup', '-': 'chdown', i: 'info', I: 'info', e: 'guide', E: 'guide', l: 'list', L: 'list',
    r: 'red', R: 'red', g: 'green', G: 'green', y: 'yellow', Y: 'yellow', b: 'blue', B: 'blue', p: 'prech', P: 'prech'
  };
  Object.keys(map).forEach((k) => assert.strictEqual(keys.fromEvent(ev({ key: k })), map[k], k));
  for (let d = 0; d <= 9; d++) assert.strictEqual(keys.fromEvent(ev({ key: String(d) })), 'd' + d);
  assert.strictEqual(keys.fromEvent(ev({ key: 'x' })), null);
  assert.strictEqual(keys.fromEvent(ev({ key: 'Tab', keyCode: 9 })), null);
});

test('modifier combinations are not taken over', () => {
  assert.strictEqual(keys.fromEvent(ev({ key: 'r', ctrlKey: true })), null);
  assert.strictEqual(keys.fromEvent(ev({ key: 'ArrowLeft', altKey: true })), null);
  assert.strictEqual(keys.fromEvent(ev({ key: 'l', metaKey: true })), null);
});

test('Tizen remote key codes', () => {
  const codes = {
    37: 'left', 38: 'up', 39: 'right', 40: 'down', 13: 'ok', 10009: 'back', 427: 'chup', 428: 'chdown',
    403: 'red', 404: 'green', 405: 'yellow', 406: 'blue', 457: 'info', 458: 'guide', 10073: 'list', 10190: 'prech',
    10195: 'green', 10221: 'yellow', 10182: 'exit'
  };
  Object.keys(codes).forEach((c) => assert.strictEqual(keys.fromEvent(ev({ key: 'Unidentified', keyCode: Number(c) })), codes[c], c));
  for (let d = 0; d <= 9; d++) assert.strictEqual(keys.fromEvent(ev({ key: 'Unidentified', keyCode: 48 + d })), 'd' + d);
  assert.strictEqual(keys.fromEvent(ev({ keyCode: 447 })), null);   // VolumeUp stays with the system
});

test('TIZEN_KEYS lists the keys to register, without arrows, Enter and Back', () => {
  ['ChannelUp', 'ChannelDown', 'ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue', 'Info', 'Guide', 'ChannelList',
    'PreviousChannel', 'MTS', 'Caption', 'Exit', '0', '9'].forEach((k) => assert.ok(keys.TIZEN_KEYS.includes(k), k));
  ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'XF86Back', 'Back'].forEach((k) => assert.ok(!keys.TIZEN_KEYS.includes(k), k));
  assert.strictEqual(new Set(keys.TIZEN_KEYS).size, keys.TIZEN_KEYS.length);
});

class FakeTarget {
  constructor() { this.l = {}; }
  addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }
  removeEventListener(t, f) { this.l[t] = (this.l[t] || []).filter((x) => x !== f); }
  fire(t, e) { (this.l[t] || []).slice().forEach((f) => f(e)); return e; }
  count() { return Object.keys(this.l).reduce((n, k) => n + this.l[k].length, 0); }
}

function rig(opts) {
  const t = setup(opts);
  const target = new FakeTarget();
  const detach = keys.attach(target, t.store);
  const down = (e) => target.fire('keydown', ev(e));
  const up = (e) => target.fire('keyup', ev(e));
  t.settle();
  t.engine.clear();
  return Object.assign(t, { target, detach, down, up });
}

test('attach: keydown presses and prevents default, unknown keys pass', () => {
  const r = rig();
  const e = r.down({ key: 'ArrowRight' });
  assert.strictEqual(e.prevented, true);
  assert.strictEqual(r.s().osd, true);
  assert.strictEqual(r.down({ key: 'x' }).prevented, false);
  assert.strictEqual(r.down({ key: 'Enter', target: { tagName: 'BUTTON' } }).prevented, false);
  assert.strictEqual(r.s().overlay, null);
  r.down({ key: 'Enter' });
  assert.strictEqual(r.s().overlay, 'list');
});

test('attach: Tizen codes work; Exit opens the exit dialog', () => {
  const r = rig({ exitApp: true });
  r.down({ key: 'Unidentified', keyCode: 427 });
  assert.strictEqual(r.s().tuned, 'h2');
  r.down({ key: 'Unidentified', keyCode: 10182 });
  assert.strictEqual(r.s().overlay, 'exit');
  assert.strictEqual(r.calls.exit, 0);
  r.down({ key: 'Unidentified', keyCode: 39 });
  r.down({ key: 'Unidentified', keyCode: 13 });
  assert.strictEqual(r.calls.exit, 1);
});

test('attach: held channel key browses and tunes on key release', () => {
  const r = rig();
  r.down({ key: 'PageUp' });
  r.down({ key: 'PageUp', repeat: true });
  r.down({ key: 'PageUp', repeat: true });
  r.down({ key: 'PageUp', repeat: true });
  assert.strictEqual(r.s().cur, 'h5');
  assert.deepStrictEqual(r.tunes(), ['h2']);
  r.up({ key: 'PageUp' });
  assert.deepStrictEqual(r.tunes(), ['h2', 'h5']);
});

test('attach: held arrow zaps in full screen only when arrow zapping is on', () => {
  const r = rig();
  r.down({ key: 'ArrowUp' });
  r.down({ key: 'ArrowUp', repeat: true });
  assert.strictEqual(r.s().cur, 'h3');
  r.up({ key: 'ArrowUp' });
  assert.deepStrictEqual(r.tunes(), ['h2', 'h3']);
  const q = rig({ deps: { settings: { arrowZap: false } } });
  q.down({ key: 'ArrowUp' });
  q.down({ key: 'ArrowUp', repeat: true });
  assert.strictEqual(q.s().browse, 'h2');       // repeat ignored when browsing
});

test('attach: other repeats are ignored in full screen', () => {
  const r = rig();
  r.down({ key: 'l' });
  r.press('back');
  r.down({ key: 'ArrowRight', repeat: true });
  r.down({ key: 'l', repeat: true });
  r.down({ key: '5', repeat: true });
  assert.strictEqual(r.s().overlay, null);
  assert.strictEqual(r.s().digits, '');
});

test('attach: up/down/CH repeat moves the focus inside overlays', () => {
  const r = rig();
  r.down({ key: 'l' });
  r.down({ key: 'ArrowDown', repeat: true });
  r.down({ key: 'ArrowDown', repeat: true });
  assert.strictEqual(r.s().listCur, 2);
  r.down({ key: 'PageDown', repeat: true });
  assert.strictEqual(r.s().listCur, 13);
  r.down({ key: 'ArrowRight', repeat: true });  // tab switch is not repeated
  assert.strictEqual(r.s().listTab, 'all');
  r.down({ key: 'Enter', repeat: true });
  assert.strictEqual(r.s().overlay, 'list');
});

test('attach: detach removes the listeners', () => {
  const r = rig();
  assert.strictEqual(r.target.count(), 2);
  r.detach();
  assert.strictEqual(r.target.count(), 0);
});
