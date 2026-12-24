#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Q1: baseline exchange and its variants.

Each variant opens one session on one channel for 2-3 s and tears it down.

  sat-ip     OPTIONS, DESCRIBE, SETUP(channel URL), DESCRIBE(stream, Session),
             PLAY(stream=<id>), 3 s, OPTIONS(Session), GET_PARAMETER(Session),
             DESCRIBE(base), TEARDOWN, 1.5 s to see RTP stop, DESCRIBE(base)
  minimal    SETUP(channel URL), PLAY(stream=<id>), TEARDOWN
  play-orig  PLAY on the original channel URL instead of stream=<id>
  play-base  PLAY on rtsp://box:554/
  no-play    SETUP only, wait 2 s: does RTP flow without PLAY?
  no-range   PLAY without Range header
  no-ua      no User-Agent header at all
  televido   exactly the televido-fritz sequence (control URL resolved from
             Content-Base + a=control, PLAY on Content-Base, fallback stream=<id>)

Run: tools/box-lock python3 spike/rtsp/q1_baseline.py [variant ...]
"""
import sys
import urllib.parse

import rtsplib as R

CHANNEL = "Das Erste HD"


def stream_for(s, seconds, t_ref, until=None):
    st = R.RtpStats(t_ref=t_ref)
    rc = R.RtcpLog(t_ref)
    R.receive({s.rtp: st.add, s.rtcp: rc.add}, seconds, until=until)
    return st, rc


def after_teardown(s, t_td, seconds=1.5):
    st = R.RtpStats(t_ref=t_td, psi=False)
    R.receive({s.rtp: st.add}, seconds)
    last = st.ms(st.last_t)
    R.log(f"after TEARDOWN: {st.count} RTP packets in {seconds} s, last one at +{last} ms")
    return {"packets_after_teardown": st.count, "last_ms": last}


def report(name, s, st, extra=None):
    summ = st.summary()
    R.log(f"[{name}] RTP: {summ}")
    rec = {"variant": name, "session": s.id, "timeout": s.timeout, "stream_id": s.stream_id,
           "rtp": summ}
    rec.update(extra or {})
    R.result(rec, "q1_baseline")


def v_sat_ip(ch):
    s = R.Session()
    s.options()
    s.describe(ch["url"])
    t_setup = R.now()
    r = s.setup(ch["url"])
    if r.code != 200:
        R.log(f"SETUP failed {r.code}")
        return
    s.describe(s.stream_url(), with_session=True)
    t_play = R.now()
    p = s.play()
    st, rc = stream_for(s, 3.0, t_play)
    s.options(with_session=True)
    # GET_PARAMETER gets no answer and leaves the connection unusable (first
    # run), so it goes over a throwaway connection.
    c2 = R.Connection()
    try:
        c2.request("GET_PARAMETER", s.stream_url(), session=s.id, timeout=2.0)
    except R.RtspError as e:
        R.log(f"GET_PARAMETER on C{c2.id}: {e}")
    c2.close()
    st2, _ = stream_for(s, 1.0, t_play)
    R.log(f"RTP after GET_PARAMETER (incl. backlog): {st2.count} packets read in 1 s, last at +{st2.ms(st2.last_t)} ms")
    s.describe(R.base_url())
    td = s.teardown()
    t_td = td.t_sent if td else R.now()
    extra = after_teardown(s, t_td)
    R.pause(0.3)
    s.describe(R.base_url())
    extra.update(first_from_setup_ms=round((st.first_t - t_setup) * 1000, 1) if st.first_t else None,
                 rtcp_packets=rc.count, play_status=p.code)
    report("sat-ip", s, st, extra)
    s.close()


def simple(name, ch, play_url=None, range_=True, user_agent=R.USER_AGENT, do_play=True):
    s = R.Session(user_agent=user_agent)
    t_setup = R.now()
    r = s.setup(ch["url"])
    if r.code != 200:
        R.log(f"SETUP failed {r.code}")
        s.close()
        return
    code = None
    if do_play:
        p = s.play(play_url(s) if play_url else None, range_=range_)
        code = p.code
        t_ref = p.t_sent
    else:
        t_ref = t_setup
    st, rc = stream_for(s, 2.0, t_ref)
    td = s.teardown()
    extra = after_teardown(s, td.t_sent if td else R.now(), 1.0)
    extra.update(play_status=code, teardown_status=td.code if td else None,
                 first_from_setup_ms=round((st.first_t - t_setup) * 1000, 1) if st.first_t else None)
    report(name, s, st, extra)
    s.close()


def v_televido(ch):
    """Replicates televido-fritz src/fritzbox/epg/rtsp.rs Stream::start."""
    s = R.Session(user_agent="Televido")
    url = ch["url"]
    s.request("OPTIONS", url, with_session=False)
    d = s.describe(url)
    base = d.header("Content-Base") or d.header("Content-Location") or url
    control = None
    in_media = False
    session_level = None
    for line in d.body.splitlines():
        line = line.strip()
        if line.startswith("m="):
            in_media = True
        elif line.startswith("a=control:"):
            c = line[len("a=control:"):].strip()
            if in_media:
                control = c
                break
            session_level = session_level or c
    control = control or session_level
    if control in (None, "", "*"):
        control_url = base
    elif control.startswith("rtsp://"):
        control_url = control
    else:
        control_url = urllib.parse.urljoin(base, control)
    R.log(f"televido: base={base} control={control!r} -> SETUP on {control_url}")
    r = s.setup(control_url)
    if r.code != 200:
        R.log(f"televido: SETUP failed {r.code}")
        s.close()
        return
    p = s.play(base)
    if p.code >= 400 and s.stream_id:
        p = s.play(s.stream_url())
    st, rc = stream_for(s, 2.0, p.t_sent)
    s.describe(R.base_url())
    td = s.teardown(url=base)
    extra = after_teardown(s, td.t_sent if td else R.now(), 1.0)
    extra.update(play_status=p.code, setup_url=control_url, teardown_status=td.code if td else None)
    report("televido", s, st, extra)
    s.close()
    R.pause(0.3)
    c = R.Connection()
    c.request("DESCRIBE", R.base_url(), [("Accept", "application/sdp")])
    c.close()


VARIANTS = {
    "sat-ip": v_sat_ip,
    "minimal": lambda ch: simple("minimal", ch),
    "play-orig": lambda ch: simple("play-orig", ch, play_url=lambda s: ch["url"]),
    "play-base": lambda ch: simple("play-base", ch, play_url=lambda s: R.base_url()),
    "no-play": lambda ch: simple("no-play", ch, do_play=False),
    "no-range": lambda ch: simple("no-range", ch, range_=False),
    "no-ua": lambda ch: simple("no-ua", ch, user_agent=None),
    "televido": v_televido,
}


def main():
    names = sys.argv[1:] or ["sat-ip", "minimal", "play-orig", "play-base", "no-play",
                             "no-range", "no-ua"]
    R.init("q1_baseline")
    ch = R.channel(CHANNEL)
    for n in names:
        R.log(f"===== variant {n} =====")
        VARIANTS[n](ch)
        R.cleanup()
        R.pause(0.8)


if __name__ == "__main__":
    R.run(main)
