#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# usage: tools/wgt-probe.sh [report-url]
#   environment: PROBE_REPORT_URL (same as the argument; else REPORT_BASE/report, with
#                REPORT_BASE from the environment or tools/local.env, see tools/env.sh),
#                PROBE_LIMIT_MS (default 240000),
#                PROBE_LABEL (shown on screen and in the report, e.g. "before"),
#                PROBE_FROM (git revision: take the app files from that commit instead of the
#                            working tree; the probe itself, js/core.js and wasm/ always come
#                            from the working tree), PROBE_OUT (default build/fritizen-probe.wgt)
# Builds a probe package: the normal package (`make wgt`, or the files of PROBE_FROM) plus
# dev/tv-probe.js and js/core.js, injected into a copy of index.html together with one line of
# configuration, and a one-line mark after every <script src> (start-up timeline). Same
# application id as the normal package, so installing one replaces the other.
# Needs wasm/channel_core.wasm (`make core`). The normal package stays free of test code.
# The report goes to the receiver of tools/recv-report.py on the dev PC.
set -eu
here=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$here"
url=${1:-${PROBE_REPORT_URL:-}}
if [ -z "$url" ]; then
  # shellcheck source=tools/env.sh
  . tools/env.sh
  need_env REPORT_BASE wgt-probe.sh
  url=${REPORT_BASE%/}/report
fi
limit=${PROBE_LIMIT_MS:-240000}
label=${PROBE_LABEL:-}
from=${PROBE_FROM:-}
out=${PROBE_OUT:-build/fritizen-probe.wgt}
case "$out" in /*) ;; *) out="$here/$out" ;; esac

[ -s wasm/channel_core.wasm ] || { echo "wgt-probe.sh: wasm/channel_core.wasm missing - run 'make core' first" >&2; exit 1; }
[ -f dev/tv-probe.js ] || { echo "wgt-probe.sh: dev/tv-probe.js missing" >&2; exit 1; }
tmp=$(mktemp -d /tmp/fritizen-probe.XXXXXX)
trap 'rm -rf "$tmp"' EXIT

if [ -n "$from" ]; then
  git rev-parse --verify -q "$from^{commit}" >/dev/null || { echo "wgt-probe.sh: unknown revision $from" >&2; exit 1; }
  git archive "$from" config.xml index.html icon.png css js fonts | tar -x -C "$tmp"
  find "$tmp" -name .gitkeep -delete
  mkdir -p "$tmp/wasm"
  cp wasm/channel_core.wasm "$tmp/wasm/"
  cp js/core.js "$tmp/js/core.js"
else
  make -s wgt >/dev/null
  unzip -q build/fritizen.wgt -d "$tmp"
fi
mkdir -p "$tmp/dev"
cp dev/tv-probe.js "$tmp/dev/tv-probe.js"

# probe first thing in <head>, so that errors of every later script are seen; a mark after
# every app script
python3 -I - "$tmp/index.html" "$url" "$limit" "$label" <<'PY'
import json, re, sys
path, url, limit, label = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
html = open(path, encoding='utf-8').read()
html = re.sub(r'<meta http-equiv="Content-Security-Policy"[^>]*>\n', '', html)   # this page gets scripts written into it
marker = '<meta charset="utf-8">'
if html.count(marker) != 1:
    sys.exit('wgt-probe.sh: marker %s not found exactly once in index.html' % marker)
def mark(m):
    name = json.dumps(m.group(1))
    return m.group(0) + '<script>window.FTV_PROBE_MARK&&FTV_PROBE_MARK(' + name + ')</script>'
html, n = re.subn(r'<script src="([^"]+)"></script>', mark, html)
if n < 5:
    sys.exit('wgt-probe.sh: only %d script tags found in index.html' % n)
cfg = 'window.FTV_PROBE=' + json.dumps({'report': url, 'limitMs': limit, 'label': label}) + ';'
inject = (marker + '\n<script>' + cfg + '</script>\n'
          '<script src="js/core.js"></script>\n<script src="dev/tv-probe.js"></script>')
open(path, 'w', encoding='utf-8').write(html.replace(marker, inject))
PY
grep -q 'dev/tv-probe.js' "$tmp/index.html" || { echo "wgt-probe.sh: injection failed" >&2; exit 1; }

mkdir -p "$(dirname "$out")"
rm -f "$out"
(cd "$tmp" && zip -q -X -D -r "$out" config.xml index.html icon.png css js fonts wasm dev)
echo "${out#$here/} (report to $url${label:+, label $label}${from:+, app from $from})"
