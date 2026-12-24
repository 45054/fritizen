#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Q5: RTCP from the box on client_port+1. For a few channels: receive RTCP
for some seconds, decode every packet (SR, SDES, APP), log the first ones in
full (hex + decoded), the intervals, and the SAT>IP APP text
`ver=…;src=…;tuner=<fe>,<level>,<lock>,<quality>,…;pids=…`.

Also compares the SR packet/octet counts with the RTP actually received.

Run: tools/box-lock python3 spike/rtsp/q5_rtcp.py
"""
import statistics

import rtsplib as R

CASES = [("Das Erste HD", 10.0), ("ZDF HD", 5.0), ("ProSieben", 5.0), ("rbb Brandenburg HD", 5.0)]


def run(name, seconds):
    ch = R.channel(name)
    s = R.Session()
    s.setup(ch["url"])
    p = s.play()
    st = R.RtpStats(t_ref=p.t_sent, psi=False)
    rc = R.RtcpLog(p.t_sent, keep=200)
    R.receive({s.rtp: st.add, s.rtcp: rc.add}, seconds)
    times = [t for t, _, _ in rc.packets]
    gaps = [round((b - a) * 1000) for a, b in zip(times, times[1:])]
    R.log(f"== {name} ({ch['freq']}): {rc.count} RTCP packets in {seconds} s, first at "
          f"+{(times[0] - p.t_sent) * 1000:.0f} ms, gaps ms {gaps[:20]}" if times else
          f"== {name}: no RTCP")
    apps = []
    for i, (t, data, addr) in enumerate(rc.packets):
        parts = R.decode_rtcp(data)
        if i < 3:
            R.log(f"  RTCP #{i} from {addr[:2]} at +{(t - p.t_sent) * 1000:.0f} ms, {len(data)} bytes: "
                  f"{data.hex()}")
            for d in parts:
                R.log(f"     {d}")
        for d in parts:
            if d.get("type") == "APP" and d.get("text"):
                apps.append((round(t - p.t_sent, 2), d["text"]))
            if d.get("type") == "SR":
                last_sr = d
    fields = []
    for t, text in apps:
        tuner = [x for x in text.split(";") if x.startswith("tuner=")]
        if tuner:
            f = tuner[0][6:].split(",")
            fields.append((t, f[1], f[2], f[3], f[4]))
    R.log(f"  APP tuner fields (t s, level, lock, quality, freq): {fields[:12]}")
    sr = [d for _, data, _ in rc.packets for d in R.decode_rtcp(data) if d.get("type") == "SR"]
    if sr:
        R.log(f"  last SR: packets={sr[-1]['packets']} octets={sr[-1]['octets']} rtp_ts={sr[-1]['rtp_ts']} "
              f"ntp={sr[-1]['ntp']:.3f}; RTP received so far: {st.count} packets, "
              f"{st.bytes - 12 * st.count} payload bytes; SSRC RTP {list(st.ssrcs)} vs SR {sr[-1]['ssrc']}")
    R.result({"channel": name, "freq": ch["freq"], "rtcp_packets": rc.count, "seconds": seconds,
              "gap_ms_median": statistics.median(gaps) if gaps else None,
              "gap_ms_min": min(gaps) if gaps else None, "gap_ms_max": max(gaps) if gaps else None,
              "app_texts": [a[1] for a in apps[:3]], "tuner_fields": fields,
              "sr_last": sr[-1] if sr else None, "rtp_packets": st.count,
              "rtp_payload_bytes": st.bytes - 12 * st.count,
              "rtp_ssrc": [f"{k:08x}" for k in st.ssrcs]}, "q5_rtcp")
    s.teardown()
    s.close()


def main():
    R.init("q5_rtcp")
    R.box_state("before")
    for name, secs in CASES:
        run(name, secs)
        R.pause(0.5)
    R.box_state("after")


if __name__ == "__main__":
    R.run(main)
