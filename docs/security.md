# Security

What Fritizen guards against, how, what of it was checked, and what it leaves open.

## Contents

1. [What there is to protect](#1-what-there-is-to-protect)
2. [Who could ask or answer](#2-who-could-ask-or-answer)
3. [The guards](#3-the-guards)
4. [What was checked](#4-what-was-checked)
5. [What is left open](#5-what-is-left-open)
6. [Switches for development](#6-switches-for-development)

## 1. What there is to protect

Fritizen holds no password, no account and no payment data; it never logs in to the box. What
can go wrong is therefore narrow:

- **The box's tuners.** A FRITZ!Box Cable has four. Whoever can make the relay service tune
  can take one, change the channel on the TV, or keep the box busy. A box has restarted once
  after two tune requests 0.19 s apart
  ([fritzbox.md §5](fritzbox.md#5-changing-channels-the-box-restart-and-the-2-second-rule));
  hence the service's tune rules ([service-interface.md §7](service-interface.md#7-tune-rules)).
- **What is watched.** The channel in use, the channel list and the programme data.
- **The TV.** Data from outside (lists, broadcast tables, RTSP answers, logo pictures,
  answers to the search for the box) must not be able to run code, fill the memory or stop
  the app for good.
- **The home network.** The service must not become a way to send requests to other devices.

## 2. Who could ask or answer

| who | what they can reach | guard |
|---|---|---|
| a web page open in the TV's browser | the service on `127.0.0.1:8791`, by a request across origins or by a name pointed at `127.0.0.1` | `Origin` and `Host` checks, the page's key |
| another app on the TV | the same, without an `Origin` header | the page's key |
| a device in the home network | nothing of the service (loopback only); it can answer the search for the box, and it can send UDP to the TV | only private IPv4 addresses, the box in use keeps its place, RTP from the box's address only, tune addresses on the box only |
| whatever answers at the box's address | lists, RTSP answers, the broadcast itself | limits on every size, no text taken as code, a module that is started again after a fault |
| the logos' server of the source that is chosen (`tv.avm.de`, the box maker's, or `raw.githubusercontent.com`, the picons collection; none as delivered) | PNG and SVG files | of a logo's size only (1 MB; a PNG 4096 pixels a side, checked before it is decoded); an SVG without scripts, pictures, links, filters and entities ([logos.md §4](logos.md#svg-files)); drawn as an image into a canvas and stored as the app's own PNG |
| the broadcaster | broadcast tables (names, programme texts) | the channel module's parsers and limits |

Not guarded against: someone with access to the TV itself (developer mode, the remote
control), and someone who can read or change the traffic of the home network. The box offers
its lists and streams without encryption and without a login; nothing in this app can add
either.

## 3. The guards

### The relay service

- **Loopback only.** `service/main.js` listens on `127.0.0.1:8791` and nowhere else.
- **Who may ask** ([service-interface.md §1](service-interface.md#1-conventions)): the
  sender's address, the `Host` header (a name pointed at `127.0.0.1`), the `Origin` header
  (pages of other origins), and **the page's key**, since another app on the TV sends no
  `Origin`. The page makes 24 random bytes once, keeps them in its own storage, and sends
  them with every request. The service takes the first key it sees and from then on answers
  nothing without it, `/log`, `/status`, the streams and the event stream included. Only the
  holder of the key can make the service forget it (`POST /reset`, the app's reset); the next
  key it sees is then the key, as at its start. An answer names the allowed origin that
  asked, never `Access-Control-Allow-Origin: *`, so no other page can read it.
- **Where it sends.** Tunes go only to the box address in use
  ([§7](service-interface.md#7-tune-rules): `BAD_TARGET` otherwise, nothing is sent). That
  address changes only to an IPv4 address of a private range (`BAD_BOX`). The search sends one
  SSDP question to the multicast address and nothing else. RTSP requests are built from
  checked parts: an address or header with a line break or a space, which could add lines to
  the request, is not sent.
- **How much it takes.** 32 connections per listener, 16 KiB of request body within 10 s,
  four readers per stream and four event streams (a `HEAD` takes none), one request per
  connection behind a stream; so slow or unfinished requests cannot use up the service's
  places. RTSP answers: headers and bodies of bounded size, a `Content-Length` of at most six
  digits and nothing else (a negative one would keep the reader looping). Media: bounded
  rings, a reader that falls behind is dropped, an audio packet without an end is dropped
  beyond 64 KiB.
- **What it keeps.** One small session file, written without following a link and readable
  by the app only; when read, only entries of the expected form are used. The log is a ring
  of lines of at most 600 characters; refused requests and refused search answers are logged a few
  times, then counted.
- **The tune floor.** On the TV the service allows no two tunes within 2 s, the smallest gap
  the app offers, whatever the page asks for.

### The page

- **A Content-Security-Policy** (`index.html`): scripts, styles and fonts from the package
  only, no script written into the page; requests to the relay service, to the box (HTTP, any
  address: which one the box has is a setting) and to the two logos' servers
  (`https://tv.avm.de`, `https://raw.githubusercontent.com`);
  pictures from the package and those the page made itself (`blob:`). `'unsafe-eval'` is
  there because Chromium 85 compiles WebAssembly only with it; the page evaluates no text.
- **No text as markup or code.** Names and programme texts from the box and the broadcast
  are written as text. Tables indexed by a name or a code from outside have no inherited
  entries (`constructor`, `__proto__`).
- **Addresses.** The box address is an IPv4 address of a private range or it is not used:
  not from storage, not from the search, not from the address entry. A box found by the search
  replaces the one in use only when that one gave no lists, and the interface says so
  ("… gefunden unter …").
- **Sizes.** A channel list of at most 1 MiB, lines of at most 256 KiB in every text the
  page reads in pieces, logo pictures of at most 4096 pixels a side.
- **The key stays inside.** The page's key is not in the engine's snapshot, which the
  technical page and the test pages read.
- **A module that stops is started again.** The channel module runs in a worker. A fault in
  it ends that instance; the page starts a new one and loads the lists again, by itself after the
  first two faults only, and drops kept programme data that made it stop. Playback does not depend on it.

### The channel module

- Written in Rust without `unsafe` outside the call boundary; a fault ends in a trap, not in
  memory of the page.
- **Limits:** 5000 entries per list, names of 120 characters, 512 services in a multiplex's
  table, 2000 services and 128 programmes per service in the store, titles of 250 and
  descriptions of 4000 characters, 12 MiB of programme text in all, 10 000 channel numbers,
  20 000 remembered sections per scan. They bound the memory, and the work that grows with
  the square of a list's length.
- **Text:** control characters and characters that cannot be seen or that turn the writing
  direction are dropped from names and programme texts.
- **Kept programme data** is held to the same rules when it comes back from storage: times
  between 2000 and 2100, a start before the end, sorted, no overlap, the same counts.
- The build names its Rust release (`channel_core/rust-toolchain.toml`) and the build script
  says when another one was used.

### The package

- Four privileges and no more: `internet`, `application.launch` (the page starts its
  service), `tv.inputdevice` (the remote's keys), `network.public` (is the network there).
- The mock engine and the test pages are not in the package (`tools/pack.sh`).
- The licence texts are (`COPYING`, `NOTICE.txt`, the fonts' licences).

## 4. What was checked

### On the PC

- **Tests of the guards:** `service/test/guard.test.js` (who may ask, what is refused),
  `test/engine.crash.test.js` (a channel module that stops), `test/engine.limits.test.js`
  (oversized input), the key in `test/engine.e3.test.js`, the addresses in
  `test/engine.find.test.js`, and the limit tests in `channel_core/src`.
- **A reading of the whole code** with about 75 million generated inputs and the
  recorded broadcasts for the parsers of the channel module: no input made a parser fail, and
  no way was found to run code, to read or write files outside the app, or to reach another
  device than the box through the service.

### On the TV

One unattended run of 3 minutes, with the app itself and its measurement driver:

- **The guards do not stop the app.** Three starts, no page error, so nothing the policy
  refused: the platform's script, AVPlay's object, the channel module in its worker (205
  channels, no fault). AVPlay played from the address with the key, and the four privileges
  were enough.
- **The key:** the driver sent requests of its own without the page's key (the log, a search,
  the request to end the service); all were refused with 403.
- **Kept programme data** came back through the checks (153 of 205 channels with programmes).
- **The search:** with an address without a device entered, the app found the box again
  after 3.5 s.
- **Start and return:** the picture came 6.5 s after the page's start for the start after the
  install, then after 5.0 and 4.7 s; hidden and shown five times, the channel played again
  2.1 to 3.0 s after the return. More figures: [measurements.md §8](measurements.md#8-start-and-lifecycle).

A load of all multiplexes was measured only without the guards
([programme-data.md §7](programme-data.md#7-measured-on-the-tv)).

## 5. What is left open

Each of these is known and left as it is, for the reason given.

- **The key is the first one seen.** An app on the TV that asks the service before the page
  does would own it; the page then gets no answer and shows that the box cannot be reached,
  so this does not pass unnoticed. A key handed over by the platform when the page starts
  the service would close this; that path has not been measured on the TV. A page that loses
  its storage while its service still runs is refused as well, until that service ends
  itself (15 minutes without a request it accepts) or the TV restarts.
- **Anyone in the home network can answer the search as a box**, and whatever answers at the
  box's address is believed: SSDP has no proof of identity, and the box's DVB-C interfaces
  have none either. What limits it: the search only runs when the address in use gives no
  lists, a found address must be a private IPv4 address, and the change is shown. The gain
  for such a device is a wrong channel list and wrong pictures on this TV.
- **RTP is taken by its sender's address only**, not by source port or stream identifier. A
  device in the home network that sends with the box's address could put packets into the
  running stream. Pinning both was left out: the box's behaviour across tunes has not been
  measured for it, and a wrong guess would cost the picture.
- **`GET /describe` has no limit of its own.** It makes one RTSP request to the box per
  call. Only the page can call it.
- **The page may ask any HTTP address** (`access origin="*"` in `config.xml`,
  `connect-src http://*` in the policy). The box can have any
  private address; neither file can say "private addresses only". The page itself asks only
  the box address, the relay service and the logos' server that is chosen.
- **`raw.githubusercontent.com` in the policy** serves files of anyone, so the policy alone does
  not limit the page to the picons collection; the app's table does (fixed base, file names of
  `a-z 0-9 _ -`). A script from there cannot run: scripts come from the package only.
- **The logos' server learns** the TV's public address and which channels are in the list
  ([logos.md §9](logos.md#9-what-leaves-the-home-network)). Nothing else the app asks for
  leaves the home network, and nothing does with "Senderlogos" at "Aus", as delivered. The files are
  whatever that server sends at the time, not pinned to a known state: they are checked only
  for being harmless pictures of a logo's size, and are redrawn before they are kept or shown.
- **A TV clock far off** (before 2000, after 2100) gives wrong programme data, not a fault.
- **One broken descriptor drops its whole table section**, and a channel that changed its
  place keeps its old entry until the next start. Both cost programme data only.

## 6. Switches for development

The page reads `?engine=`, `?logos=`, `?storage=memory`, `?boot=0` and the global
`FTV_ENGINE_CONFIG`. On the TV the page is started from the package without a query and
nothing sets that global, so none of them can be reached there; they serve the PC pages in
`dev/`. With the mock engine out of the package, `?engine=mock` has nothing to switch to.
