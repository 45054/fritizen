// SPDX-License-Identifier: GPL-3.0-or-later
// Desktop check of the U9 key test (never packaged for the TV): a fake tizen.tvinputdevice
// with the key list the TV reported (spike/results/tv-platform-report.json) and a scripted key
// sequence. `tools/u9-tv.sh keytest --demo <dir>` loads it before keytest.js.
//   index.html?demo=<intro|p1|p2|done>&report=<url>
// intro: nothing pressed; p1: start and a few keys short and held; p2: part 1 ended with the
// combination, a few pad keys; done: both parts ended, report sent.
(function () {
  'use strict';
  var q = new URLSearchParams(location.search);
  var stage = q.get('demo') || 'intro';
  var SUPPORTED = '0=48 1=49 2=50 3=51 4=52 5=53 6=54 7=55 8=56 9=57 VolumeUp=447 VolumeDown=448 VolumeMute=449 ' +
    'ChannelUp=427 ChannelDown=428 ColorF0Red=403 ColorF1Green=404 ColorF2Yellow=405 ColorF3Blue=406 Menu=10133 ' +
    'Tools=10135 Info=457 Exit=10182 Search=10225 Guide=458 MediaRewind=412 MediaPause=19 MediaFastForward=417 ' +
    'MediaRecord=416 MediaPlay=415 MediaStop=413 MediaPlayPause=10252 MediaTrackPrevious=10232 MediaTrackNext=10233 ' +
    'Source=10072 PictureSize=10140 PreviousChannel=10190 ChannelList=10073 E-Manual=10146 MTS=10195 3D=10199 ' +
    'Soccer=10228 Caption=10221 Teletext=10200 Extra=10253 Minus=189';
  var list = SUPPORTED.split(' ').map(function (s) { var p = s.split('='); return { name: p[0], code: parseInt(p[1], 10) }; });
  window.tizen = {
    tvinputdevice: {
      getSupportedKeys: function () { return list; },
      registerKey: function (name) { if (name === 'Soccer') { var e = new Error('demo failure'); e.name = 'InvalidValuesError'; throw e; } },
      unregisterKey: function () {}
    },
    application: { getCurrentApplication: function () { return { exit: function () { document.title = 'exit'; } }; } }
  };
  window.FTV_KEYTEST = { report: q.get('report') || 'http://127.0.0.1:8766', build: 'Desktop-Demo' };
  try { localStorage.removeItem('ftv.u9.keytest'); } catch (e) { /* none */ }

  var t = 300, steps = [];
  function at(ms, fn) { t += ms; steps.push([t, fn]); }
  function ev(type, code, repeat) {
    document.dispatchEvent(new KeyboardEvent(type, { key: 'Unidentified', keyCode: code, which: code, repeat: !!repeat, bubbles: true, cancelable: true }));
  }
  function tap(code) { at(250, function () { ev('keydown', code); }); at(120, function () { ev('keyup', code); }); }
  function hold(code, ms) {
    at(250, function () { ev('keydown', code); });
    at(500, function () { ev('keydown', code, true); });
    for (var k = 500; k < ms; k += 100) at(100, function () { ev('keydown', code, true); });
    at(40, function () { ev('keyup', code); });
  }
  function combo() { [37, 39, 37, 39].forEach(tap); }

  if (stage !== 'intro') {
    tap(13);                               // start
    [38, 40, 37, 39, 13, 10009, 427, 428, 10252].forEach(tap);
    hold(38, 1800); hold(13, 2000); hold(427, 1600);
    at(250, function () { ev('keydown', 10009); });   // held Back: Exit arrives, no keyup for Back
    at(900, function () { ev('keydown', 10182); });
    at(80, function () { ev('keyup', 10182); });
  }
  if (stage === 'p2' || stage === 'done') {
    at(6500, function () {});
    combo();
    [49, 50, 51, 403, 404, 405, 406, 189, 10200].forEach(tap);
    at(250, function () { ev('keyup', 10073); });      // a keyup without keydown
  }
  if (stage === 'done') { at(300, function () {}); combo(); }

  window.addEventListener('load', function () {
    steps.forEach(function (s) { setTimeout(s[1], s[0]); });
    setTimeout(function () { document.title = 'demo:done'; }, t + 2500);
  });
})();
