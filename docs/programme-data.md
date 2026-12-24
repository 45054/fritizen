# Programme data

Where the programme data of the guide, the channel list and the infobar comes from, how long
it is read, what is kept across starts, and how "Programmdaten laden" reads it for every
channel. The messages are in [engine-interface.md](engine-interface.md), the box's side in
[fritzbox.md](fritzbox.md#7-tables-and-programme-data).

## 1. What there is to read

The box passes on the programme tables (EIT) of the multiplex it is tuned to, and only of
that one: no multiplex carries tables about another ([fritzbox.md §7](fritzbox.md#7-tables-and-programme-data)).
A device gets one stream at a time ([fritzbox.md §3](fritzbox.md#3-one-stream-per-client-address-four-tuners)).
So the programmes of a channel can only be read while its multiplex is tuned, and reading
another multiplex takes the picture away.

The box's four tuners do not help: it gives one stream per client address, and a second session
from the same address takes the stream from the first. Hence the two ways the app has: it keeps
what every watched multiplex brought ([section 4](#4-what-is-kept-across-starts)), and it reads
all multiplexes in turn on request, with the picture paused
([section 5](#5-programmdaten-laden-every-multiplex-in-turn)).

What a multiplex sends, from five recordings of the test cable network (20 s each; not in
the repository), counted per section when it was first seen:

| multiplex of | services | EIT bit rate | now/next complete after | programmes of the next 36 h | their last section after | longest gap between two new sections |
|---|---|---|---|---|---|---|
| Das Erste HD | 5 | 0.9 Mbit/s | 4 s | 266 | 10.6 s | 0.5 s |
| ProSieben | 8 | 0.6 Mbit/s | 2 s | 462 | 9.8 s | 4.1 s |
| QVC HD | 6 | 0.3 Mbit/s | 2 s | 198 | 7.8 s | 9.2 s |
| Lilo.TV | 10 | 0.4 Mbit/s | 2 s | 496 | 9.1 s | 4.5 s |
| Bayern 1 (radio) | 46 | 2.7 Mbit/s | 2 s | 1146 | 10.0 s | 0.2 s |

- The tables of the next days repeat about every 10 s, as the DVB guidelines ask for the
  first days; now/next comes within 2 to 4 s.
- Per service the next 36 hours hold 1 to 100 programmes, for half of the services up to
  about 50.
- New sections do not come evenly: gaps of 4 to 9 s occur. "Nothing new for a while" is
  therefore no sign that everything has come.
- Not measured: other times of day, the other 14 multiplexes, other cable networks.

## 2. How long a multiplex is read: 11 seconds

After every tune, and for every multiplex of "Programmdaten laden", the channel worker
(`js/engine.worker.js`) reads the tables stream (`/tables.ts` of the relay service, PIDs 0,
16, 17, 18, 20) for **11 s** (`tablesReadMs`), one repeat of the tables and a second on top.
With the recordings, 11 s brought every programme that 20 s brought; 8 s brought 77 % of
them, 4 s 45 %.

channel_core's own scan rule (now/next of every channel of the multiplex, at most 8 s) does
not end the reading: it is met after 2 to 4 s as a rule, enough for now/next, and ending
there cuts the later programmes off. The rule is still reported (`complete` in the worker's
`tables` message).

The cost is small: parsing the five recordings took 44 ms of processor time on the PC, all of
them together. On the TV the reading showed no effect on the picture and no long task of
the page (section 7).

## 3. What is kept in memory: 36 hours

channel_core keeps, per service, the programmes that end after now and start within
**36 hours**, at most **128** (`HORIZON`, `MAX_EVENTS` in `channel_core/src/store.rs`):
what was read on one day still serves the next. The interface gets at most
8 programmes per channel (`epg` message, the guide's eight rows): the large store makes the
data last, it does not make the guide longer.

Limits against input that is not a broadcast ([security.md](security.md)): a title of 250
and a description of 4000 characters, 2000 services, and 12 MiB of programme text in all
(the test cable network has 2 to 3 MB); beyond that no new programmes are taken
until old ones have ended. Kept data that comes back from storage is held to the same rules:
times between 2000 and 2100, a start before the end, sorted, no overlap.

A channel's status is `full` when it has programmes from the schedule tables, `pf` with
now/next only, `none` without any. A multiplex counts as read when its tables came and named
its services; it is due when it was never read, when a channel of it was not looked up in a
reading, when a channel of it has no running programme, or when its data is older than 45
minutes; for the last two never within 5 minutes of the last reading.

**Which service a channel is** is looked up in every reading of its multiplex, for the channels
of the list of that time, and so is that an entry is none. Of the last reading of each multiplex
the services are kept (ids, PMT PIDs, names). When a list has channels that were in none of the
readings (the radio stations shown, HD and SD apart, the box scanned anew), they are matched with
these at once, if the service has the channel's name; the others count as not looked up.

A list that is loaded while a multiplex is read does not end the reading, unless the multiplex is
not in the new list.

## 4. What is kept across starts

The worker hands the store out as a snapshot (`keep` message: channel_core's `cc_export`,
UTF-8 JSON) after a reading that brought something, at most every 5 minutes
(`keepEveryMs`), when a "Programmdaten laden" ends, and when the app is hidden (the TV may be
switched off next). The engine writes it to IndexedDB
(`js/engine/keep.js`: database `fritizen-epg`, one record). At the next start it is read
before the first channel list is built (`import`), so the channels have their programmes
with the list: now/next and the guide are there at once, for every channel whose multiplex
was read in the last 36 hours, without any tune.

- Programmes that have ended are dropped when the snapshot is read. A snapshot older than 36
  hours is empty in effect; nothing needs to be deleted.
- The snapshot also holds when each multiplex was last read, so "Programmdaten laden" after
  a start reads only what is due.
- The start waits 1.5 s (`keepLoadMs`) for the database. A snapshot that comes later is taken in
  when it comes, next to what was read by then, and the channels get their programmes at that
  moment; the channel list keeps the order it was loaded with. A record that is no snapshot is
  refused (`BAD_SNAPSHOT`), and the app reads from the stream. Nothing of this is shown to the
  user; the engine's log has it.
- The stored snapshot is replaced only by one that holds it too (`imported` in the `keep`
  message), or when there is none that can be used. Until that is known a new snapshot waits in
  the page. When the database never answers, nothing is stored in that run; when it reports a
  failure, it is asked once more before the first snapshot is stored.
- Size: with all 19 multiplexes of the test box read, 2.6 MB on the TV, written in 0.2 s and
  read back in 0.6 s (section 7); about 0.45 kB per programme.
- With each programme its marks are kept (subtitles, audio description, 5.1, age, genre), and with
  the store the operator's channel numbers with the id of their network, and the services of each
  multiplex.
- Marks, numbers and services may be missing in a snapshot: it is read as it is, and they come
  with the next reading of each multiplex.
- The data never leaves the TV. Uninstalling the app removes it.

## 5. "Programmdaten laden": every multiplex in turn

The menu entry sends `sweep { action: 'start' }`. The engine (`js/engine.js`, "sweep"):

1. asks channel_core for the next multiplex that is due (`nextScan`): the ones never read
   first, then the ones whose data is old, in list order. Nothing due: one message, the
   picture stays ("Programmdaten sind aktuell").
2. takes the stream: `state paused`, the player closes, and per multiplex a tables-only tune
   (`POST /tune` with `mode: 'tables'`; the service does TEARDOWN + SETUP + PLAY as for a
   channel, with only the table PIDs) and 11 s of reading. Never sooner than the tune gap
   after the tune before; within a sweep the tunes are 11 s apart anyway.
3. after the last one sends the final progress message, has the snapshot written and tunes
   the channel that played.

- **Time:** about 11 s per multiplex: the tune is answered within 0.3 s and the reading takes
  11 s. The test box has 19 multiplexes: three to four minutes for all of them (section 7);
  after that only what is due.
- **A multiplex that fails** (no tables in the reading time, a tune the service refuses) is
  passed over and is due again next time. After three failures in a row, and at once when
  the service is gone or the box says it has no free receiver or is not reachable, the sweep
  ends early: the last progress message then has `index < total` ("Programmdaten nur zum
  Teil geladen"), and the channel's own tune says what is wrong.
- **Ended from outside:** a channel change, `stop`, `sweep stop` (Back in the interface) and
  hiding the app end it at once, without a last message; what was read stays and is written.
  After `sweep stop` the channel plays again; after hiding, the channel comes back with the
  app.
- A box that gives no tables-only stream has no fallback; every multiplex tried on the test box
  delivers one ([fritzbox.md §7](fritzbox.md#7-tables-and-programme-data)).
- **Nothing is loaded by itself**: the TV would have to
  hold a receiver of the box while nobody asked for it. A channel that was neither watched
  nor loaded in the last 36 hours says "Keine Programmdaten".

In the interface ([ui-store.md](ui-store.md), [ui-dom.md](ui-dom.md)): the menu row
"Programmdaten laden" (the fourth, with the guide and the channel list); the paused screen
and a banner with the multiplex count and the time left ("Frequenz 3 von 19 · Noch etwa 4
Minuten · Zurück: abbrechen"); with the guide open its header shows the count and the rows
fill while one watches. Back on the paused screen ends the reading. The technical page's row
"Programmdaten" says how many channels of the list have data ("vollständig · 152 von 180
Sendern").

## 6. What is checked

| | where |
|---|---|
| the store's rules and limits | `cargo test` in `channel_core/` |
| the worker: 11 s reading, a reading by multiplex, `nextScan`, `keep` (at once, not within the interval, when asked), `import` before the list, a record that is no snapshot, a new list while a multiplex is read | `test/engine.worker.test.js` |
| the engine against the relay service on a fake box: a whole sweep (messages, the box's requests, the gap, every channel has data, the snapshot), nothing due, the four ways to end it from outside, a multiplex without data, no free receiver, the kept data after a new start, a database that never answers, kept data that comes late in every order with a reading and its storing | `test/engine.sweep.test.js` |
| the interface: the menu row, Back, the toasts, banner and paused screen, the reachability with the six base keys | `test/state.test.js`, `test/integration.store-mock.test.js`, `test/ui.u4a.test.js`, `test/reach.test.js` |
| the measurement for the TV on the PC: the parts `programmes` and `kept` of the measurement driver against the fake box (the flow, not the amounts) | `node dev/q1/desktop.js --run programmes` |
| on the TV: the reading of 11 s next to a playing channel, a load over all multiplexes (time, failures, memory), the database with a snapshot of 2.6 MB, the start with kept data | the same parts of the driver ([dev/q1/RUN.md](../dev/q1/RUN.md)), one run: section 7 |
| **not checked on the TV** | the load ended by Back, by a channel change and by hiding the app; a multiplex that fails; a snapshot that has grown old; the menu row and the banner seen by a viewer |

## 7. Measured on the TV

One unattended run of about five minutes (the parts `programmes` and `kept` of the measurement
driver, [dev/q1/RUN.md](../dev/q1/RUN.md)). The list had 207 entries on 19 multiplexes; no
programme data was kept at the start. One run: small differences say nothing.

**The load** ("Programmdaten laden", started with the keys a user has):

| | |
|---|---|
| multiplexes | 17 due, 17 read, none failed (the other two had been tuned by the run just before) |
| time | 190.5 s, 11.1 s per multiplex; the paused screen 2.0 s after OK; the channel played again 3.1 s after the last multiplex |
| the box | every tune answered, after 35–312 ms (median 52 ms) |
| tables per multiplex | 117 KiB to 3.4 MiB in the 11 s (median 649 KiB) |
| channels with programmes | before 5 of 207, after 153; 10 more with now/next only, 44 without any |
| the page | one long task (280 ms); the TV's load 14.6 % in the median, 25.5 % at most |
| memory of the app process | 165.6 MB before, 194.7 MB right after; 175.5 MB after a new start that read everything back |
| the TV's free memory | fell from 644 MB to 506 MB while the load ran (about 8 MB per multiplex) and was at 617 MB five seconds after its end; what holds it meanwhile was not looked for |

**What is kept:** the snapshot of the 19 multiplexes is 2.6 MB. Making it
took the worker 745 ms, writing it to IndexedDB 158 ms.

**A start with kept data** (three starts of the run, the relay service not running):

| start | kept | read and taken in | channels with programmes at once | channel list after | picture after |
|---|---|---|---|---|---|
| first (after the install) | nothing | 248 ms | 4 (read from the stream by then) | 2124 ms | 4850 ms (Das Erste HD) |
| second | 96 kB, one multiplex | 212 ms | 5 | 1808 ms | 3647 ms (Das Erste HD) |
| third, after the load | 2.6 MB, 19 multiplexes | 634 ms | 153 | 2327 ms | 5235 ms (QVC HD) |

So the guide and now/next of 153 channels are there with the list, without a tune. The full
snapshot costs the start about 0.4 s (the list waits for it); the later picture of the third
start is the other channel's own time (its change took 2971 ms against 1903 ms).

**Reading next to a playing channel** (a change to a channel of another multiplex, then the
11 s of reading against the 11 s after it):

| | app process, % of one core | the TV's load | relay service | long tasks of the page | holds of the picture |
|---|---|---|---|---|---|
| ProSieben, a multiplex not read before: reading / after | 99.3 / 39.5 | 29.6 % / 23.2 % | 16.0 % / 15.1 % | 0 / 0 | 10 / 8 |
| QVC HD, a multiplex read three minutes before: reading / after | 49.5 / 39.8 | 26.0 % / 26.1 % | 16.2 % / 16.6 % | 0 / 0 | 0 / 0 |

- No long task of the page in either case, and the reading does not show in the picture:
  ProSieben's holds went on at the same rate after the reading (its own,
  [known-issues.md](known-issues.md) issue 3), QVC HD had none.
- The first row is not the reading alone: its window holds the channel change (as the second
  row's does) and the logo loader, which still walked through the list
  ([logos.md](logos.md)). What a first reading costs by itself is not separated. With the
  player closed, as in the load, the whole TV stayed at 14.6 % while 17 new multiplexes were
  read.

**The guide with data for all channels:** 30 steps down, 300 ms apart, before the load (5
channels with programmes) and after it (153). The work in a step's frame rose from 16.7 ms
to 23.7 ms in the median (p95 29.0 and 29.3 ms), the following frame came after 22.0 and
26.8 ms. A row with programmes costs more than an empty one; it belongs to the lists' own
cost ([measurements.md §9.2](measurements.md#92-lists)).
