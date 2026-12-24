#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Fails (exit 1, file:line list) if css/, js/ or index.html use features missing on the
# target TV (Chromium 76 / ES2017). See tools/check-compat.js for the rules.
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
exec node "$here/check-compat.js" "${1:-$here/..}"
