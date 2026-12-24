#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Q3: switching channels on an existing session, without TEARDOWN.

probe mode: for each variant, start Das Erste HD (314), wait 1 s, send the
switch request, watch the RTP for 2.5 s and tear down. The TS packets are
classified by PID: does the old channel stop, does the new one start, does
the PAT's transport_stream_id change (other multiplex)?

  A = Das Erste HD (freq 314), B = arte HD (same mux 314), C = ZDF HD (freq 322)

  play-stream-B   PLAY  /stream=<id>?<full query of B>
  play-stream-C   PLAY  /stream=<id>?<full query of C>
  play-root-B     PLAY  /?<full query of B>                 (no stream=)
  play-root-C     PLAY  /?<full query of C>
  play-pids-B     PLAY  /stream=<id>?pids=<SI + pids of B>   (only pids)
  play-freq-C     PLAY  /stream=<id>?freq=322&pids=<...>     (only freq + pids)
  setup-stream-B  SETUP /stream=<id>?<full query of B> with Session
  setup-stream-C  SETUP /stream=<id>?<full query of C> with Session
  setup-root-C    SETUP /?<full query of C> with Session
  addpids-B       PLAY  /stream=<id>?addpids=<B>&delpids=<A>
  pids-all        PLAY  /stream=<id>?pids=all
  pids-none       PLAY  /stream=<id>?pids=none

timing mode: chain of N switches with one variant kind on one session,
alternating A<->B (same mux) or over several muxes, n results each:
  tools/box-lock python3 spike/rtsp/q3_reuse.py timing play-stream same 12
  tools/box-lock python3 spike/rtsp/q3_reuse.py timing play-stream other 12

Run probes: tools/box-lock python3 spike/rtsp/q3_reuse.py probe [variant ...]
Trace:      tools/box-lock python3 spike/rtsp/q3_reuse.py trace   (per-packet log around 3 cross-mux switches)
"""
import sys

import rtsplib as R

WATCH = 2.5
OTHER_MUX = ["Das Erste HD", "ZDF HD", "3sat HD", "ProSieben", "ONE HD", "RTL Television",
             "rbb Brandenburg HD"]
SAME_MUX = ["Das Erste HD", "arte HD", "MDR Sachsen HD", "SWR BW HD", "hr-fernsehen HD"]


def ms(a, b):
    return None if a is None or b is None else round((a - b) * 1000, 1)


def pids_of(ch):
    return ",".join(map(str, ch["pids"]))


def start(ch):
    s = R.Session()
    r = s.setup(ch["url"])
    if r.code != 200:
        raise R.RtspError(f"SETUP {r.code}")
    p = s.play()
    st = R.RtpStats(t_ref=p.t_sent)
    R.receive({s.rtp: st.add, s.rtcp: lambda *a: None}, 1.0)
    return s, st


def switch_request(s, variant, A, B):
    """Sends the switch request; returns the response."""
    kind = variant.rsplit("-", 1)[0] if variant[-2:] in ("-B", "-C") else variant
    if kind == "play-stream":
        return s.play(s.stream_url(B["query"]))
    if kind == "play-root":
        return s.play(R.base_url() + "?" + B["query"])
    if kind == "play-pids":
        return s.play(s.stream_url("pids=" + pids_of(B)))
    if kind == "play-freq":
        return s.play(s.stream_url(f"freq={B['freq']}&pids=" + pids_of(B)))
    if kind == "setup-stream":
        return s.setup(s.stream_url(B["query"]))
    if kind == "setup-root":
        return s.setup(R.base_url() + "?" + B["query"])
    if kind == "addpids":
        add = [p for p in B["pids"] if p not in A["pids"]]
        dele = [p for p in A["pids"] if p not in B["pids"]]
        return s.play(s.stream_url("addpids=" + ",".join(map(str, add)) +
                                   "&delpids=" + ",".join(map(str, dele))))
    if kind == "pids-all":
        return s.play(s.stream_url("pids=all"))
    if kind == "pids-none":
        return s.play(s.stream_url("pids=none"))
    raise ValueError(variant)


def analyse(old, new, r, A, B, t_switch):
    """old: RtpStats before the switch, new: after (t_ref = switch sent)."""
    old_own, new_own = set(A["own_pids"]), set(B["own_pids"])
    old_only, new_only = old_own - new_own, new_own - old_own
    first_new = min((new.pid_first[p] for p in new_only if p in new.pid_first), default=None)
    last_old = max((new.pid_last[p] for p in old_only if p in new.pid_last), default=None)
    vids = sorted(new.video_pids & new_only)
    vpusi = min((new.pusi_first[v] for v in vids if v in new.pusi_first), default=None)
    tsid_change = None
    # the TSID of the multiplex playing before the switch: the last PAT seen
    old_tsid = old.pat_history[-1][1] if old.pat_history else (old.pat["tsid"] if old.pat else None)
    for t, tsid in new.pat_history:
        if tsid != old_tsid:
            tsid_change = (ms(t, t_switch), tsid)
            break
    others = sorted(p for p in new.pid_count if p not in old_own | new_own | set(R.SI_PIDS))
    # PIDs of B that no service of A's multiplex uses (per the box's TV and radio
    # lists): their packets can only come from B's multiplex
    clean = new_only - mux_pids(A["freq"]) if A["freq"] != B["freq"] else new_only
    first_clean = min((new.pid_first[p] for p in clean if p in new.pid_first), default=None)
    rec = {
        "status": r.code, "rtt": round(r.rtt_ms, 1),
        "packets_after": new.count,
        "mbit_s_after": new.summary()["mbit_s"],
        "first_new_pid_ms": ms(first_new, t_switch),
        "first_clean_new_pid_ms": ms(first_clean, t_switch),
        "ambiguous_pids": sorted(new_only - clean),
        "last_old_pid_ms": ms(last_old, t_switch),
        "first_rtp_after_ms": ms(new.first_t, t_switch),
        "last_rtp_ms": ms(new.last_t, t_switch),
        "video_pusi_ms": ms(vpusi, t_switch),
        "new_pids_seen": sorted(p for p in new_only if p in new.pid_count),
        "old_pids_still": sorted(p for p in old_only if p in new.pid_count),
        "other_pids": others[:40], "n_other_pids": len(others),
        "old_tsid": old_tsid, "tsid_change": tsid_change, "tsid_fixed": True,
        "pat_history": [(ms(t, t_switch), x) for t, x in new.pat_history],
        "ssrc_before": f"{list(old.ssrcs)[-1]:08x}" if old.ssrcs else None,
        "ssrc_after": [f"{k:08x}" for k in new.ssrcs],
        "seq_before_last": old.seq_last, "seq_after_first": new.seq_first,
        "seq_gaps_after": new.seq_gaps, "seq_jumps_after": new.seq_jumps[:3],
    }
    return rec


def probe(variant):
    A = R.channel("Das Erste HD")
    B = R.channel("ZDF HD" if variant.endswith("-C") else "arte HD")
    s, old = start(A)
    new = R.RtpStats()
    t_switch = R.now()
    new.t_ref = t_switch
    r = switch_request(s, variant, A, B)
    # requests are sent right after t_switch; use the real send time
    t_switch = r.t_sent
    new.t_ref = t_switch
    R.receive({s.rtp: new.add, s.rtcp: lambda *a: None}, WATCH)
    rec = analyse(old, new, r, A, B, t_switch)
    rec.update(variant=variant, A=A["name"], B=B["name"], session=s.id, stream_id=s.stream_id)
    if variant.startswith("pids-"):
        rec["pids_after"] = {str(k): v for k, v in sorted(new.pid_count.items())[:60]}
        rec["n_pids_after"] = len(new.pid_count)
    R.log(f"RESULT {variant}: status {r.code}, new PIDs first +{rec['first_new_pid_ms']} ms, "
          f"old PIDs last +{rec['last_old_pid_ms']} ms, TSID change {rec['tsid_change']}, "
          f"{rec['packets_after']} packets / {rec['mbit_s_after']} Mbit/s after, "
          f"new {rec['new_pids_seen']}, old still {rec['old_pids_still']}, "
          f"others {rec['n_other_pids']}, SSRC {rec['ssrc_before']}->{rec['ssrc_after']}, "
          f"seq {rec['seq_before_last']}->{rec['seq_after_first']}")
    R.result(rec, "q3_probe")
    s.describe(s.stream_url(), with_session=True)
    s.teardown()
    s.close()


def timing(kind, which, steps):
    names = SAME_MUX if which == "same" else OTHER_MUX
    chans = [R.channel(n) for n in names]
    A = chans[0]
    s, old = start(A)
    for i in range(1, steps + 1):
        B = chans[i % len(chans)]
        new = R.RtpStats()
        r = switch_request(s, kind, A, B)
        new.t_ref = r.t_sent
        own = set(B["own_pids"]) - set(A["own_pids"])

        def seen():
            v = new.video_pids & own
            return bool(v) and any(p in new.pusi_first for p in v) and \
                (which == "same" or len(new.pat_history) > 0)

        R.receive({s.rtp: new.add, s.rtcp: lambda *a: None}, 3.0, until=seen)
        R.receive({s.rtp: new.add, s.rtcp: lambda *a: None}, 0.3)
        rec = analyse(old, new, r, A, B, r.t_sent)
        rec.update(mode=f"{kind}-{which}", A=A["name"], B=B["name"], from_freq=A["freq"],
                   to_freq=B["freq"], session=s.id)
        R.log(f"SWITCH {A['name']} -> {B['name']}: {r.code}, new PIDs +{rec['first_new_pid_ms']} ms, "
              f"clean new PIDs +{rec['first_clean_new_pid_ms']} ms (ambiguous {rec['ambiguous_pids']}), "
              f"video PUSI +{rec['video_pusi_ms']} ms, old last +{rec['last_old_pid_ms']} ms, "
              f"TSID {rec['tsid_change']}, seq {rec['seq_before_last']}->{rec['seq_after_first']}")
        R.result(rec, "q3_timing")
        if r.code != 200:
            break
        # hold the new channel for a while, like zapping
        R.receive({s.rtp: new.add, s.rtcp: lambda *a: None}, 0.9)
        A, old = B, new
    s.teardown()
    s.close()


def mux_pids(freq):
    """All PIDs the box's lists name for a multiplex (TV and radio)."""
    out = set()
    for c in R.channels() + radio_channels():
        if c["freq"] == freq:
            out |= set(c["own_pids"])
    return out


_RADIO = None


def radio_channels():
    global _RADIO
    if _RADIO is None:
        _RADIO = _radio_channels()
    return _RADIO


def _radio_channels():
    import urllib.request
    try:
        with urllib.request.urlopen(f"http://{R.BOX}/dvb/m3u/radio.m3u", timeout=10) as r:
            text = r.read().decode("utf-8", "replace")
    except OSError:
        return []
    out = []
    for line in text.splitlines():
        if line.startswith("rtsp://"):
            q = dict(p.split("=", 1) for p in line.split("?", 1)[1].split("&") if "=" in p)
            pids = [int(p) for p in q.get("pids", "").split(",") if p.isdigit()]
            out.append({"freq": q.get("freq"), "own_pids": [p for p in pids if p not in R.SI_PIDS]})
    return out


def trace(pairs):
    """Per-packet trace around PLAY-based switches between multiplexes."""
    for a_name, b_name in pairs:
        A, B = R.channel(a_name), R.channel(b_name)
        a_mux, b_mux = mux_pids(A["freq"]), mux_pids(B["freq"])
        s, old = start(A)
        new = R.RtpStats()
        new.trace = []
        ambiguous = set(B["own_pids"]) & a_mux
        detail = []   # (t, pid, cc, pusi, PES stream_id) for B's PIDs that exist on A's mux too

        def handler(data, addr, t):
            new.add(data, addr, t)
            h = R.parse_rtp(data)
            if not h or not ambiguous:
                return
            for pid, pusi, cc, afc, body in R.ts_packets(data[h["start"]:h["end"]]):
                if pid in ambiguous and len(detail) < 60:
                    sid = body[3] if pusi and len(body) > 3 and body[:3] == b"\0\0\1" else None
                    detail.append((t, pid, cc, pusi, sid))

        r = s.play(s.stream_url(B["query"]))
        new.t_ref = r.t_sent
        R.receive({s.rtp: handler, s.rtcp: lambda *a: None}, 0.6)
        if detail:
            st_types = {}
            for m in new.pmts.values():
                for typ, pid in m["streams"]:
                    st_types[pid] = typ
            R.log(f"  PMT stream types on the new mux: { {p: hex(t) for p, t in st_types.items() if p in ambiguous} }")
            for t, pid, cc, pusi, sid in detail[:40]:
                R.log(f"  detail +{ms(t, r.t_sent):7.1f} ms pid {pid} cc {cc:2d} pusi {int(pusi)}"
                      + (f" PES stream_id 0x{sid:02x}" if sid is not None else ""))
        R.log(f"TRACE {a_name} ({A['freq']}) -> {b_name} ({B['freq']}), PLAY sent at 0 ms; "
              f"last packet before: seq {old.seq_last}; PAT changes {[(ms(t, r.t_sent), x) for t, x in new.pat_history]}")
        R.log(f"  B's PIDs that also exist on A's mux (per m3u): "
              f"{sorted(set(B['own_pids']) & a_mux)}")
        prev_ts = None
        for i, (t, seq, ts, ssrc, pids) in enumerate(new.trace[:80]):
            tag = []
            for p in pids:
                if p in R.SI_PIDS:
                    tag.append(f"{p}")
                elif p in B["own_pids"] and p in a_mux:
                    tag.append(f"{p}(B,also-A-mux)")
                elif p in B["own_pids"]:
                    tag.append(f"{p}(B)")
                elif p in A["own_pids"] or p in a_mux:
                    tag.append(f"{p}(A)")
                else:
                    tag.append(f"{p}(?)")
            dts = None if prev_ts is None else (ts - prev_ts) & 0xFFFFFFFF
            prev_ts = ts
            R.log(f"  +{ms(t, r.t_sent):7.1f} ms seq {seq} ts {ts} (d {dts}) ssrc {ssrc:08x} "
                  f"pids {' '.join(tag)}")
        # RTP timestamp clock: rate over the whole trace
        if len(new.trace) > 10:
            (t0, _, ts0, _, _), (t1, _, ts1, _, _) = new.trace[0], new.trace[-1]
            R.log(f"  RTP timestamp rate over trace: {((ts1 - ts0) & 0xFFFFFFFF) / (t1 - t0):.0f} Hz")
        rec = analyse(old, new, r, A, B, r.t_sent)
        rec.update(mode="trace", A=a_name, B=b_name)
        R.result(rec, "q3_trace")
        s.teardown()
        s.close()
        R.pause(0.6)


PROBES = ["play-stream-B", "play-stream-C", "play-root-B", "play-root-C", "play-pids-B",
          "play-freq-C", "setup-stream-B", "setup-stream-C", "setup-root-C", "addpids-B",
          "pids-all", "pids-none"]


def main():
    mode = sys.argv[1]
    R.init(f"q3_reuse-{mode}")
    R.box_state("before")
    if mode == "probe":
        for v in sys.argv[2:] or PROBES:
            R.log(f"===== probe {v} =====")
            try:
                probe(v)
            except R.RtspError as e:
                R.log(f"probe {v}: {e}")
            R.cleanup()
            R.pause(0.6)
    elif mode == "timing":
        timing(sys.argv[2], sys.argv[3], int(sys.argv[4]))
    elif mode == "trace":
        pairs = [("ONE HD", "RTL Television"), ("Das Erste HD", "ZDF HD"),
                 ("3sat HD", "ProSieben")]
        if len(sys.argv) > 2:
            pairs = [tuple(x.split(">")) for x in sys.argv[2:]]
        trace(pairs)
    R.pause(0.3)
    R.box_state("after")


if __name__ == "__main__":
    R.run(main)
