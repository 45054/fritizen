# Known issues

What is known to be wrong, missing or unchecked in Fritizen 1.0. The app has been tested on
one TV (Samsung The Frame 2022, Tizen 6.5) and one FRITZ!Box 6690 Cable, over Wi-Fi; other
combinations are untested.

The figures behind the entries: [measurements.md](measurements.md). What the TV and the box do
by themselves: [samsung-tizen.md](samsung-tizen.md), [fritzbox.md](fritzbox.md). The issue
numbers are stable, because other documents and code comments cite them; 9 and 27 are not in
use.

## Playback

### 1. Sometimes a channel shows no picture at first; it plays after 7–13 s

- **What you notice:** after a channel change the screen stays black, without a message, and
  the channel plays 7–13 s after the change.
- **How often:** in 5 of 95 changes across 19 multiplexes, on HD and SD channels, each of
  which played at once in its other tunes; in none of 118 tunes of a run of more than 4 hours;
  in 1 of 13 changes of a run that lost packets throughout
  ([measurements.md §3.5](measurements.md#35-the-second-attempt-avplays-clock-does-not-start)).
  After a change from a radio channel a viewer saw a black picture once and "Format nicht
  unterstützt" once; neither left a record.
- **Cause:** unknown. AVPlay is prepared and `play()` returns, but its clock does not start.
  For the change from radio a request that comes while AVPlay still prepares the radio channel
  is suspected, not shown.
- **What Fritizen does:** after 4 s without a running clock it opens the player once more on
  the same box session, without a new request to the box. That played the channel every time.
  A tune without a picture after 16 s ends with a message (PC tests only; no recorded tune on
  the TV reached that limit).
- **What you can do:** wait for the second attempt, or change to another channel.

### 2. Channel changes take 1.5–4.9 s, with a black screen

- **What you notice:** a black screen from the end of the old channel to the new picture.
- **How long:** in the median 2.5 s inside a multiplex, 3.0 s to another one and 4.6 s to a
  radio channel ([measurements.md §3.9](measurements.md#39-with-the-app-itself-by-multiplex)).
  The targets (1.0 and 1.5 s in the median) are missed.
- **Cause:** the route Fritizen takes: AVPlay plays the stream of a service inside the app
  ([architecture.md §1](architecture.md#1-the-route-an-rtp-relay-inside-the-app-avplay-plays)).
  Most of the time is AVPlay's own preparation, which grows as the bit rate falls; the box and
  the service take 0.15–1.04 s of it.
- **What you can do:** leave the setting "Puffer" at 1 s; more makes changes slower.
- **Tried and taken out:** bytes without content ahead of the first picture made changes 0.7–2.1 s
  shorter, but the picture and sound then stopped briefly right after most of them
  ([measurements.md §3.10](measurements.md#310-bytes-without-content-ahead-of-the-first-picture)).

### 3. Short holds of the picture, mostly on QVC HD and ProSieben

- **What you notice:** mostly nothing. AVPlay's clock stands still for a few milliseconds up
  to about 0.4 s. While the Wi-Fi had delivery pauses of 150–360 ms, a viewer heard very short
  sound drop-outs every few seconds on QVC HD, hardly noticeable, and one sound flaw on
  ProSieben. Without such pauses a viewer noticed nothing, a hold of 434 ms included.
- **How often:** right after the start in 8 of 36 tunes, about 0.2 s each
  ([measurements.md §3.3](measurements.md#33-a-hold-right-after-the-start)). Later in a tune
  on QVC HD, ProSieben and ZDF HD in some tunes and not in others; not in 30 minutes of Das
  Erste HD. On RTL Television 28 in 2 h 13 min, 0.8 s in all, 23 of them in the first 18 minutes;
  in a second run of 2.5 hours 14, 0.3 s in all, none after the first 20 minutes; with a buffer
  of 1 s none in 2 h 13 min. On Sat.1 44 in about the first minute, 0.24 s in all
  ([§4.3](measurements.md#43-holds-on-other-channels)).
- **Cause:** unknown. Holds also come without a delivery pause and with nothing unusual in the
  stream, and the buffer size does not decide them
  ([§4.4](measurements.md#44-what-follows)).
- **What Fritizen does:** after 20 lost packets in one tune it names the network as the cause, once
  ("Datenverluste im Netz erkannt – ein LAN-Kabel oder besseres WLAN kann helfen"). A larger
  buffer cannot bring lost packets back.
  Against the holds a larger "Puffer" is no known cure.
- **Unchecked:** the buffer sizes on QVC HD while the Wi-Fi has delivery pauses; whether such
  pauses line up with the holds on ProSieben.

### 4. Some audio tracks are missing; the subtitles' timing is unchecked

- **Audio:** the app can only offer the tracks AVPlay lists. On Das Erste HD these are two of
  four (normal and audio description, both MP2); the AC-3 and the clean-audio track are
  missing.
- **Subtitles, the list:** a channel whose list of streams names no subtitle page (Das Erste
  HD, ZDF HD, arte HD) offers its teletext subtitles in the row "Untertitel" only once the page
  has come by, on some channels only with the first subtitle. A page without a subtitle since
  the tune is marked "noch kein Text"; that can be so for a whole programme (arte HD sends four
  pages, mostly empty). The choice holds until the next channel change; the same channel tuned
  again keeps it.
- **Checked on the TV only roughly: whether a subtitle comes with its picture.** AVPlay does not say
  which moment of the stream it shows; the app reckons it from the start of the player's clock
  ([engine-interface.md](engine-interface.md#real-engine), "Subtitles"). If that assumption is
  wrong, subtitles are early by up to about 1 s, differently from channel to channel. A viewer found
  them in time on Das Erste HD, ZDF HD and ProSieben
  ([measurements.md §5.5](measurements.md#55-how-early-subtitles-arrive)), which excludes a gross error only. What to
  measure: [PLAN.md §2.1](PLAN.md#21-the-subtitles-timing).
- **"Mitlesen" depends on both:** on a channel whose teletext page is found late it begins with the DVB subtitles and
  changes over. DVB subtitles are pictures: their lines keep their breaks and are made smaller to fit the column, so
  larger letters have an end there. The view was tried on the TV with teletext subtitles, not yet with DVB; the smaller picture
  was measured ([measurements.md §5.3](measurements.md#53-picture)).
- **Not known: the timing after a loss of data.** When data only comes late, the picture is
  behind by the player's hold, and the app adds that. When packets are lost for some seconds,
  the time stamps jump as well. If AVPlay then goes on with the new pictures at once, the app
  counts the gap twice, and the subtitles stay late by its length until the next channel
  change. The other reading is built and switched off (`config.subsLag`).

### 5. "Zoom" looks like "Automatisch"; 4:3 programmes unchecked

- This TV refuses cropping (`setVideoRoi`: not supported), so the picture format "Zoom" shows
  as "Automatisch" ([measurements.md §5.3](measurements.md#53-picture)).
- With "16:9" a 4:3 programme is stretched in width.
- **Not checked on the TV:** a 4:3 programme with "Automatisch". The 16:9 channels looked at
  had the right proportions.

### 6. The list entries "Service 11000" and "Service 65534" carry no programme

- **What you notice:** the channel list has entries named "Service" and a number. Choosing one
  gives the message "Kein Programm unter diesem Eintrag" after about 4 s.
- **Cause:** they are placeholders in the box's own list; their multiplex has no such
  programme ([fritzbox.md](fritzbox.md#faults-in-the-lists-measured)).
- **What Fritizen does:** it keeps them, so that the list is the box's on every cable network,
  and tunes them like any other entry. One that carries a programme after all plays; one that
  does not never becomes the start channel.
- **Not checked on the TV:** the message itself (PC tests only), and "Service 65534".

### 28. A channel whose streams moved since the box's channel search

- **What you notice:** when a broadcaster has moved the picture to another stream since the
  box's last channel search (on a radio station: the sound), the message "Kein Empfang" comes
  as soon as the channel's table is read. Its text speaks of the Wi-Fi; the line of detail
  below it, shown with the setting "Technische Infos" on, says that the box's channel list is
  out of date. When only the sound of a TV channel has moved, the channel plays without sound
  and without a message; the service's log names the stream.
- **Cause:** the box sends only the streams its channel list names, and Fritizen asks for what
  the list says. It does not ask for the missing stream by itself
  ([PLAN.md §3](PLAN.md#3-later)).
- **Limit:** only the first sound track is looked at. A further one that moved is not noticed,
  not even in the log.
- **What you can do:** a new channel search at the FRITZ!Box. The app's automatic new attempts
  cannot help.
- **Not seen on the box:** no channel tested is in this state (PC tests only).

## Settings and functions

### 7. The FRITZ!Box address is an IPv4 address; no host name, no IPv6

- **The limit:** the settings row "FRITZ!Box-Adresse" takes an IPv4 address of a home network
  (10.x, 172.16–31.x, 192.168.x, 169.254.x) and nothing else: not `fritz.box`, no IPv6
  address, no port.
- **Cause:** the relay service talks RTSP to IPv4 addresses of a home network only, so that it
  cannot be used to reach other hosts; the box's own lists carry its IPv4 address.
- **What Fritizen does:** it starts with 192.168.178.1. When no channel list comes from the
  address in use, it asks the home network once for a FRITZ! device with cable TV (no scan),
  takes the address that answers and stores it ("FRITZ!Box 6690 Cable gefunden unter …"). On
  the TV it had the box and its list again within 4 s of a wrong address
  ([fritzbox.md](fritzbox.md#finding-the-box)).
- **An address where no box answers keeps the channel list loaded before,** and its channels go
  on playing, next to the message "FRITZ!Box nicht erreichbar". When the search finds a box,
  the wrong address is replaced.
- **What you can do:** when the search finds nothing, look up the box's IPv4 address in its
  interface (Heimnetz → Netzwerk → Netzwerkeinstellungen) and enter it. With two boxes with
  cable TV in one home network the search takes the first by address; the entry chooses the
  other.
- **Not checked on the TV:** the search's message seen by a person; a first start with the box
  at another address (the search then starts after 2.5 s) and a change to such a box (both PC
  tests only); two boxes; a FRITZ!WLAN Repeater DVB-C; a box that needs its login for the
  lists.

### 8. Programme data of other multiplexes only on request; no reminders

- **What you notice:** a channel that was neither watched nor loaded in the last 36 hours says
  "Keine Programmdaten". The guide shows at most 8 programmes per channel. There are no
  reminders.
- **Cause:** the box passes on only the programme data of the multiplex it is tuned to, and it
  gives one device one stream
  ([fritzbox.md §3](fritzbox.md#3-one-stream-per-client-address-four-tuners)).
- **What Fritizen does:** it keeps what every watched multiplex brought (the next 36 hours)
  across starts. "Programmdaten laden" in the menu reads all multiplexes in turn, with the
  picture paused, in three to four minutes for a whole cable network
  ([programme-data.md](programme-data.md)).
- **What a load brings** (one run on the TV,
  [programme-data.md §7](programme-data.md#7-measured-on-the-tv)): 153 of 207 channels had
  programmes afterwards, 10 now/next only; the other 44 send none. While it runs, the TV's free
  memory falls by about 8 MB per multiplex and comes back at the end.
- **Not checked on the TV:** a load ended by Back, by a channel change or by hiding the app,
  and a multiplex that fails (PC tests only).

### 10. Not in this version

- **Channel order:** the box's or the cable operator's (setting "Reihenfolge"), no order of
  your own. Favourites follow the channel list.
- **Functions:** no grid guide, no preview in the TV's Smart Hub, no sleep timer, no delay
  between picture and sound. Ideas for later: [PLAN.md §3](PLAN.md#3-later).
- **The pause between two channel changes** is 2 s and cannot be set. A shorter one is not
  offered, to protect the box
  ([fritzbox.md §5](fritzbox.md#5-changing-channels-the-box-restart-and-the-2-second-rule)).

### 22. Radio text: what is not known yet

- **State:** checked on the TV with 1.0.0 without a fault, by looking only. The PC tests use
  recordings of a few stations of 20–30 s each
  ([fritzbox.md §8](fritzbox.md#teletext-subtitles-and-other-data)).
- **The first text can take long:** a station that sends a text only when it changes shows none
  until the next change after tuning in.
- **Title and artist** can come about 3 s after the text; until then it stands there as one
  line. The text is ahead of the sound by the player's buffer.
- **A text that ends in the middle of a word** was cut by the station (RDS carries 64
  characters).
- **Umlauts** are tested with made-up texts only; no recorded text has a character beyond ASCII.
- **Other stations:** most of the 67 radio entries that announce RDS were not read. A station
  shows no text when its AAC has a core rate other than 32, 44.1 or 48 kHz (HE-AAC mostly has
  24), or its data element starts on a byte boundary or is longer than 64 bytes. The sign in
  `stats.radio`: `frames` grows with `withData` 0, or `unread` is above 0.

### 23. The picture hitches when teletext opens

- **What you notice:** a short hitch of the picture; seen on the TV, not measured there.
- **Cause:** unknown. On the PC neither the page nor the service shows a reason: opening adds
  no measurable load to the service, and the page draws for about 0.13 s in the first second at
  a sixth of the PC's speed, in tasks below 25 ms.
- **What to measure on the TV:** the part `teletext` of the measurement package
  ([dev/q1/RUN.md](../dev/q1/RUN.md)).

### 24. DVB subtitles: what is not known yet

- **State:** checked on the TV with 1.0.0 without a fault. On the PC the pictures of three
  channels (Das Erste HD, ZDF HD, TV5MONDE) are the same as FFmpeg's.
- **Not measured on the TV:** whether they come with their picture (as in issue 4), and what
  decoding and drawing cost.
- **Channels without a recorded subtitle:** arte HD, KiKA HD and RTL Television announce DVB
  subtitles and sent none while they were recorded
  ([fritzbox.md §8](fritzbox.md#teletext-subtitles-and-other-data)); how theirs look is not
  known.
- A subtitle that is on the screen when they are switched on is not shown; the next one is.
- When the packet that clears a subtitle is lost, the text stays until the next one: for 20 s
  at most where the channel fills the pauses with empty packets (Das Erste HD, ZDF HD),
  elsewhere up to its page time-out.
- With the picture format "Zoom" they are placed as if the picture were not cut off, so that
  they stay on the screen.
- Subtitles coded as characters or with the progressive coding are not drawn; no channel was
  seen to use them.

### 25. Teletext: limits of the topics and the overview

- Topics and overview exist only where the channel sends TOP tables with titles: Das Erste HD,
  ZDF HD and arte HD among the seven full services checked
  ([fritzbox.md §8](fritzbox.md#teletext-subtitles-and-other-data)). The others keep the plain
  bar.
- They come with the tables, up to about 10 s after teletext opens; the bar is the plain one
  until then and grows wider with them.
- "Next page" can lead to a page that has not been received yet ("wird gesucht"), on a slow
  service (DMAX) for half a minute and more. Without tables it goes on to a page that is there.
- For a page with more than nine subpages the number shown is a lower bound ("12/12+").

### 26. Marks and the operator's channel numbers: limits

- **State:** both checked on the TV with 1.0.0 without a fault.
- **A missing mark says nothing.** The ProSiebenSat.1 channels announce nothing, the RTL group
  only a genre ([fritzbox.md §8](fritzbox.md#teletext-subtitles-and-other-data)), and some
  genres are coarse. A programme can be announced with subtitles that the stream does not have,
  and the other way round.
- **The operator's order may have to wait,** and the box's order stays until then: on a TV that
  has read few multiplexes until "Programmdaten laden" was run once; on one that knows the
  channels but not the numbers yet, or when the kept programme data takes more than 1.5 s to
  load at a start, until the next start or until the setting is changed again. The row's
  description says so.
- **It may never come:** when more than one channel in ten is on multiplexes that deliver no
  tables. The row's description says that after a complete load. With three such multiplexes or
  more, a load ends early once the others were read ([programme-data.md
  §5](programme-data.md#5-programmdaten-laden-every-multiplex-in-turn)).
- **Channels without the operator's number** get one of the app's own, behind the others as a
  rule. That includes the up to one channel in ten that may be unread when the order is used,
  until its multiplex was read and the list is loaded again.
- **Numbers above 999** of the operator cannot be entered with the three digits. Where the
  operator uses numbers from 900 on, the app's own do not stand at the very end.
- **One network seen.** The kinds of channel number descriptor other operators use are read as
  far as they are known, tested with hand-built tables only; the 10-bit kind of private data
  specifier 0x28 is from memory of the format, without a source.

## Lifecycle and load

### 11. The tuner can be released only about 1 s after hiding

- **What it means:** after the app is hidden, the box's tuner can stay taken for about a second.
- **How long:** with the app the request that frees the tuner (TEARDOWN) went out 51–226 ms
  after the page was hidden (five times of five; target 0.5 s). With a test page it took 0.87
  and 1.01 s, and the TV had hidden the page only 1.8 and 3.6 s after `hide()`
  ([measurements.md §8.3](measurements.md#83-hide-and-return)).
- **Cause of the slow cases:** unknown. The engine sends the stop inside its own handler of the
  event, without a timer.
- **Not timed:** the real Home key. When tried, picture and sound ended at once with it.

### 12. Processor load varies between runs

- **How much:** the whole TV's load was 14.8 to 25.7 % while Das Erste HD played and 11 to 25 %
  with ProSieben (averages or medians of a run), with Fritizen's own service and app process at
  much the same level on Das Erste HD
  ([measurements.md §6.1](measurements.md#61-whole-tv-service-and-app-process),
  [§7.5](measurements.md#75-eight-hours-on-one-channel-with-a-stream)). The target is a quarter
  at most on average.
- **Cause:** unknown.

### 18. The TV's free memory falls while a stream plays; the app's memory grows with channel changes

- **What you notice:** nothing so far. In runs of up to 9.5 hours the TV never ended the app,
  every channel change played, and the interface stayed as fast as at the start. What happens
  when the TV's free memory is used up is not known: at the rate measured, a TV that starts
  with 750 MB free would have none left after 13–14 hours of playing.
- **The TV's free memory** fell by 55 MB an hour in 8 hours on one channel, in a straight line
  ([measurements.md §7.5](measurements.md#75-eight-hours-on-one-channel-with-a-stream)), and by
  up to 123 MB an hour in shorter runs
  ([§7.3](measurements.md#73-four-hours-on-one-channel-and-the-apps-end)). Without a stream it
  hardly fell or did not fall. *Cause:* the TV itself takes it while a stream plays, outside
  every process, in memory its counters do not show. Whether other apps that play a stream lose
  the same is not measured.
- **The app process** grew by 12.7 % in 4 hours with a channel change every 10 minutes (target:
  10 %) and was still growing ([§7.2](measurements.md#72-four-hours-of-the-app)): by 0.3 to
  2 MB a change, not given back at rest. On one channel it does not grow. *Cause:* not known; the
  growth lies outside the page's JS heap and DOM, and the relay service does not grow.
- **Every hour** a process of the TV takes 80–100 MB for half a minute at most. When the TV was
  short of memory it took memory from the app process at these moments, and at one of them 3098
  packets were lost.
- **Teletext adds to the app's memory while its screen is open:** every page received is kept
  until the next channel change, with at most 40 subpages each: 3.6 MB for 500 pages, 41 MB for
  800 with 10 subpages each (made-up pages on the PC; not measured on the TV).
- **What you can do:** nothing is needed as far as measured. Ending the app and starting it
  again gives the app process its starting size, and the TV none or a part of its free memory.
  The TV had all of it again after it had been without power; whether standby is enough is not
  measured.

### 19. A start takes about 4–9 s to the picture

- **How long,** counted from the moment the page begins to load: 3.7–4.5 s on Das Erste HD and
  4.2–5.3 s on other channels; 5.0–9.1 s in some runs, among them starts after an install. The
  target is 3 s ([measurements.md §8.6](measurements.md#86-a-start-of-the-app)).
- **Cause:** half of it is the channel change itself (issue 2). The rest is loading the scripts
  (1.0–1.2 s), building the interface (0.2 s) and the channel list with the kept programme data
  (0.6 s, 0.9 s when the data of all multiplexes is there). Why both parts are slower in some
  runs is not known.
- **Not measured:** a start after the TV was switched on, and the time before the page begins
  to load.

### 20. Steps of the lists take longer than a frame

- **What you notice:** with a held key a list misses single frames, a slight drag. The step is
  on the screen after 19 ms in the median in the channel list and 28 ms in the guide.
- **How much work:** 16.0 ms a step in the median in the channel list, on the limit of the
  target (16 ms), and 22.9 ms in the guide; the wrap between the last and the first channel
  32.0 ms. The first five steps in the guide are each followed by a task of 52–80 ms
  ([measurements.md §9.2](measurements.md#92-lists)).
- **Cause:** not looked into. Logos add nothing measurable
  ([logos.md §8](logos.md#8-what-is-checked)), programmes in the guide's rows do
  ([programme-data.md §7](programme-data.md#7-measured-on-the-tv)).

### 21. The interface stands still for about 0.3 s at some moments

- **With CH and a real channel change:** in 12 of 20 changes the frame after the infobar's came
  only 257–343 ms after the key. Probably the old player's `stop()`, which blocks the page for
  0.1–0.3 s; not proven ([measurements.md §9.1](measurements.md#91-keys)).
- **With a radio channel playing:** in each of three uses of the interface one step took
  269–291 ms, against 139 ms at most with a TV channel
  ([§9.3](measurements.md#93-over-four-hours)). Which step it is, and why, is not known.
- No viewer has reported either.

## Checked on the TV only in part

### 13. Persistence

What the app keeps and where: [architecture.md §7](architecture.md#7-what-is-stored).

- **Checked on the TV:** settings, favourites and the last channel survive ending the app with a
  held Back and a new install of the package with the same application id; the kept logo
  pictures survive a new install too.
- **Checked on the TV with 1.0.0, once: the reset** (settings row "Zurücksetzen"). The page
  loads again by itself, favourites and settings are gone, and after the setup the picture comes
  back without a message (the relay service runs on and takes the new key).
- **Not checked:** switching the TV off at the mains, a firmware update, uninstalling the app.

### 14. Lifecycle and long use

- **The stream can be lost on Wi-Fi.** It happened three times in a run of about 3 hours and
  three times in one of 9.5 hours, and not in two runs of 4 hours. Each time packets had been
  lost before; in the longer run AVPlay closed its connection to the relay service while the
  box's stream still arrived
  ([measurements.md §7.4](measurements.md#74-with-and-without-a-stream-which-memory-moves),
  [§7.5](measurements.md#75-eight-hours-on-one-channel-with-a-stream)). The app shows "Kein
  Empfang" and tries again by itself after 10, 20, 40 and then every 60 s. In the longer run a
  new tune of the same channel, sent by the measurement after 20 s, played each time.
- **Checked on the TV**
  ([measurements.md §8.3](measurements.md#83-hide-and-return) to
  [§8.5](measurements.md#85-keep-alive-and-a-long-tune)):
  - hidden and shown again, the app plays the channel by itself after 2.1–3.0 s;
  - when the relay service ends, the engine starts a new one, and the picture is back 4.5 s
    later without a message;
  - one channel for 8 hours, and 4 hours with 23 channel changes, in one app process with one
    relay service, but for the losses above;
  - 100 channel changes 4.5 s apart across 19 multiplexes: every box request answered;
  - the Home key ends picture and sound at once, and the app opened again plays the last
    channel; so it does after a held Back and a new start.
- **Not checked on the TV:**
  - the TV's network going away; a TV without internet;
  - standby and Art Mode with the app open; four quick starts in a row; a day of use with a
    person at the remote;
  - the message of an encrypted channel;
  - the new attempts after an error message (countdown, "Neu versuchen", "App beenden"). An
    attempt switches the TV's screensaver off until it has failed; whether the screensaver still
    comes while a message stands for hours is unknown.
- **Not known:** what the box answers when all four tuners are in use, so the message "Alle
  Empfänger der FRITZ!Box belegt" has never been seen working.

### 15. The interface's movements on the TV

Every screen has been seen on the TV and looked right. Not looked at: how the short movements
run there (panels fading in; the infobar, the channel list and the menu sliding in over 18 px;
the focus bar gliding in 90 ms), and whether the panels' shadow and the infobar's gradient cost
anything noticeable when a list is scrolled with a held key. If one of them disturbs: the
transitions are three rules in `css/app.css` (`--fade`, the slide of `#ov-infobar` / `#ov-list` /
`#ov-menu`, `.focus-bar`), the shadow one token (`--panel-shadow`).

### 16. Channel logos

The setting "Senderlogos" chooses where a channel's logo comes from: "Aus" (as delivered), "Von
FRITZ! (AVM)" (`tv.avm.de`) or "Picons" (a free collection at GitHub)
([logos.md](logos.md)).

- **AVM: several logos show a broadcaster's earlier look** (Das Erste HD, ZDF HD, ProSieben,
  kabel eins and VOX among them): the server's files are partly from 2015. Most stand on a white
  tile, a few with white letters on a dark one.
- **Picons: more channels have none,** 28 of a sample of 211 names against 8 at AVM, most of them
  local stations. Some mid-blue logos (NDR, Das Erste, phoenix) are dull on the dark tile. A
  channel that is renamed needs a new table in the app
  ([logos.md §3](logos.md#picons)).
- **No logo, the short name stays.** Nothing is guessed, and the other source is not asked.
- **Whatever the source has is shown.** Files are checked for being harmless, not for being the
  right picture; a wrong or changed logo there appears on the TV within about 30 days.
- **Wide word marks are small** in the list's tile (92 × 52 px): a logo is never cut or
  stretched.
- **The first start with logos loads about 2 MB** (AVM; 55 s for 199 logos on the TV) or up to
  about 5 MB (Picons, not timed) in the background. Until a logo is there its tile shows the
  short name. Later starts load nothing for 30 days.
- **With a source chosen, its server learns** the TV's public address and which channels are in
  the list ([logos.md §9](logos.md#9-what-leaves-the-home-network)). With "Aus" no request leaves
  the home network.
- **Not checked on the TV:** the three values of the setting, the white tiles, and Picons with
  its SVG files at all; the lists scrolled with the logos of AVM; whether the picture holds during
  the first load; a TV without internet (PC tests only: the app stops asking after five failures).

## Security

### 17. What the security review left open

The guards are described in [security.md](security.md). Left open, each with its reason in
[security.md §5](security.md#5-what-is-left-open):

- The relay service takes the first key it is shown as the page's. An app on the TV that asks
  before the page does would own the service; the page then says that the box cannot be reached.
- A device in the home network can answer the search for the box, and what answers at the box's
  address is believed: the box's lists and streams have neither a login nor encryption.
- The broadcast's packets are taken by their sender's address only.
- With a source chosen under "Senderlogos", its server learns the TV's public address and the channels of
  the list, and its files are not pinned to a known state (issue 16).

Of the guards, the app's start, playing, the search and the reading of the kept programme data
were checked on the TV, in one short run ([security.md §4](security.md#on-the-tv)).
