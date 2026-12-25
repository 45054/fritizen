#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# One short recording from the FRITZ!Box: SETUP <url>, PLAY /stream=<n>, RTP payloads written
# unchanged for <seconds> (at most 30), TEARDOWN, also when it is killed. The exchange is the
# one Fritizen's relay service uses (docs/fritzbox.md section 2). It tunes the real box: run it
# under tools/box-lock and keep the rules of docs/development.md section 6.
# Writes <out.ts> and <out.ts>.idx ("<seconds since PLAY> <byte offset>" per RTP packet).
# usage: tools/box-lock python3 -I dev/streams/record.py <rtsp url of a list entry> <out.ts> <seconds>
import re, signal, socket, sys, time


def main(url, out, secs):
    m = re.match(r'rtsp://(\d+\.\d+\.\d+\.\d+)(?::(\d+))?(/.*)$', url)
    if not m:
        raise SystemExit("the URL needs an IPv4 literal")
    host, port = m.group(1), int(m.group(2) or 554)
    if secs > 30:
        raise SystemExit("at most 30 s")
    ctrl = socket.create_connection((host, port), timeout=10)
    ctrl.settimeout(10)
    state = {"cseq": 0, "sess": None, "stream": None}

    def request(method, target, headers=()):
        state["cseq"] += 1
        lines = ["%s %s RTSP/1.0" % (method, target), "CSeq: %d" % state["cseq"], "User-Agent: fritizen-capture"]
        if state["sess"]:
            lines.append("Session: %s" % state["sess"])
        lines += list(headers)
        t0 = time.monotonic()
        ctrl.sendall(("\r\n".join(lines) + "\r\n\r\n").encode())
        buf = b""
        while b"\r\n\r\n" not in buf:
            d = ctrl.recv(4096)
            if not d:
                break
            buf += d
        head, _, body = buf.partition(b"\r\n\r\n")
        text = head.decode("latin1")
        hdrs = {}
        for l in text.split("\r\n")[1:]:
            k, _, v = l.partition(":")
            hdrs[k.strip().lower()] = v.strip()
        clen = int(hdrs.get("content-length", "0"))
        while len(body) < clen:
            body += ctrl.recv(4096)
        status = int(text.split(" ")[1]) if text else 0
        print("%s %s -> %d in %.1f ms" % (time.strftime("%H:%M:%S"), method, status, (time.monotonic() - t0) * 1000), flush=True)
        return status, hdrs

    # only on the address the box is reached from: that is where it sends the RTP
    local = ctrl.getsockname()[0]
    rtp = rtcp = None
    for p in range(20000, 20200, 2):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s2 = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.bind((local, p)); s2.bind((local, p + 1))
            rtp, rtcp = s, s2
            break
        except OSError:
            s.close(); s2.close()
    rtp.settimeout(3)
    rtp.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4 << 20)
    cport = rtp.getsockname()[1]

    def teardown():
        try:
            if state["sess"] and state["stream"]:
                request("TEARDOWN", "rtsp://%s:%d/stream=%s" % (host, port, state["stream"]))
                state["sess"] = None
        except Exception as e:
            print("TEARDOWN failed: %s" % e, flush=True)
        try:
            ctrl.close()
        except Exception:
            pass

    def on_term(*_):
        raise SystemExit(143)
    signal.signal(signal.SIGTERM, on_term)

    npk = nbytes = lost = bad = empty = 0
    last = None
    try:
        st, h = request("SETUP", url, ["Transport: RTP/AVP;unicast;client_port=%d-%d" % (cport, cport + 1)])
        if st != 200:
            raise SystemExit("SETUP failed: %d" % st)
        state["sess"] = h["session"].split(";")[0]
        state["stream"] = h.get("com.ses.streamid")
        if not state["stream"]:
            raise SystemExit("no stream id")
        st, h = request("PLAY", "rtsp://%s:%d/stream=%s" % (host, port, state["stream"]))
        if st != 200:
            raise SystemExit("PLAY failed: %d" % st)
        t0 = time.monotonic()
        first = None
        with open(out, "wb") as f, open(out + ".idx", "w") as ix:
            while time.monotonic() - t0 < secs:
                try:
                    d = rtp.recv(2048)
                except socket.timeout:
                    continue
                if len(d) < 12 or d[0] >> 6 != 2:
                    continue
                seq = (d[2] << 8) | d[3]
                if last is not None and seq != (last + 1) & 0xFFFF:
                    lost += (seq - last - 1) & 0xFFFF
                last = seq
                off = 12 + 4 * (d[0] & 0x0F)
                pl = d[off:]
                if not pl:
                    empty += 1
                    continue
                if len(pl) % 188 or any(pl[i] != 0x47 for i in range(0, len(pl), 188)):
                    bad += 1
                    continue
                if first is None:
                    first = time.monotonic() - t0
                ix.write("%.4f %d\n" % (time.monotonic() - t0, nbytes))
                f.write(pl)
                npk += 1
                nbytes += len(pl)
    finally:
        teardown()
    print("rtp packets=%d bytes=%d lost=%d discarded=%d empty=%d first=%s" % (npk, nbytes, lost, bad, empty, "%.0f ms" % (first * 1000) if first is not None else "-"), flush=True)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], float(sys.argv[3]))
