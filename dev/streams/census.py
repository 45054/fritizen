#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# The PMT of every entry of the box's channel lists: one tune per multiplex (several where a
# multiplex has more than 16 PMT PIDs), PAT + SDT + the PMT PIDs only, 4 s each, at least 6 s
# between two tunes, each under tools/box-lock. About 25 tunes in 4 minutes on the test network.
# It tunes the real box: docs/development.md section 6.
# usage: census.py <box address> <out dir> [frequency ...]     then: report.py <out dir>
# The lists (tvhd, tvsd, radio) are fetched into <out dir> first.
import collections, os, re, subprocess, sys, time

GAP = 6.0
SECS = 4
CHUNK = 16


def entries(lists):
    out = []
    for l in ("tvhd", "tvsd", "radio"):
        name = None
        for line in open(os.path.join(lists, l + ".m3u"), encoding="utf-8", errors="replace").read().replace("\r", "").split("\n"):
            if line.startswith("#EXTINF"):
                name = line.split(",", 1)[1]
            elif line.startswith("rtsp:"):
                freq = int(re.search(r"freq=(\d+)", line).group(1))
                pids = [int(x) for x in re.search(r"pids=([\d,]+)", line).group(1).split(",")]
                out.append({"list": l, "name": name, "freq": freq, "pids": pids, "url": line})
    return out


HERE = os.path.dirname(os.path.abspath(__file__))
BOX_LOCK = os.path.join(HERE, "..", "..", "tools", "box-lock")


def fetch_lists(box, out):
    import urllib.request
    os.makedirs(out, exist_ok=True)
    for l in ("tvhd", "tvsd", "radio"):
        with urllib.request.urlopen("http://%s/dvb/m3u/%s.m3u" % (box, l), timeout=15) as r:
            open(os.path.join(out, l + ".m3u"), "wb").write(r.read())


if __name__ == "__main__":
    box, out = sys.argv[1:3]
    only = [int(x) for x in sys.argv[3:]]
    fetch_lists(box, out)
    lists = out
    mux = collections.defaultdict(list)
    for e in entries(lists):
        mux[e["freq"]].append(e)
    last = 0.0
    for freq in sorted(mux):
        if only and freq not in only:
            continue
        pmt = sorted({e["pids"][5] for e in mux[freq] if len(e["pids"]) > 5})
        base = mux[freq][0]["url"].split("pids=")[0]
        for n in range(0, len(pmt), CHUNK):
            part = pmt[n:n + CHUNK]
            url = base + "pids=" + ",".join(str(p) for p in [0, 17] + part)
            f = os.path.join(out, "pmt-%d-%d.ts" % (freq, n // CHUNK))
            wait = GAP - (time.monotonic() - last)
            if wait > 0:
                time.sleep(wait)
            print("== %s %d MHz part %d: %d PMT PIDs" % (time.strftime("%H:%M:%S"), freq, n // CHUNK, len(part)), flush=True)
            env = dict(os.environ, BOX_LOCK_MAX=str(SECS + 15))
            r = subprocess.run([BOX_LOCK, "python3", "-I", os.path.join(HERE, "record.py"), url, f, str(SECS)], env=env)
            last = time.monotonic()
            if r.returncode != 0:
                print("!! exit %d: stopping the census" % r.returncode, flush=True)
                sys.exit(1)
    print("== done %s" % time.strftime("%H:%M:%S"), flush=True)
