# Q1 run sheet: the app's measurement package

<!-- Source: dev/q1/RUN.md. tools/tv-q1.sh copies it to the output folder with the build filled in. -->

Built by `tools/tv-q1.sh` from commit `@COMMIT@` at `@BUILT@` (UTC) into `@OUT@`. The build fills in
the words between `@`: read the copy in the output folder.

The package is the app (interface, real engine, relay service) plus a driver that presses keys,
watches the app and reports to the PC, unattended. By default it measures the app against its
seven targets ([measurements.md](../../docs/measurements.md)) in about 4 h 20 min; other parts
run when they are named at build time.

**Before a run:** whoever uses the TV is told what it does, how long it takes and what it does to
the box, and agrees, each time ([development.md §6](../../docs/development.md)). The box rules
hold ([fritzbox.md](../../docs/fritzbox.md#the-rules-a-client-must-keep)). If the box stops
answering, or internet or phone in the house fail, stop the run at once: OK or Back on the remote.

## The package

| file | what |
|---|---|
| `fritizen-q1.wgt` | the app plus the driver (`dev/q1/q1.js`, `dev/q1/calc.js`, `dev/e3/common.js`). It has the app's id `Fritizen01.Fritizen` and **replaces** the installed app. Its service entry is the service probe (`dev/e3/service-probe.js`, on `127.0.0.1:8799`), which loads the relay service unchanged |
| `recv.py` | the report receiver (copy of `tools/recv-run.py`); it also starts the app again when the page asks for it |
| `summary.js`, `calc.js` | print a report as tables (Node) |
| `BUILD.txt` | commit, build time, settings of the build, SHA-256 |

What it needs: `TV_IP`, `A2S_CLI` and `REPORT_BASE` in `tools/local.env`
([development.md §1](../../docs/development.md)), and a PC that stays on for the whole run. Reports go
to `@REPORT@`; port 8765 serves one receiver at a time. The app looks for the box at 192.168.178.1
and, when no list comes from there, searches the home network.

The driver picks its channels from the box's list, one per multiplex: well-known names first
(Das Erste HD, ProSieben, QVC HD …), then any others. The **home channel** is the first of them:
Das Erste HD where the list has it.

## Commands

```sh
tools/tv-q1.sh                       # with the variables of the run in front, see "The runs"
cd @OUT@
mkdir -p results
set -a; . @ROOT@/tools/local.env; set +a
python3 -I recv.py results q1 --limit 19800 --stamp --relaunch-delay 6 --relaunch-wait 60 --max-relaunch 12 \
  --relaunch-cmd "@ROOT@/tools/tv.sh launch Fritizen01.Fritizen" &          # before the app starts
flock /tmp/fritizen-tv.lock timeout 120 "$A2S_CLI" install fritizen-q1.wgt --tv "$TV_IP" --own-id --plain
"$A2S_CLI" installed --tv "$TV_IP"
@ROOT@/tools/tv.sh launch Fritizen01.Fritizen
wait                                 # the receiver ends 1 s after the report
node summary.js results/q1.json
```

- The receiver's first two arguments name the output: `results/q1.json` (the report),
  `q1.progress.jsonl` (everything on the way) and `q1.launches.jsonl` (each relaunch). The
  reports of the project's own runs are attached to the release.
- `--limit` (seconds): the receiver gives up then, with exit status 3. 19800 covers every run of the
  table but the overnight one (41400). The driver ends a run by itself after the minutes of its long
  stretches plus 75; stay above that.
- An install that hangs: [development.md §7](../../docs/development.md).
- On the PC, without TV and box: `node dev/q1/desktop.js` (`--run <names>`; the head of the file
  lists them).

**Afterwards:** install the app again (`@ROOT@/build/fritizen.wgt`, built by the same call) with the
same command, and empty the TV's staging folder (`"$A2S_CLI" leftovers --tv "$TV_IP" --clear`).

## The runs

The numbers of tunes are for a stream that plays throughout.

| run | build variables | about | tunes | seen on the TV |
|---|---|---|---|---|
| default | none | 4 h 20 min | about 85 in the first 25 min, then one every 10 min | the app restarts several times, shows infobar, list and guide, hides 5 times and changes channels; then 4 hours with a change and a short use of the interface every 10 min |
| long run alone | `Q1_PARTS=soak Q1_STARTS=none` | 4 h 5 min | one every 10 min | the last 4 hours of the default run |
| one channel | `Q1_PARTS=soak,after Q1_STARTS=none Q1_SOAK_STILL=1 Q1_SAMPLE_S=20` | 4 h 10 min | 4 to 6 | a restart, 4 hours of the home channel, two restarts |
| memory | `Q1_PARTS=idle,soak,rest,churn,after Q1_STARTS=none Q1_SOAK_STILL=1 Q1_SOAK_MIN=60 Q1_SAMPLE_S=20 Q1_PROC_S=60` | 3 h 15 min | about 20 | 40 min **black without sound** (intended), a restart, 1 hour of the home channel, 40 min black, 45 min of changes between two channels, two restarts |
| memory, overnight | the same with `Q1_SOAK_MIN=480 Q1_PROC_S=300` | 10 h 15 min | about 20 | the same with 8 hours of the home channel |
| named channels | `Q1_PARTS=stations Q1_STARTS=none Q1_STATIONS="WDR 2,BAYERN 3"` | 40 s a channel | one a channel, and two | the channels one after the other, with sound |
| logos | `Q1_PARTS=logos Q1_STARTS=none` (`Q1_LOGO_PASSES=0`: only count them) | 5 min (2 min) | 1 | the channel list scrolls by itself |
| programme data | `Q1_PARTS=programmes,kept Q1_STARTS=cold` | 5 min | about 25 | the guide, "Programmdaten laden" (**the picture pauses 3 to 4 minutes**), restarts |
| search for the box | `Q1_PARTS=find Q1_STARTS=none` | 30 s | 1 | the channel goes on |
| teletext | `Q1_PARTS=teletext Q1_STARTS=none` | 16 min | 3 or 4 | the home channel; teletext opens and closes four times, subtitles for 2 min, a short change to another channel |

- A line at the top of the screen says "Fritizen-Messung läuft …". Sound is on; the volume keys do
  not disturb.
- **OK or Back ends the run at once:** the tuner is released, the report goes out. The last screen
  closes with them, or by itself after two minutes.
- Many Samsung TVs switch themselves off after 4 hours without a key press ("Autom.
  Ausschalten"): check the setting, or press a volume key half-way through a long run.

### Build variables

| variable | default | what |
|---|---|---|
| `Q1_PARTS` | `keys,list,home,zap,soak` | the parts to run; the order is fixed (table below) |
| `Q1_STARTS` | `cold,cold,warm,warm,warm` | restarts after the first start; `none` |
| `Q1_SOAK_MIN` | 240 (1–480) | minutes of `soak` |
| `Q1_SOAK_STILL` | 0 | 1: `soak` stays on the home channel, no change, no key |
| `Q1_SAMPLE_S` | 60 (5–600) | seconds between two memory samples |
| `Q1_PROC_S` | 300 (10–3600) | seconds between two snapshots of all processes |
| `Q1_IDLE_MIN` | 40 (1–480) | minutes of `idle` and of `rest`, each |
| `Q1_CHURN_MIN`, `Q1_CHURN_S` | 45 (5–480), 200 (30–280) | minutes of `churn`, seconds between two changes |
| `Q1_TTX_MIN` | 3 (1–60) | minutes `teletext` leaves teletext open |
| `Q1_STATIONS`, `Q1_STATION_S` | –, 30 (5–600) | names for `stations` (60 at most), seconds on each |
| `Q1_LOGO_PASSES` | 1 | 0: `logos` only counts the logos |
| `Q1_RETRY_S` | 20 (0 or 20–300) | the driver's first wait before it chooses a lost channel again; 0: never |
| `Q1_OUT`, `Q1_REPORT` | `build/tv/q1`, `REPORT_BASE` | output folder, receiver address |

## The parts

In the order they run. Those marked * run only when named.

| part | what it does | about |
|---|---|---|
| starts | every page load is timed: scripts, boot, channel list, tune, running picture. The first start follows the install; then `cold` (the relay service is ended too) and `warm` starts. The page ends the app, the receiver launches it 6 s later. When the service probe does not answer at the first start, one more cold start is added | 3 min |
| `stations` * | tunes the named channels one after the other and records whether each plays; then the home channel. Names are compared in full, without regard to case | 40 s each |
| `keys` | ► shows the infobar, 30 times; a held CH key steps 25 channels up and 25 down without tuning, the release tunes once | 2 min |
| `list` | the channel list: 50 steps down, 10 wraps between last and first; the guide: 30 steps down | 1.5 min |
| `logos` * | waits up to 4 min for the logos, then scrolls the channel list in five variants | 5 min |
| `programmes` * | the guide; the load while the tables of a multiplex are read and without reading; "Programmdaten laden" by the remote's keys; the reading once more on a third multiplex; the guide again | 4.5 min |
| `kept` * | a cold start with the programme data kept on the TV | 0.5 min |
| `find` * | asks the relay service for boxes in the home network (`POST /find`, [service-interface.md](../../docs/service-interface.md#post-find)); then sets the address 192.168.178.254, where no device is expected, and records how the app finds the box. The address is put back | 0.5 min |
| `teletext` * | the home channel in stretches with teletext closed, opened, left open, with subtitles, and read without its screen | 16 min |
| `home` | the page hides itself, 5 times; the probe brings it back after 8 s | 2.5 min |
| `zap` | 30 changes across multiplexes (two of them to a radio channel), 10 inside each of up to three multiplexes, 20 presses of CH up; the app's memory before, after and over 5 min of rest | 13 min |
| `idle` * | the app stays on the screen with the stream stopped, as when it is hidden: black, nothing plays | 40 min |
| `soak` | after a warm restart: a channel change every 10 min (five TV channels and a radio channel in turn), a short use of infobar, list and guide every 10 min, a memory sample every minute | 4 h |
| `rest` * | as `idle`, right after `soak` in the same app process | 40 min |
| `churn` * | a change every 200 s between two channels, a sample every 10 s. The changes are timed so that some are followed by a copy of the programme data and some are not | 45 min |
| `after` * | the app ends and starts again, first with the relay service left running, then with it ended; 3 min of samples after each | 8 min |

### Rules the driver keeps

- **The box.** Its own changes come no earlier than 4.5 s after the previous tune request,
  whoever sent that; a change is TEARDOWN + SETUP + PLAY, never a PLAY on an open session.
- **Stop rule.** An RTSP request without an answer for 3 s, or a `BOX_UNREACHABLE` the box caused,
  ends the run: one stop, nothing sent for 60 s, one status check, the report (`finishReason`
  `box`). A Wi-Fi that is gone altogether looks the same.
- **Stored values.** The app runs with its default settings and keeps them under the prefix
  `q1.`; the viewer's settings, favourites and last channel are neither read nor written. Loaded
  logos and programme data are the app's own and stay.
- **Hidden** (Home, another app): the stream stops. Shown again within 30 minutes the run goes on:
  `soak` and `after` where they were, any other part from its beginning.
- **Once.** A package measures once. After the run, or a break of more than 30 minutes, it behaves
  as the normal app; build again for another run.

### When the stream is lost

`soak`, `churn` and `after` need a playing channel; the driver looks about once a second.

- **The app tunes again by itself** where its message offers "Neu versuchen": 10, 20 and 40 s after
  the message, then every 60 s ([ui-store.md](../../docs/ui-store.md#behaviour-notes)). The driver only
  watches and leaves out the use of the interface.
- **The driver chooses the channel again** where the app does not: after 20 s (`Q1_RETRY_S`), then
  after twice the wait each time, 5 minutes at most. No retry goes out when a planned change is due
  within 30 s.
- A stream that stays away adds at most about 60 tunes an hour; one that keeps returning, up to one
  in 23 s.
- The stop rule stands. In `idle`, `rest` and the rest of `zap` a message is only reported.

## Receiver output

The driver's lines are German.

| line | meaning |
|---|---|
| `Q1 gestartet`, `Q1 geht weiter (Start 2, cold)` | a page load |
| `Start 1 (install): Bild nach … ms` | that start's time |
| `Neustart (cold): …`, `relaunch (cold): exit 0 …` | the page ended the app; the PC launched it |
| `Sender: …` | the channels that were picked |
| `Teil zap (…) beginnt`, `Teil zap fertig` | a part; `(übersprungen: …)` gives the reason it was skipped |
| `soak 5 min: App … MB, …` | every 5 minutes of a long stretch |
| `soak: kein Bild, Meldung NO_DATA …` | the stream was lost (at the latest 25 s after it stopped) |
| `soak: Bild von selbst wieder da nach …`, `soak: neuer Versuch nach 20 s …` | the app brought it back; the driver chose the channel again |
| `… das Bild steht …` | the player waited for data for most of 20 s although the channel counts as playing |
| `stations 1/3, …: läuft nach … ms` / `läuft nicht (…)` | a named channel |
| `Der Zwischenstand lässt sich nicht speichern …` | the run goes on, but ends at the next planned restart (`failure`) |
| `Fertig (all parts), Bericht 200` | the end; the report arrived |

## When something goes wrong

- **The app does not come back after a relaunch:** the receiver tries once more after 60 s. Then
  launch by hand (`@ROOT@/tools/tv.sh launch Fritizen01.Fritizen`): within 30 minutes of the page's last
  sign the run goes on.
- **The box stops answering** (`Fertig (box)`): nothing towards box or TV for 5 minutes; Back on the
  remote if the page did not end; check internet and phone; read `box` in the report; no further
  run that day.
- **The run was cut** (TV switched off): `node summary.js --progress results/q1.progress.jsonl`
  prints what arrived.

## Reading the report

`results/q1.json` has the kind `fritizen-q1`.

| command | prints |
|---|---|
| `node summary.js results/q1.json` | the target table and the figures of every part |
| `… --part <part>` | a part's record in full (`starts` too) |
| `… --csv soak` (or `idle`, `rest`, `churn`) | the memory samples as CSV |
| `… --fill results/q1.progress.jsonl` | the same with the samples and snapshots that did not fit into the report (`dropped`, `droppedRows`) |

**Was there a stream?** Under `soak` and `churn` the summary says `the stream: playing in each of
the N samples` or `NO PLAYING STREAM for …`. A line `WARNING: no stream played for …` stands next to
figures that cover such a time; they are computed from all samples all the same.

### Top level

| field | what |
|---|---|
| `finishReason` | `all parts`, `user`, `box`, `limit`, `failure`; `stale`: opened again after more than 30 minutes |
| `targets[]` | seven rows `{ id, measure, target, value, verdict, note }`; `verdict` is `met`, `missed` or `not measured` |
| `starts[]`, `parts` | below |
| `channels`, `settings` | the channels used, the app's settings during the run |
| `interrupted[]`, `realKeys[]`, `errors[]` | breaks, keys of the real remote, page errors |
| `rtsp` | the service's log of the last page load: requests per method, the shortest gap between two SETUPs |
| `engine` | options, service and history of the last page |
| `readable`, `readings`, `state` | what the TV let the service read of `/proc` and `/sys`, what the readings took, the size of the saved state |

### Starts

Times in ms since the page's navigation start; the TV's own time to start the web runtime is not in
them. `kind`: `install`, `cold` (the relay service was not running), `warm` (it was), `unplanned`.
`asked` is what the driver had arranged.

| field | what |
|---|---|
| `playingMs` | the running picture: **the start figure** |
| `driverMs` | what the driver's own scripts add |
| `scriptsEndMs`, `boot`, `channelsMs`, `tuneMs` | scripts loaded, app started, channel list, tune request |
| `zapMs` | the engine's own time of that tune |
| `service.startedBeforeNavMs` | negative: the service started that long after the navigation start |
| `probe` | whether the service probe answered; without it there are no memory figures |

### Keys and lists (`parts.keys.series`, `parts.list.series`)

Series: `osdShow` (target "infobar"), `osdNext`, `browse` (the held key), `listDown` (target
"list"), `listWrap`, `guideDown`. Per step, in ms after the key event:

| field | what |
|---|---|
| `h` | the key handler returned |
| `f1`, `ft` | the first animation frame after it, that frame's time stamp |
| `r1` | the main thread was free again after that frame's work |
| `f2` | the following frame: the change is on the screen by then |
| `all` | the figures of the series, with `work` = `r1 − max(ft, h)` |
| `over16`, `effective`, `longTasks` | steps with more than 16 ms of work, steps that changed what they should, browser tasks over 50 ms |

### Hide and return (`parts.home.cycles[]`)

`teardownAfterHiddenMs` is the target: from the page's hidden event to the TEARDOWN in the
service's log. `hiddenAfterMs`: from `hide()` to that event; `stopArrivedAfterHiddenMs`: the stop at
the service; `teardownRttMs`; `setupAfterVisibleMs`, `playingAfterVisibleMs`, `zapMs`: the return.

### Channel changes (`parts.zap`)

| field | what |
|---|---|
| `changes[].cat` | `other` (another multiplex), `same`, `radio`, `fromRadio`, `first` (nothing played before) |
| `changes[].by` | `zapTo` (as number entry, list and guide do) or `chUp` (the CH key) |
| `zapMs`, `uiMs` | the engine's time (**the targets**), the page's time from request to playing |
| `prepareMs`, `retries`, `retryLog` | AVPlay's prepare, players opened again |
| `summary.cats` | the figures per `cat`; `zapMsWithoutRetries` leaves out changes that needed a second attempt |
| `memory`, `rest[]` | before, after, rested; `[ms, app MB, service heap MB, TV free MB, JS heap MB]` every 30 s |

### Memory stretches (`parts.soak`, `idle`, `rest`, `churn`, `after.stages[]`)

`columns` names the columns of `samples[]`. MB are 10^6 bytes; an empty value could not be read.

| column | what |
|---|---|
| `tMs` | time in the stretch |
| `appRssMB`, `appCpuPct`, `appPid` | the app process |
| `svcHeapMB`, `svcProcRssMB`, `svcMaxRssMB` | the relay service's heap; the process the services share, now and at most |
| `tvFreeMB`, `tvLoadPct` | the TV |
| `jsHeapMB`, `domNodes` | the page |
| `kbps`, `rtpLoss`, `holds`, `holdMs`, `pauses100`, `phase` | the stream since the last change |
| `procSumMB`, `procCount` | all processes; shared memory counts once for each |
| `memFreeMB`, `memAvailMB`, `cacheMB`, `shmemMB`, `anonMB`, `anonPagesMB`, `slabMB`, `kernelMB` | the kernel's figures (`cacheMB` and `anonMB` include the shared memory) |
| `swapUsedMB`, `zramMB` | swap before compression, what the compressed swap takes |

| field | what |
|---|---|
| `summary` | per figure `{ first, last, growthPct, min, max, perHour }`: the median of the first 30 min after a warm-up of 5 against the last 30. The target "continuous use" is `growthPct` of `appRssMB`; it is not judged with `Q1_SOAK_STILL=1` |
| `changes[]`, `uses[]` | `[tMs, channel, result, zapMs, cat, retries, error]`; `[tMs, steps, f2 max, work max, over 16 ms, effective]` |
| `keeps[]` | copies of the programme data: `[tMs seen, tMs made, bytes, multiplexes, ms to make, ms to write, count]` |
| `segments[]`, `processes[]` | more than one entry: the run was cut and went on; the app process changed |
| `snaps[]`, `ends[]`, `procs[]` (top level) | all processes at intervals; everything the kernel says at start and end; the processes' names and command lines. **A command line may hold an address or a device's name: look before you pass a report on** |
| `messages`, `events[]`, `errors[]` | messages of the app, what happened, the engine's errors with what it knew |
| `away[]`, `noStreamMs`, `retries[]` | times without a playing channel `[from, to, code, how]` (`how`: `self`, `retry`, `change`), their sum, the driver's retries |
| `startedWithout` | the channel did not play when the part began |

How the stretches are compared:

- **Which memory goes:** "where the TV's memory goes" in the summary sets `idle`, `soak`, `rest` and
  `churn` side by side, by kind of memory and by process. What falls in `soak` and not in `idle` and
  `rest` goes with the stream.
- **A copy of the programme data:** `parts.churn.churn` sets the app process before a change against
  the time before the next one, for changes with and without a copy.
- **What the TV gets back when the app ends:** `parts.after.summary.tvFreeBackMB`, the free memory
  after the `warm` and the `cold` start minus that of the long run's first minutes. About 0: all.

### `stations`

`parts.stations.rows[]`: `asked`, `found` (channels of that name; the first is taken), `similar`
(names that contain it), `result` (`playing`, `error`, `timeout`, `not found`), `playingMs`, `error`,
`words` (what engine and player said), `end` (after the stay). "Playing" means the player's clock
runs; whether there is sound only a listener can say.

### `logos`

Five variants: `off` and `offAgain` (the setting "Senderlogos" off, at the beginning and at the
end), `plain` (the large picture), `pinned` (the same, kept in memory), `small` (a list tile's size,
kept in memory: the app as it is).

The source is the one that is set, with "Aus" the box maker's; the setting is put back at the end.
Per variant: 150 steps down and 150 up at a held key's pace, then as fast as frames come.
`parts.logos.logos` counts `known` channels with a candidate, `have` logos shown, and in `loader`
the loader's work. Logos not yet on the TV are loaded from the internet
([logos.md](../../docs/logos.md)).

### `programmes`, `kept`, `find`

The summary prints for `programmes` the processor load with and without reading, the course of
"Programmdaten laden" and how many channels have programme data
([programme-data.md](../../docs/programme-data.md)); for `kept` what each start read of the kept
data; for `find` the boxes that answered, and the times to the box and to its list.

### `teletext`

`parts.teletext.stretches[]`, by name: `closed` (five times between the others), `first opening`,
`opened again` (twice), `left open`, `subtitles`, `reading only` (decoded, no screen). Each has RTP
loss, continuity errors, pauses, the player's holds, the loads and the page's long tasks.

| holds or loss in | points at |
|---|---|
| loss while teletext is read | the way from the box, or the service |
| `first opening` and `reading only`, no loss | reading or decoding |
| `first opening` or `opened again` only | drawing the screen |
| `closed` as well | not teletext |
