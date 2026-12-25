# Channel logos

How Fritizen shows a logo in a channel's tile: where the pictures come from, how a channel
finds its logo, what the app does with the file, and what leaves the home network.

## 1. In short

The setting **"Senderlogos"** has three values:

| value | source | tile |
|---|---|---|
| **Aus** (as delivered) | none: no request leaves the home network, every tile shows the short name on the channel's colour | – |
| **Von FRITZ! (AVM)** | the box maker's server `tv.avm.de`, which the FRITZ!Box's own interface uses | white |
| **Picons** | the free picons collection at GitHub (`raw.githubusercontent.com`) | dark |

- **Each value asks its own source only.** A channel without a logo there keeps its short name.
- The package and the repository hold **no logo**. A logo loads on the user's own choice, from
  the source to the user's TV.
- The TV asks for a logo **once in 30 days**. It checks the file, measures the picture, cuts it
  to what is drawn, scales it to tile size and keeps the result. That there is no logo for a
  channel is kept as well.
- **The colours of a logo are not touched.** A logo that would not be seen on the tile of its
  source gets the other tile.
- **Nothing is pinned to a known state**: a logo that is replaced or taken out at its source is
  so on the TV within about 30 days, without a new version of the app. In place of checksums
  there are rules for what a file may be ([section 4](#4-what-a-file-may-be)).

An installation of 1.0 with logos on goes on with "Von FRITZ! (AVM)"; one with "Aus" stays off
(`js/state.js`). A new installation starts with "Aus".

## 2. The sources

Counted in December 2026, over the 211 names of `dev/logos/names.txt` (106 TV, 105 radio; one
cable list):

| | Von FRITZ! (AVM) | Picons |
|---|---|---|
| where | `https://tv.avm.de/tvapp/logos/`, with `hd/` and `radio/` below it; no listing | `https://raw.githubusercontent.com/picons/picons/master/build-source/logos/` |
| how a channel finds its logo | a file name made from the channel name by a rule | a table of names in the package |
| found | **203** | **183**; local stations are missing more often |
| look | files dated 2015 to 2026, about half of them of 2015 and 2016; several show a broadcaster's earlier look | mostly current |
| drawn for | a light ground | many in a version for a dark ground |
| format | PNG, 0.6 to 59 kB | SVG, some PNG; half of them under 3.5 kB, the largest of the sample 969 kB |
| licence stated | none found | GPL-3.0 for the collection |
| a missing logo | HTTP 404 **with a PNG** (a grey TV set), or a stand-in picture with status 200 | HTTP 404 |
| may a web page read the file | no (no CORS header); the TV's app may all the same | yes |

A logo is a broadcaster's mark whatever its source and whatever the licence of the file says.
Fritizen does not redistribute any. This is a description, not legal advice.

That the box's own interface takes its logos from `tv.avm.de` is *reported* (by televido-fritz's
documentation), not measured here. More on that server:
[fritzbox.md](fritzbox.md#11-notes-for-televido-fritz).

GitHub's raw files are loaded directly, with no delivery network of a third party in between.
GitHub limits how many files one address may ask for; the loader asks for one after the other
and treats a refusal as a failure, to be tried again later. No limit was met in the tests.

## 3. From a channel name to a file

### Von FRITZ! (AVM)

`js/logo-names.js`, `candidates(name, kind)`. The rule and its tables of exceptions are
those of televido-fritz (`src/fritzbox/tvapp.rs`), written anew in JavaScript:

1. **The file name:** the channel name in lower case; `ä ö ü ß` written out (`ae oe ue ss`);
   letters, digits, `*`, `(` and `)` kept; spaces, `_`, `/` and `+` made one `_`; every
   other sign dropped (`.`, `-`, `,`, accents, other scripts); no `_` at the end.
   "BR Fernsehen Süd HD" → `br_fernsehen_sued_hd`, "1-2-3.tv HD" → `123tv_hd`.
2. **The directory** by the channel's kind ([engine-interface.md](engine-interface.md),
   `Channel.kind`): an HD channel in `hd/`, a radio channel in `radio/`, an SD channel in
   the top directory. A TV channel gets the other of its two directories as a second
   candidate (TV5MONDE has its logo in `hd/`).
3. **Exceptions**, 14 file names that do not follow the rule (`kabel_eins` → `kabel1`,
   `prosieben` → `pro7`, `hrfernsehen_hd` → `hr_hd`, `ndr_903` → `ndr903`, …), and five
   groups of regional HD channels that share one logo (`wdr_hd_…` → `wdr_hd`, `ndr_fs_…` →
   `ndr_hd`, `rbb_…`, `mdr_…`, `br_fernsehen_…`). The regional windows without a file of their own
   (`rtl_bayern_…`, `sat1_hh…`, `sat1_ns…`) get the channel's logo.

So a TV channel has two candidates, a radio channel one, a name without a letter of the
rule none. The candidates are made in the channel worker (`js/engine.worker.js`, every
`build`) and reach the interface as `Channel.logo`; the first candidate is the logo's key.
The mock engine does the same on a PC page. A candidate is the fixed base and a file name of
`a-z 0-9 _ * ( )`: a channel name cannot lead anywhere else.

Nothing looser: no guessing of similar names. A channel the rule does not find keeps its
short-name tile.

**Counting what the server has** (`dev/logos/count.js`; a request per candidate, which
carries a file name made from a channel name and nothing else):

```sh
node dev/logos/count.js                                      # the names of dev/logos/names.txt
node dev/logos/count.js --mock --save build/logos/mirror     # and a copy of the files for PC pages
```

### Picons

The collection names its files its own way, so a table is needed: `js/picons-table.js` (791
logos, 2954 names, 43 kB, about 14 kB packed), read by `js/picons.js` when the source is first
used. It holds file and channel names only.

1. **The key:** the channel name in lower case, `ä ö ü ß` written out, `+` as `plus`, `&` as
   `and`, accents dropped, then only letters and digits. "BR Fernsehen Süd HD" →
   `brfernsehensuedhd`. A name in another script has none.
2. **Looked up** as it is, then without "HD" or "SD" at its end. Nothing looser.
3. **The candidates** are the versions of that logo: `light` (made for a dark ground),
   `default`, `white`, those that there are. An address is the fixed base and a file name of
   the table: a channel name cannot lead anywhere else.

`dev/logos/picons.js` makes the table from the collection's index files: the channels its index
names for the German cable networks, and the names in `dev/logos/names*.txt` (one cable list, and
the free channels of Vodafone, PYUR, NetCologne, M-net, wilhelm.tel and willy.tel). Files that the
rules of [section 4](#4-what-a-file-may-be) refuse are left out.

```sh
git clone --depth 1 --filter=blob:none --no-checkout https://github.com/picons/picons.git build/logos/picons-clone
node dev/logos/picons.js build/logos/picons-clone
```

**When a new table is needed:** only when channels are new or renamed. An old table ages
slowly: against the collection's state of December 2026, one of January 2025 would have missed 1
of 160 logos, while 8 changed logos would have arrived by themselves. If the whole collection
moved or closed, every tile would show its short name and the technical page would count no
logos; the other source is not affected.

## 4. What a file may be

The server answers every address with a picture, so "a picture came" says nothing
(`js/logos.js`, `fileKind` and the status):

| answer | meaning |
|---|---|
| status 200, a PNG | the logo |
| status 404 (with a PNG of a grey TV set) | no file of this name: the next candidate, or no logo |
| status 200, one of the known **stand-in pictures** | the maker's own "no logo" for this name: treated like 404 |
| any other status, no answer, a file that is not a PNG (or a safe SVG, [below](#svg-files)), is over 1 MB or over 4096 px a side, or cannot be drawn | a failure: tried again later, not kept as "no logo" |

A stand-in picture is known by its size in bytes and a checksum (FNV-1a) of the file. Three
are known: the picture sent with 404 (1394 bytes), the one under
`service_11000.png` and `service_65534.png` (1220 bytes), and the one under
`hd/ardtestr.png` (591 bytes). A stand-in that the server gets later and that is not in the
list is shown as a logo: a grey TV set in the tile, which harms nothing.

A picons file is only known to be missing by its 404.

### SVG files

An address that ends in `.svg` is read as an SVG (`js/logos.js`, `svgText`), every other one
must be a PNG. The file is text of at most 1 MB in UTF-8 with a size (`viewBox`, or width and
height). It is **not drawn** when it holds any of these, none of which a logo needs:

- scripts and event handlers (`<script>`, `onload=` …), animation;
- pictures and pages inside it (`<image>`, `<foreignObject>`, `<iframe>` …), filters;
- links to anything but a part of itself (`href`, `url(…)`, `@import`, style sheets);
- entities defined in the file, or more than 16 `<use>` copies: a small file can become a huge
  drawing with them.

A file that passes is drawn as an image only, never put into the page. A browser runs no script
and loads nothing for an SVG in an image anyway; the check is a second barrier. The app keeps
and shows its own PNG of it, not the file.

Of the 1193 files that belonged to the names of a first table, 15 were refused: 6 for their
size, 9 for what is in them. They are not in the table; all files of the present one pass. A file that changes later so that it is refused
gives the short name.

## 5. From a candidate to a tile

`js/logos.js`:

1. **What was kept first.** IndexedDB, database `fritizen-logos`, one record per logo: the key
   (the first candidate URL), the PNG bytes in two sizes, the tile it stands on, the number
   of the rules the pictures were made by (`RULES`), the time; or only "no logo" and the
   time. A record younger than 30 days needs no request. An older logo is shown at once and
   then asked for anew; when no answer comes it stays. A picture made by other rules (an
   update of the app) is not shown but loaded anew. Without IndexedDB the loader works from the
   network every time. The records of both sources stay, so changing between them costs no new
   request; records of any other address are dropped once per run.
2. **Ask.** The candidates in order, each as a file by `XMLHttpRequest` (not as an `<img>`:
   the status is needed, and the pixels of a picture of another origin without CORS headers
   cannot be read). The first that is a logo ([section 4](#4-what-a-file-may-be)) is taken.
3. **Measure.** For every drawn pixel (alpha ≥ 16) the contrast ratio to a tile is turned into
   "how well it is seen": 0 at 1.6 : 1 or less, 1 at 4.5 : 1 or more, linear in between; the
   figure is the mean over what is drawn, weighted by alpha. Once for the dark tile, once for the
   light one.
4. **Choose the tile** (`verdict`). A logo stands on the tile of its source, unless:
   - *AVM, light tile:* it is seen there at less than 0.36 and better by more than 0.4 on the
     dark one (white letters: sixx, RTLZWEI, NITRO). The distance keeps a logo with black
     letters beside a yellow sign on the light tile (SR kultur).
   - *Picons, dark tile:* it is seen there at less than 0.3 and better on the light one. Then the
     **next version of the logo is tried first**; only when none is seen does the first one get
     the light tile.
   - *A picture with a ground of its own* (four opaque corners) stays on the tile of its source,
     which is its margin; one saved on white gets the light tile, where the white goes on.
5. **Cut and scale.** The picture is cut to what is drawn plus one pixel and scaled to fit
   288 × 152 px, not enlarged beyond its own pixels (an SVG is drawn at three times that size
   first), and a second time to fit 74 × 38 px, the inside of the lists' tile, which then draws
   it without scaling. Both are stored as PNG and shown from `blob:` URLs. A logo that was found
   after an earlier candidate got no answer is shown but not stored: the next start asks again.
6. **Keep in memory.** The loader holds an `Image` of both pictures for as long as the page
   lives, and hands a logo to the interface only when they are loaded. A `blob:` picture that
   nothing holds is loaded anew whenever a tile shows it: it arrives a frame or more after the
   row, which is then drawn a second time.

The marks were set by looking at the logos of the sample (`dev/logos/sheet.html`), not derived;
a logo outside the sample may show another case. A mid blue on the dark tile (NDR, Das Erste,
phoenix from Picons) has about 3 : 1: it is there, but dull from across a room.

**Order of work.** A tile on the screen asks for its logo (`ui.setTile`); up to four loads
run at once, the newest request first. Four seconds after a channel list arrived the loader
starts on the rest of the list, one logo at a time with 120 ms between, beginning at the
current channel, and gives way to any tile that asks. Finished logos go to the store in
batches (`store.setLogos`, 80 ms for a tile, 600 ms for the background work), so the lists
are redrawn seldom.

**Failures.** A candidate without an answer is passed over. If a channel's logo cannot be
decided for that reason, the tile keeps its short name and the loader tries the logo again
by itself five minutes later, at most twice more. A tile that is drawn anew asks for a
failed logo as well, so that it comes with a tile's priority once a new try is due.

**No internet.** Five failed logos in a row are taken as "the internet is not reached" (an
outage, or a TV that is kept off the internet): the loader stops asking, tries one logo five
minutes later and, if that fails, once more after another five minutes; then it asks no more
in this run. So a TV without internet makes a handful of requests per start, not hundreds.
The try after a pause is made with a logo that has not failed before, so that one broken
file cannot keep the loader pausing; an answer ends the pause at once, and "no logo" is an
answer. Kept pictures are shown all the same, those older than 30 days too. A new channel
list, or the setting switched off and on, starts afresh.

## 6. What the interface shows

| state of a tile | classes of `.badge` | look |
|---|---|---|
| no logo (setting off, none at the source, not loaded yet, failed) | – | the short name on the channel's colour |
| logo on the dark tile | `has-logo` | the picture on `--tile-dark` (#14161C, close to the panels), `--logo` holds its URL |
| logo on the light tile | `has-logo is-plate` | the picture on `--tile-light` (white) |

The tile keeps its ground on the light focus bar. Tiles: channel list, guide and menu head
92 × 52 px, infobar 122 × 70, radio screen 320 × 180. The tiles of 92 × 52 take the small
picture, the others the large one (`ui.setTile`). A logo is never cut or stretched, so a
wide word mark fills the width of the list's tile and little of its height.

"Senderlogos" is the fifth row of the settings; its description names the server that is asked.
Changing it stops the loading for the former source (a file on its way is finished); pictures
already loaded stay. The technical page has a row "Senderlogos":
"AVM · 203 von 211 · neu 12 · Fehler 0" = the source, logos there of those looked for (channels
with the same first candidate count once), how many of them were loaded from the internet in this
run, and how many loads failed; "aus" with the setting off.

## 7. On the PC

A PC page loads no logos unless told to, so that tests and the desktop runs stay off the
internet: `logos=1` (AVM) or `logos=2` (Picons) for `dev/drive.html`, or
`FTV.app.logos.enable()` with the setting on. A PC page cannot read the box maker's server (no
CORS headers; a desktop browser refuses, the TV's app does not), so it loads from **a copy of
the server's files** beside the page: `dev/drive.html?logos=1&mirror=/build/logos/mirror/`,
`window.FTV_LOGO_MIRROR`, or `FTV.app.logos.enable({ mirror })`. The copy is made by
`dev/logos/count.js --save` and is git-ignored; a missing file is a 404 there too. The fake TV
of the desktop runs sets `window.FTV_LOGOS = false`; the run `logos` of `dev/q1/desktop.js`
brings a server of its own with made-up pictures.

`dev/logos/sheet.html` (served by `tools/serve.sh`) runs names and loader over the channel names
of `dev/logos/names.txt` and shows every tile with its figures (how well the logo is seen on the
dark tile / on the light tile, and the tile): the tool for tuning the marks of section 5.
`source=picons` takes the collection, `size=xl` shows the large tile, `names=A|B` (with
`kind=radio` for radio stations) only these channels.

```sh
node dev/logos/count.js --mock --save build/logos/mirror
tools/serve.sh 8137 &
SHOT_BUDGET=200000 tools/screenshot.sh 'http://127.0.0.1:8137/dev/logos/sheet.html?part=1/3' build/logos/sheet1.png 1920 1200
SHOT_BUDGET=200000 tools/screenshot.sh 'http://127.0.0.1:8137/dev/logos/sheet.html?source=picons&part=1/3' build/logos/picons1.png 1920 1200
SHOT_BUDGET=40000 tools/screenshot.sh 'http://127.0.0.1:8137/dev/drive.html?fade=0&logos=1&mirror=/build/logos/mirror/&hold=1&keys=ok,down*3' build/logos/list.png
```

## 8. What is checked

### On the PC

Desktop Chromium, from copies of both sources' files, over the 211 names; every tile was looked
at on the sheet:

| | on the light tile | on the dark tile | without a logo | failed files |
|---|---|---|---|---|
| Von FRITZ! (AVM) | 192 | 11 | 8 | 0 |
| Picons | 2 | 181 | 28 | 0 |

- AVM, not found: the operator's information channel, four radio stations, and three names that
  have a stand-in picture (Service 11000, Service 65534, ARD-Test-R).
- Picons, first candidates of the sample: 170 files, 4.6 MB in all.
- The free channels of the larger cable operators, December 2026, as channels / with a logo at AVM /
  with a logo in the picons table:

  | operator | TV | radio |
  |---|---|---|
  | Vodafone, Berlin and Munich (scan) | 93 / 92 / 92 | 106 / 105 / 97 |
  | Vodafone West | 86 / 85 / 86 | 87 / 86 / 84 |
  | PYUR | 105 / 105 / 105 | 72 / 72 / 71 |
  | NetCologne | 81 / 81 / 81 | 72 / 71 / 68 |
  | M-net, Munich | 124 / 123 / 124 | not listed |
  | wilhelm.tel | 162 / 154 / 152 | not listed |
  | willy.tel | 166 / 159 / 155 | 111 / 111 / 85 |

  Vodafone's first row has the names of channel scans published at GitHub; the others are the
  operators' lists (Vodafone West: a forum's), where a printed name was put into the broadcast form
  when the two are known to differ. What a box reads there may be spelled otherwise and then has no
  logo. Encrypted channels are not counted: the app cannot play them.
- The channel list was looked at with both sources, for Picons at the real addresses under the
  page's own Content-Security-Policy, the files answered from the copy.
- The rules of sections 3 to 5 and the interface's part: `test/logos.test.js`; the setting and
  what becomes of the one of 1.0: `test/persistence.test.js`; the measurement driver's part with
  a server of its own: `node dev/q1/desktop.js --run logosCount,logos`.

### On the TV: the first load from the box maker's server

With the build of 1.0, whose loader also changed colours for the dark tile:

One unattended run, no logo kept before it, a channel playing (the part `logos` of the
measurement driver without its scrolling, [dev/q1/RUN.md](../dev/q1/RUN.md)):

- **The TV's app may read the server.** 209 requests to `https://tv.avm.de` by
  `XMLHttpRequest`, none without an answer, although the server sends no CORS headers; the
  policy in `index.html` and the package's four privileges allow it.
- **199 of the 207 list entries with a candidate got a logo** (195 different logos, 8 entries
  the server has none for), every one with its small picture; at
  that time all of them on the dark tile. That
  is about 2 MB for a list of this size.
- **The first load took 55 s:** the 4 s the loader waits after the list, then one logo after
  the other with 120 ms between, about a quarter of a second per logo, the request, the
  lightening of that time and the two PNGs included.

### On the TV: the lists with logos

One unattended run (the part `logos` of the measurement driver). The channel list of 104 rows,
103 steps per pass with a held key, a channel playing behind it, all 180 logos of the list
there. The logos came from another source, the picons collection
(an earlier build, by way of jsDelivr); a tile draws a PNG of its own size whatever the
source.

| variant | ms per step at full speed (down / up) | frames over 20 ms at full speed (down / up, of about 222) | first pass down, 100 ms apart: frames over 34 ms / over 50 ms / long tasks |
|---|---|---|---|
| `off`: no logos | 35.1 / 34.6 | 32 / 24 | 5 / 2 / 2 |
| `plain`: the large picture, not held in memory | 36.7 / 37.1 | 46 / 49 | 13 / 3 / 4 |
| `pinned`: the large picture, in memory | 36.0 / 36.9 | 45 / 48 | 6 / 1 / 1 |
| `small`: the small picture, in memory (the app as it is) | 35.4 / 35.8 | 31 / 39 | 4 / 2 / 1 |
| `offAgain`: no logos, at the end | 35.3 / 35.1 | 37 / 33 | 3 / 1 / 1 |

- **The app's way (`small`) is within the spread of the two passes without logos.** This is
  why the loader makes a small picture and holds both in memory (steps 6 and 7 of
  [section 5](#5-from-a-candidate-to-a-tile)).
- The large picture that nothing holds (`plain`) cost about 2 ms per step at full speed (5 %),
  half again as many late frames, and a slight drag of the lists that can be seen.
- One run, one pass per variant: the two variants without logos differ by up to 13 late
  frames, differences of that size say nothing.
- Apart from logos, a step of the list cost about 14 ms of work in its frame in every variant
  of this run; more on the lists: [measurements.md §9.2](measurements.md#92-lists).

### Not checked

On the TV, nothing of the three values yet: the look of the white tiles, whether the TV draws the
SVG files of the picons collection and how long its first load takes. The rest: a TV without
internet (PC tests only: the loader stops asking after five failures); the lists scrolled with
the logos of the box maker's server; whether the picture holds during the first load.

## 9. What leaves the home network

With "Aus" there is no request at all; the app then talks to the box only.

With a source chosen, the TV sends HTTPS requests to that server and no other (`tv.avm.de` or
`raw.githubusercontent.com`): one per candidate it asks for, mostly one or two per channel of the
list. A logo that was made into a tile is kept, and so is "no logo"; neither is asked for again
within 30 days. A candidate that got no answer is asked for again at the next start.

The server sees the TV's public address, the browser's usual request headers (among them
that it is a Samsung TV), and the file names, which tell **which channels are in the list**. At
the box maker's server that includes channels without a logo, local stations among them; at
GitHub only channels the table has. The first requests after a start are those of the channel in
use and its neighbours. The box maker's own interface asks its server for the same files from
the browser of whoever opens it; GitHub belongs to Microsoft and is a third party.

Nothing else is sent: no address of the home network, no identifier of the TV or the box, no
cookie the app sets.

## 10. Alternatives considered

- **Logos in the package:** no upkeep of sources, but the project would redistribute marks of
  broadcasters and could have to answer for each of them at short notice.
- **Checksums for the picons files:** would have to be renewed with the app for every changed
  logo, which until then would be missing. What they protect against, a harmful file, is met by
  the rules of section 4; that a wrong but harmless picture appears is accepted.
- **A delivery network (jsDelivr) for the collection:** one more party that can be blocked or
  fail, and nothing gained but speed.
- **Logos from Wikipedia or Wikimedia Commons:** no name scheme, and loading by other people's
  apps is not wanted there without care for their rules.
- **Lightening the box maker's logos for a dark tile** (1.0): uniform tiles, but the app changed
  the colours of marks, with 8 kB of rules that were wrong about some logos.
- **Picons first, the box maker's logos for the gaps:** more logos, but two servers learn the
  list, and the tiles are a patchwork of white and dark.
- **The broadcast itself** carries no logo (DVB service tables have none).
