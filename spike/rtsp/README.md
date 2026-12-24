# RTSP probes for the FRITZ!Box

Python scripts that measure how a FRITZ!Box Cable behaves as an RTSP server: the exchange it
needs, its timeouts, how fast it tunes, what it does with several sessions, its RTCP, its
table streams and its answers to bad requests. Use them to check another FRITZ!Box model or
firmware; what a FRITZ!Box 6690 Cable answers is in [docs/fritzbox.md](../../docs/fritzbox.md),
sections 2 to 7. Python 3 standard library only.

## Safety

**Several scripts do what a client must not do**
([the rules](../../docs/fritzbox.md#the-rules-a-client-must-keep)): `q3_reuse.py` re-tunes by
PLAY on an open session, `q2_timing.py` changes channel about every 1.5 s, `q4_multi.py` opens
several sessions from one address and streams over IPv6, `q1_baseline.py` and `q7_misc.py`
send `GET_PARAMETER`, `SET_PARAMETER` and `ANNOUNCE`. **Quick re-tunes by PLAY can restart the
box** ([section 5](../../docs/fritzbox.md#5-changing-channels-the-box-restart-and-the-2-second-rule)),
which takes a household's internet and telephone down for about two minutes. Run any script that
tunes only with the household's consent, announced, and not while somebody depends on the
connection.

- Every script that opens an RTSP session runs under `tools/box-lock`: one process at a time
  tunes the box, and the lock ends the command after `BOX_LOCK_MAX` seconds (default 45).
- Every session is torn down on every way out: the scripts call `rtsplib.run()`, which sends
  TEARDOWN for all registered sessions from `finally`, `atexit` and the handler of SIGTERM,
  SIGINT and SIGHUP. `box-lock` sends SIGTERM and, two seconds later, SIGKILL, so the
  clean-up uses short timeouts.
- `check_clean.py` at the end shows that a fresh session works and nothing is left streaming.

## Running

Run from the repository root or from `spike/rtsp/`; the scripts import `rtsplib` from their
own directory. The box's address is taken from the environment variable `FRITZ_BOX` (default
192.168.178.1, the factory address). The scripts read `http://<box>/dvb/m3u/tv.m3u` (kept for
an hour in `/tmp/fritizen-s1-tv.m3u`) and pick channels by name, for example `Das Erste HD`,
`arte HD` (taken to be on the same multiplex), `ZDF HD` and `ProSieben` (on others). On another
cable network change the names in the scripts, and give `q6_si.py` that network's frequencies in
MHz (`freq=` in the list's URLs).

| file | what it does | run with |
|---|---|---|
| `rtsplib.py` | the RTSP client (writes every request and answer with times), UDP port pairs, RTP, TS and table parsing, RTCP decoding, the clean-up | – |
| `q0_describe.py` | OPTIONS and DESCRIBE without a session (no tuning) | `tools/box-lock python3 spike/rtsp/q0_describe.py` |
| `boxstate.py` | a sessionless `DESCRIBE rtsp://<box>/`: which streams the box lists | `python3 spike/rtsp/boxstate.py [interval total]` |
| `q1_baseline.py` | the full exchange and its variants (`sat-ip`, `minimal`, `play-orig`, `play-base`, `no-play`, `no-range`, `no-ua`, `televido`) | `tools/box-lock python3 spike/rtsp/q1_baseline.py [variant …]` |
| `q1_timeout.py` | the session timeout and the keep-alive: `idle`, `options`, `options-nosession` | `BOX_LOCK_MAX=140 tools/box-lock python3 spike/rtsp/q1_timeout.py idle` |
| `q2_timing.py` | time to the first RTP, PAT, PMT and video PES: `cold N`, `samemux N`, `othermux N` | `tools/box-lock python3 spike/rtsp/q2_timing.py samemux 12` |
| `q3_reuse.py` | requests on an open session: `probe [variant …]`, `timing <kind> same/other N`, `trace ["A>B" …]` | `tools/box-lock python3 spike/rtsp/q3_reuse.py probe` |
| `q4_multi.py` | several sessions: `second-same`, `second-other`, `exhaust` (five from one address), `ipv6`, `multiaddr` (one per address of the PC) | `tools/box-lock python3 spike/rtsp/q4_multi.py exhaust` |
| `q5_rtcp.py` | RTCP packets, their intervals, the fields of the SAT>IP status string | `tools/box-lock python3 spike/rtsp/q5_rtcp.py` |
| `q6_si.py` | streams with only the table PIDs, timing of the programme tables per multiplex | `tools/box-lock python3 spike/rtsp/q6_si.py 314 322 442` |
| `q7_misc.py` | `bad` URLs, `tcp` transport, a TCP `close` without TEARDOWN, `rtp` header details, unknown `methods`, `describe` latency | `tools/box-lock python3 spike/rtsp/q7_misc.py bad` |
| `check_clean.py` | the final check: a fresh SETUP, PLAY and TEARDOWN works, RTP stops, nothing is left in the box's list | `tools/box-lock python3 spike/rtsp/check_clean.py` |
| `summarize.py` | timing tables (n, median, min, max, p90) from `logs/*.jsonl`; no network | `python3 spike/rtsp/summarize.py` |

- Each call stays below 45 s except `q1_timeout.py` (up to 125 s; raise `BOX_LOCK_MAX`, at
  most 150). For n of 10 and more, run the timing scripts several times; their results add
  up in `logs/<name>.jsonl`.
- `q4_multi.py ipv6` and `multiaddr` need the PC's network interface and the box's
  link-local address: `LAN_IF=<interface> BOX_LL=<fe80::…>`. Without them they use IPv4 only.

## Logs

The scripts write `logs/<script>-<date>-<time>.log`: every request and answer verbatim
(`C<n> >>>` sent on TCP connection n, `C<n> <<< [round trip]` received), the seconds since
the start in front of each line, and the measurements; and `logs/*.jsonl`, one JSON record
per measurement. No media payload is stored.

`logs/` is git-ignored and no log is kept in the repository: a log holds the addresses of
the PC and the box (with `q4_multi.py` the network's public IPv6 prefix too). Do not commit
one.
