#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# 30 s of each named channel with all the PIDs of its list entry, at least 6 s between two
# tunes, each under tools/box-lock; then tsdata.py reads the recordings. It tunes the real
# box: docs/development.md section 6. Needs the lists that census.py fetched into <out dir>.
# usage: sample.py <out dir> "<channel name>" ...
import os, re, subprocess, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from census import entries, BOX_LOCK, HERE
GAP = 6.0
out = sys.argv[1]
es = {e["name"]: e for e in entries(out)}
last = 0.0
for name in sys.argv[2:]:
    if name not in es:
        raise SystemExit("not in the lists: %s" % name)
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    wait = GAP - (time.monotonic() - last)
    if wait > 0:
        time.sleep(wait)
    print("== %s %s" % (time.strftime("%H:%M:%S"), name), flush=True)
    r = subprocess.run([BOX_LOCK, "python3", "-I", os.path.join(HERE, "record.py"), es[name]["url"], os.path.join(out, "s-%s.ts" % slug), "30"],
                       env=dict(os.environ, BOX_LOCK_MAX="45"))
    last = time.monotonic()
    if r.returncode != 0:
        print("!! exit %d: stopping" % r.returncode, flush=True)
        sys.exit(1)
print("== done %s" % time.strftime("%H:%M:%S"), flush=True)
