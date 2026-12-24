#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Q4: several sessions from this PC at the same time.

  second-same   S1 plays Das Erste HD (314); S2 (own TCP connection, own UDP
                ports) sets up and plays arte HD (314). Packet rate of both
                sessions in 250 ms bins; then S2 is torn down: does S1 resume?
  second-other  the same with S2 on ZDF HD (322)
  exhaust       up to 5 sessions on 5 multiplexes, one after another, 1 s
                apart, all kept open; status of each SETUP/PLAY and which
                sessions still receive RTP; then all are torn down
  ipv6          only if the box answers RTSP on IPv6: S1 over IPv4 and S2 over
                one of this PC's IPv6 addresses (another client address)
  multiaddr     one session from each of this PC's own addresses (IPv4, IPv6
                ULA, GUA, link-local) on four multiplexes at once, 2 s, with
                dual-stack UDP sockets to see where the box sends the RTP

Run: tools/box-lock python3 spike/rtsp/q4_multi.py second-same second-other
     tools/box-lock python3 spike/rtsp/q4_multi.py exhaust
     LAN_IF=<interface> BOX_LL=<fe80::…> tools/box-lock python3 spike/rtsp/q4_multi.py ipv6 multiaddr
"""
import os
import socket
import sys

import rtsplib as R

# For the IPv6 cases of `multiaddr`: this PC's LAN interface and the box's link-local address
# (without the %interface part). Unset: those cases are left out.
LAN_IF = os.environ.get("LAN_IF", "")
BOX_LL = os.environ.get("BOX_LL", "")

BIN = 0.25


class Rate:
    def __init__(self, t0):
        self.t0 = t0
        self.bins = {}
        self.count = 0
        self.last = None

    def add(self, data, addr, t):
        b = int((t - self.t0) / BIN)
        self.bins[b] = self.bins.get(b, 0) + 1
        self.count += 1
        self.last = t

    def row(self, upto):
        return " ".join(f"{self.bins.get(b, 0):3d}" for b in range(upto))


def open_session(ch, host=R.BOX, source=None):
    s = R.Session(host=host, source=source)
    r = s.setup(ch["url"].replace(f"rtsp://{R.BOX}:554/", R.base_url(host)))
    if r.code != 200:
        return s, r, None
    p = s.play()
    return s, r, p


def watch(sessions, seconds, t0, label, details=False):
    rates = {s.n: Rate(t0) for s in sessions}
    stats = {s.n: R.RtpStats(t_ref=t0, psi=False) for s in sessions}
    handlers = {}
    for s in sessions:
        def h(data, addr, t, n=s.n):
            rates[n].add(data, addr, t)
            stats[n].add(data, addr, t)
        handlers[s.rtp] = h
        handlers[s.rtcp] = lambda *a: None
    R.receive(handlers, seconds)
    nb = int((R.now() - t0) / BIN)
    R.log(f"packets per {int(BIN * 1000)} ms ({label}; bins since t0):")
    for s in sessions:
        R.log(f"  S{s.n} {rates[s.n].row(nb)}")
        if details:
            sm = stats[s.n].summary()
            R.log(f"     S{s.n}: {sm['packets']} packets, sizes {sm['sizes']}, TS/RTP {sm['ts_per_rtp']}, "
                  f"pids {sm['pids']}, ssrc {sm['ssrcs']}")
    for s in sessions:
        rates[s.n].stats = stats[s.n]
    return rates


def second(other):
    A = R.channel("Das Erste HD")
    B = R.channel("ZDF HD" if other else "arte HD")
    s1, r1, p1 = open_session(A)
    t0 = R.now()
    watch([s1], 1.0, t0, "S1 alone")
    s2 = R.Session()
    r2 = s2.setup(B["url"])
    watch([s1, s2], 1.0, R.now(), "after S2's SETUP (S2 not playing yet)")
    p2 = s2.play()
    t1 = R.now()
    rates = watch([s1, s2], 2.0, t1, "S1 and S2 after S2's PLAY", details=True)
    s1_alive = s1.options(with_session=True)
    s1_desc = s1.describe(s1.stream_url(), with_session=True)
    R.box_state("both set up")
    td2 = s2.teardown()
    after = watch([s1], 1.0, R.now(), "S1 after S2's TEARDOWN")
    p1b = s1.play()
    again = watch([s1], 1.5, R.now(), "S1 after a new PLAY on S1", details=True)
    R.result({"case": "second-" + ("other" if other else "same"), "A": A["name"], "B": B["name"],
              "s2_setup": r2.code, "s2_play": p2.code,
              "s1_packets_while_s2": rates[s1.n].count, "s2_packets": rates[s2.n].count,
              "s1_while_s2": rates[s1.n].stats.summary(),
              "s1_options_status": s1_alive.code, "s1_describe_status": s1_desc.code,
              "s1_packets_after_s2_teardown": after[s1.n].count,
              "s1_replay_status": p1b.code, "s1_packets_after_replay": again[s1.n].count,
              "s1_stream": s1.stream_id, "s2_stream": s2.stream_id}, "q4_multi")
    s1.teardown()
    s1.close()
    s2.close()


EXHAUST = ["Das Erste HD", "ZDF HD", "3sat HD", "ProSieben", "ONE HD"]


def exhaust():
    sessions = []
    t0 = R.now()
    statuses = []
    for name in EXHAUST:
        ch = R.channel(name)
        s, r, p = open_session(ch)
        sessions.append(s)
        statuses.append((name, ch["freq"], r.code, p.code if p else None, s.stream_id, s.id))
        R.log(f"OPEN {name} ({ch['freq']}): SETUP {r.code} {r.reason}, "
              f"PLAY {p.code if p else None}, stream {s.stream_id}")
        rates = watch([x for x in sessions if x.id], 1.0, R.now(), f"after opening {name}")
    R.box_state(f"{len(sessions)} sessions open")
    opts = [(x.n, x.options(with_session=True).code) for x in sessions if x.id]
    R.log(f"OPTIONS with Session per session: {opts}")
    R.result({"case": "exhaust", "opened": statuses, "options": opts,
              "last_rates": {f"S{x.n}": rates[x.n].count for x in sessions if x.id}}, "q4_multi")
    for x in sessions:
        x.teardown()
        x.close()


def ipv6_addresses():
    """This PC's global/ULA/link-local IPv6 addresses on the LAN interface
    (environment variable LAN_IF, e.g. eth0; without it: none)."""
    import subprocess
    if not LAN_IF:
        return []
    out = subprocess.run(["ip", "-6", "-o", "addr", "show", "dev", LAN_IF],
                         capture_output=True, text=True).stdout
    addrs = []
    for line in out.splitlines():
        a = line.split()[3].split("/")[0]
        addrs.append(a)
    return addrs


def box_ipv6():
    try:
        infos = socket.getaddrinfo("fritz.box", 554, socket.AF_INET6, socket.SOCK_STREAM)
        return sorted({i[4][0] for i in infos})
    except OSError:
        return []


def counters():
    """Kernel packet counters of this PC (no root needed)."""
    c = {}
    for line in open("/proc/net/snmp6"):
        k, v = line.split()
        if k in ("Ip6InReceives", "Udp6InDatagrams", "Udp6NoPorts"):
            c[k] = int(v)
    lines = [l.split() for l in open("/proc/net/snmp") if l.startswith("Udp:")]
    for k, v in zip(lines[0][1:], lines[1][1:]):
        if k in ("InDatagrams", "NoPorts"):
            c["Udp" + k] = int(v)
    return c


def delta(a, b):
    return {k: b[k] - a[k] for k in a}


def ipv6():
    # unique local addresses first: the traffic stays on the LAN either way
    mine = sorted((a for a in ipv6_addresses() if not a.startswith("fe80")),
                  key=lambda a: not a.startswith("fd"))
    boxes = sorted(box_ipv6(), key=lambda a: not a.startswith("fd"))
    R.log(f"PC IPv6 addresses: {mine}; fritz.box AAAA: {boxes}")
    if not boxes:
        R.log("no IPv6 address for the box; skipped")
        return
    # does the box answer RTSP on IPv6 at all? (one OPTIONS, no session)
    host = None
    for b in boxes:
        for src in mine:
            try:
                c = R.Connection(b, source=src, connect_timeout=2.0)
                r = c.request("OPTIONS", R.base_url(b), timeout=2.0)
                c.close()
                host, source = b, src
                break
            except (OSError, R.RtspError) as e:
                R.log(f"RTSP over IPv6 {src} -> {b}: {e}")
        if host:
            break
    if not host:
        R.result({"case": "ipv6", "rtsp_ipv6": False}, "q4_multi")
        return
    A, B = R.channel("Das Erste HD"), R.channel("ZDF HD")
    s1, r1, p1 = open_session(A)
    watch([s1], 1.0, R.now(), "S1 (IPv4) alone")
    s2, r2, p2 = open_session(B, host=host, source=source)
    R.log(f"S2 over IPv6 from {source}: SETUP {r2.code}, PLAY {p2.code if p2 else None}, "
          f"Transport {r2.header('Transport')}")
    c0 = counters()
    rates = watch([s1, s2], 2.5, R.now(), "S1 (IPv4) and S2 (IPv6)")
    d = delta(c0, counters())
    R.log(f"kernel counters during these 2.5 s: {d} (S1 received {rates[s1.n].count} RTP packets)")
    R.pause(0.2)
    c1 = counters()
    s1.teardown()
    watch([s2], 2.0, R.now(), "S2 (IPv6) alone, S1 torn down")
    d2 = delta(c1, counters())
    R.log(f"kernel counters during S2 alone (2 s): {d2}")
    R.box_state("IPv4 + IPv6 session")
    R.result({"case": "ipv6", "rtsp_ipv6": True, "s2_setup": r2.code,
              "s2_play": p2.code if p2 else None, "s1_packets": rates[s1.n].count,
              "s2_packets": rates[s2.n].count, "source": source,
              "counters_both": d, "counters_s2_alone": d2}, "q4_multi")
    s2.teardown()
    s1.teardown()
    s1.close()
    s2.close()


def multiaddr():
    """One session per own client address (IPv4, IPv6 ULA, GUA, link-local), each
    on another multiplex, all at the same time for 2 s. UDP sockets are dual
    stack, so RTP is received whichever address family the box sends it on."""
    # the box's link-local address (the router address of `ip -6 route`), from BOX_LL
    ll_box = f"{BOX_LL}%{LAN_IF}" if BOX_LL and LAN_IF else None
    addrs = ipv6_addresses()
    ula = [a for a in addrs if a.startswith("fd")]
    gua = [a for a in addrs if a[:1] in "23"]
    ll = [a for a in addrs if a.startswith("fe80")]
    boxes = box_ipv6()
    box_ula = [b for b in boxes if b.startswith("fd")]
    box_gua = [b for b in boxes if b[:1] in "23"]
    clients = [("IPv4", R.BOX, None)]
    if ula and box_ula:
        clients.append(("IPv6 ULA", box_ula[0], ula[0]))
    if gua and box_gua:
        clients.append(("IPv6 GUA", box_gua[0], gua[0]))
    if ll and ll_box:
        clients.append(("IPv6 link-local", ll_box, ll[0] + "%" + LAN_IF))
    names = ["Das Erste HD", "ZDF HD", "3sat HD", "ProSieben"]
    sessions, opened = [], []
    for (label, host, src), name in zip(clients, names):
        ch = R.channel(name)
        try:
            s = R.Session(host=host, source=src, dualstack=True)
        except (OSError, R.RtspError) as e:
            R.log(f"{label}: cannot connect: {e}")
            opened.append((label, name, "connect failed", None))
            continue
        r = s.setup(ch["url"].replace(f"rtsp://{R.BOX}:554/", R.base_url(host)))
        p = s.play() if r.code == 200 else None
        R.log(f"OPEN {label} {s.conn.local} -> {host}: {name} ({ch['freq']}) SETUP {r.code} {r.reason}"
              f", PLAY {p.code if p else None}, Transport {r.header('Transport')}")
        sessions.append((label, s))
        opened.append((label, name, r.code, p.code if p else None))
        R.pause(0.3)
    rates = watch([s for _, s in sessions], 2.0, R.now(), "all client addresses", details=True)
    for label, s in sessions:
        R.log(f"  S{s.n} {label}: RTP from {sorted(rates[s.n].stats.sources)}")
    R.box_state(f"{len(sessions)} client addresses")
    R.result({"case": "multiaddr", "opened": opened,
              "packets": {label: rates[s.n].count for label, s in sessions},
              "sources": {label: sorted(str(x) for x in rates[s.n].stats.sources)
                          for label, s in sessions}}, "q4_multi")
    for _, s in sessions:
        s.teardown()
        s.close()


def main():
    R.init("q4_multi")
    R.box_state("before")
    for case in sys.argv[1:]:
        R.log(f"===== {case} =====")
        if case == "second-same":
            second(False)
        elif case == "second-other":
            second(True)
        elif case == "exhaust":
            exhaust()
        elif case == "ipv6":
            ipv6()
        elif case == "multiaddr":
            multiaddr()
        R.cleanup()
        R.pause(0.8)
    R.box_state("after")


if __name__ == "__main__":
    R.run(main)
