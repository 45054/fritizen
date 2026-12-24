#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# usage: tools/pack.sh <out.wgt> <file or directory of the package> ...
# Builds the package from a staging copy (build/pkg) of the files named, in a fixed order:
#   - without js/engine.mock.js and its <script> line in index.html: the mock engine and its
#     invented channels are for the PC (js/main.js then always takes the real engine);
#   - without .gitkeep files.
# Called by `make wgt` (the Makefile has the list of files).
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$here"
[ $# -ge 2 ] || { echo "usage: tools/pack.sh <out.wgt> <file or directory> ..." >&2; exit 2; }
out=$1; shift
case "$out" in /*) ;; *) out="$here/$out" ;; esac
stage=build/pkg
rm -rf "$stage"
mkdir -p "$stage" "$(dirname "$out")"
for f in "$@"; do
  [ -e "$f" ] || { echo "pack.sh: $f is missing" >&2; exit 1; }
  mkdir -p "$stage/$(dirname "$f")"
  cp -r "$f" "$stage/$f"
done
find "$stage" -name .gitkeep -delete
rm -f "$stage/js/engine.mock.js"
line='<script src="js/engine.mock.js"></script>'
[ "$(grep -c -F "$line" "$stage/index.html")" = 1 ] || { echo "pack.sh: the mock engine's script line is not in index.html exactly once" >&2; exit 1; }
grep -v -F "$line" "$stage/index.html" > "$stage/index.html.new"
mv "$stage/index.html.new" "$stage/index.html"
if grep -r -l -F 'engine.mock' "$stage/index.html" "$stage/config.xml" >/dev/null; then
  echo "pack.sh: the package still names the mock engine" >&2; exit 1
fi
rm -f "$out"
(cd "$stage" && find . -type f | sed 's|^\./||' | LC_ALL=C sort | zip -q -X -D "$out" -@)
echo "${out#$here/}"
