# Samsung Tizen TV: what a live-TV web app meets

How a Samsung TV behaves as a platform for a web app that plays live DVB-C streams (here from a
FRITZ!Box): the players, the background service, the remote control, the app lifecycle and the
toolchain. It can be read without the rest of this repository, which holds the app the
findings come from, Fritizen. The FRITZ!Box side is in [fritzbox.md](fritzbox.md).

"Samsung" and "Tizen" are marks of other parties; this is not Samsung documentation.

## Contents

- [Scope and markers](#scope-and-markers)
- [1. Web platform](#1-web-platform)
- [2. Ways to play a live DVB stream](#2-ways-to-play-a-live-dvb-stream)
- [3. AVPlay](#3-avplay)
- [4. WASM Player (`tizentvwasm.ElementaryMediaStreamSource`)](#4-wasm-player-tizentvwasmelementarymediastreamsource)
- [5. Tizen Sockets from WebAssembly](#5-tizen-sockets-from-webassembly)
- [6. The background service (web service application)](#6-the-background-service-web-service-application)
- [7. Remote control and keys](#7-remote-control-and-keys)
- [8. App lifecycle](#8-app-lifecycle)
- [9. Storage](#9-storage)
- [10. Processor load on the TV](#10-processor-load-on-the-tv)
- [11. Toolchain and installing](#11-toolchain-and-installing)
- [12. Other model years (desk study, nothing measured)](#12-other-model-years-desk-study-nothing-measured)
- [13. Not known](#13-not-known)
- [Sources](#sources)

## Scope and markers

- **TV:** one Samsung The Frame 55" GQ55LS03BG (model code LS03B, 2022 platform), Tizen 6.5,
  Chromium 85 (`85.0.4183.93`), firmware T-PTMDEUC-1722.1, AVPlay 6.0, Web API 3.0, 4
  logical cores, 1.87 GB memory. Wi-Fi only (2.4 GHz band, 144 Mbit/s).
- **Remote:** a Samsung Smart Remote of The Frame (2023), which has few keys.
- **When:** December 2026. Other models and Tizen versions are **untested**.
- **How:** test apps that ran unattended and sent a report to a PC, test apps a viewer rated
  with the remote, and the finished app. An unattended run reports what the media clock did,
  not what the screen showed.
- **Markers used below:**
  - **measured**: seen on this TV (where a person looked or listened, it says so);
  - *inferred*: reasoning that the data support but do not prove;
  - **untested** / **unknown**: nobody looked;
  - **documented**: Samsung's or Tizen's documentation as read (listed under
    [Sources](#sources)), not checked on the TV unless it says so;
  - **reported**: seen by a viewer at the TV without a recorded value, or reported by another
    project.

## 1. Web platform

- **measured** Web apps run in Chromium 85 from a `file://` origin, viewport 1920×1080,
  device pixel ratio 1.
- **measured** `SharedArrayBuffer`, shared `WebAssembly.Memory` and workers work without
  cross-origin isolation. Workers start from file URLs and from Blob URLs.
  `WebAssembly.instantiateStreaming` and `fetch` of packaged files work.
- **measured** **No WebAssembly SIMD** (`GetSupportedInstructions()` returns only `mvp`).
- **measured** A worker with a WebAssembly module (Rust, section 11) was ready 211–327 ms after
  its start and had the box's three channel lists (207 channels) after 731–793 ms.
- **measured** A packaged app can read the FRITZ!Box's channel lists by XHR and `fetch`
  (desktop Chromium blocks the same request for lack of CORS headers), POST `text/plain` to
  a local service (200 in 12–17 ms), and read an endless HTTP response incrementally with
  `fetch` and a stream reader, in the page and in a worker (one connection held for 15
  minutes without a reconnect).
- **measured** A packaged app with `<access origin="*">`, the internet privilege and the server
  in the policy's `connect-src` reads files of **another origin on the internet that sends no
  CORS headers** by `XMLHttpRequest` (`responseType` `arraybuffer`, the status readable: 200 and
  404 told apart; 209 requests to one HTTPS server without a failure). A picture made from such
  bytes (`Blob`, `blob:` URL, `Image`) is the page's own: the canvas it is drawn into can be
  read (`getImageData`), changed (`putImageData`) and stored (`toBlob`). Fritizen loads its
  channel logos this way ([logos.md](logos.md)).
- **reported** (168 logos seen on the screen, no failed load): a packaged app may also load
  pictures from another origin **with CORS** (`img.crossOrigin = 'anonymous'`, a server that
  sends `access-control-allow-origin: *`), SVG and PNG, draw them into a canvas and read the
  canvas back. A `blob:` URL of such a PNG works as a CSS `background-image` through a custom
  property.
- **measured** A **Content-Security-Policy** in a `<meta>` element of the packaged page works
  when it names `'self'` and `file:` for scripts, workers, styles, fonts and objects. Compatible
  with it: the platform's script `$WEBAPIS/webapis/webapis.js`, AVPlay's `<object>`, a
  WebAssembly module in a worker, requests to `http://127.0.0.1` and to the home network,
  `blob:` pictures. `script-src` needs `'unsafe-eval'`: Chromium 85 compiles WebAssembly only
  with it.
- **measured** CSS: flexbox `gap` works, `inset` does not; `font-variation-settings`,
  `tabular-nums` and `will-change` work. One system font serves all generic families; it has
  tabular figures and the glyphs ◄ ► ▲ ▼. Fritizen bundles its fonts and keeps to a Chromium
  76 baseline (no `inset`, no flexbox `gap`) so that older TVs stay possible.
- **measured** `MediaSource` does not accept `video/mp2t`. It accepts MP4 with H.264, HEVC,
  AAC, AC-3 and E-AC-3 (what it then plays: section 4).
- **measured** For DOM work (moving a focus bar, updating about ten text nodes, scrolling a
  list of 11 rows) the TV behaved like a desktop PC with **6× CPU throttling** in Chromium's
  DevTools. With one render pass per animation frame and list rows moved by `transform`, a
  key press cost 9–12 ms of main-thread work (median) and the changed frame came 18–21 ms
  after the key (median; p95 25–31 ms). The display runs at 60 Hz. First contentful paint
  came 1.2–1.3 s after navigation start.
- **measured** Fritizen's interface with simulated channels: a list or guide step that refills
  all rows took up to 27 ms, ordinary steps at most 11.9 ms (list) and 15.9 ms p95 (guide). Over
  500 channel changes the number of DOM elements and the TV's free memory stayed level. The
  interface's boot took 101–119 ms against 20 ms on the PC at 6×; *inferred*: the single
  `registerKey` calls, one per key (`registerKeyBatch` not tried).
- **measured** `performance.memory` is rounded to buckets and useless;
  `tizen.systeminfo.getAvailableMemory()` works (1.5–2 ms per call). `tizen.systeminfo`'s
  `CPU` load is one value for the whole TV (**documented**: no per-core or per-process
  figure).
- **measured** `webapis.network` reports connection type 1 on this TV's Wi-Fi. *inferred* (one
  log): the synchronous `webapis.network.isConnectedToGateway()` took about 0.2 s.

## 2. Ways to play a live DVB stream

The box streams RTSP with RTP over UDP. On this TV:

| way | result |
|---|---|
| `webapis.avplay.open('rtsp://…')` with the box's URL | **fails** (**measured**): `open()` succeeds, `prepareAsync` ends after 26 ms with `InvalidAccessError: PLAYER_ERROR_INVALID_OPERATION` (code 15); no RTSP session reaches the box. **documented**: "Samsung TVs do not support the UDP protocol"; RTP unicast is offered only on hotel TVs (`AVPlayExtension`). |
| `MediaSource` with a transport stream | not possible: no `video/mp2t` (section 1); with fragmented MP4 it plays progressive H.264 and fails on interlaced H.264 (section 4) |
| a plain `<video src>` | plays an MP4 file, interlaced H.264 included (**measured**, section 4); it needs a URL the platform's player opens by itself, so for live TV it is the relay way below with another front. The box's `rtsp://` URL in `<video src>`: **untested** |
| WebAssembly receives RTP (Tizen Sockets) and feeds the WASM Player elementary streams | reception works (section 5); the player rejects MPEG-2 video and decodes interlaced H.264 only in software, with visible artefacts (section 4) |
| **a background service in the app package receives RTP and serves the transport stream on `http://127.0.0.1`, AVPlay plays that** | **works for every stream type of the box** (**measured**); AVPlay decodes and deinterlaces the picture itself. Fritizen uses this way (sections 3 and 6). |
| the same relay on another machine in the home network | works (**measured**, one case from a PC), and no faster: clock running 4.32 s after the request, 4.37 s with the relay inside the TV (4 s buffer) |

## 3. AVPlay

### What it plays

- **measured** An endless transport stream over HTTP from the service, sent chunked without
  `Content-Length`. AVPlay connects 0–110 ms after `prepareAsync` is called, identifies
  itself as `samsung-agent/1.1` and sends `Range: bytes=0-`. Files play too (H.264 720p50 and
  MPEG-2 576i recordings served from a PC; AVPlay read the whole H.264 file once during
  prepare and then again from the start).
- **measured** Video: H.264 720p50, 1080i and 576i, MPEG-2 576i (reported by AVPlay as
  `video/mpeg` 720×576). A viewer rated the picture good for all four kinds; AVPlay
  deinterlaces itself. Audio: MP2, AC-3, AAC in ADTS. **Not** AAC in LATM (below).
  **documented** (2022 TV video specification): the TS container, MPEG-2 video up to
  1920×1080; streaming over HTTP and HTTPS.
- **measured** AVPlay plays from the **oldest byte** it is given. A relay that keeps a buffer
  must start each reader at the latest entry point (keyframe), or the picture runs behind
  live (6.4 s seen when a relay handed over 6 s of buffered stream at once).
- **measured** The H.264 broadcasts have no IDR pictures; AVPlay starts on the box's streams
  as they are.

### The calls and their order

As used by Fritizen (`js/engine/avplayer.js`) and **measured** to work on this TV; the script
`$WEBAPIS/webapis/webapis.js` and an `<object type="application/avplayer">` element are needed
(**documented**).

1. `open(url)` (state IDLE), `setListener({…})`. The first `setListener` of a page took
   175 ms once.
2. In IDLE: `setDisplayRect(0, 0, 1920, 1080)` (1920×1080 coordinates), `setDisplayMethod(…)`,
   `setBufferingParam('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', n)` and the
   same for `'PLAYER_BUFFER_FOR_RESUME'`.
3. `prepareAsync(ok, failed)` (state READY); then `getTotalTrackInfo()`.
4. `play()` (state PLAYING); `setSelectTrack('AUDIO', index)` only from here on.
5. `stop()` and `close()` before the next `open()`. One player at a time.

- **measured** `oncurrentplaytime` comes only every 0.49–0.50 s, so it sees a start up to
  0.5 s late. After `play()` the media clock holds from `onbufferingstart` to
  `onbufferingcomplete` and runs at all other times. The nearest a page can see of the first
  running picture is the first movement of `getCurrentTime()`; Fritizen samples it every 40 ms.
- **measured** AVPlay also sends `onbufferingstart` and `onbufferingcomplete` back to back
  (0–2 ms apart) while its clock runs on. Such pairs are not interruptions; count a hold only
  where the clock falls behind.
- **measured** Closing a player before it runs is safe: 6 players were stopped during
  `prepareAsync`, 2 between `prepareAsync` and the first movement of the clock, and 5 right
  after `play()`; the next player never failed.

### Buffer and start time

- **measured** From the tune request to a running media clock: 10.3–10.4 s with AVPlay's
  default buffering (`onbufferingprogress` climbs by 25 % about every 2.45 s at the live rate,
  and the clock starts with `onbufferingcomplete`), 4.3–4.4 s with `setBufferingParam` at 4 s,
  **1.6–1.7 s at 1 s**. With 2 s or more the clock started B + 0.3–0.4 s after the first byte.
  With 1 s, `prepareAsync` is the floor: when it is done the buffer is full or nearly full.
- **documented**: `setBufferingParam(PLAYER_BUFFER_FOR_PLAY | _RESUME,
  PLAYER_BUFFER_SIZE_IN_SECOND, n)`, only in the IDLE state, "must be at least 4 seconds";
  `n` is an unsigned long. The default is "32MB or 10 seconds of playable data, and 20 seconds
  time-out". **measured**: 1 s, 1.5 s and 2 s are accepted without an exception (whether 1.5 s
  is really used cannot be seen from outside).
- **measured** `setTimeoutForBuffering(1)` does not do what the documentation says ("the
  onbufferingcomplete callback is invoked, irrespective of buffering progress"): the start came
  no earlier, alone or with a 1 s buffer, and with the latter holds followed (one case each).
- **measured** `prepareAsync` took 1.1–1.6 s on a stream that had just begun (eight cases; by
  channel: next section) and 0.42 s when 6 s of stream were handed over at once; the clock then
  ran 0.44 s after `open()`.
- *inferred* What protects against delivery gaps is the media AVPlay holds when it starts:
  about 1.1–1.6 s with the 1 s setting, about B + 0.3 s with 2 s or more. The stream arrives at
  the live rate, so that cushion stays. Delivery gaps of up to 360 ms were seen on this TV.
- Fritizen's default is 1 s for PLAY and RESUME; the setting "Puffer" offers 1, 2 and 3 s.

### Channel change: time, black screen, blocking `stop()`

A channel change closes the player and opens a new one on the new stream.

- **measured** `stop()` is synchronous and **blocks the page for about 0.1–0.3 s** (0.59 s once
  while the app was being hidden); `close()` takes 15 ms or less. AVPlay closes its HTTP
  connection during the two calls. Fritizen draws the new channel's infobar first and stops the
  player afterwards.
- **measured** **The screen is black** from `stop()` until the new picture (a viewer, five
  changes).
- **measured** Most of the change is AVPlay's own work before its clock runs, with data
  already flowing, and it **grows as the bit rate falls** (1 s buffer):

  | channel | typical bit rate | AVPlay's part |
  |---|---|---|
  | Das Erste HD (720p50) | about 11–12 Mbit/s | 1.2–2.2 s |
  | ProSieben (MPEG-2) | about 6–7 Mbit/s | 1.6–2.9 s |
  | QVC HD (1080i) | 7–9 Mbit/s | 1.5–3.6 s |
  | Lilo.TV (576i) | about 3 Mbit/s | 2.9–3.6 s |
  | radio | | 3.3–4.3 s |

  Nearly all of it passes before AVPlay reports its first buffering; buffering itself then took
  0–0.5 s, and the clock moved 85–259 ms after `play()`. In 16 changes `prepareAsync` took
  0.6–1.7 s to HD channels and 2.3–3.3 s to SD channels, MPEG-2 and H.264 576i alike, although
  the first keyframe was there after 0.4–0.6 s for both. *inferred*: AVPlay waits for an amount
  of data before it is prepared (next point).
- **measured** **2 MiB of zero bytes in the video stream, ahead of the first start code, shorten
  the change:** Lilo.TV 4.1 → 2.0 s, ProSieben 2.7 → 1.8 s, Das Erste HD 2.0 → 1.7 s (within its
  spread), with short holds in 7 of 9 tunes instead of 4 of 18. The same bytes as null packets
  gain nothing, radio included. *inferred*: AVPlay counts what its demultiplexer finds in the video
  stream ([measurements.md §3.10](measurements.md#310-bytes-without-content-ahead-of-the-first-picture)).
- **measured** What did not shorten AVPlay's part: waiting for a keyframe before `open()`
  (six changes, 1.6–2.7 s as without); serving only the tuned programme in the PAT, or a
  reduced PMT (one tune each on an SD and a radio channel: 3.49–3.57 s on Lilo.TV with every
  variant). So AVPlay does not wait for the PMTs of the other programmes the box's PAT lists.
- **measured** The whole change, request to running picture, through Fritizen: TV channels
  1.5–4.6 s, radio 3.5–4.9 s (among them 100 changes across 19 multiplexes). Of that, the stream
  began to flow to AVPlay 0.15–1.04 s after the request (the box's part and the wait for the
  next keyframe). The tables are in [measurements.md](measurements.md#3-channel-change).
- **measured** **Now and then AVPlay's clock does not start:** in 5 of 95 tunes of real
  channels AVPlay was prepared and `play()` returned, but the clock did not move within 4 s;
  five channels on five multiplexes, each of which played normally in its other four tunes.
  AVPlay opened once more on the same stream played each of them, 7.3–12.6 s after the
  request. The cause is **unknown**.
- **documented, untested** Ways around the close and open:
  - *One HTTP connection, the relay switching the channel underneath.* Not documented for a
    plain transport stream: tracks are read at prepare, `PLAYER_MSG_RESOLUTION_CHANGED` exists
    only "during adaptive streaming playback", and a format or timestamp break can be signalled
    only in HLS (`#EXT-X-DISCONTINUITY`). *inferred*: it could work between channels of the same
    codec and format and would fail between H.264 and MPEG-2.
  - *A second player.* `AVPlayStore` allows up to four player instances with parallel
    pre-buffering, and `setVideoStillMode` keeps the last frame. The box gives a device one
    stream ([fritzbox.md](fritzbox.md)), so the next channel cannot be buffered ahead; a still
    could at most replace the black screen. Whether two players decode at once on Tizen 6.5 is
    not documented (`IN_APP_MULTIVIEW` "is available since Tizen version 7.0").
  - *A live HLS playlist from the relay.* *inferred*: slower, since it needs whole segments
    before playback.
  - `suspend()`/`restore()` exist for an app that is hidden.

### Short holds

- **measured** **A hold right after the start:** in 8 of 36 tunes watched for about 2 s or
  more, the clock stopped again 19–41 ms after it first moved and AVPlay reported buffering
  for 210–257 ms (434 ms once). Seen on Das Erste HD (6 of 12 changes from radio) and QVC HD
  (2 of 5), not on radio, Lilo.TV, ProSieben or wedotv Movies HD. A viewer did not notice the
  434 ms one. Such holds came on HD with buffers of 2 s and less, not with 4 s.
- **measured** **Short holds that a larger buffer does not cure**, QVC HD (H.264 1080i, AC-3,
  7–9 Mbit/s), one 2-minute tune per buffer: 6 holds with 1 s (256 ms right after the start,
  then up to 51 ms within 24 s), none with 1.5 s, 3 with 2 s (176 ms after 44.6 s, then 0 and
  1 ms). The longest gap between datagrams up to the last hold was 48 ms, and the stream was
  clean (no PCR jump, no audio PTS gap, no loss).
- **measured** Other channels with 1 s, nobody watching:

  | channel | length | holds |
  |---|---|---|
  | Das Erste HD, ProSieben, Bayern 1 | 2–3 min each | none; the media clock never more than 3 ms behind |
  | Das Erste HD | 30 min | none |
  | Das Erste HD, the teletext and subtitle PIDs left out | 5 min | 21, 108 ms in all |
  | ProSieben | 10 min | 43, 122 ms in all, most in the first minute; no loss, 8 delivery pauses over 100 ms (up to 151 ms) |

- *inferred*: these holds are AVPlay's own, not the network's or the stream's; their cause is
  unknown. The QVC HD video arrives about 1.1 s ahead of its audio
  ([fritzbox.md](fritzbox.md#video-arrives-ahead-of-its-audio)), the same with every buffer,
  so that alone does not explain them.
- **reported** With the 1 s buffer a viewer heard very short sound drop-outs in the evening, on
  QVC HD and once on ProSieben, with delivery pauses of 150–360 ms and no loss. None were heard
  by day.
- **measured** **After bursts of lost packets AVPlay can give the stream up without an
  error:** three times in 9.5 hours it closed its HTTP connection to the relay while the relay
  still received 9–13 Mbit/s, and reported neither an error nor a stall; 96, 305 and 168 RTP
  packets had been lost since the tune. Opening the channel again played after 2.5–4.1 s. So the
  relay has to watch for a reader that is gone
  ([measurements.md §7.5](measurements.md#75-eight-hours-on-one-channel-with-a-stream)).

### Audio tracks, subtitles, teletext

- **measured** `getTotalTrackInfo()` after prepare does not list every audio stream: on Das
  Erste HD two of four (both MPEG audio, language "deu", 256 kbit/s), no AC-3 and no clean
  audio; on ProSieben MP2 and AC-3 (`audio/x-ac3`, 384 kbit/s); on QVC HD its one AC-3 track.
  AAC shows as `audio/mpeg`. On TV channels the audio tracks have the indexes 1 and 2, on a
  radio channel the one audio track has index 0. The first audio track plays by default
  (`getCurrentStreamInfo()`).
- **measured** Two tracks with the same language cannot be told apart from AVPlay's
  `extra_info`. Fritizen maps AVPlay's audio tracks to the PMT in index order by codec family
  and language.
- **measured** `setSelectTrack('AUDIO', i)` switches while playing (MP2 → AC-3 → MP2 on
  ProSieben, the audio-description track on Das Erste HD); the clock keeps running and
  `getCurrentStreamInfo()` shows the new track. **documented**: only in PLAYING or PAUSED, so
  a choice has to be applied again after every channel change.
- **measured** DVB subtitles and teletext show as one TEXT track without a type (`-1`,
  `text/plain`, no language). **documented**: AVPlay's subtitle formats are SAMI, SubRip,
  SMPTE-TT, WebVTT and Closed Caption ("TTML and DFXP subtitles are only supported for Smooth
  Streaming"); DVB subtitles and teletext are not among them. An app has to decode and draw
  them itself, as Fritizen does.

### Picture: video plane, overlays, proportions

- **measured** The picture is on the TV's video plane, not in the page: CSS transforms on
  the `<video>`/object element do not reach it. **HTML is visible above the full-screen
  picture** (a viewer confirmed it in five cases), and the page kept its frame rate:
  `requestAnimationFrame` intervals of 17.0 ms (p95) above HD video, 16.9 ms above MPEG-2
  video and 17.4 ms without video; with a translucent panel and an animated element 22–28 ms
  (p95, median 20 ms) with and without video alike.
- **measured** `setDisplayRect(0, 0, 1920, 1080)` and `setDisplayMethod` with
  `PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO` and `PLAYER_DISPLAY_MODE_FULL_SCREEN` are accepted.
  **documented**: the modes are LETTER_BOX, FULL_SCREEN and AUTO_ASPECT_RATIO;
  `setDisplayMethod` is allowed in IDLE, READY, PLAYING and PAUSED.
- **measured** `setDisplayRect` with a smaller rectangle makes the picture smaller, also while
  it plays, without a hold; the page around it stays usable. The `<object>` element can keep its full size
  ([measurements.md §5.3](measurements.md#53-picture)).
- **measured** `setVideoRoi` answers
  `NotSupportedErr: PLAYER_ERROR_FEATURE_NOT_SUPPORTED_ON_DEVICE (code 9)` (**documented** for
  B2B products only). With only these display modes, and `setDisplayRect` rejecting negative
  values (**documented**), there is no way to crop ("zoom") on this TV.
- **measured** With AUTO_ASPECT_RATIO a viewer saw the right proportions on QVC HD (1080i,
  16:9) and Lilo.TV (720×576, display aspect 20:11). With FULL_SCREEN an old 4:3 programme
  looked stretched in width (*inferred*: FULL_SCREEN stretches 4:3 to 16:9). A 4:3 programme
  with AUTO_ASPECT_RATIO has **not** been looked at.

### AAC-LATM radio

- **measured** **AVPlay plays no sound from AAC in LATM/LOAS (stream type 0x11)**, the framing
  of the FRITZ!Box's radio channels. `prepareAsync` succeeds, AVPlay lists one audio track
  (`audio/mpeg`, bit rate 0), its clock runs, and a listener heard nothing (Bayern 1).
  **documented**: Samsung's 2022 media specification names AAC and HE-AAC for the TS
  container, neither LATM nor LOAS.
- **measured** **The same audio rewrapped as ADTS (stream type 0x0F, in a PMT of the
  relay's own) plays with good sound** (Bayern 1 twice, Bayern 2 once, AAC-LC 48 kHz
  stereo). AVPlay then reports a bit rate (123–158 kbit/s). AAC that a broadcaster sends as
  ADTS (wedotv Movies HD) played with sound too.
- **measured** The ADTS ID bit did not matter (MPEG-4 and MPEG-2 both good, one tune each).
- How the rewrap works: [fritzbox.md](fritzbox.md#radio-aac-in-latmloas). It costs no
  measurable processor time on the TV.

### The PAT: no programme behind the 32nd

- **measured** **AVPlay does not find a programme that stands behind the 32nd in the stream's
  PAT.** A cable multiplex of radio stations has a PAT of 46 programmes (200 bytes, in two TS
  packets). Given that PAT as it is, the 31st and 32nd programme played, and the 33rd, 34th,
  35th, 39th and 45th did not: `prepareAsync` failed twice with
  `PLAYER_ERROR_CONNECTION_FAILED` after about 5 s each, and AVPlay listed no track. Their
  sound is of the same kind as that of the stations that play.
- **measured** **With a PAT that names the tuned programme alone, every one of them plays**
  (seven stations, the 32nd to the 46th programme; the player's clock ran, nobody listened).
  The relay writes that PAT itself, with the transport stream id and the version of the
  broadcast one; the PMT keeps its PID. A TV channel (Lilo.TV) played with such a PAT too.
- *inferred* The limit is a count of programmes. A relay or player that hands AVPlay a whole
  multiplex's PAT should cut it down to the programme wanted. Figures:
  [measurements.md §5.4](measurements.md#54-radio-stations-that-do-not-play).

### Where AVPlay's processor time goes

- **measured** AVPlay's work appears in the app's own process (its load: section 10). Media
  pipeline threads (`render_thread`, OMX decoder threads, `httpsrc`, `queue2`, multiqueue,
  appsrc) took 19–26 % of one core on TV channels, two `task…` threads per tune 8–12 %, the
  browser's own threads 9–12 %; no single thread took more than 8.2 %. Audio decoding cost
  6.6–6.9 % of one core on MP2 and AAC alike.
- *inferred* from the thread names: AVPlay's pipeline (GStreamer-style source, queue and
  multiqueue, OMX decoders) runs inside the app's process (not documented).

## 4. WASM Player (`tizentvwasm.ElementaryMediaStreamSource`)

Fritizen does not take this way; the results are here for anyone who considers it. Tested with
the JavaScript API on the page's main thread, media-element rendering, and clips of 5–16 s cut
from recordings of the box's streams; all of it **measured** on this TV unless marked. "Plays"
means that the media clock ran in real time; where a person watched, it says so.

### What the TV offers

- Present in page and worker, version `7.7f072b3/7478af5/0639c6b-e6ae208-94e0d91`, API
  levels 1–7, features `base-emss`, `video-texture`, `software-decoding`,
  `construct-with-modes`, `low-latency-video-texture`, `ultra-low-latency`,
  `config-validation`, `backend-error`.
- Config validation (not a decode test):
  - video accepted: H.264 (High and Main), HEVC, VP9, AV1; **rejected: MPEG-2 in every
    spelling tried**, MPEG-1, MPEG-4 part 2;
  - audio accepted: AAC (`mp4a.40.2`, `mp4a.40.5`), AC-3, E-AC-3, MPEG audio as `mp4a.6B`,
    `mp4a.69`, `mp4a.40.33`, `mp4a.40.34` or `audio/mpeg; codecs="mp3"`, Opus, Vorbis, FLAC,
    PCM only as `SampleFormatS16`; rejected: `audio/aac`, `audio/mpeg`, `audio/mp2`,
    `codecs="mp2"`, `mp4a.67`.
- The source object has `mode`, `latency_mode`, `rendering_mode` (snake case), `duration`,
  `readyState`, `flush`, `close`; tracks have `appendPacket`, `appendEndOfTrack`,
  `getPicture`, `recyclePicture`, `setMediaKeySession`, `setWebGLRenderingContext`.
  `addVideoTrackAsync` takes 0–60 ms, `open()` to `sourceopen` 0–1 ms, `loadedmetadata` and
  `resize` (the configured size) come before the first packet, and a teardown reaches
  `detached` in 4–15 ms.

### What plays

| stream type | result |
|---|---|
| H.264 progressive (Das Erste HD 720p50; synthetic 1080p25 High with B-frames, 576p25 Main) | **plays, hardware decoding**; first packet to `playing` 187–407 ms |
| VP9 720p50 (synthetic) | plays, hardware decoding |
| H.264 interlaced (QVC HD 1080i25, Lilo.TV 576i25; any SPS with `frame_mbs_only_flag = 0`) | **hardware decoding fails** in every configuration; plays with `decodingMode: 'software'`, with interlace artefacts (below) |
| MPEG-2 video (ProSieben 576i) | **rejected** when the track is added |
| MP2 audio, AC-3 audio (2/0) | play, with hardware and software video |
| AAC radio (Bayern 1: LATM unwrapped to raw AAC with the AudioSpecificConfig as extradata, or ADTS frames) | plays; `canplay` 47 ms after the first packet |

*inferred* from the box's codec census ([fritzbox.md](fritzbox.md#8-what-the-streams-contain)):
of the 102 real TV channels only the 27 progressive H.264 ones would decode in hardware this
way, and the 37 MPEG-2 channels not at all, although the TV's decoder handles MPEG-2 for its
own tuner and for AVPlay.

### Track configurations that played

All with `latency-mode-normal`, `rendering-mode-media-element`, `source.duration` set to the
clip's length, tracks added with `addVideoTrackAsync` / `addAudioTrackAsync`, packets sent
with `appendPacketAsync`.

| stream | `mimeType` | `decodingMode` | other fields |
|---|---|---|---|
| Das Erste HD 720p50 | `video/mp4; codecs="avc1.640028"` | `hardware` | width 1280, height 720, framerateNum 50, framerateDen 1 |
| QVC HD 1080i25 | `video/mp4; codecs="avc1.640028"` | `software` | 1920, 1080, 25/1 |
| Lilo.TV 576i25 | `video/mp4; codecs="avc1.4D401F"` | `software` | 720, 576, 25/1 |
| synthetic 720p50 / 1080p25 / 576p25 | `avc1.640020` / `avc1.640028` / `avc1.4D401E` | `hardware` | as the stream |
| MP2 48 kHz stereo | `audio/mp4; codecs="mp4a.6B"` | `hardware` | sampleFormat `SampleFormatPlanarF32`, channelLayout `ChannelLayoutStereo`, samplesPerSecond 48000 |
| AC-3 48 kHz 2/0 | `audio/mp4; codecs="ac-3"` | `hardware` | as MP2 |
| AAC-LC 48 kHz stereo | `audio/mp4; codecs="mp4a.40.2"` | `hardware` | as MP2; extradata = AudioSpecificConfig (`11 90`) with raw frames, or ADTS frames without extradata |

- Video `extradata` empty; a packet is an access unit as it comes out of the PES (Annex B
  start codes, SPS and PPS in band before each entry picture). The codec string is built from
  the SPS (profile, constraint flags, level). Annex-B or avcC extradata and length-prefixed
  packets were accepted but never tried with a working timeline.
- The frame rate in the config is the frame rate (25/1 for 1080i25 and 576i25), not the field
  rate.
- Audio: one codec frame per packet (MP2 1152 samples, AC-3 1536, AAC 1024), every audio
  packet flagged `isKeyFrame: true`, DTS = PTS.
- Packet fields: `pts`, `dts`, `duration` in seconds (doubles), `isKeyFrame`, `isEncrypted:
  false`. The track's session id is 0 and packets without `sessionId` are accepted; width,
  height and frame rate per packet are optional and change nothing.
- **documented** The exact enum strings are only in the SDK sources (`library_tizen_emss.js`);
  `ValidateVideoConfig` takes three arguments.

### Rules

- **Every track's first PTS must be exactly 0.** A track that starts 1 ms late, or both
  tracks starting together at 16 ms, never reaches `canplay`: `readyState` stays 1, `play()`
  ends in `waiting`, although every packet was accepted and about 3 s were buffered. Audio at
  0 does not help a late video; video alone at 0.04 s fails as well. Only the end of the
  track releases such a player. (Tolerances below 1 ms were not tried.)
- **A negative PTS is rejected** at append, synchronously (`AppendInvalidPtsError`: "Packet
  has missing or negative pts."). **A negative DTS is accepted** (video DTS from −0.04 s with
  PTS 0 played like the control), although the SDK's error table lists "negative dts".
- **The first packet must be flagged as a key frame** (`AppendExpectsKeyframeError`, thrown
  synchronously). A non-IDR I-picture with a recovery-point SEI, flagged as key frame, is a
  valid start; the broadcasts, which have no IDR pictures, need no rewriting.
- **The decoding mode is chosen before the track is added** and never changed during a case
  (`activeDecodingMode`). `hardware-with-fallback` is not a fallback at run time: it read
  `software` right after the track was added, before any packet (tried with interlaced
  streams only). So an app has to read the first SPS first: `hardware` for
  `frame_mbs_only_flag = 1`, `software` for 0.
- **About 3 s can be buffered ahead** of `currentTime` in normal latency mode
  (`AppendBufferFullError`, "Platform's packet buffer overflow.", at 3.6 s ahead). It is
  back-pressure: appending again later works and playback is not affected.
- **Normal latency mode only.** Low and ultra-low latency start much faster (`playing` 3 ms
  after the first packet), but the SDK allows no B-frames there (**documented**), and the
  broadcasts have them. Low latency has no duration (`currentTime` reads `Infinity` after the
  end).
- First packet to `playing`: 187–407 ms in hardware, 270–770 ms in software (the longest for
  1080i). A loop restart took 87 ms and 123 ms. The decoder stays usable after a failed case.
- For a live stream these rules mean (designed, **not built**): rebase the video on the PTS
  of its entry picture and drop the leading pictures before it; start the audio with the frame
  nearest to that time, rebased to 0 as well. That leaves a constant audio/video offset of at
  most half an audio frame (MP2 12 ms, AC-3 16 ms, AAC 10.7 ms), below the detection
  thresholds of ITU-R BT.1359 (45 ms audio early, 125 ms late).

### Interlaced H.264 and MPEG-2

- **Interlaced H.264 fails in hardware** (1080i and 576i broadcasts, synthetic 1080i): a
  `video` error with code 3 and a source error `pipeline-error` ("Failed to prepare the
  pipeline for playback.") or `config-error`, when presentation is about to start: in normal
  latency after about 3 s were buffered (the point where a progressive stream reaches
  `canplay`), in low and ultra-low latency right after the first picture. No API call fails
  before it.
- **The interlace flag is the cause**, not size, frame rate or B-frames: a 1080p25 stream that
  plays in hardware fails like the broadcasts with nothing changed but `frame_mbs_only_flag = 0`
  in its SPS (still progressive frame pictures). Leaving out B-frames, giving 50/1 as the frame
  rate, putting size and frame rate on every packet, an IDR entry, audio or no audio, and the
  latency mode changed nothing.
- *inferred* Decoding itself is not the problem: `MediaSource` with fragmented MP4 decoded 79
  interlaced frames without a dropped or corrupt one and then failed in the same way when
  presentation began, while a plain `<video src>` of an MP4 file with the same 1080i video
  played to the end (642 ms after `src` was set).
- **Software decoding plays the interlaced streams** in real time (video alone and with sound;
  clock rate 0.992–1.007). But **a viewer saw interlace artefacts** on QVC HD, the worst on
  Lilo.TV, and the Lilo.TV picture squeezed in width, where AVPlay shows the same channels well.
  *inferred*: software decoding does not deinterlace, and the player shows the configured
  720×576 without the stream's aspect ratio (`MediaSource` reports 1047×576). `ended` comes
  0.15–0.47 s of media time early. The processor load was not measured.
- **MPEG-2 video is rejected** when the track is added, in every MIME spelling and decoding
  mode (20 spellings, asynchronous and synchronous, four modes: 160 combinations):
  `mp4v.60`–`.65`, `.6A` and every `codecs=` spelling give `ConfigInvalidCodecError`,
  `video/mpeg`, `video/mpeg2`, `video/mp2v`, `video/x-mpeg2` and `video/mp2t` give
  `ConfigInvalidMimeTypeError`.
- **untested** Video-texture rendering (decoded pictures handed to WebGL, the page draws
  them), the one option left on the hardware path: it bypasses the media element's video
  output, where the failure appears to sit, and needs a WebGL renderer.
- `MediaSource` on this TV plays progressive H.264 in fragmented MP4 when the first fragment
  starts at an IDR picture and at time 0 (with a non-IDR entry and a 0.1 s start offset it
  buffered nothing). It is no alternative for the interlaced streams.

### What a page cannot see or do

- **Dropped frames cannot be counted:** `getVideoPlaybackQuality()` and
  `webkitDecodedFrameCount` stay 0 for the WASM Player (and for plain file playback;
  `MediaSource` counts), and `requestVideoFrameCallback` exists but never fires, not for
  `MediaSource` either. `currentTime` is the pipeline's clock and would run on if pictures
  were dropped.
- **untested**, and needed for live TV: a gap or a timestamp jump inside a running track (a
  lost picture or audio frame, a PTS discontinuity, the 33-bit PTS wrap every 26.5 h); a
  track that runs dry while the other goes on; `source.duration` for a stream without an end
  (normal latency mode wants a duration); a change of the SPS in mid-stream (size, or
  progressive to interlaced, which needs the other decoding mode).
- **documented** (the SDK's sources) From C++ on a worker thread the same JavaScript API is
  called underneath. The synchronous `AppendPacket` is allowed only off the main thread,
  listeners are proxied to the main thread, a multithreaded app must follow
  `OnSessionIdChanged` and stamp its packets with the session id, and packet data is passed
  as a view into the shared WebAssembly heap. The software decoder is part of the platform's
  player (packets go in compressed), so the missing WebAssembly SIMD does not touch it
  (*inferred*).

## 5. Tizen Sockets from WebAssembly

Tested with one HD channel (Das Erste HD, about 1000–1200 RTP packets a second,
10–13 Mbit/s) over Wi-Fi. Fritizen does not use this way.

- **measured** A WASM module on a pthread worker spoke RTSP over TCP with the box and
  received RTP over UDP, with only the privilege `http://tizen.org/privilege/internet`.
  Sockets API level 1, host bindings active (`SOCKET_HOST_BINDINGS=1` is the SDK's default;
  `IsApiSupported("TizenSockets", n)` returns 0 where `tizentvwasm` is missing). Socket calls
  are not allowed on the main browser thread. No socket call failed in any run.
- **measured** `fcntl(F_SETFL)` on a socket aborts the program: create non-blocking sockets
  with `socket(…, SOCK_DGRAM | SOCK_NONBLOCK, 0)`. `MSG_DONTWAIT` is not mapped (pass 0).
  `poll()` must not mix sockets with other descriptors (an fd of −1 gives `EBADF`).
  **documented**: `select()` is slow; `recvfrom` dereferences `*addrlen`.
- **measured** `SO_RCVBUF` works and the TV grants double the request (256 KiB → 512 KiB,
  1 MiB → 2 MiB, 4 MiB → 8 MiB; `setsockopt` never failed); the default is 180 224 bytes.
  `SO_RCVTIMEO`, `getsockname` and binding port 0 work (an even RTP port took 1–6 tries);
  `TCP_NODELAY` is **documented** as supported.
- **measured** One `recvfrom` costs 10–70 µs (1 µs on the PC); at 1200 packets/s about 10 %
  of one core. A loop of `poll()` over non-blocking sockets, drained until `EAGAIN`, spent
  80–96 % of its time waiting; a blocking loop with `SO_RCVTIMEO` received as well.
- **measured** **The receive buffer was never the limit.** Nine runs of 60 s with 256 KiB,
  1 MiB and 4 MiB requested lost no packet at any size (571 000 packets in all), and the box's
  RTCP sender reports counted exactly what had arrived. The largest backlog drained in one
  wake-up was 136 packets (with 512 KiB granted).
- **measured** **Delivery pauses are delays, not losses, and they are the network's.** During
  the longest pauses the loop woke and found the socket empty; the receive thread itself was
  never more than about 10 ms late. After a pause the packets came in a burst, at most 108 in
  20 ms (about 57 Mbit/s for that moment).
- **measured** One further run lost 20 of 55 209 packets (0.036 %). *inferred*: on the Wi-Fi
  path, not in the TV's socket.
- Pauses and losses over Wi-Fi and wired:
  [fritzbox.md](fritzbox.md#9-delivery-over-wi-fi); the round trips of the RTSP requests from
  the TV: [fritzbox.md](fritzbox.md#2-tuning-by-rtsp).

## 6. The background service (web service application)

Fritizen's relay runs as a web service inside the app package (`config.xml`:
`<tizen:service id="Fritizen01.Relay">` with `<tizen:content src="service/main.js"/>`).
**documented**: a web service is a second application in the same package; its module exports
`onStart`, `onRequest` and `onExit`.

- **measured** **It runs with Samsung's Public certificate** and public-level privileges.
  **documented**: "The TV Web service requires partner-level certification in Tizen 3.0".
  Fritizen's service has no on-boot or auto-restart attributes (**reported** by the Vetro
  project: a public-level certificate may not get an on-boot start honoured).
- **measured** `tizen.systeminfo.getCapability('http://tizen.org/feature/web.service')`
  returns **false**, yet the service is registered and runs. Do not gate on it (Samsung's
  Smart Hub preview guide advises to). So this way rests on measured behaviour, not on a
  documented promise: a firmware update could change it.
- **measured** **Runtime: Node v12.16.3** (V8 8.5, OpenSSL 1.1.0), platform `tizen`, arch
  `arm`, inside the shared process `/usr/bin/wrt-service`; the service's files are under
  `/opt/usr/apps/<package>/res/wgt/`. All probed modules load (`net`, `dgram`, `http`,
  `fs`, `os`, `child_process`, `url`, `events`, `crypto`, `worker_threads`); the `tizen`
  object exists. `os.tmpdir()` is `/tmp`, and the service can write there. The wrapper saw
  `onStart`, then `onRequest`, at every start.
- **reported** by the Vetro project: on Tizen 6.5 to 9 its service runs inside Samsung's
  shared `wrt-service` process, so a service must **never call `process.exit()`** (Fritizen's
  ends itself with `tizen.application.getCurrentApplication().exit()` and catches uncaught
  exceptions), and its memory counts in that process; Tizen 4 and 5.5 run Node 4.4.3, Tizen 9
  Node 18.18.2; on a 2025 TV (Tizen 9) loopback was blocked for the app (one report; more in
  [section 12](#12-other-model-years-desk-study-nothing-measured)). **documented**: Samsung's
  signage FAQ says there is no Node.js since Tizen 6.5 (said of signage; this TV contradicts
  it for TVs).
- **documented** Since Tizen 2.4 a service gets only explicit launch requests with its app
  id. **measured**: the page starts it with
  `tizen.application.launchAppControl(new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/service'), '<pkg>.<name>', …)`
  (privilege `application.launch`); the call mostly succeeded in 131–321 ms and took
  1.1–2.0 s at page load three times. The service answered its first ping
  **1.1–2.4 s after a launch at page load**, and 0.85–0.92 s after a launch while the page was
  already running (two runs). A page that asks it before it answers must wait and not take the
  silence for a fault. Fritizen's engine launches it as soon as its script loads.
- **measured** The page reaches the service on `http://127.0.0.1:<port>` (loopback works on
  this TV), and so does AVPlay. A fixed port could collide with another app's; none did.
- **Lifetime:** **documented** "automatically terminated after 5 minutes" (Smart Hub preview
  guide) unless it ends itself. **measured**: with the app in the foreground it was not ended.
  It ran 421 s without a stream (the page asked it every 20 s, which may have counted as
  activity) and up to 9.4 h with streams, also while the page was loaded anew. **untested**:
  longer; standby; Art Mode.
- **measured** **A service that ends itself goes on answering for about a second** (up to 1.04 s
  after the quit, no longer at 1.54 s; Node 12, other versions untested), on the connections
  already open and with its old start time. An event stream opened again in that time got an
  answer too. A client must not take such an answer for a service that is back. Fritizen's
  engine counts the service as gone at the first ping without an answer, at least 1.5 s after
  the shutdown, then launches a new one; the picture was back 4.5 s after the quit.
- **measured** **When the app is hidden the page's timers stop completely** (a 500 ms
  interval did not fire once in 9.9 s), **while the service keeps running and receiving.** So
  the service must own the clean-up: Fritizen's ends the box session by itself when the
  player's connection has been gone for 4 s or the page has been silent for 10 s. A service
  can bring its app back to the foreground with `tizen.application.launch('<app id>')`.
- **measured** `process.memoryUsage()` fails (`EACCES` in `uv_resident_set_memory`), and
  `/proc/self/statm` and `/proc/self/status` are not readable; the V8 heap (3–9 MB) and
  `getrusage` max RSS (54–80 MB) work. `dgram`'s `setRecvBufferSize` is granted double (2 MiB
  asked, 4 MiB granted; 4 MiB asked, 8 MiB granted). Node 12's `dgram` has no `recvmmsg`, so
  every datagram is one event.
- **measured** **What the service can read about the TV's memory:**

  | readable | refused or absent |
  |---|---|
  | `/proc/meminfo`, with the CMA figures | `/proc/pressure/memory` (`ENOENT`) |
  | `/proc/swaps`; `/sys/block/zram0/mm_stat` and `disksize` | `/sys/fs/cgroup/memory/memory.stat` (`ENOENT`) |
  | `/sys/kernel/debug/dma_buf/bufinfo` (number and bytes of the dma-buf buffers) | `/proc/vmstat` opens, but has none of the counters looked for (swapping, page faults) |
  | `stat`, `status` (`VmSwap`, `RssAnon`, `RssFile`) and `cmdline` of the processes below | the service's own process |

  Only nine processes at a time held 1 MB or more: the app's process, its web process and two
  plugin processes (`efl_webprocess`, `efl_pluginprocess`), a process named after the service
  (*inferred*: its launcher; the service itself runs under another pid), and four small ones of
  the system. No process of the TV's own interface, its players or other apps was among them, so
  memory they take shows in the totals only. A pass over all these files took 87 ms,
  `/proc/meminfo` with swap 1.4 ms.
- **measured** `tizen.systeminfo.getAvailableMemory()` follows `MemAvailable` of
  `/proc/meminfo` within 0.6–2.2 MB in the median: cache counts as free. The TV has a compressed
  swap (zram) of 935 MB; about 800 MB were in it, taking 230–250 MB of memory. In the first 5
  minutes after a cold start the TV moved 309 MB into it, and the free memory rose from 542 to
  717 MB: a memory figure taken right after switching on says little. Once an hour the free
  memory drops by 80–106 MB for half a minute at most (*inferred*: a process of the TV that
  cannot be seen).
- **measured** Processor time: 152–200 µs per RTP datagram, whatever it carries (18.8 µs on the
  PC; *inferred*: the TV's cores are 7–8 times slower for this JavaScript work). In percent:
  section 10.
- Over Wi-Fi the service's receive path sees pauses and at times losses
  ([fritzbox.md](fritzbox.md#9-delivery-over-wi-fi)). **measured**: while the app was being
  hidden and the TV switched screens, the packet rate fell to a quarter for two seconds and 34
  packets (0.27 %) were lost.

## 7. Remote control and keys

- **documented, measured** Keys other than the arrows, Enter and Back must be registered
  with `tizen.tvinputdevice.registerKey(name)`; `getSupportedKeys()` lists the candidates
  (without those three). On this TV 46 keys are registrable, among them `MediaPlayPause`,
  `Guide`, `ChannelList` and `Exit`; registering all 46 took 90 ms, none failed. Fritizen
  registers 24 and leaves volume, Menu, Tools, Source, the media keys, Search and E-Manual
  to the TV.
- Key codes (`keyCode` of the DOM event):

  | key | code | on the Smart Remote |
  |---|---|---|
  | ◄ ▲ ► ▼ | 37 38 39 40 | yes: ◄ ► **measured**; ▲ ▼ **documented** (mandatory keys) and **reported**, not recorded |
  | OK (Enter) | 13 | yes, **measured** |
  | Back | 10009 | yes, **documented** (mandatory key) and **reported**, not recorded |
  | CH up / down | 427 / 428 | yes, the CH rocker, **reported** |
  | Guide | 458 | the CH rocker pressed: opens the guide, **reported**; the code is *inferred* from Samsung's key list |
  | 0–9 | 48–57 | through the 123 pad, **measured** |
  | Red, Green, Yellow, Blue | 403–406 | through the 123 pad, **measured** |
  | Info | 457 | through the 123 pad, **measured** |
  | ChannelList, PreviousChannel, MTS, Caption, Teletext, Exit | 10073, 10190, 10195, 10221, 10200, 10182 | other Samsung remotes |

- **The 123 key** opens an on-screen pad of the TV with the digits, the four colours and INFO.
  A key picked there reaches the app as a normal key (**measured**); nothing else came from the
  pad. **Pad keys cannot be held**: each comes with its keyup 1–3 ms after the keydown
  (**measured**).
- **Holding Back ends the app at once**, without asking (**reported**).
  **documented**: on the Smart Remote a long press of Back is `Exit`; "long-pressing the
  Return/Exit key forces the application to terminate", and store apps must exit at once on
  `Exit`. An app cannot turn it into a question; it sees the end as a `visibilitychange`
  (section 8).
- **unknown** Auto-repeat of a held arrow key on this remote.
- **measured** Once the app was hidden for 11 s after OK without any key event reaching it; the
  cause is **unknown**.
- Play/Pause, the volume keys, Home, the microphone, power and the four app keys (Netflix,
  Disney+ and others) stay with the TV, since Fritizen registers none of them. **reported**:
  the app keys never reach the app; the rest is unmeasured.
- What Fritizen makes of it: every function is reachable with ▲ ▼ ◄ ► OK Back alone, nothing
  depends on a long press, digits and colours are extra shortcuts. The German key overview is
  [tasten.md](tasten.md).

## 8. App lifecycle

- **measured** `tizen.application.getCurrentApplication().hide()` returns at once (after 1 ms)
  and fires `visibilitychange` later: mostly after 0.16–0.6 s, twice after **1.8 and 3.6 s**. The
  box session's TEARDOWN, asked for in the handler, went out 0.05–0.23 s after the event (five
  cycles with Fritizen), in the two slow cases 0.87 and 1.01 s after it. The reason is
  **unknown**. So a handler has to send its stop request first and call AVPlay's `stop()`
  afterwards, which can block for 0.59 s there
  ([measurements.md §8.3](measurements.md#83-hide-and-return)).
- **measured** When the app comes back it **resumes** with its state; it is not restarted.
  **Timers run late right after the return:** a 400 ms timer set in the visible handler fired
  1.1 s after the event (one run). Fritizen therefore tunes right after the handlers, without
  a timer: the channel played 2.1–3.0 s after the event (ten returns).
- **documented** `visibilitychange` also fires when the app exits; JavaScript is paused while
  the app is hidden (**measured** for timers, section 6).
- **measured** The TV leaves the network in standby (no ping, no install).
- **measured** `webapis.appcommon.setScreenSaver(SCREEN_SAVER_OFF)` answers with success;
  whether the screensaver then stays away during a long programme was not observed.
  **documented**: it needs `$WEBAPIS/webapis/webapis.js` and has no effect when "Auto
  Protection Time" is off in the TV's settings.
- **reported** After a held Back had ended the app, a start about 10 s later played the last
  channel without a message about busy tuners. The Home key ended picture and sound at once, and
  the app opened again within 30 s played the channel by itself.
- **assumed** A Samsung TV can switch itself off after 4 hours without a key press (the
  energy setting "Autom. Ausschalten"). On the test TV runs of 8 hours without a key press
  finished, so the setting was off or does not count a playing app as idle; which of the
  two is unknown.
- **untested** How soon the tuner is free after the real Home key or a held Back (the timed
  tests used `hide()`); standby and Art Mode with the app open.

## 9. Storage

- Fritizen keeps settings, favourites, the last channel and the list tab in the page's
  `localStorage`.
- **reported** The values survived ending the app with a held Back, and nine replacements of
  the package by installs with the same application id.
- **IndexedDB** keeps data across an app end and a replacement of the package. **measured**: a
  package installed over the app found all 168 records of channel logos (an `ArrayBuffer` of PNG
  bytes each); one record of 2.6 MB (programme data) was read back in three starts of the app.
- **untested**, for both: switching the TV off at the mains, a firmware update, uninstalling the
  app.

## 10. Processor load on the TV

**measured** with Fritizen's relay and AVPlay under a test page instead of the app's interface,
2 to 25 minutes per phase. Whole TV from `tizen.systeminfo` in percent of all four cores (peaks
up to 45 %), the service and the app's process in percent of one core:

| | whole TV | service | app process |
|---|---|---|---|
| Das Erste HD (H.264 720p50) | 17–22 % | 16–18 % | 51–53 % |
| ProSieben (MPEG-2) | 12–25 % | 10–11 % | 38–41 % |
| Bayern 1 (radio) | 17 % | 6–7 % | 21 % |
| interface idle, no stream | 6 % | – | – |

- **measured** The whole-TV figure differed between runs while the service and the app process
  stayed at the same level. *inferred*: not from the app; the cause is **unknown**.
- **measured** **While a stream plays, the TV's free memory falls, and no process that can be
  read takes it:** by 55 MB an hour in a straight line over 8 hours of one channel, from 745 to
  299 MB. What shrank is the TV's cache. Without a stream the free memory did not fall; stopping
  the stream gave 33 MB back in 40 minutes, ending the app nothing more. *inferred*: memory of
  the kernel or of a driver. What the TV does when it is used up is **unknown**; it played on
  with 131 MB free
  ([measurements.md §7.5](measurements.md#75-eight-hours-on-one-channel-with-a-stream)).
- **measured** The app process's resident memory stays level on one channel (8 hours) and grows
  with channel changes: by 27 MB over 4 hours with a change every 10 minutes, by 31 MB over 100
  quick changes. The page's JS heap and DOM did not grow.
- How such figures can be had on the TV (**measured**): `tizen.systeminfo`'s `CPU` load agrees
  with the busy share of Node's `os.cpus()` in the service within 0.2 points. The service can
  read `/proc/<pid>/stat` and `/proc/<pid>/task/<tid>/stat` of other processes, the app's
  among them, but not its own entries; its own time comes from `process.cpuUsage()`. Summed
  over the processes these times exceed the system's busy figure (*inferred*: they include
  interrupt time, which `os.cpus()` leaves out).
- More figures: [measurements.md](measurements.md).

## 11. Toolchain and installing

### Installing without Tizen Studio

- **measured** `apps2samsung-cli` (Apps2Samsung 3.3.1, a third-party tool, not part of this
  repository) signs a zip-built `.wgt` with a Samsung certificate for the TV, installs it on a
  TV in Developer Mode and launches it, in 4–10 s when it works. Tizen Studio and `sdb` are
  not needed.
- **measured** **The install often hangs in the tool** (at 24 %, 32 %, 65 % or another
  percentage) although the TV has finished it. The tool has to be cut off and the app launched
  separately. Its `installed` command lists the apps on the TV with their versions only, so it
  cannot tell whether a hung install took a new package of the same version; the tool's log of
  that call (`logs show`) has the TV's `install_date` and `app_size` for each app, which can.
- **measured** **Every install leaves its package in a staging folder on the TV** (32 packages
  took 132 MB). The tool's `leftovers` command lists the folder
  and empties it with `--clear`; installed apps are not touched, and a file of the same name
  replaces the earlier one. The command starts a debug app of the tool on the TV
  (`A2SDebug01.Agent`, installed by the tool).
- **measured** A test app can send its results as a `text/plain` POST to a small HTTP
  receiver on the PC (`tools/recv-report.py`) and exit itself.

### Rust → WebAssembly for Chromium 85

- **measured** Current Rust's standard library uses the reference-types encoding of
  `call_indirect`, which Chromium before version 96 cannot decode. `wasm-opt` (binaryen) with
  `--mvp-features` plus mutable globals, sign extension, bulk memory and non-trapping
  float-to-int re-encodes the module (`channel_core/build.sh`); the result loads on the TV
  (128 ms) and parses a channel list there.

### Samsung's Emscripten SDK (only for the WebAssembly route)

Fritizen does not use it. What building with it showed:

- **measured** Version 1.39.4.7 (a 2021 "fastcomp" build) runs in a container based on Ubuntu
  22.04, with the SDK mounted read-only and no network: its prebuilt binaries (built on Ubuntu
  16.04) need `libxml2.so.2`, and it needs Python with `distutils`, which Python 3.12 dropped.
- **documented** The SDK is the archive `emscripten-1.39.4.7-linux64.zip` (Samsung
  Developers, "WebAssembly → Downloading Samsung Emscripten SDK"); unpacked, it is activated
  with `./emsdk activate latest-fastcomp` in `emscripten-release-bundle/emsdk`, with no
  downloads. Tizen flags: `-s ENVIRONMENT_MAY_BE_TIZEN=1` (the default) and `-pthread -s
  USE_PTHREADS=1 -s PTHREAD_POOL_SIZE=2`; Tizen Sockets need a worker thread (or `-s
  PROXY_TO_PTHREAD`).
- **measured** C++ built with `-s ENVIRONMENT_MAY_BE_TIZEN=1 -pthread` ran on a worker thread
  on the TV; a split build and `-s SINGLE_FILE=1` both work, the runtime ready 0.86–1.18 s after
  page start. A threaded build has a fourth output file, `<name>.js.mem`, which has to be
  packaged.
- **measured** **Sub-word atomics are miscompiled**: `compare_exchange_strong` on a
  `std::atomic<bool>` became `i32.atomic.rmw8.cmpxchg_u` at the address shifted as for a
  32-bit access, so it tested and wrote an unrelated byte (the first exchange "succeeded",
  every later one failed). Plain 8-bit loads and stores and 32-bit atomics compile correctly;
  16- and 64-bit atomics were not tested. Use 32-bit atomics only and check the module:
  `wasm2wat` must show no `atomic.rmw8`/`rmw16`/`load8`/`store8` atomics.
- **measured / documented** Emscripten 1.39 has no fallback when `fetch()` itself rejects;
  provide `Module.instantiateWasm`. Returning from `main()` ends the runtime and kills the
  threads (use `noExitRuntime` or `emscripten_exit_with_live_runtime()`). Samsung's glue for
  `GetAvailableApis` allocates by `apiLevels.byteLength`, which a plain Array lacks, and
  writes past the end; on this TV the levels are typed arrays (a `--post-js` guard can cover
  the other case). Samsung's
  `GetSupportedInstructions()` calls `tizentvwasm.supportedInstructions()` without a check.
  Tizen builds do not run in Node, and `-s ENVIRONMENT_MAY_BE_TIZEN=0` fails to link
  (`htons`/`ntohs`): test portable code natively.

### `config.xml`

Fritizen's package holds two applications, the page `Fritizen01.Fritizen` and the service
`Fritizen01.Relay`, with four public-level privileges: `internet`, `application.launch` (the
page starts its service), `tv.inputdevice` (the remote's keys) and `network.public` (is the
network there). **measured**: the app runs with these four; nothing above needs
`application.info`, `tv.audio` or `productinfo`. `<access origin="*">` is there because the box
sends no CORS headers and can have any address of the home network; what the page may ask is
narrowed by its Content-Security-Policy (section 1). The package declares the `web.service`
feature although the TV reports it as false, gives the service no on-boot or auto-restart
attributes, and sets `required_version` 6.0 (only 6.5 has been tried).

## 12. Other model years (desk study, nothing measured)

*read* in December 2026 in Samsung's developer pages and the app's code; Fritizen has run on the
one TV above only. Web engines per model year are Samsung's figures. The Node versions of the
service runtime are **reported** by the Vetro project's users (Samsung publishes none).

| model year | Tizen | web engine | service Node (reported) | expectation | what decides |
|---|---|---|---|---|---|
| 2017 | 3.0 | Chromium 47 | – | will not run | no WebAssembly, no CSS variables |
| 2018 | 4.0 | Chromium 56 | 4.4.3 | will not run | Samsung names WebAssembly from Tizen 5.5 on |
| 2019 | 5.0 | Chromium 63 | not known | not known | WebAssembly undocumented; the Node version |
| 2020 | 5.5 | Chromium 69 | 4.4.3 | only with changes | the module needs Chromium 75, the service Node 10 or newer |
| 2021 | 6.0 | Chromium 76 | 12.4.0 (one TV) | expected to run | the baseline of the code; never tried |
| 2022 | 6.5 | Chromium 85 | 12.16.3 | **measured** | this document |
| 2023 | 7.0 | Chromium 94 | 18.18.2 | expected to run | Node 18 untried |
| 2024 | 8.0 | Chromium 108 | 18.18.2 | expected to run | as 2023 |
| 2025 | 9.0 | Chromium 120 | 18.18.2 | expected to run, one risk | one report of loopback blocked for apps (below) |
| 2026 | 10.0 | Chromium 130 | not known | not known | reports that the service needs an undocumented metadata key |

- *inferred* **`required_version` 6.0 is the honest floor of the code as it is**: the channel
  module uses sign-extension, bulk-memory and saturating float-to-int instructions (Chromium
  74 and 75; several hundred of them), and the service uses the global `URL` (Node 10) and
  destructuring. The page's scripts parse as ES5 (checked with acorn), and the style sheet
  needs CSS variables. Samsung's pages say only that the value is the API version an app
  needs; that a TV below it refuses the package comes from forum threads.
- *inferred* **What 2020 (Tizen 5.5) would take:** the module lowered to the first
  WebAssembly version (`wasm-opt --signext-lowering --llvm-memory-copy-fill-lowering
  --llvm-nontrapping-fptoint-lowering`; tried on the PC, the result validates, it was not
  run), the service ported to Node 4.4.3 (about 40 places: destructuring, `URL`,
  `Buffer.alloc`/`from`), and `required_version` 5.5. A 2020 TV's headroom for the service's
  processor time is not known.
- **reported** (one user of the Vetro project, a rooted The Frame 2025, from another app's
  service): requests to 127.0.0.1 failed at once while the TV's own LAN address worked.
  Fritizen needs loopback twice (page → service, AVPlay → service). Whether this holds for
  unmodified sets is not known.
- **reported** for Tizen 10: the launcher refuses a service without the metadata key
  `http://samsung.com/tv/metadata/allow.bgservice`; seen for services started at boot.
  Tizen's current documentation starts services with `startService()` from `wrt:service`;
  Fritizen uses `launchAppControl`.
- **Samsung's AVPlay and media pages** list the transport stream container, H.264 and
  AC-3/AAC/HE-AAC for every year from 2017 to 2026. They say nothing about interlaced H.264,
  MPEG-1 Layer II audio, AAC-LATM, or an endless stream over HTTP, and they ask for a time
  buffer of at least 4 s (the 2022 TV accepts 1 s). What a model year plays shows only on a
  TV of that year.
- `tv.audio` has been deprecated since Tizen 5.0 (Samsung's configuration page); Fritizen
  does not ask for it (section 11).
- **The emulator** (Tizen Studio's TV extension, images up to 10.0) can show whether a
  package installs with a given `required_version` and whether the page starts. Samsung
  states nothing about AVPlay or services in it, and it has no DVB and no real decoder:
  playback, the service's load and the loopback question need a real TV.

## 13. Not known

What sections 1 to 12 mark as untested or unknown is not repeated here, except the points that
matter most to a live-TV app:

- Anything measured on other models or Tizen versions (section 12 is reading, not testing).
- The service for more than about 9 hours, while the app is hidden with a stream running, in
  standby and in Art Mode.
- Why AVPlay's clock sometimes does not start, why AVPlay closes its connection after lost
  packets, and what causes its short holds on a clean stream (section 3).
- Where the TV's free memory goes while a stream plays, what happens when it is used up,
  whether standby gives it back, and what of the app process grows with channel changes
  (section 10).
- How the times of section 8 look with the real Home key.
- What AVPlay delivers on its TEXT track (`onsubtitlechange`).
- Tizen Sockets with several streams at once, over hours, and on a wired TV.

## Sources

In this repository:

| topic | file |
|---|---|
| The platform probe (JavaScript, CSS, fonts, keys, AVPlay, MSE, WebAssembly): run it on your TV and compare | the probe apps `spike/probe/` and `spike/probe2/`; this TV's report `spike/results/tv-platform-report.json` |
| Interface timing: the same | `dev/tv-probe.js`; this TV's report `spike/results/tv-u6-probe.json` |
| Figures of the app on the TV: channel changes, buffer, load, memory, lifecycle | [measurements.md](measurements.md) |
| Keys | `js/keys.js`, `js/platform.js`, the key table `KEYMAP` in `js/state.js` |
| The AVPlay calls as used | `js/engine/avplayer.js`, `js/engine/tracks.js` |

Samsung's and Tizen's documentation, as read in December 2026:

- Tizen docs, web service application guide and `config.xml` reference:
  https://github.com/Samsung/tizen-docs/blob/master/docs/application/web/guides/applications/service-app.md,
  https://github.com/Samsung/tizen-docs/blob/master/docs/application/web/reference/config-xml.md
- Tizen 6.5 Application API (TV):
  https://github.com/Samsung/tizen-docs/blob/master/docs/application/web/api/6.5/device_api/tv/tizen/application.html
- Samsung Application API: https://developer.samsung.com/smarttv/develop/api-references/tizen-web-device-api-references/application-api.html
- Samsung AVPlay API: https://developer.samsung.com/smarttv/develop/api-references/samsung-product-api-references/avplay-api.html
- Samsung AVPlayStore API: https://developer.samsung.com/smarttv/develop/api-references/samsung-product-api-references/avplaystore-api.html
- Samsung, Using AVPlay: https://developer.samsung.com/smarttv/develop/guides/multimedia/media-playback/using-avplay.html
- Samsung FAQ, multimedia streaming: https://developer.samsung.com/smarttv/develop/faq/multimedia-streaming.html
- Samsung 2022 TV video specifications: https://developer.samsung.com/smarttv/develop/specifications/media-specifications/2022-tv-video-specifications.html
- Samsung general specifications (subtitle formats, HLS tags): https://developer.samsung.com/smarttv/develop/specifications/general-specifications.html
- Samsung Smart Hub preview guide: https://developer.samsung.com/smarttv/develop/guides/smart-hub-preview/implementing-personal-preview.html
  and its FAQ: https://developer.samsung.com/smarttv/develop/faq/smart-hub-preview.html
- Samsung signage FAQ (Node.js since Tizen 6.5): https://developer.samsung.com/signage/faq/developing-applications-qa/changes-and-news.html
- Samsung Developers, "Tizen Sockets Extension" and the WASM Player pages; the sources of
  Samsung's Emscripten SDK 1.39.4.7 (`library_tizen_emss.js`, `library_syscall.js`)
- For the model years (section 12): Samsung's "Web Engine Specifications", "Media
  Specifications" (2017–2026), "Configuring TV Applications", "TV Emulator" and "Emulator
  Limitations" pages on developer.samsung.com; the feature table of webassembly.org
- Other projects with a web service on a Samsung TV: Vetro
  (https://github.com/andrearicci93/vetro: README, changelog, issues 39 and 122) and
  glass-home-samsung-tv (https://github.com/victaphu/glass-home-samsung-tv)
