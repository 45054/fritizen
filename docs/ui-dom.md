# Fritizen – DOM contract of the interface

The contract between the markup and the code that draws the interface: which elements exist,
what the renderers (`js/ui/*.js`, connected by `js/main.js`) may write, the state classes, the
geometry and the design tokens. Markup: `index.html`. Styles and tokens: `css/app.css`. What
the renderers draw is the store's state ([ui-store.md](ui-store.md)). The look: dark
translucent panels, one light focus bar per screen, the infobar on a gradient, few hint lines.
Pictures of every screen: `dev/ux/shots.sh` (section 8).

## 1. Rules

- Every overlay exists **once**, hidden, in `index.html`. Code **never builds or removes
  markup**. It sets text, toggles classes, sets custom properties, and writes the
  `transform` of focus bars, list and guide rows and progress fills. No `innerHTML`. The only
  attributes written are the `href` of a menu row's icon (`<use href="#m-…">`) and the
  `width` and `height` of the two canvases.
- **Text** goes through `FTV.ui.setText(el, text)`: it writes only when the string changed,
  and when the element already holds exactly one text node it changes that node's `data`
  instead of replacing the node through `textContent` (the layout object is kept). Code that
  writes text by other means must not leave more than that one text node in an element.
- **Show an overlay by adding the single class `is-on` to its `#ov-…` element**, hide it by
  removing the class. Hidden = `opacity: 0; visibility: hidden` (layout stays, no reflow when
  toggling). Panels fade in with `opacity` in 160 ms (`--fade`); hiding and the full-screen
  backdrops switch instantly. The infobar, the channel list and the menu also slide in over
  18 px (`transform`, 220 ms); these three and the focus bars have `will-change`.
- Other classes are **state classes**: `is-sel`, `is-tuned`, `is-fav`, `is-enc`,
  `is-playing`, `is-running`, `is-active`, `is-info`, `is-warn`, `is-off`, `is-group`,
  `is-go`, `is-none`, `is-noprog`, `is-plate`, `has-logo`, plus variant classes on an overlay
  root (section 4).
- **Panels** carry the class `panel`: the translucent surface `--panel`, radius 28, a hairline
  inner edge and a soft shadow. No `backdrop-filter`: the TV picture is on the video plane
  below the page and cannot be blurred.
- **One focus bar per screen**: light (`--focus-bg`) with dark text (`--focus-fg`). Focus bars
  are separate absolutely positioned elements inside the row container, first child,
  `top: 0`, height = row height. Move them with
  `bar.style.transform = 'translateY(' + index * pitch + 'px)'` where `index` is the row
  index inside the visible window (0-based) and `pitch` is the row height (section 5). The
  bar glides (`transition: transform 90ms`). Rows are transparent and sit above the bar; the
  row under it gets `is-sel`, which turns its text dark. A bar can be hidden with `is-off`.
- **List and guide rows are a ring** (`#list-rows`, `#epg-chan-rows`). The rows are
  absolutely placed at `top: 0` and moved with `row.style.transform = 'translateY(' +
  (i − start) * pitch + 'px)'`. Row `k` always shows the list entry `i` of the visible window
  with `i mod n = k` (`n` = 11 for the list and for the guide). Scrolling the window by one
  entry therefore refills one row and only moves the others; the focus bar rule above stays.
- **Progress fills** (`.fill`) are scaled, not resized: `fill.style.transform =
  'scaleX(' + fraction + ')'` with a fraction from 0 to 1.
- **Unused rows**: add `is-off` (display none) to rows beyond the data (e.g. 4 favourites in
  an 11-row list).
- Badge colour: `el.style.setProperty('--badge', color)`; default is `--badge-default`.
- Text that contains the glyphs ▲ ▼ ◄ ► and is set at run time (the settings row label
  "Pfeiltasten ▲▼", error hints) is rendered with the TV's system font, which has these
  glyphs ([samsung-tizen.md](samsung-tizen.md#1-web-platform)). Chevrons in the markup are
  inline SVG (`.chev`).
- **Hint lines** exist only where they say something the screen does not show: the number
  picker, the address entry, the key help, "Über Fritizen" and the teletext bar have a short
  footer, and the infobar names the key of the channel menu. Everything else is in the key help
  (Menü › Tastenhilfe) and in [tasten.md](tasten.md).
- Fonts: `Inter` (variable, 400–700) for everything, digits included; `'JetBrains Mono'`
  (500) only for the values of the technical page, the error box's detail line, the teletext
  page and teletext subtitles. Both are bundled in `fonts/`.
- Stage: `#stage`, 1920×1080, black, `overflow: hidden`. Safe area 96 px left/right,
  54 px top/bottom. `<video id="video">` fills the stage behind all overlays. It is hidden with
  the class `is-off` (`visibility: hidden`) whenever no TV picture is playing. With the real
  engine the picture is on the TV's video plane (AVPlay draws through `#av-player`, before
  `#stage`): while a TV channel plays, `<html>` has the class `is-plane`, which makes page and
  stage transparent and hides `#video`.

Z-order = DOM order (later is on top): `#video`, `#ov-subs`, `#ov-read`, `#ov-readprog`, `#ov-radio`, `#ov-paused`, `#ov-diag`,
`#ov-list`, `#ov-epg`, `#ov-settings`, `#ov-menu`, `#ov-pick`, `#ov-addr`,
`#ov-help`, `#ov-about`, `#ov-infobar` (with `#ov-chan` inside), `#ov-ttx`, `#ov-digits`, `#ov-sweep`, `#ov-error`, `#ov-exit`, `#ov-reset`, `#ov-toast`,
`#ov-exited`.

## 2. Overlays at a glance

| Overlay | Root id | Position (stage px) | Notes |
|---|---|---|---|
| Video | `#video` | 0,0 · 1920×1080 | not an overlay; no `is-on` |
| Subtitles | `#ov-subs` | teletext: left 360, width 1200, top by the rows; DVB: where the pictures are | a canvas as large as what shows |
| "Mitlesen" | `#ov-read` | left 1188, width 660, full height | the running text beside the smaller picture (56, 150, 1096 × 616) |
| its programme | `#ov-readprog` | left 56, top 800, width 1096 | under that picture |
| Radio screen | `#ov-radio` | full screen | backdrop `--bg-radio`, a glow in the badge colour |
| Paused screen | `#ov-paused` | full screen | static text only |
| Technical information | `#ov-diag` | left 96, top 54, width 800 | 21 rows, off by default; 5 more once teletext was opened |
| Channel list, favourites editor | `#ov-list` | left 96, top 54, bottom 54, width 700 | 11 rows × 76 |
| Guide | `#ov-epg` | left/right 96, top/bottom 54 | 11 channel rows × 76, 8 programme rows × 66 |
| Settings | `#ov-settings` | right 96, top 54, width 820 | 10 rows × 64, height by content (890) |
| Menu | `#ov-menu` | right 96, top 54, width 620 | head and 11 rows × 64 |
| Number picker | `#ov-pick` | right 96, top 54, width 620 | 3 digits, focus box pitch 84 |
| Address entry | `#ov-addr` | right 96, top 54, width 960 | 12 digits in 4 groups, focus box pitch 64, 28 more per group |
| Key help | `#ov-help` | left/right 96, top/bottom 54 | opaque (`--panel-solid`) |
| "Über Fritizen" | `#ov-about` | left/right 96, top/bottom 54 | opaque, two columns of text |
| Infobar | `#ov-infobar` | left/right/bottom 0 | no panel: a gradient from the bottom; content inside the safe area |
| Channel menu | `#ov-chan` | right 96, width 800, above the infobar's lines | up to 5 rows × 72 |
| Teletext | `#ov-ttx` | left 328, top 28, width 1264 | canvas 1224 × 924 on black, a bar of 56 below (with topics 1640 wide, from left 140) |
| Digit entry | `#ov-digits` | right 96, top 54, min-width 300 | |
| Sweep banner | `#ov-sweep` | left 470, top 54, width 980 | |
| Error box | `#ov-error` | left 540, top 300, width 840 | |
| Exit dialog | `#ov-exit` | left 540, top 350, width 840 | |
| Reset dialog | `#ov-reset` | left 540, top 310, width 840 | |
| Toast | `#ov-toast` | left 560, top 54, width 800 | a dark pill centred inside |
| Exited screen | `#ov-exited` | full screen | covers everything |

## 3. Elements per overlay

`[n]` = number of pre-built elements. "text" = set with `ui.setText`.

### Subtitles `#ov-subs`
- `#subs-page`: a canvas over the picture, cells of 30 × 36 as on the teletext screen, the page's
  1200 × 900 px centred on the stage. It covers the rows with something in them and 6 px above and
  below (`ui.subsRows(cells)` = `[first, last]`), is transparent outside the boxes and has the size 0
  while nothing shows. `FTV.ttxDraw` draws, once per subtitle.
- DVB subtitles use the same canvas: it has the pixels of the box around the regions
  (`ui.subsBox(regions)` = `[x, y, w, h]`), each region is put on it with `putImageData`, and the
  transform of `#ov-subs` moves and scales it to its place in `area`.
- `ui.subsDraws` = `{ n, ms, max }`: draws and the time of the script in them.
- `ui.canvasFont(ctx, px, again)` (`js/ui/teletext.js`): both canvases wait for the monospace font.

### "Mitlesen" `#ov-read`, `#ov-readprog`
- `#read-when` text ("läuft mit", "vor 14 Sekunden" with `is-back`, "Schaltet um …"); `#read-none` text in place
  of the subtitles; `#read-ok` text ("Vorschau aus", "Vorschau an", "Zu jetzt").
- `#read-track`, moved by its transform inside `#read-view` so that the subtitle said now, or the one read back,
  stands at 62 % of the height; its font size is one of 28, 34, 40, 48 px. The one place whose elements are made while
  the app runs: a `.read-cue` per subtitle, at most 81, with a `.read-c0` … `-c7` (the teletext colour) per paragraph or
  a canvas (DVB, `ui.drawSubsPicture`, half to 0.85 of its size on the full picture, not wider than the column). Classes: `is-now`, `is-gone` (the last
  one, no longer on the screen), `is-next`, `is-focus`. The same element goes from pale to now to past.
- `#read-badge` (channel tile), `#read-title`, `#read-chan` text, `#read-fill` (the programme's progress).
- `is-under` on both: the infobar or an overlay is open: what lies under the infobar is hidden. `is-idle`: nothing to
  read, only the hint of Back stays.

### Radio `#ov-radio`
- `#radio-glow`: a soft light in the badge colour (`--badge`) behind the badge.
- `#radio-badge`: the channel tile (`ui.setTile`, see "Channel tiles" below).
- `#radio-name` text; `#radio-line` text (the running programme's title, or "Radio").
- `#radio-text`: what the station sends as text (`state.radiotext`), shown with the class
  `has-text` on `#ov-radio`. With a title (class `is-song`) `#radio-text-title` is the title and
  `#radio-text-line` the artist; otherwise the title is empty and the line is the text. An empty
  one takes no room. At most 1300 px wide, each on at most three lines broken between words, cut
  with an ellipsis after that; 128 characters fit, twice what RDS carries. Without a text the screen is as if the block were not there.

### Paused `#ov-paused`, Exited `#ov-exited`
Static text, nothing to set. The paused screen is what a sweep shows (the engine's state
`paused`): "Programmdaten werden geladen", why the picture pauses and that Back ends it with
what was read kept. The exited screen (`state.exited`): "Fritizen wurde beendet", "Der
Empfänger der FRITZ!Box ist wieder frei.", "Eine beliebige Taste startet Fritizen neu". `is-under` on `#ov-paused` (set while any overlay is open) hides that text,
which would show through the translucent panels.

### Technical information page `#ov-diag`
Title `.td-title` ("Technische Infos") and 26 `.td-row`: the label `.td-label` is static text in
`index.html`, the value `.td-val` (`#diag-v0` … `#diag-v25`, mono) is set by `js/ui/diag.js`;
nowrap with ellipsis (only "Meldung", `.td-msg`, runs over up to four lines), an unknown value is
"–". "Meldung" is the last error since a channel played (`state.lastError`): the page is hidden
under the error box, so the row still has the message once the box is closed. Row order: Sender, Multiplex, Video, Audio,
Programmdaten · Signal, Datenrate, Paketverlust, Übertragungsfehler, Pausen der Lieferung ·
Aussetzer der Wiedergabe, Puffer, Umschaltzeit, Umschaltverfahren · Dienst, Prozessorlast
(Dienst), Prozessorlast (Fernseher), Freier Speicher, Senderlogos (`#diag-v20`), App, Meldung
(`.td-gap` = a group starts) · Teletext (`#diag-v21`), Teletext: erste Seiten, Teletext:
Aufbereitung, Teletext: Seite zeichnen, Teletext: Zeilen zeichnen (`#diag-v25`); these five (`.td-ttx`) are shown with the root
class `has-ttx`, set once the teletext was opened in this run. Shown when the setting `diag` is on and no sweep runs and no error
box, channel list, favourites editor, guide or teletext is shown (it stays next to settings, channel menu, menu and the exit
dialog, which sit at the right). The values come from `ui.techValues(state, sys, tt)` (pure,
tested); `tt` is `{ snap, draws }`: the engine's `real.snapshot().teletext` (null with the mock
engine: "–"), of the open or the last reading, and `ui.ttxDraws` (section "Teletext"); `sys` is the TV reading of `FTV.platform.watchSystem`, taken every 3 s only while the
page is shown. The buffer row is the engine's figure in ms. The App row is the version
(`createStore.VERSION`), followed by commit and build time (local, "19.12.2026 14:05") when
the package carries a build stamp `FTV.BUILD` or `window.FTV_BUILD` = `{ commit, builtAt }`
(the measurement packages built by `tools/tv-e3.sh` and `tools/tv-q1.sh`). The row "Senderlogos": the source ("AVM" or "Picons"), logos shown of the
channel list's channels, then what the loader says (`ui.logos.stats()`): loaded from the internet in
this run, failed loads; "aus" with the setting off ([logos.md](logos.md#6-what-the-interface-shows)).

### Channel tiles `.badge`
A tile (`.badge` with `.badge-sm` 92 × 52, `.badge-md` 122 × 70 or `.badge-xl` 320 × 180) is
set by `ui.setTile(el, state, channel[, small])` wherever a channel is shown: the rows of the channel
list and the guide, the infobar, the menu's head, the radio screen.
- Without a logo: text = the short name, `--badge` = the channel's colour.
- With a logo (the setting `logos` is not 0 and `state.logos` has a picture for the channel's
  first candidate URL at that source, `ui.logoUrls`): class `has-logo`, `--logo` = `url("blob:…")`, no text; `is-plate`
  when the logo stands on the light tile (most of the box maker's, few of the picons). A
  `.badge-sm` tile takes the logo's small picture
  (74 × 38 px at most, its inside: drawn without scaling), the others the large one: the
  renderer says so with the fourth argument, `ui.setTile(el, state, channel, true)`;
  `ui.logoSmall = false` gives every tile the large one (the measurement `dev/q1`).
- A tile that has candidates but no entry in `state.logos` asks the loader
  (`ui.logos.want`, set by `js/main.js`; null on a page without one). The logo arrives as a
  change of `state.logos`, which every renderer with tiles has among its dependencies.

### Channel list `#ov-list`
Shown for the overlays `list` and `favedit` (the favourites editor, `listTab` `edit`).
- Root variants: `is-empty` (no rows; shows `#list-empty`, hides the focus bar),
  `is-empty-fav` (the empty list is the favourites: also shows the button `#list-empty-btn`
  "Favoriten auswählen", which is what OK does there), `is-edit` (the editor: the title in
  place of the list switch, a star in every row).
- Head `.list-head`:
  - the list switch `.list-tabs`, a segmented control between two chevrons: `.list-tab` [4]
    (`#list-tab-0` … `-3`), text = label (`Alle Sender`, `HD`, `SD`, `Favoriten`, `Radio`); an
    empty tab is hidden (`:empty`); `is-active` on the current one;
  - `#list-title` (static: "Favoriten bearbeiten" and "OK setzt oder entfernt den Stern"),
    shown with `is-edit` instead of the switch;
  - `#list-info` text, right-aligned: "38 Sender", in the editor "3 Favoriten" / "1 Favorit".
- `#list-rows` is the row container (`position: relative`):
  - `#list-focus.focus-bar`: left/right 14, height 76, pitch **76**.
  - `.list-row` [11] (`#list-row-0` … `-10`), height 76. Children: `.list-num` text;
    `.badge.badge-sm` text (short name, `--badge`); `.list-main` with `.list-name` text,
    `.list-now` text (the running programme's title; "Verschlüsselt"; "Keine Programmdaten")
    and `.list-prog` with `.fill` (scaleX: how far the running programme is); the marks
    `.ico-play`, `.ico-lock`, `.ico-star` (inline SVG at fixed places: play in the place of
    the number, lock and star at the right, so the text column is equally wide in every row).
  - Row classes: `is-sel`, `is-tuned` and `is-playing` (the playing channel: play mark
    instead of the number), `is-enc` (lock), `is-fav` (star; in the editor every row shows
    the star's outline and `is-fav` fills it), `is-noprog` (no progress line), `is-off`.
  - `#list-empty`: `#list-empty-text` text ("Noch keine Favoriten." / "Keine Sender in dieser
    Liste.") and the button.
- Window rule: `start = clamp(cur − 5, 0, n − 11)`. Rows are a ring (section 1), pitch 76.

### Guide `#ov-epg`
The guide has two places for the keys: its channels (screen `epg`) and, after ►, the
programmes of the channel (screen `epgprog`, state `epgPane`). The light focus bar is where the
keys act; the other column shows a quiet mark.
- Root variants: `is-pane` (the keys act in the programme column), `is-nodata` (hides
  programme rows and detail card, shows `#epg-none`), `is-empty` (the list has no channels:
  hides both columns, shows `#epg-empty`), `is-sweep` (shows the progress in the header).
- Header: the static title, a chevron and `.list-tabs` with `.list-tab` [4] (`#epg-tab-0` …
  `-3`), as in the channel list: text (the list's label; empty elements are hidden), class
  `is-active` on the list shown, `is-none` (dimmed) on a list without channels, which ◄ passes
  over. `#epg-clock` text ("20:14"); `#epg-sweep` (visible with `is-sweep`) containing
  `#epg-sweep-text` text ("Programmdaten 3/19") and `#epg-sweep-fill.fill` (scaleX).
- Channel column: `#epg-chan-rows` container (`position: relative`):
  - `#epg-chan-focus.focus-bar`: the light bar; a quiet tint with `is-pane`. Height 76,
    pitch **76**.
  - `.gc-row` [11] (`#gc-row-0` … `-10`), height 76: `.gc-num` text; `.badge.badge-sm`;
    `.gc-main` with `.gc-name` text and `.gc-status` text, one line with ellipsis: the
    running programme's title, or with class `is-warn` "Keine Programmdaten" /
    "Verschlüsselt". Row classes: `is-sel` (dark text, only without `is-pane`), `is-off`.
  - `#epg-empty` text (shown with `is-empty`): "Noch keine Favoriten." or "Keine Sender in
    dieser Liste.".
- Programme column (`.epg-pane`, a tinted card):
  - `#epg-progs` container (`position: relative`): `#epg-prog-focus.focus-bar` (height 66,
    pitch **66**; shown only with `is-pane`) and `.gp-row` [8] (`#gp-row-0` … `-7`), height
    66: `.gp-time` text ("20:07 – 21:07"), `.gp-title` text, `.gp-live` ("Jetzt" with a dot,
    static, shown by the row class `is-running`). Row classes: `is-sel` (has an effect only
    with `is-pane`), `is-running`, `is-off`.
  - `#epg-detail` card: `#epg-d-title`, `#epg-d-meta`, `#epg-d-marks.marks` (below), `#epg-d-desc` text: the programme
    under the cursor, which is the first one while the keys act in the channels.
  - `#epg-none` (shown with `is-nodata`): static title, `#epg-none-text` text.
- Window rule: `start = clamp(cur − 5, 0, n − 11)`, the same as in the channel list.
  `.gc-row` elements are a ring (section 1), pitch 76; `#epg-chan-rows` has the fixed height
  of 11 rows.
- Writes: a step in the channels moves the bar, the `is-sel` of two rows and refills the
  programme column; a step in the programmes writes nothing into the channel column; ► and ◄
  between the two write the root class alone.

### Settings `#ov-settings`
A row has the name at the left and the value at the right; the chevrons around the value show
only on the selected row. The channel menu has the same rows.
- Static title; `#set-rows` container with `#set-focus.focus-bar` (height 64,
  pitch **64**, as in the menu) and `.set-row` [10] (`#set-row-0` … `-9`): `.set-label` text, `.set-val` text;
  `#set-desc` text (what the selected row does; min-height for three lines, so the panel does
  not change its height between rows).
- Rows with one value have `is-go`: OK opens something. "FRITZ!Box-Adresse" the address entry,
  "Zurücksetzen" the reset dialog, "Über Fritizen" (with the version as its value) the page
  below.

### Menu `#ov-menu`
- Head `.menu-head`: what plays now. `#menu-badge.badge.badge-sm` text + `--badge`;
  `#menu-chan` text (the channel's name; "Fritizen" without a channel); `#menu-now` text (the
  running programme's title); `#menu-fav`, a yellow star at the right, shown by the root class
  `is-fav` while the channel that plays is a favourite.
- `#menu-rows` container (`position: relative`): `#menu-focus.focus-bar` (height 64, pitch
  **64**) and `.menu-row` [11] (`#menu-row-0` … `-10`), height 64: the icon `.menu-ico` with
  `<use href="#m-<icon>">` (symbols `m-epg`, `m-list`, `m-favlist`, `m-favedit`, `m-pick`,
  `m-chan`, `m-settings`, `m-sweep`, `m-diag`, `m-help`, `m-exit`),
  `.menu-label` text (nowrap, ellipsis), `.menu-val` text (`An`/`Aus` of the technical page;
  hidden when empty). Row classes: `is-sel`, `is-group` (a hairline above: the row starts a
  group), `is-off`. Rows come from `FTV.selectors.menuRows` and are written when the menu
  opens or something in them changes; a step only moves the bar and the `is-sel` of two rows.
- At the right so the technical page (left) stays visible while "Technische Infos" is switched.

### Number picker `#ov-pick`
- Title `.pick-title` (static). `#pick-digits` container (`position: relative`) with
  `#pick-focus` (the light box, 72 wide, with static chevrons above and below the digit, moved
  with `translateX(pos * 84px)`) and `.pick-d` [3] (`#pick-d0` … `-2`) text; `is-sel` on the
  digit in the box.
- `#pick-name` text: the channel with that number, or "Kein Sender mit Nummer N" with `is-warn`.
- `.pick-foot` static hint (◄ ► Stelle, OK Umschalten).

### Address entry `#ov-addr`
- Shown instead of the settings while the FRITZ!Box address is entered. Title `.pick-title`
  (static). `#addr-digits` container (`position: relative`) with `#addr-focus` (the light box,
  56 wide, moved with `translateX(pos * 64px + floor(pos / 3) * 28px)`), `.addr-d` [12]
  (`#addr-d0` … `-11`) text with `is-sel` on the digit in the box, and three static
  `.addr-dot` between the groups.
- `#addr-note` text: "Adresse: 192.168.0.1", or with `is-warn` the reason why OK would not
  take the digits.
- `.pick-foot` static hint (◄ ► Stelle, OK Übernehmen).

### Key help `#ov-help`
- Header `.help-head`: static title, `#help-page` text (page title), `#help-count` text
  ("1 / 16") between two chevrons.
- `.help-body` with two columns: `.help-col-base` ("Grundtasten") with `.help-row` [6]
  (`#help-b-0` … `-5`), and `.help-col-extra` ("Abkürzungen: CH-Wippe und Taste 123") with
  `.help-row` [11] (`#help-x-0` … `-10`) and `#help-none` (shown with root class `is-noextra`).
  Each row: `.help-key` text (keycap), `.help-text` text; `is-off` hides an unused row.
  Content: `FTV.createStore.HELP_PAGES` (the key table of `js/state.js`).
- `.help-note` and `.help-foot` static. Opaque, so the technical page below does not show
  through.

### "Über Fritizen" `#ov-about`
- Static text in `index.html`: `.about-head` (title, `#about-version` text, written once at
  start from `FTV.createStore.VERSION`), `.about-body` with two `.about-col` (headings
  `.about-h`, paragraphs `p`): what the app is and that it has no connection with the makers
  of the box and the TV, what goes to the internet, the licence (GPL-3.0-or-later, no
  warranty, where the licence text and the source are), and what else the package contains.
  `.about-foot` static. The renderer (in `js/ui/settings.js`) only shows and hides the
  panel. The licence texts themselves are files of the package: `COPYING`, `NOTICE.txt`,
  `fonts/OFL-*.txt`.

### Infobar `#ov-infobar`
On a gradient that darkens the lower part of the picture; no box.
- Root variants: `is-noepg` (hides the programme lines, shows `#ib-noepg`), `is-ext` (the
  extended info: also shows `#ib-desc`), `is-menu` (the channel menu is open above it; the
  description has at most five lines then), `has-more` (shows `#ib-more`: ► opens that menu).
- Head `.ib-head`: `#ib-badge.badge.badge-md` text + `--badge`; `#ib-num` text; `#ib-name`
  text; `#ib-chips` with `.ib-chip` [4] text (an empty chip is hidden; what a viewer can use:
  `HD` or `Radio`, `AD`, `UT`, `Verschlüsselt`; codec names are on the technical page);
  `#ib-status` text, empty unless there is something to say ("Schaltet um …", "Vorschau – OK
  schaltet um", "Pausiert – Programmdaten werden geladen", "Liste: Favoriten"; class `is-info`
  for the first two, which carry the list's name after " · "); `#ib-clock` text.
- The running programme: `#ib-now` with `#ib-now-title` text (the largest line) and
  `#ib-remain` text ("noch 53 Min"); `#ib-bar` with `#ib-now-time` text (start),
  `#ib-now-fill.fill` (scaleX), `#ib-now-end` text (end) and `#ib-marks.marks`.
- `.marks` (`ui.setMarks`, `js/ui/marks.js`), five `<span>` in this order: the genre as a word, then
  outlined "ab 12", "UT", "AD", "5.1"; an empty one is hidden, `is-none` = all are. Outlined
  = announced for the programme; a filled chip in the head = on at the moment. In the infobar the
  progress bar gives way to them, in the guide's detail card the line before them is cut;
  the title never. The rows of the lists carry none.
- `#ib-desc` text (the description; shown with `is-ext`).
- `#ib-next`: static label "Danach", `#ib-next-time`, `#ib-next-title` text ("noch nicht
  bekannt" without a next programme).
- `#ib-noepg` text (shown with `is-noepg`): "Für diesen Sender liegen noch keine Programmdaten
  vor. …", for an encrypted channel "Verschlüsselter Sender – keine Wiedergabe möglich.".
- `#ib-more`: static, "► Sendermenü" at the right end of the last line.

### Channel menu `#ov-chan`
A panel inside `#ov-infobar`, so the page's layout puts it above the infobar's lines, however
many there are. Static title "Sendermenü"; `#chan-rows` container with `#chan-focus.focus-bar`
(height 72, pitch **72**) and `.opt-row` [6] (`#chan-row-0` … `-5`): `.opt-label` text,
`.opt-val` text. Row classes: `is-sel`, `is-off` (the channel has fewer rows), `is-go` (the row
opens something: no value). Rows come from `FTV.selectors.chanRows`.

### Teletext `#ov-ttx`
- `#ttx-box`: the black page with `#ttx-page`, a canvas. It has 1224 × 924 px while the screen is
  open (40 × 25 cells of 30 × 36 and 12 px around them for the focus ring) and the size 0 while
  it is closed, which gives its memory back. `FTV.ttxDraw` (`js/teletext/draw.js`) draws.
- `#ttx-bar`: `#ttx-prev` with `#ttx-prev-no`, `#ttx-next` with `#ttx-next-no`, `#ttx-sub` with
  `#ttx-sub-no` ("2/3", "2/3 · hält"; `is-off` for a page without subpages), `#ttx-index` with
  `#ttx-index-no` (the page it leads to), `#ttx-number` with
  the digits `#ttx-d0` … `-2`; `is-sel` on the one in focus.
- Everything the screen writes stands on an opaque ground: page and bar are black and dark grey
  without transparency.
- Root class `is-top`: the channel has topics (TOP tables): `#ttx-tprev` and `#ttx-tnext`, each
  with `-no` and `-name` (the topic's page and title), stand outside `#ttx-prev` and `#ttx-next`,
  `#ttx-toc` ("Übersicht", static) in place of `#ttx-index`. The two are 346 px wide whatever
  the title, so that nothing moves while OK steps on; the longest titles recorded (12 capitals,
  204 px) fit into their 217 px, a longer one ends in an ellipsis. `#ttx-leave` shows only while there is no subpage field.
- Root class `is-toc`: the overview is open: the bar has nothing but its keys (`#ttx-toc-hint`, static). The
  overview is drawn on the canvas as cells, 21 rows in two columns; a longer column moves with the
  focus and has an arrow where it goes on. The focus is without the ring, which would reach into the rows
  beside it.
- Root class `is-entry`: a page number is being entered: a ring around `#ttx-number`, `is-sel`
  on the digit, and the footer `#ttx-hint` (static).
- Root class `is-msg`: `#ttx-msg` with `#ttx-msg-title`, `#ttx-msg-text` and the button
  `#ttx-msg-btn` stands in place of page and bar: "Kein Teletext" with "Schließen", or
  "Teletext nicht lesbar" with "Neu versuchen".
- A page not received yet: the rolling header, "Seite 899 wird gesucht" and "12 Seiten
  empfangen", drawn on the canvas as cells; the count moves once a second at most.
- Writes: the renderer keeps the cells it has drawn and draws only the rows that differ
  (`ui.ttxDirtyRows`), each with the rows above and below, into which its letters may reach: two
  rows at the top for a tick of the clock, the rows around the old and the new place for a step
  of the focus, those around flashing letters when they flip. The canvas is
  clipped to these rows, so the picture is the same as after a whole draw. More than 18 rows:
  the whole page. `ui.ttxDraws` = `{ full, part }`, each `{ n, ms, max }`: draws and the time of
  the script in them.

### Digit entry `#ov-digits`
`#dg-text` text (e.g. `1 2 –`), `#dg-name` text.

### Sweep banner `#ov-sweep`
While "Programmdaten laden" runs and the guide is not open: `#sw-title` text ("Programmdaten
werden geladen · Frequenz 3 von 19"), `#sw-detail` text (the time left at about 11 s per
multiplex and the way out: "Noch etwa 3 Minuten · Zurück: abbrechen", below 90 s "Noch etwa
40 Sekunden · …"); `#sw-fill.fill` (scaleX).

### Error `#ov-error`
`#err-title`, `#err-text` text; the warning icon is static. For an error that offers
something the root class `has-action` shows the row `.err-btns`: `#err-btn0` (`#err-label0`
text and `#err-secs`, the seconds left, "9 s"), `#err-btn1`, `#err-btn2` text ("Neu
versuchen", "Einstellungen", "App beenden", or "Einstellungen öffnen" alone; an empty one is
not shown); `is-sel` on the chosen one. The countdown writes `#err-secs` only; its width is
fixed. `#err-hint` text: the line about the other keys, empty beside a single button.
`#err-detail` (the engine's technical text, mono) is hidden; the root class `has-detail`
shows it above the buttons, set only while the setting "Technische Infos" is on (menu, row
"Technische Infos").

### Exit dialog `#ov-exit`
Static texts ("Fritizen beenden?"). Buttons `#exit-btn0` ("Abbrechen") and `#exit-btn1` ("Beenden"); `is-sel` on the
selected one (the light focus, otherwise `--tint-12`).

### Reset dialog `#ov-reset`
The look of the exit dialog. `#reset-title`, `#reset-text` text, buttons `#reset-btn0`,
`#reset-btn1` text (an empty one is not shown) with `is-sel`; without the root class `has-action`
no buttons (the reset is going on). Content: `FTV.selectors.resetView`: the question
"Fritizen zurücksetzen?" ("Abbrechen", "Zurücksetzen"), "Fritizen wird zurückgesetzt …",
"Nicht alles wurde gelöscht" or "Fritizen startet nicht von selbst neu" (both "Neu starten").

### Toast `#ov-toast`
`#toast-text` text: a dark pill, centred in the 800 px wide container, sized to its text.

## 4. State classes at a glance

| Class | On | Effect |
|---|---|---|
| `is-on` | every `#ov-…` | shown |
| `is-sel` | `.list-row`, `.gc-row`, `.gp-row`, `.opt-row`, `.set-row`, `.menu-row`, `.pick-d`, `.addr-d`, `.btn`, `.ttx-item`, `.ttx-d` | under the focus bar: dark text (`--focus-fg`); `.btn` and the teletext bar: the light background itself |
| `is-tuned`, `is-playing` | `.list-row` | the playing channel: play mark in the place of the number |
| `is-fav` | `.list-row`, `#ov-menu` | yellow star (in the menu: in its head) |
| `is-enc` | `.list-row` | lock |
| `is-noprog` | `.list-row` | no progress line |
| `is-running` | `.gp-row` | "Jetzt" |
| `is-active` | `.list-tab` | the chosen list |
| `is-none` | `.list-tab` (guide) | dimmed: a list without channels |
| `is-pane` | `#ov-epg` | the keys act in the programme column |
| `is-group` | `.menu-row` | hairline above |
| `is-info` | `#ib-status` | blue status line |
| `is-warn` | `.gc-status`, `#pick-name`, `#addr-note` | amber |
| `is-off` | rows, focus bars | `display: none` |
| `is-off` | `#video` | `visibility: hidden` |
| `is-plane` | `<html>` | real engine, a TV channel plays: page transparent, `#video` hidden |
| `is-go` | `.set-row`, `.opt-row` | the row opens something |
| `is-none` | `.marks` | nothing to show |
| `has-text`, `is-song` | `#ov-radio` | the station's text; a title with its artist |
| `is-menu` | `#ov-infobar` | the channel menu is open above it |
| `has-more` | `#ov-infobar` | "► Sendermenü" |
| `has-ttx` | `#ov-diag` | the five teletext rows |
| `is-top`, `is-toc`, `is-entry`, `is-msg` | `#ov-ttx` | topics in the bar; overview; page number entry; a message |
| `is-empty` | `#ov-list`, `#ov-epg` | the empty text, no bar |
| `is-empty-fav` | `#ov-list` | the button "Favoriten auswählen" |
| `is-edit` | `#ov-list` | the favourites editor |
| `is-nodata` | `#ov-epg` | "Keine Programmdaten" instead of programmes |
| `is-under` | `#ov-paused` | an overlay is open: the paused screen's text is hidden |
| `is-sweep` | `#ov-epg` | sweep progress in the guide header |
| `is-noepg` | `#ov-infobar` | no-EPG text instead of the programme lines |
| `is-ext` | `#ov-infobar` | the description of the running programme |
| `is-noextra` | `#ov-help` | "Keine Abkürzungen auf dieser Seite." instead of the shortcut rows |
| `has-logo` | `.badge` | the logo (`--logo`) instead of the short name, on the dark tile |
| `is-plate` | `.badge.has-logo` | the light tile instead: most logos of the box maker, few of the picons ([logos.md](logos.md)) |
| `has-action` | `#ov-error`, `#ov-reset` | the row of buttons |
| `has-detail` | `#ov-error` | the technical detail line |

## 5. Row and bar geometry

| Container | Row height = pitch | Rows |
|---|---|---|
| `#list-rows` | 76 | 11 |
| `#epg-chan-rows` | 76 | 11 |
| `#epg-progs` | 66 | 8 |
| `#chan-rows` | 72 | 6 |
| `#set-rows` | 64 | 10 |
| `#menu-rows` | 64 | 11 |

The same numbers are tokens (`--row-list`, `--row-gc`, `--row-gp`, `--row-opt`, `--row-set`,
`--row-menu`) and constants of the renderers (`PITCH`).

## 6. Design tokens (`:root` in `css/app.css`)

- Stage: `--stage-w` 1920px, `--stage-h` 1080px, `--safe-x` 96px, `--safe-y` 54px.
- Colours: `--accent` #2563EB, `--accent-hi` #5B9BFF (progress fills and marks on dark
  surfaces), `--fg` #F5F5F7, `--fg-white`, `--fg-muted`, `--fg-soft`, `--fg-body` (the text
  colour at three strengths), `--ink` #0B0D12, `--info` #8AB4F8, `--warn` #F5B942,
  `--fav` #FFCC33, `--fav-on-focus` #C98A00, `--red` #E5484D, `--badge-default` #1B3050,
  `--tile-dark` #14161C and `--tile-light` #FFFFFF (the two grounds of a logo; `js/logos.js`
  measures against their luminance).
- Focus: `--focus-bg` (light), `--focus-fg` (dark text on it), `--focus-fg-soft`,
  `--focus-track`, `--focus-fill`, `--focus-fav`.
- Surfaces: `--bg-stage` #000, `--bg-radio`, `--bg-paused`, `--panel` rgba(18,20,26,.90),
  `--panel-solid`, `--panel-edge` (inset hairline), `--panel-shadow`.
- Tints and lines (white at alpha): `--tint-06/-08/-12/-20`, `--track` (.20), `--line` (.09).
- Radii: `--r-4 -8 -10 -14 -16 -28`, `--r-pill`.
- Type sizes: `--fs-18 -19 -20 -21 -22 -24 -26 -28 -30 -32 -34 -36 -40 -44 -52 -64 -72` (px);
  weights `--fw-regular` 400, `--fw-medium` 500, `--fw-semi` 600, `--fw-bold` 700; families
  `--font-ui` (`Inter, sans-serif`), `--font-mono` (`'JetBrains Mono', monospace`).
- Motion: `--fade` 160ms, `--ease`; row geometry tokens (section 5).
- Runtime custom properties: `--badge` on any `.badge` and on `#radio-glow` (channel colour),
  `--logo` on a `.badge` with a logo.

## 7. Baseline rules the CSS follows

The baseline is Chromium 76 (the test TV runs Chromium 85): no `inset`, no flexbox `gap` (spacing
by margins, `> * + *`); `tools/check-compat.sh` enforces both. Transitions only on `opacity` and `transform`. No `backdrop-filter`. Gradients
and shadows are used where they are painted once: the infobar's gradient and the panels'
shadow belong to an element that is shown and hidden by `opacity`, never resized. Checked on
the PC; how the fades, the slide and the gliding bar run on the TV is unchecked ([known-issues.md](known-issues.md), issue 15).

## 8. Pictures of the screens

```sh
tools/serve.sh 8137 &                           # serves the repository root on 127.0.0.1
dev/ux/shots.sh build/ux/new                    # every screen as a PNG, about one minute
```

`dev/ux/shots.sh` drives the real app with the mock engine through `dev/drive.html` in
headless Chromium (`tools/screenshot.sh`): `dev/drive.html?keys=<keys>` presses the keys
listed, `&scene=<url>` puts a still picture behind the overlays while a TV channel plays,
`&fade=0` turns the transitions off, `&cls=<classes>` adds classes to the app's `<html>` (to
try a variant of the styles). The script's head names its options; its key lists are the
shortest way to each screen and a good start for a picture of any other state.
