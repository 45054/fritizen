#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Q2: time to first RTP packet for the classic tune (new session each time).

Modes
  cold      no session of ours for >= 5 s before SETUP, and the target mux is
            different from the one tuned last (rotates over several muxes)
  samemux   chain on one multiplex: TEARDOWN channel A, immediately SETUP/PLAY
            channel B (same freq), hold ~1.5 s, TEARDOWN, SETUP A, ...
  othermux  chain over different multiplexes, each step changes freq

Measured per tune (ms): SETUP and PLAY round trips; first RTP packet counted
from SETUP sent, from PLAY sent and (re-tunes) from TEARDOWN sent; first PAT,
first PMT and first payload_unit_start on the video PID (from the PMT), all
from PLAY sent. Results are appended to logs/q2_timing.jsonl.

Run (repeat until n >= 10 per mode; each call stays below 45 s):
  tools/box-lock python3 spike/rtsp/q2_timing.py samemux 12
  tools/box-lock python3 spike/rtsp/q2_timing.py othermux 12
  tools/box-lock python3 spike/rtsp/q2_timing.py cold 4
"""
import os
import sys

import rtsplib as R

SAME_MUX = ["Das Erste HD", "arte HD", "MDR Sachsen HD", "SWR BW HD", "hr-fernsehen HD"]
OTHER_MUX = ["Das Erste HD", "ZDF HD", "3sat HD", "ProSieben", "ONE HD", "RTL Television",
             "rbb Brandenburg HD"]
HOLD = 1.5        # seconds a tuned channel is kept before the next step
MAX_WAIT = 3.0    # give up waiting for the video PUSI after this


def ms(a, b):
    return None if a is None or b is None else round((a - b) * 1000, 1)


def tune(ch, t_teardown=None):
    s = R.Session()
    r = s.setup(ch["url"])
    if r.code != 200:
        R.log(f"SETUP {ch['name']} -> {r.code}")
        return s, {"channel": ch["name"], "setup_status": r.code}
    p = s.play()
    st = R.RtpStats(t_ref=p.t_sent)
    own = set(ch["own_pids"])

    def video_seen():
        v = st.video_pids & own
        return bool(v) and any(pid in st.pusi_first for pid in v)

    R.receive({s.rtp: st.add, s.rtcp: lambda *a: None}, MAX_WAIT, until=video_seen)
    vids = sorted(st.video_pids & own)
    vpusi = min((st.pusi_first[v] for v in vids if v in st.pusi_first), default=None)
    first_own = min((st.pid_first[x] for x in own if x in st.pid_first), default=None)
    pmt_t = min((m["t"] for m in st.pmts.values()), default=None)
    h = r.header("Transport") or ""
    rec = {
        "channel": ch["name"], "freq": ch["freq"], "session": s.id, "stream_id": s.stream_id,
        "setup_status": r.code, "play_status": p.code,
        "setup_rtt": round(r.rtt_ms, 1), "play_rtt": round(p.rtt_ms, 1),
        "first_rtp_from_setup": ms(st.first_t, r.t_sent),
        "first_rtp_from_play": ms(st.first_t, p.t_sent),
        "first_rtp_from_teardown": ms(st.first_t, t_teardown),
        "first_own_pid_from_play": ms(first_own, p.t_sent),
        "pat_from_play": ms(st.pat["t"] if st.pat else None, p.t_sent),
        "pmt_from_play": ms(pmt_t, p.t_sent),
        "video_pusi_from_play": ms(vpusi, p.t_sent),
        "video_pusi_from_teardown": ms(vpusi, t_teardown),
        "video_pids": vids, "ssrc": [f"{k:08x}" for k in st.ssrcs], "seq0": st.seq_first,
        "server_port": h.split("server_port=")[1].split(";")[0] if "server_port=" in h else None,
        "packets": st.count, "tsid": st.pat["tsid"] if st.pat else None,
    }
    R.log(f"TUNE {ch['name']} ({ch['freq']}): first RTP +{rec['first_rtp_from_play']} ms after PLAY, "
          f"video PUSI +{rec['video_pusi_from_play']} ms, PMT +{rec['pmt_from_play']} ms, TSID {rec['tsid']}")
    return s, rec


def hold(s, seconds):
    R.receive({s.rtp: lambda *a: None, s.rtcp: lambda *a: None}, seconds)


def chain(mode, names, steps):
    chans = [R.channel(n) for n in names]
    s, rec = tune(chans[0])
    rec.update(mode=mode + "-first")
    R.result(rec, "q2_timing")
    i = 0
    for _ in range(steps):
        hold(s, HOLD)
        i += 1
        nxt = chans[i % len(chans)]
        prev = chans[(i - 1) % len(chans)]
        td = s.teardown()
        s.close()
        s, rec = tune(nxt, t_teardown=td.t_sent if td else None)
        rec.update(mode=mode, from_channel=prev["name"], from_freq=prev["freq"],
                   teardown_rtt=round(td.rtt_ms, 1) if td else None)
        R.result(rec, "q2_timing")
    hold(s, 0.5)
    s.teardown()
    s.close()


def cold(runs):
    chans = [R.channel(n) for n in OTHER_MUX]
    # continue the rotation across invocations so each cold tune goes to a mux
    # other than the previous one
    state = os.path.join(R.LOG_DIR, "q2_cold_index")
    try:
        k = int(open(state).read())
    except (OSError, ValueError):
        k = 0
    for _ in range(runs):
        R.log("idle 5 s (no session of ours)")
        R.pause(5.0)
        ch = chans[k % len(chans)]
        k += 1
        s, rec = tune(ch)
        rec.update(mode="cold", idle_s=5.0)
        R.result(rec, "q2_timing")
        hold(s, 0.3)
        s.teardown()
        s.close()
        open(state, "w").write(str(k))


def main():
    mode = sys.argv[1]
    n = int(sys.argv[2]) if len(sys.argv) > 2 else 10
    R.init(f"q2_timing-{mode}")
    R.box_state("before")
    if mode == "samemux":
        chain(mode, SAME_MUX, n)
    elif mode == "othermux":
        chain(mode, OTHER_MUX, n)
    elif mode == "cold":
        cold(n)
    else:
        raise SystemExit(f"unknown mode {mode}")
    R.pause(0.3)
    R.box_state("after")


if __name__ == "__main__":
    R.run(main)
