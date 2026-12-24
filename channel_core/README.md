<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# channel_core

The channel and programme-data logic of Fritizen as a small Rust crate: channel lists of the
FRITZ!Box (M3U), the channel model, the DVB service information (PAT, SDT, EIT, TDT/TOT) and the
EPG store. It builds natively (tests) and for `wasm32-unknown-unknown` (the app); the JavaScript
glue is `js/core.js`.

Most of the code comes from [televido-fritz](https://github.com/45054/televido-fritz)
(GPL-3.0-or-later, commit 29efd33); every derived file names its upstream file and what changed.
No networking, threads or clocks: the caller passes the time in (ms since the epoch) and does the
HTTP and RTSP itself. Dependencies: `serde`, `serde_json`.

## Layout

| File | Content | Upstream |
|---|---|---|
| `src/text.rs` | DVB text (EN 300 468 Annex A, ISO 6937, ISO 8859-x, UTF-8) | `epg/text.rs`, unchanged |
| `src/m3u.rs` | decode (UTF-8, ISO-8859-1 fallback, BOM, CRLF), validate, parse | `m3u.rs`, adapted |
| `src/lists.rs` | box address normalisation, list URLs, request plan with 404 fallbacks | `mod.rs` (list part), adapted |
| `src/ts.rs` | 188-byte packets → sections (no allocation per packet) | `epg/ts.rs`, adapted |
| `src/si.rs` | PAT, SDT (+ free_CA_mode), EIT, TDT/TOT, `ServiceKey` | `epg/si.rs`, adapted |
| `src/marks.rs` | marks of a programme in two bytes: component, content and parental rating descriptors | new |
| `src/nit.rs` | NIT: the operator's channel numbers of the whole network | new |
| `src/mux.rs` | multiplex grouping, scan/fallback URL, service matching | `epg/mux.rs`, adapted |
| `src/scan.rs` | end of a scan (8 s / 3.5 s quiet / complete; the worker reads for a fixed time instead), section dedupe | `epg/scan.rs`, pure parts |
| `src/store.rs` | EPG store, limits, status, JSON snapshot | `epg/store.rs`, adapted |
| `src/sweep.rs` | which multiplex to scan next | `epg/sweep.rs`, pure parts |
| `src/short.rs` | short labels (≤ 7 characters) | new |
| `src/channels.rs` | channel model, kinds, numbering | new |
| `src/order.rs` | the channel lists by the operator's numbers | new |
| `src/state.rs` | sessions (tune → feed → untune), changes, queries | new |
| `src/abi.rs` | C ABI for `js/core.js` | new |

The upstream unit tests are kept in their files; Fritizen tests are marked "Fritizen".

## Build and test

```
channel_core/build.sh             # → wasm/channel_core.wasm (git-ignored), runs wasm-opt -Oz if present
(cd channel_core && cargo test)   # native tests
node --test test/                 # JS tests; the wasm tests are skipped without wasm/channel_core.wasm
FRITZ_BOX_LIVE=1 node --test test/core.live.test.js          # plain GETs of the four lists
FIXTURES_DIR=fixtures [FRITZ_BOX_LIVE=1] node --test test/core.fixture.test.js
```

`rust-toolchain.toml` names the Rust release the released module is built with; rustup
follows it by itself, and `build.sh` prints the release in use and says when it is another
one (`TOOLCHAIN_STRICT=1`: fails then). The module of another release works the same but is
not the same file. `build.sh` remaps the source paths in the module (`/cargo`, `/src`) and
fails if a path of the home or checkout directory is left in it.

The repository's whole set of checks and the release steps are in
[docs/development.md](../docs/development.md).

`build.sh` needs the `wasm32-unknown-unknown` target (`rustup target add
wasm32-unknown-unknown`, or the distribution's package for it). The precompiled
standard library of current Rust uses reference types; their call_indirect encoding cannot be
read by Chromium < 96 (Tizen 6.5 has Chromium 85). `wasm-opt` (binaryen) re-encodes the module
for the MVP features plus mutable-globals, sign-ext, bulk-memory and non-trapping float-to-int,
and `wasm-validate` (wabt) then checks it without reference types and multi-value. Without
`wasm-opt` the raw module is copied with a warning; it may not load on the TV. The module has no
imports.

## C ABI (version 1)

Inputs are `(ptr, len)` from `cc_alloc(len)` (release with `cc_free(ptr, len)`). Functions return
`n ≥ 0`: `n` bytes of UTF-8 JSON at `cc_out_ptr()`, valid until the next call; `n < 0`: `-n`
bytes of `{"code", "detail"}` there. Codes: `NO_CHANNEL_LIST`, `INVALID_ADDRESS`, `BAD_INPUT`,
`BAD_SNAPSHOT`, `INTERNAL`. Times are `f64` milliseconds.

| Export | Input | Result |
|---|---|---|
| `cc_abi_version()` | | `1` |
| `cc_parse_m3u(ptr, len)` | M3U bytes | `[{name, url}]` |
| `cc_plan_lists(ptr, len)` | `{box, separate, radio}` | `{base, steps: [{list, url, on404: [{list, url}]}], hint, connectTimeoutMs, requestTimeoutMs}` |
| `cc_build_channels(ptr, len, now)` | `{lists: {tv, hd, sd, radio}, separate, radio, numbers?}` | `{channels, lists: {all, hd, sd, radio}, muxes, duplicates, order?}`; `order` = `{applied, numbers, unread}` with `numbers` |
| `cc_tune(ptr, len, now)` | channel id or multiplex key | `{mux}` |
| `cc_feed(ptr, len, now)` | TS packets | number of pending changes (no JSON) |
| `cc_changes(now)` | | `[change]`, see `js/core.js` |
| `cc_untune(now)` | | `null`; the multiplex counts as scanned |
| `cc_epg(ptr, len, now, max)` | channel id | `{channelId, status, events}` |
| `cc_now_next(ptr, len, now)` | channel id | `{now, next}` |
| `cc_status(ptr, len, now)` | channel id | `{channelId, status, service, scrambled, mux, lastScan}` |
| `cc_mux_status(now)` | | `[{key, scanUrl, fallbackUrl, channels, lastScan, urgency, tuned, complete, deadline}]` |
| `cc_next_scan(ptr, len, now)` | `{retryAt: {mux: ms}}` | `{mux, scanUrl, fallbackUrl, reason, pending}` or `null` |
| `cc_session()` | | tables of the running session (diagnostics) |
| `cc_service_events(onid, tsid, sid, now)` | | programmes of any service (diagnostics) |
| `cc_export()` / `cc_import(ptr, len, now)` | snapshot JSON | store snapshot for IndexedDB; the import adds to what was read since the start |
| `cc_prune(now)` | | removes ended programmes |

`js/core.js` wraps this as `FTV.loadCore(bytesOrUrl)` (classic script, also `module.exports`;
works in a Worker and in Node).

## Rules

- **Limits** (Fritizen additions, [docs/security.md](../docs/security.md)): 5000 entries per
  list, names of 120 characters, 512 services per SDT, titles of 250 and descriptions of 4000 characters,
  12 MiB of programme text, 10 000 channel numbers, a snapshot checked when it is read; no characters that cannot be
  seen in names and texts.
- **Lists.** Combined: `tv.m3u` (404 → `tvhd.m3u` + `tvsd.m3u`) and `radio.m3u`; `tvhd.m3u` is
  fetched as a hint for HD/SD (optional). Separate: `tvhd.m3u`, `tvsd.m3u`, `radio.m3u`, no
  fallback. A body without `#EXTM3U` (and not empty) is "not a channel list".
- **Channels.** Identity = the query of the RTSP URL (independent of the box address); PIDs
  without 0, 16, 17, 18, 20; multiplex key `freq/msys/mtype/sr`. Kind: HD/SD list, or for
  `tv.m3u` the HD hint list, else the word "HD" in the name.
- **Numbers.** TV from 1; separate SD list from 101; radio from 201; a block that would collide
  starts at the next free hundred. By the operator's numbers (`numbers`): the rules are at the
  top of `src/order.rs`.
- **Operator's numbers.** Logical channel descriptors 0x83 under private data specifier 0x29
  (14 bits; the one seen on the air) and 0x28 (10 bits), and 0x87 under 0x29 (channel lists of
  NorDig version 2); under another specifier they mean something else and are not read. The
  number 0 is none. The table counts when all its sections of one version were read; its numbers
  are kept with the network's id and end with the complete table of another network.
- **Marks.** A component that begins with "ohne" or "wenn" is not there, whatever its type. The first genre and the
  rating for DEU, else AUT, else CHE count. The bits are at the top of `src/marks.rs`.
- **Short labels.** See the rule at the top of `src/short.rs`; tested with sample names and
  the real lists.
- **Logos.** Not in this module: `js/engine.worker.js` gives a channel its `logo`, the
  addresses at the box maker's server where its logo may be (`js/logo-names.js`,
  [docs/logos.md](../docs/logos.md)). Of televido-fritz's logo code (`tvapp.rs`) only the
  rule for the word "HD" in a name is here (`has_hd_word` in `src/channels.rs`).
- **Services.** A channel matches the service whose PMT PID it lists; several candidates are
  decided by the SDT name (upstream). Fritizen additions: no PMT PID in the PAT → unique SDT name;
  a service claimed by several channels stays with the channel of its SDT name (the real box
  lists an outdated PMT PID for "Bremen Eins" and that PID for "ARD-Test-R").
- **Store.** Per service ≤ 128 programmes that end after now and start within 36 h (upstream:
  8 and 12 h; the measurements behind the figures are in
  [docs/programme-data.md](../docs/programme-data.md));
  overlapping programmes are replaced; only services of known channels are persisted; at most
  2000 services in memory. EIT tables 0x4E, 0x4F (p/f: present/following, now and next) and 0x50, 0x60 (first schedule table,
  0–4 days) are read; later schedule tables are beyond 36 h. Status: `none`, `pf`, `full`.
  `cc_export` gives the store as a snapshot (UTF-8 JSON, about 1 MiB for five multiplexes),
  `cc_import` takes one back and drops what has ended or belongs to no channel of the list.
  With it goes, per multiplex, what its last reading said (service ids, PMT PIDs, names), so that
  a list with other channels is matched without another reading (`match_known` in `src/store.rs`).
- **Scans.** Upstream a session ends after 8 s, 3.5 s after the last new p/f section, or when
  p/f of all channels of the multiplex is there (`deadline`/`complete` in `muxStatus`); that
  rule is still in `src/scan.rs`, but `js/engine.worker.js` does not use it: it reads for a
  fixed 11 s, because the schedule sections of a multiplex come in a cycle of about 10 s with
  quiet gaps of up to 9 s in it.
