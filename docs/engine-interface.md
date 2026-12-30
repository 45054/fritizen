# Engine interface

The contract between the interface (`js/state.js`, main thread) and the engine that plays the
channels: the messages in both directions, the error codes, and what the two engines do beyond
them. The real engine is `js/engine.js` with `js/engine/*.js` and `js/engine.worker.js`, the
mock engine `js/engine.mock.js`. Interface and engine talk only through these messages, with one
exception: the teletext pages are read from an object of the engine ([Teletext](#teletext)).
Changes to message names or shapes need a reason and a test.

## Contents

- [Object](#object)
- [Data types](#data-types)
- [Interface → engine](#interface--engine)
- [Engine → interface](#engine--interface)
- [Error codes](#error-codes)
- [Notes](#notes)
- [Teletext](#teletext)
- [Subtitles](#subtitles)
- [Real engine](#real-engine)
- [Mock engine](#mock-engine)

## Object

Every engine exposes the same object:

```js
engine.send(type, payload)     // interface → engine, returns nothing
engine.on(type, handler)       // engine → interface; handler(payload); several handlers per type allowed
engine.off(type, handler)
engine.teletext()              // the teletext pages received: { channelId, state, store }, see Teletext
engine.reset()                 // ends the engine for good and drops what it keeps, see Reset
engine.videoPlane              // true: the picture is on the TV's video plane (real engine); absent in the mock
```

With `videoPlane: true` the picture is not drawn into `#video`: the interface makes the page
transparent while a TV channel plays (`html.is-plane`, `js/ui/backdrop.js`) and hands the picture
format over with `setFormat` instead of a CSS transform.

All payloads are plain JSON-compatible objects. Times are milliseconds since the Unix epoch
unless stated otherwise. The engine never calls a handler synchronously from inside `send`.

### Reset

`engine.reset()` is the engine's part of the reset to the delivery state
([architecture.md](architecture.md#reset-to-the-delivery-state)). It ends the stream as `stop`
does, then everything that could start or store something, and resolves with
`{ keep, service, detail }`: `keep` true when the kept programme data was emptied, `service` true
when the relay service has forgotten what it held or none is running, `detail` a technical text.
It never rejects. `send` does nothing afterwards; only a new page has an engine again.

## Data types

```js
Channel = {
  id:    string,            // identity = query part of the stream URL (channel_core/README.md)
  num:   number,            // channel number shown and typed by the user (1–999, see below)
  name:  string,            // "Das Erste HD"
  short: string,            // short label for the badge, at most 7 characters ("ERSTE")
  kind:  'hd' | 'sd' | 'radio',
  mux:   string,            // "314/dvbc/256qam/6900"
  enc:   boolean,           // known to be scrambled
  logo:  string[]           // candidate logo URLs, best first; may be empty. The first one
                            // is also the logo's key in the interface (docs/logos.md)
}

Programme = { start: number, end: number, title: string, desc: string, marks?: Marks }

// What the broadcaster announces the programme with; each key only when it says something, and
// no `marks` at all without one. Not what the stream has at the moment: that is `tracks`.
Marks = {
  subs?:     true,          // subtitles (DVB or teletext)
  ad?:       true,          // audio description
  surround?: true,          // more than two sound channels
  age?:      number,        // age rating in years
  genre?:    number         // content byte of EN 300 468 table 29 (js/ui/marks.js has the words)
}
```

Numbering is the engine's job: TV channels from 1 in list order; with separate lists the SD
list starts at 101; radio starts at 201 (or the next free hundred if TV numbers reach it).

With `loadChannels.numbers` the channels have the cable operator's numbers and the lists are in
their order. A channel without one, or whose number another channel has already, counts on from
the next hundred after the highest, TV before radio, so every channel keeps a number of its own.
Where that would pass 999 (three digits can be entered), they take the highest hundred with room
for all of them, else the highest free numbers.
That needs the network's table (it comes with any channel, seconds after the tune) and, for each
channel, that it was looked up in a reading of its multiplex
([programme-data.md §3](programme-data.md#3-what-is-kept-in-memory-36-hours)). Until no more than
one channel in ten is unread, the lists come as without `numbers`, and `order.applied` is false.
Both are kept across starts. The order of a list that was sent never changes by itself: the
interface asks again.

## Interface → engine

| type | payload | meaning |
|---|---|---|
| `init` | `{ box: string, profile: 'fast' \| 'stable', bufferMs?: number }` | Set the box address (empty string = default) and the setting of the interface: `bufferMs` ("Puffer": 1000, 2000 or 3000). It holds from the next tune on and replaces `config.bufferMs`, within the engine's limits (1000–10000). `profile` is the same choice for an engine that knows only the two profiles (`stable` = a buffer above 1 s); without `bufferMs` it selects from a per-profile `config.bufferMs`. May be sent again when a setting changes. A `configure()` after it wins until the next `init`. |
| `loadChannels` | `{ separate: boolean, radio: boolean, numbers?: true }` | Load the lists; `numbers`: by the operator's channel numbers (above). Answered by `channels` or `error`; a `box` message may come before either. |
| `tune` | `{ channelId: string }` | Play this channel. Cancels a running sweep. |
| `stop` | `{}` | Stop playback and release the tuner. |
| `selectAudio` | `{ index: number }` | Index into the last `tracks.audio`. |
| `selectSubs` | `{ index: number \| null }` | Index into the last `tracks.subs`, `null` = off. Answered by `subtitle` messages ([Subtitles](#subtitles)); off after every tune. |
| `sweep` | `{ action: 'start' \| 'stop' }` | Start or stop reading programme data for all multiplexes. Playback pauses while it runs. |
| `setFormat` | `{ format: 0 \| 1 \| 2, place?: [x, y, w, h] }` | Picture format of the options (0 Automatisch, 1 16:9, 2 Zoom), and where on the 1920 × 1080 stage the picture goes ("Mitlesen"); without `place`, or with one that reaches over the stage: all of it. Sent only to engines with `videoPlane: true`, once at start and on every change; the mock takes it and does nothing. |
| `teletext` | `{ on: boolean, page?: string }` | Start or stop reading the teletext of the playing channel ([Teletext](#teletext)). Answered by `teletext`. `page` is the page the screen opens with, for the measurement `wantedMs` only (default `"100"`). `on` that is not a boolean throws. |

## Engine → interface

| type | payload | meaning |
|---|---|---|
| `channels` | `{ channels: Channel[], lists: { all: string[], hd: string[], sd: string[], radio: string[] }, order?: { applied: boolean, numbers: number, unread: number } }` | `lists` hold channel ids in display order. `order` only when `numbers` was asked for: whether the numbers are used, how many are known, and how many channels are on a multiplex that was never read. With `separate: false`, `all` and `radio` are filled and `hd`/`sd` are empty; with `separate: true`, `hd`, `sd` and `radio` are filled and `all` is empty. `radio` is empty when radio is off. |
| `state` | `{ phase: 'idle' \| 'tuning' \| 'waitPsi' \| 'waitKeyframe' \| 'playing' \| 'paused' \| 'error', channelId: string \| null }` | `paused` = sweep is using the stream. `error` is always accompanied by an `error` message. |
| `tracks` | `{ channelId, video: { codec: string, width: number, height: number, interlaced: boolean } \| null, audio: [{ codec: string, lang: string, label: string }], subs: [{ kind: 'teletext' \| 'dvb', lang: string, langName: string, label: string, page: string, text: boolean }], teletext: boolean, scrambled: boolean, update?: true }` | Sent once per tune when the streams are known, and again with `update: true` when a subtitle page is found later or subtitles have their first text: the same tracks with a longer or changed `subs`, everything chosen stays. `video: null` for radio. `label` is ready to display ("Deutsch · AC3"). The real engine adds fields, see below. |
| `firstFrame` | `{ channelId, zapMs: number, sameMux: boolean, method: string }` | First picture (or first audio for radio). `method` is a short description for the diagnostics overlay ("TEARDOWN → SETUP → PLAY"). The real engine adds fields, see below. |
| `epg` | `{ channelId, status: 'none' \| 'pf' \| 'full', events: Programme[] }` | Complete current knowledge for one channel, sorted by start, past programmes removed. `pf` = only now/next known. Sent whenever it changes; the interface keeps the latest per channel. |
| `signal` | `{ lock: boolean, level: number, quality: number }` | 0–100, about once per second while playing, only if the box provides it. |
| `stats` | `{ kbps: number, rtpLoss: number, ccErrors: number }` | About once per second while playing. Losses are counts since the last tune. The real engine adds fields, see below. |
| `error` | `{ code: string, detail: string, channelId: string \| null }` | See codes below. `detail` is technical text for the diagnostics overlay, not shown to the user as is. |
| `box` | `{ address: string, name: string, was: string }` | The engine found the box at another address than the one in use (`was`) and uses `address` (an IPv4 literal of a home network) from now on, as if it had come with `init`; `name` is what the device calls itself ("FRITZ!Box 6690 Cable", may be empty). The interface stores the address as its setting. Sent while lists are loaded, before the `channels` or `error` of that box. Real engine only. |
| `sweepProgress` | `{ index: number, total: number, mux: string, reason: 'missing' \| 'refresh', done: boolean }` | The multiplex being read now: `index` is zero-based, `mux` and `reason` describe that multiplex. A message with `done: false` is sent when the engine starts reading multiplex `index`. After the last multiplex one final message follows with `done: true`, `index === total` and `mux`/`reason` repeated from the last multiplex; then the engine re-tunes the previous channel by itself. A sweep over n multiplexes sends n + 1 messages. A sweep the engine ends itself with multiplexes left sends the final message with `index < total`. `total` may change from one message to the next. |
| `teletext` | `{ channelId: string \| null, state: 'off' \| 'wait' \| 'on' \| 'none' \| 'error', pages: number, clock: string, detail: string }` | The state of the teletext or its pages changed ([Teletext](#teletext)). Only after a `teletext` request. |
| `radiotext` | `{ channelId: string, text: string, title: string, artist: string }` | The text a radio station sends with its sound changed. `text` is the whole text, `''` = nothing to show. `title` and `artist` are filled when the station marks them (one can be `''`). See the notes. |
| `subtitle` | `{ channelId: string, page: string, cells: { chr, att } \| null, picture?: { width, height, area, regions } \| null, n?: number, error?: string }` | What the chosen subtitles show from now on ([Subtitles](#subtitles)): `cells` of a teletext page, `picture` for DVB subtitles; neither: nothing. `n`, with something to show: its number, which goes up with every subtitle; the same number again is the same subtitle in another place. `error`: the subtitles have ended because the stream cannot be read. |
| `subtitleNext` | `{ channelId: string, page: string, cells, picture?, n?: number }` | The first subtitle with something in it that has arrived and waits for its picture, with the `n` its `subtitle` will have; neither `cells` nor `picture`: none waits any more ([Subtitles](#subtitles)). |

## Error codes

| code | situation |
|---|---|
| `TUNERS_BUSY` | The box answered 503: all tuners in use. |
| `UNKNOWN_CHANNEL` | `tune` was sent with an id that is not in the current channel list. `channelId` is the id that was asked for; `state error` with the same `channelId` follows. |
| `NO_CHANNEL_LIST` | The list URL did not return an M3U (for example the login page). |
| `DVBC_UNAVAILABLE` | Lists missing or empty: DVB-C is not available on this box. |
| `BOX_UNREACHABLE` | HTTP or RTSP connection failed or timed out. Real engine: also when the relay service does not answer (it could not be started, it stayed away for 15 s, or it restarted three times during one tune), for a tune URL the service refuses (`BAD_TARGET`: not on the configured box), and when the tune got no answer within its time limit (`tuneLimitMs`, below). |
| `NETWORK_DOWN` | The TV has no network connection. Cleared by a new `state`. Real engine: a `NO_DATA` or `BOX_UNREACHABLE` of a tune while the platform reports no network (below, "Network loss"). |
| `SCRAMBLED` | The channel is encrypted. |
| `NO_DATA` | The stream stopped and the session ended: no RTP for 3 s after PLAY, only empty RTP packets, no PAT/PMT in time, or a stall while playing that lasted 10 s ([service-interface.md §5](service-interface.md#5-errors), the `fatal` ones). A shorter stall while playing is not an `error` (the picture holds, `stats` show it). Real engine: also when the service ended the session by itself (reader gone, page silent), AVPlay's stream ended after it had run, or the service still waited for the box's data at the tune's time limit. |
| `UNSUPPORTED_FORMAT` | The video or audio format cannot be played on this TV. Real engine: AVPlay did not prepare, or prepared but never ran (each stage has its own limit), also after the retry, or had no running picture at the tune's time limit. |

The German texts shown for each code belong to the interface, not the engine.

## Notes

Clarifications that hold for every engine; the mock engine (`js/engine.mock.js`) follows them.

- **Asynchrony.** All outgoing messages arrive through a timer (delay 0 or longer), never
  from inside `send`. A handler that throws must not stop other handlers or the engine.
- **`tune`.** `state tuning` comes first. A newer `tune` cancels an older pending one, a
  running sweep and a pending network recovery. While the engine waits for the streams it
  sends `state waitPsi` (the mock: at about 40 % of the tune delay) and `state waitKeyframe`
  (about 75 %), each with the channel id. At the end come `tracks`, `firstFrame`,
  `state playing` and the changed `epg` messages, in this order. For an encrypted channel
  only `waitPsi` is sent, then at the tune delay `tracks` (with `scrambled: true`),
  `error SCRAMBLED` and `state error`. `sameMux` is true only when the previous channel was
  already `playing` and is on the same multiplex. An id that is not in the channel list gives
  `error UNKNOWN_CHANNEL` and `state error`, both with that id.
- **`stop`.** Answered by `state idle` with `channelId: null`; it also ends a running sweep.
- **`epg`.** Sent per channel only when its status or events changed. Because programmes
  end, the engine re-sends the list of a channel whose current programme has ended (checked
  about every 30 s). Encrypted channels stay `none`. Channels that were never sent count as
  `none` with no events.
- **`sweep`.** `state paused` first, followed in the same step by the `sweepProgress` for
  multiplex 0, so a banner can show at once. When a multiplex has been read, its changed
  `epg` messages are sent, then the progress message for the next multiplex. After the last
  one a final message with `done: true` and `index === total` is sent, and the engine
  re-tunes the previous channel. If there is nothing to do, a single `sweepProgress` with
  `index: 0, total: 0, mux: ''`, `reason: 'refresh'` and `done: true` is the whole answer and
  playback is not interrupted. Multiplexes that are completely unknown (`missing`) are read
  before those with only now/next (`refresh`). An aborted sweep (`sweep stop`, `tune`,
  `stop`) sends no `done` message; `sweep stop` is followed by re-tuning the previous channel
  (with no previous channel by `state idle`). The engine may end a sweep itself before every
  multiplex had its turn (the box or the service stopped answering): the final message then
  has `done: true` and `index < total`, and the previous channel is tuned as after a full one.
  `sweep start` while a sweep runs does nothing.
- **`error` and the playback phase.** `error` never changes the playback phase by itself.
  Whenever playback has stopped because of an error, the engine sends `state {phase: 'error'}`
  after the `error` message. Errors about lists or the box (`NO_CHANNEL_LIST`,
  `DVBC_UNAVAILABLE`, `BOX_UNREACHABLE` while loading lists) carry `channelId: null` and are
  not followed by a state change. After `NETWORK_DOWN` the engine re-tunes the last channel
  by itself when the network is back and sends `state tuning`.
- **`radiotext`.** Only radio channels send it, many none at all; the first may come long after
  the tune, or before `state playing`. A change of channel, `stop`, a sweep, an error that ends
  playback and a lost service clear the text: one message with the channel's id
  and `''` for `text`, `title` and `artist` follows if a text was there. An interface that
  drops the text itself at a `tune` need not wait for it.
- **Every tune ends.** A `tune` ends in `playing` or in `error` + `state error`, unless a newer
  `tune` or a `stop` replaces it; the real engine guarantees it with a time limit per tune.

## Teletext

The engine reads the teletext of the playing channel only while the interface asks for it, and
keeps every page received meanwhile until the channel is changed. The pages are not sent in messages: the
interface looks into the engine's store, and the `teletext` messages say when to look again.

```js
engine.teletext()   // → { channelId: string | null, state: 'off' | 'wait' | 'on' | 'none' | 'error', store: Decoder | null }
```

**Does the channel have teletext?** `tracks.teletext`, known before the picture. Nothing has to
be asked for that.

**A teletext screen**, complete except for the keys and the page around it:

```js
var view = null, lastClock = '';
function open() {
  engine.send('teletext', { on: true, page: '100' });
  var store = engine.teletext().store;                 // there right after send; null: nothing plays
  view = store ? new FTV.ttx.Viewer(store, '100') : null;
  lastClock = '';
}
engine.on('teletext', function (m) {
  if (engine.teletext().state === 'off') { view = null; return; }   // the channel has ended: leave the screen
  if (!view) return;
  var ticked = m.clock !== lastClock; lastClock = m.clock;
  if (view.refresh(ticked)) draw();                    // true: the cells of the page are new
});
function draw() {
  FTV.ttxDraw(ctx, view.cells, opts);                  // view.shown === null: not received yet, see below
}
function close() { engine.send('teletext', { on: false }); view = null; }
```

The handler asks `engine.teletext().state`, not `m.state`: messages arrive a moment later, and an
`off` of the channel before must not close a screen opened since.

`state` in the message and in `engine.teletext()`:

| state | meaning | what follows |
|---|---|---|
| `wait` | asked for; no teletext line has arrived yet, or the stream broke off and is opened again | `on`, `none`, `error` or `off` |
| `on` | lines arrive; `pages` grows | |
| `none` | the channel carries no teletext (radio too, unless it has some) | stays until `off`; `wait` if the channel starts to carry it |
| `error` | the stream could not be read, also after `config.teletextRetries` (3) further attempts; `detail` is technical text | `teletext { on: true }` tries again, with the pages kept |
| `off` | not asked for, or ended | |

- **What ends it.** `{ on: false }`, and by itself: a channel change (`tune`), `stop`, hiding
  the app, a sweep, an error of the tune and a lost service. Each gives one message with
  `off`. The engine does not start again by itself after any of them, also not when it tunes
  the channel again on return: the interface asks again if its screen is still open.
- **The store** belongs to one tune. After `{ on: false }` it stays, so that a screen opened
  again on the same channel has its pages at once; every reason above that ends the tune drops
  it (`store: null`), and the next request starts with an empty one. A Viewer holds on to the
  store it was made with: make a new one after `off`.
- **Asking before the picture** is allowed: `wait` until the channel's streams are known. With
  nothing playing the answer is `off`.
- **When messages come.** At once when `state` changes, otherwise at most one per
  `config.teletextNotifyMs` (200 ms), and only if a page or the clock in the header changed.
  `pages` counts page numbers received so far. `clock` is the clock of the rolling header, 8
  characters (`"20:15:03"`; some services write it differently), `''` until a header has one.
  `refresh()` alone notices a new copy of the page shown; `refresh(true)` lays it out in any
  case, needed for the clock in its top row.
- **A page not received yet:** `view.shown` is `null` and `view.cells` is blank. The interface
  says that it is searching; `engine.teletext().store.header` is the rolling header line for
  `FTV.ttx.layout({ rows: [header], nat: 1 }, cells, null)`, `store.list.length` the number of
  pages received. A service repeats its pages in turn: page 100 can take some seconds (5.5 s in
  a recording of Das Erste HD), a rare page up to about half a minute.
- **A page being received:** a subpage that is not in the store yet, and a copy that erases
  the one before, enter the store when they are complete: at the next header of their magazine
  (of any magazine when the service sends them in series), 40–175 ms after their own header in
  the recordings of eleven channels, or after one second if no header comes. Until then the
  store shows the copy before. A copy that does not erase is written over the one shown, row
  by row.
- **After lost packets,** and packets marked as damaged (`transport_error_indicator`), the pages under reception are dropped and come with their next
  transmission; a page already in the store stays as it was.
- **The focus** stays where a key put it while the same page number is shown, received or not.
  A page that arrives while nobody moved the focus starts with it on its first number.
- **Flashing** letters are the interface's timer: draw with `flashOff` true and false in turn
  (`FTV.ttx.A.FLASH` in `view.cells.att` says whether there are any).

**`FTV.ttx.Viewer(store, page)`** (`js/teletext/ttx.js`, no DOM) keeps which page is shown and
where the focus is:

| member | meaning |
|---|---|
| `refresh(force)` | lay out the page again if it changed (or `force`); true if it did |
| `key(name)` | a key by its store name (`up down left right ok back 0`–`9 red green yellow blue chup chdown`; digits without the `d` of the store's names). `true`: handled, draw again; `false`: nothing to do; `'close'`: `back` outside a number entry and the overview, close the screen |
| `go(no)` | show page `no` (`"100"`–`"899"`) |
| `index()` | the page the index field leads to: the page's own index link (`flof[5]`), else `"100"` |
| `page`, `shown` | the page asked for; the page object on the screen, or `null` |
| `cells` | `{ chr, att }`: 25 × 40 character codes and attributes, for `FTV.ttxDraw` |
| `items`, `focus` | the places that lead somewhere (`{ row, col, len, page, key, bar }`) and the index of the one in focus. Entries with `bar` are not on the page: they are the fields of the bar below it, `prev next sub index number`, with topics (below) `tprev prev next tnext sub toc number`; `sub` only for a page with subpages |
| `bar()` | the bar's texts: `{ prev, next, index, sub, held, topics, focus }`: neighbouring page numbers, the index page, `"2/3"`, `"12/12+"` (more than nine) or `''`, whether the subpage is held, `{ prev, next }` with the topics around the page (each `{ no, title }`) or `null`, the field in focus |
| `entry` | a page number being entered, `{ digits: [n, n, n], pos }`, or `null` |
| `toc` | the overview is open: `{ block, group }`, page numbers, `group` `''` while the focus is on the blocks; else `null` |
| `overview()` | while `toc` is set: the overview as cells for `FTV.ttxDraw`, with its own `focus` |

**TOP tables** (`js/teletext/top.js`; the format and who sends them:
[fritzbox.md §8](fritzbox.md#teletext-subtitles-and-other-data)). `store.top` holds what the
service says about its pages; the pages that carry it (1F0 to 1FF and those the links name) are not
in `store.pages`. The Viewer uses it by itself:

- *Next and previous page* (`store.next()`) go by the table: a page of the service that has not
  been received yet is a stop, a number it does not have and a subtitle page are not. Without a
  table, and for rows of it that could not be read, the pages received count.
- *Topics* are the blocks and groups (`store.top.topics()`: `[{ no, title, block }]`, empty until a title was
  read). With two or more of them the bar has the topics before and after the page, and the overview
  in place of the index. "Before" is the beginning of the topic the page is in.
- *Subpages:* the table's number is shown for a page that is numbered by its subcodes, and the
  position is the subcode's. A page whose contents change under the subcode 0 shows none, whatever the table says.
- *When:* the bar changes when the tables arrive, 3.6–9.7 s into the recordings; the focus
  stays on its field, and the overview takes the index's place. They are kept with the pages, until the next channel change.
- *Damage:* a digit or a link that cannot be read leaves what was known; a link counts only when it
  names a page with a hexadecimal digit, which nobody can enter, and ends when its place is received unused; a title with a damaged
  letter is taken only where there is none yet. A page 1F0 is taken for a table only when it
  links to another one. `store.top.on` says so.
- *Size:* 14 KB for Das Erste HD (Node on the PC), out of 4.2 MB for its store; a store without tables 2 KB. All
  its table rows in 30 s are read in 0.1 ms.

**`FTV.ttxDraw(ctx, cells, opts)`** (`js/teletext/draw.js`) draws the cells on a 2D canvas.
`opts` (keep the object, it caches the letter width): `cw`, `ch` cell size in pixels, `ox`, `oy`
margin around the page, `family` a monospace font family, `flashOff`, and `focus`: the item to
mark (`plain: true`: colours swapped, no ring), or `null` (`it = view.items[view.focus]`, only when `!it.bar && !view.entry`). A canvas
of `40·cw + 2·ox` by `25·ch + 2·oy`. `rows` (25 flags, or `null` for all) redraws only those rows.
A complete use, with the bar and the number entry:
`dev/teletext/page.js` ([development.md §4](development.md#4-the-app-on-the-pc)).

## Subtitles

Subtitles come in two forms: as DVB subtitles, which are pictures (`kind: 'dvb'`), and as teletext
pages with the header flag C6 (`kind: 'teletext'`). `tracks.subs` lists those of the channel.

- **The list.** First the DVB subtitles, with their language and, where the PMT says so, whom they are
  for ("Deutsch", "Deutsch · für Hörgeschädigte"; "Untertitel" without a language; a number behind
  the second of two that are named alike). They come first because the PMT names them all at once
  with their language, and because they look as the broadcaster drew them. `page` is
  `<PID>:<composition page>:<ancillary page>`; the fields `pid`, `composition` and `ancillary` have
  the same as numbers. Then the teletext pages the PMT names ("Deutsch · Teletext 150"), then
  those seen in the stream ("Teletext 777": `lang` is `''`, unless the page has the French or the
  Italian character set, which no other language uses). `langName` is the language's German name
  as the label has it ("Deutsch"), `''` with `lang` `''`: the interface shows it alone where it says
  enough, and keeps no table of languages of its own. The PMT does
  not name every page ([fritzbox.md §8](fritzbox.md#teletext-subtitles-and-other-data)), so the
  list may grow while a channel plays: `tracks` with `update: true`. A new PMT can move DVB subtitles
  to another PID: the entry with the same language, kind and page ids keeps its index and its `label`
  and gets the new `page` and `pid`. DVB subtitles that the PMT no longer names leave the list, and the entries
  behind them move up; nothing else changes an index.
  `text` says whether the page or the DVB stream has carried a subtitle since the tune; it never goes back to
  `false`. One without text is a hint, no verdict: many are sent empty until a programme
  with subtitles begins.
- **`selectSubs`** starts the reading of the teletext if it does not run already, or of the DVB
  subtitles; `null` ends it. One is on at a time. The
  teletext screen and the teletext subtitles share one stream and one store. While only the subtitles
  are read, the store takes in no page but theirs (`Decoder.only`), so a screen opened then starts
  without the other pages, as without subtitles. The `teletext`
  messages and `engine.teletext()` speak of the screen only (`off` while nothing but the subtitles
  is read). What ends the teletext ends the subtitles of both kinds too: a channel change, `stop`, hiding
  the app, a sweep, an error of the tune, a lost service. When a new PMT moves the chosen DVB subtitles,
  they go on under the new `page`; when it no longer names them, they end with an `error`. In both
  cases the `subtitle` messages with the old `page` come before the new list. The engine does not start them again; the interface
  selects them again when it is the same channel ([ui-store.md](ui-store.md)).
- **`subtitle`** comes when the picture it belongs to is on the screen. *Teletext:* the whole page laid out
  (25 × 40 cells as in a Viewer's `cells`, never changed afterwards). Draw what is in a box: cells
  without the attribute `FTV.ttx.A.CLEAR`. `null`: the page was sent empty, or something ended the
  subtitles. The first one comes with the next transmission of the page, not from the store.
  *DVB:* `cells` is `null` and `picture` is everything the screen shows, never changed afterwards:
  `width`, `height`: the display its numbers refer to (1280 × 720, 1920 × 1080, 720 × 576);
  `area`: `[x, y, w, h]`, where the TV picture is on the 1920 × 1080 stage and the display has to be
  scaled to (after a `setFormat` that changes it the same picture comes again with the new one); `regions[]`: `{ x, y, w, h, pix, pal }`, cut to what is visible, `pix` a `Uint8Array` with
  one colour number per pixel, `pal` a `Uint32Array` whose entries are the bytes R, G, B, A of an
  `ImageData`. `null`: nothing to show.
- **`subtitleNext`** says what comes, for a text that runs ahead of the picture ("Mitlesen"): 1 to 2.4 s
  before it as a rule ([measurements.md §5.5](measurements.md#55-how-early-subtitles-arrive)). It comes when another one is the
  first of those waiting, also with nothing in it when the stream breaks off before the announced one was shown. One that
  is due at once is not announced.

## Real engine

`FTV.createEngine(deps)` (file `js/engine.js` with `js/engine/*.js` and `js/engine.worker.js`;
the route is described in [architecture.md](architecture.md)). `js/main.js` uses it when `tizen`
and `webapis.avplay` exist, the mock otherwise; `?engine=real` or `?engine=mock` in the page
URL decides instead. The package has no mock (`tools/pack.sh` leaves it out): there the real
engine is the only one. It plays through the relay service in the app package
([service-interface.md](service-interface.md)) and `webapis.avplay`, and runs `channel_core`
in a worker. What it does beyond the notes above:

- **`init`, `loadChannels`.** The page fetches the M3U files from the box (`init.box`, default
  `192.168.178.1`) and the worker builds the list. The address is an IPv4 address of a
  private range or nothing is asked (`BOX_UNREACHABLE` with the detail `invalid box address`);
  a list larger than `config.listMaxBytes` (1 MiB) is `NO_CHANNEL_LIST`. The module keeps 5000
  entries per list; the box's placeholder entries "Service <number>" are channels like the
  others (the interface words their `NO_DATA`).
- **The page's key** (`config.serviceKey`, `'auto'`). On the TV every request to the relay
  service, the event stream and the stream addresses carry `k=<key>`
  ([service-interface.md §1](service-interface.md#1-conventions), "Who may ask"). The key is
  made once (24 random bytes) and kept in `localStorage` as `ftv.relay.key` until a reset; `snapshot()`
  shows the player's address without it. A service that holds another key answers nothing:
  the tune ends with `BOX_UNREACHABLE`, the detail naming the service. Elsewhere than on the
  TV (`'auto'` without `tizen`) no key is sent; a string sets one, `null` none.
- **A channel module that stops.** A fault in `channel_core` ends that instance of the
  module for good (a WebAssembly trap). The worker reports it (`crashed`, with what it was
  doing), the engine ends the worker, answers what was waiting, and starts a new one with the
  next request. When the fault came while reading tables, programme data or the kept
  programme data, the engine loads the lists again by itself after 0.5 s; kept programme data
  that made the module stop is dropped. From the third fault on the engine no longer reloads by
  itself; the next `loadChannels` starts a new module, and if that one stops too while the lists
  load, it ends with `BOX_UNREACHABLE` and the detail `channel_core: …` (no search for the box:
  it would not help). Playback does not need the module.
  `snapshot().worker.crashes` lists the faults. No input that does this is known
  ([security.md](security.md)).
- **The box address of the service.** The service talks to one box address, 192.168.178.1
  until it is told another. Before a `POST /tune` the engine compares the host of the
  channel's URL (as the box's own list names it) with the address the service last reported
  (`/ping`, `hello`), and sends `POST /box` when they differ. The service takes only an IPv4
  address of a home network; if it refuses the address (`BAD_BOX`), the tune ends with
  `BOX_UNREACHABLE`. A tune answered `BAD_TARGET` (a service started again unnoticed has its
  default address) names the address once more and asks again, once.
  List errors as above (`BOX_UNREACHABLE`, `NO_CHANNEL_LIST`, `DVBC_UNAVAILABLE`, all with
  `channelId: null`).
- **The box found by the app** (`config.findBox`, on). When the lists do not come from the
  address in use (any of the three list errors), the engine asks the relay service to search
  once ([POST /find](service-interface.md#post-find): one SSDP question, no scan) before it
  reports the error. A FRITZ! device with DVB-C that answers at another address becomes the
  box: `box { address, name, was }`, then the lists of that address, answered by `channels`
  or by that box's own `error` (no second search). Nothing found, or only the address in
  use: the `error` of the address entered, about half a second to 1.5 s later. With no address entered
  (`init.box` empty) the search already starts when the lists have not come after
  `config.findAfterMs` (2.5 s; an address where no device is answers nothing for many
  seconds), and a box found elsewhere is taken at once; lists that come first win. With an
  address entered the engine waits for the failure. When the box in use answers the search too,
  nothing changes; otherwise the first box by address is taken. `snapshot().find` has the last
  search, `snapshot().list.found` the box a list was loaded from after one. Times measured on
  the TV: [fritzbox.md](fritzbox.md#finding-the-box).
- **`tune`.** `state tuning` at once, then `POST /tune` to the service with the options of
  `config.svcTune` (below); the old player is stopped and closed after the interface has drawn
  (`stop()` blocks the page about 0.2 s on the TV). `waitPsi` and `waitKeyframe` follow the
  service's phases; `playing` comes when AVPlay's media clock first moves after `play()`. Tunes
  that arrive while one is in flight: the newest wins (the service keeps a gap of its own
  between tunes, [service-interface.md §7](service-interface.md#7-tune-rules), and answers
  older ones `409`). The engine sends tune requests at least `config.minTuneGapMs`
  apart (default 2000 ms, box protection; at least 2000 ms, a lower value counts as 2000),
  counted from when the request left for the service; a
  tune within the gap waits (in `tuning`), and a newer one replaces it.
- **State before the player.** Every `state` message (and an `error` before it) is sent before
  the engine touches AVPlay: on `tune`, `stop`, an error of the tune (`error`, `state error`,
  then the player is stopped after the interface has drawn), a lost service and its return.
  Only hiding the page and `engine.real.close()` stop the player at once.
- **Retry after a failed prepare.** When AVPlay's `prepareAsync` fails
  (`PLAYER_ERROR_NOT_SUPPORTED_FORMAT` and the like), the engine opens a new player on the same
  service session once (`config.retryPrepare`, default 1, at most 3): `POST /tune` with
  `reuse: 'only'`, which the service answers from the open session and never passes to the box
  (`409 NOT_OPEN` when it is gone). Only when that fails too, or the session is gone, comes
  `error UNSUPPORTED_FORMAT`; its `detail` then ends with "(after 1 retry)" or "retry not
  possible: …". The retry stays in the phases the tune is in (no extra `state`). Reason: on
  the TV a channel now and then fails its first player and plays in the second; the cause is
  not known ([known-issues.md](known-issues.md), issue 1; [measurements.md](measurements.md)).
- **Time limits of a tune** (a tune that neither plays nor fails must end in a message).
  AVPlay's stages each have a limit: `prepareAsync` without a callback for
  `prepareTimeoutMs` (7 s) and a clock that does not move `runTimeoutMs` (4 s) after `play()`
  count as a failed stage, with the retry rule above. On top of that every tune has one limit,
  `tuneLimitMs` (16 s), counted from its `POST /tune` (the tune gap and the service start are not
  in it). A tune that has not played by then ends with `error` + `state error`:
  `BOX_UNREACHABLE` when the service never answered the tune ("no answer to the tune within
  16 s"; also when the service answers pings but not the tune), `NO_DATA` when the service
  still waits for the box's data (its phase is in the detail), `UNSUPPORTED_FORMAT` when the
  stream came but AVPlay has no running picture (AVPlay's stage and "after 1 retry" in the
  detail). While the service itself is away the service rule decides (15 s, `BOX_UNREACHABLE`).
  A stage counts as failed at about 1.6 to 2 times the longest measured on the TV
  (50 first pictures: `prepareAsync` at most 4.5 s, `play()` to a running clock at
  most 2.0 s); one stuck stage, the 0.6 s wait for
  the service's reason and one retry at those maxima fit in 16 s. The limits do not depend on
  the tune gap.
- **`tracks`** extra fields: `video.fps`, `video.aspect` (`"4:3"`, `"16:9"`, …), `video.dar`
  (`[n, d]`), `video.afd`; per audio entry `pid` and `avIndex` (AVPlay's track index), and
  `audioType` / `editorial` when the PMT has them. `audio` lists only the PMT audio streams
  AVPlay offers (AVPlay's audio tracks in index order each take the first free PMT audio stream
  of the same codec family and language; AVPlay's `audio/mpeg` may also stand for AAC, as on
  radio channels); before AVPlay is prepared, every PMT audio stream.
  Per entry of `subs` also `pid`. `teletext` is true when the PMT has a teletext stream. Sent when AVPlay is prepared (or at the first picture), before `firstFrame`.
  When the service's `facts` event was missed (the event stream was away at that moment),
  `tracks` is sent from AVPlay's own list, and the facts in the `hello` of the reopened event
  stream bring the full one (`update: true`), with teletext and subtitles.
- **`firstFrame`** extra fields: `tuneMs` (service answered), `prepareMs` (AVPlay
  `prepareAsync` of the player that ran: after a retry the second one's; the failed one's is in
  `current().retryLog[n].prepareMs`), `playToRunMs` (`play()` to the moving clock), `serviceStartMs` (the
  service's own stream start, `timing.start`), `by` (`getCurrentTime` or
  `oncurrentplaytime`), `heldMs` (time waited for the tune gap), `retries` (players opened
  again on the open session after a failed open, prepare or run, 0 or 1; such a retry sends no
  new `state`), `bufferMs` (AVPlay's buffer as applied, see `config.bufferMs`). `zapMs` counts
  from `tune` to AVPlay's first running picture, including `heldMs` and a retry.
- **`stats`** extra fields, each `null` when not known (yet):

  | field | meaning |
  |---|---|
  | `pauses100` | pauses in the delivery from the box since the tune: gaps of 100 ms or more between two RTP datagrams arriving at the service (`stats.rtp.gaps.ge100` of the service) |
  | `maxPauseMs` | the longest such gap since the tune, in ms (`stats.rtp.maxGapMs`) |
  | `holds` | how often AVPlay's picture stood still since it first ran: `onbufferingstart` after the first picture, a hold still open counts |
  | `holdMs` | the time those holds lasted together, in ms, the open one up to now |
  | `bufferMs` | AVPlay's buffer of this tune as applied (`setBufferingParam`), in ms |
  | `svcCpuPct` | the service's process CPU time over the last second in percent of one core (`cpuPct`; `null` where the platform does not report it) |
  | `svcUp` | the service's uptime in seconds (`upS`) |
  | `restarts` | how often the engine has seen the service start again (a new `startedAt`) since the page loaded |

  `pauses100`/`maxPauseMs` describe the network (box to TV), `holds`/`holdMs` what the user
  saw; a pause shorter than the buffer gives no hold.
- **`epg`** comes from the tables stream (`/tables.ts`) of the playing multiplex, read for
  `config.tablesReadMs` (11 s) after every tune: now/next and the schedule of the multiplex's
  channels for the next 36 hours, and what the EIT "other" tables say about other multiplexes
  (on the boxes seen: nothing). It may arrive before `tracks`. Sent per channel when it
  changes, and again when the first programme has ended (checked every 30 s). At most 8
  programmes per channel. With kept programme data (below) the `epg` messages of all channels
  it covers follow the first `channels`. [programme-data.md](programme-data.md) has the
  measurements behind the figures.
- **Kept programme data.** After a tables session that brought something new (at most every
  `config.keepEveryMs`, 5 min), at the end of a sweep and when the app is hidden the worker
  hands out channel_core's snapshot, and the engine stores it in IndexedDB (`fritizen-epg`, `js/engine/keep.js`). At
  the start it is read and imported before the first channel list is built, or, when that takes
  longer than `config.keepLoadMs` (1.5 s), as soon as it comes
  ([programme-data.md §4](programme-data.md#4-what-is-kept-across-starts)); channel_core drops what has ended and what belongs
  to another channel list. `config.keep = false` switches both off. Failures only show in
  `snapshot().kept` (`{ loaded, saved, saves, error }`); the app then works as without.
- **`sweep`.** As in the common notes, with these particulars. Per multiplex: a tables-only
  tune (`POST /tune` with `mode: 'tables'`, [service-interface.md](service-interface.md)),
  never sooner than the tune gap after the tune before, then `config.tablesReadMs` of
  reading; about 11 s each. channel_core names the next
  multiplex (`missing` = never read, or its programmes ran out; before `refresh` = a channel
  of it has no running programme or its data is older than 45 minutes; none that was read in
  the last 5 minutes), and each has one turn per sweep, so `total` only changes when a turn
  brings another multiplex to light. `state paused` carries the channel that played; the player is
  closed after the paused screen is painted. A multiplex that fails (the tune refused, no
  tables within `tablesReadMs + sweepSlackMs`) is passed over. The engine ends the sweep
  itself, with `index < total`, after `config.sweepMaxFails` (3) failures in a row, and at
  once when the service does not answer or the box says `TUNERS_BUSY` or is unreachable: the
  tune of the previous channel that follows then reports what is wrong. Hiding the app ends
  a sweep without a message (the stream is released as for a playing channel; coming back
  tunes the channel that played before the sweep). With nothing to resume (no channel
  played) the end is `state idle` and the box session is released. `snapshot().sweep` is the
  running one, `snapshot().sweeps` the last three (`steps[]` with per multiplex the tune's
  answer, the tables result and `result`).
- **Radio text** is the service's `radiotext` event
  ([service-interface.md §4](service-interface.md#4-event-stream)) of the running tune, passed
  on when its content changes; one that comes before the answer to `POST /tune` is kept for it, and a reopened event
  stream brings the last one in its `hello`. `snapshot().radioText` is what was last sent, the
  counters are `lastStats().radio`.
- **Teletext** (`js/engine/teletext.js`, the common part in [Teletext](#teletext)). On request
  the page reads [`GET /text.ts`](service-interface.md#get-textts) of the relay service: the
  channel's teletext packets out of the stream the service has anyway, so no request goes to
  the box, and the player's stream is not touched. Of several teletext streams the first
  one of type DVB teletext is decoded. A stream that breaks off is opened again after
  `config.teletextRetryMs` (1 s), at most `config.teletextRetries` (3) times in a row.
  - *The decoder runs in the page*, not in the worker: the Viewer looks up neighbours,
    subpages and links among all pages at a key press, so the store has to be where the Viewer
    is, and decoding is cheap. Measured on the PC in Chromium with the desktop run
    (Das Erste HD, 570 lines/s, 20 s): 0.7 ms per second of stream, the worst second 2 ms;
    with the CPU slowed down six times 2 ms, the worst second 13 ms and the worst single
    chunk 7 ms (the first one, before the code is compiled). Not measured on the TV:
    `engine.real.snapshot().teletext` has the figures there.
  - *The scripts* (`js/teletext/ttx.js`, `top.js` and `draw.js`, `js/engine/teletext.js`) are
    loaded with the page like all others; loading them on request would add a wait and a way to
    fail. Without a request nothing is asked for, read or decoded.
  - *Memory:* the store of a large service (Das Erste, 495 pages) takes about 4.6 MB (Node on the PC)
    until the next channel change, `stop` or hide; one in which every page has many subpages takes
    more, at most 40 subpages of a page are kept ([known-issues.md](known-issues.md), issue 18). With made-up
    pages on the PC: 500 pages 3.6 MB, 500 with 4 subpages each 10 MB, 800 with 10 each 41 MB.
    Subtitles alone keep one page.
  - `snapshot().teletext`: `{ state, detail, reading, subtitles, current, past }`, `subtitles` the
    page read for the subtitles or `null`, `current` the running
    request (`null` without one), `past` the last four. Each: `channelId`, `tuneId`, `pid`,
    `via` (`fetch` or `xhr`), `ended` (why), `ms` (how long it ran), `opens`, `recycles` (XHR
    only), `errors[]` (`{ at, reason }`, the last ten), `bytes`, `chunks`, `lines`,
    `messages`; from the request on `firstByteMs`, `firstPageMs` (first complete page),
    `page100Ms`, `wantedMs` (page `wanted`, the one named in the request); the time
    spent decoding: `decodeMs` in all, `lastSec` (`{ ms, lines, chunks }` of the last whole
    second), `maxSecMs`, `maxChunkMs`; and `store`, counted since the tune: `pages`, `subpages`,
    `received` (copies), `lines`, `pes`, and the faults `dropped`, `hamming`, `parity`.
- **Subtitles** (`js/engine/subtitles.js`, the common part in [Subtitles](#subtitles)).
  - *The pages* are found by the relay service in the page headers that pass through it
    ([`streams[].subtitlePages`](service-interface.md#get-facts)), so the list is there without
    reading the teletext in the page.
  - *When one is shown* is decided in one place, `subtitleDue()` in `js/engine.js`. The PES of a
    subtitle has a time stamp, and the service says which time stamp the keyframe had that the
    player's stream began with (`timing.startPts.reader`). The distance between the two is added
    to the moment when AVPlay's clock began to move, together with what the picture has fallen behind
    since then (`pictureLag()`): the way through the service, the network and the decoder does not
    count. All of it is reckoned with a monotonic clock, so setting the TV's clock changes nothing,
    and over any number of wraps of the time stamps (26.5 h). While one of the values is
    missing, or the time stamps do not fit because the channel began them anew (the moment is more than 2 s
    in the past, or, without what the picture has fallen behind, later than the buffer and 8 s; for DVB
    subtitles `config.subsDvbLeadMs` more), it is the arrival plus the player's buffer and what the
    picture has fallen behind. `config.subsTrimMs` is added to both.
    *Assumed, not measured:* that AVPlay's clock starts with that keyframe. If it starts with
    the first sound instead, subtitles come early by the time video runs ahead of the audio in
    the stream (0.25–1.1 s, `timing.skewMs`). The measurement is described in
    [PLAN.md §2.1](PLAN.md#21-the-subtitles-timing).
  - *After a gap in the stream* two readings are possible, chosen by `config.subsLag`; they
    differ in `pictureLag()` alone. `'holds'` (the default): the picture is behind by the
    player's holds added up. `'clock'`: by as much as AVPlay's `getCurrentTime` is behind the time
    since the picture began. When data only came late, both give the same. When it was
    lost, the time stamps jump: if AVPlay skips the missing time after its hold and its
    clock jumps too, `'holds'` shows the subtitles late by the length of the gap until the next
    tune, and `'clock'` is right; if AVPlay lets the missing time pass, both are right. Which of them it does is
    not known ([known-issues.md](known-issues.md), issue 4).
    `snapshot().subtitleClock` has what decides it: `{ lag, points }`, `lag` the reading in use, `points`
    the state on both sides of every change of 200 ms or more between two `stats` events while
    subtitles are on (the last 40 points of the tune): `ms` since the picture began, `clock`
    (AVPlay's, since then), `holdMs`, and `missingMs`, the time the audio's stamps have skipped on
    arrival at the service.
  - A copy of the page without the flag C6 or with C10 (not to be displayed) counts as empty, the
    same text sent again is no message, and a subtitle that nothing clears goes after
    `config.subsMaxMs`: the copy that clears it can be lost, and some channels send no second one.
  - `snapshot().subtitles` (`null` before the first use): `channelId`, `page`, `on`, `ended`, `waiting`,
    `copies`, `shown`, `cleared`, `expired`, `maxLateMs`, and `last`, the last 20: `text` (false: a
    clearing copy), `pts`, `at` (arrival), `completeMs` (until the page was complete), `delayMs` (arrival
    to due), `by` (`pts` or `buffer`), `lateMs`, `shownAt`, `clock` (AVPlay's `getCurrentTime`).
- **DVB subtitles** (`js/engine/dvbsubs.js`, `js/dvbsub/dvbsub.js`; ETSI EN 300 743). Shown by
  `js/engine/subtitles.js` like the teletext ones, by the same `subtitleDue()`.
  - *The list* is the PMT's, with the subtitling types 0x10–0x15 and 0x20–0x25 (for the hard of
    hearing); `text` comes from the relay service ([`streams[].subtitles[].text`](service-interface.md#get-facts)).
  - *The stream* is read from [`/subs.ts`](service-interface.md#get-substs) while DVB subtitles are chosen; one that
    breaks off is opened again as the teletext's is. The decoder runs in the page.
  - *Decoded:* pages, regions, colour tables, objects of 2, 4 and 8 bits per pixel with their map
    tables, the display definition with its window, all page states, display sets over several
    PES packets. *Left out:* objects coded as characters (not seen on any channel), the progressive
    coding (subtitling types 0x16 and 0x26, not offered), 3D disparity, the alternative colour
    table for HDR. They are skipped and counted (`stats.unsupported`).
  - *Damage:* a display set with an error or a lost packet is dropped; its time stamp still ends
    what is on the screen, and the next set that stands for itself is shown (page state
    "acquisition point" or "mode change"). The regions of a page may cover 1920 × 1080 pixels and name
    4096 objects in all, and the work on one set is limited; more counts as damage. A loss that leaves no
    time stamp may have been the set that clears the screen: the newest picture then goes after
    `config.subsMaxMs` if its page time-out is longer. The packets without payload that Das Erste HD and
    ZDF HD send about twice a second between subtitles show such a loss at once; without them (TV5MONDE) it
    shows with the next subtitle.
  - *Timing:* they arrive 1.8–5.6 s before their picture. While `subtitleDue()` has no time stamp to
    go by, it adds `config.subsDvbLeadMs` as well and is asked again every
    half second. A picture sent again changes nothing. One that nothing follows goes after the page
    time-out the broadcaster sends with it, counted from the last copy. At most 50 pictures or 4 MB wait; the oldest go first.
  - *Cost,* Node on the PC, recordings of three channels: 0.2–0.5 ms for a visible display set, the
    very first 2.4 ms; a picture handed on has 12–86 KB; the decoder holds 0.35 MB (Das Erste HD,
    ZDF HD) or 0.7 MB (TV5MONDE) while it runs. Not measured on the TV.
  - `snapshot().dvbSubtitles` (`null` before the first use): `channelId`, `tuneId`, `page`, `pid`, `ended`,
    `reading`, `opens`, `bytes`, `decodeMs`, `maxChunkMs`, `errors[]`, and `stats`: `pes`, `sets`, `pictures`,
    `dropped`, `objects`, `unsupported`, `waited` (sets before the first that stands for itself).
    What was shown when is in `snapshot().subtitles`, as for teletext.
- **`setFormat`.** `place` takes the stage's part in everything below: the rectangles of `setDisplayRect`,
  also of a player opened later, lie inside it. The `area` of DVB subtitles stays that of the whole stage.
  0 Automatisch: `PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO` (AVPlay follows the
  stream's DAR/PAR) on the full screen; with `config.autoDisplay = 'rect'` instead
  `PLAYER_DISPLAY_MODE_FULL_SCREEN` inside a rectangle computed from the service's DAR (4:3 →
  1440×1080 centred). 1 16:9: `PLAYER_DISPLAY_MODE_FULL_SCREEN`. 2 Zoom: `setVideoRoi` where
  the device has it; otherwise shown as Automatisch. The test TV (LS03B) does not have it
  ([samsung-tizen.md](samsung-tizen.md)), and `setDisplayRect` rejects negative values, so
  there Zoom looks like Automatisch.
- **Hide and return.** On `visibilitychange` to hidden the engine stops at once (the service
  request goes first, sent inside the handler; no timer), also without a `stop` from the
  interface; on return it tunes the last channel again right after the visibility handlers
  (`resumeDelayMs` 0) unless the interface sent `stop` or `tune` meanwhile. What the handler did
  is kept in `snapshot().visibility` (`[at, 'hidden' | 'visible', what, ms the handler took]`,
  the last 12).
- **Network loss.** The engine listens to Samsung's Network API
  (`webapis.network`: `isConnectedToGateway()`, `addNetworkStateChangeListener` with
  `GATEWAY_CONNECTED` 4 and `GATEWAY_DISCONNECTED` 5; privilege `network.public`, declared), or,
  without it, to `navigator.onLine` and the `online`/`offline` events. It never stops a stream on
  the platform's word alone: `NETWORK_DOWN` comes when the platform reports no network and the
  service reports no data (a stall, `NO_DATA`) or cannot reach the box (`BOX_UNREACHABLE`); an
  error of those two that is on the screen when the platform reports the loss is sent again as
  `NETWORK_DOWN` (with `state error`). While the network is down the platform is asked every
  `netPollMs` (2 s); `netResumeDelayMs` (1.5 s) after it is back (event or poll) the engine tunes
  the channel again by itself (`state tuning`, the interface clears the message), unless a
  `tune` or `stop` came in between or the page is hidden (then the return tunes it). Without a
  platform API a loss stays `NO_DATA` / `BOX_UNREACHABLE`. Tested on the PC with fakes only;
  a network loss has not been tried on the TV.
- **Service watchdog.** `GET /ping` every 3 s; two failed pings or 12 s without an event line
  count as a dead service: `state tuning` is sent, then the player is closed, the service is
  launched again and the current channel tuned again with the same `svcTune` and buffer. No
  answer for 15 s ends the tune with `BOX_UNREACHABLE`.
- **A service that ends itself** (`POST /quit`, its idle exit) says so on its event stream
  (`state idle`, reason `shutdown: ...`). On the TV it may go on answering for about a second
  with its old `startedAt` (`/ping`, `/status`, and a new `/events` whose `hello` is in state
  idle "shutdown") before its connections fail ([measurements.md §8.4](measurements.md#84-the-service-ends-itself)).
  The engine takes the shutdown, from the state event or from such a hello,
  as the start of a lost service, never as the end of the tune: `state tuning`, no event stream
  to the ending service, its old `startedAt` does not count as an answer; once it is gone (a ping
  without an answer at least `serviceEndWaitMs` after the shutdown, or `serviceEndMaxMs` in any
  case) a new one is launched at once and the current channel tuned again, as above.
  `engine.real.service.ending()` is `{ at, why }` meanwhile; its `snapshot().endings` keeps the
  last ones (`goneAfterMs`, `how`, `oldAnswers`).
- **Early service start.** On the TV (`tizen.application` and `webapis.avplay` present, not
  `?engine=mock`, `config.earlyStart` not `false`) `js/engine.js` launches the relay service
  when it loads, before the page has booted (`FTV.engineEarly = { at, launch }`); the first
  `createEngine` takes that launch instead of pinging and launching itself. Launching a service
  that runs already is harmless (it only logs). The engine itself starts the service when it is
  created (synchronously), not after a timer.
- **Options** (`config`, also changed from the next tune on with `engine.real.configure`):

  | key | default | meaning |
  |---|---|---|
  | `bufferMs` | `{ fast: 1000, stable: 2000 }` | AVPlay's buffer (`setBufferingParam`, `PLAYER_BUFFER_FOR_PLAY` and `PLAYER_BUFFER_FOR_RESUME`, in seconds): a number, or one per profile (`init.profile`; an unknown profile takes `fast`). Kept within 1000–10000 ms. AVPlay takes whole seconds (an unsigned long since Tizen 6.0); a value such as 1500 is tried and, when refused, the next whole second is used (`current().buffer.fallback` says so). Samsung's reference asks for at least 4 s; the test TV takes 1 s and 2 s. The one place for AVPlay's buffer; the interface's setting "Puffer" arrives as `init.bufferMs`. |
  | `svcTune` | `{ psi: 'pat', latm: 'adts', text: null }` | Options of every `POST /tune` ([service-interface.md](service-interface.md#post-tune)): `psi` `box` \| `pat` \| `patpmt`, `latm` `pass` \| `adts` \| `adts2`, `text` `pass` \| `drop` (teletext and subtitle PIDs left out of the player's stream); `null` = the service's default (`box`, `pass`, `pass`). `psi: 'pat'`: AVPlay finds no programme behind the 32nd of a PAT; with a PAT that names the tuned programme alone such stations play ([measurements.md §5.4](measurements.md#54-radio-stations-that-do-not-play)). `latm: 'adts'`: radio sound (AAC-LATM) plays through AVPlay only rewrapped ([measurements.md §5.1](measurements.md#51-radio-sound-latm-passed-on-or-rewrapped-as-adts)); channels without LATM are not touched. Unknown values are left out (and logged once). `configure({ svcTune })` merges, `svcTune: null` resets all three to `null`. |
  | `minTuneGapMs` | 2000 | Least time between two tune requests to the service, to protect the box ([fritzbox.md §5](fritzbox.md#5-changing-channels-the-box-restart-and-the-2-second-rule); 2 s apart was run on the TV, [measurements.md §3.6](measurements.md#36-channel-changes-2-s-apart); nothing below has been tried). Values below 2000 count as 2000 (`FTV.ENGINE_LIMITS.minTuneGapMs`); `null` = the default. The interface has no setting for it. The service keeps a gap of its own (at least 1500 ms; 2000 ms on the TV). |
  | `retryPrepare` | 1 | Players opened again on the open session after a failed prepare (0–3). |
  | `earlyStart` | `true` | Launch the service when `js/engine.js` loads (above). Read from `FTV_ENGINE_CONFIG` only. |
  | `prepareTimeoutMs` | 7000 | AVPlay's `prepareAsync` without a callback for this long counts as a failed prepare. |
  | `runTimeoutMs` | 4000 | AVPlay's clock not moving this long after `play()` counts as a failed stage. |
  | `tuneLimitMs` | 16000 | Every tune that has not played this long after its `POST /tune` ends with an error (above). |
  | `tuneTimeoutMs` | 15000 | One `POST /tune` without an answer. |
  | `serviceLostFailMs` | 15000 | A tune whose service stays away this long ends with `BOX_UNREACHABLE`. |
  | `resumeDelayMs` | 0 | After the page is visible again, the last channel is tuned this much later; 0 = right after the visibility handlers (a microtask), without a timer: the page's timers are late right after the return. |
  | `serviceEndWaitMs`, `serviceEndMaxMs` | 1500, 5000 | A service that said it ends: gone at the first ping without an answer this long after it said so; counted as gone after the second value in any case. |
  | `netPollMs`, `netResumeDelayMs` | 2000, 1500 | Network loss: the platform asked this often while down; the channel tuned again this long after it is back. |
  | `pingMs`, `eventsSilentMs`, `startTimeoutMs` | 3000, 12000, 8000 | The service watchdog: `GET /ping` this often; an event stream without a line this long counts as a dead service; how long a launched service may take to answer. |
  | `tables`, `tablesReadMs` | `true`, 11000 | Read the programme data from `/tables.ts` after a tune, and for how long (also per multiplex of a sweep): a multiplex repeats the programmes of the next days about every 10 s ([programme-data.md](programme-data.md)). |
  | `keep`, `keepLoadMs`, `keepEveryMs` | `true`, 1500, 300000 | The programme data kept across starts: on or off; how long the start waits for the kept data; a new copy is stored at most this often. |
  | `sweepSlackMs`, `sweepMaxFails` | 6000, 3 | A sweep's multiplex whose reading has not ended this long after `tablesReadMs` counts as failed; the sweep ends after this many failures in a row. |
  | `teletextNotifyMs`, `teletextRetryMs`, `teletextRetries` | 200, 1000, 3 | Teletext: at most one `teletext` message in this time; a broken stream is opened again this much later, this many times in a row. |
  | `subsLag` | `'holds'` | Subtitles after a gap in the stream: `'holds'` or `'clock'` ("Subtitles" above). |
  | `subsTrimMs`, `subsMaxMs` | 0, 20000 | Subtitles: added to the moment one is shown (+ later, − earlier); one that nothing clears goes after this time (DVB subtitles: after their page time-out, but not later than this once packets were lost). |
  | `subsDvbLeadMs` | 3500 | DVB subtitles arrive about this long before their picture; used only while the time stamps do not say it. A rough value: the middle of the 1.8–5.6 s measured. |
  | `findBox`, `findAfterMs` | `true`, 2500 | The search for the box when the lists do not come; with no address entered it starts this long after the list request. |
  | `listMaxBytes` | 1048576 | A channel list larger than this is not taken (`NO_CHANNEL_LIST`). |
  | `serviceKey` | `'auto'` | The page's key for the relay service: `'auto'` = the app's key on the TV, none elsewhere; a string = that key; `null` = none. |
  | `autoDisplay` | `'avplay'` | Picture format "Automatisch": `'avplay'` = AVPlay's automatic aspect ratio, `'rect'` = full screen inside a rectangle computed from the service's DAR (`setFormat`, above). |
  | `defaultBox` | `192.168.178.1` | The box address used for `init { box: '' }` (the FRITZ!Box factory default). |
  | `tablesVia`, `eventsVia` | `'worker'`, `'fetch'` | Who fetches the tables stream (`'page'`: the page reads, the worker parses), and how the event stream is read (`'xhr'` is the other way). |
  | `useWorker` | `true` | Run `channel_core` in a worker. |
  | `epgTickMs` | 30000 | How often the engine checks for programmes that have ended. |
  | `ownVisibility` | `true` | The engine watches `visibilitychange` itself; `false`: it does not. |
  | `debug` | `false` | Also write the engine's log to the console. |

- `deps` (all optional): `env` (the global object to read `tizen`, `webapis` and the rest from),
  `mono` (a monotonic clock), `keep` (the store of the kept programme data), `config` (merged over `FTV.ENGINE_DEFAULTS` and the global
  `FTV_ENGINE_CONFIG`: the options above, and `serviceBase`, `serviceAppId`, `listBase`,
  `workerUrl`, `wasmUrl` for test pages),
  `now`, `perf` (a clock for the decoding time, default `performance.now`), `setTimeout`, `clearTimeout`, `doc`, `tizen`, `avplay`, `Worker`, `raf`, `onError`,
  `wasm`, `early` (a launch made beforehand, `{ at, launch }`; default `FTV.engineEarly`),
  `network` (default `webapis.network`; `null` = none), `navigator`, `win` (the `online` and
  `offline` events; default the page's window).
  `engine.real` holds diagnostics (`snapshot()`, `log()`, `current()`, `lastStats()` – the
  service's last `stats` event as it came –, `channels()`, `close()`, and the parts `config`,
  `service`, `player`) and, for test pages, `configure(patch)` (`{ bufferMs, svcTune, minTuneGapMs, retryPrepare }`, each
  optional, from the next tune on; returns `options()`) and `options()` (the values the next
  tune would use, after the clamps). They are not part of the message contract; the app's
  interface does not call them.

## Mock engine

`FTV.createMockEngine(deps)` (file `js/engine.mock.js`, also `require`-able in Node; for the
PC and the tests, not in the package). `deps` may inject `now()`, `setTimeout`, `clearTimeout`, `random()` (and `onError(e)` for
exceptions thrown by handlers) and `logos` (the logo names; `null`: none). The returned object has `send`, `on`, `off`, `teletext`, `reset` (done after 0.6 s) and `mock`.
It takes every message of the table above (`setFormat` without doing anything: its picture is
an element the interface scales) and throws on a type it does not know, where the real engine
logs and goes on; its `stats.bufferMs` is the real engine's default for the profile, or the
setting. `test/engine.mock.test.js` holds both against `js/engine.js`. The object's parts:

| call | effect |
|---|---|
| `mock.scenario('busy')` | `error TUNERS_BUSY` + `state error`; the next `tune` works again |
| `mock.scenario('nodata')` | `error NO_DATA` + `state error`, as after a long stall; the next `tune` works again |
| `mock.scenario('format')` | `error UNSUPPORTED_FORMAT` + `state error`, with a detail as the real engine words it; the next `tune` works again |
| `mock.scenario('gone')` | the box is away until the next call: `error BOX_UNREACHABLE` + `state error` for what plays, every `tune` fails after 3 s and every `loadChannels` with `BOX_UNREACHABLE` (returns the new on/off value) |
| `mock.scenario('net')` | `error NETWORK_DOWN` + `state error`, re-tunes the last channel after 3.5 s |
| `mock.scenario('list')` | `error NO_CHANNEL_LIST`; playback continues |
| `mock.scenario('enc')` | same as a `tune` of channel 28 (scrambled), sent inside the engine. A store that did not ask for this channel ignores the answers as stale, so harnesses use `store.zapTo(<id of an encrypted channel>)` instead |
| `mock.scenario('loss')` | toggles growing `stats.rtpLoss` (returns the new on/off value) |
| `mock.scenario('stuck')` | toggles a relay service that does not confirm `engine.reset()` (returns the new on/off value) |
| `mock.reset()` | clears timers, programme knowledge, loss and playback; handlers stay |
| `mock.channels()` | the visible channel table (for harnesses) |
| `mock.snapshot()` | internal state for tests and the dev harness |

The data is made up: 29 TV channels over multiplexes A–H, three SD
duplicates (101–103, multiplex S, listed only with separate lists), eight radio channels
(201–208, multiplexes R and Q), channels 28 and 29 encrypted. With separate lists the `sd`
list is 18–27 plus 101–103; a real engine numbers the second list from 101
as described above. Tune delay is 480 ms on the same multiplex, 880 ms otherwise, plus up
to 380 ms jitter, plus 450 ms with profile `stable`. Programme data per multiplex goes
`none` → `pf` → `full`: tuning a channel makes its multiplex `full`, and for multiplexes
A–D the others become `pf`. A sweep step takes 900 ms per multiplex.

Teletext follows [Teletext](#teletext) with a small service of sample pages, encoded as lines and
decoded by the app's decoder: one page every 150 ms, over and over, with the clock running in
the header. It has the pages 100 (contents, links in the text and on the colour keys), 101 and
102 (news), 150 (a subtitle page), 170 (three subpages), 200 (flashing), 300 (concealed text)
and 400 (colours, mosaics, double height). Page 100 names page 899, which never comes. ZDF HD (channel 2)
and arte HD have a page more for each topic and TOP tables with 7 blocks and 10 groups. TELE 5
(channel 27) and the radio channels have no teletext (`tracks.teletext: false`, state `none`).

Radio text: Dlf, Dlf Kultur, WDR 2, 1LIVE, BAYERN 3 and NDR 2 NDS send sample texts (plain ones, one with
umlauts, and title with artist), the first 0.6 s after `playing`, then in turn every 20 s; the
other two radio channels send none.

Subtitles: the TV channels with teletext, except ZDF HD and arte HD, offer page 150, whose text appears, changes and is
cleared in a loop of 12.5 s once it is chosen, each announced by `subtitleNext` 1.5 s earlier. ZDF HD (channel 2) and arte HD name no page. arte HD's
three (150, 151 and 888, of which one has carried text, `text`) and ZDF HD's 777 turn up
1.2 s after the picture (`tracks` with `update: true`). KiKA HD (channel 5) also has DVB subtitles,
"Deutsch" and "Deutsch · für Hörgeschädigte": the first come and go in a loop of 10 s, made as a display set and decoded
by the app's decoder, the second never have text.
