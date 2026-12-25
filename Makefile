# SPDX-License-Identifier: GPL-3.0-or-later
WGT := build/fritizen.wgt
WASM := wasm/channel_core.wasm
# The relay service runs from the package: its entry and library only (no tests, no PC tool).
PACK_DIRS := css js fonts service/lib
PACK_FILES := config.xml index.html icon.png COPYING NOTICE.txt service/main.js $(WASM)

.PHONY: wgt wgt-probe test test-core test-service test-all check core clean

# The app with the real engine: needs the channel_core module (built once with `make core`,
# or here when it is missing). tools/pack.sh leaves the mock engine out of the package.
wgt: $(WASM)
	@tools/pack.sh $(WGT) $(PACK_FILES) $(PACK_DIRS)

# Built again when a source of the module is newer than it.
$(WASM): $(wildcard channel_core/src/*.rs) channel_core/Cargo.toml channel_core/Cargo.lock channel_core/build.sh
	channel_core/build.sh

# Test variant for the TV (same app id): the package plus dev/tv-probe.js; needs `make core`.
# Report URL: PROBE_REPORT_URL, else REPORT_BASE (environment or tools/local.env) + /report.
wgt-probe:
	tools/wgt-probe.sh

test:
	node --test test/*.test.js

# Rust unit tests of channel_core (native).
test-core:
	cd channel_core && cargo test

# Relay service (service/): unit tests against the fake box, then the ES2019 / Node 12 check.
# Under Node 12.16.3 (docker): service/test/node12.sh
test-service:
	node --test service/test/*.test.js
	node service/test/check-es.js

# Everything: builds the wasm first so the core tests in test/ do not skip. The fixture and
# live tests still need FIXTURES_DIR=fixtures and FRITZ_BOX_LIVE=1.
test-all: core test-core test test-service check

check:
	tools/check-compat.sh

# channel_core -> wasm/channel_core.wasm (git-ignored; `make wgt` needs it and builds it when it is missing or older than its sources).
core:
	channel_core/build.sh

clean:
	rm -rf build
