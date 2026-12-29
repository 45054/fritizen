# Plan

What is open in Fritizen and what may come; nothing here has a date. What the app does:
[README.md](../README.md). How it is built: [architecture.md](architecture.md). What is
known to be wrong: [known-issues.md](known-issues.md).

## 1. State

Fritizen 1.0 plays live TV and radio, with channel lists, favourites, programme data, a
guide, logos, teletext, subtitles and radio text. It is tested on one TV (Samsung The Frame
2022, Tizen 6.5) and one FRITZ!Box 6690 Cable, over Wi-Fi.

## 2. Open checks on the TV

Each is recorded with its issue in [known-issues.md](known-issues.md).

| check | issue |
|---|---|
| The buffer sizes on QVC HD while the Wi-Fi has delivery pauses | 3 |
| Whether subtitles come with their picture (section 2.1) | 4, 24 |
| Messages nobody has seen on the TV: "Kein Programm unter diesem Eintrag" on a "Service" entry, "… gefunden unter …" after a wrong address, the message of an encrypted channel | 6, 7, 14 |
| A box at another address, two boxes, four tuners in use (other hardware is needed) | 7, 14 |
| Switching the TV off at the mains, a firmware update, uninstalling the app | 13 |
| Network loss, standby and Art Mode with the app open, a TV without internet, a day of use with a person at the remote | 14 |
| The three values of "Senderlogos": the white tiles, the SVG files of the picons collection and its first load; the lists scrolled with either | 16 |
| Radio text: how often a text comes, texts with umlauts, the stations not read yet | 22 |
| Why the picture hitches when teletext opens, with decoding cost, memory and drawing; whether the bar with topics reads well from the sofa | 23, 25 |
| A channel whose streams moved since the box's channel search (none is known) | 28 |

### 2.1 The subtitles' timing

AVPlay does not say which moment of the stream it shows, so the app reckons a subtitle's
time from the start of the player's clock
([engine-interface.md](engine-interface.md#subtitles)). Whether that is right needs a
person in front of the TV, for about 15 minutes. The measurement is not built; it would be a
part of the measurement package in `dev/q1/` ([RUN.md](../dev/q1/RUN.md)).

- **Channels:** two on which video runs far ahead of the audio (Das Erste HD 807 ms, ZDF HD
  766 ms) and one on which it hardly does (ProSieben 254 ms), each with a buffer of 1 s and
  of 2 s. On Das Erste HD both DVB and teletext subtitles, to see whether DVB subtitles need
  a trim of their own.
- **The viewer judges,** with `config.subsTrimMs` at −500, 0, +500 and +1000 in an order they
  do not know, whether the text comes with the first word of its sentence. Live programmes are
  subtitled seconds late by the broadcaster and do not count.
- **Recorded beside it:** `snapshot().subtitles`, `firstFrame.playToRunMs`, `timing.startPts`,
  `timing.skewMs`, the holds, and `getCurrentTime` once a second; for the cost, the decoding
  and drawing time (`snapshot().teletext`, `FTV.ui.subsDraws`).
- **What it decides:** the same trim right on all three channels becomes the default. A trim
  that follows the lead of the video (about +800, +770, +250) means that AVPlay's clock starts
  with the first sound, and `subtitleDue()` has to reckon from `startPts.audio`. A trim that
  follows the buffer means that the clock starts before the picture.
- **After a gap with lost data** (a Wi-Fi loss of about 4 s, and one shorter than the buffer):
  `snapshot().subtitleClock.points` shows whether AVPlay skips the missing time. If `clock`
  falls behind `ms` by the hold and catches up by `missingMs`, it skips, and `config.subsLag`
  `'clock'` becomes the default. If it stays behind and the subtitles come with their words,
  the default `'holds'` is right; if they are late by the gap, `pictureLag()` has to take
  `missingMs` off the holds.

## 3. Later

Ideas, in no order. None is promised.

### Functions

- **Reminders, a grid guide, a preview in the TV's Smart Hub, a sleep timer, a delay between
  picture and sound, a setting that leaves HD channels out of the list.**
- **A channel order by use:** the most used channels first. A channel counts when it stayed on
  for more than 5 minutes; old counts lapse, but never to nothing. Open: how fast they lapse,
  and whether the order is a list of its own or a value of the setting "Reihenfolge".
- **The tuners' state** from the box ([fritzbox.md §1](fritzbox.md#1-channel-lists)): signal
  power and signal-to-noise ratio of the tuner in use for the technical page, and which
  devices hold the tuners for the message "Alle Empfänger der FRITZ!Box belegt". The values
  of a tuner in use have not been seen yet.
- **Messages that name what to check:** the cable and the box's channel search for "Kein
  Empfang", the box's channel search for an empty list.
- HbbTV is not pursued: its applications need a runtime of their own.

### Playing

- **Follow a channel whose streams move:** ask the box for the PIDs the channel's programme
  table names when they differ from the list entry's (issue 28).
- **Ask the box only for the PIDs in use,** adding those of another sound track, of
  subtitles and of the programme data when they are needed, and measure what it saves. The
  HbbTV carousels in the list entries are the larger share of the load: 550 kbit/s on Das
  Erste HD, 650 kbit/s on a radio station of 145 kbit/s. Leaving out the text PIDs in the
  service brought nothing ([measurements.md §6.4](measurements.md#64-leaving-out-the-teletext-and-subtitle-pids-text-drop)).
- **A faster channel change** (issue 2): decide about "Schneller umschalten (experimentell)" after
  some weeks of use: on for everyone without a setting, or out again. Its holds of 20 ms and more end
  about 3 s after the start ([measurements.md §3.10](measurements.md#310-bytes-without-content-ahead-of-the-first-picture)).
  On Sat.1 a viewer heard them, so it does not become the default as it is. With a wait of 1 s before
  `play()` 2 of 16 tunes still had holds of 20 ms or more, and the change was 0.3–1.4 s shorter: by the
  rule set before that run the setting goes.
  Radio needs another way. The WASM Player would be faster
  for the 27 progressive H.264 channels only
  ([samsung-tizen.md §4](samsung-tizen.md#4-wasm-player-tizentvwasmelementarymediastreamsource)).
- **A faster start:** taking the kept programme data in after the channel list is built
  would save 0.25–0.5 s (issue 19).
- **Interface timing:** render at once when no frame is pending; `registerKeyBatch` at
  start; a trace of the 53 ms task after the first channel change (issues 20, 21).
- **Other Samsung model years.** From the desk study
  ([samsung-tizen.md §12](samsung-tizen.md#12-other-model-years-desk-study-nothing-measured)):
  2021 and newer are expected to run the code as it is; 2020 would take a module lowered to
  the first WebAssembly version and the service ported to Node 4; 2018 and older cannot.

### The code

Each of these changes code that plays on the TV, so each needs a test there.

1. Take out the options whose question is answered: `psi` `box` and `patpmt` (the engine
   asks for `pat` on every channel), `latm` `adts2`, `text` `drop` in the service, and
   `retuneByPlay`, `autoDisplay: 'rect'`, `eventsVia` and `profile` in the engine.
2. One reader of the transport stream and its PES for teletext and DVB subtitles
   (`js/teletext/ttx.js` and `js/dvbsub/dvbsub.js` each have one, and so have
   `js/engine/teletext.js` and `js/engine/dvbsubs.js` for the service's stream).
3. One test of the message contract that runs against the mock and the real engine alike
   (`test/engine.mock.test.js` holds only the incoming message types and the buffer against
   `js/engine.js`).
4. Move the channel sweep, the worker's bridge and the handling of a lost network out of
   `js/engine.js`, whose one function holds them all.
5. The character tables of ISO 8859 other than parts 9 and 15 in `channel_core/src/text.rs`
   (names in Greek or Cyrillic letters are read as Latin-1).
6. Take out the reading of stored data that Fritizen 1.0 does not write: the buffer profile and
   the favourites tab in `js/state.js`, the logos of another source in `js/main.js`.
   Later also what 1.0 wrote for "Senderlogos" (true or false, `js/state.js`).
