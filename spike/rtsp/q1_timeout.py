#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Q1: session timeout and keep-alive. One case per run; long runs, so raise
the lock limit:

  BOX_LOCK_MAX=140 tools/box-lock python3 spike/rtsp/q1_timeout.py idle
  BOX_LOCK_MAX=140 tools/box-lock python3 spike/rtsp/q1_timeout.py options
  BOX_LOCK_MAX=140 tools/box-lock python3 spike/rtsp/q1_timeout.py options-nosession

  idle               SETUP/PLAY, then no request at all; watch the RTP until it
                     stops (at most 120 s), then TEARDOWN (expect an error if
                     the session expired)
  options            OPTIONS with Session header every 25 s, 95 s in total
  options-nosession  OPTIONS without Session header (same TCP connection)
                     every 25 s, 95 s in total

The RTP rate is logged per second (full packets, and 12-byte empty ones).
"""
import sys

import rtsplib as R

CHANNEL = "Das Erste HD"


class PerSecond:
    def __init__(self, t0):
        self.t0 = t0
        self.full = {}
        self.empty = {}
        self.last_full = None
        self.last_any = None

    def add(self, data, addr, t):
        sec = int(t - self.t0)
        if len(data) > 12:
            self.full[sec] = self.full.get(sec, 0) + 1
            self.last_full = t
        else:
            self.empty[sec] = self.empty.get(sec, 0) + 1
        self.last_any = t


def main():
    case = sys.argv[1]
    total = {"idle": 120.0}.get(case, 95.0)
    R.init(f"q1_timeout-{case}")
    R.box_state("before")
    ch = R.channel(CHANNEL)
    s = R.Session()
    r = s.setup(ch["url"])
    p = s.play()
    t0 = p.t_sent
    ps = PerSecond(t0)
    handlers = {s.rtp: ps.add, s.rtcp: lambda *a: None}
    next_keepalive = t0 + 25.0
    next_report = t0 + 5.0
    stopped_at = None
    while R.now() - t0 < total:
        R.receive(handlers, 0.5)
        now = R.now()
        if case != "idle" and now >= next_keepalive:
            if case == "options":
                k = s.options(with_session=True)
            else:
                k = s.options(with_session=False)
            R.log(f"keep-alive at +{now - t0:.1f} s -> {k.code}")
            next_keepalive += 25.0
        if now >= next_report:
            a, b = int(next_report - t0) - 5, int(next_report - t0)
            R.log(f"+{a:3d}..{b:3d} s: full RTP/s {[ps.full.get(x, 0) for x in range(a, b)]}, "
                  f"empty/s {[ps.empty.get(x, 0) for x in range(a, b)]}")
            next_report += 5.0
        if case == "idle" and ps.last_any and now - ps.last_any > 3.0:
            stopped_at = ps.last_any - t0
            R.log(f"RTP stopped: last packet at +{stopped_at:.2f} s after PLAY "
                  f"(last full packet +{(ps.last_full or t0) - t0:.2f} s)")
            break
    R.box_state("before TEARDOWN")
    td = s.teardown()
    R.result({"case": case, "session": s.id, "timeout_header": s.timeout,
              "rtp_stopped_s": round(stopped_at, 2) if stopped_at else None,
              "last_full_s": round(ps.last_full - t0, 2) if ps.last_full else None,
              "ran_s": round(R.now() - t0, 1),
              "teardown_status": td.code if td else None,
              "full_last_10s": [ps.full.get(x, 0) for x in range(int(R.now() - t0) - 10,
                                                                  int(R.now() - t0))]},
             "q1_timeout")
    s.close()
    R.pause(0.3)
    R.box_state("after")


if __name__ == "__main__":
    R.run(main)
