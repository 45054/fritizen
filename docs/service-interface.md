# Relay service interface

The contract of the relay service (`service/`; why there is one:
[architecture.md](architecture.md)). The service runs inside the TV's service process
(Samsung's shared `wrt-service`, Node 12.16.3). It tunes the FRITZ!Box by RTSP, receives
the channel as RTP over UDP, and offers it as an endless transport stream on
`http://127.0.0.1:8791` to the TV's player (AVPlay). The page controls it over the same
address. This document describes every endpoint, event, error and option **as implemented**
in `service/lib/httpapi.js` and `service/lib/service.js`. The engine (`js/engine/svc.js`) is
written against it.

The same code runs on the TV (entry `service/main.js`), on the PC (`service/cli.js`) and in
the tests (`service/test/`); the files and the tests are listed in `service/README.md`.

## Contents

1. [Conventions](#1-conventions)
2. [Endpoints](#2-endpoints)
3. [Phases](#3-phases)
4. [Event stream](#4-event-stream)
5. [Errors](#5-errors)
6. [The transport streams](#6-the-transport-streams)
7. [Tune rules](#7-tune-rules)
8. [Self clean-up](#8-self-clean-up)
9. [How the page uses the service](#9-how-the-page-uses-the-service)
10. [Detecting a dead service](#10-detecting-a-dead-service)
11. [Configuration](#11-configuration)
12. [Mapping to the engine interface](#12-mapping-to-the-engine-interface)

## 1. Conventions

- **Address.** `http://127.0.0.1:8791/` (`DEFAULT_PORT`). The listener is bound to the
  loopback address only (option `listen`, [§11](#11-configuration)).
- **JSON.** Every answer except the transport streams and the event stream is
  `application/json; charset=utf-8`, with `Cache-Control: no-store` and an `ok` field.
  A failure is `{ "ok": false, "error": { "code": "<CODE>", "detail": "<text>" } }`.
  Some failures add fields (`tuneId`, `timing`). `detail` is technical text for the
  diagnostics overlay and is not meant to be shown as is.
- **Times.** `t`, `at`, `since`, `startedAt`, `now` are milliseconds since the Unix epoch
  (wall clock of the TV). The values in `timing` are milliseconds since the tune request
  (monotonic clock, 0.1 ms resolution). The exceptions are `teardownPrevMs` and
  `gapWaitMs`, which are durations.
- **Requests with a body** (`POST /tune`, `/box`, `/find`, `/stop`, `/reset`, `/quit`) take a JSON object of at most
  16 KiB. The `Content-Type` is not checked. Send `text/plain`: that keeps the request
  "simple" for CORS, so no preflight is needed. An empty body counts as `{}`.
- **Who may ask.** Four checks, in this order, before a request reaches its path
  ([docs/security.md](security.md) says against what):
  1. *The sender.* A listener on another address than loopback serves this host only, unless
     `allowRemote` is set (PC tool). Otherwise `403 FORBIDDEN`.
  2. *The `Host` header.* Its name must be `127.0.0.1`, `localhost`, `[::1]` or the listener's
     own address (the port is not looked at; with `allowRemote` any name passes). Otherwise
     `403 FORBIDDEN_HOST`. A page on some web site whose name was pointed at `127.0.0.1`
     sends that site's name here.
  3. *The `Origin` header.* Requests without one (AVPlay, the PC tool, curl) and requests from
     the app's own page (`Origin: null` or `Origin: file://`, configurable as `allowOrigins`)
     pass. Every other origin gets `403 FORBIDDEN_ORIGIN`.
  4. *The page's key.* With the option `key` set, every request except `OPTIONS` carries the
     query parameter `k=<key>`: 16 to 64 characters of `A–Z a–z 0–9 _ -`. With `key: 'claim'`
     (`main.js` on the TV) the first request with a well-formed key makes it the key of this
     service process; from then on only that key passes. A missing, malformed or other key
     gets `403 FORBIDDEN_KEY`. The page makes its key once (24 random bytes, in the app's own
     storage) and puts it on every request, on the event stream and on the stream
     addresses (the player's too). Without the option (the default: PC tool, tests) no key is
     asked for and `k` is ignored.

  A refused request is counted and written to the log, at most five times a minute.
- **CORS.** An answer to a request with an allowed `Origin` carries
  `Access-Control-Allow-Origin: <that origin>` and `Vary: Origin`; no answer carries `*`.
  `OPTIONS` on any path answers `204` with
  `Access-Control-Allow-Methods: GET, POST, HEAD, OPTIONS`,
  `Access-Control-Allow-Headers: Content-Type` and `Access-Control-Max-Age: 600`.
- **Limits.** At most 32 open connections per listener (`maxConnections`). A request body
  has to be complete within 10 s. A second request sent on a connection behind a stream or
  event-stream request closes that connection. `HEAD /events` answers the headers and takes
  none of the event-stream places.
- **"Heard from the page".** Control requests (`/ping`, `/status`, `/facts`, `/log`,
  `/timing`, `/describe`, `/tune`, `/box`, `/find`, `/stop`, `/reset`, `/quit`) count as a sign of life from the page
  ([§8](#8-self-clean-up)). `/events`, `/av.ts`, `/tables.ts`, `/text.ts` and `/subs.ts` do not.

## 2. Endpoints

| method | path | answer |
|---|---|---|
| GET | `/ping` | liveness, phase, current tune id, box address |
| GET | `/status` | everything, for diagnostics |
| GET | `/facts` | stream facts of the current tune |
| GET | `/log` | the last 300 log lines |
| GET | `/timing` | timing of the current tune as the service sees it (for measurements) |
| GET | `/describe` | the streams the box serves now (sessionless DESCRIBE) |
| GET | `/events` | event stream (NDJSON, chunked) |
| GET, HEAD | `/av.ts` | the channel's transport stream |
| GET, HEAD | `/tables.ts` | the tables stream (PIDs 0, 16, 17, 18, 20) |
| GET, HEAD | `/text.ts` | the channel's teletext packets |
| GET, HEAD | `/subs.ts` | the channel's DVB subtitle packets |
| POST | `/box` | set the box address |
| POST | `/find` | ask the home network for the box |
| POST | `/tune` | tune a channel |
| POST | `/stop` | end the box session |
| POST | `/reset` | end the session and forget what is held of the page and of what was played |
| POST | `/quit` | end the session and the service |
| OPTIONS | any | CORS preflight, `204` |

Any other path answers `404 NOT_FOUND`. A known path with another method answers
`405 METHOD_NOT_ALLOWED`. An exception inside the handler answers `500 INTERNAL`.

### GET /ping

The cheapest sign of life. `startedAt` changes when the service was restarted, and with
it every tune of the old instance is gone. `box` is the box address in use
([POST /box](#post-box)). A service started anew reports the default `192.168.178.1`.

```
GET /ping
200 {"ok":true,"service":"fritizen-relay","version":"1.0.0","startedAt":1797618904744,"now":1797618904850,"phase":"idle","tuneId":null,"box":"192.168.178.1"}
```

### POST /box

Body: `{ "box": "<IPv4 literal>" }`. Sets the box address: the host the accepted channel URLs
must name ([§7](#7-tune-rules)) and the address the RTSP requests go to. The service starts
with `192.168.178.1` (option `box`, [§11](#11-configuration)). The address is not kept: a
service started anew has the default again until it is told otherwise.

- `box` must be an IPv4 literal (`a.b.c.d` without leading zeros; no host name, no IPv6) in a
  private range: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` or `169.254.0.0/16`.
  Loopback and public addresses are refused. The address comes from the caller, and the
  service must never be usable to reach a host on the internet.
- **The address in use.** The answer comes at once with `"changed": false`. Nothing else
  happens, and an open session stays open.
- **Another address.** Everything of the old box ends first, by the same path as
  `POST /stop`: a tune that waits for its slot gets `409 SUPERSEDED`, an open session gets
  its TEARDOWN at the old address, and the phase becomes `idle` with reason
  `"box address changed"`. Then the address is switched, and the sessions that the session
  file keeps for the new address are torn down ([§8](#8-self-clean-up)). Only then does the
  answer go out, with `"changed": true`. The log gets one line per change.
- **Requests during a change** wait until it is answered. A `tune` is then checked against the
  new address (a URL of the old address gets `400 BAD_TARGET`), and several tunes coalesce as
  usual: the last one wins. A `box` request also waits and is then handled as above. A `stop`
  is handled as usual.
- **The tune rules hold across the change** ([§7](#7-tune-rules)): the first SETUP at the new
  address also waits until the tune gap has passed since the last SETUP or PLAY at the old
  one.

| status | body | when |
|---|---|---|
| 200 | `{ ok: true, box, changed: true }` | the address was changed |
| 200 | `{ ok: true, box, changed: false }` | the address was already in use |
| 400 | `BAD_REQUEST` | body not a JSON object, `box` missing or not a string |
| 400 | `BAD_BOX` | `box` is not an IPv4 literal, or not in a private range |
| 503 | `SHUTTING_DOWN` | the service is ending (also when it starts to end during the change; the address is then not switched) |

```
POST /box  {"box":"192.168.0.1"}
200 {"ok":true,"box":"192.168.0.1","changed":true}

POST /box  {"box":"192.168.0.1"}
200 {"ok":true,"box":"192.168.0.1","changed":false}

POST /box  {"box":"fritz.box"}
400 {"ok":false,"error":{"code":"BAD_BOX","detail":"box address \"fritz.box\" is not an IPv4 literal (a.b.c.d without leading zeros; no host name, no IPv6)"}}

POST /box  {"box":"8.8.8.8"}
400 {"ok":false,"error":{"code":"BAD_BOX","detail":"box address 8.8.8.8 is not in a private range (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16)"}}
```

### POST /find

Asks the home network once which FRITZ! devices serve DVB-C, without scanning it: one SSDP
question (M-SEARCH for `urn:ses-com:device:SatIPServer:1`) to the multicast address
239.255.255.250:1900, sent twice 350 ms apart, and the answers that come back to the asking
socket ([fritzbox.md §1](fritzbox.md#finding-the-box)). No body is needed (`{}`). Nothing is
changed: the caller names the address it wants with [POST /box](#post-box).

| status | body | when |
|---|---|---|
| 200 | `{ ok: true, found: [{ host, name }], ms, sent, answers, refused, box, cached }` | the search ran. `found`: the boxes, by address, at most 8; `sent`: questions that left (0 to 2); `answers`: datagrams that came; `refused`: those not taken; `box`: the address in use |
| 200 | `{ ok: true, found: [], …, off: true }` | the service runs without the option `find` (PC tool, tests): nothing was sent |
| 400 | `BAD_REQUEST` | a body that is not a JSON object |
| 502 | `FIND_FAILED` | no question could be sent (no network) |

- An answer counts when it is `HTTP/1.1 200` with that search target, its `Server` names AVM
  or FRITZ!, and its `Location` holds an IPv4 literal of a private range that is the address
  the datagram came from. `name` is the `Server` text up to ` UPnP/` (at most 40 printable
  characters), for example `FRITZ!Box 6690 Cable`.
- The search ends 300 ms after the first box answered, else after `findWaitMs` (1.5 s).
- Requests that come while a search runs get its result. A request within `findKeepMs` (3 s)
  of a search's end gets that result again with `cached: true`: a page cannot make the TV
  ask in a loop.

```
POST /find  {}
200 {"ok":true,"found":[{"host":"192.168.178.1","name":"FRITZ!Box 6690 Cable"}],"ms":306,"sent":1,"answers":1,"refused":0,"box":"192.168.178.1","cached":false}
```

### POST /tune

Body: `{ "url": "<rtsp url>", "mode": "av" | "tables", "force": true | false,
"psi": "box" | "pat" | "patpmt", "latm": "pass" | "adts" | "adts2", "text": "pass" | "drop",
"fill": "off" | "null1" | "null2" | "null4" | "es1" | "es2" | "es4", "reuse": "only" }`.

- `url` is required: the channel's URL as the box's M3U list gives it
  (`rtsp://192.168.178.1:554/?avm=1&freq=…&pids=…`). See
  [§7](#7-tune-rules) for which URLs are accepted. Its host must be the box address in use
  ([POST /box](#post-box)). A tune that comes while the box address changes waits for the
  change and is then checked against the new address.
- `mode` is optional, default `"av"`. `"tables"` tunes the multiplex with only
  `pids=0,16,17,18,20` (EPG sweep) and offers only `/tables.ts`. A URL whose PIDs are all
  table PIDs is a tables tune by itself.
- `force` is optional. Without it, the same URL and mode while that tune is open (and not
  in `error`) is answered at once with `"reused": true`, and nothing goes to the box.
  `force: true` tunes again (TEARDOWN + SETUP + PLAY, under the tune gap of [§7](#7-tune-rules)).
- `psi` is optional, default `"box"` (option `psi`): which PAT and PMT the AV stream carries.
  `"box"`: the box's PAT (every programme of the multiplex) and the channel's PMT as they
  come. `"pat"`: a PAT of the service's own that names only the tuned programme (same
  `transport_stream_id` and version as the box's). `"patpmt"`: that PAT and a PMT that lists
  only the streams passed on (no data streams). The own tables carry their own continuity
  counters; a reader's PAT/PMT copies continue them.
- `latm` is optional, default `"pass"` (option `latm`): what happens to AAC in LATM/LOAS
  (stream type 0x11, DVB radio). `"pass"`: passed on unchanged. `"adts"`: rewrapped as ADTS
  (stream type 0x0F in a PMT of the service's own; PTS, PCR position and continuity
  preserved; `service/lib/latm.js`). `"adts2"`: the same with the ADTS ID bit for MPEG-2 AAC.
  A stream that cannot be rewrapped (no LOAS sync word or no StreamMuxConfig in 4 PES, or an
  unsupported configuration) falls back to `"pass"` with a log line and a new PMT version.
  The service's default is `"pass"`; the engine asks for `"adts"` with every tune, because
  AVPlay plays radio sound only rewrapped ([measurements.md §5.1](measurements.md#51-radio-sound-latm-passed-on-or-rewrapped-as-adts);
  [engine-interface.md](engine-interface.md#real-engine), `svcTune`).
- `text` is optional, default `"pass"` (option `text`): teletext and DVB subtitles, which
  AVPlay does not draw (the app reads them from `/text.ts` and `/subs.ts`). `"pass"`: passed
  on. `"drop"`: the PIDs of the PMT's teletext streams
  (stream type 0x06 with descriptor 0x56, VBI teletext 0x46) and DVB subtitle streams (0x59)
  are left out of `/av.ts`, and the AV stream carries a PMT of the service's own without them
  (same program, version and PCR PID; with `psi: "box"` the box's PAT stays). A PID that
  carries the PCR or that another PMT entry also names is kept. A channel without such streams
  is not changed at all (the box's PMT, no own PMT). `/tables.ts` is not affected. The SETUP's
  `pids=` stay as the URL gives them, so the box still sends those packets and nothing extra
  goes to the box: the saving is in what the service writes and in what AVPlay demuxes (on the
  recordings 2.7–4.1 % of the received TS packets; on the PC the per-packet loop takes 0.4 ms
  instead of 0.35 ms per second of Das Erste HD). It brought no gain on the TV
  ([measurements.md §6.4](measurements.md#64-leaving-out-the-teletext-and-subtitle-pids-text-drop)),
  so the default is `"pass"` and the engine sends no `text` option.
- `fill` is optional, default `"off"` (option `fill`): bytes without content that each reader of
  `/av.ts` gets ahead of the first picture, 1, 2 or 4 MiB (`service/lib/fill.js`). `"null…"`: TS
  null packets (PID 0x1FFF) between the reader's PAT/PMT copies and the start packet. `"es…"`: zero
  bytes inside the video stream, between the first PES header and its first start code, where H.264
  and MPEG-2 video allow them; a radio channel, or a start without a keyframe, gets none. The
  stream after it is unchanged, continuity counters included, and decodes to the same pictures.
  Nothing extra goes to the box. For the measurement whether AVPlay then prepares sooner
  ([dev/e3/RUN.md](../dev/e3/RUN.md#start-filling)); the engine sends no `fill`.
- `reuse` is optional. `"only"`: answer `reused` if exactly this tune (URL, mode, `psi`,
  `latm`, `text`, `fill`) is open, else `409 NOT_OPEN`; never a request to the box. For the engine's
  retry after a player failure. A tune with other `psi`, `latm`, `text` or `fill` than the open
  one is a new tune.

The answer comes when the box has answered PLAY (or when the tune failed or was
replaced). At that moment the phase is usually `waitPsi`. Open the stream now
([§6](#6-the-transport-streams)); the bytes start at the first keyframe.

| status | body | when |
|---|---|---|
| 200 | `{ ok: true, tuneId, mode, url, sessionId, streamId, phase, timing, psi, latm, text, textDropped, fill }` | tuned |
| 200 | `{ ok: true, tuneId, reused: true, mode, url, phase, psi, latm, text, textDropped, fill }` | the same tune is open |
| 400 | `BAD_REQUEST` | body not a JSON object, `url` not a string, bad `mode`, `psi`, `latm`, `text`, `fill` or `reuse` |
| 400 | `BAD_TARGET` | the URL is not a channel on the box address in use ([§7](#7-tune-rules)) |
| 409 | `SUPERSEDED` (+ `tuneId`) | a newer `tune` or `stop`, or a change of the box address, came first ([§7](#7-tune-rules)) |
| 409 | `NOT_OPEN` (+ `phase`) | `reuse: "only"` and this tune is not open |
| 502 | `BOX_UNREACHABLE`, `TUNERS_BUSY`, `NO_DATA` (+ `tuneId`, `timing`) | the box did not tune ([§5](#5-errors)) |
| 503 | `SHUTTING_DOWN` | the service is ending |

`url` in the answer is the canonical form: port written out, path `/`, keys in the order
given, `pids` replaced for tables mode. `timing` holds `method` (`"TEARDOWN + SETUP + PLAY"`
or, behind `retuneByPlay`, `"PLAY on the open session"`), `teardownPrevMs` (TEARDOWN of the
previous channel), `gapWaitMs` (time held back by the tune gap), `udpBound`, `tcpConnected`,
`setupSent`, `setupDone`, `playSent`, `playDone`. Later the same object (in `state` events
and `/status`) also gets `firstRtp`, `firstPayload`, `pmt`, `firstServed` (first byte to a
reader) and `start` (stream start point found). `psi`, `latm`, `text` and `fill` are the tune's
options as used (the service's defaults filled in). `textDropped` lists the PIDs that
`text: "drop"` leaves out: `[]` with `"pass"` and for tables tunes, `null` while the PMT has
not come (usual in the first answer; `/status` `tune.textDropped` and the `stats` event's
`text` have it later).

A 502 is followed by an `error` event (`fatal: true`) and `state error`.

```
POST /tune  {"url":"rtsp://192.168.178.1:554/?avm=1&freq=330&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=0,16,17,18,20,256,257,258,260"}
200 {"ok":true,"tuneId":1,"mode":"av","url":"rtsp://192.168.178.1:554/?avm=1&freq=330&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=0,16,17,18,20,256,257,258,260","sessionId":"500","streamId":"1","phase":"waitPsi","timing":{"method":"TEARDOWN + SETUP + PLAY","udpBound":1.3,"tcpConnected":2,"setupSent":2.2,"setupDone":3.4,"playSent":3.6,"playDone":4.2},"psi":"box","latm":"pass","text":"pass","textDropped":[],"fill":"off"}

POST /tune  (same url again)
200 {"ok":true,"tuneId":1,"reused":true,"mode":"av","url":"rtsp://…","phase":"playing","psi":"box","latm":"pass","text":"pass","textDropped":[],"fill":"off"}

POST /tune  {"url":"rtsp://fritz.box:554/?freq=330"}
400 {"ok":false,"error":{"code":"BAD_TARGET","detail":"host fritz.box is not an IPv4 literal"}}

POST /tune  (replaced by a newer tune while it waited)
409 {"ok":false,"tuneId":2,"error":{"code":"SUPERSEDED","detail":"replaced by a newer request (tune 3) before it was sent to the box"}}

POST /tune  (all tuners busy)
502 {"ok":false,"tuneId":3,"timing":{"teardownPrevMs":1,"gapWaitMs":1472,"method":"TEARDOWN + SETUP + PLAY","udpBound":1473.6,"tcpConnected":1473.9,"setupSent":1474,"setupDone":1474.3},"error":{"code":"TUNERS_BUSY","detail":"SETUP 503 Service Unavailable"}}
```

### POST /stop

Body: `{ "reason": "<text>" }` (optional). The service ends the box session (TEARDOWN) and
answers when the TEARDOWN is answered, or at once when nothing is open. A tune that is still
waiting is replaced (its request gets `409 SUPERSEDED`). The phase becomes `idle` with reason
`"page: <reason>"` (`"page: stop"` without a reason).

| status | body |
|---|---|
| 200 | `{ ok: true, teardown: { result, rttMs, ms, reason } \| null }` |
| 200 | `{ ok: true, superseded: true, detail }`: a newer tune replaced the stop before it ran |
| 400 | `BAD_REQUEST` |

`teardown.result` is the box's status code (`200`), `null` when the session had no session
id yet, or an error text (`"TEARDOWN response timeout after 3000 ms"`) when the box did not answer. A session
whose TEARDOWN was not answered stays in the session file and is torn down at the next start
([§8](#8-self-clean-up)).

```
POST /stop  {"reason":"user"}
200 {"ok":true,"teardown":{"result":200,"rttMs":0.5,"ms":0.7,"reason":"page: user"}}
```

### POST /reset

The service's part of the app's reset to the delivery state. Body: none, or `{}`. The service
ends the box session (TEARDOWN), sets the box address back to the default (as
[POST /box](#post-box) would), closes the event streams, and forgets the current and the last
tunes, the facts, the radio text, the last error, teardown and search, the log and the page's
key. With `key: 'claim'` the next request with a key sets the new one, so the page sends nothing
with the old key after this. It answers when all of that is done. The service runs on.

Two things stay, for the box's sake: the time of the last tune (the tune gap holds across a
reset; tune ids go on counting) and the session file with sessions whose TEARDOWN was not answered.

| status | body |
|---|---|
| 200 | `{ ok: true, box }`: the default address |
| 400 | `BAD_REQUEST` |
| 409 | `SUPERSEDED`: a tune came before the reset was done; the key and the rest are still held |
| 503 | `SHUTTING_DOWN` |

### POST /quit

Body: `{ "reason": "<text>" }` (optional). Answers `200 {"ok":true}` at once. 20 ms later the
service shuts down: the session ends (TEARDOWN), the event streams and listeners close, and
the Tizen wrapper ends the service app with `tizen.application.getCurrentApplication().exit()`.
It never calls `process.exit()`, because the process is shared with other apps' services.
After that the port does not answer until the service is launched again.

```
POST /quit  {"reason":"app closed"}
200 {"ok":true}
```

### GET /facts

```
GET /facts
200 {"ok":true,"tuneId":1,"facts":{"tsid":1089,"program":11110,"pmtPid":256,"pcrPid":257,"pmtVersion":1,"ca":false,"psi":"box",
     "video":{"pid":257,"index":0,"codec":"h264","profile":"High","level":4,"width":1280,"height":720,"interlaced":false,
              "frameRate":[50,1],"fps":50,"sar":[1,1],"dar":[16,9],"aspect":"16:9","afd":8},
     "streams":[{"index":0,"pid":257,"type":27,"kind":"video","codec":"h264","lang":"","audioType":null,"componentTag":1},
                {"index":1,"pid":258,"type":4,"kind":"audio","codec":"mp2","lang":"deu","audioType":"undefined","componentTag":3},
                {"index":2,"pid":260,"type":6,"kind":"teletext","codec":"dvb_teletext","lang":"deu","audioType":null,"componentTag":null,
                 "pages":[{"lang":"deu","type":"initial","page":100}]}],
     "tuneId":1,"mux":"330/dvbc/256qam/6900"}}
```

`facts` is `null` until the stream has started (first keyframe; radio: first audio PES)
and after the session ended. Fields:

| field | meaning |
|---|---|
| `tsid`, `program`, `pmtPid`, `pcrPid`, `pmtVersion` | from PAT and PMT; a PMT section announced for later (`current_next_indicator` 0) is not taken |
| `ca` | a CA descriptor in the PMT (program or stream level) |
| `psi` | the tune option `psi` in use ([POST /tune](#post-tune)) |
| `tuneId`, `mux` | the tune; `mux` = `freq/msys/mtype/sr` as in the engine interface |
| `video` | the first video stream, `null` for radio; the format fields below are `null` while not read, and for `mpeg4` and `hevc` |
| `video.codec` | `h264`, `mpeg2video`, `mpeg1video`, `mpeg4`, `hevc` |
| `video.profile`, `video.level` | H.264: `"High"`, `4` (`level_idc / 10`); MPEG-2: `"Main"`, `"Main"` |
| `video.width`, `video.height` | coded size minus cropping (H.264 SPS), or from the sequence header (+ extension) |
| `video.interlaced` | H.264: `!frame_mbs_only_flag`; MPEG-2: `!progressive_sequence` |
| `video.frameRate`, `video.fps` | frames per second as `[n, d]` and as a number; H.264 from the VUI timing (`time_scale / (2·num_units_in_tick)`), MPEG-2 from the frame rate code and extension |
| `video.sar`, `video.dar` | sample and display aspect ratio as reduced `[n, d]`; H.264 from the VUI (`aspect_ratio_idc`), MPEG-2 from the aspect ratio code (`sar = dar·h/w`) |
| `video.aspect` | `"4:3"`, `"16:9"`, `"2.21:1"` when `dar` is within 6 % of one of them, else `null` (Lilo TV's `20:11` is `"16:9"`) |
| `video.afd` | Active Format Description 0–15 (ETSI TS 101 154 B: H.264 SEI user data `DTG1`, MPEG-2 user data after the picture header), `null` if absent |
| `streams[]` | every PMT entry in PMT order: `index`, `pid`, `type` (stream_type), `kind` (`video`, `audio`, `subtitle`, `teletext`, `data`), `codec` (video codecs above; `mp2`, `aac`, `aac_latm`, `ac3`, `eac3`, `dts`; `dvb_subtitle`; `dvb_teletext`, `vbi_teletext`; `private` for other type-6 data; `null`), `lang` (ISO 639-2, `""` if none), `audioType` (`"undefined"`, `"clean effects"`, `"hearing impaired"`, `"visual impaired"`, `"type N"`, or `null`), `componentTag` (stream_identifier, or `null`), optional `rds: true` (audio that announces RDS data), optional `editorial` (supplementary audio: `"main"`, `"audio description"`, `"clean audio"`, `"spoken subtitles"`, `"class N"`), optional `subtitles[]` (`lang`, `subtitlingType`, `hardOfHearing`, `compositionPage`, `ancillaryPage`, `text`: whether this one has shown a subtitle since the tune, found without a reader of `/subs.ts` and whatever the tune option `text` says), optional `pages[]` (teletext: `lang`, `type`, `page`), optional `subtitlePages[]` (teletext: `{ page, nat, text }` of the pages seen in the stream with the subtitle flag C6, in the order they came, at most 16: the number, 100–899, the header's character set (national option, 0–7), and whether the page has carried a row with text since the tune; found without a reader of `/text.ts` and whatever `text` says), optional `out`: what the AV stream carries instead of the box's stream (`"adts"`, `"adts2"`: LATM rewrapped, tune option `latm`; `"drop"`: left out, tune option `text`) |

The values were checked against ffprobe for the five recordings in `fixtures/`
(`service/test/fixtures.test.js`). Interlaced pictures carry no field order here: ffprobe's
`field_order` comes from the pictures, and the first one is often coded progressive.

### GET /status

A snapshot of everything, for the diagnostics overlay and for the PC. The fields may grow.

```
GET /status
200 {"ok":true,"service":"fritizen-relay","version":"1.0.0","node":"v12.16.3","startedAt":…,"now":…,"uptimeMs":2416,"ready":true,"box":"192.168.178.1",
     "state":{…as in the state event…},
     "tune":{"id":1,"url":"rtsp://…","mode":"av","mux":"330/dvbc/256qam/6900","timing":{…},
             "session":{"sessionId":"500","streamId":"1","timeoutS":60,"clientPort":41854,
                        "rcvbuf":{"requested":2097152,"granted":4194304,"error":null},"state":"open","playAt":…,"retunes":0,
                        "rtp":{"packets":656,"payloadPackets":656,"empty":0,"bad":0,"foreign":0,"lost":0,"lossPct":0,"lossEvents":0,
                               "bursts":{"one":0,"twoToFive":0,"sixPlus":0},"duplicates":0,"reordered":0,"ssrcChanges":0,
                               "maxGapMs":6,"gaps":{"ge100":0,"ge200":0,"ge500":0,"ge1000":0},"pauses":[],"mbps":3.03},
                        "ts":{"packets":4584,"syncErrors":0,"ccErrors":0,"scrambled":0,"keyframes":20,"startBy":"idr"},
                        "rtcp":{"packets":11,"signal":{"frontend":1,"levelRaw":196,"lock":true,"qualityRaw":15,"freq":330,"at":…},"firstLockMs":200},
                        "keepalive":{"sent":0,"ok":0,"failed":0,"last":null},
                        "output":{"av":{"readers":[{"id":1,"bytes":816296,"waiting":false,"connectedAt":…,"firstByteAt":…,"maxBacklog":0}],
                                        "bytesIn":828328,"bytesOut":816296,"retained":44556,"marks":1,"paused":false},
                                  "tables":{"readers":[],"bytesIn":64296,"bytesOut":0,"retained":64296,"marks":0,"paused":false},
                                  "teletext":{"readers":[],"bytesIn":0,"bytesOut":0,"retained":0,"marks":0,"paused":true},
                                  "subtitles":{"readers":[],"bytesIn":0,"bytesOut":0,"retained":0,"marks":0,"paused":true}},
                        "teardown":null}},
     "facts":{…}, "radioText":null, "signal":{…}, "stats":{…},
     "lastError":null,"lastTeardown":null,"staleSessions":[],
     "stateFile":{"path":"/tmp/fritizen-relay-sessions.json","ok":true,"error":null,"sessions":1,"writes":3,"lastTuneAt":…},
     "events":{"clients":1,"seq":7},"listen":[{"host":"127.0.0.1","port":8791,"ok":true,"error":null}],
     "config":{"minTuneGapMs":1500,"retuneByPlay":false,"keepaliveMs":25000,"rtspTimeoutMs":3000,"noDataMs":3000,"emptyMs":1500,
               "psiTimeoutMs":3000,"keyframeTimeoutMs":5000,"stallTeardownMs":10000,"readerWaitMs":10000,"readerGoneMs":4000,
               "pageSilentMs":10000,"idleExitMs":900000,"rcvbuf":2097152,"psi":"box","latm":"pass","text":"pass","fill":"off","tablesIdleMs":15000},
     "internalErrors":0,"cpuMs":…,"memory":{"rss":…,"heapUsed":…,"external":…}}
```

- `rtp.lost` counts sequence gaps; `bursts` counts loss events by length (1, 2–5, 6 and more).
- `gaps` counts pauses between datagrams of at least 100/200/500/1000 ms, and `pauses`
  lists the last 20 of them (`at`: ms after PLAY, `ms`: length).
- `box` is the box address in use ([POST /box](#post-box)).
- `foreign` counts datagrams that did not come from the box address and were dropped.
- `rcvbuf.granted` is what the kernel reports (Linux reports twice the set value).
- `staleSessions` lists the sessions from the session file that were torn down at start or
  at a change of the box address ([§8](#8-self-clean-up)): `host`, `session`, `streamId`,
  `ageMs`, `result`, the last 20.
- `tune.session` is `null` while a tune is pending.
- `tune.psi`, `tune.latm`, `tune.text`, `tune.textDropped` and `tune.fill` are as in the
  [POST /tune](#post-tune) answer; `config.psi`, `config.latm`, `config.text` and `config.fill`
  are the service's defaults.

### GET /log

```
GET /log
200 {"ok":true,"lines":["18:35:04.744 fritizen-relay 1.0.0 starting on node v12.16.3","18:35:04.853 state tuning tune 1",
     "18:35:04.856 rtsp >>> SETUP rtsp://192.168.178.1:554/?avm=1&freq=330&…","18:35:04.857 rtsp <<< 200 OK (SETUP, 0.9 ms)", …]}
```

### GET /timing

`{ ok, tuneId, now, timing, audio }` for the current tune (`tuneId: null` and the rest `null`
when nothing is tuned). `timing` is the object of the `stats` event (below) without the
per-interval ranges. `audio` is `{ pid, list }` with the last 512 PES of the main audio PID as
`[arrival time (ms, wall clock), PTS (ms)]`, newest last: compared with the player's clock
it gives the margin by which audio arrives before it is due.

### GET /describe

A sessionless `DESCRIBE rtsp://<box>:554/`: the streams the box serves right now, ours and
others'. It does not tune and does not touch any session.

```
GET /describe
200 {"ok":true,"code":200,"streams":[{"control":"stream=1","tuner":"1,155,1,14,330.00,8,dvbc,256qam,6900000,,,,0","pids":"0,16,17,18,20,256,257,258,260","mode":"sendonly"}]}
502 {"ok":false,"error":{"code":"BOX_UNREACHABLE","detail":"ECONNREFUSED: connect ECONNREFUSED 192.168.178.1:554"}}
```

## 3. Phases

| phase | meaning | `reason` |
|---|---|---|
| `idle` | nothing tuned | why the last session ended: `"page: <reason>"`, `"page silent for 10 s"`, `"reader gone for 4.1 s"`, `"no reader within 10 s"`, `"box address changed"` ([POST /box](#post-box), also when nothing was tuned), `"shutdown: <reason>"`, `"cli: …"` |
| `tuning` | a tune was asked for (waiting for its slot, or SETUP/PLAY on the wire) | `null` |
| `waitPsi` | PLAY answered; waiting for PAT and the channel's PMT | `null` |
| `waitKeyframe` | PMT known; waiting for the start point | `"pmt"` |
| `playing` | the stream has a start point; readers get data | how it started: `"idr"`, `"recovery point"`, `"i slice"`, `"sequence header + I picture"`, `"audio pes"` (radio), `"random access indicator"` (video codec without scanner, e.g. HEVC), `"timeout"` (no keyframe within 5 s: start at the next video PES), `"pat"` (tables tune); `"data resumed"` after a stall |
| `error` | the session ended because of an error; an `error` event came before | `"error <CODE>"` or `"tune failed: <CODE>"` |

`error` stays until the next `tune` or `stop`. A `stop` in `error` turns it into `idle`.
The service has no `paused` phase. That one belongs to the engine (sweep).

## 4. Event stream

`GET /events` answers `200` with `Content-Type: application/x-ndjson; charset=utf-8`,
`X-Content-Type-Options: nosniff` and a chunked body that never ends while the service runs:
one JSON object per line, `\n`-terminated. The first line is always `hello`. At most 4 event
streams at a time (`429 TOO_MANY_READERS`). A client that does not read is dropped once
1 MiB is queued for it. On shutdown the response ends.

Every event except `hello` and `tick` has the envelope `{ type, seq, t }`. `seq` counts up
by one for each event, and the service counts events even when nobody listens. `hello.seq`
is the `seq` of the last event before it, so the next event has `hello.seq + 1`.

| type | fields | when |
|---|---|---|
| `hello` | `service, version, startedAt, box, state, facts, radioText, signal, lastError` | first line; `box` is the box address in use when the stream opens; `state` as in the `state` event; `radioText`: the fields of the last `radiotext` event of this tune, or `null` |
| `state` | `phase, tuneId, mode, url, reason, since`, and `timing` when `playing` | each phase change ([§3](#3-phases)) |
| `facts` | the `facts` object of `/facts` | stream start; video format change; PMT change; a new page in `subtitlePages`, or the first text of one or of DVB subtitles |
| `stats` | `tuneId, kbps, rtpLoss, ccErrors, ccAv, upS, cpuPct, datagrams{all, noAv}, packets{av, si, other}, timing{…}, latm, text, filled, radio, tablesPaused, rtp{…}, ts{…}, readers{av, tables, teletext, subtitles}, bytesOut` | every 1 s while a session is open |
| `radiotext` | `tuneId, text, title, artist, station` | radio channels: the text sent with the sound changed (below) |
| `signal` | `tuneId, lock, level, quality, levelRaw, qualityRaw, frontend, at` | every 1 s while RTCP came within the last 3 s |
| `error` | `code, detail, tuneId, fatal` | see [§5](#5-errors) |
| `tick` | `t` (no `seq`) | every 5 s, also when idle |

`stats.kbps` is the RTP payload rate over the last second. `rtpLoss` and `ccErrors` are
counts since the tune. `ccAv` counts the continuity errors on the PIDs passed to the
player (what the player sees of `ccErrors`). `upS` is the service's uptime in seconds;
`cpuPct` its process CPU time (user + system) over the last interval in percent of one core
(`null` where the platform does not report it, and in `/status`). `datagrams.noAv` counts RTP datagrams without a
single packet for the player (PAT, PMT or the channel's streams); `packets` splits the TS
packets into those for the player, SI (16, 17, 18, 20) and the rest (data streams, other
services, the PIDs left out by `text: "drop"`). `timing` is `{ pcr{n, jumps, disc, pid}, pids[…], skewMs, startPts{video, audio, reader} }`:
per video and audio PID `leadMs` = [min, mean, max] since the tune and `lastLeadMs` =
[min, max] since the last `stats` event of DTS (or PTS) minus the last PCR at arrival, for
audio also `gaps` (PTS steps more than 1.5 steps + 10 ms), `gapMaxMs`, `missingMs` (what these
steps skipped, added up), `back` (steps back)
and `stepMs`; `pcr.jumps` counts PCR steps back or over 100 ms without the discontinuity
indicator, `pcr.disc` those with it. `skewMs` is the mean video lead minus the mean lead of
the main audio PID: how much earlier video arrives than audio for the same moment. The
player must buffer at least that much more than it needs for itself, or audio comes late
(0.25–1.1 s on the recordings, [measurements.md §4.2](measurements.md#42-video-arrives-ahead-of-its-audio)).
`startPts` are time stamps in ms: of the first keyframe and the first audio PES, and `reader` that of
the keyframe the newest reader of `/av.ts` started with (`null` before one, and for radio).
`latm` is `null` or, per LATM PID handled, `{ pid, to, id, error, failed, pes, frames,
noConfig, resyncs, bad, lostPes, pcrPackets, config{profile, rate, channels, sbr, ps, extRate} }`.
`text` is `null` (tune option `text: "pass"`, and for tables tunes) or `{ pids, packets }`:
the teletext and subtitle PIDs left out of the AV stream (`[]` when the channel has none,
`null` until the PMT is known) and their TS packets since the tune (also counted in
`packets.other`).
`filled`: the bytes without content the newest reader of `/av.ts` got (tune option `fill`).
`radio` is `null` (the channel has video, or its audio announces no RDS the service can read) or
the counters of the radio text since the tune: `{ codec, frames, withData, walked, unread, bytes,
uecp, uecpBad, texts, changes, errors }`: audio frames seen, those with data, those walked through
to find the data (AAC) and those that could not be read, RDS bytes, UECP frames with a right and
with a wrong checksum, radio texts received, changes of the result, exceptions caught.
`tablesPaused`: the tables stream is paused ([§6](#6-the-transport-streams)).
`signal.level` is `levelRaw·100/255` and `signal.quality` is
`qualityRaw·100/15`, both rounded, from the box's RTCP APP `SES1` (`tuner=fe,level,lock,quality,…`).
`signal.at` is when that RTCP packet came.

**Radio text** (`service/lib/radiotext.js`; what the stations send:
[fritzbox.md §8](fritzbox.md#teletext-subtitles-and-other-data)). It is read from the audio of a
channel without video whose PMT announces RDS (`facts.streams[].rds`), when the audio is MP2 or
AAC-LATM that is being rewrapped (tune option `latm` `adts` or `adts2`; with `pass` there is no
radio text). Channels with video cost nothing, and the stream for the player is the same with
and without it.

- Only a text and a name for the main programme count (programme service number 0,
  [fritzbox.md §8](fritzbox.md#teletext-subtitles-and-other-data)).
- `text` is the whole radio text, at most 64 characters in RDS. `title` and
  `artist` are the parts RadioText Plus marks as such while the station says that an item is
  running, else `''`; the same words are in `text`. The second mark of a text reaches 32 characters
  at most; one of that length is taken to the end of its part. `station` is the RDS station name if it has
  been sent, else `''`; a change of it alone makes no event.
- An event comes when `text`, `title` or `artist` changed. The service looks once per `statsMs`,
  and not at a text that changed less than 300 ms ago (stations withdraw the marks and send the
  new ones about 0.1 s later), so there is at most one event a second. Title and artist can
  follow their text as a second event.
- `text: ''` says that a text shown before is gone. The end of a tune sends no event: a text
  belongs to its `tuneId`.
- The text is sent when it arrives, ahead of the sound by what the player has buffered.

```
{"type":"hello","seq":0,"t":1797618904752,"service":"fritizen-relay","version":"1.0.0","startedAt":1797618904744,"box":"192.168.178.1","state":{"phase":"idle","tuneId":null,"mode":null,"url":null,"reason":null,"since":1797618904744},"facts":null,"radioText":null,"signal":null,"lastError":null}
{"type":"state","seq":1,"t":1797618904853,"phase":"tuning","tuneId":1,"mode":"av","url":"rtsp://192.168.178.1:554/?avm=1&freq=330&…","reason":null,"since":1797618904853}
{"type":"state","seq":3,"t":1797618904865,"phase":"waitKeyframe","tuneId":1,"mode":"av","url":"rtsp://…","reason":"pmt","since":1797618904865}
{"type":"state","seq":4,"t":1797618904866,"phase":"playing","tuneId":1,"mode":"av","url":"rtsp://…","reason":"idr","since":1797618904866,"timing":{"method":"TEARDOWN + SETUP + PLAY","udpBound":1.3,"tcpConnected":2,"setupSent":2.2,"setupDone":3.4,"playSent":3.6,"playDone":4.2,"firstRtp":9.8,"firstPayload":9.8,"pmt":11.4,"firstServed":12.6,"start":12.7}}
{"type":"facts","seq":5,"t":1797618904866,"tsid":1089,"program":11110,"pmtPid":256,"pcrPid":257,"pmtVersion":1,"ca":false,"video":{…},"streams":[…],"tuneId":1,"mux":"330/dvbc/256qam/6900"}
{"type":"stats","seq":6,"t":1797618906854,"tuneId":1,"kbps":2994,"rtpLoss":0,"ccErrors":0,…,"rtp":{"packets":569,"empty":0,"lost":0,"lossEvents":0,"bursts":{"one":0,"twoToFive":0,"sixPlus":0},"duplicates":0,"reordered":0,"bad":0,"maxGapMs":6,"gaps":{"ge100":0,"ge200":0,"ge500":0,"ge1000":0}},"ts":{"packets":3975,"syncErrors":0,"scrambled":0,"keyframes":17},"readers":{"av":1,"tables":0,"teletext":0,"subtitles":0},"bytesOut":713460}
{"type":"signal","seq":7,"t":1797618906854,"tuneId":1,"lock":true,"level":77,"quality":100,"levelRaw":196,"qualityRaw":15,"frontend":1,"at":1797618906659}
{"type":"radiotext","seq":8,"t":1797618907854,"tuneId":2,"text":"Tones And I: Dance Monkey","title":"Dance Monkey","artist":"Tones And I","station":""}
{"type":"tick","t":1797618907746}
{"type":"error","seq":11,"t":1797618908673,"code":"TUNERS_BUSY","detail":"SETUP 503 Service Unavailable","tuneId":3,"fatal":true}
{"type":"state","seq":12,"t":1797618908673,"phase":"error","tuneId":3,"mode":"av","url":"rtsp://…","reason":"tune failed: TUNERS_BUSY","since":1797618908673}
{"type":"state","seq":13,"t":1797618908975,"phase":"idle","tuneId":null,"mode":null,"url":null,"reason":"page: user","since":1797618908975}
```

## 5. Errors

### Errors of the HTTP interface

| status | code | meaning |
|---|---|---|
| 400 | `BAD_REQUEST` | body not a JSON object, larger than 16 KiB or not complete within 10 s; `url` or `box` missing; bad `mode`, `psi`, `latm`, `text`, `fill` or `reuse` |
| 400 | `BAD_TARGET` | the tune URL is not a channel on the box address in use ([§7](#7-tune-rules)); nothing goes to the box |
| 400 | `BAD_BOX` | `POST /box`: the address is not an IPv4 literal, or not in a private range ([POST /box](#post-box)); nothing changes |
| 502 | `FIND_FAILED` | `POST /find`: no question could be sent ([POST /find](#post-find)) |
| 403 | `FORBIDDEN` | request from another host on a non-loopback listener |
| 403 | `FORBIDDEN_HOST` | the `Host` header names neither this host nor the listener's address |
| 403 | `FORBIDDEN_ORIGIN` | `Origin` not allowed |
| 403 | `FORBIDDEN_KEY` | the page's key is missing, malformed or not the one in force ([§1](#1-conventions)) |
| 404 | `NOT_FOUND` | no such path |
| 404 | `NO_SESSION` | `/av.ts`, `/tables.ts`, `/text.ts` or `/subs.ts` while nothing is tuned, while a tune or stop is pending, or any of them but `/tables.ts` on a tables tune |
| 404 | `NO_TEXT` | `/text.ts`: the channel has no teletext; `/subs.ts`: it has no DVB subtitles |
| 405 | `METHOD_NOT_ALLOWED` | method not allowed on the path |
| 409 | `SUPERSEDED` | a `tune` replaced by a newer `tune` or `stop`, or by a change of the box address; a `reset` overtaken by a `tune` |
| 409 | `NOT_OPEN` | `tune` with `reuse: "only"`: this tune is not open |
| 409 | `NOT_YET` | `/text.ts` or `/subs.ts` before the channel's PMT is known (phase `waitPsi`): ask again from `waitKeyframe` on |
| 410 | `GONE` | `/av.ts?tune=<id>`, `/tables.ts?tune=<id>`, `/text.ts?tune=<id>` or `/subs.ts?tune=<id>` for a tune that is not the current one |
| 429 | `TOO_MANY_READERS` | more than 4 readers of one stream, or more than 4 event streams |
| 500 | `INTERNAL` | bug; see `/log` |
| 503 | `SHUTTING_DOWN` | `tune`, `box` or `reset` while the service ends |

### Errors of a tune or session

These codes come in the `error` event, in the `502` answer of `POST /tune`, and in
`lastError` of `/status` and `hello`. They are the engine-interface codes. A `fatal` error
ends the session (TEARDOWN) and leads to `state error`. A non-fatal one leaves the session
open.

| code | fatal | detection |
|---|---|---|
| `BOX_UNREACHABLE` | yes | the RTSP connection to the box fails (refused, unreachable, no connect within 3 s); SETUP or PLAY not answered within 3 s (`rtspTimeoutMs`, never below 2 s); the SETUP answer has no usable `Session` or `com.ses.streamID`; no UDP port pair could be bound |
| `TUNERS_BUSY` | yes | SETUP or PLAY answered `503` (never observed on the test box) |
| `NO_DATA` | yes | SETUP or PLAY answered with another status than 200 or 503; no RTP datagram for 3 s after PLAY (`noDataMs`); only empty 12-byte RTP packets for 1.5 s (`emptyMs`: the box answers 200 and sends empty packets when it has no signal, RTCP lock 0); no PAT, or no PMT with one of the requested PIDs, within 3 s of PLAY (`psiTimeoutMs`); the PMT has the channel's main stream (video, or the audio of a channel without video) on a PID the tune did not ask for, on an AV tune: the box will never send it, so the tune ends as soon as the PMT is read; the keep-alive answered `454` (the box no longer knows the session); a stall while playing that lasts 10 s (`stallTeardownMs`) |
| `NO_DATA` | no | while playing: no RTP for 3 s or only empty packets for 1.5 s (a stall). When data comes back, `state playing` with reason `"data resumed"` follows; if it does not within `stallTeardownMs`, the fatal `NO_DATA` follows. |
| `SCRAMBLED` | yes | more than half of the packets of the channel's main PID (video, or the audio of a radio channel) have `transport_scrambling_control` set, counted over at least 20 packets; `detail` says whether the PMT has a CA descriptor |

`detail` examples: `"SETUP: SETUP response timeout after 3000 ms"`, `"RTSP connect 192.168.178.1:554: ECONNREFUSED: connect ECONNREFUSED 192.168.178.1:554"`,
`"only empty RTP packets for 1.5 s (RTCP: lock 0, level 0, quality 0) after PLAY"`,
`"no RTP packets for 3.1 s after PLAY"`, `"no PMT with the requested PIDs within 3000 ms (PAT has 9 programs)"`,
`"the picture of this channel is on PID 1101, which its entry in the channel list does not ask for: the box's channel list is out of date"`,
`"keep-alive OPTIONS answered 454: the box no longer knows the session"`,
`"412 of 412 packets on PID 257 have transport_scrambling_control set; the PMT has a CA descriptor"`.

`UNSUPPORTED_FORMAT` is not detected by the service. The facts give the page what it needs
to decide.

## 6. The transport streams

### GET /av.ts

`200`, `Content-Type: video/mp2t`, `X-Fritizen-Tune: <tuneId>`, chunked, endless. `HEAD`
answers the same headers without a body. Optional query `?tune=<tuneId>`: if that is not the
current tune, the answer is `410 GONE`. This way a late connect of the player for an old tune
cannot get the new channel.

- **Start.** A reader gets copies of the PAT and the PMT first, then the stream from the
  first TS packet of a keyframe's PES. For H.264 that is a PES with an IDR picture, a
  recovery-point SEI, or an I slice, each with an SPS in the same access unit. For MPEG-2 it
  is a sequence header with an I picture. For radio it is the first audio PES. A reader that
  connects before the start point gets the headers at once and the first bytes when the
  start point comes. A reader that connects later starts at the **latest** start point, so it
  is at most one GOP behind live. Older data is not kept, because AVPlay plays from the oldest
  byte it is given.
- **Content.** PAT, the channel's PMT, its video, audio, subtitle and teletext streams and the
  PCR PID, as the box sends them (only the PIDs of the URL), except where the tune options
  `psi` and `latm` ([POST /tune](#post-tune)) put tables or ADTS audio of the service's own,
  and without the teletext and subtitle streams with `text: "drop"`. SI tables (16, 17, 18, 20), data
  streams (stream types 5, 11, 12 and similar) and other services of the multiplex are left out.
- **End.** The response ends when the session ends (stop, channel change, error, clean-up)
  and when a reader has more than 16 MiB queued (too slow).
- **Pace.** Data goes out every 40 ms (`flushMs`): one socket write per reader (two when a 256 KiB block boundary falls in between). At most 4 readers.

### GET /tables.ts

The same for PIDs 0, 16, 17, 18 and 20 only (PAT, NIT, SDT, EIT, TDT/TOT), next to an AV
tune or as the only output of a tables tune. A reader starts at the oldest byte still held
(about the last 1 MiB), with no start point. Next to an AV tune the tables stream pauses
(nothing copied, nothing held) once nobody has read it for `tablesIdleMs` (15 s, also counted
from the tune); the next reader resumes it and starts with what comes from then on (the
engine reads the tables for some seconds after each tune; on the radio recording 76 % of
the TS packets are SI).

### GET /text.ts

The TS packets of the channel's teletext streams (the PMT's private streams with a teletext or
VBI teletext descriptor, those the tune URL lists), as the box sends them and nothing else: no
PAT, no PMT. The PIDs are in the facts (`facts.streams[]`, `kind: "teletext"`). The answer has the
same form as `/av.ts` (headers, `HEAD`, `?tune=`, the limits on readers and on a slow reader).

- **Only while someone reads.** Without a reader nothing is copied or held. A reader gets what
  arrives from its connection on, starting with a whole TS packet; what was sent before is not
  kept. A teletext service repeats its pages, so a late start loses nothing for good.
- **No request to the box**: the packets are in the session's stream already, and `/av.ts` is
  the same with and without a reader of `/text.ts`, also with `text: "drop"`, which leaves
  the teletext out of the player's stream only.
- **Answers without a stream:** `404 NO_TEXT` (no teletext on this channel), `409 NOT_YET` (the
  PMT is not known yet), `404 NO_SESSION`, `410 GONE`, `429 TOO_MANY_READERS` ([§5](#5-errors)).
- **End.** With the session, as `/av.ts`; also when a new PMT of the channel has no teletext any
  more. When the teletext moves to another PID the response goes on with that one.
- **Pace.** Every 100 ms (`textFlushMs`), about 2 to 35 KB/s.
- A reader here does not keep the session alive ([§8](#8-self-clean-up): the stream that counts
  is the tune's own).

### GET /subs.ts

The TS packets of the channel's DVB subtitle streams (descriptor 0x59, `facts.streams[]` with
`kind: "subtitle"`), all of them, whichever is shown. Everything else is as with
[`/text.ts`](#get-textts), with these differences: `404 NO_TEXT` means that the channel has no
DVB subtitles, and nothing is repeated in the stream, so a reader that comes while a subtitle is on the screen gets the
next one only. About 0.5 to 3 KB/s per stream.

## 7. Tune rules

- **Accepted URLs** (`service/lib/target.js`): `rtsp://<box>[:<port>]/?<query>`, where
  - `<box>` is the box address in use as an IPv4 literal, never a host name and never IPv6:
    the one set by [POST /box](#post-box), and until then the option `box` (default
    `192.168.178.1`);
  - the port is the box's RTSP port (554);
  - the path is `/`, with no user info and no fragment;
  - the URL has at most 1024 characters, no spaces and no control characters;
  - the query keys come only from `avm, freq, bw, msys (dvbc|dvbc2), mtype, sr, specinv, plp, pids`,
    each once, with `freq, msys, mtype, sr, pids` required;
  - `pids` has at most 64 entries, each 0–8191.
- **One session.** A channel change is TEARDOWN of the old session, then SETUP of the new URL
  (`Transport: RTP/AVP;unicast;client_port=<even>-<even+1>`), then
  `PLAY rtsp://<box>:554/stream=<id>`.
- **At least 1.5 s between two tunes** (`minTuneGapMs`, never less; `main.js` on the TV sets
  2 s, the smallest gap the app's setting "Umschaltpause" offers). This is the tune gap. It
  counts from the last SETUP or PLAY sent to the box, also across a restart of the service (the time is kept
  in the session file) and across a change of the box address. A tune that comes earlier
  waits. If more come while one waits, the last one wins and the others get
  `409 SUPERSEDED`. A `stop` or a change of the box address replaces a waiting tune. Ten
  tunes within 300 ms reach the box as one channel change.
- **A change of the box address** ([POST /box](#post-box)) ends the session at the old
  address (TEARDOWN) before anything goes to the new one, so there is never more than one
  session. Before the first tune at the new address, the sessions the session file keeps for
  it are torn down ([§8](#8-self-clean-up)).
- **Re-tune by PLAY** (`PLAY rtsp://<box>:554/stream=<id>?<query>` on the open session) exists
  only behind the switch `retuneByPlay`, which is off by default. It is tested only against
  the fake box: the real box restarted during a series of such changes
  ([fritzbox.md §5](fritzbox.md#5-changing-channels-the-box-restart-and-the-2-second-rule)).
- **Keep-alive** is `OPTIONS rtsp://<box>:554/` with the `Session` header every 25 s
  (`keepaliveMs`; the box's session timeout is 60 s). `GET_PARAMETER` is never sent: the box
  does not answer it and wedges the connection. A connection that misses an answer is never
  used again, and the next request opens a new one (a session survives its TCP connection).
- **TEARDOWN** comes on every way out: stop, channel change, error, clean-up, quit, shutdown.
  If it fails on the open connection, it is sent once more on a new one.

## 8. Self clean-up

The service ends the box session by itself (TEARDOWN, phase `idle` with the reason) when:

| condition | default | reason text |
|---|---|---|
| the page has not been heard from (control request) | 10 s (`pageSilentMs`) | `page silent for 10 s` |
| the last reader of the tune's stream left and none came back | 4 s (`readerGoneMs`) | `reader gone for 4.1 s` |
| no reader came after PLAY | 10 s (`readerWaitMs`) | `no reader within 10 s` |

and the service ends itself (as `POST /quit`) when idle with no request from the page for
15 min (`idleExitMs`, set by `main.js`).

**After a crash.** Each open session (box address, session id, stream id) is kept in
`fritizen-relay-sessions.json` in the directory handed in by the wrapper (`os.tmpdir()` on the
TV, `/tmp` there). The file is written when SETUP answers, refreshed by PLAY and every
keep-alive, and the entry is removed when TEARDOWN is answered. An entry is known by box
address and session id. At start the service tears down every entry of the box address in
use that is younger than 75 s (sessions older than that have timed out at the box), before
any tune of the new run goes out. Entries of another box address are left alone until that
address is set with [POST /box](#post-box). The change then tears them down in the same way,
before it is answered and before any tune to that address. This also covers a session of
the same run whose TEARDOWN was not answered before the address changed. The box address
itself is not kept in the file.

## 9. How the page uses the service

1. **Start the service** with `tizen.application.launchAppControl(new
   tizen.ApplicationControl('http://tizen.org/appcontrol/operation/service'), <service app id>, …)`
   (the service is declared in `config.xml` as `<tizen:service>`; `tizen.application.launch`
   if that fails). Then call `GET /ping` every 200 ms until it answers, for at most 8 s
   (`startTimeoutMs`).
2. **Open the event stream** (`GET /events`) and keep it open. Read it incrementally, see below.
3. **Box address.** Before a tune, compare `box` of the last `/ping` answer with the host of
   the channel URL. If they differ, `POST /box {"box": "<host>"}` and tune after its answer.
   The service does not keep the address across a restart, so a restarted service (another
   `startedAt`) reports the default again and has to be told once more.
4. **Tune** with `POST /tune {"url": …}` (`Content-Type: text/plain`). On `200`, open the
   player on `http://127.0.0.1:8791/av.ts?tune=<tuneId>` and call `prepareAsync`. AVPlay
   connects at once and gets data from the first keyframe on. `409` means a newer request is
   on its way (the engine asks once more when that request was not its own). On `502` show the
   error.
5. **Channel change.** Close the player, then `POST /tune` again. The service ends the old
   reader's response itself. The service keeps the tune gap by itself: send every tune the
   user asks for, and the last one wins. (The app's engine also keeps a gap of its own, 2 s
   or the setting "Umschaltpause", [engine-interface.md](engine-interface.md#real-engine).)
6. **Keep the session.** Send `GET /ping` every 3 s while the app is visible. It is also the
   liveness check below.
7. **Teletext**, while its screen is open or subtitles are on (one reader for both): `GET /text.ts?tune=<tuneId>`, from the moment the
   facts name a teletext stream; closing the connection ends the reading. **DVB subtitles**, while
   they are on: the same with `GET /subs.ts?tune=<tuneId>`.
8. **Leave.** On hide or exit: `POST /stop`. The service then ends itself after
   `idleExitMs`; the app does not call `POST /quit`.
9. **Reset the app.** Close the event stream, wait for the requests under way, `POST /reset`, and
   send nothing more: the page loads again and comes with a new key. Without an answer of `200`
   the page keeps its key.

**Reading NDJSON in Chromium 85** with `fetch` and a stream reader (no `?.` and no `??`, per
the page's ES2017 rules):

```js
function openEvents(onEvent, onEnd) {
  var ctl = new AbortController();
  fetch('http://127.0.0.1:8791/events', { cache: 'no-store', signal: ctl.signal }).then(function (res) {
    var reader = res.body.getReader();
    var dec = new TextDecoder();
    var buf = '';
    function pump() {
      return reader.read().then(function (r) {
        if (r.done) { onEnd('ended'); return; }
        buf += dec.decode(r.value, { stream: true });
        var i;
        while ((i = buf.indexOf('\n')) >= 0) {
          var line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (line) onEvent(JSON.parse(line));
        }
        return pump();
      });
    }
    return pump();
  }).catch(function (e) { onEnd(String(e)); });
  return ctl;   // ctl.abort() closes the stream
}
```

`XMLHttpRequest` with `onprogress` (reading `responseText` from the last offset) works too,
but `responseText` grows without bound. If it is used, reconnect now and then.

## 10. Detecting a dead service

The page treats the service as dead when either of these holds:

- **`GET /ping` fails** twice in a row: a connection error, or no answer within 2 s
  (XHR `timeout = 2000`).
- **The event stream goes silent**: it ends, or no line (not even a `tick`, which comes
  every 5 s) arrives for 12 s.

A service that ends itself says so on the event stream (`state idle`, reason
`shutdown: …`) and may answer for about a second more; the engine then treats it as lost
([engine-interface.md](engine-interface.md#real-engine), "A service that ends itself").

If `/ping` answers with another `startedAt` than before, the service was restarted. Every
tune of the old instance is gone (its sessions were torn down at start), so tune again. The
box address is the default again (step 3 of [§9](#9-how-the-page-uses-the-service)).

To recover: launch the service again (step 1 of [§9](#9-how-the-page-uses-the-service)),
wait for `/ping`, reopen `/events`, set the box address if `/ping` reports another one, and
tune the current channel again. The tune gap holds across the restart.

## 11. Configuration

`createService(opts)` in `service/lib/service.js`. `main.js` sets `listen`, `find`, `key`,
`minTuneGapMs`, `stateDir`, `idleExitMs` and `onQuit`; the PC tool sets `pageSilentMs`, `readerWaitMs` and
`readerGoneMs` to 0 (off).

| option | default | meaning |
|---|---|---|
| `box` | `192.168.178.1` | box address at start, any IPv4 literal (the PC tool's `--box`); [POST /box](#post-box) changes it at run time, only to a private address, and the change is not kept |
| `rtspPort` | 554 | box RTSP port |
| `find` | `null` | the search of [POST /find](#post-find): `null` off (nothing leaves the host), `'ssdp'` the SSDP multicast address (`main.js` on the TV), `{ host, port }` a responder in tests |
| `findWaitMs` | 1500 | how long a search waits for answers (300 to 5000) |
| `findKeepMs` | 3000 | a request within this time of a search's end gets its result again |
| `connect` | `null` | `{ host, port }` for RTSP TCP instead of the box address, whichever is in use (fake box in tests); RTP and RTCP then count only from `connect.host` |
| `listen` | `[{ host: '127.0.0.1', port: 8791 }]` | HTTP listeners |
| `allowRemote` | false | non-loopback listeners also accept other hosts (PC tool only) |
| `allowOrigins` | `['null', 'file://']` | allowed `Origin` values (`'*'`: any) |
| `key` | `null` | the page's key ([§1](#1-conventions)): `null` none, `'claim'` the first key seen (`main.js` on the TV), any other string: that key |
| `maxConnections` | 32 | open connections per listener |
| `stateDir` | `null` | directory of the session file; `null`: none |
| `rcvbuf` | 2 MiB | SO_RCVBUF asked for on the RTP socket |
| `connectTimeoutMs` | 3000 | RTSP TCP connect |
| `rtspTimeoutMs` | 3000 | response timeout, at least 2000 |
| `keepaliveMs` | 25000 | OPTIONS interval, 1000–30000 |
| `minTuneGapMs` | 1500 (main.js: 2000) | at least 1500; on the TV the smallest gap the page's setting offers |
| `retuneByPlay` | false | channel change by PLAY on the open session |
| `noDataMs` | 3000 | no RTP |
| `emptyMs` | 1500 | only empty RTP packets |
| `psiTimeoutMs` | 3000 | PAT/PMT after PLAY |
| `keyframeTimeoutMs` | 5000 | then start at the next video PES |
| `stallTeardownMs` | 10000 | a stall while playing becomes fatal |
| `scrambledMinPackets` | 20 | packets counted before SCRAMBLED |
| `readerWaitMs` | 10000 | no reader after PLAY; 0: off |
| `readerGoneMs` | 4000 | reader gone; 0: off |
| `pageSilentMs` | 10000 | page silent; 0: off |
| `idleExitMs` | 0 (main.js: 900000) | idle service ends itself; 0: off |
| `flushMs` | 40 | output write interval, 5–200 |
| `textFlushMs` | 100 | the same for `/text.ts` and `/subs.ts`, 5–1000 |
| `avRingBytes` | 8 MiB | most AV data kept |
| `tablesRingBytes` | 1 MiB | most tables data kept |
| `maxBacklog` | 16 MiB | a reader with more queued is dropped |
| `maxReaders` | 4 | per stream |
| `maxEventClients` | 4 | event streams |
| `statsMs` | 1000 | `stats`/`signal` interval |
| `psi` | `'box'` | default of the tune option `psi` |
| `latm` | `'pass'` | default of the tune option `latm` (the app's engine asks for `'adts'`) |
| `text` | `'pass'` | default of the tune option `text` (`'drop'`: leave out teletext and subtitles, [POST /tune](#post-tune)) |
| `fill` | `'off'` | default of the tune option `fill` ([POST /tune](#post-tune)) |
| `tablesIdleMs` | 15000 | AV tunes: pause the tables stream that long after its last reader; 0: never |
| `tickMs` | 5000 | `tick` interval |
| `checkMs` | 500 | detection and clean-up check interval |
| `onEvent` | `null` | `function (event)`: every event as on `/events` |
| `onQuit` | `null` | `function (reason)` after shutdown |
| `logToConsole` | false | also write the log to the console (PC tool `--verbose`) |

## 12. Mapping to the engine interface

| engine interface | service |
|---|---|
| `state.phase` `idle`, `tuning`, `waitPsi`, `waitKeyframe`, `playing`, `error` | the same names ([§3](#3-phases)); `paused` stays engine-side |
| `tracks.video` `{ codec, width, height, interlaced }` | `facts.video` (plus frame rate, SAR/DAR, aspect, AFD) |
| `tracks.audio[]`, `tracks.subs[]`, `tracks.teletext` | `facts.streams[]` by `kind`; labels are the engine's job |
| `teletext` messages, `engine.teletext()` | `GET /text.ts`, decoded in the page |
| `subtitle` messages | `GET /text.ts` or `GET /subs.ts`, decoded in the page |
| `radiotext` `{ text, title, artist }` | `radiotext` event, or `hello.radioText`; cleared by the engine at the end of the tune |
| `tracks.scrambled` | `error SCRAMBLED` (`facts.ca`, a CA descriptor alone, is not taken as proof) |
| `firstFrame.zapMs`, `method` | `timing.start` (stream start in the service; the first picture is AVPlay's), `timing.method` |
| `signal` `{ lock, level, quality }` | `signal` event, same names, 0–100 |
| `box` | `POST /find` |
| `stats` `{ kbps, rtpLoss, ccErrors }` | `stats` event, same names (plus details) |
| `error.code` | `BOX_UNREACHABLE`, `TUNERS_BUSY`, `NO_DATA`, `SCRAMBLED` as in [§5](#5-errors) |
