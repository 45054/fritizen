#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# usage: spike/build-probe.sh probe|probe2 [out.wgt]
# Packages one of the TV platform probes (spike/probe: platform report; spike/probe2: WASM
# Player config validation) with the report URL filled in: REPORT_BASE/report, REPORT_BASE
# from the environment or tools/local.env (tools/env.sh). Default output: build/<name>.wgt.
# Both probes have the application id FritizenP1.FritizenProbe (not Fritizen's). Run:
#   tools/report.sh /tmp/report.json 150 &     # waits for one report on port 8765
#   tools/tv.sh install build/probe.wgt --launch
#   tools/tv.sh uninstall FritizenP1.FritizenProbe   # afterwards
set -eu
here=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$here"
name=${1:-}
case "$name" in probe|probe2) ;; *) sed -n '3,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2; exit 2 ;; esac
out=${2:-build/$name.wgt}
case "$out" in /*) ;; *) out="$here/$out" ;; esac
# shellcheck source=tools/env.sh
. tools/env.sh
need_env REPORT_BASE build-probe.sh
url=${REPORT_BASE%/}/report

tmp=$(mktemp -d /tmp/fritizen-probe.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
cp "spike/$name/config.xml" "spike/$name/index.html" "spike/$name/icon.png" "$tmp/"
python3 -I - "$tmp/index.html" "$url" <<'PY'
import sys
path, url = sys.argv[1:3]
html = open(path, encoding='utf-8').read()
if html.count('@REPORT_URL@') != 1:
    sys.exit('build-probe.sh: @REPORT_URL@ not found exactly once in index.html')
open(path, 'w', encoding='utf-8').write(html.replace('@REPORT_URL@', url))
PY
mkdir -p "$(dirname "$out")"
rm -f "$out"
(cd "$tmp" && zip -q -X "$out" config.xml index.html icon.png)
echo "${out#$here/} (report to $url)"
