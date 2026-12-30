#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# usage: tools/tv-e3.sh [round-a] [round-b] [gap] [round-c] [zap] [readalong] [app]  (default: all seven)
#   environment: E3_OUT (default: build/tv/e3 of this checkout), E3_REPORT (receiver base URL;
#                else REPORT_BASE from the environment or tools/local.env, see tools/env.sh),
#                E3_LATM (round B's svcTune.latm for Bayern 1: pass, adts or adts2; default pass)
# Builds the TV packages of work package E3 into E3_OUT, with the run sheet (dev/e3/RUN.md
# with the build filled in), the receiver (tools/recv-run.py as recv.py) and BUILD.txt:
#   round-a  fritizen-e3-a.wgt    round A: radio sound (svcTune.latm), wedotv, QVC HD with 1 s and
#            2 s buffer, Lilo.TV, rated by the user with ▲ ▼ OK (dev/e3/tv-run.js)
#   round-b  fritizen-e3-b.wgt    round B, unattended: radio to TV with retryPrepare 0/1, the buffer
#            on QVC HD, the psi variants, CPU per thread (dev/e3/round-b.js); the service entry is
#            the service probe (dev/e3/service-probe.js as service/probe.js, it loads service/main.js)
#   gap      fritizen-e3-gap.wgt  channel changes 2 s apart, unattended, with the stop rule
#            (dev/e3/gap.js)
#   round-c  fritizen-e3-c.wgt    round C, unattended: hide and return, the service quits and comes
#            back, keep-alive 10 min, Das Erste HD 30 min with load and memory, text pass/drop
#            (dev/e3/round-c.js); service entry: the service probe, as round B
#   zap      fritizen-e3-zap.wgt  100 channel changes across multiplexes, 4.5 s apart, unattended,
#            with the stop rule (dev/e3/zap.js); service entry: the service probe
#   readalong  fritizen-e3-readalong.wgt  for "Mitlesen" (dev/mock/readalong.html): the TV picture
#            smaller, rated by the viewer, and how long before their picture subtitles arrive
#            (dev/e3/readalong.js)
#   app      fritizen-app.wgt     the app as the user gets it (`make wgt`) with the build stamp in
#            the technical page's App row (window.FTV_BUILD)
# All: the normal package (`make wgt`, same application id Fritizen01.Fritizen and name
# "Fritizen", relay service included); the test packages replace index.html by their page
# (dev/e3/round-a.html, round-b.html, gap.html, round-c.html, zap.html, readalong.html) and add its scripts and
# style sheet. Installing
# one replaces the other.
set -eu
here=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$here"
out=${E3_OUT:-build/tv/e3}
case "$out" in /*) ;; *) out="$here/$out" ;; esac
# shellcheck source=tools/env.sh
. tools/env.sh
if [ -z "${E3_REPORT:-}" ]; then need_env REPORT_BASE tv-e3.sh; fi
report=${E3_REPORT:-$REPORT_BASE}
latm=${E3_LATM:-pass}
case $latm in pass|adts|adts2) ;; *) echo "tv-e3.sh: E3_LATM must be pass, adts or adts2" >&2; exit 2 ;; esac
targets=("$@")
[ ${#targets[@]} -gt 0 ] || targets=(round-a round-b gap round-c zap readalong app)

commit=$(git rev-parse --short HEAD)
git diff --quiet HEAD -- js css index.html config.xml service dev/e3 2>/dev/null || commit="$commit+changes"
built=$(date -u +%Y-%m-%dT%H:%M:%SZ)
mkdir -p "$out"
make -s wgt >/dev/null

build() {
  local kind=$1 dest=$2
  local tmp
  tmp=$(mktemp -d /tmp/fritizen-e3.XXXXXX)
  unzip -q build/fritizen.wgt -d "$tmp"
  case $kind in
    round-a)
      mkdir -p "$tmp/dev/e3"
      cp dev/e3/tv-run.js dev/e3/round-a.css "$tmp/dev/e3/"
      cp dev/e3/round-a.html "$tmp/index.html" ;;
    round-b)
      mkdir -p "$tmp/dev/e3"
      cp dev/e3/common.js dev/e3/round-b.js dev/e3/unattended.css "$tmp/dev/e3/"
      cp dev/e3/round-b.html "$tmp/index.html"
      cp dev/e3/service-probe.js "$tmp/service/probe.js" ;;
    gap)
      mkdir -p "$tmp/dev/e3"
      cp dev/e3/common.js dev/e3/gap.js dev/e3/unattended.css "$tmp/dev/e3/"
      cp dev/e3/gap.html "$tmp/index.html" ;;
    readalong)
      mkdir -p "$tmp/dev/e3"
      cp dev/e3/common.js dev/e3/readalong.js dev/e3/readalong.css dev/e3/unattended.css "$tmp/dev/e3/"
      cp dev/e3/readalong.html "$tmp/index.html" ;;
    round-c|zap)
      local page=$kind
      mkdir -p "$tmp/dev/e3"
      cp dev/e3/common.js "dev/e3/$page.js" dev/e3/unattended.css "$tmp/dev/e3/"
      cp "dev/e3/$page.html" "$tmp/index.html"
      cp dev/e3/service-probe.js "$tmp/service/probe.js" ;;
  esac
  python3 -I - "$tmp" "$kind" "$report" "$commit" "$built" "$latm" <<'PY'
import json, sys
tmp, kind, report, commit, built, latm = sys.argv[1:7]
path = tmp + '/index.html'
html = open(path, encoding='utf-8').read()
stamp = 'window.FTV_BUILD=' + json.dumps({'commit': commit, 'builtAt': built}) + ';'
cfg = {'report': report}
if kind == 'round-b':
    cfg.update({'latm': latm, 'probe': 'http://127.0.0.1:8799', 'appId': 'Fritizen01.Fritizen'})
if kind in ('round-c', 'zap'):
    cfg.update({'probe': 'http://127.0.0.1:8799', 'appId': 'Fritizen01.Fritizen'})
if kind == 'app':
    # the app as it is released, policy included: the build stamp is a file, not a script in the page
    import os
    marker = '<meta charset="utf-8">'
    os.makedirs(tmp + '/dev', exist_ok=True)
    open(tmp + '/dev/build.js', 'w', encoding='utf-8').write(stamp + '\n')
    inject = marker + '\n<script src="dev/build.js"></script>'
else:
    marker = '<!--FTV_E3_CONFIG-->'
    inject = '<script>' + stamp + 'window.FTV_E3=' + json.dumps(cfg) + ';</script>'
if html.count(marker) != 1:
    sys.exit('tv-e3.sh: marker %s not found exactly once in index.html' % marker)
open(path, 'w', encoding='utf-8').write(html.replace(marker, inject))
if kind in ('round-b', 'round-c', 'zap'):
    # the service entry: the service probe, which loads service/main.js unchanged
    c = tmp + '/config.xml'
    xml = open(c, encoding='utf-8').read()
    old, new = '<tizen:content src="service/main.js"/>', '<tizen:content src="service/probe.js"/>'
    if xml.count(old) != 1:
        sys.exit('tv-e3.sh: %s not found exactly once in config.xml' % old)
    open(c, 'w', encoding='utf-8').write(xml.replace(old, new))
PY
  rm -f "$dest"
  (cd "$tmp" && zip -q -X -D -r "$dest" .)
  rm -rf "$tmp"
  echo "$dest"
}

for t in "${targets[@]}"; do
  case $t in
    round-a) build round-a "$out/fritizen-e3-a.wgt" ;;
    round-b) build round-b "$out/fritizen-e3-b.wgt" ;;
    gap) build gap "$out/fritizen-e3-gap.wgt" ;;
    round-c) build round-c "$out/fritizen-e3-c.wgt" ;;
    zap) build zap "$out/fritizen-e3-zap.wgt" ;;
    readalong) build readalong "$out/fritizen-e3-readalong.wgt" ;;
    app) build app "$out/fritizen-app.wgt" ;;
    *) echo "tv-e3.sh: unknown target $t (round-a, round-b, gap, round-c, zap, readalong, app)" >&2; exit 2 ;;
  esac
done
cp tools/recv-run.py "$out/recv.py"
cp dev/e3/summary.js "$out/summary.js"
cp dev/e3/summary-u.js "$out/summary-u.js"
sha() { [ -f "$1" ] && sha256sum "$1" | cut -d' ' -f1 || echo '(not built)'; }
sha_a=$(sha "$out/fritizen-e3-a.wgt")
sha_b=$(sha "$out/fritizen-e3-b.wgt")
sha_gap=$(sha "$out/fritizen-e3-gap.wgt")
sha_c=$(sha "$out/fritizen-e3-c.wgt")
sha_zap=$(sha "$out/fritizen-e3-zap.wgt")
sha_readalong=$(sha "$out/fritizen-e3-readalong.wgt")
sha_app=$(sha "$out/fritizen-app.wgt")
{
  echo "commit $commit"
  echo "built $built"
  echo "report $report"
  echo "round B latm $latm"
  echo "fritizen-e3-a.wgt $sha_a"
  echo "fritizen-e3-b.wgt $sha_b"
  echo "fritizen-e3-gap.wgt $sha_gap"
  echo "fritizen-e3-c.wgt $sha_c"
  echo "fritizen-e3-zap.wgt $sha_zap"
  echo "fritizen-e3-readalong.wgt $sha_readalong"
  echo "fritizen-app.wgt $sha_app"
} > "$out/BUILD.txt"
python3 -I - dev/e3/RUN.md "$out/RUN.md" "$out" "$here" "$commit" "$built" "$sha_a" "$sha_app" "$report" "$sha_b" "$sha_gap" "$latm" "$sha_c" "$sha_zap" <<'PY'
import sys
src, dst, out, root, commit, built, sha_a, sha_app, report, sha_b, sha_gap, latm, sha_c, sha_zap = sys.argv[1:15]
t = open(src, encoding='utf-8').read()
for k, v in (('@OUT@', out), ('@ROOT@', root), ('@COMMIT@', commit), ('@BUILT@', built), ('@SHA_A@', sha_a), ('@SHA_APP@', sha_app), ('@REPORT@', report),
             ('@SHA_B@', sha_b), ('@SHA_GAP@', sha_gap), ('@LATM@', latm), ('@SHA_C@', sha_c), ('@SHA_ZAP@', sha_zap)):
    t = t.replace(k, v)
open(dst, 'w', encoding='utf-8').write(t)
PY
echo "$out/RUN.md (build $commit, $built)"
