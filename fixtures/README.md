<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# fixtures

Recordings of broadcasts used as test fixtures live here locally: five channels of 20 s each,
one per kind of stream the app has to play. They are **never committed** (see `.gitignore`:
everything in `fixtures/` except this file is ignored). Only this description is in git;
recreate the files with `tools/capture.sh`.

Used by `test/core.fixture.test.js` (the channel module), `service/test/fixtures.test.js`
(the relay service's stream facts, compared with ffprobe) and a few engine and service tests.
All of them skip when the recordings are absent. `test/core.fixture.test.js` runs only with
`FIXTURES_DIR=fixtures` set; the others look in `$FIXTURES_DIR`, else in this folder.

## How the recordings are made

```
tools/capture.sh "<channel name>" <slug> [seconds=20]      # 1 to 30 s
# FIXTURES_DIR=<dir>: output directory (default: this folder); BOX=<address>: the box (default 192.168.178.1)
```

The script looks the channel up by exact name in `tv.m3u`, then `tvsd.m3u`, then `radio.m3u` of
the FRITZ!Box and records under `tools/box-lock` (one stream at a time, at most `seconds + 20` s).
It tunes the real box: the rules for that are in
[docs/development.md](../docs/development.md#6-rules-for-the-box-and-the-tv).

- `<slug>.ts` is the **raw transport stream as the box sent it**: the script contains a small RTSP
  client (OPTIONS, DESCRIBE, SETUP over UDP, PLAY, TEARDOWN) and writes the RTP payloads
  (payload type 33, MP2T) unchanged, 7 TS packets of 188 bytes per RTP packet. No re-muxing:
  PAT, NIT (PID 16), SDT/BAT (17), EIT (18), TDT/TOT (20), the PMT, teletext, DVB subtitles and
  all other PIDs requested by the channel URL are in the file. (`ffmpeg -c copy` is **not**
  used for the `.ts`: its TS muxer regenerates PAT/PMT and drops NIT, SDT, EIT and TDT.)
  Because the box starts sending at an arbitrary point, a file starts in the middle of a GOP:
  decoders print a few "non-existing PPS" / "no frame" / "Invalid frame dimensions" errors in the
  first half second, until the first SPS/PPS or sequence header arrives. That is expected.
- `<slug>.check.txt`: size is a multiple of 188, number of packets not starting with 0x47,
  continuity jumps, packet count per PID, and whether PIDs 0, 16, 17, 18, 20 are present.
- `<slug>.ffprobe.txt`: `ffprobe -hide_banner -i <slug>.ts` (stderr included).
- Elementary streams, by stream copy only (no transcoding):
  `<slug>.h264` (Annex-B H.264) or `<slug>.m2v` (MPEG-2 ES) for the first video stream, and
  `<slug>.aN.mp2|ac3|eac3|aac|latm` for each audio stream in file order (N is the 0-based audio
  ordinal).
  The ES files are produced with `ffmpeg -i <slug>.ts -map 0:<idx> -c copy -f h264|mpeg2video|mp2|ac3|data`.
  `.latm` is the LATM/LOAS stream exactly as carried in the PES payloads (it starts with the
  LOAS sync word `56 E1 ..`, i.e. 0x2B7).
- **No ADTS `.aac` for the radio stream.** ffmpeg cannot copy `aac_latm` into ADTS
  (`adts muxer supports only codec aac for type audio`), and there is no LATM-to-ADTS bitstream
  filter. The relay service does that conversion itself (`service/lib/latm.js`); it is not
  part of the recordings.

## Fixtures

All recorded from a FRITZ!Box 6690 Cable, 20 s each, 0 RTP packets lost. PIDs 0, 16, 17, 18, 20 are present in every file; every file is 188-byte aligned and every
packet starts with 0x47.

### h264-720p50-daserste

- Channel: Das Erste HD (`tv.m3u`)
- Files: `.ts` (26 308 156 B), `.ffprobe.txt`, `.check.txt`, `.h264` (11 001 650 B),
  `.a0.mp2` (638 650 B, deu, 256 kb/s), `.a1.mp2` (638 650 B, deu, audio description, 256 kb/s),
  `.a2.ac3` (1 118 746 B, deu, 448 kb/s), `.a3.mp2` (479 674 B, deu, hearing impaired, 192 kb/s)
- Codecs: H.264 High, 1280x720, progressive, 50 fps, PID 0x13ed; MP2 and AC-3 stereo 48 kHz;
  DVB teletext (0x13f0), DVB subtitles (0x13f1), EPG, data PIDs
- Command: `FIXTURES_DIR=<dir> tools/capture.sh "Das Erste HD" h264-720p50-daserste 20`

### h264-1080i-qvchd

- Channel: QVC HD (`tv.m3u`); chosen because it is a 1920x1080 interlaced channel with AC-3 only
- Files: `.ts` (18 899 076 B), `.ffprobe.txt`, `.check.txt`, `.h264` (11 984 483 B),
  `.a0.ac3` (956 722 B, 384 kb/s)
- Codecs: H.264 High, 1920x1080, interlaced (top field first), 25 fps (50 fields), PID 0x65;
  AC-3 stereo 48 kHz
- Command: `FIXTURES_DIR=<dir> tools/capture.sh "QVC HD" h264-1080i-qvchd 20`

### h264-576i-lilotv

- Channel: Lilo.TV (`tv.m3u`, also in `tvsd.m3u`)
- Files: `.ts` (6 885 312 B), `.ffprobe.txt`, `.check.txt`, `.h264` (4 323 111 B),
  `.a0.mp2` (279 794 B, 112 kb/s)
- Codecs: H.264 Main, 720x576, interlaced (top field first), SAR 16:11, 25 fps, PID 0x1f5;
  MP2 stereo 48 kHz only
- Command: `FIXTURES_DIR=<dir> tools/capture.sh "Lilo.TV" h264-576i-lilotv 20`

### mpeg2-576i-prosieben

- Channel: ProSieben (`tv.m3u`)
- Files: `.ts` (18 188 436 B), `.ffprobe.txt`, `.check.txt`, `.m2v` (12 125 442 B),
  `.a0.mp2` (478 202 B, 192 kb/s), `.a1.ac3` (958 746 B, 384 kb/s)
- Codecs: MPEG-2 Main, 720x576, interlaced (bottom field first), SAR 64:45, 25 fps, PID 0x97;
  MP2 and AC-3 stereo 48 kHz
- Note: three continuity-counter jumps in the first ~500 packets (reception at tune-in); the
  decoder reports a few damaged macroblocks there. Otherwise clean.
- Command: `FIXTURES_DIR=<dir> tools/capture.sh "ProSieben" mpeg2-576i-prosieben 20`

### radio-aaclatm-bayern1

- Channel: Bayern 1 (`radio.m3u`)
- Files: `.ts` (8 868 524 B), `.ffprobe.txt`, `.check.txt`, `.a0.latm` (319 294 B, raw LATM/LOAS)
- Codecs: AAC-LC in LATM framing (`aac_latm`), 48 kHz stereo, PID 0x65; no video; EIT is 75 %
  of the packets (PID 18)
- Command: `FIXTURES_DIR=<dir> tools/capture.sh "Bayern 1" radio-aaclatm-bayern1 20`

## Checks

```
mpv --no-config --vo=null --ao=null --frames=50 fixtures/<slug>.ts
ffmpeg -nostdin -v error -i fixtures/<slug>.ts -map 0:v? -map 0:a -f null -
```

## streams/: teletext, subtitles and the other data

Recordings for [docs/fritzbox.md](../docs/fritzbox.md#teletext-subtitles-and-other-data),
made with the scripts in `dev/streams/` (`census.py`, about 25 tunes in 4 minutes, and `sample.py`,
one tune per channel, use the real box). A few tests read some of them where they are present
(`test/dvbsub.test.js`, `test/subtitles.test.js`, `test/core.marks.test.js`) and skip otherwise.

```
python3 -I dev/streams/census.py 192.168.178.1 fixtures/streams      # the lists and pmt-<MHz>-<n>.ts: PAT, SDT and the PMTs of a multiplex, 4 s
python3 -I dev/streams/report.py fixtures/streams                    # what every list entry's PMT announces
python3 -I dev/streams/sample.py fixtures/streams "ZDF HD" "CNN"     # s-<name>.ts: 30 s of a channel with all its PIDs
python3 -I dev/streams/tsdata.py fixtures/streams/s-zdf-hd.ts --out fixtures/streams/out --pages 100,777
python3 -I dev/streams/ttxhtml.py fixtures/streams/out/s-zdf-hd-ttx-6130.json 100 page.html fonts/JetBrainsMono-latin-500.woff2
python3 -I dev/streams/rds.py --tail fixtures/radio-aaclatm-bayern1.ts fixtures/streams/s-bayern-3.ts fixtures/streams/s-dlf.ts   # radio text
```

- `s-<name>.ts.idx` holds the arrival time of every RTP packet; `tsdata.py` uses it when a
  recording has no PCR (a recording of text PIDs only).
- Recorded: ZDF HD, arte HD, RTL Television, KiKA HD, TV5MONDE, phoenix HD,
  CNN, DMAX, Disney Channel, 30 s each; Das Erste HD's teletext and subtitle PIDs three
  times (`s-daserste-text-<n>.ts`); Dlf, 25 s (radio text in MP2); BAYERN 3, NDR 2 NDS and
  radioeins, 30 s each (radio text in AAC). No RTP packet was lost.
