#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Probe without a session: OPTIONS and DESCRIBE on the base URL, a channel URL
and a stream URL. Opens no stream (no SETUP), so no tuner is used.

Run: tools/box-lock python3 spike/rtsp/q0_describe.py
"""
import rtsplib as R


def main():
    R.init("q0_describe")
    ch = R.channel("Das Erste HD")
    c = R.Connection()
    c.request("OPTIONS", R.base_url())
    R.pause(0.3)
    c.request("DESCRIBE", R.base_url(), [("Accept", "application/sdp")])
    R.pause(0.3)
    c.request("DESCRIBE", ch["url"], [("Accept", "application/sdp")])
    R.pause(0.3)
    c.request("DESCRIBE", R.base_url() + "stream=1", [("Accept", "application/sdp")])
    c.close()


if __name__ == "__main__":
    R.run(main)
