# Relay service

The Fritizen relay service (why there is one: [docs/architecture.md](../docs/architecture.md),
section 1). It runs inside the TV's service process, tunes the FRITZ!Box by RTSP, receives the
channel as RTP over UDP, and offers it as a transport stream on `http://127.0.0.1:8791` to the
TV's player. The page controls it over the same address. Its contract, every endpoint, event,
error and option, is [docs/service-interface.md](../docs/service-interface.md).

It targets Node 12.16.3 (Samsung's shared `wrt-service` on Tizen 6.5); the same code runs on
the PC (`cli.js`) and in the tests.

## Files

| file | goes into the wgt | what |
|---|---|---|
| `main.js` | yes | Tizen entry (`onStart`, `onRequest`, `onExit`, `onStop`); thin |
| `lib/service.js` | yes | the service core: tune loop with the tune gap, box address changes, detection, clean-up, status |
| `lib/httpapi.js` | yes | HTTP interface, event stream, stream endpoints |
| `lib/session.js` | yes | one box session: SETUP/PLAY/keep-alive/TEARDOWN, RTP/RTCP receive path |
| `lib/pipeline.js` | yes | per-tune TS path: PID roles, CC and scrambling checks, PSI, keyframe start |
| `lib/output.js` | yes | output stream with ring, start marks and readers |
| `lib/fill.js` | yes | the tune option `fill`: 2 MiB without content ahead of the first picture, so that AVPlay starts sooner (off by default) |
| `lib/ts.js`, `lib/video.js` | yes | PSI sections and descriptors; H.264 SPS/SEI and MPEG-2 headers |
| `lib/psi.js`, `lib/latm.js` | yes | the tables and packets the service writes itself (own PAT and PMT, PES of rewrapped audio); AAC-LATM rewrapped as ADTS |
| `lib/radiotext.js`, `lib/aacdata.js` | yes | radio text, title and artist from the RDS data in radio audio; the walk through an AAC frame to its data element |
| `lib/rtsp.js`, `lib/rtp.js`, `lib/target.js`, `lib/statefile.js`, `lib/util.js` | yes | RTSP client, UDP pair and RTCP, tune-target and box address checks, session file, helpers |
| `lib/ttxpages.js`, `lib/dvbsubs.js` | yes | which teletext pages are subtitle pages, and whether they or a DVB subtitle stream have carried text yet (`facts`); nothing else of either is decoded here |
| `lib/find.js` | yes | the search for the box: one SSDP question for SAT>IP servers (`POST /find`) |
| `cli.js` | no | PC tool |
| `test/` | no | tests, fake box, TS synthesizer, Node 12 runner, ES check |

The service is declared in the app's `config.xml` (`<tizen:service>` with
`<tizen:content src="service/main.js"/>`, application id `Fritizen01.Relay`); `make wgt`
puts `main.js` and `lib/` into the package.

## Rules

- Node 12.16.3: CommonJS, ES2019, no dependencies (`test/check-es.js` checks the language
  level and the Node APIs used).
- Never `process.exit()`: on Tizen 6.5 the services of all apps share one process. The service
  ends itself with `tizen.application.getCurrentApplication().exit()`.
- The rules that protect the box (one session, the tune gap, TEARDOWN on every way out, never
  `GET_PARAMETER`) are in [docs/service-interface.md §7](../docs/service-interface.md#7-tune-rules);
  why they exist: [docs/fritzbox.md](../docs/fritzbox.md).

## Tests

```sh
make test-service                 # node --test service/test/*.test.js and the ES2019 / Node 12 API check
service/test/node12.sh            # the same tests under Node 12.16.3 (docker node:12.16.3-alpine, no network)
node service/test/run-all.js      # every test file in its own process, without node:test
```

The tests run against a fake box (`test/lib/fakebox.js`) with synthetic streams
(`test/lib/synth.js`; radio channels with radio text: `test/lib/radio.js`). They need no FRITZ!Box and no TV. The fixture tests use the
recordings in `fixtures/` (from `$FIXTURES_DIR`, `<repo>/fixtures`, or the main checkout's
`fixtures/` in a git worktree). They compare with ffprobe, or with the stored
`<name>.ffprobe.txt` when ffprobe is missing or `FFPROBE=none` is set, and they skip when the
recordings are absent.

Who may ask the service and what it refuses (the `Host` and `Origin` checks, the page's key,
the limits on connections, bodies, RTSP answers, the session file and the log) is tested in
`test/guard.test.js`; the reasons are in [docs/security.md](../docs/security.md). The
repository's whole set of checks: [docs/development.md](../docs/development.md).

## PC tool

`cli.js` tunes one channel on the real box with the same code, serves it on
`http://127.0.0.1:18791/av.ts` and/or writes it to a file for N seconds, prints the
statistics, and always ends with TEARDOWN (also on Ctrl-C). One tune per run. Run it under
`tools/box-lock` (set `BOX_LOCK_MAX` for runs longer than 45 s):

```sh
node service/cli.js --describe                                    # streams the box serves now (tunes nothing)
tools/box-lock node service/cli.js --channel "Das Erste HD" --seconds 20 --out /tmp/daserste.ts
tools/box-lock node service/cli.js --channel "Bayern 1" --list radio --seconds 20 --out /tmp/b1.ts
BOX_LOCK_MAX=660 tools/box-lock node service/cli.js --channel "Das Erste HD" --seconds 600 --stats-every 60
node service/cli.js --help
```

The last line of the output is `SUMMARY {…}` (JSON: timing, facts, RTP/TS statistics,
memory, CPU time, TEARDOWN result). `--json <file>` writes the same summary to a file.
