#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Q6: SI-only streams (pids=0,16,17,18,20) as needed for an EPG sweep.

Per multiplex: SETUP/PLAY the scan URL (the first channel's query with
pids=0,16,17,18,20), collect PAT, SDT and EIT sections for WATCH seconds
(CRC checked) and report:
  - status codes, first packet, bitrate of the SI-only stream
  - per table_id: number of sections; 0x4F (other TS) services; 0x50-0x6F
  - time until every service in the PAT (and every SDT service with
    EIT_present_following_flag) had a 0x4E section, section 0 and 1
  - repetition interval of 0x4E sections

Run (2-3 multiplexes per call, ~12 s each):
  tools/box-lock python3 spike/rtsp/q6_si.py 314 322 442
  tools/box-lock python3 spike/rtsp/q6_si.py 426 306 522
"""
import statistics
import sys

import rtsplib as R

WATCH = 11.0


def scan(freq):
    chans = [c for c in R.channels() if c["freq"] == freq]
    first = chans[0]
    url = R.base_url() + "?" + R.make_query(first["q"], R.SI_PIDS)
    s = R.Session()
    r = s.setup(url)
    if r.code != 200:
        R.log(f"mux {freq}: SETUP {r.code}")
        R.result({"freq": freq, "setup_status": r.code}, "q6_si")
        s.close()
        return
    p = s.play()
    t0 = p.t_sent
    st = R.RtpStats(t_ref=t0, psi=False)
    asm = R.SectionAssembler([0, 17, 18])
    pat = None
    sdt = {}
    tables = {}            # table_id -> sections seen (incl. repeats)
    pf_first = {}          # (sid, section) -> first time for 0x4E
    pf_times = {}          # (sid, section) -> [times]
    other_services = set() # 0x4F (onid, tsid, sid)
    sched = {}             # table_id -> set of sids
    first_t = {}

    def on_packet(data, addr, t):
        nonlocal pat
        st.add(data, addr, t)
        h = R.parse_rtp(data)
        if not h:
            return
        for pid, pusi, cc, afc, body in R.ts_packets(data[h["start"]:h["end"]]):
            for sec in asm.push(pid, pusi, cc, body):
                tid = sec[0]
                tables[tid] = tables.get(tid, 0) + 1
                first_t.setdefault(tid, t)
                if tid == 0 and pat is None:
                    pat = R.parse_pat(sec)
                    pat["t"] = t
                elif tid == 0x42:
                    d = R.parse_sdt(sec)
                    if d:
                        sdt.update(d["services"])
                elif 0x4E <= tid <= 0x6F:
                    e = R.parse_eit_header(sec)
                    if not e:
                        continue
                    if tid == 0x4E:
                        key = (e["sid"], e["section"])
                        pf_first.setdefault(key, t)
                        pf_times.setdefault(key, []).append(t)
                    elif tid == 0x4F:
                        other_services.add((e["onid"], e["tsid"], e["sid"]))
                    else:
                        sched.setdefault(tid, set()).add(e["sid"])

    R.receive({s.rtp: on_packet, s.rtcp: lambda *a: None}, WATCH)
    summ = st.summary()
    s.teardown()
    s.close()

    def ms(t):
        return None if t is None else round((t - t0) * 1000)

    services = sorted(n for n in (pat["programs"] if pat else {}) if n)
    pf_services = sorted(sid for sid, v in sdt.items() if v["eit_pf"])

    def complete(sids, sections=(0,)):
        times = []
        for sid in sids:
            for sec in sections:
                if (sid, sec) not in pf_first:
                    return None, [x for x in sids if (x, sec) not in pf_first]
                times.append(pf_first[(sid, sec)])
        return (ms(max(times)) if times else None), []

    all_pat_any, missing_pat = complete(services, (0,))
    all_pat_both, missing_both = complete(services, (0, 1))
    all_sdt_both, missing_sdt = complete(pf_services, (0, 1))
    reps = []
    for key, ts in pf_times.items():
        reps += [round((b - a) * 1000) for a, b in zip(ts, ts[1:])]
    rec = {
        "freq": freq, "url_query": url.split("?", 1)[1], "setup_status": r.code,
        "play_status": p.code, "first_rtp_ms": summ["first_ms"], "watch_s": WATCH,
        "packets": summ["packets"], "mbit_s": summ["mbit_s"], "kbit_s_ts": round(summ["ts_mbit_s"] * 1000, 1)
        if summ["ts_mbit_s"] else None, "pids": summ["pids"],
        "pat_ms": ms(pat["t"]) if pat else None, "tsid": pat["tsid"] if pat else None,
        "services_pat": services, "services_sdt": sorted(sdt),
        "services_sdt_with_pf_flag": pf_services,
        "service_names": {str(k): v["name"] for k, v in sdt.items()},
        "tables": {f"0x{k:02x}": v for k, v in sorted(tables.items())},
        "first_ms_per_table": {f"0x{k:02x}": ms(v) for k, v in sorted(first_t.items())},
        "pf_sec0_all_pat_services_ms": all_pat_any, "pf_missing_sec0": missing_pat,
        "pf_sec0and1_all_pat_services_ms": all_pat_both, "pf_missing_sec0or1": missing_both,
        "pf_sec0and1_all_sdt_pf_services_ms": all_sdt_both, "pf_missing_sdt": missing_sdt,
        "pf_repeat_ms_median": statistics.median(reps) if reps else None,
        "pf_repeat_ms_min": min(reps) if reps else None,
        "pf_repeat_ms_max": max(reps) if reps else None,
        "eit_other_services": len(other_services),
        "eit_other_ts": len({(a, b) for a, b, _ in other_services}),
        "schedule_tables": {f"0x{k:02x}": len(v) for k, v in sorted(sched.items())},
        "crc_errors": asm.crc_errors, "seq_lost": summ["seq_lost"],
    }
    R.log(f"MUX {freq}: SETUP {r.code} PLAY {p.code}; {summ['packets']} packets, "
          f"{rec['kbit_s_ts']} kbit/s TS; PAT +{rec['pat_ms']} ms (TSID {rec['tsid']}); "
          f"{len(services)} services in PAT, {len(pf_services)} with p/f flag in SDT; "
          f"p/f sec0 for all PAT services +{all_pat_any} ms (missing {missing_pat}); "
          f"sec0+1 +{all_pat_both} ms (missing {missing_both}); SDT-flagged +{all_sdt_both} ms; "
          f"repeat median {rec['pf_repeat_ms_median']} ms; tables {rec['tables']}; "
          f"0x4F services {len(other_services)} on {rec['eit_other_ts']} TS; "
          f"schedule {rec['schedule_tables']}; CRC errors {asm.crc_errors}")
    R.result(rec, "q6_si")


def main():
    R.init("q6_si")
    R.box_state("before")
    for freq in sys.argv[1:] or ["314", "322", "442"]:
        scan(freq)
        R.pause(0.5)
    R.box_state("after")


if __name__ == "__main__":
    R.run(main)
