# Channel logos

How Fritizen shows a logo in a channel's tile: where the pictures come from, how a channel
finds its logo, what the app does with the file, and what leaves the home network.

## 1. In short

- The logos are those the **FRITZ!Box's own interface** shows: files on the box maker's
  server `tv.avm.de`. The package ships **no logo files** and no table: the file name is
  made from the channel's name by a rule (`js/logo-names.js`).
- The TV asks for a logo **once in 30 days**. It measures the picture, cuts it to what is
  drawn, scales it to tile size and keeps the result. Every later start shows the kept
  picture without a request. That the server has no logo for a channel is kept as well.
- Every logo stands on the **dark tile**. The server's logos are drawn for a light ground, and
  the server has no versions for a dark one. So the app **lightens what a dark tile would swallow** of a logo (a black word
  becomes a white one, a dark blue sign a light blue one) and takes out a white ground a file
  was saved on; colours that are seen stay as they are. A channel without a logo keeps its
  short name on its colour.
- The setting **"Senderlogos"** (on as delivered) switches all of it. Off: no request leaves
  the home network, and every tile shows the short name on the channel's colour.

The source ranks above the look of the logos ([architecture.md](architecture.md), section 9,
D17): the pictures are those of the box maker's own interface, and no third party stands in
between. Why not another: [section 10](#10-alternatives-considered).

## 2. The source

What the server has, counted in December 2026:

| | the box maker's server |
|---|---|
| where | `https://tv.avm.de/tvapp/logos/`, with `hd/` and `radio/` below it; no listing |
| how a channel finds its logo | a file name made from the channel name ([section 3](#3-from-a-channel-name-to-a-file)); the box's lists and the server's files come from one maker |
| found for the sample list (211 names) | **203** |
| licence stated | none found |
| state | files dated 2015 to 2026 (`Last-Modified`), about half of them of 2015 and 2016; several logos show a broadcaster's earlier look |
| drawn for | a light ground: on a dark one many lose their dark parts |
| format | PNG, 0.6 to 59 kB, 107 to 905 px wide |
| a missing logo | HTTP 404 **with a PNG** (a grey TV set, 192 × 160) |
| stand-in pictures | under a few names a file with status 200 that shows the same grey TV set (240 × 100) |
| may a web page read the file | no (no CORS header); the TV's app may all the same, see [section 5](#5-from-a-candidate-to-a-tile) |
| cache lifetime the server names | 30 days |

That the box's own interface takes its logos from this server is *reported* (by
televido-fritz's documentation), not measured here.

A logo is a broadcaster's mark whatever its source. Fritizen does not redistribute any: the
repository and the package hold the rule and a few file names, no picture.

More on the server: [fritzbox.md](fritzbox.md#11-notes-for-televido-fritz).

## 3. From a channel name to a file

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
   `ndr_hd`, `rbb_…`, `mdr_…`, `br_fernsehen_…`).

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

## 4. What a file of the server is

The server answers every address with a picture, so "a picture came" says nothing
(`js/logos.js`, `fileKind` and the status):

| answer | meaning |
|---|---|
| status 200, a PNG | the logo |
| status 404 (with a PNG of a grey TV set) | no file of this name: the next candidate, or no logo |
| status 200, one of the known **stand-in pictures** | the maker's own "no logo" for this name: treated like 404 |
| any other status, no answer, a file that is not a PNG, is over 1 MB or over 4096 px a side, or cannot be drawn | a failure: tried again later, not kept as "no logo" |

A stand-in picture is known by its size in bytes and a checksum (FNV-1a) of the file. Three
are known: the picture sent with 404 (1394 bytes), the one under
`service_11000.png` and `service_65534.png` (1220 bytes), and the one under
`hd/ardtestr.png` (591 bytes). A stand-in that the server gets later and that is not in the
list is shown as a logo: a grey TV set in the tile, which harms nothing.

## 5. From a candidate to a tile

`js/logos.js`, one logo at a time:

1. **What was kept first.** IndexedDB, database `fritizen-logos`, one record per logo: the key
   (the first candidate URL), the PNG bytes in two sizes, the tile it stands on, the number
   of the rules the pictures were made by (`RULES`), the time; or only "no logo" and the
   time. A record younger than 30 days needs no request. An older logo is shown at once and
   then asked for anew; when no answer comes it stays. A picture made by other rules (an
   update of the app that changed steps 3 to 5) is not shown but loaded anew. Without
   IndexedDB the loader works from the network every time. Records whose keys do not
   begin with the server's address are dropped once per run.
2. **Ask.** The candidates in order, each as a file by `XMLHttpRequest` (not as an `<img>`:
   the status is needed, and the pixels of a picture of another origin without CORS headers
   cannot be read). The first that is a logo ([section 4](#4-what-a-file-of-the-server-is))
   is taken.
3. **Cut and scale.** The picture is cut to the box of what is drawn (alpha ≥ 16) plus one
   pixel and scaled to fit 288 × 152 px, not enlarged beyond its own pixels.
4. **Measure.** For every drawn pixel the contrast ratio to the dark tile is taken and turned
   into "how well it is seen": 0 at 1.6 : 1 or less, 1 at 4.5 : 1 or more, linear in
   between; the logo's figure is the mean over what is drawn, weighted by alpha. A pixel
   below 2.5 : 1 counts as lost. A logo that is seen at 0.62 or better with less than 6 % of
   it lost stays as it is (Kabel Eins, sixx). So does a picture whose four
   corners are opaque and not light: it brings its own ground, the tile is its margin (ntv,
   WELT).
5. **Make it a logo for the dark tile** (`relight`), in this order:
   - *A light ground is taken out.* When the four corners are opaque and light and so is most
     of the picture's edge, the file was saved on a white page (VOX, N24 DOKU, Handystar TV).
     Every pixel becomes what was drawn on that page, with the alpha that gives the same
     picture on it: white becomes clear, a grey between a black letter and the page becomes
     black at half strength. White letters in such a logo are page as well. When only the
     corners are light (a dark box with round corners, saved on white),
     only they are taken out, from each corner over what is mostly page.
   - *The dark pieces are found*: pixels of the dark half (the largest and the smallest of
     R, G, B together 255 or less) that hang together.
   - *A piece that meets the tile is lightened.* Its lightness is mirrored: black becomes
     white, a dark blue a light blue; the hue and the spread between the channels stay
     (NDR, WDR, Das Erste, DMAX, tagesschau24). What is still below 3 : 1 then, a pure blue,
     is mixed with white until it is not. A red or an orange is a colour of the middle and
     changes little or not at all.
   - *A piece inside a light shape is left alone*: black letters in a yellow box do not meet
     the tile and are seen against the box (the "3" of BAYERN 3).
   - *A piece that carries the drawing is left alone.* Lightened, a dark box would wipe out
     the white letters in it. So the edges at a piece are counted: two opaque pixels two
     apart with 2 : 1 or more between them. An edge is gone when less than 1.5 : 1 or less
     than three tenths of it would be left. A piece stays dark when more than 12 % of its
     edges would go and more of them than 1 % of its pixels. Such a box stands on the dark
     tile as the dark box it is, the tile around it being as dark: Klassik Radio, Rockland,
     the "neo" of zdf_neo HD, the "info" of ZDFinfo HD (the "HD" beside them is lightened).
   - *Outlines do not count as drawing.* A yellow "1" with a thin dark outline (SWR1) is
     still a "1" when the outline turns light, and so is a dark sign with a white rim, left
     over from the white page it was cut out of (NDR Info Spezial): an edge is not counted
     when the tile is within 8 pixels behind its dark side or within 4 behind its light one.

   The lightened logo is used when it is then seen better than before. The **light tile** is
   left for the logo that this cannot help and that is seen at less than 0.12 on the dark
   tile, a dark box with next to nothing in it; none of the 203 is one.
6. **Scale again and store.** The picture is scaled a second time to fit 74 × 38 px, the
   inside of the lists' tile, which then draws it without scaling. Both are stored as PNG and
   shown from `blob:` URLs. A logo that was found after an earlier candidate got no answer is
   shown but not stored: the next start asks for the first candidate again.
7. **Keep in memory.** The loader holds an `Image` of both pictures for as long as the page
   lives, and hands a logo to the interface only when they are loaded. A `blob:` picture that
   nothing holds is loaded anew whenever a tile shows it: it arrives a frame or more after the
   row, which is then drawn a second time.

The mark of 0.62: a mid blue on the dark tile has about 3 : 1. It is there, but dull from
across a room.

**What this does to a logo.** The app changes colours of trade marks: where a
channel draws its name in black or dark blue for a white page, the tile shows it in white or
light blue. Channels do the same in their own versions for dark grounds; here a rule does it,
and a rule can be wrong about a logo. What it gets wrong in the sample, all of it readable:
- a file with white filled into its letters keeps them dark (NDR 1 Nieders. HAN);
- pale parts of a logo saved on white nearly vanish with the page;
- a logo whose colours are of the dark half but seen (a red) gets a little lighter.

The rule's figures were set by looking at the 203 logos of the sample
(`dev/logos/sheet.html`), not derived; a logo outside the sample may show another case.

**What it costs.** The lightening is paid once per logo, and again only when the logo is asked
for anew after 30 days or the rules changed (`RULES`). A list draws kept pictures and computes
nothing.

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
| no logo (setting off, no logo at the server, not loaded yet, failed) | – | the short name on the channel's colour |
| logo | `has-logo` | the picture on `--tile-dark` (#14161C, close to the panels), `--logo` holds its URL |
| a logo that is lost on the dark tile and cannot be lightened (none in the sample) | `has-logo is-plate` | the picture on `--tile-light` (#F1F2F4) |

The tile keeps its ground on the light focus bar. Tiles: channel list, guide and menu head
92 × 52 px, infobar 122 × 70, radio screen 320 × 180. The tiles of 92 × 52 take the small
picture, the others the large one (`ui.setTile`). A logo is never cut or stretched, so a
wide word mark fills the width of the list's tile and little of its height.

The setting "Senderlogos" (An/Aus) is the fifth row of the settings. Switching it off stops
the loading (a file on its way is finished, nothing further is asked for); pictures already
loaded stay in memory and in the store, so switching on again needs no request for them. The
technical page has a row "Senderlogos": "203 von 211 · neu 12 · Fehler 0" = logos there of
those looked for (channels with the same first candidate count once), how many of them were
loaded from the internet in this run, and how many loads failed; "aus" with the setting off.

## 7. On the PC

A PC page loads no logos unless told to, so that tests and the desktop runs stay off the
internet: `logos=1` for `dev/drive.html`, or `FTV.app.logos.enable()`. And it cannot read
the logos' server at all (no CORS headers; a desktop browser refuses, the TV's app does
not), so it loads from **a copy of the server's files** beside the page:
`dev/drive.html?logos=1&mirror=/build/logos/mirror/`, `window.FTV_LOGO_MIRROR`, or
`FTV.app.logos.enable({ mirror })`. The copy is made by `dev/logos/count.js --save` and is
git-ignored; a missing file is a 404 there too. The fake TV of the desktop runs sets
`window.FTV_LOGOS = false`; the run `logos` of `dev/q1/desktop.js` brings a server of its
own with made-up pictures.

`dev/logos/sheet.html` (served by `tools/serve.sh`) runs the rule and the loader over the
channel names of `dev/logos/names.txt` and shows every tile with its figures (how well the
logo is seen on the dark tile / on the light tile, the tile, and what was done: `lift`,
`paper`, `ground`): the tool for tuning the rules of section 5. `size=xl` shows the large
tile, `names=A|B` (with `kind=radio` for radio stations) only these channels.

```sh
node dev/logos/count.js --mock --save build/logos/mirror
tools/serve.sh 8137 &
SHOT_BUDGET=200000 tools/screenshot.sh 'http://127.0.0.1:8137/dev/logos/sheet.html?part=1/3' build/logos/sheet1.png 1920 1200
SHOT_BUDGET=40000 tools/screenshot.sh 'http://127.0.0.1:8137/dev/drive.html?fade=0&logos=1&mirror=/build/logos/mirror/&hold=1&keys=ok,down*3' build/logos/list.png
```

## 8. What is checked

### On the PC

- **The server** (`dev/logos/count.js`): of the 211 names of `dev/logos/names.txt` (106 TV,
  105 radio; one cable list), **203 have a logo**: 102 TV and 101 radio, 199 different files,
  2.2 MB in all (median 7 kB, the largest 59 kB), two of them by their second candidate. Not
  found: the operator's information channel, four radio stations, and three names that have a
  stand-in picture (Service 11000, Service 65534, ARD-Test-R). Local stations are there.
- **The loader over these files** (`dev/logos/sheet.html`, desktop Chromium, from the copy):
  all 203 loaded and **all 203 stand on the dark tile**: 54 as they are, 128 with dark pieces
  lightened, 5 only freed of a white page, 16 left as they are because their dark part is the
  ground of what is light in them. Every one was looked at on the sheet.
- The interface with logos in the channel list, the guide, the infobar, the menu head and the
  radio screen was looked at in pictures made as in [section 7](#7-on-the-pc).
- The rules of sections 3 to 5 and the interface's part: `test/logos.test.js`; the engine and
  the worker: `test/engine.bridge.test.js`, `test/engine.worker.test.js`; the measurement
  driver's part with a server of its own: `node dev/q1/desktop.js --run logosCount,logos`.

### On the TV: the first load from the server

One unattended run, no logo kept before it, a channel playing (the part `logos` of the
measurement driver without its scrolling, [dev/q1/RUN.md](../dev/q1/RUN.md)):

- **The TV's app may read the server.** 209 requests to `https://tv.avm.de` by
  `XMLHttpRequest`, none without an answer, although the server sends no CORS headers; the
  policy in `index.html` and the package's four privileges allow it.
- **199 of the 207 list entries with a candidate got a logo** (195 different logos, 8 entries
  the server has none for), every one with its small picture, **all on the dark tile**. That
  is about 2 MB for a list of this size.
- **The first load took 55 s:** the 4 s the loader waits after the list, then one logo after
  the other with 120 ms between, about a quarter of a second per logo, the request, the
  lightening and the two PNGs included.

### On the TV: the lists with logos

One unattended run (the part `logos` of the measurement driver). The channel list of 104 rows,
103 steps per pass with a held key, a channel playing behind it, all 180 logos of the list
there. The logos came from another source, the picons collection
([section 10](#10-alternatives-considered)); a tile draws a PNG of its own size whatever the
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

### On the TV: by eye

The logos of the box maker's server look good on the TV; on which screens they were looked at
is not recorded. With the logos of the picons collection: the channel list, the guide, the
infobar and a radio channel, the setting off and on, and the kept logos there at once after an
app end. Kept logos also survive a replacement of the package with the same application id.

### Not checked

A TV without internet (PC tests only: the loader stops asking after five failures); the lists
scrolled with the logos of the box maker's server; whether the picture holds during the
first load.

## 9. What leaves the home network

With the setting on, the TV sends HTTPS requests to `tv.avm.de`: one per candidate it asks
for, so one or two per channel of the list. A logo that was made into a tile is kept, and
so is "no logo"; neither is asked for again within 30 days. A candidate that got no answer
is asked for again at the next start.

The server sees the TV's public address, the browser's usual request headers (among them
that it is a Samsung TV), and the file names, which are the **names of the list's channels**
written as file names, those of local stations and of channels without a logo included. The
first requests after a start are those of the channel in use and its neighbours. The server
belongs to the maker of the FRITZ!Box, whose own interface asks it for the same files from
the browser of whoever opens it.

Nothing else is sent: no address of the home network, no identifier of the TV or the box, no
cookie the app sets. A file over 1 MB is not taken, a picture larger than 4096 pixels a side
is not drawn. With the setting off there is no request at all; the app then talks to the box
only.

A logo that changed at the server arrives within 30 days; one that changed at the broadcaster
only when the box's maker replaces its file.

## 10. Alternatives considered

- **The picons collection** (<https://github.com/picons/picons>, GPL-3.0; read in December
  2026) has the better pictures: current logos, many with a version for dark grounds (167 of
  184 stood free on the dark tile). It has a logo for 184 of the sample's 211 names, against
  203 at the box maker's server, and none for local stations; it needs a table of names in the
  package (147 kB packed) and a third party's delivery network in between.
- **A light tile** under the box maker's logos: as the rule it would leave 190 of the 203
  light and 13 dark; with the dark tile wherever a logo is seen on it without help, 93 dark
  and 110 light, a patchwork. Lightening the logos makes the tiles uniform.
- **The broadcast itself** carries no logo (DVB service tables have none).
