#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Wrapper around apps2samsung-cli with a lock (the TV is a single shared device).
#
# usage: tools/tv.sh [--dry-run] scan
#        tools/tv.sh [--dry-run] check
#        tools/tv.sh [--dry-run] install <file.wgt> [--launch]
#        tools/tv.sh [--dry-run] launch <appId>
#        tools/tv.sh [--dry-run] uninstall <appId>
#
# Settings (environment, else tools/local.env; see tools/env.sh): TV_IP, A2S_CLI (else
# apps2samsung-cli from PATH). TV_TIMEOUT: seconds per command, default 120; exit 124 when
# it is hit. An install has been seen to hang at "installing[24]" although the TV finished
# it: check with `apps2samsung-cli installed --tv <ip>` and launch separately.
set -u

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=tools/env.sh
. "$here/env.sh"
local_env A2S_CLI
cli=${A2S_CLI:-apps2samsung-cli}
lock=/tmp/fritizen-tv.lock
limit=${TV_TIMEOUT:-120}
dry=0

usage() {
  sed -n '3,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

args=()
for a in "$@"; do
  if [ "$a" = "--dry-run" ]; then dry=1; else args+=("$a"); fi
done
set -- "${args[@]+"${args[@]}"}"
[ $# -ge 1 ] || usage
cmd=$1; shift

need_ip() {
  local_env TV_IP
  if [ -z "${TV_IP:-}" ]; then
    echo "tv.sh: TV address unknown. Set TV_IP, create tools/local.env (see tools/local.env.example) or run 'tools/tv.sh scan' to find the TV." >&2
    exit 3
  fi
}

case $cmd in
  scan)
    full=("$cli" scan) ;;
  check)
    need_ip; full=("$cli" tv "$TV_IP") ;;
  install)
    [ $# -ge 1 ] || usage
    file=$1; shift
    launch=()
    for o in "$@"; do
      case $o in
        --launch) launch=(--launch) ;;
        *) echo "tv.sh: unknown option $o" >&2; exit 2 ;;
      esac
    done
    need_ip; full=("$cli" install "$file" --tv "$TV_IP" "${launch[@]+"${launch[@]}"}" --plain) ;;
  launch)
    [ $# -eq 1 ] || usage
    need_ip; full=("$cli" launch "$1" --tv "$TV_IP") ;;
  uninstall)
    [ $# -eq 1 ] || usage
    need_ip; full=("$cli" uninstall "$1" --tv "$TV_IP") ;;
  *) usage ;;
esac

if [ "$dry" != 1 ] && ! command -v "$cli" >/dev/null 2>&1; then
  echo "tv.sh: apps2samsung-cli not found ('$cli'). Put it on PATH or set A2S_CLI (environment or tools/local.env)." >&2
  exit 3
fi

if [ "$dry" = 1 ]; then
  printf 'flock %s timeout %s' "$lock" "$limit"
  printf ' %q' "${full[@]}"
  printf '\n'
  exit 0
fi

exec flock "$lock" timeout "$limit" "${full[@]}"
