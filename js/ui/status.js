// SPDX-License-Identifier: GPL-3.0-or-later
// Fritizen renderer "status" (work package U4a): sweep banner (#ov-sweep), error box
// (#ov-error), exit dialog (#ov-exit), reset dialog (#ov-reset) and toast (#ov-toast). Contract: js/main.js
// (FTV.ui.register), docs/ui-dom.md, docs/ui-store.md. Visibility rules as in the mockup's
// renderVals(): banner while a sweep runs and the guide is not open (the guide shows the
// progress itself); error box and exit dialog only without another overlay (exit: as the
// overlay itself); toast whenever its text is set.
(function (root) {
  'use strict';
  var FTV = root.FTV = root.FTV || {};

  // A step of the sweep: the tune and 11 s of reading. On the TV a step took 11.1 s (17 in
  // 190 s, docs/programme-data.md): the tune is answered within 0.3 s, and the gap to the
  // tune before has passed by then.
  var STEP_S = 11;
  var SWEEP_TAIL = ' · Zurück: abbrechen';
  // "noch etwa 3 Minuten", "noch etwa 40 Sekunden"
  function remaining(steps) {
    var s = Math.max(1, steps) * STEP_S;
    if (s >= 90) return 'Noch etwa ' + Math.round(s / 60) + ' Minuten';
    return 'Noch etwa ' + Math.max(10, Math.round(s / 10) * 10) + ' Sekunden';
  }
  // the buttons of the error box (state.error.buttons); the settings alone or beside others
  var LABEL = { retry: 'Neu versuchen', settings: 'Einstellungen', exit: 'App beenden' };
  var LABEL_ALONE = { settings: 'Einstellungen öffnen' };

  function differs(s, p, keys) {
    if (!p) return true;
    for (var i = 0; i < keys.length; i++) if (s[keys[i]] !== p[keys[i]]) return true;
    return false;
  }

  FTV.ui.register('status', function (ctx) {
    var ui = FTV.ui;
    var sweep = ctx.byId('ov-sweep');
    var swTitle = ctx.byId('sw-title'), swDetail = ctx.byId('sw-detail'), swFill = ctx.byId('sw-fill');
    var error = ctx.byId('ov-error');
    var errTitle = ctx.byId('err-title'), errText = ctx.byId('err-text'), errHint = ctx.byId('err-hint');
    var errDetail = ctx.byId('err-detail'), errSecs = ctx.byId('err-secs');
    var errBtns = [ctx.byId('err-btn0'), ctx.byId('err-btn1'), ctx.byId('err-btn2')];
    // the first button holds its label beside the seconds
    var errLabels = [ctx.byId('err-label0'), errBtns[1], errBtns[2]];
    var exit = ctx.byId('ov-exit');
    var btn0 = ctx.byId('exit-btn0'), btn1 = ctx.byId('exit-btn1');
    var reset = ctx.byId('ov-reset'), resetTitle = ctx.byId('reset-title'), resetText = ctx.byId('reset-text');
    var resetBtns = [ctx.byId('reset-btn0'), ctx.byId('reset-btn1')];
    var toast = ctx.byId('ov-toast'), toastText = ctx.byId('toast-text');

    function renderSweep(s) {
      var sw = s.sweep;
      var on = !!sw && sw.total > 0 && s.overlay !== 'epg' && !s.exited;
      if (on) {
        ui.setText(swTitle, 'Programmdaten werden geladen · Frequenz ' + (sw.index + 1) + ' von ' + sw.total);
        ui.setText(swDetail, remaining(sw.total - sw.index) + SWEEP_TAIL);
        ui.setTransform(swFill, 'scaleX(' + Math.min(1, Math.max(0, sw.index / sw.total)).toFixed(3) + ')');
      }
      ui.show(sweep, on);
    }

    function renderError(s) {
      var e = s.error;
      var on = !!e && !s.overlay && !s.exited;
      if (on) {
        ui.setText(errTitle, e.title);
        ui.setText(errText, e.text);
        // what OK does are buttons; the other keys stay a quiet line (one button says it all)
        var n = e.buttons.length;
        for (var i = 0; i < errBtns.length; i++) {
          var b = e.buttons[i];
          ui.setText(errLabels[i], b ? (n === 1 && LABEL_ALONE[b]) || LABEL[b] : '');
          ui.setClass(errBtns[i], 'is-sel', i === s.errSel);
        }
        ui.setClass(error, 'has-action', n > 0);
        ui.setText(errHint, n === 1 ? '' : e.hint);
        // the engine's technical text, only for whoever switched "Technische Infos" on
        var detail = s.set.diag ? e.detail : '';
        ui.setText(errDetail, detail);
        ui.setClass(error, 'has-detail', !!detail);
      }
      ui.show(error, on);
    }

    // The countdown: only its number is written, once a second.
    function renderRetry(s) {
      if (s.error && !s.overlay && !s.exited) ui.setText(errSecs, s.retryIn > 0 ? s.retryIn + ' s' : '');
    }

    function renderExit(s) {
      var on = s.overlay === 'exit' && !s.exited;
      if (on) {
        ui.setClass(btn0, 'is-sel', s.exitSel === 0);
        ui.setClass(btn1, 'is-sel', s.exitSel === 1);
      }
      ui.show(exit, on);
    }

    // The reset: the question and, in the same place, what becomes of it.
    function renderReset(s) {
      var on = s.overlay === 'reset' && !s.exited;
      if (on) {
        var v = FTV.selectors.resetView(s);
        ui.setText(resetTitle, v.title);
        ui.setText(resetText, v.text);
        for (var i = 0; i < resetBtns.length; i++) {
          ui.setText(resetBtns[i], v.buttons[i] || '');
          ui.setClass(resetBtns[i], 'is-sel', i === v.sel);
        }
        ui.setClass(reset, 'has-action', v.buttons.length > 0);
      }
      ui.show(reset, on);
    }

    function renderToast(s) {
      var on = !!s.toast && !s.exited;
      if (on) ui.setText(toastText, s.toast);
      ui.show(toast, on);
    }

    return function render(s, p) {
      if (differs(s, p, ['sweep', 'overlay', 'exited'])) renderSweep(s);
      if (differs(s, p, ['error', 'errSel', 'overlay', 'exited', 'set'])) renderError(s);
      if (differs(s, p, ['retryIn', 'error', 'overlay', 'exited'])) renderRetry(s);
      if (differs(s, p, ['overlay', 'exitSel', 'exited'])) renderExit(s);
      if (differs(s, p, ['overlay', 'resetSel', 'reset', 'exited'])) renderReset(s);
      if (differs(s, p, ['toast', 'exited'])) renderToast(s);
    };
  });
})(typeof self !== 'undefined' ? self : this);
