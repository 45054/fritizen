# E3 run sheet: test pages for the engine

<!-- Source: dev/e3/RUN.md. tools/tv-e3.sh copies it to the output folder with the build filled in. -->

Built by `tools/tv-e3.sh` from commit `@COMMIT@` at `@BUILT@` (UTC) into `@OUT@`. The build fills in
the words between `@`: read the copy in the output folder.

Six packages drive the playback engine and the relay service alone, without the app's
interface: round A, where a viewer rates sound and picture, and five unattended ones. They are for
checking another TV, another box or a changed engine. Figures from the test TV are in
[measurements.md](../../docs/measurements.md).

**Before a run:** whoever uses the TV is told what it does, how long it takes and what it does to
the box, and agrees, each time ([development.md §6](../../docs/development.md)). The box rules
hold ([fritzbox.md](../../docs/fritzbox.md#the-rules-a-client-must-keep)). If the box stops
answering, or internet or phone in the house fail, stop the run at once: OK or Back on the remote.

## The runs

| run | target, `<name>` | package | `--limit` | summary tool | about | tunes | seen on the TV |
|---|---|---|---|---|---|---|---|
| round A | `round-a` | `fritizen-e3-a.wgt` | 1800 | `summary.js` | 6–8 min with answers, 12½ without | about 10 | questions, answered with ▲ ▼ OK; radio and TV with sound |
| round B | `round-b` | `fritizen-e3-b.wgt` | 2700 | `summary-u.js` | 21 min | about 37 | one line of text, channels changing |
| tune gap | `gap` | `fritizen-e3-gap.wgt` | 900 | `summary-u.js` | 2 min | 20, half of them 2 s apart | fast channel changes |
| round C | `round-c` | `fritizen-e3-c.wgt` | 4200 | `summary-u.js` | 50 min | 6 | the app disappears once for about 10 s, then Das Erste HD for long stretches and ProSieben |
| 100 changes | `zap` | `fritizen-e3-zap.wgt` | 1800 | `summary-u.js` | 9 min | 100, one about every 5 s | changes across the channel list, radio included |
| start filling | `fill` | `fritizen-e3-fill.wgt` | 2400 | `summary-u.js` | 27 min | 64, one about every 24 s | Lilo.TV, ProSieben, Das Erste HD and Sat.1 in turn |

Each package has the app's id `Fritizen01.Fritizen` and **replaces** the installed app: one run at a
time, and the app back at the end. Rounds B, C and `zap` have the service probe
(`dev/e3/service-probe.js`, on `127.0.0.1:8799`) as service entry; it loads the relay service
unchanged and adds figures of processor and memory.

**The channels are looked for by name.** On a network without them:

| run | channels | when one is missing |
|---|---|---|
| round A | Bayern 1 and a second radio channel, wedotv Movies HD, QVC HD, Lilo.TV | its cases are skipped |
| round B | Bayern 1, Das Erste HD, QVC HD, Lilo.TV, ProSieben | its parts or cases are skipped |
| tune gap | Das Erste HD, ProSieben, QVC HD, Lilo.TV; ZDF HD and wedotv Movies HD as substitutes | goes on with the others; needs two multiplexes |
| round C | Das Erste HD, ProSieben | ProSieben is replaced by Das Erste HD; without Das Erste HD the run ends |
| 100 changes | one channel of every multiplex in the list | needs two multiplexes |
| start filling | Lilo.TV, ProSieben, Das Erste HD, Sat.1 | goes on with the others; needs two |

To use others, change the names in the page's script (`tv-run.js` is round A's).

The output folder also holds `fritizen-app.wgt` (the app of this build, its build stamp on the
technical page), `recv.py` (the receiver, copy of `tools/recv-run.py`), `summary.js`,
`summary-u.js` and `BUILD.txt` (commit, build time, SHA-256 of the packages).

## Commands

What it needs: `TV_IP`, `A2S_CLI` and `REPORT_BASE` in `tools/local.env`
([development.md §1](../../docs/development.md)). Reports go to `@REPORT@`; port 8765 serves one
receiver at a time. The engine looks for the box at 192.168.178.1 and, when no list comes from
there, searches the home network.

```sh
tools/tv-e3.sh                       # all packages; or name targets: tools/tv-e3.sh round-b zap
cd @OUT@
mkdir -p results
set -a; . @ROOT@/tools/local.env; set +a
python3 -I recv.py results <name> --limit <seconds> &    # before the app starts
flock /tmp/fritizen-tv.lock timeout 120 "$A2S_CLI" install <package> --tv "$TV_IP" --own-id --plain
"$A2S_CLI" installed --tv "$TV_IP"
@ROOT@/tools/tv.sh launch Fritizen01.Fritizen
wait                                 # the receiver ends 1 s after the report
node <summary tool> results/<name>.json
```

- The receiver writes the report to `results/<name>.json`, as named on its command line, and
  everything on the way to `results/<name>.progress.jsonl`. The reports of the project's own runs
  are attached to the release.
- Environment of the build: `E3_OUT` (output folder), `E3_REPORT` (receiver address), `E3_LATM`
  (`svcTune.latm` for Bayern 1 in round B: `pass`, `adts` or `adts2`; this build `@LATM@`).
- An install that hangs: [development.md §7](../../docs/development.md).
- On the PC, against a fake TV and a fake box: `node dev/e3/desktop.js --mode all` (round A),
  `node dev/e3/desktop-u.js --run all` (the others).

**Afterwards:** install the app again (`@ROOT@/build/fritizen.wgt`, or `fritizen-app.wgt` of this
folder) with the same command, and empty the TV's staging folder
(`"$A2S_CLI" leftovers --tv "$TV_IP" --clear`).

## Rules every page keeps

- **A channel change** is TEARDOWN + SETUP + PLAY, never a PLAY on an open session. A page leaves
  at least 4.5 s between two of its tunes, the tune-gap page 2 s. At the end the tuner is free.
- **OK or Back** ends an unattended run at any time; the report goes out (`finishReason` `user`).
  On "Messung beendet." they close the app.
- **Hidden or closed** (Home, EXIT): the stream stops. Opened again within 30 minutes the run goes
  on with the next case, part or series not done; the 100 changes start anew.
- **Stop rule** (unattended pages). An RTSP request without an answer for 3 s, a `BOX_UNREACHABLE`
  the box caused, or a channel list that does not come ends the run: no further tune, one stop, a
  wait with nothing sent, one status request to the service, the report. `finishReason` is `box`
  (rounds B and C, start filling) or `stop rule` (tune gap, zap).
  - Tune gap and zap also stop when two SETUPs came closer than their gap, or when a change's SETUP
    does not show within 5 s.
  - After the failure only one thing can still reach the box: when the unanswered request was a
    TEARDOWN, the service tries it once more after 3 s. A session the box did not end runs out at
    its 60 s timeout.
- **A silent service is not a silent box** (round C and zap): the page waits up to 30 s for the
  service and goes on (`serviceWaits`); if it does not come back the run ends with `finishReason`
  `service`. The start-filling page does the same.
  In round B and on the tune-gap page it ends the run like a silent box.

## If the box stops answering

The receiver shows `Fertig (box)` or `Fertig (stop rule)`, or internet or phone are down, or the
lines stop:

1. Do nothing towards the box or the TV for 5 minutes: no launch, no install, no other run. The box
   frees a forgotten tuner after 60 s; a box that restarted takes about 2 minutes
   ([fritzbox.md §5](../../docs/fritzbox.md)).
2. If the page did not end by itself within 15 s, press **Back** (or EXIT) on the remote. Do not
   start Fritizen again. The service ends the stream 4–10 s after the page is gone.
3. Check that internet and phone work again; note the time.
4. Read the report, or `results/<name>.progress.jsonl` if none came: `box.reason` or
   `stopRule.reason`, the first unanswered request, `stopRule.requestsAfterFailure` (expected: none, or
   the one TEARDOWN), and whether the box's answers got slower before it.
5. No second run of that kind that day.

## Receiver output

The pages' lines are German.

| line | meaning |
|---|---|
| `Runde B gestartet`, `Runde B geht weiter (…)` | the start; the page was opened again |
| `Sender: …` | the channels found; `-`: not in the list |
| `Teil a (…) beginnt`, `Teil a fertig` | a part; `(übersprungen: …)` gives the reason it was skipped |
| `r1-pass fertig: playing … ms, Antworten …` | a case of round A; `(keine Taste)` after an answer: the question timed out |
| `Serie 1 fertig: 10 von 10 liefen, …` | a series of the tune gap |
| `5/36 ProSieben es2: playing, prepare … ms, zap … ms, Aussetzer 0` | a tune of the start-filling run; `Versuche 2`: AVPlay ran only on the retry |
| `10 Wechsel: … liefen, Fehler {…}, …` | every 10 changes of zap |
| `gestoppt (same channel again)` | the stop before the same channel is tuned with another setting |
| `Dienst: antwortet wieder nach … ms` | the page waited for the service; normal at the start, a finding later |
| `App verborgen`, `unterbrochen (hidden) in Teil x` | the app went to the background |
| `Fertig (all parts), Bericht 200` | the end; the report arrived |

## Fields of every report

| field | what |
|---|---|
| `finishReason` | `all cases`, `all parts`, `all series`, `all changes`; `limit`, `user`, `box`, `stop rule`, `service`, `no channel list`, `failure` |
| `channels`, `list` | the channels picked, with their multiplex; the fetch of the list |
| `loads`, `interrupted`, `visibility`, `keys` | page loads (more than one: resumed), breaks, keys pressed |
| `engine`, `service` | the engine's options, history and log; the service's status and log after the stop |
| `parts`, `done`, `ended` | unattended pages: each part with `ok` and `error`; what ended the run |
| `box`, `stopRule`, `serviceWaits` | the stop rule: reason, first unanswered request; waits for the service |
| `rtsp` | unattended pages: every RTSP request with method, status and round trip |

Fields that recur in the parts:

| field | what |
|---|---|
| `zapMs`, `prepareMs` | tune request to running picture or sound; AVPlay's prepare in it |
| `retries`, `retryLog` | players opened again on the open session |
| `holds`, `holdMs` | AVPlay stood still |
| `pauses100`, `maxPauseMs` | gaps of 100 ms or more in the delivery from the box |
| `rtpLoss`, `ccErrors`, `ccAv` | lost packets; continuity errors, and those of the streams the player got |

Holds with matching pauses point at the network or the box, holds without pauses at the player;
pauses without holds were covered by the buffer.

## Round A: a viewer rates sound and picture

| case | channel | setting | plays | asks for |
|---|---|---|---|---|
| `r1-pass`, `r1-adts`, `r1-adts2` | Bayern 1 (AAC-LATM) | `svcTune.latm` `pass`, `adts`, `adts2` | 15 s | sound |
| `r2-<variant>` | a second radio channel, on Bayern 1's multiplex if possible | the best variant of the three; all three when none was audible | 15 s | sound |
| `wedotv` | wedotv Movies HD (H.264, ADTS AAC from the box) | default | 20 s | sound, picture |
| `qvc-1s`, `qvc-2s` | QVC HD (1080i) | AVPlay buffer 1 s, 2 s | 60 s | drop-outs, comb-like stripes, proportions; then compared |
| `lilo` | Lilo.TV (576i) | default | 20 s | stripes, proportions, sound |

- Set the volume beforehand. Every question also offers to play the case again (up to three
  attempts), to skip it and, over a picture, to hide the text for 10 s.
- Nothing is preselected. A question ends after 25 s as `noAnswer`; the first screen starts by
  itself after 30 s; the run ends after 20 minutes at the latest.
- The last screen lists the answers: photograph it if it says that the report did not arrive.

`node summary.js results/round-a.json` prints a line per case and the suggestions; `--case qvc-1s`
one case in full. In `cases[]` (one entry per attempt, `final: true` on the one that counts):

| field | what |
|---|---|
| `id`, `attempt`, `channel`, `options` | the case and the settings in use |
| `result`, `afterMs`, `firstFrame` | `playing`, `error`, `timeout`, `missing`; the times |
| `tracks`, `avTracks` | the engine's tracks, AVPlay's own list |
| `engine` | what service and player applied, retries, holds |
| `stats`, `svcLast`, `timing` | delivery and load over the case; the service's last figures; QVC HD: the stream's timing |
| `answers`, `outcome`, `error` | the ratings `{ q, answer, by, ms }`; `answered`, `no answer`, `skipped`, `repeat`, `error` |

**`summary.latm`** suggests how radio should be sent to the player (good 2, with faults 1, no sound 0):

| Bayern 1 | suggestion |
|---|---|
| `pass` good | `pass`: no rewrap needed |
| `pass` not good, `adts` or `adts2` good | that one; if both, the higher sum with the second radio channel, `adts` on a tie |
| none good | none. With faults: see `svcLast.latm`. No sound: compare with `wedotv`; sound there means the rewrap is wrong, none there that AVPlay does not play AAC in a transport stream |

**`summary.buffer`** suggests the buffer from QVC HD:

| 1 s | 2 s | suggestion |
|---|---|---|
| no drop-outs | – | 1000 ms |
| drop-outs | fewer, or rated better | 2000 ms |
| drop-outs | the same or more | 1000 ms: the buffer does not cure them |
| no answer | – | none; use the measured figures |

Check the rating against `buffer.measured1s` and `measured2s`. The app's defaults are `adts` and 1 s.

## Round B: radio to TV, buffer, tables, processor load

| part | what |
|---|---|
| a | Bayern 1 to Das Erste HD: (i) once the radio has played 3 s, (ii) 4.5 s after the radio's tune, whatever it does; each with `retryPrepare` 0 and 1, three times: 12 changes |
| b | QVC HD with a buffer of 1000, 1500 and 2000 ms, 120 s each |
| c | the service's `psi` variants `box`, `pat`, `patpmt` on Lilo.TV and Bayern 1, 30 s each |
| d | processor load: Das Erste HD and ProSieben 3 min each, Bayern 1 2 min |

Failed tunes in part a can add up to 5 minutes; the run ends after 32 minutes at the latest.
`node summary-u.js results/round-b.json` prints a table per part, `--part a` (b, c, d) one in full.

- **a** (`parts.a.summary`): (ii) fails with `retryPrepare` 0 and plays with 1, (i) plays: a prepare
  cut off on the radio is the cause, and the retry covers it. (ii) fails with 1 as well: one retry is
  not enough, see `retryLog`. (i) fails too: another cause. Nothing fails: `radioStillPreparing` says
  whether (ii) cut a prepare at all.
- **b**: fewer holds with 2000 than with 1000 at the same pauses: the buffer helps.
  `buffer.appliedMs` and `buffer.fallback` say what AVPlay took (Samsung documents whole seconds);
  `timing[].timing.skewMs` is the lead of video over audio.
- **c**: does `pat` or `patpmt` prepare faster than `box`, list other tracks, or bring holds or errors.
- **d**: the TV's load, the system's, the service's (% of one core, µs per RTP packet) and the app
  process's by thread (`appThreads.top`). `appThreads.error`: the TV does not let the probe read it.

## Tune gap: channel changes 2 s apart

2 s is the smallest gap the app offers ([fritzbox.md §5](../../docs/fritzbox.md) has why nothing
shorter goes to a box).

1. Series 1: 10 changes, each once the previous channel plays or failed.
2. 20 s of rest.
3. Series 2: 10 changes, each 2 s after the previous tune request, whatever AVPlay does: most tunes
   are cut off while it prepares.

The page reads the service's log every 250 ms and sends a change only when 2 s have passed since the
newest SETUP and every RTSP request has its answer. The run ends after 10 minutes at the latest.

`node summary-u.js results/gap.json` prints a line per change with its RTSP requests; `--part s1` or
`s2` a series in full.

- `summary.setupGapsBelow2s` must be 0, `summary.setupGapMinMs` at least 2000.
- Did every channel of series 1 play, and the last one of series 2?
- The round trips of SETUP, PLAY and TEARDOWN must not grow from series 1 to series 2: a box that
  cannot keep up shows it there first. All answered and no growth: 2 s is safe for this box.

## Round C: lifecycle, keep-alive, long run

| part | what | about |
|---|---|---|
| h | the page hides itself while Das Erste HD plays; the probe brings it back after 8 s | 1 min |
| s | the relay service is told to end (`POST /quit`); the engine notices, starts it again and tunes again | 1 min |
| k | ProSieben for 10 min on one session: the keep-alive | 10½ min |
| b | Das Erste HD for 30 min, then 5 min with the service's text option `drop` (no teletext and subtitles) | 36 min |

The engine runs with the app's defaults; the TV's screensaver is held off. The run ends after 65
minutes at the latest. `node summary-u.js results/round-c.json` prints a block per part, `--part h`
(s, k, b) one in full.

- **h**: `teardownAfterHiddenMs` is the time the tuner stays taken after the page is hidden (target
  500 ms); `hiddenAfterMs` is the platform's share, `stopArrivedAfterHiddenMs` the stop's way to the
  service. `setupAfterVisibleMs`, `result` and `zapMs`: the return.
- **s**: expected: `result` `playing`, `errors` empty, `engineTune.restarts` 1, `newService` true,
  `after.staleSessions` empty (the old service had ended its session). `playingAfterQuitMs` is what a
  viewer would wait; `engineService.timeline` the engine's steps.
- **k**: expected: one id in `summary.sessionIds`, `options` about `expectedOptions` and all answered
  200, `otherRequests` empty.
- **b**: `long`: load and memory over the first 25 min; memory that rises steadily is a leak to look
  at. `compare.pass` against `compare.drop`: what teletext and subtitles cost; a difference below the
  spread of the samples is none.

### Checklist when part h was skipped

`checklist: true` in part h: the page cannot hide itself or nothing brings it back. Then a person
checks, with the normal app:

1. Let a channel play 10 s, press **Home**: sound and picture end at once.
2. Open Fritizen again within 30 s: the channel plays again by itself, and the technical page's
   "Dienst" row shows the same service start as before.
3. Hold **Back** (Fritizen ends) and open it after 10 s: the last channel plays, no message about busy
   receivers. Repeat with four quick starts in a row.

## 100 channel changes

One channel per multiplex, TV and radio, in turn. A change is sent once the previous channel plays or
failed and at least 4.5 s after the previous SETUP. A channel the box sends scrambled is replaced by
the next of its multiplex (`parts.z.replaced`). The run ends after 25 minutes at the latest.

`node summary-u.js results/zap.json` prints a table per channel kind, every error, the memory at start
and end, and a line per change; `--part z` everything.

- `summary.setupGapsBelowGap` must be 0, `setupGapMinMs` at least 4500.
- `zapMs` or round trips that grow over the run, or errors that come only late, point to something
  that builds up in the box, AVPlay or the service. So does memory tens of MB higher at the end.
- `UNSUPPORTED_FORMAT` right after a radio channel is the case of round B part a (`summary.retried`).
  `NO_DATA` or `BOX_UNREACHABLE` with "within 16 s" is a tune that never finished. `NO_DATA` with "no
  PMT with the requested PIDs" on an entry "Service NNNNN" is a placeholder in the box's list
  ([known-issues.md](../../docs/known-issues.md)).

## Start filling

The setting "Schneller umschalten (experimentell)": the service puts 2 MiB of zero bytes into the video
stream ahead of the first picture (`fill: "es2"` of [POST /tune](../../docs/service-interface.md#post-tune)),
and AVPlay is prepared sooner. The box notices nothing of it. A first run compared six fillings and
kept this one ([measurements.md §3.10](../../docs/measurements.md#310-bytes-without-content-ahead-of-the-first-picture));
it brought more short holds. A second run showed that the longer ones come in the first 3 s, and on Sat.1
they were heard. This run asks whether they go away when `play()` waits after AVPlay is prepared, so
that more of the programme has come in, and what is left of the gain.

| variant | filling | `play()` after prepared |
|---|---|---|
| `off` | none | at once |
| `es2` | 2 MiB | at once (the setting as it is) |
| `es2+500` | 2 MiB | after 500 ms |
| `es2+1000` | 2 MiB | after 1000 ms |

Four rounds. In each, every channel is tuned once per variant, taking turns, and plays for 20 s. The run
ends after 32 minutes at the latest. Leave the sound on, and note what you hear after a change.

`node summary-u.js results/fill.json` prints the median (min-max) of `prepareMs` and `zapMs` per
channel and variant; `against off` is the distance of the median `zapMs` to that of `off`, `20 ms+ (tunes)`
the holds of 20 ms (a field of 50 Hz video) or longer with their time and the number of tunes that had
one, `per 5 s` the number of holds in the first 5 s of playing, the second, the third and the rest. Tunes AVPlay ran
only on a retry are left out and counted under `retried`. `--part r1` prints round 1. Every tune in
the report has its holds as `holdsAt`, `[ms after the clock ran, length in ms]`: all up to 40, of
more the first 20 and the last 20.

Decided before the run, by `20 ms+` and `against off`, for the shorter wait that passes:

| a variant with a wait | means |
|---|---|
| no more tunes with a hold of 20 ms or longer than `off`, and still 0.5 s or more faster on Lilo.TV and Sat.1 | the setting gets this wait and can become the default |
| holds stay, or the gain is gone | the filling and its setting go |

Look at the lengths in `holdsAt` as well: the number counts a hold of 1 ms like one of 250 ms, and in
the run of 2026-12-29 it stayed high on Lilo.TV with holds far shorter than a picture.

`NOT FILLED AS ASKED` lists tunes the service did not fill (video whose keyframe was not found):
leave them out.
