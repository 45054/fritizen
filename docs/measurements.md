# Measurements on the TV

What was measured on the test TV: the time of a channel change, holds, sound and picture, load,
memory, the start and the interface's steps. **Measured** means read from a recorded report;
*inferred* marks reasoning that the data support but do not prove. What the figures mean for a
viewer is in [known-issues.md](known-issues.md); what the TV and the box do in general is in
[samsung-tizen.md](samsung-tizen.md) and [fritzbox.md](fritzbox.md).

## 1. Set-up and method

- **TV:** Samsung The Frame (LS03B, 2022), Tizen 6.5 (Chromium 85), AVPlay 6.0, firmware
  T-PTMDEUC-1722.1, 4 cores, 1.87 GB memory, on Wi-Fi.
- **Box:** FRITZ!Box 6690 Cable. One TV, one box and one network in every run, December 2026.
- **Two kinds of run.** *Test pages* (`dev/e3/`) drive the engine alone, so the cost of the
  app's interface is not in their figures. The *app runs* are the app itself with a measurement
  driver in its page ([dev/q1/RUN.md](../dev/q1/RUN.md)). Nobody watched or listened unless the
  text names a viewer.
- **Engine settings** unless a section says otherwise: buffer 1000 ms, one retry of a failed
  prepare, `latm: 'adts'` for radio, a channel change by TEARDOWN + SETUP + PLAY. The test pages
  kept 4 s between two tunes and played with the box's own PAT; the app keeps 2 s and tunes
  with `psi: 'pat'` (section 5.4).
- **The box during the runs:** every RTSP request was answered with 200, and the box did not
  restart. There was no RTP loss and no continuity error, except in three long runs
  (sections 7.3 to 7.5).
- **The recorded reports** (JSON, one per run) are not in the repository; they are attached to
  release 1.0.0 as `fritizen-1.0.0-tv-reports.zip`.

**Times of a channel change** are in milliseconds from the interface's `tune` message. *zapMs:*
to the first movement of AVPlay's media clock. *Stream flowing:* the service has reached its
start point (the next keyframe, or the next audio PES on radio). *AVPlay's part:* from stream
flowing to the running clock. A *hold* is AVPlay's `bufferingstart` … `bufferingcomplete` after
its clock first moved; a *pause* is a gap of at least 100 ms between two RTP datagrams.

**Load:** the whole TV from `tizen.systeminfo` (`CPU.load`, percent of all four cores); the
service from `process.cpuUsage()` and the app process from `/proc`, both in percent of **one**
core (the TV has 400 %).

**Memory** (MB are 10^6 bytes): the app process's resident memory from `/proc`; the service's V8
heap and peak resident size (its current resident memory cannot be read); the page's JS heap and
DOM elements; the TV's free memory from `tizen.systeminfo`, which follows `MemAvailable` and so
**counts cache as free**. When the TV is short of memory it takes resident memory away from the
app process, and the figure is then smaller than what the app holds. What the TV lets a service
read: [samsung-tizen.md §6](samsung-tizen.md#6-the-background-service-web-service-application).

## 2. The targets and how they were met

Seven targets for the whole app, measured over Wi-Fi with the app's own interface in one run.
Two are met; the missed ones are accepted as limits of 1.0
([architecture.md §9](architecture.md#9-design-decisions); [known-issues.md](known-issues.md),
issues 2, 18, 19 and 20).

| # | measure | target | measured | verdict |
|---|---|---|---|---|
| 1 | key → infobar visible | ≤ 50 ms (p95) | 30.4 ms p95 (max 31.5), n 30 (section 9.1) | met |
| 2 | channel change, same multiplex | ≤ 1.0 s (p50), ≤ 1.5 s (p95) | 2.47 s p50, 3.51 s p95, n 33 (section 3.9) | missed |
| 3 | channel change, other multiplex | ≤ 1.5 s (p50), ≤ 2.2 s (p95) | 3.03 s p50, 4.16 s p95, n 46 (section 3.9) | missed |
| 4 | cold start to first picture | ≤ 3 s | 4.22 and 4.41 s; warm 3.89 s in the median, n 4 (section 8.6) | missed |
| 5 | scrolling the channel list | no main-thread task > 16 ms | 24 of 50 steps over 16 ms, 22.8 ms at most (section 9.2) | missed |
| 6 | tuner free after Home | ≤ 500 ms | the TEARDOWN 51–226 ms after the page's hidden event, n 5 (section 8.3) | met |
| 7 | continuous use | 4 h without memory growth > 10 % | the app process +12.7 % with a channel change every 10 minutes (section 7.2) | missed |

## 3. Channel change

A change takes 1.5–4.9 s. The box's part is a few hundredths of a second; most of the time is
AVPlay's own preparation, and it is longer the lower the bit rate.

### 3.1 By channel

Test pages, every tune that reached a running clock:

| channel | tunes | zapMs min–max (median) | stream flowing | AVPlay's part |
|---|---|---|---|---|
| Das Erste HD (H.264 720p50, 11 Mbit/s) | 16 | 1635–2772 (2000) | 269–677 | 1195–2194 |
| ProSieben (MPEG-2 576i, 5.6 Mbit/s) | 5 | 1892–3572 (2395) | 300–792 | 1592–2850 |
| QVC HD (H.264 1080i, 10.6 Mbit/s) | 4 | 2332–4625 (3030) | 439–1036 | 1460–3646 |
| Lilo.TV (H.264 576i, 2.9 Mbit/s) | 7 | 3289–4524 (3743) | 195–952 | 2936–3572 |
| Bayern 1 (radio) | 14 | 3551–4918 (4410) | 215–590 | 3263–4328 |

A larger buffer does not move the range (QVC HD 2.6–4.1 s with 1.5 and 2 s, 3 tunes). The first
tune after a page start, with the service still starting, took 4.1 s.

### 3.2 The parts of a change

- **The box's part is small:** SETUP + PLAY were done 28–61 ms after the tune, the TEARDOWN of
  the previous channel included; the first RTP came after 47–85 ms.
- **The old player's `stop()` blocks the page** for 108–303 ms.
- **Stream flowing** 0.15–1.04 s after the tune, depending on where in the picture sequence the
  tune lands.
- **AVPlay's part is the largest and grows as the bit rate falls** (table above). Most of it
  passes before AVPlay starts buffering, with data already flowing. In the app `prepareAsync`
  took 0.83–3.93 s (median 2.21 s, 81 changes), 84 % of the change in the median.

### 3.3 A hold right after the start

In 8 of 36 test-page tunes AVPlay's clock stopped again 19–41 ms after it first moved, for
210–257 ms (434 ms once): Das Erste HD in 6 of 12 tunes, QVC HD in 2 of 5, radio and SD channels
in none of 19. None occurred in the 118 tunes of the app's target run.

### 3.4 100 changes across 19 multiplexes

A test page, one channel per multiplex in turn, a change every 4.5 s:

| kind | changes | played | zapMs min / median / p90 / max |
|---|---|---|---|
| HD | 57 | 57 | 1537 / 2702 / 4170 / 10845 |
| SD | 37 | 32 | 1827 / 3817 / 4329 / 12626 |
| radio | 6 | 6 | 3527 / 4540 / 4600 / 4600 |

Every real channel played every time (95 of 95). The 5 failures are one list entry, the box's
placeholder "Service 11000" ([known-issues.md](known-issues.md), issue 6). Without the five
tunes of section 3.5 the TV channels took 1.5–4.6 s.

### 3.5 The second attempt: AVPlay's clock does not start

In 5 of those 95 tunes AVPlay prepared and `play()` returned, but its clock did not run within
the 4 s limit. The engine opened the player once more on the open box session, without a request
to the box, and the channel played 7.3–12.6 s after the request.

- The five were on five multiplexes, three HD and two SD; each channel played without a retry in
  its other four tunes.
- **Elsewhere:** none in the 118 tunes of the app's target run and in 44 other test-page tunes;
  one in 13 changes of a run whose stream lost packets throughout.
- The cause inside the TV is not known; the retry cured every case
  ([known-issues.md](known-issues.md), issue 1).

### 3.6 Channel changes 2 s apart

A test page, four channels on four multiplexes in turn, the engine's gap at 2000 ms, its floor.
Ten changes were made once the previous channel played (SETUPs 2.1–4.7 s apart; all played),
ten every 2 s regardless (SETUPs 2037–2080 ms apart; two played, eight were cut by the next
change, six of them during `prepareAsync`). There was no error and no retry. All 20 SETUP, 20
PLAY and 20 TEARDOWN were answered with 200 in 3.1–30.5 ms, no slower at 2 s than at longer
gaps.

The engine's least gap between two tunes, 2000 ms, rests on this run. Not tested: gaps below
2 s and a re-tune by PLAY on the open session ([fritzbox.md](fritzbox.md) §5).

### 3.7 From radio to a TV channel

12 changes from Bayern 1 to Das Erste HD on a test page, six of them when the radio was prepared
but its clock not yet moving: all played, in 1.6–2.6 s. Not covered: a change while the radio is
still in `prepareAsync` (it ends 3.5–4.8 s after the request), the suspected cause of two faults
a viewer saw once each ([known-issues.md](known-issues.md), issue 1).

### 3.8 The service's PAT and PMT (`psi`)

With the box's PAT (`box`), with a PAT that names only the tuned programme (`pat`) and with that
PAT and a PMT of the streams passed on (`patpmt`), AVPlay's part was the same (Lilo.TV
3.49–3.57 s, one tune each), and AVPlay listed the same tracks. The variant does not shorten the
change; the app asks for `pat` for another reason (section 5.4).

### 3.9 With the app itself, by multiplex

83 changes in about 8 minutes, at least 4.65 s apart; all played.

| kind | changes | zapMs min / median / p95 / max |
|---|---|---|
| same multiplex (five multiplexes, 11 channels) | 33 | 1620 / 2466 / 3510 / 3755 |
| other multiplex | 46 | 1907 / 3033 / 4158 / 4330 |
| to radio (Bayern 1) | 2 | 4600, 4616 |
| from radio | 2 | 1894, 3878 |

*Inferred:* staying on the multiplex saves little by itself. The two kinds hold different
channels, and the channels common to both are close: Das Erste HD 2.6 s in the median on the
same multiplex against 2.5 s from another, ProSieben 2.5 against 2.7 s.

### 3.10 Bytes without content ahead of the first picture

Tried, in 1.2 and 1.3 behind an experimental setting, and taken out again for its short holds. The
service's option and the test page are gone from the sources; the last commit with them is 79f8ab3.

The first run: 87 tunes of 8 s, buffer 1000 ms, six per
channel without filling and three with each filling. The service put the bytes ahead of the first
picture: `null`: TS null packets, `es`: zero bytes inside the video stream, 1, 2 or 4 MiB. All
played, without a retry. Median `zapMs`, in brackets that of `prepareMs`:

| channel | without | `null` 1 / 2 / 4 | `es` 1 MiB | `es` 2 MiB | `es` 4 MiB |
|---|---|---|---|---|---|
| Lilo.TV | 4051 (3798) | 3903 / 3939 / 3709 | 2530 (1295) | 1984 (1478) | 2569 (2326) |
| ProSieben | 2697 (2352) | 2676 / 2411 / 2663 | 2071 (1560) | 1751 (1264) | 2096 (1736) |
| Das Erste HD | 2047 (1684) | 2575 / 2150 / 2618 | 1779 (884) | 1728 (1256) | 2384 (1849) |
| Bayern 1 | 3606 (3223) | 3694 / 3743 / 3620 | - | - | - |

- **Zeros in the video stream shorten the change, null packets do not.** *Inferred:* AVPlay waits
  for an amount of data and counts it behind the demultiplexer, in the video stream.
- With 2 MiB Lilo.TV gains 2.1 s and ProSieben 0.9 s; the 0.3 s of Das Erste HD lie within its
  spread. With 1 MiB the clock often started late (up to 1.2 s after `play()`), 4 MiB took longer.
- **The price is short holds:** with 2 MiB in 7 of 9 tunes, 0.25 s per tune in the mean, mostly
  many of about 30 ms; without filling in 4 of 18 (TV channels), 0.03 s. *Inferred:* the player
  starts with less in hand. This run kept their number only; when
  they come is the second run's question.

**The second run: when the holds come.** The setting as it was (`es2`, 2 MiB) against none, three
channels, 36 tunes of 20 s, buffer 1000 ms, six tunes per row. All played, without a retry, without
RTP loss. Median `zapMs`; the holds as number / ms in all six tunes, by seconds of playing:

| channel | filling | zapMs | 0–5 s | 5–10 s | 10–15 s | 15–20 s |
|---|---|---|---|---|---|---|
| Lilo.TV | none | 3763 | 6 / 7 | 3 / 2 | 4 / 0 | 6 / 9 |
| | 2 MiB | 2101 | 38 / 1222 | 25 / 59 | 30 / 41 | 28 / 43 |
| ProSieben | none | 2816 | 2 / 3 | 2 / 4 | 0 | 0 |
| | 2 MiB | 2053 | 28 / 1715 | 11 / 61 | 6 / 20 | 2 / 1 |
| Das Erste HD | none | 2483 | 5 / 372 | 0 | 0 | 0 |
| | 2 MiB | 1928 | 7 / 836 | 2 / 2 | 0 | 0 |

- **The change is 0.6–1.7 s shorter.** `prepareMs` falls by more (0.8–1.9 s), but the clock then
  starts later after `play()`: 0.36 s in the median instead of 0.09 s.
- **The holds that last belong to the start.** 32 holds with the filling took 20 ms (a field of 50 Hz
  video) or longer, the longest 265 ms; 31 of them came in the first 3.2 s, one of 41 ms after
  8.4 s. 94 % of the time held lies in the first 5 s, 0.21 s per tune (0.02 s without filling).
- **Very short ones go on,** up to 16 ms and mostly below 5 ms: on Lilo.TV in every tune up to its
  end, on ProSieben ever fewer. One tune of Lilo.TV without filling had them as well (19).
- Nobody rated picture and sound in this run. On Sat.1 a viewer later heard the drop-outs
  ([§4.3](#43-holds-on-other-channels)).
- **With the filling less of the programme is in hand when the clock starts.** From the service's
  first data to the running clock 2.0–3.5 s passed on Lilo.TV and ProSieben without filling, and none
  of the 12 tunes had a hold of 10 ms or longer; with it mostly 1.2–1.6 s, and all 12 had one.
  *Inferred:* that is the cause. Against it: two tunes of Lilo.TV with 2.1 and 2.6 s had them too.
  Whether a wait before `play()` helps is the third run's question.

**The third run: a wait before `play()`.** The filling with `play()` 0, 500 or 1000 ms after AVPlay
is prepared, against none; four channels, 64 tunes of 20 s, buffer 1000 ms, four tunes per field. All
played, without a retry, without RTP loss. Median `zapMs`, and in brackets the tunes with a hold of
20 ms or longer and the time of those holds:

| channel | none | 2 MiB | 2 MiB, 500 ms | 2 MiB, 1000 ms |
|---|---|---|---|---|
| Lilo.TV | 4172 (0) | 2042 (4, 800 ms) | 2561 (1, 345 ms) | 2727 (1, 303 ms) |
| ProSieben | 2861 (0) | 1950 (4, 1149 ms) | 2317 (3, 307 ms) | 2562 (0) |
| Das Erste HD | 3285 (0) | 2557 (2, 480 ms) | 2681 (2, 207 ms) | 2676 (1, 131 ms) |
| Sat.1 | 3294 (0) | 1906 (4, 1418 ms) | 2298 (3, 802 ms) | 2753 (0) |

- **The wait helps, but not in every tune:** 14 of 16 tunes had such a hold with the filling alone, 9
  with 500 ms, 2 with 1000 ms, none of 16 without filling (no hold of any length there).
- **What is left of the gain** with 1000 ms: 1.4 s on Lilo.TV, 0.6 s on Das Erste HD, 0.5 s on Sat.1,
  0.3 s on ProSieben.
- **By the rule set before the run** (no more tunes with such a hold than without filling, and still
  0.5 s faster on Lilo.TV and Sat.1) no wait passes. A longer one would leave less than 0.5 s on Sat.1.
- **So it was taken out,** the setting "Schneller umschalten (experimentell)" with it.

## 4. Buffer, holds and the audio/video skew

### 4.1 QVC HD by buffer size

One tune of 120 s per buffer size, no RTP loss: 5 holds (98 ms in all) with 1000 ms, none with
1500 ms, 3 (177 ms) with 2000 ms. The holds came without delivery pauses, and nothing in the
stream coincided with one. Their number does not fall with the buffer.

### 4.2 Video arrives ahead of its audio

Against the PCR, the video of QVC HD arrives 1.1–1.2 s early and its audio 0.1 s, with every
buffer size. Skew by channel, on the TV or on recordings (`service/test/timing.test.js`): QVC HD
1.08–1.10 s, wedotv Movies HD 1.11 s, Lilo.TV 0.87–0.88 s, Das Erste HD 0.81 s, ProSieben 0.25 s.

### 4.3 Holds on other channels

- **Test pages:** none in seven tunes of 2 to 30 minutes (Das Erste HD, ProSieben, Bayern 1) but
  one of 130 ms right after a start; 43 holds, 122 ms in all, in one tune of 10 minutes on
  ProSieben, 19 of them in its first minute.
- **The app, six channels in turn over 4 hours:** 42 holds in 4 of the 24 tunes of 10 minutes:
  QVC HD 9 (278 ms) and 19 (408 ms), ZDF HD 2 (43 ms) and 10 (89 ms); none in the other 20.
- No RTP loss in any of them; delivery pauses of up to 151 ms.
- **The app, one tune of RTL Television over 2 h 13 min** (1.3.0, MPEG-2, 5.5 Mbit/s, buffer
  2000 ms, "Schneller umschalten" on; read off the technical page by hand): 28 holds, 809 ms in
  all, so 29 ms in the mean. No RTP loss, 3 continuity errors, 52 delivery pauses, the longest
  676 ms. The sound was muted at the last reading; nobody rated the sound.

  | after | pauses | holds |
  |---|---|---|
  | 18 min | 9 | 23 |
  | 1 h 15 min | 32 | 27 |
  | 2 h 13 min | 52 | 28 |

  After the first 18 minutes 43 pauses came but 5 holds: at least 38 pauses passed without one.
  Not known: when in the first 18 minutes the 23 came and how long each hold was.
- **The same channel again over about 2 h 30 min** (1.3.0, the buffer again 2000 ms by the
  technical page, read by hand; "Schneller umschalten" not noted, the sound muted at both
  readings): 14 holds, 324 ms in all, every one in the first 20 minutes. No RTP loss, no
  continuity error. 3 delivery pauses after 20 minutes, 48 at the end, the longest 180 ms: the
  45 later ones passed without a hold.
- **The same channel with a buffer of 1000 ms, about 2 h 13 min** (1.3.0, read by hand;
  "Schneller umschalten" not noted, `zapMs` 1695): no hold at all. No RTP loss, no continuity
  error; 14 delivery pauses, all in the first 34 minutes, the longest 183 ms.
- **Sat.1 right after it, about a minute** (MPEG-2, 4 Mbit/s, the same settings, `zapMs` 2368):
  44 holds, 237 ms in all, 5 ms in the mean, without a delivery pause, RTP loss or continuity
  error. Sat.1 is on the multiplex of ProSieben (442 MHz), which had 43 holds in 10 minutes
  without filling (above). Not known: how it goes on after the first minute.
- **Sat.1 without and with "Schneller umschalten"** (buffer 1000 ms, one tune each, about a minute,
  sound on, no delivery pause, no loss): off no hold, `zapMs` 4507; on 29 holds, 362 ms in all,
  `zapMs` 2982, and the viewer heard several drop-outs.

### 4.4 What follows

*Inferred:* the holds are the player's, not the network's or the box's. The buffer size did not
decide them, and the skew alone does not explain them. A viewer once heard very short sound
drop-outs on QVC HD while the Wi-Fi had delivery pauses of 150–360 ms; whether such pauses make
the difference is open. The default buffer is therefore 1000 ms; the holds are a known issue
([known-issues.md](known-issues.md), issue 3).

## 5. Sound and picture

What AVPlay plays, lists and draws in general:
[samsung-tizen.md §3](samsung-tizen.md#3-avplay).

### 5.1 Radio sound: LATM passed on or rewrapped as ADTS

Bayern 1 and Bayern 2 broadcast AAC-LC in LATM/LOAS (stream type 0x11). One tune per case of the
tune option `latm` ([service-interface.md](service-interface.md)), a viewer listened:

| case | viewer | AVPlay's track |
|---|---|---|
| `pass`: LATM sent unchanged | **no sound** | `audio/mpeg`, bit rate 0 |
| `adts`: every LOAS frame rewrapped as ADTS (`service/lib/latm.js`); `adts2`: the same with the ID bit for MPEG-2 | sound good | `audio/mpeg`, 123 000–157 500 |

With LATM passed on AVPlay prepares, lists the track and runs its clock, but plays no sound: a
running clock is no proof of sound. The rewrap costs no visible service CPU and does not
lengthen the change. So the engine's default is `latm: 'adts'`.

### 5.2 Audio tracks: the PMT and what AVPlay lists

AVPlay lists MP2, AC-3 and AAC tracks, and switching between them is accepted. On Das Erste HD
it lists two of the four audio streams of the PMT (MP2 and the audio description, not AC-3 and
clean audio), so the engine offers those two. It draws neither subtitles nor teletext.

### 5.3 Picture

`setDisplayMethod` with `AUTO_ASPECT_RATIO` and with `FULL_SCREEN` is accepted. `setVideoRoi`
fails (`PLAYER_ERROR_FEATURE_NOT_SUPPORTED_ON_DEVICE`), and `setDisplayRect` rejects negative
values, so there is no way to crop: on this TV the picture format "Zoom" shows as "Automatisch".
A viewer saw QVC HD and Lilo.TV with the right proportions under `AUTO_ASPECT_RATIO` and a 4:3
programme stretched under `FULL_SCREEN`.

**The picture can be made smaller.** `setDisplayRect(56, 150, 1096, 616)` while Das Erste HD played
and back to the full screen, three times (build 2eabbad, `dev/e3/readalong.js`): each call was taken
and returned after 2–8 ms, the player did not hold and its clock did not fall behind, and the page's longest
frame was 46–49 ms on the way to the small picture and 18–20 ms on the way back. The viewer saw a
clean change and the picture exactly in its frame. ZDF HD opened with the small rectangle came up small at once.

### 5.4 Radio stations that do not play

With the box's own PAT, AVPlay plays the first 32 programmes of a PAT and fails on those behind
them. The app therefore asks the service for a PAT that names the tuned programme alone
(`psi: 'pat'`), and every station tried plays.

Nine stations of the one multiplex whose PAT names 46 programmes, one tune of 8 s per case;
"plays" means that AVPlay's clock ran, nobody listened:

| place in the PAT | the box's PAT | the service's PAT (`pat`) |
|---|---|---|
| 31st and 32nd | play after 3.2–4.1 s | plays after 4.2 s (one tried) |
| 33rd, 34th, 35th, 39th, 45th | **all five fail** | the four tried play after 4.2–4.3 s |
| 38th and 46th | not tried | play after 4.2 s |

- **How it fails:** AVPlay's `prepare` ends twice with `PLAYER_ERROR_CONNECTION_FAILED` after
  5.1–5.2 s each, and the app shows "Format nicht unterstützt" about 12 s after the tune.
- **How the sound is packed does not matter:** stations that play and stations that do not are
  alike in codec, frames per PES, PCR rate and the order of the streams in their PMTs.
- A viewer's look at the app with `pat` on every channel found nothing wrong. The other
  multiplexes of the test network name 17 programmes or fewer.

### 5.5 How early subtitles arrive

From the moment a subtitle is complete in the page to its time on the screen, by the time stamps;
buffer 1 s, 12 to 18 subtitles each, one programme per channel (build 2eabbad,
`dev/e3/readalong.js`, 30 December 2026):

| channel | kind | shortest | median | longest | next one there when one appears |
|---|---|---|---|---|---|
| Das Erste HD | DVB | 0.93 s | 0.99 s | 1.08 s | 0 of 17 |
| Das Erste HD | teletext | 1.03 s | 1.06 s | 1.12 s | 0 of 13 |
| ZDF HD | DVB | 2.33 s | 2.36 s | 2.44 s | 1 of 11 |
| ZDF HD | teletext | 1.74 s | 1.80 s | 1.82 s | 0 of 12 |
| ProSieben | teletext | 1.46 s | 1.50 s | 1.54 s | 0 of 11 |

- The lead hardly varies on a channel, so a preview can show the next subtitle for 1 to 2.4 s
  before it is spoken, and never more than that one. Right after a subtitle appears there is
  mostly nothing to preview.
- The set that clears a DVB subtitle arrived 2.3–4.6 s (Das Erste HD) and 4.5–7.3 s (ZDF HD) before
  its time.
- The viewer found the subtitles in time with the words in all five cases. That is a rough judgement: it
  does not exclude an error of some hundred milliseconds ([known-issues.md](known-issues.md),
  issue 4), which would shift the leads by as much.
- RTL Television announces DVB subtitles and sent none in 150 s. ProSieben has no DVB subtitles.

## 6. Processor load

The condition the route was chosen on is a moderate load: a quarter of the TV's processor at most
on average ([architecture.md §1](architecture.md#1-the-route-an-rtp-relay-inside-the-app-avplay-plays)).

### 6.1 Whole TV, service and app process

The app itself over 4 hours, one sample a minute:

| channel (samples) | TV load, median / p95 | app process, % of one core, median / p95 | RTP bit rate, median |
|---|---|---|---|
| Das Erste HD (40) | 14.8 / 18.0 | 44.5 / 61.5 | 9.4 Mbit/s |
| ZDF HD (39) | 17.1 / 21.6 | 46.0 / 64.2 | 9.9 Mbit/s |
| QVC HD (40) | 17.0 / 21.4 | 37.5 / 48.5 | 8.0 Mbit/s |
| ProSieben (40) | 11.4 / 12.6 | 34.0 / 45.0 | 6.2 Mbit/s |
| Lilo.TV (40) | 11.8 / 14.6 | 29.7 / 40.1 | 3.0 Mbit/s |
| Bayern 1 (30) | 8.6 / 10.9 | 18.2 / 40.0 | 3.5 Mbit/s |
| all (240) | 13.9 / 20.4 | 36.9 / 51.2 | 6.5 Mbit/s |

- **The service** (test pages, means): 15.8–17.6 % of one core on Das Erste HD, 10.2–10.6 % on
  ProSieben, 6.7 % on Bayern 1, 0.4 % without a stream.
- **Test pages and the app are at the same level:** the app's own interface does not raise the
  app process's load. Without a stream the app process takes about 4 % of one core.
- **The whole TV's load differs between runs** by up to 13 points for the same channel, and by
  10 points without a stream. *Inferred:* other processes of the TV; what they do is unknown.
- The condition of the route holds in every run but one of 8 hours, which lay just above it
  (26.3 % on average).

### 6.2 Where the app process's time goes

On Das Erste HD about half of the app process's time is in the threads of the media pipeline
and a quarter each in per-tune task threads and the browser; the load is spread over 74–87
threads, none above 8.2 % of one core. *Inferred:* AVPlay's pipeline runs inside the app
process, and the part that grows with the bit rate is reading and demultiplexing the stream.

### 6.3 Where the service's time per packet goes

The service takes 150–200 µs per RTP packet; a PC takes 18.8 µs, so the TV's cores are 7–8
times slower for this work. Every datagram costs about the same whatever it carries, and Node 12
cannot receive in batches. On radio 65–69 % of the datagrams hold no packet for the player
(programme data of the multiplex), on TV channels 0.1–0.5 %. Not tried: asking the box only for
the PIDs in use.

### 6.4 Leaving out the teletext and subtitle PIDs (`text` `drop`)

Das Erste HD on a test page, 5 minutes with and 5 minutes without its two text PIDs (2.7–4.1 %
of the TS packets): the TV's load 22.6 against 20.0 %, the service 15.9 against 16.6 % of one
core, the app process 49.9 against 49.7 %. *Inferred:* no visible gain; the difference in the
TV's load is inside the spread between samples. The option stays off.

## 7. Memory

- **The app process** grows with channel changes and the use of the interface, by about 2 MB a
  change when the changes are minutes apart, and does not grow on one channel. The page's JS
  heap, its DOM and the relay service do not grow.
- **The TV's free memory** falls while a stream plays, with or without channel changes, by about
  55 MB an hour over 8 hours on one channel; no process held what was lost there. Ending the app
  brings back little or nothing of it.

### 7.1 Short runs

Over many quick channel changes the app process grows by about 0.3 MB per change: 31 MB over 100
changes of a test page, 28 MB over 83 changes of the app. It is not given back in the minutes
after. The service: V8 heap 3–7 MB, peak resident memory 54–80 MB.

### 7.2 Four hours of the app

One app process for 4 hours, every 10 minutes a channel change (six channels in turn) and
5 minutes after each a short use of the interface.

| value | first → last 30 minutes | change | by hour, medians |
|---|---|---|---|
| app process, resident | 213.5 → 240.6 MB | +12.7 % | 207.7, 212.0, 225.8, 237.8 |
| the TV's free memory | 530.6 → 350 MB | −34 % | 529.0, 469.1, 401.8, 359.3 |
| service V8 heap; page JS heap | 6.0 → 7.3 MB; 11.2 → 18.2 MB | up and down | |
| page, DOM elements | 896 | 0 | 896 in every sample |

- **The app process rises in a saw-tooth whose low points rise too,** and no level was reached:
  +10.5 MB an hour in the last hour.
- **The growth falls into the minutes with a channel change:** of the net 45 MB, +49 MB lie in
  the 23 minutes with a change, +3 MB in the 24 with a use of the interface.
- *Inferred:* the growth lies in the app process outside the page's JS heap and DOM; which part
  of it (AVPlay's pipeline, the worker's module, the browser) the data do not say.

### 7.3 Four hours on one channel, and the app's end

Das Erste HD for 4 hours without a change or a key, on a TV that began short of memory (382 MB
free); then the app ended and started again twice.

- **The TV took resident memory away from the app process,** in steps at four moments an hour
  apart (209 → 100 MB). *Inferred:* it moves it into its compressed swap.
- **The TV's free memory fell by 84–123 MB an hour** between those moments, to 131 MB at the
  lowest. The TV did not end the app.
- **The app's end gave the TV nothing back:** 301 MB free before, 237 MB after each new start.
- 3098 RTP packets were lost once, at the moment of the run's highest load.

### 7.4 With and without a stream: which memory moves

The TV's memory by kind and by process, in parts of 40 to 60 minutes after a cold start of the
TV.

- **Without a stream the TV's free memory did not fall steadily** (+2, −30 and +28 MB an hour in
  three parts); **with 13 changes in 45 minutes it fell** by 76 MB an hour.
- **In the part with changes** the processes' own memory grew by 32 MB, about half of it the
  app's; no other process that can be read moved by more than 1 MB.
- **A channel change added about 2 MB** to the app process; a copy of the programme data written
  to the store about 1 MB.
- **Once an hour** the processes' own memory rose by 79–98 MB and was back 20 to 30 s later. No
  process that can be read moved. *Inferred:* a process of the TV.
- **The app's end gave part of the memory back:** 606 MB free before, 635 and 657 MB after.
- This run lost packets on every channel and the stream three times; why is not known.

### 7.5 Eight hours on one channel with a stream

Das Erste HD for 8 hours without a change or a key, started after the TV had been without
power; then 40 minutes with the stream stopped, 13 changes in 45 minutes, and two new starts.

| value | minutes 5–35 → 450–480 | an hour | by hour, medians |
|---|---|---|---|
| the TV's free memory | 695.9 → 313.1 MB | −54.6 MB | 689, 647, 598, 545, 478, 426, 362, 320 |
| cache (Cached + Buffers) | | −52.6 MB | 613, 572, 525, 477, 393, 338, 310, 255 |
| the processes' own memory (AnonPages) | | −0.1 MB | 465, 457, 458, 458, 467, 467, 465, 453 |
| app process, resident | 209.4 → 192.4 MB | −0.8 MB | 210, 197, 197, 198, 199, 200, 203, 193 |

- **With a playing stream the TV's free memory fell by 55 MB an hour, in a straight line;**
  without a stream it did not fall.
- **No process took it.** What fell is the cache, which the TV's figure counts as free; about
  408 MB went where none of the figures a service can read show them.
- **Stopping the stream gave little back, ending the app nothing more:** +33 MB in the 40
  minutes without a stream; 299 MB free at the end of the 8 hours, 310 and 313 MB after the two
  new starts. After the TV had been without power it had the memory again.
- **The app process did not grow on one channel.** With the 13 changes it grew by 2.0–2.6 MB a
  change in the median.
- **The stream was lost three times in 9.5 hours and came back each time,** the picture away for
  23–24 s. The reason was the same every time: **AVPlay had closed its connection to the
  service** while the box's stream still arrived. Each loss followed lost packets on the Wi-Fi.
  The app tries again by itself ([known-issues.md](known-issues.md), issue 14).

*Inferred:* the app does not leak on one channel. What the TV's free memory loses is taken by
the TV itself while a stream plays, outside every process. How this ends is not known: at 55 MB
an hour a TV that starts with 750 MB free would have none left after 13–14 hours of playing; in
section 7.3 it still played with 131 MB free.

## 8. Start and lifecycle

### 8.1 Service start

The engine launches the service when `js/engine.js` loads. The service answers its first ping
1.2–2.4 s after a launch at page load and 0.7–0.9 s after a launch while the page runs. Without
the early launch the first tune waited 0.6–1.4 s for the service; with it the app's first tune,
1.8–2.0 s after the navigation start, was answered after 0.15–0.2 s.

### 8.2 The page: worker, channel list, streams

The channel module in its worker was ready after 211–327 ms; the 207 channels of the box's three
lists were there after 731–793 ms. The worker's streaming `fetch` and the page's event stream
(one connection over 15 minutes, no reconnect) work without a fallback.

### 8.3 Hide and return

The page hid the app with `hide()`, and it was brought back after 8 s; the Home key itself has
not been timed. The app, five times with Das Erste HD playing:

| | min–max (median), ms |
|---|---|
| `hide()` → the page's hidden event | 158–240 (196) |
| **hidden event → TEARDOWN sent** (target 6) | 51–226 (189) |
| hidden event → the box's answer | 214–300 |
| visible again → playing | 2142–3002 (2593) |

- **On a test page the stop was slower:** in three runs the hidden event came 0.6–3.6 s after
  `hide()` and the TEARDOWN 0.64–1.01 s after the event. What held it back is not known
  ([known-issues.md](known-issues.md), issue 11).
- **Page timers run late right after the return** (a 400 ms timer fired after 1096 ms), so the
  engine tunes right after the visibility handlers, without a timer.

### 8.4 The service ends itself

A test page with Das Erste HD playing; the service was told to quit. The old service went on
answering for 1.0–1.5 s (idle, "shutdown"), the engine took it as lost after 1.66 s and launched
a new one, and the channel played 4.46 s after the quit. No error reached the page.

**On Node 12 a service that ends goes on answering** on the connections already open. An engine
that takes those answers for a living service ends the tune with `NO_DATA` and starts nothing.
The engine therefore treats a service that says it ends as a lost service
([engine-interface.md](engine-interface.md)); `test/engine.lifecycle.test.js` replays the TV's
order of events.

### 8.5 Keep-alive and a long tune

- **Keep-alive:** 600 s on one session; an OPTIONS with the session header every 25 s, all 24
  answered with 200, and no other request to the box.
- **Four hours of the app:** 24 tunes of 10 minutes on seven channels, no RTP loss, no message
  on the screen, no page error. One service ran for 4 h 17 min without a restart, through 116
  tunes.
- **Nine and a half hours:** the stream was lost three times and came back each time
  (section 7.5).

### 8.6 A start of the app

Seven page loads, in ms from the page's navigation start; the time from the launch to the
navigation start is not in them. Cold: the relay service was not running; warm: it was.

| start | scripts loaded | the engine takes the tune | picture | zapMs |
|---|---|---|---|---|
| after the install | 1231 | 2647 | **6072** | 3425 |
| cold (2) | 1026–1187 | 1776–1993 | **4218, 4410** | 2225, 2634 |
| warm (3) | 1058–1121 | 1775–1877 | **3714–4021** | 1906–2144 |
| warm, another channel | 1114 | 2194 | **5273** | 3079 |

- **Half of a start is the channel change** (51–60 %). Before it lie the loading of the scripts
  (1.0–1.2 s), the interface (0.2 s) and the channel list with the kept programme data (0.6 s).
- **Cold against warm:** the engine takes the tune at the same time; the difference is inside
  the spread of the channel change.
- **Slower starts in other runs:** up to 8.6 s, the slowest on a TV short of memory or right
  after its own cold start.

*Inferred:* with this route the 3 s could be met only if the tune went out about 1 s after the
navigation start: the shortest change of the seven took 1.9 s.

## 9. The interface's steps

The app itself with a channel playing. The driver sends key events into the page, so the way
from the remote to the page is not in the figures. **First frame:** from the key to the first
animation frame after it; **following frame:** to the next one, by which the change is on the
screen; **work:** the main thread's time in the first of the two. Median / p95 / max in ms.

### 9.1 Keys

| step | n | first frame | following frame | work |
|---|---|---|---|---|
| ► shows the infobar (target 1) | 30 | 1.7 / 3.3 / 14.6 | 18.8 / 30.4 / 31.5 | 11.1 / 22.8 / 26.8 |
| CH held, 300 ms apart, nothing tuned | 50 | 2.1 / 5.0 / 20.5 | 21.0 / 30.2 / 35.4 | 9.0 / 13.6 / 32.5 |
| CH with a real channel change | 20 | 6.1 / 7.8 / 8.6 | 274.8 / 332.1 / 342.7 | 23.7 / 28.7 / 29.4 |

With a real change the following frame comes late in 12 of 20 steps, after 257–343 ms.
*Inferred:* the page is blocked by the old player's `stop()` (section 3.2).

### 9.2 Lists

The channel list and the guide of 104 rows each, steps 300 ms apart.

| step | n | following frame | work | steps over 16 ms | long tasks (over 50 ms) |
|---|---|---|---|---|---|
| channel list, one row down (target 5) | 50 | 19.1 / 23.0 / 28.5 | 16.0 / 18.2 / 22.8 | 24 | 1: 52 ms |
| channel list, wrap between last and first row | 10 | 36.5 / 45.4 / 45.4 | 32.0 / 36.4 / 36.4 | 10 | none |
| guide, one row down | 30 | 27.5 / 36.2 / 36.9 | 22.9 / 28.5 / 32.1 | 29 | 5: 52–80 ms |

An ordinary step of the list lies on the limit, not far above it. The long tasks follow the
first five steps after the guide opens and never come after that. Opening a list takes
60–69 ms to the following frame. The list with and without logos: [logos.md](logos.md) §8; the
guide with many and with few programmes: [programme-data.md](programme-data.md) §7.

### 9.3 Over four hours

In 24 short uses of the interface over 4 hours nothing got slower with time. The slowest
following frame of a use was 47–139 ms with a TV channel playing (21 uses) and 269–291 ms with a
radio channel (3 uses); which step that is, the report does not say.

## 10. Measured elsewhere

Logos in the channel list: [logos.md](logos.md) §8. Programme data:
[programme-data.md](programme-data.md) §7. The search for the box and the box's own timing:
[fritzbox.md](fritzbox.md). The guards of the relay service: [security.md](security.md) §4.
Interface timing with a mock engine and the remote's keys: [samsung-tizen.md](samsung-tizen.md).

## 11. Not measured

- **What takes the TV's free memory while a stream plays,** what the TV does when it is used up,
  and whether standby gives it back (section 7.5).
- **Where the app process's memory goes** as it grows with channel changes, and whether it
  reaches a level (section 7.2).
- **Why AVPlay closes its connection** after lost packets (section 7.5), why its clock sometimes
  does not start (section 3.5), and why it holds without a delivery pause (section 4).
- **A start after the TV was switched on,** and the time from the launch to the page's
  navigation start (section 8.6).
- **Which step of the interface takes 270–290 ms with a radio channel playing** (section 9.3).
- **What held the stop back after hiding** on the test page (section 8.3).
- **A change that cuts a radio channel during `prepareAsync`** (section 3.7), and a 4:3
  programme with `AUTO_ASPECT_RATIO`.
- **The prepare limit and the 16 s tune limit on a real hang, network loss, the Home key and a
  held Back as timed runs, a day of use, four tuners in use.**
