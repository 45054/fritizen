#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# usage: tools/serve.sh [port=8080]
# Serves the repository root on http://127.0.0.1:<port>/ (same-origin pages for dev/*.html).
# Example: http://127.0.0.1:8080/dev/drive.html?keys=ok,down (the app with the mock engine, keys pressed)
port=${1:-8080}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
echo "serving $here on http://127.0.0.1:$port/ (Ctrl-C to stop)" >&2
exec python3 -m http.server "$port" --bind 127.0.0.1 --directory "$here"
