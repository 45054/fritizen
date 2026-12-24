#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# What a recorded transport stream of the FRITZ!Box carries besides picture and sound:
# the PMT with its descriptors, teletext (pages, subtitle pages, timing of the carousel),
# DVB subtitles (decoded to pictures), the AIT, the tables' descriptors, radio text in MP2
# audio and the active format description in the video. Findings: docs/fritzbox.md section 8.
#
# usage: tsdata.py <file.ts>... [--out <dir>] [--pages 100,150] [--quiet-eit]
#   --out <dir>   write the first DVB subtitles as PNG files and every teletext page as JSON
#                 (<name>-ttx-<pid>.json, input of ttxhtml.py)
#   --pages       teletext pages to print as text (default 100)
# Times come from the PCR of the recording; a recording without a PCR PID uses the arrival
# times that record.py writes next to it (<file>.idx). Recordings are broadcasts: never
# commit them (fixtures/ is git-ignored).
import collections, json, os, struct, sys, zlib

# ---------------------------------------------------------------- transport stream
def packets(data):
    n = len(data) // 188
    for i in range(n):
        o = i * 188
        if data[o] != 0x47:
            continue
        b1, b2, b3 = data[o + 1], data[o + 2], data[o + 3]
        pid = ((b1 & 0x1F) << 8) | b2
        pusi = bool(b1 & 0x40)
        afc = (b3 >> 4) & 3
        scr = b3 >> 6
        p = o + 4
        pcr = None
        if afc & 2:
            al = data[p]
            if al >= 7 and data[p + 1] & 0x10:
                v = data[p + 2:p + 8]
                base = (v[0] << 25) | (v[1] << 17) | (v[2] << 9) | (v[3] << 1) | (v[4] >> 7)
                pcr = base / 90000.0
            p += 1 + al
        payload = data[p:o + 188] if (afc & 1) and p < o + 188 else b""
        yield i, pid, pusi, scr, payload, pcr


class SectionAsm:
    def __init__(self):
        self.buf = None

    def push(self, pusi, payload):
        out = []
        if not payload:
            return out
        if pusi:
            ptr = payload[0]
            if self.buf is not None:
                self.buf += payload[1:1 + ptr]
                out += self._drain(final=True)
            self.buf = bytearray(payload[1 + ptr:])
        elif self.buf is not None:
            self.buf += payload
        if self.buf is not None:
            out += self._drain()
        return out

    def _drain(self, final=False):
        out = []
        b = self.buf
        while len(b) >= 3:
            if b[0] == 0xFF:
                b = bytearray()
                break
            ln = 3 + (((b[1] & 0x0F) << 8) | b[2])
            if len(b) < ln:
                break
            out.append(bytes(b[:ln]))
            b = b[ln:]
        self.buf = b
        return out


class PesAsm:
    def __init__(self):
        self.buf = None
        self.idx = 0

    def push(self, idx, pusi, payload):
        done = None
        if pusi:
            if self.buf:
                done = (self.idx, bytes(self.buf))
            self.buf = bytearray(payload)
            self.idx = idx
        elif self.buf is not None:
            self.buf += payload
        return done

    def flush(self):
        if self.buf:
            return (self.idx, bytes(self.buf))
        return None


def pes_parse(b):
    if len(b) < 9 or b[0:3] != b"\x00\x00\x01":
        return None
    sid = b[3]
    hl = b[8]
    pts = None
    if b[7] & 0x80 and len(b) >= 14:
        pts = (((b[9] >> 1) & 7) << 30) | (b[10] << 22) | ((b[11] >> 1) << 15) | (b[12] << 7) | (b[13] >> 1)
        pts /= 90000.0
    return sid, pts, hl, b[9 + hl:]


# ---------------------------------------------------------------- descriptors
STREAM_TYPES = {0x01: "MPEG-1 video", 0x02: "MPEG-2 video", 0x03: "MPEG-1 audio", 0x04: "MPEG-2 audio",
                0x05: "private sections", 0x06: "PES private data", 0x0B: "DSM-CC U-N (carousel)",
                0x0C: "DSM-CC stream descriptors", 0x0D: "DSM-CC sections", 0x0F: "AAC ADTS",
                0x11: "AAC LATM", 0x1B: "H.264", 0x24: "HEVC", 0x86: "SCTE-35"}
DESC = {0x02: "video_stream", 0x03: "audio_stream", 0x05: "registration", 0x06: "data_stream_alignment",
        0x09: "CA", 0x0A: "ISO_639_language", 0x0E: "maximum_bitrate", 0x0F: "private_data_indicator",
        0x10: "smoothing_buffer", 0x11: "STD", 0x13: "carousel_identifier", 0x14: "association_tag",
        0x1C: "MPEG-4_audio", 0x28: "AVC_video", 0x2A: "AVC_timing_and_HRD",
        0x40: "network_name", 0x41: "service_list", 0x43: "satellite_delivery", 0x44: "cable_delivery",
        0x45: "VBI_data", 0x46: "VBI_teletext", 0x47: "bouquet_name", 0x48: "service",
        0x49: "country_availability", 0x4A: "linkage", 0x4B: "NVOD_reference", 0x4C: "time_shifted_service",
        0x4D: "short_event", 0x4E: "extended_event", 0x4F: "time_shifted_event", 0x50: "component",
        0x51: "mosaic", 0x52: "stream_identifier", 0x53: "CA_identifier", 0x54: "content",
        0x55: "parental_rating", 0x56: "teletext", 0x57: "telephone", 0x58: "local_time_offset",
        0x59: "subtitling", 0x5A: "terrestrial_delivery", 0x5B: "multilingual_network_name",
        0x5D: "multilingual_service_name", 0x5E: "multilingual_component", 0x5F: "private_data_specifier",
        0x60: "service_move", 0x61: "short_smoothing_buffer", 0x62: "frequency_list", 0x63: "partial_transport_stream",
        0x64: "data_broadcast", 0x65: "scrambling", 0x66: "data_broadcast_id", 0x69: "PDC",
        0x6A: "AC-3", 0x6B: "ancillary_data", 0x6C: "cell_list", 0x6F: "application_signalling",
        0x70: "adaptation_field_data", 0x71: "service_identifier", 0x72: "service_availability",
        0x73: "default_authority", 0x74: "related_content", 0x75: "TVA_id", 0x76: "content_identifier",
        0x79: "S2_satellite_delivery", 0x7A: "enhanced_AC-3", 0x7B: "DTS", 0x7C: "AAC", 0x7D: "XAIT_location",
        0x7E: "FTA_content_management", 0x7F: "extension", 0x83: "logical_channel (private)",
        0x82: "private 0x82", 0x87: "private 0x87"}
TTX_TYPES = {1: "initial page", 2: "subtitle page", 3: "additional information", 4: "programme schedule",
             5: "subtitle page, hearing impaired"}
ANC = [(0x01, "DVD-Video ancillary"), (0x02, "extended ancillary"), (0x04, "announcement switching"),
       (0x08, "DAB ancillary"), (0x10, "scale factor error check"), (0x20, "MPEG-4 ancillary"),
       (0x40, "RDS via UECP")]


def descs(b):
    out = []
    i = 0
    while i + 2 <= len(b):
        t, l = b[i], b[i + 1]
        out.append((t, bytes(b[i + 2:i + 2 + l])))
        i += 2 + l
    return out


def lang(b):
    try:
        return bytes(b[:3]).decode("latin1")
    except Exception:
        return "???"


def dvb_text(b):
    if not b:
        return ""
    enc = "iso8859-1"   # the default table is ISO 6937; latin-1 is close enough for a listing
    if b[0] < 0x20:
        c = b[0]
        if c == 0x15:
            enc = "utf-8"; b = b[1:]
        elif c == 0x10:
            enc = "iso8859-%d" % b[2]; b = b[3:]
        elif 1 <= c <= 0x0B:
            enc = "iso8859-%d" % (c + 4); b = b[1:]
        else:
            b = b[1:]
    b = bytes(x for x in b if not (0x80 <= x <= 0x9F) or enc == "utf-8")
    try:
        return b.decode(enc, "replace")
    except Exception:
        return b.decode("latin1", "replace")


def desc_text(t, d, stype=None):
    name = DESC.get(t, "tag 0x%02x" % t)
    extra = ""
    try:
        if t == 0x0A:
            extra = " ".join("%s type=%d" % (lang(d[k:]), d[k + 3]) for k in range(0, len(d) - 3, 4))
        elif t == 0x52:
            extra = "component_tag=0x%02x" % d[0]
        elif t == 0x56 or t == 0x46:
            parts = []
            for k in range(0, len(d) - 4, 5):
                mag = d[k + 3] & 7
                parts.append("%s %s page %d%02x" % (lang(d[k:]), TTX_TYPES.get(d[k + 3] >> 3, "type %d" % (d[k + 3] >> 3)),
                                                  mag or 8, d[k + 4]))
            extra = "; ".join(parts)
        elif t == 0x59:
            parts = []
            for k in range(0, len(d) - 7, 8):
                parts.append("%s subtitling_type=0x%02x composition_page=%d ancillary_page=%d" % (
                    lang(d[k:]), d[k + 3], (d[k + 4] << 8) | d[k + 5], (d[k + 6] << 8) | d[k + 7]))
            extra = "; ".join(parts)
        elif t == 0x45:
            parts = []
            i = 0
            while i + 2 <= len(d):
                sid, sl = d[i], d[i + 1]
                lines = ["%s%d" % ("f1 l" if d[i + 2 + k] & 0x20 else "f2 l", d[i + 2 + k] & 0x1F) for k in range(sl)] if sid in (1, 2, 4, 5, 6, 7) else []
                parts.append("%s(%s)" % ({1: "EBU teletext", 2: "inverted teletext", 4: "VPS", 5: "WSS", 6: "closed captioning", 7: "monochrome samples"}.get(sid, "service %d" % sid), ",".join(lines)))
                i += 2 + sl
            extra = " ".join(parts)
        elif t == 0x6B:
            extra = ", ".join(n for bit, n in ANC if d[0] & bit) + " (0x%02x)" % d[0]
        elif t == 0x6F:
            extra = " ".join("app_type=0x%04x ait_version=%d" % (((d[k] & 0x7F) << 8) | d[k + 1], d[k + 2] & 0x1F) for k in range(0, len(d) - 2, 3)) or "(all)"
        elif t == 0x66:
            extra = "data_broadcast_id=0x%04x %s" % ((d[0] << 8) | d[1], d[2:].hex())
        elif t == 0x13:
            extra = "carousel_id=0x%08x %s" % (struct.unpack(">I", d[:4])[0], d[4:].hex())
        elif t == 0x05:
            extra = repr(d[:4].decode("latin1")) + (" " + d[4:].hex() if len(d) > 4 else "")
        elif t == 0x7F:
            ext = d[0]
            if ext == 0x06:
                mix = d[1] >> 7
                cls = (d[1] >> 2) & 0x1F
                extra = "supplementary_audio mix_type=%d editorial=%s" % (mix, ["main", "audio description", "clean audio", "spoken subtitles"][cls] if cls < 4 else cls)
                if d[1] & 1 and len(d) >= 5:
                    extra += " lang=" + lang(d[2:])
            else:
                extra = "ext 0x%02x %s" % (ext, d[1:].hex())
        elif t == 0x28:
            extra = "profile=%d level=%d" % (d[0], d[2])
        elif t == 0x02:
            extra = d.hex()
        elif t == 0x03:
            extra = "layer=%d" % (4 - ((d[0] >> 4) & 3))
        elif t == 0x6A:
            extra = d.hex()
        elif t == 0x0E:
            extra = "%d kbit/s" % ((((d[0] & 0x3F) << 16) | (d[1] << 8) | d[2]) * 400 // 1000)
        elif t == 0x09:
            extra = "CA_system=0x%04x pid=%d" % ((d[0] << 8) | d[1], ((d[2] & 0x1F) << 8) | d[3])
        elif t == 0x7C:
            extra = "profile_level=0x%02x %s" % (d[0], d[1:].hex())
        else:
            extra = d.hex() if len(d) <= 24 else d[:24].hex() + "…"
    except Exception as e:
        extra = "(%s) %s" % (e, d.hex())
    return "%s[%s]" % (name, extra) if extra else name


# ---------------------------------------------------------------- teletext
def rev8(x):
    x = ((x & 0xF0) >> 4) | ((x & 0x0F) << 4)
    x = ((x & 0xCC) >> 2) | ((x & 0x33) << 2)
    x = ((x & 0xAA) >> 1) | ((x & 0x55) << 1)
    return x

REV = bytes(rev8(i) for i in range(256))


def _ham_tables():
    enc = {}
    for d in range(16):
        d1, d2, d3, d4 = d & 1, (d >> 1) & 1, (d >> 2) & 1, (d >> 3) & 1
        p1 = 1 ^ d1 ^ d3 ^ d4
        p2 = 1 ^ d1 ^ d2 ^ d4
        p3 = 1 ^ d1 ^ d2 ^ d3
        p4 = 1 ^ p1 ^ d1 ^ p2 ^ d2 ^ p3 ^ d3 ^ d4
        enc[d] = p1 | (d1 << 1) | (p2 << 2) | (d2 << 3) | (p3 << 4) | (d3 << 5) | (p4 << 6) | (d4 << 7)
    dec = [-1] * 256
    for d, e in enc.items():
        dec[e] = d
    soft = list(dec)
    for d, e in enc.items():
        for bit in range(8):
            if soft[e ^ (1 << bit)] < 0:
                soft[e ^ (1 << bit)] = d
    return dec, soft

HAM_STRICT, HAM = _ham_tables()
GERMAN = {0x23: "#", 0x24: "$", 0x40: "§", 0x5B: "Ä", 0x5C: "Ö", 0x5D: "Ü", 0x5E: "^", 0x5F: "_",
          0x60: "°", 0x7B: "ä", 0x7C: "ö", 0x7D: "ü", 0x7E: "ß", 0x7F: "■"}
ENGLISH = {0x23: "£", 0x24: "$", 0x40: "@", 0x5B: "←", 0x5C: "½", 0x5D: "→", 0x5E: "↑", 0x5F: "#",
           0x60: "—", 0x7B: "¼", 0x7C: "‖", 0x7D: "¾", 0x7E: "÷", 0x7F: "■"}


def odd_parity_ok(x):
    return bin(x).count("1") & 1 == 1


def ttx_row_text(row, national=1):
    """40 bytes (7 bit + parity, already in teletext bit order) -> text; mosaics as blocks."""
    sub = GERMAN if national == 1 else ENGLISH if national == 0 else GERMAN
    out = []
    mosaic = False
    for c in row:
        c &= 0x7F
        if c < 0x20:
            if c <= 0x07:
                mosaic = False
            elif 0x10 <= c <= 0x17:
                mosaic = True
            out.append(" ")
        elif mosaic and (c < 0x40 or c >= 0x60):
            out.append(" " if c == 0x20 else "▓")
        else:
            out.append(sub.get(c, chr(c)))
    return "".join(out)


class Teletext:
    def __init__(self):
        self.units = collections.Counter()       # data_unit_id
        self.data_ids = collections.Counter()
        self.lines = 0
        self.ham_bad = 0
        self.ham_n = 0
        self.par_bad = 0
        self.par_n = 0
        self.ycount = collections.Counter()      # packet numbers
        self.cur = {}                            # magazine -> open page dict
        self.pages = {}                          # (page, sub) -> latest complete page
        self.first_seen = {}                     # page number -> t
        self.seen_times = collections.defaultdict(list)   # page number -> [t]
        self.subtitle_events = []                # (t, pts, page, text rows)
        self.headers = 0
        self.bsd = []                            # 8/30 packets
        self.flags = collections.Counter()
        self.national = collections.Counter()
        self.pes = 0
        self.pes_sizes = collections.Counter()
        self.pts_first = None
        self.field_lines = collections.Counter()
        self.serial = collections.Counter()
        self.clock = []

    def feed_pes(self, t, pes):
        r = pes_parse(pes)
        if not r:
            return
        sid, pts, hl, data = r
        self.pes += 1
        self.pes_sizes[(len(pes), hl)] += 1
        if not data:
            return
        self.data_ids[data[0]] += 1
        i = 1
        while i + 2 <= len(data):
            uid, ul = data[i], data[i + 1]
            body = data[i + 2:i + 2 + ul]
            i += 2 + ul
            self.units[uid] += 1
            if uid in (0x02, 0x03) and ul == 0x2C and len(body) == 44:
                self.field_lines[(body[0] >> 5) & 1, body[0] & 0x1F] += 1
                self.line(t, pts, uid, body[2:].translate(REV))
        return

    def close(self, mag, t):
        pg = self.cur.pop(mag, None)
        if not pg:
            return
        key = (pg["page"], pg["sub"])
        self.pages[key] = pg
        if pg["subtitle"]:
            rows = [(y, ttx_row_text(r, pg["nat"]).rstrip()) for y, r in sorted(pg["rows"].items()) if 1 <= y <= 24]
            rows = [(y, s) for y, s in rows if s.strip()]
            self.subtitle_events.append((pg["t"], pg["pts"], pg["page"], rows))

    def line(self, t, pts, uid, b):
        self.lines += 1
        a1, a2 = HAM_STRICT[b[0]], HAM_STRICT[b[1]]
        self.ham_n += 2
        if a1 < 0 or a2 < 0:
            self.ham_bad += (a1 < 0) + (a2 < 0)
            a1, a2 = HAM[b[0]], HAM[b[1]]
            if a1 < 0 or a2 < 0:
                return
        mag = a1 & 7 or 8
        y = (a1 >> 3) | (a2 << 1)
        self.ycount[y] += 1
        d = b[2:]
        if y == 0:
            h = [HAM[x] for x in d[:8]]
            self.ham_n += 8
            self.ham_bad += sum(1 for x in d[:8] if HAM_STRICT[x] < 0)
            if min(h) < 0:
                return
            self.headers += 1
            serial = h[7] & 1
            self.serial[serial] += 1
            if serial:
                for m in list(self.cur):
                    self.close(m, t)
            else:
                self.close(mag, t)
            pno = "%d%X%X" % (mag, h[1], h[0])
            sub = h[2] | ((h[3] & 7) << 4) | (h[4] << 8) | ((h[5] & 3) << 12)
            flags = {"erase": bool(h[3] & 8), "newsflash": bool(h[5] & 4), "subtitle": bool(h[5] & 8),
                     "suppress_header": bool(h[6] & 1), "update": bool(h[6] & 2),
                     "interrupted": bool(h[6] & 4), "inhibit": bool(h[6] & 8)}
            nat = ((h[7] >> 3) & 1) | (((h[7] >> 2) & 1) << 1) | (((h[7] >> 1) & 1) << 2)
            if h[1] == 0xF and h[0] == 0xF:
                self.flags["time filling header (xFF)"] += 1
                self.clock.append((t, ttx_row_text(d[8:], nat)))
                return
            self.national[nat] += 1
            for k, v in flags.items():
                if v:
                    self.flags[k] += 1
            self.cur[mag] = {"page": pno, "sub": sub, "t": t, "pts": pts, "unit": uid, "nat": nat,
                             "subtitle": flags["subtitle"], "flags": flags, "rows": {0: bytes(d[8:])},
                             "extra": collections.Counter()}
            self.first_seen.setdefault(pno, t)
            self.seen_times[pno].append(t)
            self.par_n += 32
            self.par_bad += sum(1 for x in d[8:] if not odd_parity_ok(x))
        elif y <= 25:
            pg = self.cur.get(mag)
            if pg is not None:
                pg["rows"][y] = bytes(d)
                if y <= 24 and pg["page"][1] <= "9" and pg["page"][2] <= "9":
                    self.par_n += 40
                    self.par_bad += sum(1 for x in d if not odd_parity_ok(x))
        elif y in (26, 27, 28):
            pg = self.cur.get(mag)
            if pg is not None:
                dc = HAM[d[0]]
                pg["extra"]["X/%d/%d" % (y, dc)] += 1
                if y == 27 and dc == 0:
                    links = []
                    for k in range(6):
                        hh = [HAM[x] for x in d[1 + 6 * k:7 + 6 * k]]
                        if min(hh) < 0:
                            continue
                        if hh[0] == 0xF and hh[1] == 0xF:
                            continue            # no link in this place
                        m = (mag & 7) ^ ((hh[3] >> 3) | ((hh[5] >> 2) << 1))
                        links.append("%d%X%X" % (m or 8, hh[1], hh[0]))
                    pg["flof"] = links
        elif y == 30 and mag == 8:
            self.bsd.append((t, bytes(d)))
        # y == 29: magazine-wide enhancement; y == 31: independent data lines (counted above)

    def finish(self, t):
        for m in list(self.cur):
            self.close(m, t)


def page_text(pg):
    out = []
    for y in range(0, 25):
        r = pg["rows"].get(y)
        if r is None:
            out.append("")
        elif y == 0:
            out.append(" " * 8 + ttx_row_text(r, pg["nat"]))
        else:
            out.append(ttx_row_text(r, pg["nat"]))
    return "\n".join(s.rstrip() for s in out).rstrip("\n")


def bsd_text(d):
    dc = HAM[d[0]]
    if dc in (0, 1):
        h = [HAM[x] for x in d[1:7]]
        init = "%X%X%X" % ((h[3] >> 3) | ((h[5] >> 2) << 1) or 8, h[1], h[0]) if min(h) >= 0 else "?"
        ni = (REV[d[7]] << 8) | REV[d[8]]
        mjd = ((d[10] & 0x0F) - 1) * 10000 + ((d[11] >> 4) - 1) * 1000 + ((d[11] & 15) - 1) * 100 + ((d[12] >> 4) - 1) * 10 + ((d[12] & 15) - 1)
        utc = "%d%d:%d%d:%d%d" % ((d[13] >> 4) - 1, (d[13] & 15) - 1, (d[14] >> 4) - 1, (d[14] & 15) - 1, (d[15] >> 4) - 1, (d[15] & 15) - 1)
        off = d[9]
        return "format 1 (designation %d): initial page %s, network id 0x%04x, MJD %d, UTC %s, offset byte 0x%02x, status %r" % (
            dc, init, ni, mjd, utc, off, ttx_row_text(d[20:40]))
    if dc in (2, 3):
        return "format 2 (PDC, designation %d): status %r" % (dc, ttx_row_text(d[20:40]))
    return "designation %s" % dc


# ---------------------------------------------------------------- DVB subtitles (EN 300 743)
class BitReader:
    def __init__(self, b):
        self.b = b; self.pos = 0

    def bits(self, n):
        v = 0
        for _ in range(n):
            byte = self.b[self.pos >> 3] if (self.pos >> 3) < len(self.b) else 0
            v = (v << 1) | ((byte >> (7 - (self.pos & 7))) & 1)
            self.pos += 1
        return v

    def align(self):
        self.pos = (self.pos + 7) & ~7


def dvbsub_line_blocks(data):
    """pixel-data sub-block of one field -> list of lines (each a list of pixel codes)"""
    lines = [[]]
    i = 0
    n = len(data)
    while i < n:
        dt = data[i]; i += 1
        if dt == 0xF0:
            lines.append([])
        elif dt in (0x10, 0x11, 0x12):
            br = BitReader(data[i:])
            cur = lines[-1]
            if dt == 0x10:
                while True:
                    c = br.bits(2)
                    if c:
                        cur.append(c); continue
                    if br.bits(1):
                        run = br.bits(3) + 3; cur += [br.bits(2)] * run; continue
                    if br.bits(1):
                        cur.append(0); continue
                    s = br.bits(2)
                    if s == 0:
                        break
                    if s == 1:
                        cur += [0, 0]
                    elif s == 2:
                        run = br.bits(4) + 12; cur += [br.bits(2)] * run
                    else:
                        run = br.bits(8) + 29; cur += [br.bits(2)] * run
            elif dt == 0x11:
                while True:
                    c = br.bits(4)
                    if c:
                        cur.append(c); continue
                    if br.bits(1) == 0:
                        run = br.bits(3)
                        if run == 0:
                            break
                        cur += [0] * (run + 2); continue
                    if br.bits(1) == 0:
                        run = br.bits(2) + 4; cur += [br.bits(4)] * run; continue
                    s = br.bits(2)
                    if s == 0:
                        cur.append(0)
                    elif s == 1:
                        cur += [0, 0]
                    elif s == 2:
                        run = br.bits(4) + 9; cur += [br.bits(4)] * run
                    else:
                        run = br.bits(8) + 25; cur += [br.bits(4)] * run
            else:
                while True:
                    c = br.bits(8)
                    if c:
                        cur.append(c); continue
                    if br.bits(1) == 0:
                        run = br.bits(7)
                        if run == 0:
                            break
                        cur += [0] * run
                    else:
                        run = br.bits(7); cur += [br.bits(8)] * run
            br.align()
            i += br.pos >> 3
        elif dt in (0x20, 0x21, 0x22):
            i += {0x20: 2, 0x21: 4, 0x22: 16}[dt]
        else:
            break
    if lines and not lines[-1]:
        lines.pop()
    return lines


def ycbcr(y, cr, cb, t):
    if y == 0:
        return (0, 0, 0, 0)
    r = y + 1.402 * (cr - 128); g = y - 0.344136 * (cb - 128) - 0.714136 * (cr - 128); b = y + 1.772 * (cb - 128)
    c = lambda v: max(0, min(255, int(round(v))))
    return (c(r), c(g), c(b), 255 - t)


def png_rgba(path, w, h, rows, bg=(40, 40, 40)):
    raw = bytearray()
    for row in rows:
        raw.append(0)
        for (r, g, b, a) in row:
            raw += bytes(((r * a + bg[0] * (255 - a)) // 255, (g * a + bg[1] * (255 - a)) // 255, (b * a + bg[2] * (255 - a)) // 255))
    def chunk(tag, d):
        return struct.pack(">I", len(d)) + tag + d + struct.pack(">I", zlib.crc32(tag + d) & 0xFFFFFFFF)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) +
                chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b""))


class DvbSub:
    def __init__(self, out=None, name="sub"):
        self.out = out; self.name = name
        self.pes = 0
        self.segs = collections.Counter()
        self.dds = set()
        self.sets = []           # display sets: dict
        self.regions = {}; self.cluts = {}; self.objects = {}
        self.page = None
        self.bytes = 0
        self.rendered = 0
        self.pages = collections.Counter()

    def feed_pes(self, t, pes):
        r = pes_parse(pes)
        if not r:
            return
        sid, pts, hl, d = r
        self.pes += 1
        self.bytes += len(pes)
        if len(d) < 3 or d[0] != 0x20:
            self.segs["data_identifier 0x%02x" % (d[0] if d else 0)] += 1
            return
        i = 2
        cur = {"t": t, "pts": pts, "segs": [], "regions": [], "bytes": len(pes), "objbytes": 0}
        while i + 6 <= len(d) and d[i] == 0x0F:
            st = d[i + 1]; pid = (d[i + 2] << 8) | d[i + 3]; ln = (d[i + 4] << 8) | d[i + 5]
            body = d[i + 6:i + 6 + ln]
            i += 6 + ln
            self.segs[st] += 1
            self.pages[pid] += 1
            cur["segs"].append(st)
            if st == 0x14 and len(body) >= 5:
                self.dds.add(((body[1] << 8 | body[2]) + 1, (body[3] << 8 | body[4]) + 1, bool(body[0] & 8)))
                cur["dds"] = ((body[1] << 8 | body[2]) + 1, (body[3] << 8 | body[4]) + 1)
            elif st == 0x10 and len(body) >= 2:
                cur["timeout"] = body[0]; cur["state"] = (body[1] >> 2) & 3
                regs = []
                for k in range(2, len(body) - 5, 6):
                    regs.append((body[k], (body[k + 2] << 8) | body[k + 3], (body[k + 4] << 8) | body[k + 5]))
                cur["regions"] = regs
                if cur["state"] in (1, 2):
                    self.regions = {}; self.objects = {}
            elif st == 0x11 and len(body) >= 10:
                rid = body[0]
                reg = {"w": (body[2] << 8) | body[3], "h": (body[4] << 8) | body[5], "depth": (body[6] >> 2) & 7,
                       "clut": body[7], "objs": []}
                k = 10
                while k + 6 <= len(body):
                    oid = (body[k] << 8) | body[k + 1]; typ = body[k + 2] >> 6
                    x = ((body[k + 2] & 0x0F) << 8) | body[k + 3]; y = ((body[k + 4] & 0x0F) << 8) | body[k + 5]
                    k += 6
                    if typ in (1, 2):
                        k += 2
                    reg["objs"].append((oid, typ, x, y))
                self.regions[rid] = reg
            elif st == 0x12 and len(body) >= 2:
                cl = self.cluts.setdefault(body[0], {})
                k = 2
                while k + 2 <= len(body):
                    eid = body[k]; fl = body[k + 1]; k += 2
                    if fl & 1:
                        y, cr, cb, tt = body[k:k + 4]; k += 4
                    else:
                        v = (body[k] << 8) | body[k + 1]; k += 2
                        y = (v >> 10) << 2; cr = ((v >> 6) & 15) << 4; cb = ((v >> 2) & 15) << 4; tt = (v & 3) << 6
                    cl[eid] = ycbcr(y, cr, cb, tt)
            elif st == 0x13 and len(body) >= 3:
                oid = (body[0] << 8) | body[1]; method = (body[2] >> 2) & 3
                cur["objbytes"] += len(body)
                if method == 0 and len(body) >= 7:
                    tl = (body[3] << 8) | body[4]; bl = (body[5] << 8) | body[6]
                    self.objects[oid] = ("pix", body[7:7 + tl], body[7 + tl:7 + tl + bl])
                elif method == 1:
                    self.objects[oid] = ("chars", body[3:], b"")
                    cur["chars"] = True
                else:
                    self.objects[oid] = ("method %d" % method, b"", b"")
            elif st == 0x80:
                pass
        cur["nreg"] = len(cur["regions"])
        cur["regsize"] = [(self.regions[r[0]]["w"], self.regions[r[0]]["h"], self.regions[r[0]]["depth"]) for r in cur["regions"] if r[0] in self.regions]
        self.sets.append(cur)
        if self.out and cur["regions"] and self.rendered < 4:
            self.render(cur)

    def render(self, cur):
        w, h = cur.get("dds") or (sorted(self.dds)[-1][:2] if self.dds else (720, 576))
        ys = []
        canvas = {}
        for rid, rx, ry in cur["regions"]:
            reg = self.regions.get(rid)
            if not reg:
                continue
            clut = self.cluts.get(reg["clut"], {})
            for oid, typ, ox, oy in reg["objs"]:
                ob = self.objects.get(oid)
                if not ob or ob[0] != "pix":
                    continue
                top = dvbsub_line_blocks(ob[1]); bot = dvbsub_line_blocks(ob[2]) if ob[2] else top
                for n, ln in enumerate(top):
                    canvas[ry + oy + 2 * n] = (rx + ox, [clut.get(c, (255, 0, 255, 255)) for c in ln])
                for n, ln in enumerate(bot):
                    canvas[ry + oy + 2 * n + 1] = (rx + ox, [clut.get(c, (255, 0, 255, 255)) for c in ln])
        if not canvas:
            return
        y0, y1 = max(0, min(canvas) - 8), min(h, max(canvas) + 9)
        rows = []
        for y in range(y0, y1):
            row = [(0, 0, 0, 0)] * w
            if y in canvas:
                x, px = canvas[y]
                px = px[:max(0, w - x)]
                row[x:x + len(px)] = px
            rows.append(row)
        self.rendered += 1
        p = os.path.join(self.out, "%s-dvbsub-%d.png" % (self.name, self.rendered))
        png_rgba(p, w, y1 - y0, rows)
        cur["png"] = p


# ---------------------------------------------------------------- RDS in MPEG audio (UECP in the ancillary data)
MP2_KBIT = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384]
MP2_HZ = [44100, 48000, 32000]


class Mp2Rds:
    """Layer II frames end with their ancillary data: the last byte 0xFD, before it the
    length, before that the UECP bytes in reverse order."""
    def __init__(self):
        self.es = bytearray(); self.frames = 0; self.with_data = 0; self.uecp = bytearray()

    def feed_pes(self, t, pes):
        r = pes_parse(pes)
        if r:
            self.es += r[3]

    def finish(self):
        es = self.es; i = 0
        while i + 4 < len(es):
            if es[i] == 0xFF and (es[i + 1] & 0xFE) == 0xFC:
                bri = es[i + 2] >> 4; sfi = (es[i + 2] >> 2) & 3; pad = (es[i + 2] >> 1) & 1
                if 0 < bri < 15 and sfi < 3:
                    ln = 144 * MP2_KBIT[bri] * 1000 // MP2_HZ[sfi] + pad
                    f = es[i:i + ln]
                    if len(f) == ln:
                        self.frames += 1
                        if f[-1] == 0xFD and f[-2]:
                            self.with_data += 1
                            self.uecp += bytes(reversed(f[-2 - f[-2]:-2]))
                    i += ln
                    continue
            i += 1
        out = []; cur = None
        for b in self.uecp:
            if b == 0xFE:
                cur = bytearray()
            elif b == 0xFF and cur is not None:
                m = bytearray(); k = 0
                while k < len(cur):
                    if cur[k] == 0xFD and k + 1 < len(cur):
                        m.append(0xFD + cur[k + 1]); k += 2
                    else:
                        m.append(cur[k]); k += 1
                if len(m) > 5:
                    msg = m[4:4 + m[3]]
                    if msg and msg[0] == 0x0A:
                        out.append("radio text: " + bytes(x for x in msg[5:] if x >= 32).decode("latin1").strip())
                    elif msg and msg[0] == 0x02:
                        out.append("station name: " + bytes(msg[3:11]).decode("latin1"))
                    elif msg:
                        out.append("message element 0x%02x" % msg[0])
                cur = None
            elif cur is not None:
                cur.append(b)
        return out


# ---------------------------------------------------------------- main analysis
def analyze(path, out=None, want_pages=("100",), quiet_eit=False):
    data = open(path, "rb").read()
    name = os.path.splitext(os.path.basename(path))[0]
    P = print
    sec = collections.defaultdict(SectionAsm)
    pes = collections.defaultdict(PesAsm)
    count = collections.Counter()
    scrambled = collections.Counter()
    pat = {}
    pmts = {}
    pmt_pids = set()
    sdt = {}
    nit_descs = collections.Counter()
    nit_ts_descs = collections.Counter()
    nit_name = None
    lcn = {}
    eit_tables = collections.Counter()
    eit_desc = collections.Counter()
    eit_events = {}
    eit_examples = {}
    comp_types = collections.Counter()
    content_nibbles = collections.Counter()
    ratings = collections.Counter()
    tot = None
    ait = {}
    psi_pids = {0, 16, 17, 18, 20}
    roles = {}                 # pid -> role
    ttx = {}
    subs = {}
    rds = {}
    priv_sections = collections.defaultdict(collections.Counter)
    sect_pids = set()
    pes_first = {}
    t = 0.0
    pcr0 = None; pcr_last = None; pcr_pid = None
    pcr_idx0 = 0; pcr_idx_last = 0
    npk = len(data) // 188
    times = []

    # pass 1: PCR timeline
    for i, pid, pusi, scr, payload, pcr in packets(data):
        if pcr is not None:
            if pcr_pid is None:
                pcr_pid = pid
            if pid == pcr_pid:
                times.append((i, pcr))
    import bisect
    have_pcr = len(times) >= 2
    idxp = path + ".idx"
    if not have_pcr and os.path.exists(idxp):
        # arrival times written by the recorder: "<seconds> <byte offset>" per RTP packet
        times = []
        for ln in open(idxp):
            a, b = ln.split()
            times.append((int(b) // 188, float(a)))
    xs = [x[0] for x in times]
    ys = []
    wrap = 2 ** 33 / 90000.0
    for k, (_, p) in enumerate(times):
        ys.append(((p - times[0][1]) % wrap) if have_pcr else p - times[0][1])
    pcr_base = times[0][1] if have_pcr else None

    def tm(i):
        if len(xs) < 2:
            return 0.0
        k = bisect.bisect_right(xs, i) - 1
        k = max(0, min(k, len(xs) - 2))
        x0, x1 = xs[k], xs[k + 1]
        if x1 == x0:
            return ys[k]
        return ys[k] + (ys[k + 1] - ys[k]) * (i - x0) / (x1 - x0)
    total_dur = max(tm(npk), ys[-1] if ys else 0.0)
    P("timing: %s" % ("PCR of PID %s" % pcr_pid if have_pcr else "arrival times" if xs else "none"))

    for i, pid, pusi, scr, payload, pcr in packets(data):
        count[pid] += 1
        if scr:
            scrambled[pid] += 1
        t = tm(i)
        if pid in psi_pids or pid in pmt_pids or pid in sect_pids:
            for s in sec[pid].push(pusi, payload):
                tid = s[0]
                if pid == 0 and tid == 0:
                    for k in range(8, len(s) - 4, 4):
                        prog = (s[k] << 8) | s[k + 1]; pp = ((s[k + 2] & 0x1F) << 8) | s[k + 3]
                        if prog:
                            pat[prog] = pp; pmt_pids.add(pp)
                elif pid in pmt_pids and tid == 2:
                    prog = (s[3] << 8) | s[4]
                    if prog in pmts:
                        continue
                    pil = ((s[10] & 0x0F) << 8) | s[11]
                    pm = {"pcr": ((s[8] & 0x1F) << 8) | s[9], "descs": descs(s[12:12 + pil]), "streams": [], "pid": pid}
                    k = 12 + pil
                    while k + 5 <= len(s) - 4:
                        stype = s[k]; epid = ((s[k + 1] & 0x1F) << 8) | s[k + 2]; el = ((s[k + 3] & 0x0F) << 8) | s[k + 4]
                        dd = descs(s[k + 5:k + 5 + el])
                        pm["streams"].append((stype, epid, dd))
                        tags = [x[0] for x in dd]
                        if stype == 0x06 and (0x56 in tags or 0x46 in tags):
                            roles[epid] = "teletext"; ttx.setdefault(epid, Teletext())
                        elif stype == 0x06 and 0x59 in tags:
                            roles[epid] = "dvbsub"; subs.setdefault(epid, DvbSub(out, name))
                        elif stype == 0x06 and 0x45 in tags:
                            roles[epid] = "vbi"; ttx.setdefault(epid, Teletext())
                        elif stype in (0x05, 0x0B, 0x0C, 0x0D):
                            sect_pids.add(epid); roles[epid] = "sections"
                        elif stype in (0x01, 0x02, 0x1B, 0x24):
                            roles[epid] = "video"
                        elif stype in (0x03, 0x04, 0x0F, 0x11) or (stype == 6 and (0x6A in tags or 0x7A in tags)):
                            roles[epid] = "audio"
                            if stype in (3, 4) and any(tg == 0x6B and d and d[0] & 0x40 for tg, d in dd):
                                rds.setdefault(epid, Mp2Rds())
                        k += 5 + el
                    pmts[prog] = pm
                elif pid == 17 and tid == 0x42:
                    k = 11
                    while k + 5 <= len(s) - 4:
                        svc = (s[k] << 8) | s[k + 1]; dl = ((s[k + 3] & 0x0F) << 8) | s[k + 4]
                        e = sdt.setdefault(svc, {"flags": s[k + 2] & 3, "free_ca": (s[k + 3] >> 4) & 1, "descs": collections.Counter()})
                        for tg, d in descs(s[k + 5:k + 5 + dl]):
                            e["descs"][tg] += 1
                            if tg == 0x48 and len(d) > 3:
                                pl = d[1]; e["type"] = d[0]; e["provider"] = dvb_text(d[2:2 + pl]); e["name"] = dvb_text(d[3 + pl:3 + pl + d[2 + pl]])
                            elif tg not in (0x48,):
                                e.setdefault("other", {})[tg] = d
                        k += 5 + dl
                elif pid == 16 and tid in (0x40, 0x41):
                    nl = ((s[8] & 0x0F) << 8) | s[9]
                    for tg, d in descs(s[10:10 + nl]):
                        nit_descs[(tid, tg)] += 1
                        if tg == 0x40 and tid == 0x40:
                            nit_name = dvb_text(d)
                    k = 12 + nl
                    while k + 6 <= len(s) - 4:
                        tsid = (s[k] << 8) | s[k + 1]; dl = ((s[k + 4] & 0x0F) << 8) | s[k + 5]
                        for tg, d in descs(s[k + 6:k + 6 + dl]):
                            nit_ts_descs[(tid, tg)] += 1
                            if tg == 0x83:
                                for q in range(0, len(d) - 3, 4):
                                    lcn[(tsid, (d[q] << 8) | d[q + 1])] = ((d[q + 2] & 0x03) << 8) | d[q + 3]
                        k += 6 + dl
                elif pid == 18 and 0x4E <= tid <= 0x6F:
                    eit_tables[tid] += 1
                    svc = (s[3] << 8) | s[4]
                    k = 14
                    while k + 12 <= len(s) - 4:
                        eid = (s[k] << 8) | s[k + 1]; dl = ((s[k + 10] & 0x0F) << 8) | s[k + 11]
                        key = (svc, eid)
                        if key not in eit_events:
                            eit_events[key] = 1
                            for tg, d in descs(s[k + 12:k + 12 + dl]):
                                eit_desc[tg] += 1
                                if tg == 0x50 and len(d) >= 6:
                                    sc = d[0] & 0x0F; ct = d[1]
                                    comp_types[(sc, ct, lang(d[3:6]), dvb_text(d[6:]))] += 1
                                elif tg == 0x54:
                                    for q in range(0, len(d) - 1, 2):
                                        content_nibbles[d[q]] += 1
                                elif tg == 0x55:
                                    for q in range(0, len(d) - 3, 4):
                                        ratings[(lang(d[q:]), d[q + 3])] += 1
                                elif tg not in (0x4D, 0x4E) and tg not in eit_examples:
                                    eit_examples[tg] = d
                                if tg == 0x4E and len(d) > 5 and d[4] > 0 and "items" not in eit_examples:
                                    eit_examples["items"] = d
                        k += 12 + dl
                elif pid == 20 and tid == 0x73:
                    tot = s
                elif pid in sect_pids:
                    priv_sections[pid][tid] += 1
                    if tid == 0x74 and pid not in ait:
                        ait[pid] = s
        elif pid in ttx or pid in subs or pid in rds:
            done = pes[pid].push(i, pusi, payload)
            if done:
                (ttx.get(pid) or subs.get(pid) or rds.get(pid)).feed_pes(tm(done[0]), done[1])
        if pusi and pid not in pes_first and payload[:3] == b"\x00\x00\x01":
            pes_first[pid] = payload[3]
    for pid, a in pes.items():
        done = a.flush()
        if done:
            (ttx.get(pid) or subs.get(pid) or rds.get(pid)).feed_pes(tm(done[0]), done[1])
    for x in ttx.values():
        x.finish(total_dur)

    # ------------------------------------------------------------ report
    P("=" * 100)
    P("%s: %d packets, %.1f s (PCR on PID %s), %.2f Mbit/s" % (os.path.basename(path), npk, total_dur, pcr_pid, npk * 188 * 8 / total_dur / 1e6 if total_dur else 0))
    P("PAT: %d programmes; PMTs in the file: %s" % (len(pat), ", ".join("%d (PID %d)" % (p, pmts[p]["pid"]) for p in pmts)))
    for prog, pm in pmts.items():
        s = sdt.get(prog, {})
        P("\nProgramme %d %r provider %r service_type %s, PMT PID %d, PCR PID %d" % (prog, s.get("name"), s.get("provider"), s.get("type"), pm["pid"], pm["pcr"]))
        for tg, d in pm["descs"]:
            P("   programme descriptor: " + desc_text(tg, d))
        for stype, epid, dd in pm["streams"]:
            kb = count[epid] * 188 * 8 / total_dur / 1000 if total_dur else 0
            P("   PID %5d  type 0x%02x %-26s %8.1f kbit/s %s%s" % (epid, stype, STREAM_TYPES.get(stype, "?"), kb,
              "(not in the file) " if not count[epid] else "", "SCRAMBLED " if scrambled[epid] else ""))
            for tg, d in dd:
                P("              " + desc_text(tg, d, stype))
    listed = set()
    for pm in pmts.values():
        listed |= {x[1] for x in pm["streams"]} | {pm["pid"]}
    other = [p for p in sorted(count) if p not in listed and p not in psi_pids]
    if other:
        P("\nPIDs in the file that this PMT does not list: " + ", ".join("%d (%.1f kbit/s)" % (p, count[p] * 1504 / total_dur / 1000) for p in other))
    P("\nTables: " + ", ".join("PID %d %.1f kbit/s" % (p, count[p] * 1504 / total_dur / 1000) for p in sorted(psi_pids) if count[p]))

    # teletext
    for pid, x in ttx.items():
        P("\n--- Teletext PID %d: %d PES packets, %d teletext lines in %.1f s (%.1f lines/s), %.1f kbit/s" % (
            pid, x.pes, x.lines, total_dur, x.lines / total_dur if total_dur else 0, count[pid] * 1504 / total_dur / 1000 if total_dur else 0))
        P("    PES sizes (bytes, header_data_length): %s" % dict(x.pes_sizes.most_common(4)))
        P("    data_identifier: %s; data_unit_id: %s" % ({hex(k): v for k, v in x.data_ids.items()}, {hex(k): v for k, v in x.units.items()}))
        P("    VBI lines used (field, line): %s" % sorted(x.field_lines))
        P("    Hamming errors %d of %d bytes; parity errors %d of %d characters" % (x.ham_bad, x.ham_n, x.par_bad, x.par_n))
        P("    packet numbers: %s" % ", ".join("Y%d:%d" % (y, n) for y, n in sorted(x.ycount.items())))
        P("    page headers %d (magazine serial flag: %s), flags %s, national option %s" % (x.headers, dict(x.serial), dict(x.flags), dict(x.national)))
        nums = sorted(x.first_seen)
        dec = [p for p in nums if p[1] <= "9" and p[2] <= "9"]
        hexp = [p for p in nums if p not in dec]
        subs_n = collections.Counter(k[0] for k in x.pages)
        P("    distinct pages seen: %d displayable (%s … %s), %d with hex digits (%s)" % (len(dec), dec[0] if dec else "-", dec[-1] if dec else "-", len(hexp), " ".join(hexp[:24])))
        P("    pages with several subpages seen: %d; (page, subcode) pairs: %d" % (sum(1 for v in subs_n.values() if v > 1), len(x.pages)))
        if dec:
            fs = sorted(x.first_seen[p] for p in dec)
            marks = [1, 2, 5, 10, 15, 20, 30, 45, 60, 90, 120]
            P("    new displayable pages first seen by: " + ", ".join("%ds:%d" % (m, sum(1 for v in fs if v <= m)) for m in marks if m <= total_dur + 1))
            rep = []
            for p in dec:
                ts_ = x.seen_times[p]
                if len(ts_) >= 2:
                    rep += [b - a for a, b in zip(ts_, ts_[1:])]
            if rep:
                rep.sort()
                P("    repeat interval of a page header (pages seen twice or more): median %.1f s, min %.1f, max %.1f, n=%d" % (rep[len(rep) // 2], rep[0], rep[-1], len(rep)))
            for p in dict.fromkeys(("100",) + tuple(want_pages)):
                ts_ = x.seen_times.get(p)
                if ts_:
                    P("    page %s seen at: %s" % (p, " ".join("%.1f" % v for v in ts_[:20])))
        extra = collections.Counter()
        flof = 0
        for pg in x.pages.values():
            extra.update(pg["extra"].keys())
            flof += 1 if pg.get("flof") else 0
        P("    pages with enhancement packets: %s; pages with FLOF links (X/27/0): %d of %d" % (dict(extra), flof, len(x.pages)))
        if x.bsd:
            P("    8/30 broadcast service data: %d packets; %s" % (len(x.bsd), bsd_text(x.bsd[0][1])))
            f2 = [d for _, d in x.bsd if HAM[d[0]] in (2, 3)]
            if f2:
                P("    8/30 %s (%d packets)" % (bsd_text(f2[0]), len(f2)))
        if x.clock:
            P("    time filling headers: %d, e.g. %r" % (len(x.clock), x.clock[0][1]))
        if x.subtitle_events:
            P("    subtitle pages (header flag C6): %d transmissions on pages %s" % (len(x.subtitle_events), dict(collections.Counter(e[2] for e in x.subtitle_events))))
            for (tt, pts, pno, rows) in x.subtitle_events[:14]:
                P("      t=%6.2f pts-pcr=%s page %s: %s" % (tt, "%+.2f s" % (pts - pcr_base - tt) if (pts and pcr_base is not None) else "-", pno, " / ".join("r%d %s" % (y, s.strip()) for y, s in rows) or "(erase)"))
        for p in want_pages:
            cands = [pg for (pn, sb), pg in x.pages.items() if pn == p]
            if cands:
                pg = cands[0]
                P("    ---- page %s subcode %04x, flags %s, FLOF %s, rows %d ----" % (p, pg["sub"], [k for k, v in pg["flags"].items() if v], pg.get("flof"), len(pg["rows"])))
                for ln in page_text(pg).split("\n"):
                    P("    |" + ln)
        if out:
            dump = {}
            for (pn, sb), pg in x.pages.items():
                dump["%s/%04x" % (pn, sb)] = {"nat": pg["nat"], "flags": pg["flags"], "flof": pg.get("flof"),
                                              "rows": {str(y): r.hex() for y, r in pg["rows"].items()}, "t": pg["t"]}
            with open(os.path.join(out, "%s-ttx-%d.json" % (name, pid)), "w") as f:
                json.dump(dump, f)

    # dvb subtitles
    for pid, x in subs.items():
        P("\n--- DVB subtitles PID %d: %d PES packets, %d bytes in %.1f s (%.1f kbit/s on the wire)" % (pid, x.pes, x.bytes, total_dur, count[pid] * 1504 / total_dur / 1000 if total_dur else 0))
        names = {0x10: "page composition", 0x11: "region composition", 0x12: "CLUT definition", 0x13: "object data",
                 0x14: "display definition", 0x15: "disparity signalling", 0x16: "alternative CLUT", 0x80: "end of display set"}
        P("    segments: %s" % ", ".join("%s:%d" % (names.get(k, k if isinstance(k, str) else hex(k)), v) for k, v in x.segs.items()))
        P("    display definition (width, height, window): %s; page ids: %s" % (sorted(x.dds) or "none (720x576 implied)", dict(x.pages)))
        for s_ in x.sets[:30]:
            P("    t=%6.2f pts-pcr=%s state=%s timeout=%ss regions=%s sizes(w,h,depth code)=%s object bytes=%d%s%s" % (
                s_["t"], "%+.2f s" % (s_["pts"] - pcr_base - s_["t"]) if (s_["pts"] and pcr_base is not None) else "-", {0: "normal", 1: "acquisition", 2: "mode change"}.get(s_.get("state"), s_.get("state")),
                s_.get("timeout"), [(r[1], r[2]) for r in s_["regions"]], s_["regsize"], s_["objbytes"], " CHARACTER-CODED" if s_.get("chars") else "",
                " -> " + s_["png"] if s_.get("png") else ""))

    # radio text
    for pid, x in rds.items():
        msgs = x.finish()
        P("\n--- RDS in the MPEG audio of PID %d: %d frames, %d with ancillary data, %d bytes of UECP" % (pid, x.frames, x.with_data, len(x.uecp)))
        for m, n in collections.Counter(msgs).most_common(8):
            P("    %dx %s" % (n, m))

    # active format description in the video (a raw search; a code split over two packets is missed)
    import re as _re
    afd = collections.Counter()
    for m in _re.finditer(b"DTG1", data):
        q = m.end()
        if q + 1 < len(data) and data[q] & 0x40:
            afd[data[q + 1] & 0x0F] += 1
    if afd:
        P("\n--- Active format description (DTG1 user data in the video): %s" % dict(afd))

    # other section PIDs
    if priv_sections:
        P("\n--- Section PIDs of the PMT (types 0x05, 0x0B, 0x0C)")
        tn = {0x74: "AIT (application information)", 0x3B: "DSM-CC DSI/DII", 0x3C: "DSM-CC DDB (carousel data)", 0x3D: "DSM-CC stream descriptors", 0x3A: "DSM-CC MPE"}
        for pid, c in priv_sections.items():
            P("    PID %d: %s; %.1f kbit/s" % (pid, ", ".join("table 0x%02x %s x%d" % (k, tn.get(k, ""), v) for k, v in c.items()), count[pid] * 1504 / total_dur / 1000))
        for pid, s in ait.items():
            P("    AIT on PID %d: application_type 0x%04x" % (pid, (s[3] << 8) | s[4]))
            try:
                cl = ((s[8] & 0x0F) << 8) | s[9]
                k = 10 + cl
                al = ((s[k] & 0x0F) << 8) | s[k + 1]
                k += 2
                end = k + al
                while k + 9 <= end:
                    org = struct.unpack(">I", s[k:k + 4])[0]; app = (s[k + 4] << 8) | s[k + 5]; ctl = s[k + 6]
                    dl = ((s[k + 7] & 0x0F) << 8) | s[k + 8]
                    base = ""; loc = ""; nm = ""
                    for tg, d in descs(s[k + 9:k + 9 + dl]):
                        if tg == 0x02:      # transport protocol
                            proto = (d[0] << 8) | d[1]
                            if proto == 3 and len(d) > 4:
                                base = d[4:4 + d[3]].decode("latin1", "replace")
                            elif proto == 1:
                                base = "(object carousel)"
                        elif tg == 0x15:
                            loc = d.decode("latin1", "replace")
                        elif tg == 0x01 and len(d) > 4:
                            nm = d[4:4 + d[3]].decode("utf-8", "replace")
                    P("      org 0x%x app 0x%x control=%s name=%r url=%s%s" % (org, app, {1: "AUTOSTART", 2: "PRESENT", 3: "DESTROY", 4: "KILL", 7: "DISABLED"}.get(ctl, ctl), nm, base, loc))
                    k += 9 + dl
            except Exception as e:
                P("      (AIT parse: %s)" % e)

    # SI
    P("\n--- Service information")
    P("    NIT: network %r; network descriptors %s; per-transport-stream descriptors %s; logical channel numbers: %d" % (
        "(present)" if nit_name else None, {"0x%02x/%s" % (k[0], DESC.get(k[1], hex(k[1]))): v for k, v in nit_descs.items()},
        {"0x%02x/%s" % (k[0], DESC.get(k[1], hex(k[1]))): v for k, v in nit_ts_descs.items()}, len(lcn)))
    if lcn:
        own = sorted((n, svc) for (tsid, svc), n in lcn.items() if svc in sdt)
        P("    logical channel numbers of this multiplex's services: %s" % ", ".join("%d=%s" % (n, sdt[svc].get("name")) for n, svc in own))
        P("    all logical channel numbers in the NIT: %s" % " ".join(str(n) for n in sorted(lcn.values())))
    sd = collections.Counter()
    for e in sdt.values():
        sd.update(e["descs"].keys())
    P("    SDT: %d services; descriptors %s" % (len(sdt), {DESC.get(k, hex(k)): v for k, v in sd.items()}))
    for svc, e in sorted(sdt.items()):
        if e.get("other"):
            P("      service %d %r: %s" % (svc, e.get("name"), "; ".join(desc_text(tg, d) for tg, d in e["other"].items())))
    if tot:
        P("    TOT: " + "; ".join(desc_text(tg, d) for tg, d in descs(tot[10:-4])))
    if not quiet_eit:
        P("    EIT: tables %s; %d distinct events" % ({hex(k): v for k, v in sorted(eit_tables.items())}, len(eit_events)))
        P("    EIT event descriptors (events carrying each): %s" % {DESC.get(k, hex(k)): v for k, v in eit_desc.most_common()})
        sc_names = {1: "MPEG-2 video", 2: "MPEG-1 audio", 3: "teletext/subtitles", 4: "AC-3", 5: "H.264", 6: "HE-AAC", 7: "DTS", 9: "HEVC"}
        if comp_types:
            P("    component descriptors (stream_content, component_type, language, text): ")
            for (sc, ct, lg, tx), n in sorted(comp_types.items(), key=lambda kv: (kv[0][0], kv[0][1], -kv[1]))[:60]:
                P("       %-18s 0x%02x %s %-34r x%d" % (sc_names.get(sc, sc), ct, lg, tx, n))
        if content_nibbles:
            P("    content (genre) bytes: %s" % ", ".join("0x%02x:%d" % kv for kv in sorted(content_nibbles.items())))
        if ratings:
            P("    parental rating (country, value -> age = value+3): %s" % dict(ratings))
        for tg, d in eit_examples.items():
            if tg == "items":
                continue
            P("    example %s" % desc_text(tg, d))
    return {"ttx": ttx, "subs": subs, "rds": rds}


if __name__ == "__main__":
    args = sys.argv[1:]
    out = None; pages = ["100"]; quiet = False
    files = []
    while args:
        a = args.pop(0)
        if a == "--out":
            out = args.pop(0); os.makedirs(out, exist_ok=True)
        elif a == "--pages":
            pages = args.pop(0).split(",")
        elif a == "--quiet-eit":
            quiet = True
        else:
            files.append(a)
    for f in files:
        analyze(f, out, tuple(pages), quiet)
