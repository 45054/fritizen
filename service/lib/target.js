// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tune target check. The page hands the service a channel URL from the box's
// M3U list (rtsp://192.168.178.1:554/?avm=1&freq=…&pids=…). Only URLs on the
// box address in use are accepted, with a closed set of query keys and
// strict value patterns, so the service can neither reach another host nor be
// made to send anything but a SETUP for a channel (the URL goes into an RTSP
// request line: no spaces, CR or LF can get through). The URL is rebuilt
// from the checked parts before it is used.
//
// The box address itself can be set by the page (POST /box). Such an address
// must be an IPv4 literal in a private range, so that the service can never
// be pointed at a host on the internet.
'use strict';

const TABLE_PIDS = [0, 16, 17, 18, 20];
const MAX_URL = 1024;
const MAX_PIDS = 64;

// key -> value pattern. Required keys: the box answers PLAY 408 on a new
// session without msys/mtype/sr (docs/fritzbox.md §2).
const KEYS = {
  avm: /^[0-9]{1,3}$/,
  freq: /^[0-9]{2,4}(\.[0-9]{1,3})?$/,
  bw: /^[0-9]{1,2}$/,
  msys: /^dvbc2?$/,
  mtype: /^(16|32|64|128|256)qam$/,
  sr: /^[0-9]{3,5}$/,
  specinv: /^[01]$/,
  plp: /^[0-9]{1,3}$/,
  pids: /^[0-9]{1,4}(,[0-9]{1,4}){0,63}$/
};
const REQUIRED = ['freq', 'msys', 'mtype', 'sr', 'pids'];

function isIpv4(s) {
  const m = /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/.exec(String(s || ''));
  if (!m) return false;
  for (let i = 1; i <= 4; i++) if (+m[i] > 255 || (m[i].length > 1 && m[i][0] === '0')) return false;
  return true;
}

function fail(detail) { return { ok: false, detail: detail }; }

const PRIVATE_RANGES = '10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16';

// 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 and the link-local 169.254.0.0/16.
// Loopback, 0.0.0.0 and public addresses are not private.
function isPrivateIpv4(s) {
  if (!isIpv4(s)) return false;
  const p = String(s).split('.').map(Number);
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) ||
    (p[0] === 169 && p[1] === 254);
}

// A box address from the caller (POST /box). Returns { ok: true, host } or
// { ok: false, detail }.
function checkBoxAddress(s) {
  if (!isIpv4(s)) {
    return fail('box address ' + JSON.stringify(String(s).slice(0, 60)) + ' is not an IPv4 literal (a.b.c.d without leading zeros; no host name, no IPv6)');
  }
  if (!isPrivateIpv4(s)) return fail('box address ' + s + ' is not in a private range (' + PRIVATE_RANGES + ')');
  return { ok: true, host: s };
}

// box: { host: IPv4 literal, port: 554 }. opts.mode: 'av' (default) or
// 'tables' (the pids are replaced by the table PIDs, for the EPG sweep).
// Returns { ok: true, url, host, port, query, params, pids, mux, mode } or
// { ok: false, detail }.
function parseTarget(url, box, opts) {
  const mode = opts && opts.mode === 'tables' ? 'tables' : 'av';
  if (typeof url !== 'string' || !url) return fail('url missing');
  if (url.length > MAX_URL) return fail('url longer than ' + MAX_URL + ' characters');
  if (!/^[\x21-\x7e]+$/.test(url)) return fail('url contains spaces or control characters');
  const m = /^rtsp:\/\/([^/:?#]+)(?::([0-9]{1,5}))?(\/[^?#]*)?\?([^#]*)$/.exec(url);
  if (!m) return fail('not an rtsp://<box>:<port>/?<query> URL');
  const host = m[1];
  const port = m[2] ? parseInt(m[2], 10) : 554;
  if (!isIpv4(host)) return fail('host ' + host + ' is not an IPv4 literal');
  if (host !== box.host) return fail('host ' + host + ' is not the box (' + box.host + ')');
  if (port !== box.port) return fail('port ' + port + ' is not the box port (' + box.port + ')');
  if ((m[3] || '/') !== '/') return fail('path must be /');
  const params = {};
  const order = [];
  const parts = m[4].split('&');
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    const eq = parts[i].indexOf('=');
    if (eq <= 0) return fail('query part "' + parts[i].slice(0, 40) + '" has no value');
    const k = parts[i].slice(0, eq);
    const v = parts[i].slice(eq + 1);
    if (!Object.prototype.hasOwnProperty.call(KEYS, k)) return fail('query key "' + k.slice(0, 20) + '" not allowed');
    if (Object.prototype.hasOwnProperty.call(params, k)) return fail('query key "' + k + '" twice');
    if (!KEYS[k].test(v)) return fail('bad value for ' + k + ': "' + v.slice(0, 40) + '"');
    params[k] = v;
    order.push(k);
  }
  for (let i = 0; i < REQUIRED.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(params, REQUIRED[i])) return fail('query key ' + REQUIRED[i] + ' missing');
  }
  let pids = params.pids.split(',').map(function (x) { return parseInt(x, 10); });
  for (let i = 0; i < pids.length; i++) if (pids[i] > 8191) return fail('pid ' + pids[i] + ' out of range');
  if (pids.length > MAX_PIDS) return fail('more than ' + MAX_PIDS + ' pids');
  if (mode === 'tables') {
    pids = TABLE_PIDS.slice();
    params.pids = pids.join(',');
  }
  const query = order.map(function (k) { return k + '=' + params[k]; }).join('&');
  const tablesOnly = pids.every(function (p) { return TABLE_PIDS.indexOf(p) >= 0; });
  return {
    ok: true,
    url: 'rtsp://' + host + ':' + port + '/?' + query,
    host: host,
    port: port,
    query: query,
    params: params,
    pids: pids,
    mux: params.freq + '/' + params.msys + '/' + params.mtype + '/' + params.sr,
    mode: tablesOnly ? 'tables' : 'av'
  };
}

module.exports = { parseTarget, isIpv4, isPrivateIpv4, checkBoxAddress, TABLE_PIDS };
