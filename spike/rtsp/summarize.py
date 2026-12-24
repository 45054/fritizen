#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Prints the timing tables (as in docs/fritzbox.md) from the JSONL results that
the scripts write to spike/rtsp/logs/ (n, median, min, max, p90). No network access.

Run: python3 spike/rtsp/summarize.py
"""
import json
import os
import statistics

HERE = os.path.dirname(os.path.abspath(__file__))
LOGS = os.path.join(HERE, "logs")


def load(name):
    path = os.path.join(LOGS, name + ".jsonl")
    if not os.path.exists(path):
        return []
    return [json.loads(l) for l in open(path) if l.strip()]


def stat(values):
    v = sorted(x for x in values if x is not None)
    if not v:
        return "n=0"
    p90 = v[max(0, int(round(0.9 * len(v))) - 1)]
    return (f"n={len(v):2d}  median {statistics.median(v):6.1f}  min {min(v):6.1f}  "
            f"max {max(v):6.1f}  p90 {p90:6.1f}")


def table(title, rows, fields):
    print(f"\n### {title}")
    print("| measure (ms) | n | median | min | max | p90 |")
    print("|---|---|---|---|---|---|")
    for label, key in fields:
        v = sorted(r[key] for r in rows if r.get(key) is not None)
        if not v:
            print(f"| {label} | 0 | | | | |")
            continue
        p90 = v[max(0, int(round(0.9 * len(v))) - 1)]
        print(f"| {label} | {len(v)} | {statistics.median(v):.1f} | {min(v):.1f} | {max(v):.1f} | {p90:.1f} |")


def main():
    q2 = load("q2_timing")
    fields = [("SETUP round trip", "setup_rtt"), ("PLAY round trip", "play_rtt"),
              ("TEARDOWN sent -> first RTP of new session", "first_rtp_from_teardown"),
              ("SETUP sent -> first RTP", "first_rtp_from_setup"),
              ("PLAY sent -> first RTP", "first_rtp_from_play"),
              ("PLAY sent -> first packet of a channel PID", "first_own_pid_from_play"),
              ("PLAY sent -> first PAT", "pat_from_play"),
              ("PLAY sent -> first PMT", "pmt_from_play"),
              ("PLAY sent -> first PUSI on video PID", "video_pusi_from_play"),
              ("TEARDOWN sent -> first PUSI on video PID", "video_pusi_from_teardown")]
    for mode, title in [("cold", "Q2 (a) cold tune (>= 5 s idle, other mux than before)"),
                        ("samemux", "Q2 (b) classic re-tune, same multiplex"),
                        ("othermux", "Q2 (c) classic re-tune, other multiplex")]:
        rows = [r for r in q2 if r.get("mode") == mode and r.get("setup_status") == 200]
        table(title, rows, fields)
    q3 = load("q3_timing")
    f3 = [("PLAY round trip", "rtt"), ("PLAY sent -> first packet of a new PID", "first_new_pid_ms"),
          ("PLAY sent -> first packet of a new PID unused on the old mux", "first_clean_new_pid_ms"),
          ("PLAY sent -> last packet of an old PID", "last_old_pid_ms"),
          ("PLAY sent -> first PUSI on new video PID", "video_pusi_ms")]
    for mode, title in [("play-stream-same", "Q3 session reuse (PLAY /stream=<id>?<query>), same multiplex"),
                        ("play-stream-other", "Q3 session reuse (PLAY /stream=<id>?<query>), other multiplex")]:
        rows = [r for r in q3 if r.get("mode") == mode and r.get("status") == 200]
        if "other" in mode:
            # the first cross-mux run (records without first_clean_new_pid_ms)
            # predates the fix that follows the new PAT's PMTs; it is left out
            dropped = [r for r in rows if "first_clean_new_pid_ms" not in r]
            rows = [r for r in rows if "first_clean_new_pid_ms" in r]
            print(f"\n(left out {len(dropped)} records of the first cross-mux run, see summarize.py)")
        for r in rows:
            # earlier runs compared with the first PAT of the previous window; only
            # records with tsid_fixed use the last one
            r["tsid_ms"] = r["tsid_change"][0] if r.get("tsid_change") and r.get("tsid_fixed") else None
        table(title, rows, f3 + ([("PLAY sent -> first PAT with the new TSID", "tsid_ms")]
                                 if "other" in mode else []))
        gaps = sum(1 for r in rows if r.get("seq_after_first") is not None and r.get("seq_before_last") is not None
                   and (r["seq_after_first"] - r["seq_before_last"]) & 0xFFFF != 1)
        ssrc = sum(1 for r in rows if r.get("ssrc_after") and r.get("ssrc_before") not in r["ssrc_after"])
        print(f"\n{title}: switches with a sequence gap at the switch: {gaps}/{len(rows)}; "
              f"with a new SSRC: {ssrc}/{len(rows)}")
    q2s = [r for r in q2 if r.get("ssrc")]
    print(f"\nQ2 classic tunes: {len(q2s)} sessions, distinct SSRCs {len({r['ssrc'][0] for r in q2s})}; "
          f"first seq == session id in {sum(1 for r in q2s if str(r.get('seq0')) == str(r.get('session')))}"
          f"/{len(q2s)}")
    for r in load("q1_timeout"):
        print(f"\nQ1 timeout {r['case']}: {r}")
    for r in load("q5_rtcp"):
        print(f"\nQ5 {r['channel']}: {r['rtcp_packets']} RTCP in {r['seconds']} s, gaps median "
              f"{r['gap_ms_median']} min {r['gap_ms_min']} max {r['gap_ms_max']}; app {r['app_texts'][:1]}")
    for r in load("q6_si"):
        print(f"\nQ6 mux {r['freq']}: setup {r.get('setup_status')} play {r.get('play_status')} "
              f"{r.get('kbit_s_ts')} kbit/s; PAT services {len(r.get('services_pat', []))}; p/f sec0 all "
              f"{r.get('pf_sec0_all_pat_services_ms')} ms, sec0+1 all {r.get('pf_sec0and1_all_pat_services_ms')} ms, "
              f"missing {r.get('pf_missing_sec0or1')}; tables {r.get('tables')}; 4F services "
              f"{r.get('eit_other_services')} on {r.get('eit_other_ts')} TS; schedule {r.get('schedule_tables')}")


if __name__ == "__main__":
    main()
