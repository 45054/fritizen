#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Builds channel_core for wasm32-unknown-unknown and writes wasm/channel_core.wasm at the
# repository root (git-ignored).
#
# The precompiled Rust standard library uses the default wasm features of Rust >= 1.82,
# including reference-types, whose 5-byte call_indirect encoding Chromium 85 (Tizen 6.5)
# cannot decode. wasm-opt re-encodes the module; it is run with the feature set of
# Chromium 85 (MVP + mutable-globals, sign-ext, bulk-memory, nontrapping-fptoint) so
# that it fails if anything else is used. wasm-validate (wabt) then checks the result
# without reference types and multi-value.
#
# The module carries source paths in its panic messages (cargo's registry under the home
# directory, this checkout). --remap-path-prefix replaces them with /cargo and /src, so the
# module names neither the user nor the place it was built in; the last step checks that.
# (A path of the precompiled standard library, as the toolchain's packager built it, stays.)
#
# usage: channel_core/build.sh            -> prints versions, sizes, imports and exports
#        TOOLCHAIN_STRICT=1 …             -> fails when rustc is not the pinned release
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "$here/.." && pwd)
raw="$here/target/wasm32-unknown-unknown/release/channel_core.wasm"
out="$root/wasm/channel_core.wasm"

cd "$here"

# The pinned Rust release (rust-toolchain.toml). rustup follows that file by itself; any
# other cargo is only compared with it.
want=$(sed -n 's/^channel *= *"\(.*\)"/\1/p' rust-toolchain.toml)
have=$(rustc --version | awk '{print $2}')
echo "rustc:    $have (pinned: $want)$(command -v wasm-opt >/dev/null 2>&1 && echo ", $(wasm-opt --version | head -1)")"
if [ "$have" != "$want" ]; then
  echo "NOTE: built with Rust $have, not the pinned $want: the module will work the same" >&2
  echo "      but is not the same file as a released one." >&2
  if [ "${TOOLCHAIN_STRICT:-0}" = 1 ]; then echo "ERROR: TOOLCHAIN_STRICT=1" >&2; exit 1; fi
fi

cargo_home=${CARGO_HOME:-$HOME/.cargo}
# the last matching prefix wins, so the widest comes first
RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=/home --remap-path-prefix=$cargo_home=/cargo --remap-path-prefix=$root=/src" \
  cargo build --release --locked --target wasm32-unknown-unknown
mkdir -p "$root/wasm"

size() { stat -c %s "$1"; }
echo "cargo:    $(size "$raw") bytes  $raw"

if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz \
    --mvp-features --enable-mutable-globals --enable-sign-ext --enable-bulk-memory \
    --enable-bulk-memory-opt --enable-nontrapping-float-to-int \
    --strip-debug --strip-producers --strip-target-features \
    "$raw" -o "$out"
  echo "wasm-opt: $(size "$out") bytes  $out"
else
  cp "$raw" "$out"
  echo "WARNING: wasm-opt (binaryen) not found; $out is not optimized and will not load" >&2
  echo "         on Chromium < 96 (Tizen 6.5) because of the reference-types encoding." >&2
fi

if command -v wasm-validate >/dev/null 2>&1; then
  if wasm-validate --disable-reference-types --disable-multi-value "$out"; then
    echo "wasm-validate: valid without reference-types and multi-value"
  else
    echo "ERROR: $out needs reference-types or multi-value" >&2
    exit 1
  fi
fi

if command -v wasm-objdump >/dev/null 2>&1; then
  imports=$(wasm-objdump -x -j Import "$out" 2>/dev/null | grep -c ' - func\| - memory\| - global\| - table' || true)
  echo "imports:  $imports"
  wasm-objdump -x -j Import "$out" 2>/dev/null | grep ' - ' || true
  echo "exports:  $(wasm-objdump -x -j Export "$out" | grep -o '"[a-z0-9_]*"' | tr -d '"' | tr '\n' ' ')"
fi

if grep -a -q -F -e "$HOME" -e "$root" "$out"; then
  echo "ERROR: $out contains a local path (home or checkout directory)" >&2
  exit 1
fi
echo "paths:    no local path in the module"
