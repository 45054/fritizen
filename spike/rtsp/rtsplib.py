# SPDX-License-Identifier: GPL-3.0-or-later
"""Minimal RTSP/RTP client for the FRITZ!Box SAT>IP server (spike S1).

Python 3 standard library only. Every RTSP request and response is written
verbatim, with timestamps, to a transcript in spike/rtsp/logs/.

Safety: every Session registers itself in ACTIVE; cleanup() sends TEARDOWN for
all of them. cleanup() runs from the scripts' finally blocks, from atexit and
from the SIGTERM/SIGINT/SIGHUP handler (tools/box-lock uses `timeout`, which
sends SIGTERM and SIGKILL 2 s later, so cleanup must be quick).
"""

import atexit
import json
import os
import select
import signal
import socket
import statistics
import struct
import sys
import time
import urllib.request

BOX = os.environ.get("FRITZ_BOX", "192.168.178.1")
RTSP_PORT = 554
USER_AGENT = "Fritizen-spike/0.1"
HERE = os.path.dirname(os.path.abspath(__file__))
LOG_DIR = os.path.join(HERE, "logs")
SI_PIDS = [0, 16, 17, 18, 20]

T0 = time.monotonic()


def now():
    return time.monotonic()


# ---------------------------------------------------------------------------
# transcript

class Log:
    def __init__(self, name, quiet=False):
        os.makedirs(LOG_DIR, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        self.name = name
        self.path = os.path.join(LOG_DIR, f"{name}-{stamp}.log")
        self.f = open(self.path, "w", encoding="utf-8")
        self.quiet = quiet
        self.line(f"# {name} started {time.strftime('%Y-%m-%d %H:%M:%S %z')}; "
                  f"times in [] are seconds since start (monotonic)")

    def line(self, text):
        s = f"[{now() - T0:9.3f}] {text}"
        if not self.quiet:
            print(s, flush=True)
        self.f.write(s + "\n")
        self.f.flush()

    def block(self, prefix, text):
        text = text.replace("\r\n", "\n").rstrip("\n")
        for i, l in enumerate(text.split("\n")):
            self.line(f"{prefix} {l}" if i == 0 else f"{' ' * len(prefix)} {l}")

    def close(self):
        try:
            self.f.close()
        except Exception:
            pass


LOG = None


def init(name, quiet=False):
    global LOG
    LOG = Log(name, quiet)
    install_signal_handlers()
    return LOG


def log(text):
    if LOG:
        LOG.line(text)
    else:
        print(text, flush=True)


def result(obj, name=None):
    """Appends one JSON result record to logs/<name>.jsonl."""
    name = name or (LOG.name if LOG else "results")
    os.makedirs(LOG_DIR, exist_ok=True)
    with open(os.path.join(LOG_DIR, f"{name}.jsonl"), "a", encoding="utf-8") as f:
        f.write(json.dumps(obj, sort_keys=True) + "\n")


# ---------------------------------------------------------------------------
# channel list

def channels():
    """Reads tv.m3u from the box (HTTP, no tuning)."""
    cache = "/tmp/fritizen-s1-tv.m3u"
    try:
        if time.time() - os.path.getmtime(cache) < 3600:
            text = open(cache, encoding="utf-8").read()
        else:
            raise OSError
    except OSError:
        with urllib.request.urlopen(f"http://{BOX}/dvb/m3u/tv.m3u", timeout=10) as r:
            text = r.read().decode("utf-8", "replace")
        with open(cache, "w", encoding="utf-8") as f:
            f.write(text)
    out, name = [], None
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("#EXTINF"):
            name = line.split(",", 1)[1] if "," in line else None
        elif line.startswith("rtsp://"):
            query = line.split("?", 1)[1]
            q = dict(p.split("=", 1) for p in query.split("&") if "=" in p)
            pids = [int(p) for p in q.get("pids", "").split(",") if p.isdigit()]
            out.append({"name": name or line, "url": line, "query": query, "q": q,
                        "freq": q.get("freq"), "pids": pids,
                        "own_pids": [p for p in pids if p not in SI_PIDS]})
            name = None
    return out


def channel(name):
    for c in channels():
        if c["name"] == name:
            return c
    raise KeyError(name)


def make_query(q, pids):
    """Query string with the keys of q in their order and new pids."""
    parts = [f"{k}={v}" for k, v in q.items() if k != "pids"]
    if pids is not None:
        parts.append("pids=" + (pids if isinstance(pids, str) else ",".join(map(str, pids))))
    return "&".join(parts)


def base_url(host=BOX):
    host = host.split("%")[0]
    h = f"[{host}]" if ":" in host else host
    return f"rtsp://{h}:{RTSP_PORT}/"


# ---------------------------------------------------------------------------
# RTSP

class RtspError(Exception):
    pass


class Response:
    def __init__(self, code, reason, headers, body, raw, t_sent, t_recv):
        self.code, self.reason, self.headers, self.body = code, reason, headers, body
        self.raw, self.t_sent, self.t_recv = raw, t_sent, t_recv

    @property
    def rtt_ms(self):
        return (self.t_recv - self.t_sent) * 1000

    def header(self, name):
        for k, v in self.headers:
            if k.lower() == name.lower():
                return v
        return None

    def __repr__(self):
        return f"<{self.code} {self.reason}>"


class Connection:
    """One TCP connection to the RTSP server."""
    _next = 1

    def __init__(self, host=BOX, port=RTSP_PORT, source=None, user_agent=USER_AGENT,
                 connect_timeout=3.0):
        self.id = Connection._next
        Connection._next += 1
        self.host, self.port = host, port
        self.user_agent = user_agent
        family = socket.AF_INET6 if ":" in host else socket.AF_INET
        self.sock = socket.socket(family, socket.SOCK_STREAM)
        if source:
            self.sock.bind(socket.getaddrinfo(source, 0, family, socket.SOCK_STREAM)[0][4])
        self.sock.settimeout(connect_timeout)
        t = now()
        self.sock.connect(socket.getaddrinfo(host, port, family, socket.SOCK_STREAM)[0][4])
        self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.local = self.sock.getsockname()[0]
        self.cseq = 0
        self.buf = b""
        log(f"C{self.id} connected {self.local} -> {host}:{port} in {(now() - t) * 1000:.1f} ms")

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass
        log(f"C{self.id} closed")

    def send(self, method, url, headers=(), session=None, body=None, quiet=False):
        self.cseq += 1
        lines = [f"{method} {url} RTSP/1.0", f"CSeq: {self.cseq}"]
        if self.user_agent:
            lines.append(f"User-Agent: {self.user_agent}")
        if session:
            lines.append(f"Session: {session}")
        lines.extend(f"{k}: {v}" for k, v in headers)
        raw = "\r\n".join(lines) + "\r\n\r\n"
        t = now()
        if not quiet:
            LOG.block(f"C{self.id} >>>", raw)
        self.sock.sendall(raw.encode())
        return t

    def request(self, method, url, headers=(), session=None, timeout=4.0, quiet=False):
        t_sent = self.send(method, url, headers, session, quiet=quiet)
        return self.read_response(t_sent, timeout, quiet=quiet)

    def read_response(self, t_sent, timeout=4.0, quiet=False):
        deadline = now() + timeout
        while True:
            sep = self._find_head_end()
            if sep:
                break
            self._recv(deadline)
        head_end, sep_len = sep
        head = self.buf[:head_end].decode("latin-1")
        rest = self.buf[head_end + sep_len:]
        lines = head.replace("\r\n", "\n").split("\n")
        status = lines[0].split(" ", 2)
        if len(status) < 2 or not status[0].startswith("RTSP/"):
            raise RtspError(f"bad status line {lines[0]!r}")
        code = int(status[1])
        reason = status[2] if len(status) > 2 else ""
        headers = []
        for l in lines[1:]:
            if ":" in l:
                k, v = l.split(":", 1)
                headers.append((k.strip(), v.strip()))
        length = 0
        for k, v in headers:
            if k.lower() == "content-length":
                length = int(v)
        self.buf = rest
        while len(self.buf) < length:
            self._recv(deadline)
        body = self.buf[:length]
        self.buf = self.buf[length:]
        t_recv = now()
        raw = self_raw = head + "\r\n\r\n" + body.decode("latin-1")
        resp = Response(code, reason, headers, body.decode("latin-1"), self_raw, t_sent, t_recv)
        if not quiet:
            LOG.block(f"C{self.id} <<< [{resp.rtt_ms:.1f} ms]", raw)
        return resp

    def _find_head_end(self):
        a = self.buf.find(b"\r\n\r\n")
        b = self.buf.find(b"\n\n")
        cands = [(x, n) for x, n in ((a, 4), (b, 2)) if x >= 0]
        return min(cands) if cands else None

    def _recv(self, deadline):
        left = deadline - now()
        if left <= 0:
            raise RtspError("response timeout")
        self.sock.settimeout(left)
        try:
            data = self.sock.recv(65536)
        except socket.timeout:
            raise RtspError("response timeout")
        if not data:
            raise RtspError("connection closed by server")
        self.buf += data


def bind_udp_pair(addr, family=socket.AF_INET, rcvbuf=4 << 20, dualstack=False):
    """Even RTP port + RTCP port on the local address addr. dualstack: IPv6 sockets on :: that also
    receive IPv4 datagrams (IPV6_V6ONLY=0)."""
    if dualstack:
        family, addr = socket.AF_INET6, "::"

    def sock():
        x = socket.socket(family, socket.SOCK_DGRAM)
        if dualstack:
            x.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        return x

    for _ in range(64):
        rtp = sock()
        rtp.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, rcvbuf)
        rtp.bind((addr, 0))
        port = rtp.getsockname()[1]
        if port % 2 or port >= 65534:
            rtp.close()
            continue
        rtcp = sock()
        try:
            rtcp.bind((addr, port + 1))
        except OSError:
            rtp.close()
            rtcp.close()
            continue
        rtp.setblocking(False)
        rtcp.setblocking(False)
        return rtp, rtcp, port
    raise RtspError("no UDP port pair")


ACTIVE = []


class Session:
    """RTSP session with its UDP sockets. Registered for cleanup."""
    _next = 1

    def __init__(self, conn=None, host=BOX, source=None, user_agent=USER_AGENT, dualstack=False):
        self.n = Session._next
        Session._next += 1
        self.host = host
        self.conn = conn or Connection(host, source=source, user_agent=user_agent)
        family = socket.AF_INET6 if ":" in host else socket.AF_INET
        self.rtp, self.rtcp, self.client_port = bind_udp_pair(
            (source or self.conn.local).split("%")[0], family, dualstack=dualstack)
        self.id = None          # session id without ;timeout
        self.timeout = None
        self.stream_id = None
        self.content_base = None
        self.setup_resp = None
        self.torn_down = False
        self.source = source
        ACTIVE.append(self)
        log(f"S{self.n} on C{self.conn.id}, client_port={self.client_port}-{self.client_port + 1}")

    # URLs -----------------------------------------------------------------
    def stream_url(self, query=None):
        u = base_url(self.host) + f"stream={self.stream_id}"
        return u + ("?" + query if query else "")

    # requests -------------------------------------------------------------
    def request(self, method, url, headers=(), with_session=True, **kw):
        return self.conn.request(method, url, headers,
                                 self.id if with_session else None, **kw)

    def options(self, url=None, with_session=False):
        return self.request("OPTIONS", url or base_url(self.host), with_session=with_session)

    def describe(self, url, with_session=False):
        return self.request("DESCRIBE", url, [("Accept", "application/sdp")],
                            with_session=with_session)

    def setup(self, url, transport=None, extra=(), with_session=None):
        transport = transport or f"RTP/AVP;unicast;client_port={self.client_port}-{self.client_port + 1}"
        if with_session is None:
            with_session = self.id is not None
        r = self.request("SETUP", url, [("Transport", transport), *extra],
                         with_session=with_session)
        if r.code == 200:
            self.setup_resp = r
            s = r.header("Session")
            if s:
                parts = [p.strip() for p in s.split(";")]
                self.id = parts[0]
                for p in parts[1:]:
                    if p.lower().startswith("timeout="):
                        self.timeout = int(p.split("=", 1)[1])
            sid = r.header("com.ses.streamID")
            if sid:
                self.stream_id = sid.strip()
            self.torn_down = False
        return r

    def play(self, url=None, range_=True, extra=()):
        url = url or self.stream_url()
        headers = [("Range", "npt=0.000-")] if range_ else []
        return self.request("PLAY", url, [*headers, *extra])

    def teardown(self, timeout=1.5, url=None):
        if self.id is None or self.torn_down:
            return None
        url = url or (self.stream_url() if self.stream_id else base_url(self.host))
        try:
            r = self.request("TEARDOWN", url, timeout=timeout)
        except (OSError, RtspError) as e:
            log(f"S{self.n} TEARDOWN on C{self.conn.id} failed: {e}; retrying on a new connection")
            try:
                self.conn.close()
                self.conn = Connection(self.host, connect_timeout=1.0, source=self.source)
                r = self.request("TEARDOWN", url, timeout=timeout)
            except (OSError, RtspError) as e2:
                log(f"S{self.n} TEARDOWN retry failed: {e2}")
                return None
        self.torn_down = True
        return r

    def close(self):
        for s in (self.rtp, self.rtcp):
            try:
                s.close()
            except Exception:
                pass
        if self in ACTIVE:
            ACTIVE.remove(self)


def parse_sdp_streams(sdp):
    """Media sections of a SAT>IP SDP as dicts (control, tuner fields, pids, mode)."""
    out, cur = [], None
    for line in sdp.splitlines():
        line = line.strip()
        if line.startswith("m="):
            cur = {"control": None, "tuner": None, "pids": None, "mode": None}
            out.append(cur)
        elif cur is None:
            continue
        elif line.startswith("a=control:"):
            cur["control"] = line[10:]
        elif line.startswith("a=fmtp:33 "):
            for part in line[10:].split(";"):
                if part.startswith("tuner="):
                    cur["tuner"] = part[6:]
                elif part.startswith("pids="):
                    cur["pids"] = part[5:]
        elif line in ("a=sendonly", "a=inactive", "a=recvonly", "a=sendrecv"):
            cur["mode"] = line[2:]
    for s in out:
        f = (s["tuner"] or "").split(",")
        if len(f) >= 5:
            s.update(fe=f[0], level=f[1], lock=f[2], quality=f[3], freq=f[4])
    return out


def box_state(tag=""):
    """Sessionless DESCRIBE rtsp://box/ on a fresh connection: lists the streams
    the box reports (no tuning). Logged as one line per stream."""
    try:
        c = Connection(connect_timeout=2.0)
        r = c.request("DESCRIBE", base_url(), [("Accept", "application/sdp")], timeout=2.0,
                      quiet=True)
        c.close()
    except (OSError, RtspError) as e:
        log(f"box state {tag}: DESCRIBE failed: {e}")
        return None
    streams = parse_sdp_streams(r.body)
    o = [l for l in r.body.splitlines() if l.startswith("o=")]
    log(f"box state {tag}: {len(streams)} stream(s) in DESCRIBE rtsp://box/ ({o[0] if o else ''})")
    for s in streams:
        log(f"    {s.get('control')} {s.get('mode')} tuner={s.get('tuner')} pids={s.get('pids')}")
    return streams


def cleanup():
    """TEARDOWN every registered session; signals are blocked meanwhile."""
    if not ACTIVE:
        return
    old = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM, signal.SIGINT, signal.SIGHUP})
    try:
        for s in list(ACTIVE):
            if s.id is not None and not s.torn_down:
                log(f"cleanup: TEARDOWN S{s.n} ({s.id})")
                s.teardown(timeout=1.0)
            s.close()
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, old)


class Interrupted(BaseException):
    pass


def _on_signal(signum, frame):
    log(f"signal {signum}: cleaning up")
    raise Interrupted(signum)


def install_signal_handlers():
    for s in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(s, _on_signal)
    atexit.register(cleanup)


def run(main):
    """Runs main() with cleanup on every exit path."""
    code = 0
    try:
        main()
    except Interrupted:
        code = 130
    except Exception as e:
        import traceback
        log("ERROR " + "".join(traceback.format_exception(e)).rstrip())
        code = 1
    finally:
        cleanup()
        if LOG:
            log(f"done, transcript {os.path.relpath(LOG.path, os.getcwd())}")
            LOG.close()
    sys.exit(code)


# ---------------------------------------------------------------------------
# RTP / TS

def parse_rtp(data):
    if len(data) < 12 or data[0] >> 6 != 2:
        return None
    b0, b1 = data[0], data[1]
    pad, ext, cc = bool(b0 & 0x20), bool(b0 & 0x10), b0 & 0x0F
    seq, ts, ssrc = struct.unpack("!HII", data[2:12])
    start = 12 + 4 * cc
    ext_profile = ext_len = None
    if ext:
        if len(data) < start + 4:
            return None
        ext_profile, ext_len = struct.unpack("!HH", data[start:start + 4])
        start += 4 + 4 * ext_len
    end = len(data)
    if pad:
        end -= data[-1]
    return {"pt": b1 & 0x7F, "marker": bool(b1 & 0x80), "seq": seq, "ts": ts, "ssrc": ssrc,
            "pad": pad, "ext": ext, "cc": cc, "ext_profile": ext_profile, "ext_len": ext_len,
            "start": start, "end": end}


def ts_packets(payload):
    """Yields (pid, pusi, cc, afc, payload_bytes) for each 188-byte TS packet."""
    for i in range(0, len(payload) - 187, 188):
        p = payload[i:i + 188]
        if p[0] != 0x47:
            yield (None, False, 0, 0, b"")
            continue
        pid = ((p[1] & 0x1F) << 8) | p[2]
        pusi = bool(p[1] & 0x40)
        afc = (p[3] >> 4) & 3
        cc = p[3] & 0x0F
        off = 4
        if afc & 2:
            off = 5 + p[4]
        body = p[off:] if afc & 1 and off < 188 else b""
        yield (pid, pusi, cc, afc, body)


# MPEG-2 CRC32
_CRC = []
for _i in range(256):
    _c = _i << 24
    for _ in range(8):
        _c = ((_c << 1) ^ 0x04C11DB7) if _c & 0x80000000 else (_c << 1)
    _CRC.append(_c & 0xFFFFFFFF)


def crc32_mpeg(data):
    c = 0xFFFFFFFF
    for b in data:
        c = ((c << 8) & 0xFFFFFFFF) ^ _CRC[((c >> 24) ^ b) & 0xFF]
    return c


class SectionAssembler:
    def __init__(self, pids):
        self.pids = set(pids)
        self.buf = {}
        self.cc = {}
        self.crc_errors = 0

    def push(self, pid, pusi, cc, body):
        if pid not in self.pids or not body:
            return []
        last = self.cc.get(pid)
        self.cc[pid] = cc
        if last is not None and cc != (last + 1) & 0x0F and cc != last:
            self.buf.pop(pid, None)  # discontinuity
        out = []
        if pusi:
            ptr = body[0]
            if pid in self.buf:
                self.buf[pid] += body[1:1 + ptr]
                out += self._drain(pid)
            self.buf[pid] = bytearray(body[1 + ptr:])
        elif pid in self.buf:
            self.buf[pid] += body
        else:
            return []
        out += self._drain(pid)
        return out

    def _drain(self, pid):
        out = []
        b = self.buf.get(pid)
        while b is not None and len(b) >= 3:
            if b[0] == 0xFF:
                del self.buf[pid]
                break
            total = 3 + (((b[1] & 0x0F) << 8) | b[2])
            if len(b) < total:
                break
            sec = bytes(b[:total])
            del b[:total]
            if (sec[1] & 0x80) and crc32_mpeg(sec) != 0:
                self.crc_errors += 1
            else:
                out.append(sec)
        return out


def parse_pat(sec):
    if sec[0] != 0:
        return None
    tsid = (sec[3] << 8) | sec[4]
    progs = {}
    for i in range(8, len(sec) - 4, 4):
        pn = (sec[i] << 8) | sec[i + 1]
        pid = ((sec[i + 2] & 0x1F) << 8) | sec[i + 3]
        progs[pn] = pid
    return {"tsid": tsid, "programs": progs}


def parse_pmt(sec):
    if sec[0] != 2:
        return None
    pn = (sec[3] << 8) | sec[4]
    pil = ((sec[10] & 0x0F) << 8) | sec[11]
    i = 12 + pil
    streams = []
    while i + 5 <= len(sec) - 4:
        st = sec[i]
        pid = ((sec[i + 1] & 0x1F) << 8) | sec[i + 2]
        eil = ((sec[i + 3] & 0x0F) << 8) | sec[i + 4]
        streams.append((st, pid))
        i += 5 + eil
    return {"program": pn, "streams": streams}


VIDEO_TYPES = {0x01, 0x02, 0x1B, 0x24}


def parse_sdt(sec):
    if sec[0] not in (0x42, 0x46):
        return None
    tsid = (sec[3] << 8) | sec[4]
    onid = (sec[8] << 8) | sec[9]
    services = {}
    i = 11
    while i + 5 <= len(sec) - 4:
        sid = (sec[i] << 8) | sec[i + 1]
        eit_sched = bool(sec[i + 2] & 0x02)
        eit_pf = bool(sec[i + 2] & 0x01)
        dl = ((sec[i + 3] & 0x0F) << 8) | sec[i + 4]
        name = ""
        j, end = i + 5, i + 5 + dl
        while j + 2 <= end:
            tag, ln = sec[j], sec[j + 1]
            if tag == 0x48:
                d = sec[j + 2:j + 2 + ln]
                pl = d[1]
                nl = d[2 + pl]
                raw = d[3 + pl:3 + pl + nl]
                if raw and raw[0] < 0x20:
                    raw = raw[1:]
                name = raw.decode("latin-1", "replace")
            j += 2 + ln
        services[sid] = {"name": name, "eit_pf": eit_pf, "eit_sched": eit_sched}
        i = end
    return {"table_id": sec[0], "tsid": tsid, "onid": onid, "section": sec[6],
            "last": sec[7], "services": services}


def parse_eit_header(sec):
    if not 0x4E <= sec[0] <= 0x6F or len(sec) < 14:
        return None
    return {"table_id": sec[0], "sid": (sec[3] << 8) | sec[4], "version": (sec[5] >> 1) & 0x1F,
            "section": sec[6], "last": sec[7], "tsid": (sec[8] << 8) | sec[9],
            "onid": (sec[10] << 8) | sec[11], "seg_last": sec[12]}


class RtpStats:
    """Collects everything about the RTP packets of one session."""

    def __init__(self, t_ref=None, psi=True, keep_order=False):
        self.t_ref = t_ref
        self.count = 0
        self.bytes = 0
        self.ts_bytes = 0
        self.first_t = None
        self.last_t = None
        self.ssrcs = {}
        self.pts = set()
        self.sizes = {}
        self.ts_per_rtp = {}
        self.flags = {"ext": 0, "pad": 0, "marker": 0, "cc": 0, "bad": 0, "non188": 0}
        self.seq_last = None
        self.seq_gaps = 0
        self.seq_lost = 0
        self.seq_jumps = []
        self.pid_count = {}
        self.pid_first = {}
        self.pid_last = {}
        self.pusi_first = {}
        self.sync_errors = 0
        self.psi = psi
        self.asm = SectionAssembler([0])
        self.pat = None
        self.pmts = {}
        self.pmt_pids = set()
        self.video_pids = set()
        self.video_pusi_first = None
        self.sources = set()
        self.per_second = {}
        self.on_section = None
        self.ts_first = None
        self.seq_first = None
        self.ssrc_first = None
        self.pat_history = []   # (t, tsid) whenever the PAT's TSID changes
        self.trace = None       # set to [] to record (t, seq, ts, ssrc, pids) per packet
        self.trace_limit = 400

    def add(self, data, addr, t):
        self.count += 1
        self.bytes += len(data)
        self.sources.add(addr[:2] if isinstance(addr, tuple) else addr)
        if self.first_t is None:
            self.first_t = t
        self.last_t = t
        sec = int(t - (self.t_ref or self.first_t))
        self.per_second[sec] = self.per_second.get(sec, 0) + 1
        self.sizes[len(data)] = self.sizes.get(len(data), 0) + 1
        h = parse_rtp(data)
        if not h:
            self.flags["bad"] += 1
            return
        self.ssrcs[h["ssrc"]] = self.ssrcs.get(h["ssrc"], 0) + 1
        self.pts.add(h["pt"])
        for k in ("ext", "pad", "marker"):
            if h[k]:
                self.flags[k] += 1
        if h["cc"]:
            self.flags["cc"] += 1
        if self.seq_first is None:
            self.seq_first, self.ts_first, self.ssrc_first = h["seq"], h["ts"], h["ssrc"]
        if self.seq_last is not None:
            d = (h["seq"] - self.seq_last) & 0xFFFF
            if d != 1:
                self.seq_gaps += 1
                if d < 0x8000:
                    self.seq_lost += d - 1
                if len(self.seq_jumps) < 20:
                    self.seq_jumps.append((round(t - (self.t_ref or 0), 3), self.seq_last, h["seq"]))
        self.seq_last = h["seq"]
        payload = data[h["start"]:h["end"]]
        if self.trace is not None and len(self.trace) < self.trace_limit:
            self.trace.append((t, h["seq"], h["ts"], h["ssrc"],
                               sorted({((payload[i + 1] & 0x1F) << 8) | payload[i + 2]
                                       for i in range(0, len(payload) - 187, 188)})))
        if len(payload) % 188:
            self.flags["non188"] += 1
        n = len(payload) // 188
        self.ts_per_rtp[n] = self.ts_per_rtp.get(n, 0) + 1
        self.ts_bytes += len(payload)
        for pid, pusi, cc, afc, body in ts_packets(payload):
            if pid is None:
                self.sync_errors += 1
                continue
            self.pid_count[pid] = self.pid_count.get(pid, 0) + 1
            if pid not in self.pid_first:
                self.pid_first[pid] = t
            self.pid_last[pid] = t
            if pusi and pid not in self.pusi_first:
                self.pusi_first[pid] = t
            if pusi and pid in self.video_pids and self.video_pusi_first is None:
                self.video_pusi_first = t
            if self.psi:
                for s in self.asm.push(pid, pusi, cc, body):
                    self._section(pid, s, t)

    def _section(self, pid, s, t):
        if pid == 0:
            pat = parse_pat(s)
            if pat and (not self.pat_history or self.pat_history[-1][1] != pat["tsid"]):
                self.pat_history.append((t, pat["tsid"]))
                # a re-tune on the same session brings a new PAT: follow its PMTs
                self.pmt_pids |= {p for n, p in pat["programs"].items() if n}
                self.asm.pids |= self.pmt_pids
            if pat and self.pat is None:
                self.pat = dict(pat, t=t)
        elif pid in self.pmt_pids:
            pmt = parse_pmt(s)
            if pmt and pmt["program"] not in self.pmts:
                self.pmts[pmt["program"]] = dict(pmt, pid=pid, t=t)
                for st, p in pmt["streams"]:
                    if st in VIDEO_TYPES:
                        self.video_pids.add(p)
        if self.on_section:
            self.on_section(pid, s, t)

    def ms(self, t):
        return None if t is None or self.t_ref is None else round((t - self.t_ref) * 1000, 1)

    def summary(self):
        dur = (self.last_t - self.first_t) if self.count > 1 else 0
        return {
            "packets": self.count, "bytes": self.bytes,
            "duration_s": round(dur, 3),
            "mbit_s": round(self.bytes * 8 / dur / 1e6, 3) if dur else None,
            "ts_mbit_s": round(self.ts_bytes * 8 / dur / 1e6, 3) if dur else None,
            "first_ms": self.ms(self.first_t),
            "ssrcs": {f"{k:08x}": v for k, v in self.ssrcs.items()},
            "pt": sorted(self.pts), "sizes": dict(sorted(self.sizes.items(), key=lambda x: -x[1])[:5]),
            "ts_per_rtp": self.ts_per_rtp, "flags": self.flags,
            "seq_gaps": self.seq_gaps, "seq_lost": self.seq_lost,
            "pids": dict(sorted(self.pid_count.items())),
            "sources": sorted(str(s) for s in self.sources),
            "tsid": self.pat["tsid"] if self.pat else None,
            "video_pids": sorted(self.video_pids),
            "sync_errors": self.sync_errors,
        }


class RtcpLog:
    def __init__(self, t_ref=None, keep=50):
        self.t_ref = t_ref
        self.packets = []   # (t, raw)
        self.keep = keep
        self.count = 0

    def add(self, data, addr, t):
        self.count += 1
        if len(self.packets) < self.keep:
            self.packets.append((t, data, addr))


def decode_rtcp(data):
    """Splits a compound RTCP packet; returns list of dicts."""
    out, i = [], 0
    while i + 4 <= len(data):
        b0, pt, ln = data[i], data[i + 1], struct.unpack("!H", data[i + 2:i + 4])[0]
        size = 4 * (ln + 1)
        p = data[i:i + size]
        d = {"pt": pt, "count": b0 & 0x1F, "len": size}
        if pt == 200 and len(p) >= 28:
            ssrc, ntp_s, ntp_f, rtp_ts, pc, oc = struct.unpack("!IIIIII", p[4:28])
            d.update(type="SR", ssrc=f"{ssrc:08x}", ntp=ntp_s + ntp_f / 2 ** 32, rtp_ts=rtp_ts,
                     packets=pc, octets=oc)
        elif pt == 202:
            d.update(type="SDES", raw=p[4:].hex())
            try:
                items, j = [], 8
                while j + 2 <= len(p) and p[j]:
                    items.append((p[j], p[j + 2:j + 2 + p[j + 1]].decode("latin-1")))
                    j += 2 + p[j + 1]
                d["items"] = items
            except Exception:
                pass
        elif pt == 204 and len(p) >= 12:
            ssrc = struct.unpack("!I", p[4:8])[0]
            name = p[8:12].decode("latin-1")
            rest = p[12:]
            txt = None
            if len(rest) >= 4:
                ident, slen = struct.unpack("!HH", rest[:4])
                txt = rest[4:4 + slen].decode("latin-1")
                d["app_ident"] = ident
            d.update(type="APP", subtype=b0 & 0x1F, ssrc=f"{ssrc:08x}", name=name, text=txt,
                     raw=rest[:80].hex())
        else:
            d.update(type=str(pt), raw=p[:40].hex())
        out.append(d)
        i += size
        if size <= 0:
            break
    return out


def receive(handlers, duration=None, until=None, deadline=None):
    """select() loop. handlers: {sock: callable(data, addr, t)}.

    Stops after `duration` seconds, at `deadline` (monotonic), or when
    until() returns true (checked after each batch)."""
    end = deadline if deadline is not None else now() + (duration or 0)
    socks = list(handlers)
    while True:
        left = end - now()
        if left <= 0:
            return False
        r, _, _ = select.select(socks, [], [], min(left, 0.05))
        for s in r:
            while True:
                try:
                    data, addr = s.recvfrom(65536)
                except (BlockingIOError, InterruptedError):
                    break
                handlers[s](data, addr, now())
        if until and until():
            return True


def drain(socks):
    n = 0
    for s in socks:
        while True:
            try:
                s.recvfrom(65536)
                n += 1
            except (BlockingIOError, InterruptedError, OSError):
                break
    return n


def stats_line(values, unit="ms"):
    v = [x for x in values if x is not None]
    if not v:
        return {"n": 0}
    return {"n": len(v), "median": round(statistics.median(v), 1), "min": round(min(v), 1),
            "max": round(max(v), 1),
            "p90": round(sorted(v)[max(0, int(round(0.9 * len(v))) - 1)], 1)}


def pause(seconds=0.5):
    time.sleep(seconds)
