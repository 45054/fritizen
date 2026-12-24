# spike/ – probes for another box or another TV

Probes for a FRITZ!Box firmware or a TV model other than the test devices, and three raw
result files of those devices. Building and working on the app does not need them. What the
test devices answered is in [docs/fritzbox.md](../docs/fritzbox.md) and
[docs/samsung-tizen.md](../docs/samsung-tizen.md).

| path | what | use again for |
|---|---|---|
| `rtsp/` | Python scripts that measure the box's RTSP server: the exchange, timing, session reuse, streams per client, RTCP, table streams ([README](rtsp/README.md)) | another FRITZ!Box model or firmware |
| `probe/` | TV platform probe: JavaScript and CSS features, fonts, keys, AVPlay, MSE, WebAssembly, product and network information; one JSON report | another TV model or Tizen version |
| `probe2/` | WASM Player probe: API levels and config validation of video and audio codecs | the same, if the WebAssembly route is looked at again |
| `build-probe.sh` | packages `probe` or `probe2` with the report URL (`REPORT_BASE`) filled in | – |
| `results/` | raw results of the test devices, below | – |

| file | what | used by |
|---|---|---|
| `results/tv-platform-report.json` | the platform probe's report from the test TV (The Frame 2022, Tizen 6.5) | [samsung-tizen.md](../docs/samsung-tizen.md), `test/platform.test.js`, the key codes in `js/keys.js` |
| `results/tv-u6-probe.json` | the interface's start-up and frame timing on the TV with the mock engine (`dev/tv-probe.js`) | [samsung-tizen.md](../docs/samsung-tizen.md) |
| `results/channel-codecs-tv.m3u.txt` | codec, size, field order and audio of every channel of the box's `tv.m3u` (the format of `tools/channel-census.sh`) | [fritzbox.md](../docs/fritzbox.md) |

In these files the dev PC's and the TV's addresses are replaced by `<dev-pc-ip>` and
`<tv-ip>`, and the cable operator's information channel has a neutral name; nothing else
was changed. The app's own measurement packages are in `dev/`
([docs/development.md](../docs/development.md#8-measurement-runs-on-the-tv)).

## Running a probe on the TV

Whoever uses the TV is told before a run what it does, how long it takes and what it does to
the box, and agrees ([docs/development.md](../docs/development.md#6-rules-for-the-box-and-the-tv)).

```sh
spike/build-probe.sh probe                 # -> build/probe.wgt
tools/report.sh /tmp/report.json 150 &     # waits for one report on port 8765
tools/tv.sh install build/probe.wgt --launch
tools/tv.sh uninstall FritizenP1.FritizenProbe
```

The probes have an application id of their own (`FritizenP1.FritizenProbe`), so they do not
replace Fritizen, and they do not tune the box. The scripts in `rtsp/` do tune it, and
several of them break the rules a client must keep: read its README first.
