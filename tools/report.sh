#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# usage: tools/report.sh <out.json> [timeout_seconds=150] [port=8765]
# Starts tools/recv-report.py and waits for one report or the timeout.
# Prints the output path; exit 0 if a report arrived, 1 otherwise.
if [ $# -lt 1 ]; then
  echo "usage: tools/report.sh <out.json> [timeout_seconds=150] [port=8765]" >&2
  exit 2
fi
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
out=$1; limit=${2:-150}; port=${3:-8765}
rm -f "$out"
python3 "$here/recv-report.py" "$out" "$port" "$limit"
echo "$out"
[ -s "$out" ]
