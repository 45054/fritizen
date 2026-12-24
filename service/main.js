// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tizen web service entry of Fritizen (config.xml: <tizen:service> with
// <tizen:content src="service/main.js"/>). Its lifecycle calls are those that
// worked on the TV (docs/samsung-tizen.md §6). Thin on purpose: everything else is in
// lib/service.js, which runs the same way on the PC (cli.js) and in the tests.
//
// The page starts the service with tizen.application.launchAppControl
// (operation http://tizen.org/appcontrol/operation/service) and then talks to
// http://127.0.0.1:8791 (docs/service-interface.md).
//
// On Tizen 6.5 the services of all apps share Samsung's wrt-service process,
// so this file never calls process.exit(); it ends itself with
// tizen.application.getCurrentApplication().exit().
'use strict';

const os = require('os');

let svc = null;
let uncaught = 0;
const early = [];

function stateDir() {
  try { return os.tmpdir(); } catch (e) { return '/tmp'; }
}

function exitApp(reason) {
  svc = null;
  try {
    if (typeof tizen !== 'undefined' && tizen.application) tizen.application.getCurrentApplication().exit();
  } catch (e) {
    early.push('exit failed (' + reason + '): ' + String(e && e.message || e));
  }
}

function start(via) {
  if (svc) { svc.log('lifecycle: ' + via + ' (already running)'); return; }
  let mod;
  try {
    mod = require('./lib/service.js');
    svc = mod.createService({
      listen: [{ host: '127.0.0.1', port: mod.DEFAULT_PORT }],
      find: 'ssdp',
      key: 'claim',
      minTuneGapMs: 2000,
      stateDir: stateDir(),
      idleExitMs: 15 * 60 * 1000,
      onQuit: exitApp
    });
    for (let i = 0; i < early.length; i++) svc.log(early[i]);
    svc.log('lifecycle: ' + via);
    svc.start(function (err) { if (err && svc) svc.log('start: ' + err.message); });
  } catch (e) {
    early.push('start failed: ' + String(e && e.stack || e).slice(0, 600));
    svc = null;
  }
}

function stop(via) {
  if (!svc) return;
  svc.log('lifecycle: ' + via);
  svc.shutdown(via);
}

module.exports.onStart = function () { start('onStart'); };
module.exports.onRequest = function () { start('onRequest'); };
module.exports.onExit = function () { stop('onExit'); };
module.exports.onStop = function () { stop('onStop'); };

// An exception from a socket callback must not end the shared process.
// Registered once per process, however often this file is loaded.
if (typeof process !== 'undefined' && process && typeof process.on === 'function' && !process.__fritizenRelayGuard) {
  process.__fritizenRelayGuard = true;
  process.on('uncaughtException', function (e) {
    uncaught += 1;
    if (svc && uncaught <= 20) svc.log('uncaught exception: ' + String(e && e.stack || e).slice(0, 600));
  });
}
