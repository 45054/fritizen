# Architecture

How Fritizen is built: the route it takes to play a channel and why, its parts, what happens
in one channel change, the defaults, the lifecycle and the errors, what is stored and what
is tested where. The decisions behind it are in section 9, the exact contracts in the
reference documents listed at the end. Where this document and the code disagree, the code
is right.

## 1. The route: an RTP relay inside the app, AVPlay plays

The FRITZ!Box sends a channel by RTSP with RTP over UDP. On the Samsung TV, Samsung's player
AVPlay cannot open the box's `rtsp://` URLs, and a web page cannot take a transport stream
into `MediaSource` ([samsung-tizen.md](samsung-tizen.md#2-ways-to-play-a-live-dvb-stream)).
Fritizen therefore ships a **background service** in the app package. The service tunes the
box, receives the RTP, and serves the channel as an endless transport stream on
`http://127.0.0.1:8791/av.ts`; AVPlay plays that URL with the TV's own decoders. Code
comments call this "route B′".

Why: it is the only route measured to play all 102 TV channels of the box, MPEG-2 included,
with a picture a viewer rated good for 720p50, 1080i and 576i H.264 and for MPEG-2 576i, and
HTML is visible above the picture. A playing channel takes 11–26 % of the whole TV's
processor on average ([measurements.md §6.1](measurements.md#61-whole-tv-service-and-app-process)).
The price is the channel change: 1.5–4.9 s with a black screen, and 7–13 s when AVPlay needs a
second attempt ([known-issues.md](known-issues.md), issues 1 and 2).

Routes not taken:

| route | how | why not |
|---|---|---|
| A, WASM Player | the page receives RTP itself (Tizen Sockets from WebAssembly), demultiplexes and feeds the TV's `ElementaryMediaStreamSource` | rejects MPEG-2 video (37 of the 102 TV channels); decodes interlaced H.264 only in software, and a viewer saw interlace artefacts and a squeezed 576i picture. It would do for the 27 progressive H.264 channels only |
| B, external relay | the same relay on another always-on machine in the home network | needs extra hardware |
| S, software decoding | MPEG-2 decoded in WebAssembly, drawn to a canvas | no WebAssembly SIMD on the TV; not needed, since AVPlay decodes MPEG-2 |
| C, Tizen .NET | a .NET app with TizenFX (NUI, ESPlayer) | a web app was preferred; not looked at closely |

The interface, the channel logic (`channel_core`) and the mock engine do not depend on the
route.

## 2. Parts

```
 TV ──────────────────────────────────────────────────────────────────────────────┐
 │  app Fritizen01.Fritizen (page, Chromium 85)                                    │
 │   interface: js/state.js (store, key table) · js/main.js · js/ui/*.js · css/    │
 │   persistence: js/store.js (localStorage)    platform: js/platform.js           │
 │   engine: js/engine.js + js/engine/{svc,avplayer,tracks,net,keep,teletext,      │
 │           dvbsubs,subtitles}.js                                                 │
 │     ├─ worker js/engine.worker.js → js/core.js → wasm/channel_core.wasm         │
 │     └─ webapis.avplay ── GET /av.ts ──┐                                         │
 │        page ── POST /tune, GET /events, /{text,subs}.ts ──┐                     │
 │                                       ▼                   ▼                     │
 │  service Fritizen01.Relay (Node 12 in wrt-service): service/main.js, lib/*.js   │
 └──────────────────────────────────────┬──────────────────────────────────────────┘
          page: HTTP GET /dvb/m3u/*.m3u │ service: RTSP (TCP 554), RTP + RTCP (UDP)
                                        ▼
                                FRITZ!Box Cable
```

| part | files | does |
|---|---|---|
| interface store | `js/state.js`, `js/keys.js`, `js/readalong.js` (the text of "Mitlesen") | all interface state, the key table `KEYMAP` and the router, timers, what is stored and when; talks to the engine by messages only ([ui-store.md](ui-store.md)) |
| renderers | `js/main.js`, `js/ui/*.js`, `css/app.css`, `index.html` | draw the state, one render pass per animation frame ([ui-dom.md](ui-dom.md)) |
| platform layer | `js/platform.js` | the only place for `tizen.*`/`webapis.*` calls of the interface: key registration, screensaver, exit, page reload, visibility |
| persistence | `js/store.js`, `js/reset.js` | what the interface keeps, the list of all that is kept, and the reset (section 7) |
| real engine | `js/engine.js`, `js/engine/svc.js` (service start, watchdog, event stream), `avplayer.js` (AVPlay), `tracks.js` (PMT ↔ AVPlay tracks, display mode), `net.js` (HTTP), `keep.js` (the programme data kept across starts), `teletext.js` (reads the teletext of the channel on request), `dvbsubs.js` (reads the DVB subtitles while they are chosen), `subtitles.js` (the chosen subtitles, in time with the picture) | the engine contract ([engine-interface.md](engine-interface.md)) |
| teletext | `js/teletext/ttx.js` (decoder, page layout, page navigation), `js/teletext/top.js` (the service's tables of its pages and topics), `js/teletext/draw.js` (canvas) | turns the teletext packets of `/text.ts` into pages; runs in the page, idle unless the teletext screen (`js/ui/teletext.js`) is open or subtitles (`js/ui/subtitles.js`) are on ([engine-interface.md](engine-interface.md#teletext)) |
| DVB subtitles | `js/dvbsub/dvbsub.js` | the decoder: turns the packets of `/subs.ts` into pictures; written from ETSI EN 300 743; runs in the page while such subtitles are chosen ([engine-interface.md](engine-interface.md#real-engine)) |
| channel worker | `js/engine.worker.js`, `js/core.js`, `wasm/channel_core.wasm` (Rust, `channel_core/`) | builds the channel list from the M3U files and reads the programme data (now/next and the schedule) from the tables stream; channel logic ported from televido-fritz |
| relay service | `service/main.js` (Tizen entry), `service/lib/*.js` | RTSP client, RTP receive path, transport stream output, radio text from the audio, tune rules, clean-up, HTTP interface ([service-interface.md](service-interface.md)) |
| mock engine | `js/engine.mock.js` | the same contract with invented channels and timing, for the PC and the tests; not in the package |
| package | `Makefile`, `tools/pack.sh`, `config.xml`, `COPYING`, `NOTICE.txt`, `fonts/OFL-*.txt` | `make wgt` copies the app's files, takes the mock engine out and zips them in a fixed order; four privileges and a Content-Security-Policy ([security.md](security.md)); the licence texts go with it |
| channel logos | `js/logo-names.js` (channel name → file names at the box maker's server; in the worker), `js/picons.js` with `js/picons-table.js` (channel name → files of the picons collection; in the page), `js/logos.js` (ask, check, measure, cut, keep; in the page) | a logo in the channel tiles from the source chosen under "Senderlogos", none as delivered; asked for once in 30 days ([logos.md](logos.md)) |

`js/main.js` uses the real engine when `tizen` and `webapis.avplay` exist, the mock
otherwise (`?engine=real` or `?engine=mock` in the page URL overrides); in the package, which
has no mock, always the real one.

Who may ask the relay service, what the page may load, and the limits on everything that
comes from outside: [security.md](security.md).

## 3. One channel change, step by step

What happens when the viewer presses CH+ while a channel plays (code: `js/state.js`,
`js/engine.js`, `service/lib/service.js`; times measured on the TV with the default 1 s
buffer; [measurements.md §3](measurements.md#3-channel-change)):

1. **Interface.** The store moves to the next channel of the zap list and shows its
   infobar. It sends `tune` at once if the previous step is more than 350 ms ago; otherwise
   it waits 300 ms, so that quick presses end in one tune of the last channel. `ftv.last` is
   written.
2. **Engine, gap.** The engine answers `state tuning` at once. It sends tune requests to the
   service at least 2000 ms apart (box protection, section 4); a tune inside the gap waits,
   and a newer tune replaces it.
3. **Engine → service.** `POST /tune` with the channel's URL from the box's list and the tune
   options (`psi: 'pat'`, `latm: 'adts'`; section 5). At the same time the old
   AVPlay player is stopped and closed, after the interface has drawn; `stop()` blocks the
   page for 0.1–0.3 s, and the screen is black from here to the new picture.
4. **Service → box.** The service keeps its own gap between tunes (2 s on the TV), counted
   from the last SETUP or PLAY, also across its own restart. It sends TEARDOWN for the old
   session, then SETUP and PLAY for the new channel, and answers the page with a tune id. The
   box's part was 28–66 ms from the request.
5. **Service, stream.** The first RTP arrives. The service writes a PAT that names the tuned
   programme alone, passes the channel's PMT and elementary streams, rewraps AAC-LATM radio
   audio as ADTS (with a PMT of its own), and starts the player's stream at the next keyframe (video) or
   audio PES (radio). Its phases `waitPsi`, `waitKeyframe` and `playing`, and the stream
   facts (codecs, languages, picture format), reach the page over the event stream
   (`/events`); the engine forwards the phases as `state`. The stream began to flow
   0.15–1.04 s after the request.
6. **AVPlay.** The engine opens AVPlay on `http://127.0.0.1:8791/av.ts?tune=<id>` (a late
   connect for an old tune gets `410`), sets the buffer (1 s) and the display mode
   (automatic aspect ratio), and calls `prepareAsync`. When AVPlay is prepared, the engine
   matches AVPlay's audio tracks to the PMT and sends `tracks`; then `play()`. When the
   media clock first moves it sends `firstFrame` (with `zapMs`) and `state playing`.
   AVPlay's part, from the stream flowing to the running clock, was 1.2–2.2 s on Das Erste
   HD and up to 3.3–4.3 s on radio; it is the largest part of the change.
7. **Programme data.** Next to the AV stream the worker reads `/tables.ts` (PIDs 0, 16, 17,
   18, 20) for 11 s and sends `epg` for the channels of the multiplex: what runs now and the
   next 36 hours, the marks of each programme (subtitles, audio description, genre and the
   like) and the operator's channel numbers. What it has read is kept across starts, and
   "Programmdaten laden" in the menu reads all multiplexes in turn with the picture paused
   ([programme-data.md](programme-data.md)).
8. **While it plays.** The service sends `stats` and `signal` about once a second (bit rate,
   loss, continuity errors, delivery pauses; signal from the box's RTCP), and the engine adds
   AVPlay's holds to `stats`. On a radio channel that carries RDS the service reads the radio
   text out of the audio frames it passes on (`service/lib/radiotext.js`) and sends it when it
   changes; it reaches the radio screen as the engine's `radiotext` message. The service
   keeps the box session alive with OPTIONS every 25 s, and the page pings the service every
   3 s.

If a stage hangs: `prepareAsync` without an answer for 7 s, or a clock that has not moved 4 s
after `play()`, counts as a failed stage; the engine then opens a new player once on the open
session (`retryPrepare` 1), without asking the box again. Every tune that has not played
16 s after its `POST /tune` ends with an error (section 6). On the TV the second player played
the channel every time the run limit was met ([known-issues.md](known-issues.md), issue 1);
the prepare limit and the 16 s limit are tested on the PC with fakes only.

## 4. Box protection

The service and the engine keep the rules in [fritzbox.md](fritzbox.md#the-rules-a-client-must-keep):
a channel change only by TEARDOWN + SETUP + PLAY (re-tune by PLAY exists behind the switch
`retuneByPlay`, off, and has run only against the fake box); at least 2 s between tunes in
the engine and in the service on the TV (the service's own floor is 1.5 s), never less; one
stream per client address; one box address at a time, an IPv4 address of a home network (10.x, 172.16–31.x, 192.168.x,
169.254.x): the service accepts only channel URLs on the address it was told with `POST /box`
(192.168.178.1 until then), and a change of the address ends the session at the old one first;
keep-alive by OPTIONS with the Session header, never `GET_PARAMETER`; TEARDOWN on every way
out, and after a crash the service tears down the sessions it had open (kept in a file).
The box is looked for without trying addresses: one SSDP question for SAT>IP servers when a
channel list does not come (`POST /find`, [fritzbox.md](fritzbox.md#finding-the-box)), at
most one search in three seconds.

## 5. Defaults and options

Engine (`js/engine.js`, `DEFAULTS`; [engine-interface.md](engine-interface.md#real-engine)):

| option | default | meaning |
|---|---|---|
| `minTuneGapMs` | 2000 | least time between two tune requests; lower values count as 2000 |
| `bufferMs` | `{ fast: 1000, stable: 2000 }` | AVPlay's buffer per profile, kept within 1000–10000 ms |
| `svcTune` | `{ psi: 'pat', latm: 'adts', text: null }` | tune options sent to the service; `null` = the service's default (`box`, `pass`, `pass`). The player gets a PAT with the tuned programme alone and radio sound as ADTS |
| `retryPrepare` | 1 | players opened again on the open session after a failed prepare (0–3) |
| `prepareTimeoutMs`, `runTimeoutMs` | 7000, 4000 | limits of AVPlay's two stages |
| `tuneLimitMs` | 16000 | a tune that has not played this long after its `POST /tune` ends with an error |
| `tuneTimeoutMs`, `serviceLostFailMs` | 15000, 15000 | no answer to one `POST /tune`; a service away this long |
| `resumeDelayMs` | 0 | the last channel is tuned again this long after the app is visible again; 0 = right after the visibility handlers (a 400 ms timer fired only 1.1 s after the return on the TV) |
| `serviceEndWaitMs`, `serviceEndMaxMs` | 1500, 5000 | a service that said it ends counts as gone at the first ping without an answer this long after it said so, and after the second value in any case |
| `netPollMs`, `netResumeDelayMs` | 2000, 1500 | network loss: polling while down; re-tune after it is back |
| `tablesReadMs` | 11000 | how long the tables stream is read after a tune and per multiplex of a sweep ([programme-data.md](programme-data.md)) |
| `keep`, `keepLoadMs`, `keepEveryMs` | `true`, 1500, 300000 | keep the programme data across starts; the start waits this long for the kept data (later it is taken in when it comes); a new copy is stored at most this often |
| `sweepSlackMs`, `sweepMaxFails` | 6000, 3 | a sweep's multiplex whose reading has not ended this long after `tablesReadMs` counts as failed; the sweep ends after this many failures in a row |
| `earlyStart` | `true` | launch the service when the engine script loads |
| `defaultBox` | `192.168.178.1` | the box address (the FRITZ!Box factory default) |

Service (`service/lib/service.js`; [service-interface.md](service-interface.md#11-configuration)):
`minTuneGapMs` 1500 as its floor (the TV's entry `service/main.js` sets 2000), keep-alive
every 25 s, RTSP and connect timeouts 3 s, no RTP for 3 s or only empty packets for 1.5 s ends the tune (`NO_DATA`), PAT/PMT within
3 s, keyframe within 5 s (then the next video PES), a stall of 10 s while playing is fatal,
receive buffer 2 MiB asked for, output written every 40 ms, `retuneByPlay` false. Clean-up:
page silent 10 s, reader gone 4 s, no reader within 10 s; on the TV the service ends itself
after 15 minutes idle (`service/main.js`).

Interface settings (`js/state.js`, stored in `ftv.settings`), defaults: "Senderliste"
"Jeder Sender einmal", "Reihenfolge" "Wie die FRITZ!Box", "Radiosender" "Anzeigen",
"Senderlogos" "Aus", "Pfeiltasten ▲▼" "Umschalten", "Puffer"
"1 Sekunde" (also 2 and 3 s), "Technische Infos" off, box address empty (the engine then uses 192.168.178.1).
"Puffer" goes to the engine with `init`.

"Reihenfolge" "Sendernummern des Kabelnetzes" orders and numbers the lists as the cable
operator does ([engine-interface.md](engine-interface.md#data-types)). The order is made when
a list is loaded, never while a list is looked at or a number is typed. Channels are known by
their id everywhere, so the channel that plays, the last channel and the favourites stay.

## 6. Lifecycle and errors as implemented

| event | what Fritizen does |
|---|---|
| app start | the engine script launches the service at once; the page loads the box's lists through the worker; the stored settings, favourites, tab and last channel are read before the first render; the last channel is tuned (else the first) |
| hidden (Home, another app) | the engine stops in its own handler of the event (`POST /stop` → TEARDOWN, then AVPlay's `stop()`); page timers stop while hidden. How fast the tuner is free: [known-issues.md](known-issues.md), issue 11 |
| visible again | right after the visibility handlers the last channel is tuned again, unless the interface sent `stop` or `tune` meanwhile; on the TV it played 2.1–3.0 s after the return |
| held Back (Smart Remote) | the TV ends the app at once; the end arrives as `visibilitychange`, which stops playback as on hide; the service ends itself 15 minutes later |
| "Beenden" in the menu, or an EXIT key of another remote | the exit question, then the app ends itself |
| "Zurücksetzen" in the settings | after a question the stream ends, everything kept is removed and the page is loaded again ([section 7](#reset-to-the-delivery-state)) |
| service stops answering | two failed pings (every 3 s) or 12 s without an event line: `state tuning`, the player is closed, the service launched again and the channel tuned again; no answer for 15 s ends the tune with `BOX_UNREACHABLE` |
| service ends itself (`POST /quit`, its idle exit) | it says so on its event stream; the engine takes that as a lost service, not as the end of the tune: answers with the old start time do not count, and once it is gone (`serviceEndWaitMs`, `serviceEndMaxMs`) a new one is launched and the channel tuned again. On the TV the old service answers for about a second more, and the picture came back 4.5 s after the quit |
| page gone without a stop | the service ends the box session by itself (page silent 10 s, reader gone 4 s) |
| network loss | `NETWORK_DOWN` only when the platform reports no network and the service reports no data or no box; polled every 2 s; the channel is tuned again 1.5 s after the network is back |
| screensaver | switched off while a channel is tuning or playing in the foreground, given back otherwise |

Errors (codes of the engine, German texts of the interface in `js/state.js`):

| code | when | title shown | OK |
|---|---|---|---|
| `TUNERS_BUSY` | the box answers 503 (never seen in a test) | "Alle Empfänger der FRITZ!Box belegt" | try again, end the app |
| `NO_CHANNEL_LIST` | the list URL did not return an M3U (for example a login page) | "Keine Senderliste" | open settings |
| `DVBC_UNAVAILABLE` | lists missing or empty | "Kabelempfang nicht verfügbar" | open settings |
| `BOX_UNREACHABLE` | HTTP or RTSP failed or timed out; the service does not answer; no answer to the tune within 16 s | "FRITZ!Box nicht erreichbar" | try again, open settings, end the app |
| `NETWORK_DOWN` | see above | "Keine Netzwerkverbindung" | – (continues by itself) |
| `UNKNOWN_CHANNEL` | a tune for a channel id that is not in the current list | "Sender nicht gefunden" | – |
| `SCRAMBLED` | the channel is encrypted | "Sender verschlüsselt" | – |
| `NO_DATA` | no data from the box, no PMT with the channel's PIDs (the placeholder entry "Service 11000"), a long stall, the session ended, or the box still silent at the tune limit | "Kein Empfang"; for an entry the box lists without a name ("Service" and a number) "Kein Programm unter diesem Eintrag" | try again, end the app; for an entry without a name – |
| `UNSUPPORTED_FORMAT` | AVPlay did not prepare or never ran, also after the retry, or no running picture at the tune limit | "Format nicht unterstützt" | – |

"Try again" also happens by itself, after a countdown in the button that grows with every
attempt ([ui-store.md](ui-store.md#behaviour-notes)). Where OK has no action, the hint says
that ▲ ▼ or ◄ choose another channel and Back closes the message. The settings action opens
the settings, whose first row is the box address.

## 7. What is stored

| where | name | what | after a reset |
|---|---|---|---|
| `localStorage` | `ftv.settings` | the nine settings, the box address (typed or found) among them | removed |
| | `ftv.favs` | the favourites | removed |
| | `ftv.last` | the last tuned channel | removed |
| | `ftv.tab` | the list ▲ ▼ go through | removed |
| | `ftv.probe` | a trial value, removed again at every start | removed |
| | `ftv.relay.key` | the page's key for the relay service, 48 hex digits, plain text ([security.md](security.md#the-relay-service)) | removed, when the service has forgotten it too |
| | other `ftv.…`, `q1.…` | left by a measurement package, which is installed under the app's id, or by another version of the app | removed |
| IndexedDB | `fritizen-epg` | the programme data and the channel numbers of the cable network ([programme-data.md](programme-data.md#4-what-is-kept-across-starts)) | removed |
| | `fritizen-logos` | the logos' pictures, and for which channels there is none ([logos.md](logos.md#5-from-a-candidate-to-a-tile)) | removed |
| relay service, memory | | box address, the page's key, the current and the last tunes, stream facts, last error, last search, log | forgotten |
| | | time of the last tune, tune counter | **stays**: the gap between two tunes holds across a reset |
| relay service, file | `fritizen-relay-sessions.json` | time of the last tune, box sessions that may still be open | **stays**, for the same reason; an ended session is not in it ([service-interface.md §8](service-interface.md#8-self-clean-up)) |
| page and worker, memory | | everything else | gone with the page |

Cookies, `sessionStorage`, the Cache API and Tizen's own stores are not used. The names in
`localStorage` and IndexedDB are listed once in the code, `FTV.store.KEPT` in `js/store.js`.

The formats, when each is written, how stored channels are found again after a new scan of the
box, and what happens with bad content: [ui-store.md](ui-store.md#what-is-stored). What the TV
keeps across which events: [known-issues.md](known-issues.md), issue 13.

### Reset to the delivery state

The settings row "Zurücksetzen" removes all of it after a question (`js/reset.js`; the dialog
in [ui-store.md](ui-store.md#behaviour-notes)). In this order:

1. The store stands still: no key, engine message, timer or visibility change does anything, and
   the storage wrapper takes no more writes. The logo loader stops.
2. The engine ends the stream as on every stop (TEARDOWN), closes the player, the worker and its
   listeners, and empties and closes the programme database. When none of its requests is under
   way any more, it sends the service `POST /reset`
   ([service-interface.md](service-interface.md#post-reset)). Nothing is sent after that: a
   request with the old key would make it the service's key again.
3. The two databases are emptied by the code that uses them, then deleted. Either is enough.
4. The `localStorage` keys are removed.
5. The page is loaded again and starts as after an installation.

The page is loaded again, not set back in place, because the state of the engine, the worker,
the logo loader and the store is spread over many closures: a new page has none of it for
certain, and its first tune takes the normal way of a start. The service goes on running, so
its gap of 2 s between two tunes covers the reset.

Every step has a time limit and none stops the others. What could not be removed is named in the
dialog, and OK loads the page again: what is left is whole and is used on. The relay key stays
when the service did not confirm: a running service that still holds the old key would refuse a
new one for up to 15 minutes. When no service answers at all, there is nothing to forget. When
the page does not load again within 5 s, the dialog asks to end and open the app.

## 8. What is tested where

- **On the PC with fakes** (`make test`, `make test-service`, `make check`): the parts in the
  table below. Nothing in the tests or the desktop runs loads from the internet or needs a
  box; tests that use broadcast recordings are skipped where there are none.
- **On the PC in headless Chromium** ([development.md](development.md#3-checks)): the
  measurement packages that run on the TV, against a fake TV and a fake box.
- **On the TV** (unattended runs and checks by a viewer; figures in
  [measurements.md](measurements.md)): channel changes, among them 20 at 2 s apart and 100
  across 19 multiplexes; the run limit and the retry on a real fault; radio sound, buffer
  sizes, processor load and memory; service start, quit and restart, hide and return,
  keep-alive; hours of use, up to 9.5 in one go; a load of all multiplexes and the kept
  programme data; the search for the box; the logos from their server; the
  Content-Security-Policy and the service's guards. A viewer has looked at every screen, the
  Home key and a held Back with a channel playing, the reset, and what survives an app end and
  a package replacement.
- **Not checked on the TV**, or only in part: [known-issues.md](known-issues.md), above all
  its issues 4, 13 and 14, and [measurements.md §11](measurements.md#11-not-measured).

| on the PC | tests |
|---|---|
| store and router with the mock engine; every function reached with the six base keys | `test/state.test.js`, `test/reach.test.js` |
| the real engine against a fake TV (AVPlay, service): tune flow, time limits, lifecycle, network loss, errors | `test/engine.*.test.js`, among them `engine.limits`, `engine.lifecycle`, `engine.errors` |
| a channel module that stops, oversized input | `test/engine.crash.test.js`, `test/engine.limits.test.js` |
| what is stored; the reset with the whole app, and a guard that no code keeps something the reset does not know | `test/persistence.test.js`, `test/reset.test.js`, `test/reset.guard.test.js`, `service/test/reset.test.js` |
| the worker and `channel_core`; marks and channel numbers | `test/engine.worker.test.js`, `test/core.*.test.js`, `cargo test` |
| the sweep and the kept programme data, against the relay service on a fake box | `test/engine.sweep.test.js` |
| the service against a fake box: tune rules, clean-up, failures, LATM rewrap, timing; who may ask | `service/test/`, `service/test/guard.test.js` |
| teletext: decoder, TOP tables, the service's stream, both engines, the screen | `test/teletext.test.js`, `test/teletext.top.test.js`, `service/test/textstream.test.js`, `test/engine.teletext.test.js`, `test/ui.teletext.test.js` |
| subtitles from the stream to the canvas, when one is due, the search for their pages | `test/subtitles.test.js`, `test/subtitles.timing.test.js`, `service/test/ttxpages.test.js` |
| "Mitlesen": the running text, the next subtitle ahead, the picture's place, the store, the renderer | `test/readalong.test.js` |
| DVB subtitles: the decoder (against FFmpeg's result for the recordings), the service's stream, the way to the canvas | `test/dvbsub.test.js`, `service/test/subsstream.test.js`, `test/dvbsubs.test.js` |
| radio text: from the audio frame to the event, both engines, the screen | `service/test/radiotext.test.js`, `test/engine.radiotext.test.js`, `test/ui.u4a.test.js` |
| the logos' file names, the loader's rules, the tiles | `test/logos.test.js` |
| the language level: ES2017 and Chromium 76 for the page, ES2019 and Node 12 for the service | `make check` |

## 9. Design decisions

What each decision rules in or out, and why. The numbers are stable.

**The code**

| # | decision | reason |
|---|---|---|
| D1 | Licence GPL-3.0-or-later; an SPDX header in every source file; files derived from televido-fritz keep its copyright lines. | The channel logic comes from televido-fritz, which has this licence. |
| D2 | The interface is plain JavaScript: no framework, bundler or transpiler; classic scripts under the global `FTV`, each also exported for Node tests; ES2017 (no `?.`, no `??`). `make check` enforces it. | What is in the tree is what runs on the TV; the language level is that of D3's browser. |
| D3 | The baseline is Tizen 6.0, Chromium 76: no CSS `inset`, no flexbox `gap`; animations only on `opacity` and `transform`. `make check` enforces `inset` and `gap`. No port to older sets. | The channel module needs Chromium 75; what older sets would take is in [samsung-tizen.md §12](samsung-tizen.md#12-other-model-years-desk-study-nothing-measured). |
| D5 | All overlays are in the DOM from the start and are shown and hidden by class; text is written as text, never as markup; rows are fixed in number and recycled; the focus bar is one element moved by `translateY` ([ui-dom.md](ui-dom.md)). | No markup is built while a key is handled, and nothing from the broadcast can become markup. |
| D6 | Fonts are in the package: Inter variable 400–700, JetBrains Mono 500; icons are inline SVG. | The page loads no style or font from outside. |
| D7 | Interface and engine talk only by messages, and a mock engine keeps the same contract ([engine-interface.md](engine-interface.md)). | The interface runs and is tested on a PC, without TV and box. |
| D9 | The channel logic of televido-fritz is the Rust module `channel_core` (`wasm32-unknown-unknown`). | It exists and is tested; the page gets it as WebAssembly in a worker. |

**Playback and the box**

| # | decision | reason |
|---|---|---|
| D8 | The TV is on Wi-Fi, and no other hardware is needed. Loss statistics are always collected; the buffer is 1 s whatever the connection, and after 20 lost packets in one tune the app suggests a larger one once. | Wi-Fi is the normal case for a TV. The buffer size did not decide the short holds of the picture ([measurements.md §4](measurements.md#4-buffer-holds-and-the-audiovideo-skew)). |
| D11 | Every channel takes the relay in the app with AVPlay (section 1); there is no second route for some of them. | It plays every stream type of the box at a moderate load, about a quarter of the TV's processor at most on average. The slower channel change is its price. |
| D12 | 2 s between two channel changes, fixed: no setting. Nothing shorter, and no re-tune by PLAY on the open session, without the agreement of whoever owns the box. | A box restarted once after two such re-tunes 0.19 s apart; whether they caused it is not proven. 20 changes 2 s apart went well ([fritzbox.md §5](fritzbox.md#5-changing-channels-the-box-restart-and-the-2-second-rule)). |
| D13 | The player gets a PAT with the tuned programme alone (`psi: 'pat'`), on every channel and not only where a multiplex has more than 32 programmes. | AVPlay finds no programme behind the 32nd ([measurements.md §5.4](measurements.md#54-radio-stations-that-do-not-play)). One way for all channels is tested by every use of the app and needs no limit that was seen on one TV only. |

**Channels and programme data**

| # | decision | reason |
|---|---|---|
| D14 | An address where no box answers keeps the channel list that was loaded before (known issue 7). | The channels of that list go on playing from their own box. |
| D15 | The box's entries without a name ("Service" and a number) stay in the list and have a message of their own (known issue 6). | The list is the same on every box and network. |
| D16 | What every watched multiplex brings is kept across starts; all multiplexes are read only on request, with the picture paused. Nothing is read by itself ([programme-data.md](programme-data.md)). | The box gives one device one stream, so reading another multiplex takes the picture away or holds a receiver nobody asked for. |
| D17 | "Senderlogos" has three values: off (as delivered), the box maker's logos on white, the picons collection on dark. Each asks its own server only. No logo is in the package, none is recoloured, no file is pinned by a checksum: rules say what a file may be ([logos.md](logos.md)). | The user decides whether anything goes to the internet and to whom. A logo that is replaced or withdrawn at its source is so on the TV without a new version, so the app needs little care. |
| D18 | Favourites follow the order of the channel list and have none of their own. A single favourite does not narrow what ▲ ▼ go through. | The favourites are meant to be a short list; a list of one is nothing to go through. |
| D19 | In the operator's order, channels without a number get numbers of the app's own from 801. | They stand behind the operator's as a rule and can be entered with three digits (known issue 26). |

**The interface**

| # | decision | reason |
|---|---|---|
| D4 | The look follows a design mockup (not in the repository): its colours ([ui-dom.md §6](ui-dom.md)) and one light focus bar per screen. No invented values are shown: the technical page has measured values only ("–" until there is one), and the infobar names audio, subtitles and teletext once the channel's tracks are known. | A screen shows only what the app knows. |
| D10 | Interface text is German and plain. Technical terms and values are on a page of their own ("Technische Infos"), off as delivered. Code, comments and documents are English. | The normal screens are for anyone who watches TV. |
| D20 | Every function is reachable with ▲ ▼ ◄ ► OK and Back; other keys are shortcuts ([tasten.md](tasten.md), `test/reach.test.js`). | The Smart Remote has few keys; digits and colours come only from an on-screen pad of the TV. |
| D21 | Teletext opens at page 100 every time, and Back closes it instead of going back through the pages. The button to the contents is "Übersicht" on a channel with TOP tables and "Index" elsewhere. | One key leads back to the picture. |
| D22 | Subtitles are off after every change to another channel. DVB subtitles stand before teletext subtitles in the row "Untertitel". | A choice names a stream of one channel and means nothing on the next. DVB subtitles come with the broadcaster's own placing and colours. |
| D23 | An error message that tries again by itself stops its countdown under an open overlay and begins the same step again when it is back. | No new attempt starts behind a screen the viewer is using. |
| D24 | "Zurücksetzen" removes everything the app keeps ([section 7](#reset-to-the-delivery-state)). | One way back to the first start, for a new box or a new owner of the TV. Nothing changes at the box. |
| D25 | "Mitlesen" makes the picture smaller instead of lying over it, and shows the next subtitle early unless the viewer turns that off. | The text covers nothing, and a subtitle that comes 1 to 2.4 s early can be read in peace; someone who listens as well may not want to know it before it is said. |

Accepted limits: [known-issues.md](known-issues.md), issues 2 (channel change), 11 (release of
the tuner), 18 (memory), 19 (start) and 20 (steps of the lists).

### Names in files, tests and comments

| name | stands for |
|---|---|
| route A, B, B′, S | the ways to play a channel in section 1 |
| S1–S4 | experiments: S1 the box's RTSP behaviour (`spike/rtsp/`), S2 UDP reception on the TV from WebAssembly, S3 the WASM Player, S4 the relay inside the TV with AVPlay |
| C1, E1, E2 | `channel_core`, the relay service, the engine in the app |
| E3 | engine and service together in test pages on the TV (`dev/e3/`) |
| U4a, U4b | the interface's renderers (`test/ui.u4a.test.js`, `test/ui.u4b.test.js`) |
| U6–U10 | the interface: U6 and U7 its timing on the TV, U8 plain wording and the technical page, U9 the Smart Remote's keys (`dev/u9/keytest/`), U10 the list ▲ ▼ go through |
| Q1 | the measurements with the app itself (`dev/q1/`) |

## 10. Reference documents

| document | contents |
|---|---|
| [engine-interface.md](engine-interface.md) | messages between interface and engine, error codes, the real engine's behaviour and options, the mock |
| [service-interface.md](service-interface.md) | every endpoint, event, error and option of the relay service, the tune rules, how the page uses it |
| [ui-store.md](ui-store.md) | the store, its methods and state, the key table, what is stored |
| [ui-dom.md](ui-dom.md) | the DOM contract of the interface, design tokens, CSS baseline |
| [logos.md](logos.md) | the channel logos: source, file names, loading, the tiles, what leaves the home network |
| [programme-data.md](programme-data.md) | programme data: what is read, kept and loaded on request |
| [security.md](security.md) | what is guarded and how, and what is left open |
| [measurements.md](measurements.md) | what was measured on the TV, and the targets |
| [fritzbox.md](fritzbox.md), [samsung-tizen.md](samsung-tizen.md) | what the box and the TV do, for readers outside the project |
| [known-issues.md](known-issues.md) | what is known to be wrong, missing or unchecked |
| [development.md](development.md) | building, the checks, installing, runs on the TV, releases, working rules |
| [PLAN.md](PLAN.md) | what is open and what may come |
| [tasten.md](tasten.md) | the key overview for users (German, generated from `KEYMAP`) |
| `channel_core/README.md`, `service/README.md` | the Rust module and the service's files and tests |
