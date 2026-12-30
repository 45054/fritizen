# Interface store and key router

The contract of the interface's logic: the store, its state and selectors, the key table and
router, the boot options, and what is kept between runs. `js/state.js` (`FTV.createStore`)
holds the whole interaction logic of the interface: state, remote-control key router, timers.
It has no DOM access; the renderers that draw its state are described in
[ui-dom.md](ui-dom.md). `js/keys.js` (`FTV.keys`) turns DOM key events into the store's key
names. `js/store.js` (`FTV.store`) is what is kept between runs (section "What is stored");
`js/state.js` needs it and must be loaded after it. All are classic scripts under the global
`FTV` and also `require()`-able in Node. Everything about channels, playback and programme
data goes through the injected engine ([engine-interface.md](engine-interface.md)).

## Creating the store

```js
const store = FTV.createStore({
  engine,                       // { send, on, off }, see engine-interface.md          (required)
  now: () => Date.now(),        // ms                                                  (default Date.now)
  setTimeout, clearTimeout,     // injectable for tests                                (default globals)
  storage: { get(k), set(k, v) },   // JSON-compatible values, synchronous; default: in memory
                                // (the page uses FTV.store.create over localStorage, see "What is stored")
  exitApp: () => {},            // called when the user confirms exit; may return false (see below)
  reset: () => Promise,         // the reset (js/reset.js): { failed: [id] }, see "Reset"
  reload: () => true,           // loads the page again; false when that failed
  settings: { buffer: 1 }       // optional defaults for `set` (stored values win)
});
store.start();                  // registers engine handlers, sends init + loadChannels
```

Storage keys, shapes and the re-mapping rule: section "What is stored". `deps.storage` gets and
returns plain JSON values; the real one serialises.

## Methods

| method | meaning |
|---|---|
| `getState()` | Current state. Read-only. A new object is created on every change; unchanged state keeps its reference. |
| `subscribe(fn)` -> unsubscribe | `fn(state, prevState)`, called synchronously, once per press / engine message / timer (changes inside one action are batched). |
| `press(key, held)` | Key name: `up down left right ok back info guide list red green yellow blue chup chdown prech d0..d9 exit diag`. What a key does is looked up in the key table (section "Key table and router"). `diag` (desktop `d`, Tizen Teletext, or INFO held 1.5 s) switches the technical information page and toasts "Technische Infos an/aus". `held = true` for auto-repeat of a zap key. Unknown keys do nothing. |
| `keyUp(key)` | Key released. Ends a held zap key: tunes the channel shown in the infobar. |
| `start()` | Sends `init`, `loadChannels`; when `channels` arrives, tunes the stored last channel (found again by id, else by name, see "What is stored"), or the first channel. |
| `destroy()` | Clears all timers, removes the engine handlers and subscribers. |
| `setVisible(bool)` | `false`: app went to background, sends `stop`, `phase` becomes `idle`. `true`: re-tunes the tuned channel and shows the infobar; when a `channels` message that came while hidden left no tuned channel in the list, tunes the channel in the infobar (`cur`). |
| `tick()` | Sets `now` and re-arms the minute timer from the new time (timers may have been held back while the app was hidden). The minute timer also runs by itself. |
| `zapTo(id)` | Tune a channel as if chosen by the user (infobar shown). |
| `setLogos(patch)` | The logo loader's result (`js/logos.js`): `{ key: { u, s, p } }` merged into `state.logos`; no change, no new state. |
| `setBox(text)` | Set the box address (the address entry calls it; `''` = the factory address), sends `init`; sends `loadChannels` too if the address changed or no list is loaded yet. |
| `tabs() tabLabel(t) tabSource(t) visible() listFor(tab) zapList() zapListTab() epgList() programmes(ch, n) chanRows() chanIndex() subtitle() setRows() setIdx(key) screen() resetView() menuRows() pickMatch() addrCheck()` | Selectors bound to the current state; see below. |

The same selectors exist as pure functions on `FTV.selectors` (first argument: a state), so a
renderer can compute from the state it received: `FTV.selectors.listFor(state, 'fav')`.
`FTV.fmtTime(ms)` gives `HH:MM` (local time).

`exitApp`: when given, confirming the exit dialog (OK on "Beenden") sends `stop`, sets
`phase: 'off'` and calls `exitApp()`. The remote's Exit key (10182) only opens the exit dialog;
the held Back of the Samsung Smart Remote ends the app through the TV itself, which the
store sees as `setVisible(false)`. When not given (browser harness), `exited`
becomes `true` and the renderer shows the "exited" screen; any key then restarts playback.
If `exitApp()` throws or returns `false`, `exited` becomes `true` at once; if the app is still
visible (`setVisible(false)` not called) `TIMINGS.EXIT_WAIT` (3 s) later, too. So a TV on which
the exit call does nothing shows the exited screen instead of a black one. Any key pressed while
the exit is pending restarts playback like a key on the exited screen, and so does a return to
the foreground (`setVisible(true)`). `phase: 'off'` lasts only until the engine answers `stop`
with `state {phase: 'idle'}`.

## Boot options and the platform layer

`js/main.js` creates the store and connects everything (`FTV.boot(opts)`, automatic on
DOMContentLoaded unless the URL has `boot=0`):

```js
FTV.boot({
  doc, engine, store,           // defaults: document, FTV.createEngine() or the mock, a new store
  storeDeps: {},                // extra createStore deps (merged over engine and exitApp)
  attachKeys: true,             // FTV.keys.attach(document, store)
  start: true,                  // store.start()
  platform: FTV.platform,       // false = none; or an object with the same functions
  raf: requestAnimationFrame    // render scheduler; false = render every change at once
});
// The store is created with `storage` = FTV.store.create over the page's localStorage when the page is
// the real document (not with a `store` or a fake `doc` passed in). `?storage=memory` in the page
// URL keeps everything in memory instead (a harness run that must read and leave nothing).
// `logos`: true / false = the page may load channel logos (from the source the setting names) or not; without it: the page URL's `logos=1|0`,
// then `window.FTV_LOGOS`, then "on a TV" (so no PC page loads from the internet unasked).
// returns FTV.app = { store, engine, renderers, flush(), destroy(), logos }
// FTV.app.logos = { enable(o), stats(), lastError(), pinning(on) }: switch loading on for this
// run (o.mirror: a copy of the logo server's files beside a PC page, also
// window.FTV_LOGO_MIRROR), the loader's counters and the last candidate
// without an answer (docs/logos.md), and whether the loader keeps its pictures in memory (it
// does; a page that sets window.FTV_LOGO_PINNING = false before the boot starts without, for
// the measurement dev/q1).
```

Renderers run once at boot and then at most once per animation frame (all store changes
before the frame are drawn together; `FTV.app.flush()` draws a pending change at once). See the
header of `js/main.js` for the renderer contract.

`FTV.platform` (`js/platform.js`) is the only place with `tizen.*` / `webapis.*` calls. In a
desktop browser every function is a no-op. `FTV.boot` uses it like this:

| call | when | what it does |
|---|---|---|
| `init()` | first, before the store exists | registers the remote keys of `FTV.keys.TIZEN_KEYS` that `tizen.tvinputdevice.getSupportedKeys()` lists; returns `{ available, registered, missing, failed, ... }` |
| `getExitApp()` | when creating the store | `exitApp` for the store on a TV (`tizen.application.getCurrentApplication().exit()`; returns `false` when that threw), `undefined` without Tizen, so the harness keeps its exited screen |
| `attach(store, doc)` | after the renderers | `visibilitychange` → `store.setVisible(!doc.hidden)` and, on return, `store.tick()`; screensaver off while the app is in the foreground in phase `tuning`, `waitPsi`, `waitKeyframe`, `playing` or `paused`, given back otherwise; returns `detach()` |
| `report()` | any time | what was detected and done (keys, screensaver calls, exit calls), JSON; read by `dev/tv-probe.js` |
| `readSystem(cb)`, `watchSystem(cb)` | by `js/ui/diag.js` while the technical page is shown | `cb({ cpuPct, freeMemMB })`: the TV's processor load (percent, `tizen.systeminfo` `CPU`) and free memory (MB); a value is null when unknown, all null without `tizen.systeminfo` (desktop). `watchSystem` reads now and then every 3 s (not while `document.hidden`), returns `stop()` |
| `reload()` | the store's `reload` (end of the reset) | `location.reload()`; returns `false` when that threw |
| `exit()`, `setScreenSaverOff(bool)`, `registerKeys(names)` | | the single steps, each returning what happened |

## State

Renderers must tolerate `tuned === null` / `cur === null`
(before the first `channels` message).

| field | type | meaning |
|---|---|---|
| `cur` | id or null | Channel shown in the infobar (may run ahead of `tuned` while zapping). |
| `tuned` | id or null | Channel the engine was last asked to play. |
| `prev` | id or null | Channel before `tuned` (for "last channel"). |
| `browse` | id or null | Preview channel when arrow keys browse the infobar (`set.arrowZap` off). |
| `zapTab` | tab | The list chosen for CH/arrow zapping: `all hd sd fav radio`. Always one of `tabs(set)`. Set by OK in the channel list (the tab the channel was chosen in, when that list holds more than one channel). When a favourite is removed while it is `fav` and fewer than two favourites are left, it goes back to `all` (separate lists: `hd`/`sd` by the tuned channel); in the favourites editor that is looked at when the editor closes. The list actually used is `zapListTab()` (section "Selectors"). |
| `phase` | string | Engine phase (`idle tuning waitPsi waitKeyframe playing paused error`) plus `off` after exit. The store sets `tuning` itself when it sends `tune`. Video is shown for `playing`. Renderers treat `tuning`, `waitPsi` and `waitKeyframe` alike as "tuning in progress". `phase` changes only through `state` messages and the store's own `tune`/`stop`/exit; an `error` message does not touch it. |
| `zap` | `{ ms, same, method }` | From the `firstFrame` of the current tune (`same` = `sameMux`). Every tune resets it to `{ ms: 0, same: false, method: '–' }` (diagnostics show "–"). |
| `loss` | number | `stats.rtpLoss`; 0 after a new tune. |
| `osd` / `osdExt` | bool | Infobar visible / extended (programme description; only while browsing). Both are false under the overlay `chan`, which shows the infobar with the description itself: no timer runs then. |
| `overlay` | null, `menu`, `list`, `favedit`, `epg`, `chan`, `ttx`, `pick`, `settings`, `addr`, `about`, `help`, `exit`, `reset` | Open overlay. `favedit` is the favourites editor: the channel list's panel with `listTab` `edit`, where OK sets or removes the star. `chan` is the channel menu, `ttx` the teletext screen. |
| `menuRow` | 0..9 | Menu row (index into `MENU`); 0 whenever the menu opens. |
| `pick` | null or `{ digits, pos }` | Channel number chosen with the arrow keys: `digits` three characters (`'012'`), `pos` 0..2 the selected digit. Set while `overlay === 'pick'`. |
| `addr` | null or `{ digits, pos }` | The FRITZ!Box address being entered: `digits` twelve characters, three per part of the IPv4 address (`'192168178001'`), `pos` 0..11 the selected digit. Set while `overlay === 'addr'`. |
| `helpPage` | index | Page of the key help (`HELP_PAGES`); 0 whenever it opens. |
| `listTab` / `listCur` | tab / index | Channel list tab (`edit` in the favourites editor) and cursor index into `listFor(listTab)`. |
| `favs` | `{ id: true }` | Favourites. |
| `digits` | string | Direct-entry digits (max 3). |
| `chanRow` | `ttx subs read audio format fav` or `''` | Channel menu: the row chosen or asked for, by its key, because rows come and go with the tracks. The row in focus is `chanIndex()`. |
| `ttx` | null or `{ view, status, dark, page, found, focus, bar, entry, toc }` | The teletext screen; set while `overlay === 'ttx'`, a new object whenever something about it may be new. `view`: the `FTV.ttx.Viewer`, which changes in place ([engine-interface.md](engine-interface.md#teletext)); `status`: the engine's `wait`, `on`, `none` or `error`; `dark`: flashing letters are off at the moment; `page` the page number, `found` whether it has been received; `focus`, `bar`: the viewer's; `entry`: null or `{ digits, pos }`, the page number being entered; `toc`: null or `{ block, group }`, the place in the overview. |
| `subtitle` | null, `{ chr, att }` (a teletext page) or `{ width, height, area, regions }` (DVB) | What the chosen subtitles show (`subtitle` messages, [engine-interface.md](engine-interface.md#subtitles)). Whether it is drawn: `subtitle()`. |
| `read` | null or `{ back, ago, auto, was }` | "Mitlesen" is open (below): `back` the `id` of the cue read back, 0 = the text runs along; `ago`: how many seconds ago that one was said; `auto`: the store chose the subtitles; `was`: they were on before it opened. |
| `said` / `soon` | cues / cue or null | The subtitles shown on this channel, the newest last (at most 80, and 8 MB of pixels), and the next one. A cue: `{ id, n, at, ended, whole, lines, picture }`: `lines` `[{ c, text }]` is what it added to the one before (`js/readalong.js`), `c` the teletext colour; null with a DVB `picture`. Filled while subtitles are on. |
| `opts` | `{ audio, subs, format }` | What the channel menu has set, an index each. `subs`: 0 = off, i = `tracks.subs[i-1]`. `audio`/`subs` go to 0 on every tune and every `tracks` message without `update`; what was chosen for this channel is then selected again ("Subtitles" below); `format` (0 Automatisch, 1 16:9, 2 Zoom) is local, the renderer applies it. |
| `radiotext` | null or `{ text, title, artist }` | What the tuned radio channel sends as text (engine message `radiotext`, only for the tuned channel); null = none. A tune and hiding the app set it to null. |
| `setRow` | 0..10 | Settings row (index into `setRows()`; the last one, "Über Fritizen", opens the overlay `about`, the one before it, "Zurücksetzen", the overlay `reset`). |
| `set` | `{ box, separate, netOrder, radio, logos, arrowZap, buffer, diag, readDvb, readAhead, readSize }` | Settings. `readDvb` ("Mitlesen"): false = it takes teletext before DVB subtitles (default), true = DVB first. `readAhead`, `readSize` (0..3): "Mitlesen" shows the next subtitle early, and the size of its letters; set there, not in the settings. `netOrder` ("Reihenfolge"): false = the box's order, true = the operator's channel numbers. `logos` ("Senderlogos"): 0 = none is shown and none is loaded (default), 1 = the box maker's, 2 = the picons collection. `buffer` ("Puffer"): 0, 1, 2 = 1, 2, 3 s. It goes to the engine with `init` (`bufferMs`). `box`: address text, `''` = default. `diag` ("Technische Infos", the technical page): off by default. |
| `epgTab` | a tab id | Guide: the list it shows. Set when the guide opens (`zapListTab()`, or the first list that holds the tuned channel when that one does not); ◄ in the guide changes it. |
| `epgPane` | bool | Guide: the keys act in the programmes of the channel (after ►); false whenever the guide opens. `screen()` is `epgprog` then. |
| `epgCur` / `epgProg` | index | Guide: channel cursor (index into `epgList()`), programme cursor (clamp to `programmes(ch, 8).length - 1` when rendering; 0 while the keys act in the channels). |
| `sweep` | null or `{ index, total, mux, reason }` | Running sweep ("Programmdaten laden", [programme-data.md](programme-data.md)), from `sweepProgress` (`done: false` = the engine is now reading multiplex `index`, 0-based, of `total`). The menu row `sweep` closes the menu and sends `sweep { action: 'start' }` (not while one runs); nothing is set until the engine answers. The final message has `done: true`: `sweep` becomes null and a toast appears, "Programmdaten geladen" (`index === total`), "Programmdaten nur zum Teil geladen" (`index < total`: the engine ended it with multiplexes left) or "Programmdaten sind aktuell" (`total === 0`, nothing was due). Back in the plain picture while one runs (after a number entry or the browse preview is ended) sends `sweep { action: 'stop' }`, sets `sweep` to null and shows "Laden abgebrochen – was gelesen ist, bleibt"; the menu does not open then. A sweep ended from outside sends no `done`; a new tune sets `sweep` to null. |
| `error` | null or `{ code, title, text, hint, buttons, list, detail }` | Error to show. `buttons`: what the message offers, in the order on the screen (`retry`, `settings`, `exit`; may be empty). `list`: it is about the channel list, not about a tune. `detail` is the engine's technical text (technical page and a line of the error box while "Technische Infos" is on; the texts in the box itself are plain German). |
| `errSel` | index | The chosen button of the message (index into `error.buttons`); 0 with every new error. |
| `retryIn` | seconds | Until the store tries again by itself; 0 = no countdown runs. |
| `exitSel` | 0 / 1 | Exit dialog button: 0 cancel, 1 exit. |
| `resetSel` | 0 / 1 | The question of the reset: 0 "Abbrechen" (whenever it opens), 1 "Zurücksetzen". |
| `reset` | null or `{ phase, failed }` | The reset was confirmed: `run` (going on), `failed` (`failed`: ids of what is left, `settings epg logos service`), `stay` (done, but the page was not loaded again). From then on the state changes only here. |
| `exited` | bool | Exited screen (only without `deps.exitApp`). |
| `lastError` | null or as `error` | The last error message since a channel played, also after its box was closed; null with the phase `playing`. For the technical page's row "Meldung". |
| `toast` | string | Toast text, `''` = none. Disappears after 2.6 s. |
| `now` | ms | Clock; refreshed at every minute boundary. |
| `channels` | `{ id: Channel }` | All channels of the last `channels` message. |
| `order` | null or `{ applied, numbers, unread, loaded? }` | `order` of the last `channels` message; null with the box's order. `loaded: true`: the list was asked for by the end of a sweep. The description of the row "Reihenfolge" says from it why the numbers are not used yet. |
| `logos` | `{ key: { u, s, p } }` | The logos the loader has made, by a channel's first candidate URL at the chosen source (`ui.logoUrls(state, channel)[0]`): `u` the picture's URL (`''` = the server has none or did not answer, the short name stays), `s` the same picture in the size of a list row's tile (`''` = none, the large one serves), `p` true = it needs the light tile. Not stored by the store; the loader keeps its own cache. Renderers use `ui.setTile` ([ui-dom.md](ui-dom.md)). |
| `lists` | `{ all, hd, sd, radio }` | Channel ids per tab as delivered. Favourites are not stored here; use `listFor('fav')`. |
| `epg` | `{ id: { status, events } }` | Latest `epg` message per channel. Use `programmes()` rather than reading it directly. |
| `tracks` | the `tracks` message or null | For the tuned channel; null after each tune until the engine sends it. |
| `stats` / `signal` | message or null | Latest `stats` / `signal`; null after each tune. `stats` may carry optional fields, shown on the technical page and "–" when missing: `pauses100`, `maxPauseMs` (delivery pauses over 100 ms), `holds`, `holdMs` (player holds and their total time), `bufferMs`, `svcCpuPct`, `svcUp` (seconds), `restarts` (relay service). |

## Selectors

- `tabs(set)`: `['all'|'hd','sd'?, 'fav', 'radio'?]`. `tabLabel`: Alle Sender / HD / SD / Favoriten / Radio. `tabSource`: file name shown in the list header.
- `visible()`: all channels of the current tabs, no duplicates, no favourites tab (used for number entry).
- `listFor(tab)`: Channel objects of a tab; `edit` (the favourites editor) is `visible()`. `zapListTab()`: the tab ▲ ▼ go through and the guide opens on: `zapTab` while that list holds more than one channel, else the first tab. A list of one channel is nothing to go through, so a single favourite never locks the user in. `zapList()`: its channels. The infobar's status line ("Liste: Favoriten") names the tab when it is not "Alle Sender". `epgList()`: the channels of the guide's own list, `listFor(epgTab)`.
- `programmes(channelOrId, n)`: upcoming programmes (`end > now`), at most `n`; `[]` for scrambled channels (`enc`) and unknown data. Status via `FTV.selectors.epgStatus(state, ch)` (`none`/`pf`/`full`).
- `chanRows()`: `[{ key, label, values, at, opts }]`, the rows the channel shown (`cur`) has a use for: `ttx` (with `tracks.teletext`, not in the phases `idle`, `paused`, `error`, `off`; `values` null: it opens something), `subs` (with subtitle tracks: `Aus` and one choice per track in the order of `tracks.subs`, but those that have carried a subtitle since the tune first, then the others, marked "noch kein Text"; named by its `label`, a teletext page by its language alone (the track's `langName`) when no other track has the same one; without `Aus` while "Mitlesen" is open), `read` ("Mitlesen", with `subs`, in the phases of `ttx`, not for radio), `audio` (with more than one track), `format` (not for radio), `fav`. `at`: the current index into `values`; `opts`: the value of `state.opts` for each (null: the index itself). `chanIndex()`: the row in focus, the first while the channel does not have the one in `chanRow`. `setRows()`: `[{ key, label, values, desc }]`; `setIdx(key)` gives the selected index into `values`.
- `subtitle()`: the subtitle to draw, or null: only in the plain picture (`playing`, no infobar, no overlay, not beside "Mitlesen").
- `reading()`: "Mitlesen" is on the screen, under whatever is open over it: with `read`, a TV channel, no error box, in the phases of a channel that plays or is being tuned. `FTV.selectors.place(state)`: where the picture is then, `[56, 150, 1096, 616]`, else null; `js/ui/backdrop.js` sends it with `setFormat`. `readView()`: what it shows.
- `screen()`: the key table section the keys act on: the overlay (`epgprog` for the second place of the guide, `ttxtoc` and `ttxnum` for overview and number entry of the teletext), else `error` while an error box shows, else `read` with "Mitlesen" (not during a number entry or a preview), else `tv`.
- `resetView()`: what the reset's dialog shows, `{ title, text, buttons, sel }`.
- `menuRows()`: `[{ key, icon, label, value, group }]` of the 10 menu entries. `value` only for "Technische Infos" (An/Aus); `group`: the row starts a group. `FTV.selectors.pickNumber(state)` / `pickMatch()`: the number in the picker and the visible channel with it (or null).
- `addrCheck()`: what OK would take in the address entry: `{ ok: true, text: '192.168.0.1' }`, or `{ ok: false, why }` with the German reason (a part above 255; not an address of a home network: 10.x, 172.16–31.x, 192.168.x, 169.254.x, the ranges the relay service accepts). `FTV.selectors.addrDigits(text)`: the twelve digits of an IPv4 address text, or null.

## Behaviour notes

- Zapping: single press tunes at once; another step within 350 ms defers the tune by 300 ms; a held key (`press(key, true)`) only moves the infobar and tunes on `keyUp`. When the box has only the channel shown (▲ ▼ / CH, and browsing with `arrowZap` off), nothing is tuned and the infobar shows.
- Timers: infobar 4 s (browse 6 s, extended 8 s); digits 1.5 s, 0.4 s after the third; toast 2.6 s; list digit window 1.2 s; list page 11, guide page 11 (`GUIDE_PAGE`), 8 programmes per channel in the guide (`GUIDE_PROGS`).
- Engine messages for another channel than `tuned` (`state`, `tracks`, `firstFrame`, `error` with a non-null `channelId`) are ignored as stale.
- `channels` while the channel list, the favourites editor or the guide is open: the cursor stays on its channel, wherever that stands now; when the channel is gone, on its place. With `netOrder` on and `order.applied` false, the end of a complete sweep (`index` = `total`) sends `loadChannels` again if no overlay is open. If an overlay is open or `digits` are typed when the answer comes, it waits and is applied when neither is the case or the app is hidden; a later `loadChannels` or `channels` drops it.
- `box { address, name }` (the engine found the box at another address and uses it, [engine-interface.md](engine-interface.md)): `set.box` becomes that address (`''` for the factory address) and is stored, an error box goes, and a toast says "<name> gefunden unter <address>" ("FRITZ!Box" without a name). Nothing is sent to the engine: it has switched by itself and answers with `channels` or `error`.
- `error` sets `state.error` (a `NO_DATA` of an entry the box lists without a name, "Service" and a number, with the text "Kein Programm unter diesem Eintrag" instead of "Kein Empfang"), clears `sweep` and closes list, favourites editor, guide, channel menu, teletext, menu, picker, help and the page "Über Fritizen" (not settings, the address entry, the exit or the reset dialog); it does not change `phase`. Playback errors (`TUNERS_BUSY`, `SCRAMBLED`, `NO_DATA`, `UNSUPPORTED_FORMAT`, `NETWORK_DOWN`, `UNKNOWN_CHANNEL`, ...) are followed by `state {phase: 'error'}` from the engine; list and box errors (`NO_CHANNEL_LIST`, `DVBC_UNAVAILABLE`, `BOX_UNREACHABLE` with `channelId: null`) are not, so a playing channel keeps `phase: 'playing'`. Back with a number entry or a preview open ends that first and leaves the dialog; closing the dialog (Back) only clears `error`: after a playback error the screen stays black until the user zaps; after a list error the picture just continues. What the buttons do: "New attempts" below. A `channels` message ends an error about the list. `state` with `tuning`, `waitPsi`, `waitKeyframe` or `playing` clears a `NETWORK_DOWN` error and toasts "Verbindung wiederhergestellt" (the engine re-tunes by itself when the network is back). `UNKNOWN_CHANNEL` (tune for an id not in the list): "Sender nicht gefunden", no action.
- New attempts ("Neu versuchen"). Which message offers what:

  | code | buttons | why |
  |---|---|---|
  | `NO_DATA` | Neu versuchen, App beenden | the Wi-Fi or the box paused; a new tune gets a new session |
  | `NO_DATA` of an entry without a name | – | nothing is sent there |
  | `TUNERS_BUSY` | Neu versuchen, App beenden | a receiver becomes free when another playback ends |
  | `BOX_UNREACHABLE` | Neu versuchen, Einstellungen, App beenden | the box may be starting again, or its address is wrong |
  | `NO_CHANNEL_LIST`, `DVBC_UNAVAILABLE` | Einstellungen öffnen | the box answered; its address or its set-up has to change |
  | `NETWORK_DOWN` | – | the engine tunes again when the network is back |
  | `SCRAMBLED`, `UNSUPPORTED_FORMAT`, `UNKNOWN_CHANNEL`, unknown codes | – | the same answer would come again |

  The countdown (`retryIn`) takes its seconds from `RETRY_STEPS` in `js/state.js`: 10, 20, 40,
  then 60 for every further attempt, without end. At its end, or at once with OK, the store
  tunes the same channel (`zapTo`, so the infobar shows); for an error about the list it sends
  `loadChannels`, and the tune too when the channel has stopped as well. `playing`, a
  `channels` message after a list error, any other tune and the return from the background
  start the steps afresh. It runs only while the message is on the screen: an overlay over it
  or the hidden app stops it, and it starts again from the full step when the message is back
  (on return from the background the tuned channel is tuned anyway). It waits at its number
  while a channel is being chosen (digits, preview, a zap key held or not tuned yet). Zurück
  closes the message, and nothing is tried until the next error. `playing` without a tune of
  the store ends a message that offers a new attempt. "Einstellungen" beside "Neu versuchen"
  leaves the message standing under the settings. "App beenden" does what the exit question's
  "Beenden" does.
- A `stats.rtpLoss` of 20 or more shows the packet-loss hint once per tune. It names the network, not the buffer: lost RTP packets are not sent again.
- Settings: `separate`/`netOrder`/`radio` send `loadChannels` (`numbers: true` with `netOrder`); `buffer` sends `init` (it holds from the next channel change on); all persist to storage the moment they change.
- Reset: ◄, ► or OK on the settings row "Zurücksetzen" opens the question, with "Abbrechen" chosen; that and Zurück lead back to the row. "Zurücksetzen" clears all timers, sets `reset` and calls `deps.reset()`. Until the page ends, keys, engine messages, `setVisible`, `tick`, `setLogos`, `zapTo` and `setBox` do nothing, so nothing is stored again. Then `deps.reload()`; when something could not be removed, the dialog names it first and OK reloads. When the page is still there `TIMINGS.RELOAD_WAIT` (5 s) later, or `reload` returned `false`, the dialog says how to end and open the app, and OK tries again. What is removed and in which order: [architecture.md](architecture.md#reset-to-the-delivery-state).
- Favourites: the channel menu's row "Favorit" toggles the channel shown (toast "Favorit hinzugefügt: …" / "Favorit entfernt: …"). The favourites editor (menu "Favoriten bearbeiten", or OK in the empty favourites list) shows every channel once, radio included; OK sets or removes the star of the channel under the cursor, without a toast and without tuning; Zurück closes it.
- Guide: two places for the keys. In the channels ▲ ▼ move the cursor, ◄ changes the list (the tab before this one, round the tabs; a list without channels is passed over; the cursor goes to the tuned channel or the first one) and ► goes into the programmes of the channel, when it has any. There ▲ ▼ choose the programme (no wrap), ◄ or Zurück lead back to the channels. OK closes the guide and tunes the channel under the cursor, whichever programme is marked; as in the channel list, the guide's list becomes the zap list when it holds more than one channel. A `channels` message while the guide is open puts the keys back in the channels.

## Key table and router

One table in `js/state.js` drives the router, the key help page (`js/ui/help.js`) and the German
overview `docs/tasten.md` (`node tools/tasten-doc.js --write`; `test/tasten-doc.test.js` fails when
the document is stale). Exported on `FTV.createStore`:

| name | meaning |
|---|---|
| `KEYMAP` | `{ screen: [{ keys, act, fn, text }] }`. Screens: `tv menu list favedit epg epgprog pick chan ttx ttxtoc ttxnum settings addr error exit reset about help all`. `act`: name of the store action (null: documented only, e.g. the held Back the TV handles); `fn`: function id proved reachable by `tools/reach.js`; `text`: German, shown in the help and the overview. A key may appear once per screen. |
| `KEYS` | `{ key: { label, where } }`; `where`: `base` (▲ ▼ ◄ ► OK Zurück), `remote` (CH rocker, CH pressed = Guide, held Back), `pad` (the TV's 123 pad: digits, colours, INFO, held INFO), `other` (other remotes: CH LIST, PRE-CH, Teletext, EXIT). |
| `BASE_KEYS`, `SCREENS`, `MENU`, `keyHelp(wheres)`, `keysLabel(keys)`, `HELP_PAGES` | The six base keys; screen order and titles; the menu entries; the table per screen split into base and extra rows; the help pages (base, remote and pad rows of every screen but `about`, `help` and `all`: 16 pages). |

Router: `press(key)` looks up `KEYMAP[screen()]`; in the `error` screen keys without a row act as
in `tv`; in `chan` they close the menu and then act as in `tv`; in `read` they act as in `tv`, and the text stays; `all` holds `exit` (opens the exit dialog from anywhere). Base-key scheme:

| screen | ▲ ▼ | ◄ | ► | OK | Zurück |
|---|---|---|---|---|---|
| tv | zap (or preview, setting `arrowZap`) | last channel | infobar → channel menu (while browsing: infobar → description, only with a programme → hidden) | list (preview: tune; digits: commit; no channel list: load it again) | digits: cancel; preview: end; a sweep runs: stop it; else **menu** |
| menu | row (wraps) | switch (diag) | switch | open the entry / switch | close |
| list | row (wraps) | tab | tab | tune, close (empty favourites: the editor) | close |
| favedit | row (wraps) | – | – | star on or off | close |
| epg | channel (wraps) | list (the one before; empty ones passed over) | into the programmes | tune, close | close |
| epgprog | programme | back to the channels | – | tune, close | back to the channels |
| pick | digit ±1 (wraps) | position (wraps) | position | tune the channel with that number (toast if none) | close |
| chan | row (wraps) | change | change | teletext, "Mitlesen": open it; favourite: on or off; else close | close |
| read | read back, forward | smaller letters | larger letters (infobar shown: channel menu) | reading back: to now; else preview on or off | close |
| ttx | page number in the text, the bar below | the same | the same | open what is marked, step, hold a subpage, enter a number | close |
| ttxtoc | block, or topic of the block (wraps) | back to the blocks | to the topics of the block | show that page | back to the page |
| ttxnum | digit ±1 (wraps) | position | position | show that page | end the entry |
| settings | row (wraps) | change | change | change, or open the address entry, the reset question, "Über Fritizen" | close |
| addr | digit ±1 (wraps) | position (wraps) | position | take the address (toast with the reason if it is none), back to the settings | back to the settings, nothing changed |
| about | – | – | – | back to the settings | back to the settings |
| help | page | page | page | close | close |
| exit | – | choose | choose | confirm | cancel |
| reset | – | choose | choose | confirm (afterwards: "Neu starten") | back to the settings |
| error | as tv | choose the button (fewer than two: as tv) | choose the button (fewer than two: as tv) | the chosen button, none: close (digits: commit; preview: tune it) | close the box, no new attempt |

Menu entries (`MENU`), in three groups: Programmübersicht, Senderliste, Sender nach Nummer,
Programmdaten laden (starts a sweep) · Favoriten (the list), Favoriten bearbeiten (the editor)
· Einstellungen, Technische Infos (toggles in
place), Tastenhilfe, Beenden (exit dialog). The menu's head shows a star while the tuned channel
is a favourite.

Channel menu (`chan`): opened by ► or INFO while the infobar shows (also the one of a channel
change), and by green and yellow (at the audio and the subtitle row). It is about
the channel shown. A channel change, an engine `error` and a channel list without the channel
close it.

Teletext (`ttx`): opened by OK on the channel menu's first row, always at page 100. The store
sends `teletext { on: true, page: '100' }`, creates the viewer on the engine's page store and
refreshes it at every `teletext` message; whichever way the overlay is left, the store sends
`teletext { on: false }`. Picture and sound go on, `phase` stays `playing`, so the screensaver
stays off. It closes when the engine's state is `off`, with a channel change, an engine `error`,
the exit dialog and when the app is hidden (the return shows the infobar, as always). In the
status `none` and `error` a message stands in place of the page: OK closes it, or sends
`teletext { on: true }` again. Zurück closes the screen at once, from any page (out of the number
entry and the overview it ends those first); "Index" in the bar leads back to the contents. On a
channel with TOP tables the bar has the topics before and after the page, with their titles, and
"Übersicht" in place of "Index": the blocks of the service on the left, the topics of the block in
focus on the right. It opens at the first block, page 100, so OK twice leads to the contents there. CH steps through the pages; the channel is changed in the TV
picture. Flashing letters switch by a timer (650 ms on, 350 ms off) that runs only while the
page shown has some.

Subtitles: the channel menu's row "Untertitel" sends `selectSubs`, off by default and off again
after every channel change. The same channel tuned again is no channel change ("Neu versuchen" and its
countdown, the return of the app, a tune the engine makes by itself): the store remembers the
teletext page and the audio track (by its PID) and selects them again when the new `tracks` list
has them, the page also when an `update` brings it (an `update` can also move the chosen entry in the
list or give DVB subtitles another `page`: `opts.subs` and the memory follow); without them the channel plays as after a
first tune. The infobar and every overlay take the subtitle away while they are
open, because they lie where it is or reach into it; the digits, the toast, the box of a list error
and the technical page do not. It goes with every phase but `playing`, with another choice and when
the app is hidden. A `subtitle` with `error` sets the row to "Aus" and toasts "Die Untertitel kommen
gerade nicht an". Flashing letters are drawn steady.

"Mitlesen" (`read`): opened by OK on its row in the channel menu. When no subtitles are on, the store
chooses: one that has carried text before one that has not, then by the setting "Mitlesen" (`readDvb`): as
delivered teletext, because its text takes the column's own breaks and letters; it chooses again when a better one turns up in the list, but never over a choice of the
viewer. Closing turns them off again; those that were on before stay on. The text keeps what was shown (`said`)
and, with `readAhead`, shows the next one before it is said (`soon`). Rolling or growing live subtitles are taken
apart, so that each line is there once. ▲ reads back; the text then stands still until OK, ▼ at the end
or 15 s without a key. The view stays open over a channel change, an error box, a sweep and hiding the app, with the picture on the full
screen again while there is none to read beside; the text of another channel begins anew. A radio channel closes it. It is not stored.

Address entry: ◄, ► or OK on the settings row "FRITZ!Box-Adresse" opens it with the address in
use (the factory address 192.168.178.1 when none is set or the stored text is no IPv4 address).
OK calls `setBox` (`''` for the factory address), so the list is loaded again when the address
changed, and returns to the settings; the toast says which. The digits of the 123 pad type at
the position. Like the settings, the entry stays open when an engine `error` comes.

## keys.js

- `FTV.keys.fromEvent(e)` returns a key name or null. Desktop keys: `KEY_MAP`; Tizen key codes (Back 10009, ChannelUp 427, ..., MTS 10195 = green, Caption 10221 = yellow, Exit 10182 = `exit`). Events with Ctrl/Alt/Meta are ignored.
- `FTV.keys.attach(target, store)` adds `keydown`/`keyup` listeners, calls `preventDefault`, returns a detach function. Repeat rules: a repeating zap key in full screen is `press(key, true)`; inside overlays repeat of up/down/CH moves the focus, on the teletext screen left/right too; all other repeats are ignored.
- `FTV.keys.attach(target, store, { now })` also turns INFO held for `FTV.keys.HOLD_MS` (1.5 s, from the repeating keydowns) into `press('diag')`; Teletext (10200) and `d` are `diag` too.
- `FTV.keys.TIZEN_KEYS`: key names for `tizen.tvinputdevice.registerKey` (everything except arrows, Enter, Back). Only register names that `getSupportedKeys()` reports. 24 names: ChannelUp/Down, Guide, the four colours, Info, 0–9 (the Samsung Smart Remote and its 123 pad), ChannelList, PreviousChannel, MTS, Caption, Teletext, Exit (other remotes). Not registered, so the TV keeps them: volume, Menu, Tools, Source, media keys (Play/Pause), Search, E-Manual.

## What is stored

What the interface keeps between runs: settings, favourites, the last channel and the zap tab.
Written at the moment a value changes (a key press, a tune), never on a timer, read once when
the store is created, so the first render already has the stored values. `js/store.js` does the
storing (`FTV.store`, no DOM access, the backend is injected), `js/state.js` decides what and
when. Everything lives under four keys of the page's `localStorage`:

| key | holds | written when |
|---|---|---|
| `ftv.settings` | the eight settings, `{ box, separate, netOrder, radio, logos, arrowZap, buffer, diag }`; `diag` is the "Technische Infos" switch | a settings row changes, the address is set or found by the engine, the switch is toggled (menu, TTX key, INFO held); once with the first `ftv.last`, if they are not stored yet. Builds before 1.1 did not do that and had `logos` as true or false, on by default: true, or a stored `ftv.last` without settings, becomes 1 |
| `ftv.favs` | favourites, an array of channel references (below) | a favourite is added or removed; after a new channel list when a reference was updated or counted |
| `ftv.last` | the last tuned channel, one channel reference (a radio channel counts) | every `tune` (so also the channel being tuned, not only the one playing); not again when unchanged. When the tuned channel ends in `SCRAMBLED` or `UNSUPPORTED_FORMAT`, the value goes back to the last channel that reached `playing`, so that an unplayable channel is not the start channel; errors that pass (`TUNERS_BUSY`, `NETWORK_DOWN`, `NO_DATA`, `BOX_UNREACHABLE`) leave it |
| `ftv.tab` | the zap tab (`all hd sd fav radio`): the list CH and the arrow keys zap through, which the channel list also opens on | the zap tab changes (a channel chosen in another tab, a setting changes the tab set, fewer than two favourites left while the favourites are the zap tab) |

Each value is JSON in an envelope `{"v":1,"d":<value>}`; `v` is the version of the format. Example:

```
ftv.settings = {"v":1,"d":{"box":"","separate":false,"netOrder":false,"radio":true,"logos":1,"arrowZap":true,"buffer":1,"gap":0,"diag":true}}
ftv.favs     = {"v":1,"d":[{"id":"avm=1&freq=450&...&pids=0,16,17,18,20,130,131","name":"3sat HD","mux":"450/dvbc/256qam/6900","kind":"hd"}]}
ftv.last     = {"v":1,"d":{"id":"avm=1&freq=450&...&pids=0,16,17,18,20,170,171","name":"ZDFinfo HD","mux":"450/dvbc/256qam/6900","kind":"hd"}}
ftv.tab      = {"v":1,"d":"fav"}
```

What the app keeps besides these four, and how all of it is removed:
[architecture.md §7](architecture.md#7-what-is-stored).

**Channel reference** `{ id, name, mux, kind, sep?, miss? }`: `id` is the channel id (the query of its URL,
`channel_core/README.md`), `name`, `mux` (`"450/dvbc/256qam/6900"`) and `kind` (`hd sd radio`) are copied from the channel when it is
stored, to find it again when the id changed. `sep: true` marks a channel seen only in the list "HD und SD getrennt"
(the SD variants of HD channels exist only there). `miss` is the number of starts in a row at which the channel was
not in the list (absent when 0).

### Re-mapping

A new channel scan of the box changes the PIDs, so the ids. When the channel list arrives (`channels`), every stored
reference of the favourites and the last channel is looked up (`FTV.store.resolveRefs`):

1. the stored `id` is in the list: that channel;
2. else the channel with the same name and the same multiplex (name compared without case and repeated blanks; if
   several have both, the same `kind` too: one left is a match, two left is no match);
3. else the one channel with that name, if exactly one channel in the list has it (the channel moved to another multiplex).

A channel serves one reference only, and an exact id match is never taken away by a name match. A reference that
found its channel is rewritten with that channel's current id, name, multiplex and kind (and its `miss` is gone);
`state.favs` holds the ids found. A reference that found nothing stays in `ftv.favs`, but is not shown: the channel may
come back (a scan that missed a multiplex, the box off for a moment). For the last channel nothing is found: the first
channel is tuned, and the next `tune` replaces `ftv.last`.

**When a missing favourite is dropped:** after **30 starts** at which the channel was missing, counted in a row, not days. A
start counts once per run, at the first non-empty `channels` message; further list messages of the same run (a setting
that reloads the list) do not count, and an empty list counts for nothing. Starts rather than days because the
TV's clock may be wrong or unset, and a TV that is not used must not lose its favourites. Two cases are not counted
at all: a radio channel while "Radiosender" is off, and a channel marked `sep` while the list is not separate (that list
was not asked for). The favourite that comes back (found again at a later start) loses its count.

### Protection against bad content

- Stored text that is not valid JSON, has no `v`/`d`, or is longer than 100000 characters (about 1000 favourites) reads as
  "nothing stored"; the next write replaces it. A write longer than that is refused.
- Settings: each key is taken only when it has the right type and an allowed value (`buffer` and `gap` 0, 1 or 2, `box` a string up
  to 200 characters, the others booleans); anything else leaves the default. Unknown keys are ignored and not written back.
- `ftv.favs` must be an array; any other shape is ignored as a whole. Entries without a string `id` are dropped, duplicates
  merged, `name`/`mux` cut to 200/100 characters, an unknown `kind` becomes empty. A bare string entry counts as an id.
- `ftv.tab` that is not one of the five tab names is ignored; a tab that does not exist with the current settings is
  corrected like `zapTab` (above); `fav` while `ftv.favs` holds fewer than two favourites starts as `all`.
- A key with a **newer `v`** than this app knows (a later version wrote it) is left alone: the app runs with the defaults for that
  value and never writes that key (`FTV.store.create(...).status().newer` lists them).
- A write that fails (quota, storage switched off) never reaches the interface: the value stays in memory for the run, the
  failure is logged to the console (`console.warn`). `localStorage` that throws on access, or does not keep a probe value,
  is replaced by a memory-only store (`status().persistent === false`): the app works, nothing survives the end.

### Wrapper API (`FTV.store`, `js/store.js`)

| | |
|---|---|
| `create({ backend, maxChars, onError })` | `{ get(key), set(key, value), remove(key), close(), status() }`; `backend` has `getItem/setItem/removeItem`. `get` gives the stored value or `null`; `set` gives `true` when written, never throws; after `close()` nothing is written |
| `defaultBackend(window)` | `window.localStorage` when it works, else `null` |
| `sanitizeSettings(raw, schema)`, `cleanRef(raw)`, `cleanRefs(raw)`, `refOf(channel, sep)`, `resolveRefs(refs, channels, ctx)` | the pure rules above; `ctx = { count, radio, separate }`; `resolveRefs` returns `{ refs, matched: [{ ref, channel, how }], dropped, changed }` |
| `KEYS`, `VERSION`, `MAX_CHARS`, `MAX_MISSING_STARTS` | the four keys, 1, 100000, 30 |
| `KEPT` | every name the app keeps something under, in `localStorage` and IndexedDB: what the reset walks. A new one belongs here; `test/reset.guard.test.js` fails without |

### What only the TV can show

This document describes the code; what the TV's `localStorage` keeps across which events only
the TV can show.

- **Checked on the test TV** (by eye; the app records nothing about it): a favourite, a setting
  and the last channel survive ending the app with a held Back, and the stored values survive
  the replacement of the package by another one with the same application id.
- **Not checked:** switching the TV off at the mains, a firmware update, and uninstalling and
  installing again (the install tool may then start with empty storage). The check for each:
  set a favourite and a setting, do it, start Fritizen and look
  ([known-issues.md](known-issues.md), issue 13).
