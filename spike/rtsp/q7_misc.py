#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Q7: everything else.

  bad        SETUP with broken or unusual URLs and requests; for every SETUP
             that succeeds: PLAY, 1 s of RTP, TEARDOWN
  tcp        SETUP with Transport RTP/AVP/TCP;unicast;interleaved=0-1
  close      SETUP/PLAY, close the TCP connection without TEARDOWN: does the
             RTP continue? Then TEARDOWN with the Session from a new
             connection; also PLAY/OPTIONS from a second connection
  rtp        3 s of one HD and one SD channel: RTP header fields in detail
             (PT, marker, timestamps, SSRC, first sequence number vs. session
             id, sizes, TS packets per RTP packet, empty packets)
  methods    unknown methods (SET_PARAMETER, ANNOUNCE) on throwaway connections
  describe   DESCRIBE round trip without a session, normal vs. TCP_QUICKACK

Run: tools/box-lock python3 spike/rtsp/q7_misc.py bad
     tools/box-lock python3 spike/rtsp/q7_misc.py tcp close rtp methods describe
"""
import sys

import rtsplib as R

A = "Das Erste HD"


def try_setup(label, url, transport=None, play=True, watch=1.0):
    s = R.Session()
    try:
        r = s.setup(url, transport=transport)
    except R.RtspError as e:
        R.log(f"BAD {label}: SETUP -> {e}")
        R.result({"case": label, "setup": str(e)}, "q7_misc")
        s.close()
        return
    rec = {"case": label, "url": url, "setup": r.code, "reason": r.reason,
           "transport": r.header("Transport")}
    if r.code == 200 and play:
        p = s.play()
        st = R.RtpStats(t_ref=p.t_sent)
        R.receive({s.rtp: st.add, s.rtcp: lambda *a: None}, watch)
        sm = st.summary()
        d = s.describe(s.stream_url(), with_session=True)
        streams = R.parse_sdp_streams(d.body)
        rec.update(play=p.code, packets=sm["packets"], sizes=sm["sizes"], pids=sm["pids"],
                   tsid=sm["tsid"], sdp_tuner=streams[0]["tuner"] if streams else None,
                   sdp_pids=streams[0]["pids"] if streams else None)
        s.teardown()
    elif r.code == 200:
        s.teardown()
    R.log(f"BAD {label}: {rec}")
    R.result(rec, "q7_misc")
    s.close()
    R.pause(0.4)


def bad():
    ch = R.channel(A)
    q = ch["q"]
    base = R.base_url()
    pids = ",".join(map(str, ch["pids"]))
    cases = [
        ("freq-999", base + "?" + R.make_query(dict(q, freq="999"), pids)),
        ("freq-114-not-in-lists", base + "?" + R.make_query(dict(q, freq="114"), pids)),
        ("freq-346-not-in-lists", base + "?" + R.make_query(dict(q, freq="346"), pids)),
        ("only-freq-pids", base + f"?freq={q['freq']}&pids={pids}"),
        ("no-avm", base + "?" + "&".join(f"{k}={v}" for k, v in q.items() if k != "avm")),
        ("msys-dvbs2", base + "?" + R.make_query(dict(q, msys="dvbs2"), pids)),
        ("mtype-64qam", base + "?" + R.make_query(dict(q, mtype="64qam"), pids)),
        ("sr-6875", base + "?" + R.make_query(dict(q, sr="6875"), pids)),
        ("pid-9000", base + "?" + R.make_query(q, "0,9000")),
        ("pids-abc", base + "?" + R.make_query(q, "abc")),
        ("no-pids", base + "?" + R.make_query(q, None)),
        ("garbage-query", base + "?foo=bar"),
        ("no-query", base),
        ("path-x", R.base_url() + "x?" + ch["query"]),
        ("stream-9999", base + "stream=9999?" + ch["query"]),
    ]
    for label, url in cases:
        try_setup(label, url)
    # requests on a valid session with wrong details
    s = R.Session()
    s.setup(ch["url"])
    good = s.id
    for label, method, url, sess in [
        ("play-wrong-stream", "PLAY", R.base_url() + "stream=9999", good),
        ("play-no-session", "PLAY", s.stream_url(), None),
        ("play-wrong-session", "PLAY", s.stream_url(), "99999"),
        ("teardown-wrong-session", "TEARDOWN", s.stream_url(), "99999"),
    ]:
        r = s.conn.request(method, url, [("Range", "npt=0.000-")] if method == "PLAY" else [], sess)
        R.result({"case": label, "status": r.code, "reason": r.reason}, "q7_misc")
        R.log(f"BAD {label}: {r.code} {r.reason}")
        R.pause(0.3)
    s.teardown()
    s.close()


def tcp():
    ch = R.channel(A)
    for label, tr in [("tcp-interleaved", "RTP/AVP/TCP;unicast;interleaved=0-1"),
                      ("tcp-no-interleaved", "RTP/AVP/TCP;unicast")]:
        try_setup(label, ch["url"], transport=tr)


def close():
    ch = R.channel(A)
    s = R.Session()
    s.setup(ch["url"])
    p = s.play()
    st = R.RtpStats(t_ref=p.t_sent, psi=False)
    R.receive({s.rtp: st.add, s.rtcp: lambda *a: None}, 1.0)
    before = st.count
    R.log("closing the TCP connection without TEARDOWN")
    s.conn.close()
    t_close = R.now()
    st2 = R.RtpStats(t_ref=t_close, psi=False)
    R.receive({s.rtp: st2.add, s.rtcp: lambda *a: None}, 4.0)
    R.log(f"after TCP close: {st2.count} RTP packets in 4 s, last at +{st2.ms(st2.last_t)} ms")
    c2 = R.Connection()
    s.conn = c2
    o = s.options(with_session=True)
    pl = s.play()
    st3 = R.RtpStats(t_ref=pl.t_sent, psi=False)
    R.receive({s.rtp: st3.add, s.rtcp: lambda *a: None}, 1.0)
    td = s.teardown()
    st4 = R.RtpStats(t_ref=td.t_sent if td else R.now(), psi=False)
    R.receive({s.rtp: st4.add}, 1.0)
    rec = {"case": "close", "rtp_before": before, "rtp_4s_after_tcp_close": st2.count,
           "last_after_close_ms": st2.ms(st2.last_t),
           "options_new_conn": o.code, "play_new_conn": pl.code, "rtp_after_play_new_conn": st3.count,
           "teardown_new_conn": td.code if td else None, "rtp_after_teardown": st4.count}
    R.log(f"CLOSE {rec}")
    R.result(rec, "q7_misc")
    s.close()


def rtp():
    for name in ["Das Erste HD", "ProSieben"]:
        ch = R.channel(name)
        s = R.Session()
        s.setup(ch["url"])
        p = s.play()
        st = R.RtpStats(t_ref=p.t_sent)
        tss, markers, first = set(), 0, []

        def h(data, addr, t):
            nonlocal markers
            st.add(data, addr, t)
            x = R.parse_rtp(data)
            if x:
                tss.add(x["ts"])
                markers += x["marker"]
                if len(first) < 3:
                    first.append(data[:16].hex())

        R.receive({s.rtp: h, s.rtcp: lambda *a: None}, 3.0)
        sm = st.summary()
        rec = {"case": "rtp", "channel": name, "session": s.id, "seq_first": st.seq_first,
               "distinct_rtp_timestamps": sorted(tss)[:5], "n_distinct_ts": len(tss),
               "markers": markers, "first_bytes": first, **{k: sm[k] for k in (
                   "packets", "mbit_s", "pt", "sizes", "ts_per_rtp", "flags", "seq_gaps",
                   "seq_lost", "ssrcs", "sources", "sync_errors")}}
        R.log(f"RTP {name}: {rec}")
        R.result(rec, "q7_misc")
        s.teardown()
        s.close()
        R.pause(0.5)


def methods():
    for m in ["SET_PARAMETER", "ANNOUNCE", "GET_PARAMETER"]:
        c = R.Connection()
        try:
            r = c.request(m, R.base_url(), timeout=2.0)
            res = f"{r.code} {r.reason}"
        except R.RtspError as e:
            res = str(e)
        # is the connection still usable afterwards?
        try:
            r2 = c.request("OPTIONS", R.base_url(), timeout=2.0)
            after = f"{r2.code}"
        except R.RtspError as e:
            after = str(e)
        c.close()
        R.log(f"METHOD {m}: {res}; OPTIONS on the same connection afterwards: {after}")
        R.result({"case": "method", "method": m, "result": res, "options_after": after}, "q7_misc")
        R.pause(0.4)


def describe():
    """DESCRIBE latency without a session (no tuning): normal vs. TCP_QUICKACK
    set before every read (tests a Nagle / delayed-ACK interaction)."""
    import socket
    ch = R.channel(A)
    res = {"normal": [], "quickack": []}
    c = R.Connection()
    orig = c._recv

    def recv_quickack(deadline):
        c.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_QUICKACK, 1)
        return orig(deadline)

    # with a 0.3 s pause before each DESCRIBE, and back to back (after an
    # OPTIONS answered just before, as in OPTIONS -> DESCRIBE of ffmpeg/televido)
    res.update({"normal_b2b": [], "quickack_b2b": []})
    for mode in ("normal", "quickack", "normal", "quickack"):
        c._recv = recv_quickack if mode == "quickack" else orig
        for _ in range(3):
            r = c.request("DESCRIBE", ch["url"], [("Accept", "application/sdp")], quiet=True)
            res[mode].append(round(r.rtt_ms, 1))
            R.pause(0.3)
        for _ in range(3):
            c.request("OPTIONS", R.base_url(), quiet=True)
            r = c.request("DESCRIBE", ch["url"], [("Accept", "application/sdp")], quiet=True)
            res[mode + "_b2b"].append(round(r.rtt_ms, 1))
            R.pause(0.3)
    # OPTIONS for comparison (no body)
    opt = []
    for _ in range(3):
        r = c.request("OPTIONS", R.base_url(), quiet=True)
        opt.append(round(r.rtt_ms, 1))
        R.pause(0.3)
    c.close()
    R.log(f"DESCRIBE round trip ms: normal {res['normal']}, with TCP_QUICKACK {res['quickack']}; "
          f"right after an OPTIONS answer: normal {res['normal_b2b']}, TCP_QUICKACK {res['quickack_b2b']}; "
          f"OPTIONS {opt}")
    R.result({"case": "describe-latency", **res, "options": opt}, "q7_misc")


def main():
    R.init("q7_misc")
    R.box_state("before")
    for case in sys.argv[1:]:
        R.log(f"===== {case} =====")
        {"bad": bad, "tcp": tcp, "close": close, "rtp": rtp, "methods": methods,
         "describe": describe}[case]()
        R.cleanup()
        R.pause(0.5)
    R.box_state("after")


if __name__ == "__main__":
    R.run(main)
