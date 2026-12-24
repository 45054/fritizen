#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Final check that nothing of ours is left streaming: box state, a fresh
SETUP/PLAY (must answer 200 and deliver RTP at once), TEARDOWN (RTP must stop
within a few ms), box state again.

Run: tools/box-lock python3 spike/rtsp/check_clean.py
"""
import rtsplib as R


def main():
    R.init("check_clean")
    before = R.box_state("before")
    ch = R.channel("Das Erste HD")
    s = R.Session()
    r = s.setup(ch["url"])
    p = s.play()
    st = R.RtpStats(t_ref=p.t_sent, psi=False)
    R.receive({s.rtp: st.add, s.rtcp: lambda *a: None}, 1.0)
    td = s.teardown()
    after_td = R.RtpStats(t_ref=td.t_sent, psi=False)
    R.receive({s.rtp: after_td.add}, 1.0)
    s.close()
    R.pause(0.3)
    after = R.box_state("after")
    ok = (r.code == 200 and p.code == 200 and st.count > 100 and td.code == 200
          and (after_td.last_t is None or after_td.last_t - td.t_sent < 0.05)
          and all(x.get("freq") == "112" for x in after or []))
    R.log(f"CHECK {'OK' if ok else 'NOT OK'}: SETUP {r.code}, PLAY {p.code}, first RTP "
          f"+{st.ms(st.first_t)} ms, {st.count} packets in 1 s, TEARDOWN {td.code}, "
          f"{after_td.count} packets after TEARDOWN (last +{after_td.ms(after_td.last_t)} ms), "
          f"streams listed before {len(before or [])}, after {len(after or [])} "
          f"({[x.get('freq') for x in after or []]})")
    R.result({"ok": ok, "first_rtp_ms": st.ms(st.first_t), "after_teardown": after_td.count,
              "streams_after": [x.get("freq") for x in after or []]}, "check_clean")


if __name__ == "__main__":
    R.run(main)
