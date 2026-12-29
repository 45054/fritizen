# The FRITZ!Box Cable as a DVB-C streaming server

How the TV streaming of a FRITZ!Box Cable behaves, for anyone who builds a client for it (a
player, a TV app, an EPG reader). It can be read without the rest of this repository, which
holds Fritizen, a Samsung TV app that plays these streams. The TV's side is in
[samsung-tizen.md](samsung-tizen.md).

"FRITZ!" and "FRITZ!Box" are marks of FRITZ! GmbH (called AVM GmbH until 2025; "AVM" below
means that company).

## Contents

- [Scope and markers](#scope-and-markers)
- [The rules a client must keep](#the-rules-a-client-must-keep)
- [1. Channel lists](#1-channel-lists)
- [2. Tuning by RTSP](#2-tuning-by-rtsp)
- [3. One stream per client address, four tuners](#3-one-stream-per-client-address-four-tuners)
- [4. Keep-alive, session end and clean-up](#4-keep-alive-session-end-and-clean-up)
- [5. Changing channels, the box restart and the 2-second rule](#5-changing-channels-the-box-restart-and-the-2-second-rule)
- [6. RTP, RTCP and IPv6](#6-rtp-rtcp-and-ipv6)
- [7. Tables and programme data](#7-tables-and-programme-data)
- [8. What the streams contain](#8-what-the-streams-contain)
- [9. Delivery over Wi-Fi](#9-delivery-over-wi-fi)
- [10. Recording a stream without losing the tables](#10-recording-a-stream-without-losing-the-tables)
- [11. Notes for televido-fritz](#11-notes-for-televido-fritz)
- [12. Not known](#12-not-known)
- [Sources](#sources)

## Scope and markers

- **Box:** one FRITZ!Box 6690 Cable, firmware string `267.08.51`, DVB-C with four tuners
  (`satipdesc.xml` reports `DVBC-4`), on one cable network, at its factory address
  192.168.178.1. Other models, firmware versions and cable networks may behave differently.
- **Clients:** a wired Linux PC and a Samsung TV on Wi-Fi.
- **Period:** all measurements were made in December 2026.
- **Markers used below:**
  - **measured**: seen on the real box, with the number of runs where it matters; the RTSP
    timings of sections 2 to 7 were taken from the wired PC and are medians of 12 to 30 runs
    unless a count is given;
  - *inferred*: reasoning that the data support but do not prove;
  - *read*: from a program's texts or source, not observed here;
  - **untested** / **unknown**: nobody looked;
  - **documented**: from AVM's knowledge-base articles on DVB-C reception, on watching TV
    with Kodi and on SAT>IP; not checked here;
  - **from televido-fritz**: a rule that the
    [televido-fritz](#11-notes-for-televido-fritz) client implements, not observed here.
- The scripts are listed under [Sources](#sources).

## The rules a client must keep

These follow from sections 3 to 6. Fritizen keeps all of them.

1. **Change channel only by TEARDOWN + SETUP + PLAY.** End the old session, then set up and
   play the new channel. Do **not** re-tune by sending PLAY with a new query on an open
   session: the box supports it, but the box restarted once right after two quick re-tunes
   of that kind (section 5).
2. **Never less than 2 s between two tunes**, counted from the last SETUP or PLAY sent to the
   box. 2 s held in a run of 20 changes; nothing shorter is known to be safe (section 5).
3. **One stream per client address.** A second session from the same address takes the
   stream from the first one. Playback and reading programme data from the same device
   cannot run at the same time (section 3).
4. **Never stream over IPv6.** Use the IPv4 literal from the list entries; never resolve
   `fritz.box` for streaming. Over IPv6 the box answers 200, uses up a tuner and sends
   nothing (section 6).
5. **Never send `GET_PARAMETER`** (nor `SET_PARAMETER` or `ANNOUNCE`): the box does not
   answer, and the TCP connection stops answering afterwards. The keep-alive is `OPTIONS`
   with the `Session` header (section 4).
6. **Always send TEARDOWN**, and keep session id and stream id somewhere so that a client
   that crashed can tear its session down at the next start (section 4).

## 1. Channel lists

- **measured** The lists are `http://<box>/dvb/m3u/tv.m3u`, `tvhd.m3u`, `tvsd.m3u` and
  `radio.m3u`; here with 104, 46, 58 and 103 entries. All start with `#EXTM3U`.
- **measured** **`tv.m3u` is exactly `tvhd.m3u` followed by `tvsd.m3u`.** Whether a channel
  is HD or SD can therefore be taken from the two separate lists. The word "HD" in the name
  is not reliable: TV5MONDE and two ARD test channels are in the HD list without it.
- **measured** An entry looks like
  `rtsp://<IPv4>:554/?avm=1&freq=314&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=0,16,17,18,20,<pmt>,<streams…>`.
  The host is an IPv4 literal. The table PIDs 0, 16, 17, 18 and 20 (PAT, NIT, SDT, EIT,
  TDT/TOT) are already in every entry. The 207 entries sit on 19 multiplexes, all
  256-QAM with symbol rate 6900.
- **measured** The SAT>IP description is at `http://<box>:49000/satipdesc.xml`.
- **measured** (from the PC) The description names one service,
  `urn:ses-com:service:satip:1`, with the control address `/upnp/control/satip` and the
  action list `/satipSCPD.xml`. A SOAP request there is answered **without a login**:
  `X_AVM-DE_GetNumberOfTuners` gave `4`; `X_AVM-DE_GetTunerInfo` with a tuner number 0–3
  gives `Used`, `HasLock`, `SignalPower`, `SignalNoiseRatio`, `ChannelName`, `ClientCount` and
  `IPAddresses` of that tuner (all four unused when asked: `0`, `0` and empty strings); three
  more actions give the addresses of the channel lists. **untested**: the values of a tuner
  in use, and how often the box may be asked. **assumed**: `SignalPower` is a level in dBmV,
  and `IPAddresses` names the clients of the tuner.
- **measured** A web app packaged on a Samsung TV (origin `file://`) can read the lists by
  XHR and `fetch`; desktop Chromium blocks the same request because the box sends no CORS
  headers.
- **measured** `fritz.box` resolved to IPv6 only on the test PC (see rule 4).
- **from televido-fritz** On older FRITZ!OS versions without `tv.m3u` (answer 404) the two
  separate lists are loaded instead; a missing list is not an error (a box without radio).
  An answer counts as a list only if it is empty or starts with `#EXTM3U` after an optional
  BOM; anything else (for example the box's login page) means "no channel list". Text is
  UTF-8 with an ISO-8859-1 fallback; CRLF line ends occur.
- **documented** All cable FRITZ!Boxes from the 6490 on and the FRITZ!WLAN Repeater DVB-C
  offer the lists; some cable providers' boxes have no "DVB-C" menu item.

### Finding the box

- **measured** (from the PC) The box answers an SSDP search for SAT>IP servers:
  one UDP datagram `M-SEARCH * HTTP/1.1` with `ST: urn:ses-com:device:SatIPServer:1` to
  239.255.255.250:1900 was answered after 5 ms, by unicast from the box's port 1900 to the
  asking socket, although the question allowed a second (`MX`):

  ```
  HTTP/1.1 200 OK
  Cache-Control: max-age=1800
  Location: http://192.168.178.1:49000/satipdesc.xml
  Server: FRITZ!Box 6690 Cable UPnP/1.0 AVM FRITZ!Box 6690 Cable 267.08.51
  Ext:
  ST: urn:ses-com:device:SatIPServer:1
  USN: uuid:…::urn:ses-com:device:SatIPServer:1
  ```

  Only devices that serve SAT>IP answer, no address has to be tried, and no multicast group
  has to be joined to hear the answer.
- **measured** (from the TV) A Node service inside a TV app can ask the same way over Wi-Fi:
  0.33 to 0.39 s for a whole search in three searches, 0.3 s of it the service's wait for a
  second box. A list request to an address without a device failed only after 3.1 s.
- **measured** (from the TV and the PC) **The box also serves its lists at 169.254.1.1**, the
  emergency address every FRITZ!Box has besides its own: `tvsd.m3u` came from there in 8 ms on
  the PC, the whole list in 0.2 s on the TV, and the entries name the box's own address
  (`rtsp://192.168.178.1:554/…`), so tuning works as usual. The address reaches the box only
  when the box is the device's gateway or on its link; SSDP also finds a box that is not the
  router. Fritizen therefore uses SSDP only.
- **inferred** A FRITZ!Box without DVB-C (a DSL or fibre model as the router) should not
  answer this search target, and a FRITZ!WLAN Repeater DVB-C should; neither was available.
- What Fritizen does with it: [service-interface.md](service-interface.md#post-find).

### Faults in the lists (measured)

- **Two entries are placeholders**, "Service 11000" and "Service 65534". Tuning them gives
  only the table PIDs; their own PIDs never arrive, and they are in neither the PAT nor the
  SDT.
- **The radio list has wrong PMT PIDs.** Bremen Eins is listed with PMT PID 54, which is not
  in the PAT (the PAT says 300), while a test channel, ARD-Test-R, is listed with PID 300.
  One radio channel (BR Schlager) is not in the PAT at all.
- **A service can be in the PAT and have no programme data at all**: Radio Paloma (service
  269) on the 426 MHz multiplex; its SDT entry has no `EIT_present_following_flag`.

A client that matches list entries to DVB services by PMT PID alone gives Bremen Eins no
programme data and gives the test channel Bremen Eins' programmes. Two more rules avoid it
(Fritizen has both, `channel_core/`): a channel whose PMT PID is not in the PAT is matched by
a unique SDT name, and a service claimed by several channels stays with the channel of the
same SDT name. A wrong match made before the SDT arrived has to be removed when it comes.

## 2. Tuning by RTSP

The shortest exchange that plays (**measured**):

```
SETUP rtsp://<box>:554/?avm=1&freq=…&pids=…  RTSP/1.0
Transport: RTP/AVP;unicast;client_port=<even>-<even+1>
  → 200, Session: <id>;timeout=60, com.ses.streamID: <n>,
         Transport: …;source=<box>;server_port=5000-5001
PLAY rtsp://<box>:554/stream=<n>  RTSP/1.0
Session: <id>
  → 200, RTP-Info: url=rtsp://<box>/stream=<n>
```

A full exchange as the box answered it (**measured**, one TCP connection; `[x ms]` is the
round trip of the request; `CSeq` lines and repeated URLs are left out; the DESCRIBE,
OPTIONS and `Range` in it are not needed):

```
>>> DESCRIBE rtsp://192.168.178.1:554/?avm=1&freq=314&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=0,16,17,18,20,5100,5101,… RTSP/1.0
    Accept: application/sdp
<<< [43.1 ms] RTSP/1.0 200 OK
    Content-Base: rtsp://192.168.178.1:554/?avm=1&freq=314&…&pids=0,16,…,5172
    Content-Type: application/sdp
    Content-Length: 211

    v=0
    o=- 178 1 IN IP4 192.168.178.1
    s=SatIPServer:1 0,0,4
    t=0 0
    m=video 0 RTP/AVP 33
    c=In IP4 0.0.0.0
    a=control:stream=1
    a=fmtp:33 ver=1.2;src=1;tuner=1,240,1,7,112,,dvbc,,,,6900,34;pids=0,16,17,18,20
    a=sendonly

>>> SETUP rtsp://192.168.178.1:554/?avm=1&freq=314&…&pids=0,16,…,5172 RTSP/1.0
    Transport: RTP/AVP;unicast;client_port=33306-33307
<<< [1.8 ms] RTSP/1.0 200 OK
    Session: 179;timeout=60
    Transport: RTP/AVP;unicast;client_port=33306-33307;source=192.168.178.1;server_port=5000-5001
    com.ses.streamID: 2

>>> DESCRIBE rtsp://192.168.178.1:554/stream=2 RTSP/1.0
    Session: 179
<<< [42.1 ms] RTSP/1.0 200 OK
    Content-Base: rtsp://192.168.178.1:554/stream=2
    (SDP) a=control:stream=2
          a=fmtp:33 ver=1.2;src=1;tuner=1,0,1,0,314.00,8,dvbc,256qam,6900000,,,,;pids=0,16,…,5172
          a=inactive

>>> PLAY rtsp://192.168.178.1:554/stream=2 RTSP/1.0
    Session: 179
    Range: npt=0.000-
<<< [4.5 ms] RTSP/1.0 200 OK
    Session: 179
    RTP-Info: url=rtsp://192.168.178.1/stream=2
    (first RTP packet 19.8 ms after PLAY was sent; 2580 packets, 9.2 Mbit/s in 3 s)

>>> OPTIONS rtsp://192.168.178.1:554/ RTSP/1.0
    Session: 179
<<< [1.5 ms] RTSP/1.0 200 OK
    Public: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN
    Session: 179

>>> DESCRIBE rtsp://192.168.178.1:554/ RTSP/1.0
<<< [2.2 ms] RTSP/1.0 200 OK
    (SDP) a=control:stream=2
          a=fmtp:33 ver=1.2;src=1;tuner=1,153,1,14,314.00,8,dvbc,256qam,6900000,,,,0;pids=…
          a=sendonly

>>> TEARDOWN rtsp://192.168.178.1:554/stream=2 RTSP/1.0
    Session: 179
<<< [3.0 ms] RTSP/1.0 200 OK
    Session: 179
    (4 more RTP packets, the last 3.1 ms after the TEARDOWN was sent)
```

- OPTIONS, DESCRIBE, `Range` and `User-Agent` are optional. PLAY is required: no RTP flows
  after SETUP alone (0 packets in 2 s). PLAY works on `…/stream=<n>`, on the channel's own
  URL and on `rtsp://<box>:554/` alike.
- Session id and stream id are decimal numbers that count up with every session of every
  client. Read both from each SETUP answer. The stream id is not a tuner number.
- The `Transport` answer repeats `client_port` and adds `source=<box>` and
  `server_port=5000-5001`; further sessions open at the same time get 5002, 5004, 5006.
  `RTP-Info` carries only the URL (no port, no `seq`, no `rtptime`).
- A new session needs the full parameter set. With only `freq` and `pids`, SETUP returns 200
  and PLAY returns `408`.
- The first RTP packet arrives about **20 ms after PLAY**: the same for a cold tune, for the
  same multiplex and for another multiplex (table below). No tuner lock time is visible
  (*inferred*: a front end that captures the whole band). The first packet already carried
  one of the channel's own PIDs in all 36 runs. The first PES start on the video PID follows
  40–60 ms after PLAY. PAT and PMT come at the broadcaster's repetition rate (medians about
  85 ms and 140 ms after PLAY), so a client that remembers them saves 100–200 ms. What a
  viewer waits for is the next entry point of the video and the player, not the box: from the
  TV, the box's whole part of a channel change (TEARDOWN of the old channel, SETUP, PLAY) was
  done 28–66 ms after the tune request.
- DESCRIBE before SETUP does not describe the requested channel: it returns what the box
  lists at that moment (in the exchange above an entry `stream=1` at 112 MHz with the table
  PIDs, see section 12), sets `Content-Base` to the request URL and never validates the URL.
  After SETUP it shows the session's tuning and signal, `a=inactive` before PLAY and
  `a=sendonly` after. Sent right after another answer it takes about 40 ms longer (42–46 ms
  against 1.8–3.1 ms after a pause; *inferred*: Nagle on the box meeting delayed ACK on the
  client, since `TCP_QUICKACK` avoids it). The answers to SETUP, PLAY, OPTIONS and TEARDOWN
  have no body and took 1–8 ms throughout. DESCRIBE is not needed for tuning.
- A sessionless `DESCRIBE rtsp://<box>:554/` lists every active stream of every client with
  its tuner number and signal values: a cheap way to see how many tuners are in use.
- **How FFmpeg, mpv and televido-fritz tune:** they resolve the `a=control:stream=1` of the
  first DESCRIBE against `Content-Base`, so they send `SETUP rtsp://<box>:554/stream=1`
  without the tuning query and then PLAY on the full channel URL. The box answers both with
  200 (`com.ses.streamID: 1`, `RTP-Info: url=rtsp://<box>/stream=0`) and plays, first RTP
  26.9 ms after PLAY. The tuning parameters never reach SETUP: this is a tune by PLAY with a
  query on an open session (section 5).

Time to the first data, n = 12 per column, median (min–max) in ms. "Cold": no session of the
client for at least 5 s and another multiplex than the one tuned last. The other two columns
are chains: a channel held for 1.5 s, TEARDOWN, and at once SETUP and PLAY of the next.
Multiplexes at 306, 314, 322, 330, 426, 442 and 522 MHz; in the cold runs the PAT's
transport stream id was checked and always that of the multiplex asked for.

| from → to | cold tune | same multiplex | other multiplex |
|---|---|---|---|
| SETUP round trip | 3.2 (2.5–4.1) | 3.3 (2.9–8.0) | 3.1 (2.0–4.2) |
| PLAY round trip | 3.8 (3.3–4.6) | 3.8 (2.6–5.0) | 3.3 (1.7–5.1) |
| TEARDOWN sent → first RTP of the new session | – | 28.4 (24.4–37.4) | 27.8 (24.8–32.0) |
| SETUP sent → first RTP | 27.5 (20.4–31.0) | 23.6 (19.0–32.9) | 22.5 (19.3–27.3) |
| PLAY sent → first RTP | 23.7 (17.6–27.7) | 19.4 (15.6–29.7) | 18.7 (17.2–23.8) |
| PLAY sent → first PAT | 87.2 (35.0–153.5) | 84.9 (18.3–141.3) | 82.3 (29.8–146.3) |
| PLAY sent → first PMT | 148.8 (35.0–193.1) | 135.9 (25.2–215.9) | 146.4 (57.7–241.0) |
| PLAY sent → first PES start on the video PID | 48.7 (28.5–103.5) | 40.0 (18.2–266.3) | 53.0 (19.3–195.0) |

From the TV over Wi-Fi (a WebAssembly client) the round trips were longer and less even: SETUP
4.6–38 ms, PLAY 3–13 ms, an OPTIONS keep-alive up to 68 ms, TEARDOWN up to 135 ms; the first
RTP came 18–31 ms after PLAY. A client should wait at least 2 s for an RTSP answer.

**The box answers 200 to almost anything** (**measured**). A client has to detect "no
signal" from the data: only empty 12-byte RTP packets for more than about a second, or lock
0 in RTCP after the first second (section 6).

| request | SETUP | PLAY | what arrives |
|---|---|---|---|
| `freq=999`, `freq=114` (no carrier) | 200 | 200 | only empty 12-byte packets; status `tuner=1,110,0,0,…` (no lock) |
| `freq=346` (in no list, but a carrier) | 200 | 200 | that multiplex's tables (transport stream id 8500, lock 1) |
| only `freq=314&pids=…` (no `msys`, `mtype`, `sr`) on a new session | 200 | **408 Request Time-out** | nothing; the SDP shows `dvbc,(null),0` |
| no `avm=1` | 200 | 200 | plays normally |
| `msys=dvbs2` | **403 Forbidden** | – | – |
| `mtype=64qam` or `sr=6875` (wrong values) | 200 | 200 | plays normally (the values are ignored) |
| `pids=0,9000`, `pids=abc` | 200 | 200 | only the PAT (`abc` becomes `pids=0`) |
| no `pids` parameter | 200 | 200 | empty packets only |
| `?foo=bar`, or no query at all | 200 | 200 | empty packets only; the SDP shows `(null)` |
| path `/x?<query>` or `/stream=9999?<query>` in SETUP | 200 | 200 | plays normally (the path is ignored) |
| PLAY on `/stream=9999` with a valid session | – | **404 Not Found** | – |
| PLAY without a session or with a wrong one; TEARDOWN with a wrong or expired one | – | **454 Unkown** (sic) | – |
| `Transport: RTP/AVP/TCP;unicast` with or without `interleaved=0-1` | **461 Unkown** | – | – |
| `GET_PARAMETER`, `SET_PARAMETER`, `ANNOUNCE` | no answer within 2 s; the connection answers nothing afterwards (section 4) | | |

`503` was never seen (section 3).

## 3. One stream per client address, four tuners

- **measured** **One stream per client address.** A second session from the same address
  may SETUP, and the first goes on playing; the second's PLAY parks the first, on the same
  multiplex and on another alike. The parked session stays valid (OPTIONS 200), receives
  empty 12-byte RTP packets about ten times per second, its SDP shows level 0 and quality 0,
  it does not resume by itself when the other session ends, and it comes back with a new
  PLAY (same SSRC). Five sessions on five multiplexes from one address all got 200 for SETUP
  and PLAY, and only the newest played; all five reported tuner 1.
- **measured** Each client address gets its own tuner. With the four addresses of the test PC
  (IPv4 and three IPv6 addresses: unique-local, global, link-local), one session each on
  four multiplexes, the box listed `tuner=1` to `tuner=4`, all locked, with server ports
  5000 to 5007. A session from an IPv6 address did not park the one from the IPv4 address:
  the limit is per address. (The IPv6 sessions received nothing, section 6.)
- **unknown** **What the box answers when all four tuners are busy.** It could not be
  provoked from one device, and no `503` was seen in any test; it needs a fifth device.
  **from televido-fritz**: a busy box answers `503 Service Unavailable`. Fritizen takes a 503
  at SETUP or PLAY for that.
- **documented** Four channels at the same time, for at most six devices.
- If a playing stream suddenly turns into 12-byte packets, another session from the same
  address has taken it (a second instance of the app, an EPG scan); a new PLAY on the old
  session takes it back.

## 4. Keep-alive, session end and clean-up

- **measured** The session timeout is 60 s. With no requests, RTP stopped at exactly 60.0 s
  after PLAY, at full rate until then, and a later TEARDOWN returned `454`.
- **measured** **Only OPTIONS with the `Session` header resets the timeout** (a session was
  kept for 95 s with one every 25 s, and its TEARDOWN returned 200). OPTIONS without the
  header is answered with 200 and does not: RTP stopped at 60 s. Fritizen sends
  `OPTIONS rtsp://<box>:554/` with the header every 25 s; from the TV over Wi-Fi it kept one
  session for 10 minutes this way, 24 OPTIONS, all answered with 200, without RTP loss.
- **measured** **`GET_PARAMETER`, `SET_PARAMETER` and `ANNOUNCE` are never answered, and the
  TCP connection stops answering afterwards**: an OPTIONS or a TEARDOWN sent on it later
  timed out. Not even as a keep-alive. The session itself stays; a TEARDOWN with the
  `Session` header from a new connection returned 200.
- **measured** A session **survives closing its TCP connection** and keeps streaming until
  the timeout (5225 RTP packets in the 4 s after the close). OPTIONS, PLAY and TEARDOWN work
  from a new connection with just the `Session` header. So a client can store session id and
  stream id and clean up at its next start (tried with a test client after a `SIGKILL`: 200).
  Fritizen's relay service does this for every stored session younger than 75 s.
- **measured** A killed client leaves its session open for up to 60 s (`ffprobe` killed by
  `timeout` sends no TEARDOWN; its sessions stayed in the box's stream list for about a
  minute). A SETUP whose answer timed out may also leave a session behind for up to 60 s.
- **measured** After TEARDOWN, RTP stops within 3–5 ms on the wired PC (0–6 packets were
  already on their way). On the TV over Wi-Fi it stopped within 25 ms of the box's answer;
  1–31 packets were still read, 179 when the answer took 135 ms.

## 5. Changing channels, the box restart and the 2-second rule

### What the box can do

**measured** from the wired PC:

- **`PLAY rtsp://<box>:554/stream=<n>?<full query of the new channel>` re-tunes the open
  session without TEARDOWN.** Packets of the new channel arrived after about 5 ms on the
  same multiplex (15 runs) and about 25 ms on another multiplex (30 runs); TEARDOWN + SETUP
  + PLAY took about 28 ms to the first packet (section 2). The SSRC stays and the RTP
  sequence numbers continue (60 of 60 switches).
- **SETUP with the `Session` header returns 200 but does not change the stream.** A
  DESCRIBE then reports a state that is not being streamed: the new frequency, and the old
  PIDs with the new ones appended.

What was sent on an open session that played Das Erste HD (314 MHz), with B a channel of
the same multiplex and C one at 322 MHz; times from the request, one run each:

| request | status | result |
|---|---|---|
| `PLAY /stream=<n>?<full query of B>` | 200 | B's PIDs from +4.6 ms |
| `PLAY /stream=<n>?<full query of C>` | 200 | C's PIDs from +25.2 ms, the PAT of the new multiplex at +63.6 ms |
| `PLAY /?<full query>` (no `stream=`) | 200 | the same: B from +5.3 ms, C from +27.0 ms |
| `PLAY /stream=<n>?pids=0,16,17,18,20,<B>` | 200 | B's PIDs from +5.4 ms |
| `PLAY /stream=<n>?freq=322&pids=…` (nothing else) | 200 | C's PIDs from +21.9 ms; the session keeps `msys`, `mtype` and `sr` |
| `PLAY /stream=<n>?addpids=<B>&delpids=<A>` | 200 | B's PIDs from +6.7 ms, the old ones until +2.8 ms |
| `PLAY /stream=<n>?pids=all` | 200 | the whole multiplex: 68 PIDs, 45.8 Mbit/s |
| `PLAY /stream=<n>?pids=none` | 200 | silent after +106.8 ms (0.03 Mbit/s); the session stays |
| `SETUP /stream=<n>?<full query>` or `SETUP /?<full query>`, with `Session` | 200 | **no effect**: the old channel kept coming for the 2.5 s watched |

Timing of re-tunes by PLAY with the full query, each new channel held for about 1.2 s,
median (min–max) in ms:

| from PLAY sent to | same multiplex (15 switches) | other multiplex (30 switches) |
|---|---|---|
| the answer (round trip) | 2.3 (1.6–6.9) | 2.3 (0.9–6.4) |
| the first packet of a new PID | 5.4 (1.9–14.4) | 24.2 (5.1–82.3) |
| the first packet of a new PID that the old multiplex does not use | – | 24.8 (19.5–82.3) |
| the last packet of an old PID | 5.4 (1.9–8.0) | 10.5 (2.9–27.4), n = 23 |
| the first PES start on the new video PID | 36.6 (6.1–105.6) | 66.5 (24.7–93.7) |
| the first PAT of the new multiplex | – | 112.1 (61.0–183.6), n = 15 |

- **Old data after a multiplex change** (only with a re-tune by PLAY): for up to about 25 ms
  after the PLAY answer, packets on PID numbers that exist on both multiplexes still come
  from the old one. Seen in 4 of the 30 switches, all from ONE HD (306 MHz) to RTL
  Television (426 MHz): PID 101 is a radio service on the first and RTL's video on the second.
  *Inferred*: the box applies the new PID filter before its front end has moved. The RTP
  header does not mark the switch (same SSRC, running sequence numbers, timestamp 0), so a
  demuxer has to drop its PID and PES state at the switch, accept a stream only from a PES
  start with the expected stream id, and restart on a continuity-counter jump.

### The restart

**measured** once, on one session from the wired PC: SETUP + PLAY of Das Erste HD (314 MHz);
about 1 s later a PLAY re-tune to arte HD on the same multiplex, answered in 2 ms; **0.19 s
after that** a PLAY re-tune to ZDF HD (322 MHz), which was not answered within 3 s. Four
seconds later the PC's Ethernet link to the box went down, and it went down and up four times
within about 90 s; new RTSP connections failed. The box's event log showed a full restart: the
cable synchronisation began again, the internet connection was back about 2 minutes after the
request, and a minute later the box sent an error report to its maker. Its stream counter had
started again at 1.

- **Whether the short interval, or the re-tune by PLAY as such, caused the restart is not
  known.** It is one event and was not repeated on purpose.
- 60 other re-tunes by PLAY, about 1.2 s apart and 45 of them to another multiplex, caused
  nothing. Nor did the 24 changes by TEARDOWN + SETUP + PLAY in the chains of section 2, about
  1.5 s apart.

### The 2-second rule and its evidence

What Fritizen does, and what any client should do:

- Every channel change is TEARDOWN + SETUP + PLAY. A re-tune by PLAY exists in Fritizen's
  relay service only behind a switch that is off, and has run only against a simulated box.
- At least **2 s** lie between two tune requests: the app raises any lower setting to
  2000 ms, and its relay service keeps the same gap by itself, also across its own restarts.
  A burst of requests within the gap reaches the box as one change (the newest wins).

Channel changes by TEARDOWN + SETUP + PLAY at least 2 s apart, none followed by a restart
(**measured**; every answer that was recorded was a 200):

| from | changes | SETUPs apart | |
|---|---|---|---|
| TV | 20 across four multiplexes, never the same twice in a row | ten 2037–2080 ms, the others 2.1–4.7 s | answers after 3–31 ms (medians 5–8 ms), no slowing towards the end |
| TV | 100 across all 19 multiplexes in turn | at least 4.52 s (median 4.55 s) | 300 requests; the box kept answering to the end |
| TV | 82 in five shorter runs | at least 4.0 s | |
| wired PC | 40 sessions of 4–30 s on all 19 multiplexes, 3 to 19 PIDs in a request | at least 6 s | answers after 2–6 ms, no RTP packet lost |

- **For gaps near 2 s the 20 changes of the first row are the only evidence.** The 24 changes
  1.5 s apart are too few to call a shorter gap safe.
- **untested**: long series of changes 2 s apart or less; series longer than 100 changes.

## 6. RTP, RTCP and IPv6

- **measured** RTP: version 2, payload type 33, marker never set, no CSRC, extension or
  padding seen. Normally 1328 bytes (12 + 7 × 188 bytes). Shorter packets occur when data is
  sparse (200 bytes, one TS packet, with `pids=0,9000`), and empty 12-byte packets about
  every 100 ms when there is no data (no carrier, no PIDs, a parked session). Every payload
  was a whole number of 188-byte packets. Accept 0 to 7 TS packets per datagram.
- **measured** **The RTP timestamp is 0 in every packet.** It cannot be used for jitter or
  clock recovery; use the PCR, and the sequence number for loss.
- **measured** The SSRC is random per session (38 sessions, 38 values) and stays across
  re-tunes by PLAY. The first sequence number of a session equals the session id (38 of 38
  sessions). UDP only: `RTP/AVP/TCP` is refused with `461`, so there is no retransmission
  and no way round packet loss by protocol.
- **measured** **RTCP arrives every 200 ms** (199–203 ms, 117 intervals over four channels;
  the first about 200 ms after PLAY) on client_port+1 from server_port+1, so that port must
  be bound. Each datagram holds a sender report, an SDES (`AVM DVB-C`) and an APP packet
  named `SES1` (SSRC, the name, 2 bytes identifier 0, 2 bytes string length, the string) that
  carries the SAT>IP status string
  `ver=1.2;src=1;tuner=<frontend>,<level 0–255>,<lock 0/1>,<quality 0–15>,<freq>,<bw>,dvbc,<mtype>,<sr>,,,,<specinv>;pids=…`.
  Here: level 151–159, lock 1, quality 14, on four multiplexes. The same string is in the SDP
  of DESCRIBE. On a frequency without a carrier the status stays `110,0,0`.
- **measured** The sender report's SSRC is the RTP SSRC, its NTP time is wall-clock time, and
  its packet and octet counts match what was received (on the TV over Wi-Fi the last report
  of each of twelve sessions gave the count that had arrived, once one less). Its RTP
  timestamp is the constant 1970169120 in every session and means nothing.
- **measured** The first 0.4–0.6 s of RTCP (two or three reports) say `110,0,0` (no lock)
  although data already flows; in three tunes through a relay on the PC the first report
  with lock came 817–820 ms after the tune request. Do not judge the signal in the first
  second.
- **measured** **IPv6 does not work for streaming.** RTSP over IPv6 gets 200, the
  `Transport` answer names the box's IPv4 address as the source, a tuner is assigned and the
  box lists the stream as playing, but no RTP arrived on either address family, even with
  dual-stack sockets (the PC's kernel counted no UDP datagram for it). Where the box sends it
  is **unknown**.

## 7. Tables and programme data

- **measured** A stream with only `pids=0,16,17,18,20` sets up and plays like a channel on
  every multiplex tried (6 of 19), with data after about 20 ms. It is not small: 0.46–2.7
  Mbit/s, because the network carries the schedule (about 2.6 Mbit/s of EIT on the radio
  multiplex at 306 MHz).
- **measured** Now/next (table 0x4E) for all services of a multiplex is complete 1.5–2.0 s
  after PLAY and repeats about every 2 s. The PAT arrives after 50–200 ms, the SDT about
  once per second, TDT/TOT about every 2.5 s.
- **measured** The schedule of the tuned multiplex (0x50–0x56, on some multiplexes only
  0x50–0x51) is present. **No tables about other multiplexes** were seen: no 0x4F, no
  0x60–0x6F, no SDT other (0x46). Programme data for all channels needs a visit to every
  multiplex; *inferred* from the timings, a now/next pass over the 19 multiplexes would take
  about 40–45 s. Such a pass uses the client's one stream (rule 3).

  The six multiplexes, 11 s each, every section CRC-checked (no error, no RTP loss):

  | multiplex | rate of the tables stream | services in the PAT | now/next complete for all after | schedule tables |
  |---|---|---|---|---|
  | 314 MHz | 921 kbit/s | 5 | 1870 ms | 0x50–0x56 |
  | 322 MHz | 1686 kbit/s | 16 | 1853 ms | 0x50–0x56 |
  | 442 MHz | 623 kbit/s | 8 | 1742 ms | 0x50–0x51 |
  | 426 MHz | 461 kbit/s | 11 | 1579 ms for the 9 flagged in the SDT; never for service 269 | 0x50–0x51 |
  | 306 MHz | 2721 kbit/s | 46 | 1995 ms | 0x50–0x56 |
  | 522 MHz | 890 kbit/s | 5 | 1853 ms | 0x50–0x56 |

- **measured** (recordings of 20 s on five multiplexes) The schedule of the next days repeats
  about every 10 s: every section with a programme that starts within 36 hours had come after
  7.8–10.6 s. Reading for 11 s brought all programmes, 8 s 77 %, 4 s 45 %. The new sections do
  not come evenly: between two of them 4–9 s passed on three of the five multiplexes, so
  "nothing new for a few seconds" is not the end. Per service the next 36 hours hold 1–100
  programmes (half of the services up to about 50); the 75 services of the five multiplexes
  together have 2421, about 0.45 kB each as JSON.
- So a pass over all multiplexes that also takes the schedule needs about 11 s of reading
  each, three to four minutes in all (**measured** from the TV: 17 multiplexes in 190 s). The
  2-second rule costs nothing on top, since the reading is longer than the gap. How Fritizen
  does it: [programme-data.md](programme-data.md).
  How Fritizen does it: [programme-data.md](programme-data.md).
- A completeness test should use the services flagged with `EIT_present_following_flag` in
  the SDT, not the PAT (Radio Paloma, section 1, never gets now/next).
- **measured** One radio multiplex carries 46 services; 77 % of a 20-second recording of a
  radio channel on it (Bayern 1) is tables.

## 8. What the streams contain

All 104 entries of `tv.m3u`, read with `ffprobe` over RTSP/UDP (**measured**):

| video | channels | notes |
|---|---|---|
| H.264 1280×720p50 | 26 | public HD channels |
| H.264 1080 | 21 | 20 interlaced (4 of them 1280×1080), 1 progressive |
| H.264 576i | 18 | 12 at 720×576, 6 at 544×576 |
| MPEG-2 576i | 37 | most private SD channels |
| no stream | 2 | the placeholders of section 1 |

- Audio: MP2 only 64, AC-3 and MP2 26, AC-3 only 9, AAC and MP2 2, AAC only 1.
- A second language can carry the first one's sound: on arte HD, in a recording of 30 s, the
  "fra" track was the "deu" track shifted by about 47 ms, and so was the audio description
  (marked `mis`), unshifted. Choosing another track then changes nothing that can be heard.
- HD streams have B-frames (`has_b_frames=2`), up to four audio tracks, teletext and DVB
  subtitles ([Teletext, subtitles and other data](#teletext-subtitles-and-other-data)).
- **The H.264 broadcasts contain no IDR pictures.** Entry points are I-slices with a
  recovery-point SEI. A player or demuxer that waits for NAL type 5 never starts.
- **measured** Rates of a list entry's stream as the box sends it, with all its PIDs: 3–6
  Mbit/s for SD channels and 7–16 Mbit/s for HD channels (six channels). The rate of a channel
  varies: Das Erste HD 10.4–12.9 Mbit/s over a minute, up to 18.2 Mbit/s within a second
  (*inferred*: statistical multiplexing; only the video PID's rate changes).
- A quick `ffprobe` (default probe size) missed 15 of the 104 channels and reported a wrong
  field order for MPEG-2. `-analyzeduration 4000000 -probesize 6000000` read all of them.
- Encrypted channels: **untested**. **documented**: they can be watched only through SAT>IP on
  a TV with CI+.

### Radio: AAC in LATM/LOAS

- **measured** Radio (Bayern 1, Bayern 2) is AAC-LC, 48 kHz stereo, in **LATM/LOAS framing**
  (stream type 0x11), not ADTS.
- **measured** `ffmpeg` cannot turn it into ADTS by stream copy (`adts muxer supports only
  codec aac`), and has no bitstream filter for it.
- **measured** Samsung's AVPlay (2022 TV) plays no sound from LATM, and good sound from the
  same audio rewrapped as ADTS (details in [samsung-tizen.md](samsung-tizen.md#aac-latm-radio)).
- How to rewrap it on the fly, as Fritizen's relay does (`service/lib/latm.js`):
  - it collects each PES of the LATM stream and splits it into LOAS frames (sync word 0x2B7,
    13-bit length); a frame may continue in the next PES;
  - in each AudioMuxElement with a StreamMuxConfig (`useSameStreamMux` 0) it reads that
    configuration (audioMuxVersion 0 or 1, one program, one layer,
    allStreamsSameTimeFraming, frameLengthType 0) and its AudioSpecificConfig (object type,
    sampling-frequency index, channel configuration; explicit SBR or PS signalling is mapped
    to the AAC core, as ADTS requires);
  - for each subframe it reads PayloadLengthInfo (bytes of 255 summed) and copies the raw AAC
    frame, which is not byte-aligned, bit-shifted into a new buffer behind a 7-byte ADTS
    header (no CRC; profile = object type − 1, the sampling-frequency index, the channel
    configuration, the frame length, buffer fullness 0x7FF);
  - it writes the ADTS frames as a new PES with the same stream id and the source PES's PTS
    (one frame earlier when the first frame began in the previous PES), keeps PCRs carried on
    the audio PID where they were (in packets without payload), continues the continuity
    counters, and sends a PMT that lists the PID as stream type 0x0F instead of 0x11;
  - frames before the first StreamMuxConfig are dropped (6–9 frames, 0.1–0.2 s, after each
    tune on the TV). A stream it cannot handle (no sync word or no configuration within 4
    PES, several programs or layers, a program config element, object types other than AAC
    Main, LC, SSR and LTP) is passed on unchanged with a new PMT version.
- **measured** (PC) The rewrapped 20 s recording of Bayern 1 decodes in ffmpeg to the same
  PCM as the original LATM stream, byte for byte from the fifth decoded frame on.
- **measured** (TV) On radio 65–69 % of the RTP datagrams carry no packet the player needs
  (76 % of the TS packets are tables); on TV channels 0.07–0.47 %.

### Video arrives ahead of its audio

For each PES of a video or audio stream, compare its DTS (or its PTS when it has none) with
the most recent PCR at the moment the packet arrives. This *lead* says how long before its
decode time the PES reaches the client. The **skew** is the mean video lead minus the mean
lead of the main audio track: how much earlier the video of a moment arrives than its audio.

| channel | streams | video lead min / mean / max | audio lead, mean | skew | measured on |
|---|---|---|---|---|---|
| QVC HD | H.264 1080i, AC-3 | 1033 / 1193 / 1233 ms | 93 ms | 1101 ms | a 20 s recording |
| QVC HD | | 284–1114 / 1107–1197 / 1214–1246 ms | 103–104 ms | 1003–1093 ms | the TV: five tunes of 1 to 2 minutes |
| wedotv Movies HD | H.264 1080, AAC (ADTS) | | | 1113 ms | the TV: one tune of about 30 s |
| Lilo.TV | H.264 576i, MP2 | 679 / 1031 / 1230 ms | 149 ms | 882 ms | a 20 s recording; 865 ms on the TV, one tune of about 30 s |
| Das Erste HD | H.264 720p50, MP2 | 825 / 928 / 975 ms | 120 ms | 807 ms | a 20 s recording |
| ProSieben | MPEG-2 576i, MP2 | 250 / 399 / 655 ms | 145 ms | 254 ms | a 20 s recording |

- **measured** The skew is part of the stream, not a fault: the PCR had no jump, the audio PTS
  no gap and no RTP packet was lost, in every recording and in the readings on the TV (QVC
  HD). It was the same on different days.
- *inferred*: it comes from the broadcaster's multiplexing (the box passes the packets on
  unchanged). It differs per channel and does not follow the codec alone.
- *inferred*: a player that starts once it holds B seconds of video has only about
  B − skew left for the audio of the first picture: on QVC HD with B = 1 s about nothing. A
  start rule should count the audio, or the buffer be chosen per channel from the skew. On
  Samsung's AVPlay a larger buffer did not remove its short holds on QVC HD.

### Teletext, subtitles and other data

What the streams carry besides picture and sound, **measured** from the wired PC: the PMT of
every list entry (4 s per multiplex), 30 s of ten TV and four radio channels, and 20 s
recordings. The scripts are in `dev/streams/`; they decode each kind of data on the PC. The box
passes these PIDs on unchanged: the list entries name them, so a client that plays a list entry
already receives them.

What the PMTs announce (read for 101 of the 104 TV entries and 101 of the 103 radio entries):

| | HD (45) | SD (56) | radio (101) |
|---|---|---|---|
| teletext | 32 | 34 | 0 |
| a subtitle page named in the teletext descriptor | 8 | 12 | |
| DVB subtitles | 23 | 5 | 0 |
| neither teletext nor DVB subtitles | 13 | 22 | 101 |
| a track with audio description | 23 | 0 | |
| RDS in the audio (ancillary data descriptor) | | | 67 |
| AIT (HbbTV applications) | 37 | 43 | 61 |
| object carousel (DSM-CC) | 23 | 4 | 61 |
| SCTE-35 cue messages | 2 | 18 | 0 |

**Teletext** (EN 300 472: PES private data, descriptor 0x56):

- 60 of the 66 are full services with the start page 100. Six carry subtitle pages only
  (TV5MONDE, CNN, Disney Channel, Comedy Central, Bloomberg Europe TV, Sonlife), at
  1–38 kbit/s.
- The carriage is the same on every channel: PES stream id 0xBD, a PES header of 45 bytes,
  `data_identifier` 0x10, data units of 46 bytes (id, length 44, field and line, framing
  code, the 42 bytes of the teletext line with the bits of each byte in reverse order). A
  PES fills 3, 4 or 7 TS packets as a rule. Only data unit ids 0x02, 0x03 and 0xFF (stuffing)
  occur: no VPS, no WSS, no VBI descriptor. The id does not tell subtitles from other lines:
  the public channels send every line as 0x03.
- No damage: none of 407 000 Hamming-protected bytes was wrong, and 4 of 4.5 million
  characters failed the parity check.
- How much and how fast (30 s per channel; ProSieben and Lilo.TV 20 s):

  | channel | lines per second | rate of the PID | pages 100–899 | all of them seen after | page 100 comes every |
  |---|---|---|---|---|---|
  | Das Erste HD | 595 | 263 kbit/s | 495 | 22 s | 5 s |
  | ZDF HD | 596 | 301 kbit/s | 430 | 18 s | 3.6 s |
  | RTL Television | 649 | 263 kbit/s | 355 | 17 s | 4 s |
  | KiKA HD | 596 | 263 kbit/s | 257 | 11 s | 6.5 s |
  | phoenix HD | 598 | 301 kbit/s | 191 | 8 s | 3.5 s |
  | arte HD | 398 | 226 kbit/s | 144 | 8 s | 5.5 s |
  | ProSieben | 587 | 259 kbit/s | 107 | 7 s (95 %) | 4.4 s |
  | DMAX | 547 | 226 kbit/s | 550 and more | more than 30 s | |
  | Lilo.TV | 273 | 113 kbit/s | 202 and more | more than 20 s | |

  A page with subpages sends one of them per turn of the carousel (Das Erste HD: 495 pages
  and 969 pairs of page and subcode in three recordings), so a full set of subpages takes
  several turns.
- The full services send their magazines in serial mode (header flag C11), the
  subtitle-only ones in parallel mode.
- The national character subset in the headers is German, English on CNN and TV5MONDE, French
  on some pages of arte.
- **Characters beyond the subset** come in packets X/26 (EN 300 706 clause 12.3: accented
  letters, `ø`, `@`, `€`, quotation marks), and the row itself holds only a stand-in: a space,
  the letter without its accent, `*` for `@`. A decoder that skips X/26 shows a wrong
  character (`Høiby`, `info@…`, `El Niño`) on 29 of arte's 144 pages, 23 of ZDF's 430, 21 of
  Das Erste HD's 495, 12 of RTL's 355, 10 of KiKA's 257, 1 of phoenix's and none of DMAX's.
- The services use the codes for black letters, which the text reserves for the higher levels
  (KiKA: black on green). ZDF most of all sends packets X/28 of the higher presentation
  levels.
- A page can change without subpages: KiKA's page 100 came six times in 30 s with five
  different contents under one subcode.
- Links for the four colour keys (X/27, FLOF; TR 100 287) are on most pages of RTL and DMAX
  and on few of the public channels', some of which send TOP tables instead (below).
- Packet 8/30 gives the start page, the date, UTC and a status line (the channel's name; on
  arte the running programme). Every page header carries the service's clock as text.
- To see it: `dev/streams/tsdata.py` prints pages as text (20 s of a whole channel in 0.8 s),
  `ttxhtml.py` draws one as a level 1 decoder would (colours, mosaics, double height, held
  mosaics).

**TOP tables** (Table Of Pages) list a service's pages by topic. In the recordings of 30 s:

| channel | basic table (BTT, 1F0), repeated every | numbers of subpages (MPT, 1F1) | titles (AIT) | topics: blocks + groups |
|---|---|---|---|---|
| Das Erste HD | yes, up to 10 s | yes | 1F2, 1F3 | 18 + 36, all with a title |
| ZDF HD | yes, 4.6 s | yes | 1F2, 1F3 | 10 + 45, all with a title |
| arte HD | yes, 4.6 s | yes | 1F2 | 3 + 11, all with a title |
| DMAX | yes, 10 s | yes | 1F2, empty | none: every page is a plain one |
| KiKA HD, phoenix HD, RTL Television | no | no | no | |

Every table was complete after one transmission; all of a service's tables were there 3.6 s
(arte HD) to 9.7 s (Das Erste HD) into the recording.

- **Format**, all numbers Hamming 8/4, a digit per byte:
  - **BTT:** rows 1–20 have a code for each of the pages 100–899, 40 in a row; row 21 has five
    links of eight digits: page (3), subcode (4), kind (1 MPT, 2 AIT); links that begin with E
    or F are empty.
  - **MPT:** the same 20 rows with the number of subpages, 0 for a page without any; 10 means
    more than nine (a page of Das Erste HD marked so had a subpage 12).
  - **AIT:** in each row two entries of a link and 12 characters of title, in the national
    character set of the page's own header (German on ZDF HD, whose 1F0 and 1F1 say English).
- **Codes of the BTT** seen: 0 no page, 1 subtitles, 2 programme, 4 and 5 block, 6 and 7 group,
  8 and 10 other pages; 5, 7 and 10 are those with subpages. *read*, not seen: 3 (programme
  with subpages), 9 and 11, and a third kind of link (3) for a table of pages with more than
  nine subpages.
- **How far the tables agree with the pages:** on Das Erste HD, ZDF HD and arte HD all 1068
  pages with a code came, and only one page came without a code, a subtitle page (799 on Das
  Erste HD). The codes for subpages agree with the MPT, and no page had more subpages than the
  MPT says. DMAX's table names 662 pages, 111 of which did not come in the 30 s. A few pages
  have a number in the MPT and come under the subcode 0 only: their contents change without
  subpages.
- **The titles are the broadcaster's:** ZDF HD has seventeen groups called "Übersicht 1" to
  "Übersicht 8", which say little without their block. Entries for pages without a code occur
  (ZDF HD 119, 830, 840), also ones with a blank title.

**Subtitles in teletext:**

- A subtitle page is marked by header flag C6. Seen with text: 150 (Das Erste HD, which sends
  a second one, 799, in a Scandinavian language), 777 (ZDF HD, phoenix HD), 149 (ProSieben),
  888 (CNN), 892 (TV5MONDE). The descriptor names 150 on eight entries, 149 on five (Sat.1,
  ProSieben, Kabel Eins, sixx, Pro7 MAXX), 777, 778, 801, 888, 892 and 101 on the others.
- **The descriptor is not a reliable list.** Das Erste HD, ZDF HD and arte HD name no
  subtitle page and send one (arte four: 150, 151, 152, 888; the first three with the German
  character set, 888 with the French one; all four empty in the 30 s of the recording). The
  flag C6 in the stream finds them within seconds: while no subtitle shows, the page is sent
  empty every 5 s (arte HD, DMAX; every 20 s on Disney Channel). The programme tables say it
  per programme (below).
- The header's character set names the language only where one language has it to itself
  (French, Italian): Das Erste HD's 799 has the German set and a Scandinavian text.
- One subtitle is one transmission of the page: a header with the erase flag and one or two
  rows (20 and 22, double height, inside a box), up to 35 characters wide in the
  recordings. A transmission without rows clears it, on ZDF HD a single one: a client that
  loses it needs a time limit. CNN sends roll-up captions instead, word by word (94
  transmissions in 30 s).
- **Timing:** the PES carries a PTS that lies 0.04–0.10 s after the PCR at its arrival, on
  every channel: a teletext subtitle is due as it arrives, by the PCR. The picture with the
  same PTS arrived 0.5–1.3 s earlier (the lead of the video), so a player's delay from arrival
  to screen has to be reckoned by the time stamps, not from the arrival.
- ProSieben's page 100 said in December 2026 that its teletext ends at the beginning of 2027
  and that subtitles are then switched on in the TV set's settings. *Inferred*: the
  ProSiebenSat.1 channels, which announce teletext subtitles only, change to DVB subtitles.

**DVB subtitles** (EN 300 743: PES private data, descriptor 0x59):

- 28 TV entries: 21 public HD channels (German for the hard of hearing in HD,
  `subtitling_type` 0x24); KiKA HD, RTL Television, VOX, RTLZWEI, SUPER RTL and RTLNITRO
  (the same without the HD mark, 0x20); and TV5MONDE (six PIDs: English, Spanish, German,
  Dutch, Romanian, French). arte HD, one of the 21, has three more PIDs (French, German,
  Danish). Every channel with DVB subtitles also has teletext.
- **They are pictures, not text.** Every object seen is coded as pixels; none as
  characters. The display definition says 1280×720 (Das Erste HD, ZDF HD) or 1920×1080
  (TV5MONDE); the regions have 16 colours from a colour table with transparency. Das Erste
  HD and ZDF HD use one region of 1280×28 per line of text, up to five; TV5MONDE one region
  of 1920×86. ZDF colours the text by speaker.
- One subtitle is one PES with a whole display set (display definition, page composition,
  regions, colour table, objects, end), 0.6–14 kB. Every subtitle seen was an acquisition
  point, so each stands for itself.
- A page composition without regions clears the screen: on Das Erste HD and ZDF HD an
  acquisition point too (time-out 5 s), on TV5MONDE a "normal case". The page time-out of a
  subtitle is 65 s (30 s on TV5MONDE). TV5MONDE also sends PES packets with nothing but a
  stuffing segment (type 0xFF).
- A PID costs 6–23 kbit/s while subtitles run, and 3.7 kbit/s of packets without payload
  while none do (arte HD, RTL Television and KiKA HD in their 30 s).
- **Timing:** a subtitle arrives 1.8–5.6 s before its PTS (Das Erste HD 1.8–4.3 s, ZDF HD
  2.5–5.6 s, TV5MONDE 2.0 s). A client has to hold it until the picture reaches that PTS,
  so it has to know which PTS the player is showing.
- `dev/streams/tsdata.py --out` writes the subtitles as PNG files. Das Erste HD's showed the
  same sentences as its teletext page 150, which were due 0.3 s later.

**Announced per programme** (EIT, PID 18, present/following and schedule):

- Component descriptors (0x50) say for each programme what it comes with. On the public
  multiplexes they are complete: on the 314 MHz multiplex 3370 programmes carried 24 142 of
  them, among them "Teletext-Untertitel" and "mit DVB-Untertitel" (2828 programmes; the
  others say "ohne DVB-Untertitel"), "mit Audiodeskription" (709), "Dolby Digital 5.1"
  (197), "HD-Video". The private multiplexes name picture format and sound only.
- **The type of a component does not say whether it is there.** "ohne DVB-Untertitel" is sent
  with the same type (0x20) as "mit DVB-Untertitel", and "ohne Audiodeskription" with 0x03
  (stereo), which ZDF also uses for a real audio description. The text decides. AC-3 of type
  0x0C ("Surround", all day on NDR Kultur) and HE-AAC of type 0x05 ("Stereo oder Surround")
  do not say that a programme has more than two channels.
- Also there: the genre (content descriptor 0x54; on 611 of 3370 programmes at 314 MHz, on
  all but one of 1827 at 426 MHz), the age rating (0x55; 401 of 3370: 6, 12 and 16 years)
  and, on the public multiplexes, the announced start time (PDC descriptor 0x69).
- Who sends what (11 multiplexes): the public channels send subtitles, audio
  description and 5.1, and most of them a genre on some programmes; ZDF, KiKA and the RTL
  group send a genre on every programme, the RTL group nothing else; the ProSiebenSat.1
  channels send none of it. The genre is coarse: the RTL group marks series and cartoons as
  0x10 (film), court shows as 0x81 (magazine). 0xC0, not in the standard's table, is erotic
  films.
- The age rating is the age minus 3 with the country (DEU 3, 9, 13 = 6, 12, 16); the multiplex
  of CNN sends AUT, TV5MONDE FRA.
- Present/following and schedule carried the same descriptors for a programme in every case.

**Channel numbers:** the NIT (PID 16) carries a logical channel descriptor (0x83 under
private data specifier 0x00000029: service id, a visible flag, a 14-bit number) for 530
services; four of them have the visible flag off and the number 0, which is none. No other
number is there twice, the highest is 992.

- 200 of the 207 list entries have one: Das Erste HD 1, ZDF HD 2, RTL Television 302, radio
  from 550 on. Without: two test channels, one TV channel (number 0), two radio stations and
  the two placeholders. The box's HD list is in the order of these numbers; its SD list and
  its radio list are two such runs each.
- The table is the same, byte for byte, on all 12 multiplexes read: 4 sections, about 3.2 kB,
  repeated about every 7 s, so any channel brings the numbers of the whole network within 7 to
  9 s.
- The numbers are given for service ids; the lists name none, so which entry has which number
  is known only once the PAT and SDT of the entry's own multiplex were read (section 7).

**Radio text** (the documents are listed under [Specifications](#specifications); the decoder
is `dev/streams/rds.py`):

- 67 radio entries announce RDS in their audio (ancillary data descriptor 0x6B with bit
  0x40, "RDS via UECP", EN 300 468 clause 6.2.2): 63 with AAC and the four with MP2 that
  are Deutschlandfunk's.
- What is carried are UECP frames, the protocol between a studio and its RDS encoders
  (RDS Forum SPB 490, since 2021 IEC 62106-10): `FE`, address, sequence number, length,
  one or more message elements, CRC, `FF`; `FD n` stands for the byte `FD + n`. In the
  recordings every complete frame passed its CRC and the sequence numbers had no gap.
- **MP2:** the bytes sit at the end of an audio frame (last byte 0xFD, before it the length,
  before that the data in reverse order), as TS 101 154 clause C.4.5 defines it. Dlf, 25 s:
  8 of 1040 frames carried data, 77 bytes, one radio text message with the title of the
  running programme.
- **AAC:** the bytes sit in a data stream element (DSE) of the AAC frame, in forward order and
  without a sync or length byte, 1 to 12 bytes per frame; a UECP frame runs over up to 7
  audio frames. The frames are `CPE [DSE] [FIL] END`, the order of TS 101 154 clause C.5.1;
  the element's tag (that of the audio element) and its alignment flag are 0, so the bytes
  start at any bit. TS 101 154 (clause C.2) puts the ancillary data of LATM audio into a DSE
  but gives no byte layout for UECP there, so this layout is **measured** only (IEC 62106-10
  has an informative annex on UECP in DVB radio, which was not read).
- **Finding the DSE** means walking over the audio element code by code, since an AAC frame has
  no lengths inside (only the Huffman code lengths are needed, not the values). Done so, all
  5137 frames of four channels ended exactly at their end marker; 160 of them had a DSE, all
  with RDS. A search from the frame's end alone (DSE with tag 0, optional FIL, end marker, zero
  padding) found the same 160 and 15 that were none (0.3 % of the frames). The CRC is needed in
  both cases. Fritizen's service searches first and walks only over the frames the search picks
  (`service/lib/aacdata.js`).
- What was sent: a radio text on every channel, once in 20–30 s (a title and artist, the
  programme's name, or the station's own address); NDR 2 also the station name, clock, traffic
  data and 61 frames in 30 s where the others sent 2 to 5.
- Radio text (0x0A) and station name (0x02) carry a data set number and a programme service
  number. SPB 490 (version 5.1, clauses 2.3.2, 2.3.3 and 3.3.9): programme 0 is the main one
  of the data set, a radio text for another than the main one is ignored; data set 0 is the
  current one, 254 all but the current, 255 all. **measured**: both numbers are 0 in every
  radio text (seven stations) and every station name (NDR 2, DASDING). The element of
  RadioText Plus (0x46) has no such numbers. Fritizen takes programme 0 and does not look at
  the data set.
- RadioText Plus marks parts of the text: UECP's message element 0x46 ("ODA data") with
  application ID 4BD7, whose two tags each give a content type, a start and the length
  minus one (IEC 62106-6 annex A; the content types are those of TS 102 980 annex A).
  BAYERN 3 marks artist `Tones And I` and title `Dance Monkey`, "item running"; Bayern 1
  its e-mail address; NDR 2 sends tags that point at a blank. Both Bayern channels send the
  element twice per text: first to withdraw the earlier tags, then with the new ones. The
  length field of the first tag has 6 bits, that of the second 5, so the second reaches 32
  characters; BAYERN 3 and DASDING mark the title second.
- Dlf cuts its texts itself at the 64 characters of a radio text: `"Last christmas" und
  sonst?... - Eine Kulturgeschichte des Weih`.
- **untested**: the other AAC channels, mono or HE-AAC audio, and texts with umlauts
  (the character table in the script is that of IEC 62106-4, table 4). No text repeated
  within 30 s; UECP does not require it (a text is handed to the RDS encoder once, and the
  encoder repeats it on FM), so after tuning in the wait for a text may last until the
  next change (**inferred**).

**HbbTV:** the AIT names the broadcaster's applications with their addresses (Das Erste HD:
a start application in the object carousel, its programme guide, the Mediathek; ProSieben:
one red-button address). They need an HbbTV runtime; **untested** whether any of them works
in a plain browser. The carousels are in the list entries' PIDs and are not small: 550
kbit/s of Das Erste HD's 10.5 Mbit/s, and 650 kbit/s on Bayern 1, whose audio is 145
kbit/s.

**Picture format:** every video stream looked at (13 channels, H.264 and MPEG-2) carries the
active format description ("DTG1" user data), code 8 (the whole coded frame) on twelve and
15 on Lilo.TV. No programme in another format than its broadcast was on air. No closed
captions were in any video stream (ZDF HD and KiKA HD carry bar data in the same kind of
user data).

**Not in the lists:** the PATs of five multiplexes list 28 services that no list entry
names; the SDT marks 27 of them as scrambled (the HD versions of the private channels among
them). No list entry's service is marked scrambled and no PMT has a CA descriptor.

## 9. Delivery over Wi-Fi

**Wired, for comparison** (**measured** from the PC): the box sends in small bursts. Of
60 032 packets of Das Erste HD in 60 s (10.6 Mbit/s), 48 768 followed the one before within
1 ms; the longest pause was 15.3 ms. No packet was lost in any wired run. So every pause of
20 ms or more seen on the TV comes from the Wi-Fi path or the TV.

**On the TV**, which has only Wi-Fi (the box's event log listed it on the 2.4 GHz band at
144 Mbit/s), all **measured**:

| received by | what | RTP packets lost | pauses between datagrams |
|---|---|---|---|
| WebAssembly client | Das Erste HD (about 11 Mbit/s), ten runs of 60 s | 20 of 626 580, all in one run: 7 gaps of 2–5 packets within 4 s | at most 78 ms in the nine runs without loss, nearly all 20–50 ms; at most 249 ms in the other |
| Node relay | more than 70 tunes of several channels, up to 30 minutes long | 5, in 2 gaps of one tune | at most 128–360 ms, depending on the run |
| Node relay | 4 hours in tunes of 10 minutes on seven channels | 0 | 0–9 over 100 ms per tune |
| Node relay | 4 hours of Das Erste HD | 3098 within 20 s, at the moment of the TV's highest load; otherwise 0 | 239 over 100 ms |
| Node relay | 8 hours of Das Erste HD | 96 in the first 6.2 hours, 305 in the 1.7 hours after | 707 over 100 ms |
| Node relay | 2 h 13 min of RTL Television (5.5 Mbit/s) | 0 | 52 of 100 ms or more, the longest 676 ms |
| Node relay | about 2.5 hours of RTL Television, a second run | 0 | 48 of 100 ms or more, the longest 180 ms |
| Node relay | 2 h 13 min of RTL Television, a third run | 0 | 14 of 100 ms or more, the longest 183 ms |
| Node relay | 15 tunes of 1.3 to 3.6 minutes (Das Erste HD, ProSieben) | 27–301 in each, mostly in bursts of 50–290 within 10–20 s | 27–71 of 100 ms or more per tune |

- **A pause is a delay, not a loss.** In the nine loss-free runs the next sequence number
  followed after every pause, and the held packets came in a burst, mostly 30–90 packets
  within 20 ms, at most 108 (about 57 Mbit/s for that moment). A receive path has to take
  that.
- **Conditions change within hours**: the same client on the same channel lost packets in one
  minute and none in nine others. The box had sent the lost ones (its sender report counted
  them), and the client's socket buffer was not full (*inferred* from the backlog it read).
- **A burst of loss can end the playback:** on the TV the stream ended six times after such
  bursts, where timed 35–60 s after them, while the box went on
  sending; in the three cases that were recorded it was the TV's player that closed its
  connection ([samsung-tizen.md](samsung-tizen.md#short-holds)). During part of the 15 tunes
  another device held a stream of another channel; the cause of the lost packets is
  **unknown**.
- Two of the WebAssembly client's runs had continuity-counter errors on 3–5 PIDs at the same
  moment with zero RTP loss and the tuner's quality at 14 throughout, so those errors came
  from upstream of the box's RTP output.
- While the TV switched screens with the app hidden, the packet rate fell to about a quarter
  for 2 s and 34 packets were lost in 10 gaps (a matter of the TV, not of the network).

What follows for a client:

- Buffer at least 300 ms, better 500 ms, on the input side, and cope with short bursts of
  loss (2–5 RTP packets, 14–35 TS packets, several within seconds): find the gap by the
  sequence number, drop the broken PES, start again at the next payload unit start. The box
  offers no retransmission and no TCP transport (section 6). Fritizen's player buffer is 1 s
  by default ([samsung-tizen.md](samsung-tizen.md)).
- Ask for a UDP receive buffer of 1 MiB or more: the TV's default was 180 224 bytes, little
  against a burst of 100 packets. With the sizes tried (512 KiB to 8 MiB granted) the nine
  runs lost nothing, and the larger ones showed no benefit.

## 10. Recording a stream without losing the tables

`ffmpeg -c copy` from RTSP into a `.ts` file regenerates PAT and PMT and drops NIT, SDT, EIT
and TDT, so such a file is useless for testing programme-data code. Fritizen's
`tools/capture.sh` writes the RTP payloads unchanged instead (a small RTSP client in Python
that sends TEARDOWN also when it is killed); `fixtures/README.md` describes the five
recordings made with it.

## 11. Notes for televido-fritz

[televido-fritz](https://github.com/45054/televido-fritz) is a FRITZ!Box TV client in Rust.
Fritizen's channel and programme-data logic is a port of it (`channel_core/`, from upstream
commit `29efd33`). Below is what that project can take over; the points were not checked
against its later code.

1. **Service matching** fails for list entries with a wrong PMT PID; two extra rules cure it
   ([section 1](#faults-in-the-lists-measured)). In the port: `channel_core/src/mux.rs` and
   `channel_core/src/state.rs`.
2. **End of a scan.** Judging completeness by the PAT never completes a multiplex that has a
   service without programme data; the SDT's `EIT_present_following_flag` says which services
   to wait for ([section 7](#7-tables-and-programme-data)).
3. **The fallback for tables-only streams is not needed on this box**
   ([section 7](#7-tables-and-programme-data)).
4. **A full sweep is unavoidable**, because no tables about other multiplexes are broadcast,
   and a scan that ends on "nothing new for 3.5 s" or on complete now/next misses part of the
   schedule ([section 7](#7-tables-and-programme-data)). Fritizen reads each multiplex for a
   fixed 11 s and keeps 36 hours and up to 128 programmes per service instead of 12 hours
   and 8.
5. **Session reuse** would make sweeps and zaps faster, but see [the restart](#the-restart)
   before using it. The tune sequence that follows the SDP's `a=control:stream=1` (SETUP
   without the query, then PLAY with it, [section 2](#2-tuning-by-rtsp)) already is a tune by
   PLAY with a query on an open session; a SETUP on the channel's own URL followed by
   `PLAY …/stream=<n>` keeps the query out of PLAY.
6. **Keep-alive must be OPTIONS with the Session header**, never GET_PARAMETER
   ([section 4](#4-keep-alive-session-end-and-clean-up)).
7. **Clean-up after a crash** is possible, because a session can be torn down from a new
   connection ([section 4](#4-keep-alive-session-end-and-clean-up)).
8. **"No signal" needs its own detection**, because the box answers 200
   ([section 2](#2-tuning-by-rtsp)).
9. **Signal level and quality come for free** from RTCP ([section 6](#6-rtp-rtcp-and-ipv6)).
10. **Never resolve the box name for streaming**; use the IPv4 literal of the list entries
    ([section 6](#6-rtp-rtcp-and-ipv6)).
11. **Kind of a channel**: use `tvhd.m3u`/`tvsd.m3u` rather than the name
    ([section 1](#1-channel-lists)).
12. **Placeholder entries** can be recognised, to hide or mark them: they have no PAT entry
    and no SDT entry ([section 1](#faults-in-the-lists-measured)).
13. **Small hardening in the port:** channel names are cleaned of control characters; a UTF-8
    BOM is handled before the Latin-1 fallback; the programme store uses an ordered map and
    caps unknown services at 2000; TDT/TOT and the SDT's `free_CA_mode` are parsed. The
    per-file list is in `channel_core/README.md`.
14. **Logos:** the rule of `tvapp.rs` for a logo's file name under
    `https://tv.avm.de/tvapp/logos/` (`hd/das_erste_hd.png`, `pro7.png`,
    `radio/bayern_1.png`), counted in December 2026 (`dev/logos/count.js`; the requests carry
    a file name and nothing of the home network):
    - **Coverage:** of 211 names of one cable list (106 TV, 105 radio) the rule with its tables
      of exceptions finds a logo for **203**, two of them by the second candidate (an HD
      channel's logo can lie in the top directory, and that of an HD channel without "HD" in
      its name in `hd/`). Not found: the operator's information channel and four
      radio stations. The directory listing at `https://download.avm.de/tv/logos/` (100 PNG
      files and a `filelist.txt`, an older set) was not needed for any of them.
    - **The files:** PNG, 0.6 to 59 kB (median 7 kB), 107 to 905 px wide, dated 2015 to 2026
      (`Last-Modified`), `cache-control: max-age=2592000`. Several show a broadcaster's
      earlier look. No licence is stated for them.
    - **Drawn for a light ground:** on a dark one about half lose their dark parts (Das Erste,
      DMAX, MTV, NDR, Sport1, …). No versions for a dark ground were found (15 likely names
      asked for, all 404). A handful of files are saved on a white page instead of a clear
      ground (VOX, N24 DOKU, Bibel TV HD, Die Maus, …).
    - **An unknown name is answered with status 404 and a picture**: a 192 × 160 PNG of a
      grey TV set (1394 bytes). An `<img>` reports `load` for it (seen in Chromium), so check
      the status before caching.
    - **Stand-in pictures with status 200:** under `service_11000.png` and
      `service_65534.png` (the box's placeholder entries, 1220 bytes each, the same file)
      and under `hd/ardtestr.png` (591 bytes) lies a 240 × 100 PNG of the same grey TV set.
      Only the file itself tells these from a logo (Fritizen: size and a checksum).
    - **No CORS header:** a web page can show such a logo in an `<img>`, but cannot read it
      (`fetch` with CORS is refused, a canvas with it cannot be read back). An app that is
      not held to the same-origin rule (a Tizen web app with `<access origin="*">`) can.

    What Fritizen does with the files is in [logos.md](logos.md).
15. **Finding the box:** one SSDP search is answered within milliseconds, with the box's
    address in `Location` and its model in `Server` ([section 1](#finding-the-box)).
16. **Teletext, subtitles and more are in the streams as they are**; the list entries name the
    PIDs. For the subtitles, look for header flag C6 instead of relying on the teletext
    descriptor's page; the programme tables, the channel numbers of the NIT and the radio text
    are in [section 8](#teletext-subtitles-and-other-data) too.

## 12. Not known

- Whether a FRITZ!WLAN Repeater DVB-C and older cable boxes answer the SSDP search for
  SAT>IP servers the same way, and what other makers' SAT>IP servers answer (Fritizen takes
  only answers whose `Server` names AVM or FRITZ!).
- What the box answers when all four tuners are in use (needs a fifth device).
- Where the box sends RTP for IPv6 sessions.
- Whether re-tunes by PLAY, or tunes less than 2 s apart, can restart the box, and what caused
  the one restart (section 5).
- Whether series of more than 100 channel changes, or many changes 2 s apart, leave the box
  unaffected (100 changes 4.5 s apart did, section 5).
- Delivery under worse conditions: multiplexes with higher rates, busy evenings, single
  sessions longer than 6.2 hours.
- How long the wait for a video entry point is per channel (it depends on the broadcaster).
- The schedule tables beyond 36 hours, and their timing at other times of day or on the
  multiplexes not recorded; anything on other firmware versions, models or cable networks.
- The pictures of the DVB subtitles of the channels that sent none in their half minute (RTL
  Television, KiKA HD, arte HD); what the teletext services and the per-programme
  announcements look like on the multiplexes not recorded.
- Whose stream it is that the box lists at 112 MHz with only the table PIDs (`stream=1`). It
  was there whenever nothing else streamed from the PC, and it was seen from the TV too, while
  the box's own pages showed nothing running (*inferred*: the box's idle entry).

## Sources

In the Fritizen repository:

| topic | where |
|---|---|
| The RTSP measurements (sections 2 to 7) | the scripts in `spike/rtsp/`; they can repeat every measurement on another box. Some of them do what a client must not do (section 5): read the README there first |
| Codec of every TV channel | `tools/channel-census.sh`; its output here: `spike/results/channel-codecs-tv.m3u.txt` |
| The figures measured on the TV | [measurements.md](measurements.md) |
| How Fritizen's relay talks to the box | [service-interface.md](service-interface.md), sections 5, 7, 8; `service/lib/` |
| Channel logic ported from televido-fritz | `channel_core/README.md` |
| Stream recordings | `tools/capture.sh`, `fixtures/README.md` |
| Teletext, subtitles and the other data in the streams (section 8) | the scripts in `dev/streams/`: `census.py` and `report.py` (the PMT of every list entry), `sample.py` and `record.py` (30 s of a channel), `tsdata.py` (the decoders), `rds.py` (radio text from AAC and MP2 audio), `ttxhtml.py` (a teletext page drawn). The recordings are broadcasts and are not kept in the repository |

### Specifications

| topic | document | text |
|---|---|---|
| Teletext: pages, packets, characters, display | ETSI EN 300 706 V1.2.1, Enhanced Teletext specification | [free](https://www.etsi.org/deliver/etsi_en/300700_300799/300706/01.02.01_60/en_300706v010201p.pdf) |
| Teletext: practice of FLOF, TOP and subpages | ETSI TR 100 287 V1.2.1, Code of practice for enhanced Teletext. TOP itself is an IRT/ARD/ZDF guideline (8 R 5, 2nd edition 1991) of which no public copy was found; the coding of its tables was read from the source of [libzvbi](https://github.com/zapping-vbi/zvbi) (`src/packet.c`) and checked against the recordings (section 8) | [free](https://www.etsi.org/deliver/etsi_tr/100200_100299/100287/01.02.01_60/tr_100287v010201p.pdf) |
| Teletext in the transport stream | ETSI EN 300 472 V1.4.1, Conveying ITU-R System B Teletext in DVB bitstreams; the descriptor is EN 300 468 clause 6.2.43 | [free](https://www.etsi.org/deliver/etsi_en/300400_300499/300472/01.04.01_60/en_300472v010401p.pdf) |
| DVB subtitles | ETSI EN 300 743 V1.6.1, Subtitling systems | [free](https://www.etsi.org/deliver/etsi_en/300700_300799/300743/01.06.01_60/en_300743v010601p.pdf) |
| RDS in the audio: the descriptor | ETSI EN 300 468 V1.20.1, Service Information in DVB systems, clause 6.2.2 | [free](https://www.etsi.org/deliver/etsi_en/300400_300499/300468/01.20.01_60/en_300468v012001p.pdf) |
| RDS in the audio: carriage in MPEG audio frames | ETSI TS 101 154 V2.10.1, Use of Video and Audio Coding in Broadcast and Broadband Applications, annex C (C.2, C.4.5, C.5.1) | [free](https://www.etsi.org/deliver/etsi_ts/101100_101199/101154/02.10.01_60/ts_101154v021001p.pdf) |
| UECP frames and message elements | IEC 62106-10:2021, RDS part 10: Universal Encoder Communication Protocol; before 2021 RDS Forum SPB 490 (versions 5.1 and 6.02 were read) | [paid](https://webstore.iec.ch/en/publication/66426); the [RDS Forum](https://rds.org.uk/pages/uecp.html) no longer publishes it |
| RDS character table | IEC 62106-4:2018, RDS part 4: Registered code tables, table 4 | [paid](https://webstore.iec.ch/en/publication/60312) |
| RadioText Plus | IEC 62106-6:2023, RDS part 6, annex A; an excerpt with the bit layout: EBU Technical Review, July 2006, "RadioText Plus" | [paid](https://webstore.iec.ch/en/publication/85834); [the EBU article is free](https://tech.ebu.ch/docs/techreview/trev_307-radiotext.pdf) |
| RadioText Plus content types | ETSI TS 102 980 V2.1.2, DAB Dynamic Label Plus, annex A (numbers 0 to 63 are those of RT+) | [free](https://www.etsi.org/deliver/etsi_ts/102900_102999/102980/02.01.02_60/ts_102980v020102p.pdf) |
