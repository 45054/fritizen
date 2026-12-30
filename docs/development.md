# Development

How to build, check, install and release Fritizen, how runs on the TV are done, and the
rules that hold while working on it. How the app is built: [architecture.md](architecture.md).
What comes next: [PLAN.md](PLAN.md).

## Contents

1. [What the PC needs](#1-what-the-pc-needs)
2. [Build](#2-build)
3. [Checks](#3-checks)
4. [The app on the PC](#4-the-app-on-the-pc)
5. [Rules for the code](#5-rules-for-the-code)
6. [Rules for the box and the TV](#6-rules-for-the-box-and-the-tv)
7. [Installing on the TV](#7-installing-on-the-tv)
8. [Measurement runs on the TV](#8-measurement-runs-on-the-tv)
9. [Releases](#9-releases)
10. [Tools](#10-tools)

## 1. What the PC needs

- **To build:** `make`, `zip`, Rust with `cargo` and the target `wasm32-unknown-unknown`,
  and `wasm-opt` from binaryen (without it the channel module does not load on the TV's
  Chromium 85). `wasm-validate` and `wasm-objdump` from wabt are used when present.
- **To test:** Node.js with its built-in test runner (`node --test`), and for the desktop
  runs `chromium` in the path (or named by `CHROMIUM`); `dev/persist-check.js` needs Node 22
  or newer. Optional: Docker for the service tests under Node 12.16.3, `ffprobe` for the
  fixture tests.
- **To install:** `apps2samsung-cli`, a third-party tool that signs the package with a
  Samsung certificate and installs it; it replaces Tizen Studio, which is not needed.
- **Local settings:** `tools/local.env` (git-ignored; copy `tools/local.env.example`) holds
  `TV_IP`, `REPORT_BASE` (`http://<dev-pc-ip>:8765`, where the TV packages send their
  reports) and `A2S_CLI`. The tools read each setting from the environment first, then from
  this file, also from a git worktree; none of them has an address built in.

## 2. Build

```sh
make core     # channel_core (Rust) -> wasm/channel_core.wasm, re-encoded for Chromium 85
make wgt      # -> build/fritizen.wgt (builds the module first if it is missing)
```

The package holds two applications, the page `Fritizen01.Fritizen` and the relay service
`Fritizen01.Relay`, and the licence texts (`COPYING`, `NOTICE.txt`, `fonts/OFL-*.txt`).
`tools/pack.sh` zips the files in a fixed order and leaves the mock engine out.

`channel_core/rust-toolchain.toml` names the Rust release the module is built with (1.100.1);
`channel_core/build.sh` says when another one was used, remaps the build paths and fails if
a local path is left in the module. A package built again is not the same file as an
earlier one: the zip stores file times, and the module follows the toolchain.
One path of the toolchain's own standard library stays in the module
(`/usr/src/debug/rust/…`).

## 3. Checks

Run all of them before a change is merged and before a package is built; each must pass.

```sh
make test && make test-service && make check && make test-core
service/test/node12.sh               # the service under Node 12.16.3 (Docker)
node tools/tasten-doc.js --check     # docs/tasten.md matches the key table
node dev/e3/desktop.js --mode all && node dev/e3/desktop-u.js --run all && node dev/engine-run.js
node dev/q1/desktop.js               # the Q1 package in headless Chromium (about 9 minutes)
node dev/q1/desktop.js --run memory2,memory2denied,lost,lostStart,lostOff,lostBox,stations,logosCount,logos,programmes,teletext   # its parts that run only when named
```

| command | what it checks |
|---|---|
| `make test` | interface (store, router, renderers), the real engine against a fake TV, the worker, `channel_core` through its module, persistence, logos |
| `make test-service` | the relay service against a fake box, plus the ES2019 / Node 12 API check |
| `make check` | the page's code against the Chromium 76 / ES2017 baseline |
| `make test-core` | the Rust unit tests of `channel_core` |
| `make test-all` | the four above, building the module first |
| the desktop runs | the measurement packages of section 8 in headless Chromium, against a fake TV and a fake box |

- Without `wasm/channel_core.wasm` the core tests in `make test` skip: build the module
  first, and run the checks again after every rebuild of it.
- Two tests skip unless asked for: the recordings test needs `FIXTURES_DIR=fixtures`
  (recordings of broadcasts, never in the repository; [fixtures/README.md](../fixtures/README.md)),
  the live test `FRITZ_BOX_LIVE=1` and a real box.
- The desktop runs take about 50 minutes together; start them in the background. They set
  their exit code, so do not pipe them into `tail` without keeping it.
- Under Node 12.16.3 `service/test/tunegap.test.js`, a test of waiting times, failed once
  and passed in the four runs after it; not looked into.
- Nothing in the tests or the desktop runs loads from the internet or tunes the box.
- On GitHub, `.github/workflows/ci.yml` runs the checks without the desktop runs for every pull
  request and every push to `main`, the service also under Node 12.16.3; `desktop.yml` runs the
  desktop runs weekly and by hand, in the runner's current Chrome. `codeql.yml` and `audit.yml`
  look for known faults and vulnerable crates. The package CI attaches to a run ("Artifacts",
  kept 14 days) is for trying a change, never for a release: that one comes from `release.yml`
  (section 9).

## 4. The app on the PC

In a desktop browser the app runs with a mock engine that simulates channels, programme
data and errors.

- `tools/serve.sh` serves the repository on `http://127.0.0.1:8080/`. `dev/index.html`
  shows the app in a scaled TV frame with an on-screen remote and buttons for the mock's
  scenarios; `dev/drive.html?keys=…` runs a key script (for pictures and checks).
- `dev/ux/shots.sh <outdir>` makes pictures of every screen in headless Chromium (it needs
  `tools/serve.sh 8137`).
- `dev/logos/count.js` counts which channel names have a logo at the box maker's server,
  and `dev/logos/sheet.html` shows every logo tile with what the loader measured, from a
  local copy of the files ([logos.md §7](logos.md#7-on-the-pc)).
- `dev/logos/picons.js` makes `js/picons-table.js` from a clone of the picons collection, when
  channels are new or renamed ([logos.md §3](logos.md#picons)).
- `dev/engine-run.js` runs the real engine in desktop Chromium against a fake AVPlay
  (`dev/fake-tv.js`) and the relay service on a fake box; `dev/persist-check.js` checks
  the stored values across a reload and the reset, with the browser's own storage. It serves the
  checkout itself.
- `dev/teletext/index.html?ts=/fixtures/streams/<recording>.ts` plays the teletext of a
  recorded channel into the app's decoder (`js/teletext/ttx.js`) at the recording's pace,
  without an engine, and shows the pages, browsed with the six base keys. Parameters and
  keyboard: `dev/teletext/page.js`. Tests: `test/teletext.test.js` (with
  `TELETEXT_TS=<recording>` also against a recording) and `test/teletext.top.test.js` (TOP
  tables; it reads the recordings that are in `fixtures/streams/`). The way from the
  service to the decoder: `test/engine.teletext.test.js` and `dev/engine-run.js`.
- `dev/mock/index.html` is a layer over the app with the mock engine, for trying the look
  of a screen before it is built; it is not part of the app. What it adds: the head of
  `dev/mock/mock.js`; parameters, also for pictures with `tools/screenshot.sh`:
  `dev/mock/boot.js`. `dev/mock/readalong.html` is a second one, for "Mitlesen": the subtitles
  as a running text at the right of the picture, with switches for its variants
  (`dev/mock/readalong.js`).
- `?engine=real` or `?engine=mock` in the page URL overrides the choice of the engine.

## 5. Rules for the code

- **The page:** plain JavaScript, ES2017 (no `?.`, no `??`), no framework, bundler or
  transpiler; classic scripts under the global `FTV`, each also exported for Node tests.
  CSS for Chromium 76 (no `inset`, no flexbox `gap`). Every `tizen`/`webapis` call of the
  interface lives in `js/platform.js`. `make check` enforces the language level.
- **The service:** Node 12, CommonJS, ES2019; it must never call `process.exit()`.
- **The interface:** text German and plain, no technical terms on normal screens; every
  function reachable with ▲ ▼ ◄ ► OK and Back (`test/reach.test.js`), nothing bound only
  to a colour, digit, Info or Guide key or to a long press. `docs/tasten.md` is generated
  from the key table: `node tools/tasten-doc.js --write` writes it.
- **Language:** code, comments, commits and documents English. An SPDX header in every
  source file; files derived from televido-fritz keep its copyright lines.
- **A neutral repository:** no local path, user or host name, mail address, interface name
  or address of a real home network in code, tests, documents or built files. The box's
  factory default 192.168.178.1 is fine; test values are arbitrary. The model and firmware
  of the test TV and box and the channel names of the test network stay; the cable operator
  is not named. Broadcast recordings (`fixtures/`) are never committed.
- **Documents** describe the present state for a reader who has the published tree and
  nothing else:
  - What is, not how it came about: no session notes, clock times, quotes or "first … then
    …" stories, nobody's word, no project milestone.
  - Nothing from a local history: no commit, tag, branch or earlier version.
  - A figure keeps its devices, conditions and sample size, and what is measured, read,
    assumed or unchecked is marked as that. The period of the measurements is stated once per
    document; a single statement carries a date only where something outside the project can
    go stale (a server's contents, a vendor's documentation). Runs are named by what they
    were, not by their day. The recorded reports are not in the repository (section 8).
  - Each fact has one home; elsewhere it is a clause and a link. The TV's and the box's
    behaviour: [samsung-tizen.md](samsung-tizen.md) and [fritzbox.md](fritzbox.md), written
    to be read without this repository. Figures: [measurements.md](measurements.md). Faults,
    gaps and what is unchecked: [known-issues.md](known-issues.md). What is open:
    [PLAN.md](PLAN.md). What a release changed: [CHANGELOG.md](../CHANGELOG.md).
  - A decision is stated with its reason, not with its discussion.
  - The statement first, then the evidence; short sentences; tables for figures and
    options; a term explained once.
  - Names of options, files, functions and interface texts are checked against the code,
    APIs are looked up, not written from memory.

## 6. Rules for the box and the TV

- **The box:** the rules in [fritzbox.md](fritzbox.md#the-rules-a-client-must-keep) hold
  everywhere. No channel change faster than 2 s after the previous one and no re-tune by
  PLAY on an open session, unless whoever owns the box agrees to that test: a re-tune 0.19 s
  after another once restarted the box and took the household offline
  ([fritzbox.md §5](fritzbox.md#5-changing-channels-the-box-restart-and-the-2-second-rule)).
  PC tools that tune run under `tools/box-lock`, hold a stream at most 30 s and always send
  TEARDOWN. Several scripts in `spike/rtsp/` break these rules on purpose.
- **The TV** is a shared device in a living room. Whoever uses it is told before every
  install and every run what it does, how long it takes and what it does to the box, and
  agrees, each time: a consent covers the run it was given for. Only one process installs
  and launches (the lock in section 7). In standby the TV leaves the network; it has to be
  switched on by a person.
- **The network:** no scans other than the install tool's search for the TV; no changes to
  box or TV settings; no request to the internet that carries addresses, names or
  identifiers of the home network.
- **Publishing:** nothing is pushed or published without the maintainer's word at that
  moment.

## 7. Installing on the TV

The TV must be in Developer Mode with the PC's address as host.

```sh
flock /tmp/fritizen-tv.lock timeout 120 "$A2S_CLI" install build/fritizen.wgt --tv "$TV_IP" --own-id --plain
"$A2S_CLI" installed --tv "$TV_IP"          # Fritizen01.Fritizen listed once
tools/tv.sh launch Fritizen01.Fritizen
```

`tools/tv.sh` wraps the tool with the same lock and a time limit (`TV_TIMEOUT`, default
120 s) for `scan`, `check`, `install`, `launch` and `uninstall`; it does not pass `--own-id`.

- **The install often hangs in the tool** (at 24 %, 32 %, 65 % or so) although the TV has
  finished it; `timeout` cuts it (exit 124). Then check and launch separately.
- **`installed` shows only the version.** Whether the TV took a new package of the same
  version shows in the tool's log of that call:
  `"$A2S_CLI" logs show | grep -B1 -A8 'app_version.*=<version>'` has the TV's
  `install_date` and `app_size` of the app.
- **Every install leaves its package in a staging folder on the TV.**
  `"$A2S_CLI" leftovers --tv "$TV_IP"` lists it, `--clear` empties it; installed apps are
  not touched. Empty it after a series of test installs. The command starts the tool's
  debug app `A2SDebug01.Agent` on the TV, so it counts as a run on the TV. That app and
  Fritizen are all that this project has on the TV.
- A measurement package has the app's id: it replaces the app, and the released package
  has to be put back after the run. Settings and favourites survive that.

More about the tool and the platform: [samsung-tizen.md §11](samsung-tizen.md#11-toolchain-and-installing).

## 8. Measurement runs on the TV

A measurement package is the app (or a test page with the real engine) plus a driver that
runs by itself and posts a JSON report to a receiver on the PC (`tools/recv-run.py`, port
8765). Each has a run sheet with what it does, how long it takes, the commands and the
report's fields.

| package | built by | run sheet | measures |
|---|---|---|---|
| the app's driver | `tools/tv-q1.sh` | [dev/q1/RUN.md](../dev/q1/RUN.md) | the app itself against its targets ([measurements.md §2](measurements.md)): keys, lists, hide and return, channel changes, a long run with memory samples; on request certain channels by name, the logos, the programme data, the search for the box, and the memory runs (the long run on one channel, what the TV gets back when the app ends, the TV's memory by process and kind with and without the stream, what a copy of the programme data adds) |
| engine test pages | `tools/tv-e3.sh` | [dev/e3/RUN.md](../dev/e3/RUN.md) | the engine in test pages: radio sound and buffer rated by a viewer, load, changes 2 s apart, 100 changes, lifecycle; for the mockup "Mitlesen" a smaller TV picture and how early subtitles arrive |
| key test | `tools/u9-tv.sh keytest` | `dev/u9/keytest/` | which keys of a remote reach an app |
| interface probe | `tools/wgt-probe.sh` | `dev/tv-probe.js` | start-up and frame timing of the interface with the mock engine |
| platform probes | `spike/build-probe.sh` | [spike/README.md](../spike/README.md) | what a TV model supports (web platform, AVPlay, WASM Player) |

- Build the package on the day of the run from the code that is to be measured (the
  packages write to `build/tv/…`), run its desktop run first (section 3), announce the run
  and ask (section 6).
- The receiver writes the report where its command line says; reports are not committed.
  The figures go into [measurements.md](measurements.md) or the document of the feature,
  what stays unexplained into [known-issues.md](known-issues.md).
- The reports behind the documents' figures are attached to the release as
  `fritizen-<version>-tv-reports.zip`. Such a report holds no address of the test network
  other than the box's factory default and the loopback address; look before attaching one.

## 9. Releases

A release is a git tag `v<version>` and the package that was checked on the TV. GitHub builds
the package (`.github/workflows/release.yml`) and puts it into a draft that only those who may
write to the repository see.

1. Set the version in `config.xml`, `package.json`, `APP_VERSION` (`js/state.js`; the app shows
   it in the settings and on the technical page) and `VERSION` (`service/lib/service.js`). Give the section of
   [CHANGELOG.md](../CHANGELOG.md) the version and a date. Merge that into `main`.
2. On GitHub: Actions, "Release draft", "Run workflow", branch `main`. Or tag the commit as a
   release candidate, `git tag v<version>-rc.1 <commit> && git push origin v<version>-rc.1`; the
   tag must name the version of step 1. The workflow checks the
   versions, the change log and that the commit is on `main` (`tools/release.js`), runs all checks
   of `ci.yml`, builds the package and makes the draft "Fritizen <version>": the change log's
   section, `fritizen-<version>.wgt` and its SHA-256.
3. Download the package **from the draft**, install that very file (section 7) and check it on
   the TV, so that the package released is the package checked: a package built again is not the
   same file (section 2).
4. A fault: mend it on `main` and start the workflow again (with a tag: `-rc.2`). The draft gets the new package and its notes are
   written anew; what was changed by hand in them is lost.
5. In order: publish the draft. GitHub sets the tag `v<version>` on the commit the package was
   built from. Attach the archive of the recorded reports (section 8), if there are any.
6. Afterwards on `main`: what the check showed into [known-issues.md](known-issues.md), the state
   into [PLAN.md](PLAN.md) and `README.md`, the package's SHA-256 into the change log.

A published release is never changed by the workflow: a candidate of a version that has its tag
is refused.

## 10. Tools

| tool | does |
|---|---|
| `tools/tv.sh` | the install tool with a lock and a time limit (section 7) |
| `tools/pack.sh` | builds the package (called by `make wgt`) |
| `tools/release.js` | checks the versions and the change log for a release and writes its notes (called by `release.yml`) |
| `tools/check-compat.sh` | the language-level check (`make check`; uses `tools/vendor/acorn/`) |
| `tools/tasten-doc.js`, `tools/reach.js` | write `docs/tasten.md`; walk the store with the six base keys |
| `tools/serve.sh`, `tools/screenshot.sh` | serve the repository to a desktop browser; a headless Chromium picture |
| `tools/recv-run.py`, `tools/recv-report.py`, `tools/report.sh` | the receivers for the TV packages' reports |
| `tools/box-lock` | runs a command that tunes the box under an exclusive lock with a time limit |
| `tools/capture.sh`, `tools/channel-census.sh` | record a stream as a test fixture; list codec, size and audio of a channel (both tune the box) |
| `dev/streams/` | Python scripts that read what the streams carry besides picture and sound (teletext, subtitles, radio text, the PMT of every list entry); `census.py`, `sample.py` and `record.py` tune the box |
