# Changelog

What changed in Fritizen from version to version, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), the version numbers
[Semantic Versioning](https://semver.org/).

Unless its section says otherwise, a version is checked on one TV (Samsung The Frame 2022, Tizen 6.5, on Wi-Fi) and one
FRITZ!Box 6690 Cable before its tag. What is known to be wrong or missing:
[docs/known-issues.md](docs/known-issues.md).

## [Unreleased]

"Mitlesen" was tried on the TV with teletext subtitles; with DVB subtitles only on the PC.

- New in the channel menu: "Mitlesen" shows the subtitles as a running text beside a smaller picture.
  What was said stays readable (▲ ▼), and the next subtitle appears pale 1 to 2.4 s before it is
  said, as early as the broadcaster sends it; OK turns that preview off or on. ◄ ► change the size of the letters.
  It stays open over a channel change.
- New setting "Mitlesen": whether it takes teletext (as delivered) or DVB subtitles first where a channel has both.
- The entry "Teletext, Untertitel, Ton" is gone from the main menu: ► twice opens the same channel menu.

## [1.4.0] - 2026-12-29

The experimental faster channel change is gone, because it made the picture and sound stop.

- The setting "Puffer" says that a change holds from the next channel change on.
- The experimental setting "Schneller umschalten" is gone: with it the picture and sound often stopped
  briefly right after a channel change, and waiting before the start did not cure that everywhere.
  Whoever had it on gets the usual channel change, 3–4 s on the test TV.

## [1.3.0] - 2026-12-29

One setting less, and a hint that names the right cause.

- The setting "Umschaltpause" is gone: the pause between two channel changes that protects the
  FRITZ!Box is always 2 s, the value it had by default. A longer pause set before no longer applies.
- The message about lost data suggests a LAN cable or better Wi-Fi. It used to suggest a larger
  buffer, which cannot bring lost data back.

## [1.2.0] - 2026-12-29

An experimental setting for faster channel changes.

- New setting "Schneller umschalten (experimentell)", off by default: the picture comes sooner
  after a channel change, on the test TV 2.0 instead of 4.1 s on Lilo.TV and 1.8 instead of 2.7 s
  on ProSieben, with more short holds. Radio is unchanged.
- The rows of the settings are a little lower, so that all twelve fit.

## [1.1.1] - 2026-12-25

A new app icon; the app itself is unchanged.

- The icon shows a blue tit whose wing is three signal arcs.

## [1.1.0] - 2026-12-25

Channel logos: a choice of the source, and none unasked.

- "Senderlogos" is now a choice of three: "Aus", "Von FRITZ! (AVM)" and "Picons", the free
  collection at GitHub with mostly newer logos, many of them made for a dark ground. Each source
  is asked alone; a channel without a logo there shows its short name.
- A new installation starts with "Aus", so nothing leaves the home network unasked. Whoever has
  logos on keeps those of AVM.
- The logos of AVM stand on a white tile in their own colours. The app no longer recolours logos.
- After the update each logo is loaded once more.

## [1.0.1] - 2026-12-24

Two faults of timing. Not checked on the TV before its tag: the PC tests and desktop runs passed.

- The relay service counts the least time between two channel changes from the moment the
  request leaves, no longer from before its state file is written: a slow write shortened it.
- The first channel after a start is no longer given up, and tuned again only 10 s later, when
  the greeting of the relay service arrives after its answer to the tune.

Package: `fritizen-1.0.1.wgt`, SHA-256
`fa5ce146433dd89aab575e2900a4e5a4cc7d607cc6f279239b155c7ec99f9cd2`.

## [1.0.0] - 2026-12-24

The first public version.

### Playing

- Live TV and radio of a FRITZ!Box Cable (DVB-C) on a Samsung Tizen TV. Encrypted channels
  cannot be played and are named as such.
- The app finds the box at its factory address or looks for it in the home network; another
  IPv4 address can be entered.
- After a break of the stream the app tries again by itself: the messages "Kein Empfang",
  "Alle Empfänger der FRITZ!Box belegt" and "FRITZ!Box nicht erreichbar" count down to a new
  attempt.
- Choice of the sound track and of the picture format; a buffer setting for channels with
  short holds.

### Channels and programme

- Channel list for TV and radio as the box has it, or in the order of the cable network's
  channel numbers; favourites with an editor; a channel by its number; the previous channel.
- Infobar with the running and the next programme and its marks (subtitles, audio
  description, 5.1 sound, genre, age rating); a programme guide. Programme data is kept
  across starts and can be loaded for all channels.
- Channel logos, loaded from the box maker's server; they can be switched off.

### Text

- Teletext (level 1.5) as a screen of its own, with the topics of the TOP tables where a
  channel sends them.
- Subtitles over the picture: DVB subtitles and teletext subtitles.
- On radio stations the text the station sends, with title and artist where it marks them.

### The app

- Every function with ▲ ▼ ◄ ► OK and Back of Samsung's Smart Remote; the colour keys, digits,
  INFO and the guide key are shortcuts. A key help in the app, and
  [docs/tasten.md](docs/tasten.md).
- Settings, favourites and the last channel are kept on the TV; "Zurücksetzen" brings the
  app back to its delivery state.
- A page of technical information for the channel that plays, and "Über Fritizen" with the
  licences and what leaves the home network.

Package: `fritizen-1.0.0.wgt`, SHA-256
`d8eb5b68d3d787ead71577512855d25df1d974b5c5889c3d26f434ff43efa896`.
