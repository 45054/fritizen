#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# usage: tools/screenshot.sh <file-or-url> <out.png> [width=1920] [height=1080]
# Headless Chromium screenshot at exactly that window size, device scale factor 1.
# A relative/absolute file path (optionally with ?query) becomes a file:// URL.
# SHOT_BUDGET: virtual time in ms the page may run before the shot (default 3000).
if [ $# -lt 2 ]; then
  echo "usage: tools/screenshot.sh <file-or-url> <out.png> [width=1920] [height=1080]" >&2
  exit 2
fi
src=$1; out=$2; w=${3:-1920}; h=${4:-1080}
case $src in
  *://*) url=$src ;;
  *)
    path=${src%%\?*}
    query=""
    [ "$path" != "$src" ] && query="?${src#*\?}"
    [ -e "$path" ] || { echo "screenshot.sh: no such file: $path" >&2; exit 1; }
    url="file://$(realpath "$path")$query" ;;
esac
out=$(realpath -m "$out")
profile=$(mktemp -d /tmp/fritizen-shot.XXXXXX)
trap 'rm -rf "$profile"' EXIT
timeout 60 chromium --headless --no-sandbox --disable-gpu --hide-scrollbars \
  --user-data-dir="$profile" --force-device-scale-factor=1 \
  --window-size="$w,$h" --virtual-time-budget="${SHOT_BUDGET:-3000}" \
  --screenshot="$out" "$url" >/dev/null 2>&1
[ -s "$out" ] || { echo "screenshot.sh: no screenshot produced" >&2; exit 1; }
echo "$out"
