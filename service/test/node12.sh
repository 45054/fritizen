#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Runs the service tests under Node 12.16.3, the version of the TV's service
# runtime (docker image node:12.16.3-alpine). The container has no network (--network none: loopback only); the
# fake box and the service talk over 127.0.0.1. No FRITZ!Box, no TV.
# The fixture tests use the recordings when they are found (FIXTURES_DIR,
# <repo>/fixtures, or the main checkout's fixtures/) and the stored ffprobe
# output as reference (no ffprobe in the image).
#
# usage: service/test/node12.sh [name-filter]
set -u
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
svc=$(cd "$here/.." && pwd)
repo=$(cd "$svc/.." && pwd)
IMG=${NODE12_IMAGE:-node:12.16.3-alpine}

has_ts() { [ -d "$1" ] && ls "$1"/*.ts > /dev/null 2>&1; }
F=
if [ -n "${FIXTURES_DIR:-}" ]; then F=$(cd "$FIXTURES_DIR" && pwd)
elif has_ts "$repo/fixtures"; then F=$repo/fixtures
else
  common=$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
  [ -n "$common" ] && has_ts "$(dirname "$common")/fixtures" && F=$(dirname "$common")/fixtures
fi

args=(--rm --network none -v "$svc:/s:ro")
if [ -n "$F" ]; then args+=(-v "$F:/fixtures:ro" -e FIXTURES_DIR=/fixtures); echo "# fixtures: $F"; else echo "# fixtures: none (fixture tests skip)"; fi
exec docker run "${args[@]}" "$IMG" node /s/test/run-all.js "$@"
