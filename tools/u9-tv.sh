#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# U9 TV packages (work package U9: reachability with the Smart Remote and the key overview).
#
# usage: tools/u9-tv.sh keytest [--demo <dir>]
#   Builds the key test (dev/u9/keytest/): application id Fritizen01.Fritizen, name "Fritizen",
#   no engine, no service, no box access. Output: $U9_OUT/fritizen-u9-keytest.wgt
#   (U9_OUT default build/tv/u9). Report URL: U9_REPORT, else REPORT_BASE (environment or
#   tools/local.env, see tools/env.sh).
#   --demo <dir>: instead of a package, an unpacked copy in <dir> with dev/u9/keytest/demo.js
#   (fake tizen object and a scripted key sequence) for a desktop check:
#     tools/screenshot.sh "<dir>/index.html?demo=p1" out.png
# usage: tools/u9-tv.sh menu
#   Builds the app with the mock engine only (step 2: menu, key help): same id and name, no
#   relay service, no box access. Output: $U9_OUT/fritizen-u9-menu.wgt
set -eu
here=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$here"
out_dir=${U9_OUT:-build/tv/u9}
case "$out_dir" in /*) ;; *) out_dir="$here/$out_dir" ;; esac
rev=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)
dirty=$(git status --porcelain -- dev/u9 js/keys.js 2>/dev/null | head -c1)
[ -n "$dirty" ] && rev="$rev+"

cmd=${1:-}
case "$cmd" in
  keytest)
    demo=""
    if [ "${2:-}" = "--demo" ]; then demo=${3:?"--demo needs a directory"}; fi
    tmp=$(mktemp -d /tmp/fritizen-u9.XXXXXX)
    trap 'rm -rf "$tmp"' EXIT
    src=dev/u9/keytest
    cp "$src/config.xml" "$src/index.html" "$src/keytest.js" "$src/keytest.css" "$tmp/"
    cp icon.png "$tmp/"
    mkdir -p "$tmp/fonts" "$tmp/js"
    cp fonts/Inter-latin-variable.woff2 "$tmp/fonts/"
    cp js/keys.js "$tmp/js/"
    label="U9-Tastentest $rev"
    report=""
    if [ -z "$demo" ]; then
      # shellcheck source=tools/env.sh
      . tools/env.sh
      if [ -z "${U9_REPORT:-}" ]; then need_env REPORT_BASE u9-tv.sh; fi
      report=${U9_REPORT:-$REPORT_BASE}
    fi
    python3 -I - "$tmp/index.html" "$report" "$label" "$demo" <<'PY'
import json, sys
path, report, label, demo = sys.argv[1:5]
html = open(path, encoding='utf-8').read()
marker = '<script src="js/keys.js"></script>'
if html.count(marker) != 1:
    sys.exit('u9-tv.sh: marker not found exactly once in index.html')
if demo:
    inject = '<script src="demo.js"></script>\n'
else:
    inject = '<script>window.FTV_KEYTEST=' + json.dumps({'report': report, 'build': label}, ensure_ascii=False) + ';</script>\n'
open(path, 'w', encoding='utf-8').write(html.replace(marker, inject + marker))
PY
    if [ -n "$demo" ]; then
      cp "$src/demo.js" "$tmp/"
      rm -rf "$demo"; mkdir -p "$demo"
      cp -r "$tmp/." "$demo/"
      echo "$demo (desktop demo of $label)"
      exit 0
    fi
    mkdir -p "$out_dir"
    wgt="$out_dir/fritizen-u9-keytest.wgt"
    rm -f "$wgt"
    (cd "$tmp" && zip -q -X -D -r "$wgt" config.xml index.html keytest.js keytest.css icon.png fonts js)
    echo "$wgt ($label, report to $report)"
    ;;
  menu)
    # The app with the mock engine only: index.html without the real engine's scripts (so
    # js/main.js picks the mock on the TV too), config.xml without the relay service. Nothing
    # in it talks to the network or the FRITZ!Box.
    tmp=$(mktemp -d /tmp/fritizen-u9.XXXXXX)
    trap 'rm -rf "$tmp"' EXIT
    mkdir -p "$tmp/js/ui"
    cp index.html config.xml icon.png "$tmp/"
    cp -r css fonts "$tmp/"
    cp js/store.js js/state.js js/keys.js js/platform.js js/engine.mock.js js/main.js "$tmp/js/"
    cp js/ui/*.js "$tmp/js/ui/"
    python3 -I - "$tmp/index.html" "$tmp/config.xml" <<'PY'
import re, sys
html_path, cfg_path = sys.argv[1:3]
html = open(html_path, encoding='utf-8').read()
start = html.find('<!-- the real engine')
end_tag = '<script src="js/engine.js"></script>\n'
end = html.find(end_tag)
if start < 0 or end < start or html.count(end_tag) != 1:
    sys.exit('u9-tv.sh: real engine block not found in index.html')
html = html[:start] + '<!-- U9 menu package: mock engine only -->\n' + html[end + len(end_tag):]
if re.search(r'<script src="js/(core|engine\.js|engine\.worker|engine/)', html):
    sys.exit('u9-tv.sh: engine script left in index.html')
open(html_path, 'w', encoding='utf-8').write(html)
cfg = open(cfg_path, encoding='utf-8').read()
n = len(re.findall(r'<tizen:service\b', cfg))
cfg = re.sub(r'\s*<tizen:service\b.*?</tizen:service>', '', cfg, flags=re.S)
cfg = re.sub(r'\s*<feature name="http://tizen.org/feature/web.service"/>', '', cfg)
cfg = re.sub(r'<!--\n  One package, two applications:.*?-->',
             '<!-- U9 menu package (tools/u9-tv.sh menu): the app with the mock engine only, no relay service. -->',
             cfg, count=1, flags=re.S)
if n != 1 or 'tizen:service' in cfg or '<name>Fritizen</name>' not in cfg or 'id="Fritizen01.Fritizen"' not in cfg:
    sys.exit('u9-tv.sh: unexpected config.xml')
open(cfg_path, 'w', encoding='utf-8').write(cfg)
PY
    mkdir -p "$out_dir"
    wgt="$out_dir/fritizen-u9-menu.wgt"
    rm -f "$wgt"
    (cd "$tmp" && zip -q -X -D -r "$wgt" config.xml index.html icon.png css fonts js -x '*.gitkeep')
    echo "$wgt (U9 menu, mock engine, $rev)"
    ;;
  *)
    sed -n '3,15p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
    exit 2 ;;
esac
