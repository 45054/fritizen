#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Shows what the box reports in a sessionless DESCRIBE rtsp://box/ (no SETUP,
no tuning). Optional: repeat every N seconds for M seconds, e.g. to watch an
orphaned session expire.

Run: python3 spike/rtsp/boxstate.py [interval_s total_s]
(it opens no session, so the box lock is not required; use it anyway when
another agent might be in the middle of an experiment)
"""
import sys

import rtsplib as R


def main():
    R.init("boxstate")
    interval = float(sys.argv[1]) if len(sys.argv) > 1 else 0
    total = float(sys.argv[2]) if len(sys.argv) > 2 else 0
    end = R.now() + total
    while True:
        R.box_state()
        if R.now() + interval > end:
            break
        R.pause(interval)


if __name__ == "__main__":
    R.run(main)
