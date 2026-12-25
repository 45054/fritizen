# SPDX-License-Identifier: GPL-3.0-or-later
# shellcheck shell=bash
# Sourced by the tools that talk to the TV or build packages that report to the dev PC.
# Addresses of the local network are never built in: each setting comes from the
# environment or, when it is empty there, from tools/local.env (git-ignored; copy
# tools/local.env.example). A git worktree has no local.env of its own; then the main
# checkout's tools/local.env is read.
#
#   local_env NAME        fill NAME from local.env when it is empty (it may stay empty)
#   need_env NAME TOOL    the same, and exit 3 with a message when it is still empty

_env_files() {
  local here common
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  echo "$here/local.env"
  common=$(git -C "$here" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || return 0
  [ "$(dirname "$common")/tools" != "$here" ] && echo "$(dirname "$common")/tools/local.env"
  return 0
}

local_env() {
  local name=$1 file value
  [ -n "${!name:-}" ] && return 0
  while read -r file; do
    [ -f "$file" ] || continue
    value=$(sed -n "s/^$name=\(.*\)\$/\1/p" "$file" | tail -n 1 | sed -e "s/^[[:space:]\"']*//" -e "s/[[:space:]\"']*\$//")
    if [ -n "$value" ]; then printf -v "$name" '%s' "$value"; return 0; fi
  done < <(_env_files)
  return 0
}

need_env() {
  local name=$1 tool=$2
  local_env "$name"
  if [ -z "${!name:-}" ]; then
    echo "$tool: $name is not set. Set it in the environment or in tools/local.env (see tools/local.env.example)." >&2
    exit 3
  fi
}
