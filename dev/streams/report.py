#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# What every list entry's PMT announces, from the recordings of census.py: video, audio tracks,
# teletext and its subtitle pages, DVB subtitles, AIT (HbbTV), carousels, RDS, SCTE-35.
# usage: report.py <out dir of census.py> [--json out.json]
import collections, glob, json, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from tsdata import packets, SectionAsm, descs, lang, dvb_text, TTX_TYPES, ANC
from census import entries


def read_mux(path):
    data = open(path, "rb").read()
    sec = collections.defaultdict(SectionAsm)
    pat = {}; pmts = {}; sdt = {}
    pmt_pids = set()
    for i, pid, pusi, scr, payload, pcr in packets(data):
        if True:
            for s in sec[pid].push(pusi, payload):
                tid = s[0]
                if pid == 0 and tid == 0:
                    for k in range(8, len(s) - 4, 4):
                        prog = (s[k] << 8) | s[k + 1]
                        if prog:
                            pat[prog] = ((s[k + 2] & 0x1F) << 8) | s[k + 3]
                elif tid == 2 and pid not in (0, 17):
                    prog = (s[3] << 8) | s[4]
                    pil = ((s[10] & 0x0F) << 8) | s[11]
                    pm = {"pid": pid, "pcr": ((s[8] & 0x1F) << 8) | s[9], "descs": descs(s[12:12 + pil]), "streams": []}
                    k = 12 + pil
                    while k + 5 <= len(s) - 4:
                        el = ((s[k + 3] & 0x0F) << 8) | s[k + 4]
                        pm["streams"].append((s[k], ((s[k + 1] & 0x1F) << 8) | s[k + 2], descs(s[k + 5:k + 5 + el])))
                        k += 5 + el
                    pmts[prog] = pm
                elif pid == 17 and tid == 0x42:
                    k = 11
                    while k + 5 <= len(s) - 4:
                        svc = (s[k] << 8) | s[k + 1]; dl = ((s[k + 3] & 0x0F) << 8) | s[k + 4]
                        e = sdt.setdefault(svc, {"free_ca": (s[k + 3] >> 4) & 1, "eit_pf": (s[k + 2] >> 0) & 1, "eit_sched": (s[k + 2] >> 1) & 1})
                        for tg, d in descs(s[k + 5:k + 5 + dl]):
                            if tg == 0x48 and len(d) > 3:
                                pl = d[1]; e["type"] = d[0]; e["name"] = dvb_text(d[3 + pl:3 + pl + d[2 + pl]])
                        k += 5 + dl
    return pat, pmts, sdt


def facts(pm):
    f = {"video": None, "audio": [], "ttx": None, "ttx_sub": [], "dvbsub": [], "ait": False, "vbi": None, "carousel": 0,
         "rds": False, "ca": False, "other": [], "ttx_pid": None, "sub_pids": [], "scte": False, "ait_pid": None}
    for tg, d in pm["descs"]:
        if tg == 0x09:
            f["ca"] = True
        if tg == 0x05 and d[:4] == b"CUEI":
            f["scte"] = True
    for stype, pid, dd in pm["streams"]:
        tags = {t: d for t, d in dd}
        if 0x09 in tags:
            f["ca"] = True
        if stype in (1, 2):
            f["video"] = "MPEG-2"
        elif stype == 0x1B:
            f["video"] = "H.264"
        elif stype == 0x24:
            f["video"] = "HEVC"
        elif stype in (3, 4, 0x0F, 0x11) or (stype == 6 and (0x6A in tags or 0x7A in tags)):
            codec = {3: "MP2", 4: "MP2", 0x0F: "AAC", 0x11: "AAC-LATM"}.get(stype, "AC-3" if 0x6A in tags else "E-AC-3")
            lg = lang(tags[0x0A]) if 0x0A in tags else ""
            at = tags[0x0A][3] if 0x0A in tags and len(tags[0x0A]) > 3 else 0
            ed = ""
            if 0x7F in tags and tags[0x7F][0] == 0x06:
                cls = (tags[0x7F][1] >> 2) & 0x1F
                ed = ["", "AD", "clean", "spoken subtitles"][cls] if cls < 4 else str(cls)
            elif at == 3:
                ed = "AD"
            elif at == 2:
                ed = "hearing impaired"
            f["audio"].append("%s%s%s" % (codec, " " + lg if lg else "", " (" + ed + ")" if ed else ""))
            if 0x6B in tags and tags[0x6B][0] & 0x40:
                f["rds"] = True
        elif stype == 6 and (0x56 in tags or 0x46 in tags):
            d = tags.get(0x56) or tags.get(0x46)
            f["ttx_pid"] = pid
            f["ttx"] = "yes"
            for k in range(0, len(d) - 4, 5):
                typ = d[k + 3] >> 3
                mag = d[k + 3] & 7
                pg = "%d%02x" % (mag or 8, d[k + 4])
                if typ in (2, 5):
                    f["ttx_sub"].append("%s%s %s" % (pg, " HoH" if typ == 5 else "", lang(d[k:])))
                elif typ == 1:
                    f["ttx"] = "initial " + pg
            if 0x45 in tags:
                f["vbi"] = "in the teletext PID"
        elif stype == 6 and 0x59 in tags:
            d = tags[0x59]
            f["sub_pids"].append(pid)
            for k in range(0, len(d) - 7, 8):
                st = d[k + 3]
                f["dvbsub"].append("%s%s%s" % (lang(d[k:]), " HoH" if 0x20 <= st <= 0x24 else "", {0x10: "", 0x11: " 4:3", 0x12: " 16:9", 0x13: " 2.21", 0x14: " HD", 0x20: "", 0x21: " 4:3", 0x22: " 16:9", 0x23: " 2.21", 0x24: " HD"}.get(st, " type 0x%02x" % st)))
        elif stype == 6 and 0x45 in tags:
            f["vbi"] = "own PID"
        elif stype == 5 and 0x6F in tags:
            f["ait"] = True; f["ait_pid"] = pid
        elif stype in (0x0B, 0x0C, 0x0D):
            if stype == 0x0B:
                f["carousel"] += 1
        elif stype == 0x86:
            f["scte"] = True
        else:
            f["other"].append("type 0x%02x%s" % (stype, "".join(" d%02x" % t for t in tags)))
    return f


if __name__ == "__main__":
    lists = cap = sys.argv[1]
    es = entries(lists)
    mux = {}
    for p in sorted(glob.glob(os.path.join(cap, "pmt-*.ts"))):
        freq = int(re.search(r"pmt-(\d+)-", p).group(1))
        pat, pmts, sdt = read_mux(p)
        m = mux.setdefault(freq, {"pat": {}, "pmts": {}, "sdt": {}})
        m["pat"].update(pat); m["pmts"].update(pmts); m["sdt"].update(sdt)
    rows = []
    for e in es:
        m = mux.get(e["freq"])
        if not m:
            rows.append((e, None, None)); continue
        pmt_pid = e["pids"][5] if len(e["pids"]) > 5 else None
        prog = [p for p, pm in m["pmts"].items() if pm["pid"] == pmt_pid]
        # the lists have wrong PMT PIDs for some radio entries: fall back to the SDT name
        byname = [p for p, s in m["sdt"].items() if s.get("name") == e["name"] and p in m["pmts"]]
        if byname and (not prog or prog[0] != byname[0]):
            prog = byname
        if not prog:
            rows.append((e, None, m)); continue
        rows.append((e, facts(m["pmts"][prog[0]]), m, prog[0]))
    out = []
    for r in rows:
        e = r[0]; f = r[1]
        if f is None:
            print("%-5s %3d %-28s  (no PMT read)" % (e["list"], e["freq"], e["name"]))
            out.append({"list": e["list"], "freq": e["freq"], "name": e["name"], "pmt": False})
            continue
        s = r[2]["sdt"].get(r[3], {})
        print("%-5s %3d %-28s %-6s | ttx %-12s sub-pages %-22s | dvbsub %-34s | ait %-1s car %d | vbi %-10s| rds %-1s | ca %s%s | %s%s" % (
            e["list"], e["freq"], e["name"][:28], f["video"] or "-", f["ttx"] or "-", ",".join(f["ttx_sub"]) or "-", ",".join(f["dvbsub"]) or "-",
            "y" if f["ait"] else "-", f["carousel"], f["vbi"] or "-", "y" if f["rds"] else "-", "y" if f["ca"] else "-", " free_CA" if s.get("free_ca") else "",
            "; ".join(f["audio"]), (" | other: " + ",".join(f["other"])) if f["other"] else ""))
        o = dict(f); o.update({"list": e["list"], "freq": e["freq"], "name": e["name"], "pmt": True, "service": r[3], "pmt_pid": r[2]["pmts"][r[3]]["pid"], "free_ca": s.get("free_ca")})
        out.append(o)
    # programmes in the PAT that no list entry names
    for freq, m in sorted(mux.items()):
        named = {o.get("service") for o in out if o.get("freq") == freq}
        extra = [p for p in m["pat"] if p not in named]
        if extra:
            print("%d MHz: in the PAT, not matched to a list entry: %s" % (freq, ", ".join("%d %r" % (p, m["sdt"].get(p, {}).get("name")) for p in extra)))
    if "--json" in sys.argv:
        json.dump(out, open(sys.argv[sys.argv.index("--json") + 1], "w"), indent=1)
    # summary
    for l in ("tvhd", "tvsd", "radio"):
        x = [o for o in out if o["list"] == l and o.get("pmt")]
        n = len([o for o in out if o["list"] == l])
        c = lambda fn: sum(1 for o in x if fn(o))
        print("\n%s: %d entries, %d with a PMT read" % (l, n, len(x)))
        print("   teletext %d, of them with a subtitle page in the descriptor %d; DVB subtitles %d; either kind of subtitles announced %d" % (
            c(lambda o: o["ttx"]), c(lambda o: o["ttx_sub"]), c(lambda o: o["dvbsub"]), c(lambda o: o["ttx_sub"] or o["dvbsub"])))
        print("   AIT (HbbTV) %d, object carousel %d, VBI data %d, RDS in audio %d, CA descriptor %d, SCTE-35 %d, audio description track %d, more than one audio track %d" % (
            c(lambda o: o["ait"]), c(lambda o: o["carousel"]), c(lambda o: o["vbi"]), c(lambda o: o["rds"]), c(lambda o: o["ca"]), c(lambda o: o["scte"]),
            c(lambda o: any("(AD)" in a for a in o["audio"])), c(lambda o: len(o["audio"]) > 1)))
