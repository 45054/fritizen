# Fritizen

Cable TV from the FRITZ!Box for Samsung TVs.

Fritizen is an app for Samsung Tizen TVs. It plays the live TV and radio that a FRITZ!Box
Cable streams from the cable connection (DVB-C) into the home network, with the interface of
a classic receiver. The interface is in German.

- Channel list, favourites, channel numbers, the previous channel
- Infobar with the running and the next programme, a programme guide for all channels
- Teletext, subtitles (DVB and teletext), choice of the sound track and the picture format
- "Mitlesen": the subtitles as a running text beside a smaller picture, to read back what was said
- Radio with the text the station sends (title and artist)
- Channel logos, off as delivered: from the box maker's server or from the free picons collection
- Everything with the six keys ▲ ▼ ◄ ► OK and Back of Samsung's Smart Remote

**Version 1.4.0.** Version 1.0.0 was tested on one TV (Samsung The Frame 2022, Tizen 6.5) and one FRITZ!Box 6690
Cable, over Wi-Fi; other models are untested. What is known to be wrong or missing:
[docs/known-issues.md](docs/known-issues.md).

Fritizen is a free project. It is not a product of FRITZ! GmbH (formerly AVM) or of Samsung
and is not connected with either.

How it works: a background service inside the app package tunes the box by RTSP, receives
the channel as RTP over UDP and serves it on `http://127.0.0.1:8791`, where Samsung's player
(AVPlay) plays it. Nothing leaves the home network, unless channel logos
are switched on.
Details: [docs/architecture.md](docs/architecture.md).

## What it needs

- **TV:** a Samsung Tizen TV in Developer Mode, switched on (in standby it leaves the
  network). Developer Mode: in the TV's Apps panel type 12345 on the remote, switch it on,
  enter the PC's address as host and restart the TV
  ([Samsung's guide](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/tv-device.html)).
  Only Tizen 6.5 has been tried; `config.xml` asks for 6.0.
- **Box:** a FRITZ!Box Cable with its DVB-C streaming in the same home network. The app
  starts with 192.168.178.1, the factory default, and looks for the box by itself when no
  channel list comes from there; another IPv4 address can be entered in the settings
  ("FRITZ!Box-Adresse").
- **PC:** to build, `make`, `zip`, Rust with the target `wasm32-unknown-unknown` and
  `wasm-opt` (binaryen); to test, Node.js; to install, `apps2samsung-cli`, a third-party
  tool that signs and installs the package (Tizen Studio is not needed). Details:
  [docs/development.md](docs/development.md).

## Build, install, start

```sh
make wgt                                                         # -> build/fritizen.wgt
apps2samsung-cli install build/fritizen.wgt --tv <tv-ip> --own-id --plain
apps2samsung-cli installed --tv <tv-ip>                          # Fritizen01.Fritizen should be listed
tools/tv.sh launch Fritizen01.Fritizen                            # TV_IP from tools/local.env
```

`tools/tv.sh` reads the TV's address from `tools/local.env` (copy
`tools/local.env.example`). The package holds two applications, the page
`Fritizen01.Fritizen` and the relay service `Fritizen01.Relay`. The install often hangs in the tool although the TV has finished it:
stop it, check with `installed`, launch separately
([docs/development.md](docs/development.md#7-installing-on-the-tv)).

## Use

Start Fritizen from the TV's apps; it tunes the last channel. Everything is reachable with
▲ ▼ ◄ ► OK and Back:

- ▲ ▼ or the CH rocker change the channel; OK opens the channel list; ◄ goes back to the
  previous channel.
- ► shows the infobar, ► again the channel menu (teletext, subtitles, "Mitlesen", sound,
  picture format, favourite) with the programme's description.
- Back in the TV picture opens the menu with every function (guide, lists, favourites,
  channel by number, the channel menu, technical information, settings, key help, exit).
- Pressing the CH rocker opens the guide. The TV's 123 key gives digits, the four colours and
  INFO as shortcuts.
- **Holding Back ends the app at once** (the TV does that); "Beenden" in the menu asks first.

The full key overview (German, generated from the app's key table) is
[docs/tasten.md](docs/tasten.md).

"Zurücksetzen" in the settings brings the app back to its delivery state: settings, box
address, favourites, programme data and logos are removed, after a question.

Settings, favourites and the last channel are kept on the TV across starts and across a
new install of the package ([docs/known-issues.md](docs/known-issues.md#13-persistence)).

## Develop and test

```sh
make test           # interface, engine (against a fake TV), worker, channel_core, persistence
make test-service   # relay service against a fake box, plus the ES2019 / Node 12 API check
make check          # page code against the Chromium 76 / ES2017 baseline
make test-core      # Rust unit tests of channel_core
tools/serve.sh      # the app with a mock engine on http://127.0.0.1:8080/dev/index.html
```

Everything else (the desktop runs, the rules for code, documents, box and TV, measurement
runs on the TV, releases): [docs/development.md](docs/development.md).

## Known limits

- A channel change takes 1.5–4.9 s, with a black screen. Now and then a channel shows no
  picture at first and plays only after a second attempt, 7–13 s after the change.
- Programme data of the multiplexes that are not tuned is read on request, while playback
  pauses.
- The box address is an IPv4 address (no host name, no IPv6).
- The picture format "Zoom" looks like "Automatisch" on the test TV.
- Channel logos come from the internet (a setting, off as delivered), and not every channel has one.

The full list, with causes and what is unchecked: [docs/known-issues.md](docs/known-issues.md).

## Documents

| document | for |
|---|---|
| [docs/tasten.md](docs/tasten.md) | the keys, for users (German, generated from the app's key table) |
| [docs/known-issues.md](docs/known-issues.md) | what is known to be wrong, missing or unchecked |
| [CHANGELOG.md](CHANGELOG.md) | what each version changed |
| [docs/PLAN.md](docs/PLAN.md) | what is open and what may come |
| [docs/architecture.md](docs/architecture.md) | how Fritizen is built: the route, the parts, a channel change step by step, defaults, lifecycle, errors, decisions |
| [docs/development.md](docs/development.md) | building, checks, the app on the PC, installing, runs on the TV, releases, rules, tools |
| [docs/engine-interface.md](docs/engine-interface.md), [docs/service-interface.md](docs/service-interface.md) | the contracts between interface, engine and relay service |
| [docs/ui-store.md](docs/ui-store.md), [docs/ui-dom.md](docs/ui-dom.md) | the interface's state and key table, and its markup |
| [docs/logos.md](docs/logos.md), [docs/programme-data.md](docs/programme-data.md), [docs/security.md](docs/security.md) | the channel logos, the programme data, and what is guarded and how |
| [docs/fritzbox.md](docs/fritzbox.md) | the FRITZ!Box Cable as a streaming server, for any client; readable without this repository |
| [docs/samsung-tizen.md](docs/samsung-tizen.md) | what a live-TV web app meets on a Samsung Tizen TV; readable without this repository |
| [docs/measurements.md](docs/measurements.md) | what was measured on the TV (the recorded reports are attached to the release) |
| [channel_core/README.md](channel_core/README.md), [service/README.md](service/README.md), [fixtures/README.md](fixtures/README.md) | the Rust module for channel lists and programme data, the relay service, the stream recordings for tests |
| [dev/q1/RUN.md](dev/q1/RUN.md), [dev/e3/RUN.md](dev/e3/RUN.md), [spike/README.md](spike/README.md) | the run sheets of the measurement packages; probes for another box or TV |

## Licence

GPL-3.0-or-later, see `COPYING`. The channel logic is derived from
[televido-fritz](https://github.com/45054/televido-fritz).

`NOTICE.txt` names everything in the package that is not Fritizen's own: the fonts Inter and
JetBrains Mono (SIL Open Font License 1.1, `fonts/OFL-*.txt`), the Rust libraries in the
channel module, and tables from FFmpeg for the radio text. The app shows the short form
under "Einstellungen", "Über Fritizen". `tools/vendor/acorn/` is acorn 6.0.5 (MIT), used
only by the language-level check and not part of the package.

The repository and the package hold no channel logo. When the user chooses a source, the TV
loads the logos at run time: from the box maker's server (`tv.avm.de`), which states no licence
for them, or from the [picons collection](https://github.com/picons/picons) (GPL-3.0). They are
the marks of their broadcasters. `js/picons-table.js`, a table of file and channel names, is
derived from the picons collection and under GPL-3.0 ([docs/logos.md](docs/logos.md)).

"FRITZ!" and "FRITZ!Box" are marks of FRITZ! GmbH (AVM GmbH until 2025), "Tizen" is a mark
of the Linux Foundation, "Samsung" a mark of Samsung. They are named only to say what
Fritizen works with.
