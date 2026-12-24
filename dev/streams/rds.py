#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# RDS radio text in the audio of a recorded radio channel: UECP frames (the protocol between a
# broadcaster's studio and its RDS encoders) carried in the data stream elements of AAC
# (LATM/LOAS, stream type 0x11) or at the end of the MPEG Layer II frames (0x03, 0x04).
#
# usage: rds.py [--frames] [--tail] <file.ts>...
#   --frames   also print every UECP frame as hexadecimal, with the time in the recording
#   --tail     AAC only: also look for the data from the end of each audio frame, without parsing
#              the frame, and compare the result with the full parse
# Per recording: audio PID and codec, frames read, frames with RDS bytes, UECP frames and how many
# pass their CRC, the messages. Recordings are broadcasts: never commit them.
#
# AAC: a frame is a row of syntactic elements without lengths, so finding a data stream element
# means walking over the audio element before it, code by code. Only code lengths matter for that,
# not values. A walk is right when it meets ID_END less than one byte before the frame's end.
# The Huffman code lengths below are those of ISO/IEC 14496-3; they were derived from
# libavcodec/aactab.c of FFmpeg 7.1 (Copyright (c) 2005-2006 Oded Shimon, 2006-2007 Maxim
# Gavrilov; LGPL-2.1-or-later).
#
# Documents: UECP is RDS Forum SPB 490 (6.02 was read; since 2021 IEC 62106-10), its carriage in
# MPEG Layer II is ETSI TS 101 154 clause C.4.5. No document read gives the byte layout inside an
# AAC data stream element: that part is measured. Characters: IEC 62106-4 table 4. RadioText Plus:
# IEC 62106-6 annex A, content types also in ETSI TS 102 980 annex A.
import collections, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.dont_write_bytecode = True
from tsdata import MP2_HZ, MP2_KBIT, PesAsm, SectionAsm, descs, packets, pes_parse

RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350]


# ---------------------------------------------------------------- AAC tables
# One entry per codebook: scale factors first, then the spectral books 1-11. "NxL" is a run of N
# codes of L bits in ascending code order (the codes are canonical, so this defines them). The
# digits give, in the same order, what follows the code: the number of sign bits, plus 3 for each
# escape sequence (book 11 only). Books without digits carry the sign in the code.
BOOKS = [
    ("1x1 1x3 3x4 2x5 4x6 3x7 5x8 4x9 6x10 6x11 6x12 5x13 8x14 4x15 7x16 3x17 7x18 46x19",
     ""),
    ("1x1 8x5 24x7 24x9 8x10 16x11",
     ""),
    ("1x3 1x4 7x5 24x6 15x7 19x8 14x9",
     ""),
    ("1x1 4x4 2x5 6x6 3x7 5x8 15x9 15x10 8x11 9x12 3x13 3x14 5x15 2x16",
     "011112222232343311223232331221224334323244332333223243344233333344442233434443233"),
    ("10x4 6x5 9x7 21x8 8x9 14x10 11x11 2x12",
     "433331202222121144443333333333332222222222221111444444333333333433344422222243333"),
    ("1x1 4x4 4x5 4x7 12x8 12x9 12x10 18x11 10x12 4x13",
     ""),
    ("9x4 16x6 13x7 8x8 23x9 8x10 4x11",
     ""),
    ("1x1 2x3 1x4 4x6 5x7 10x8 14x9 15x10 8x11 4x12",
     "0112221122211222222221122212122222222211222222222222112222222222"),
    ("1x3 5x4 7x5 10x6 14x7 15x8 8x9 4x10",
     "2212120112222222221122222222221212222222121222222222221212222112"),
    ("1x1 2x3 1x4 4x6 3x7 8x8 11x9 20x10 31x11 38x12 32x13 14x14 4x15",
     "011222112221122222222112222222121222222221222222221222122221222211222222222222212221"
     "222222222222222222221221222222212222222222222221221222212222222222222222222222222222"
     "2"),
    ("3x4 8x5 14x6 17x7 25x8 31x9 41x10 22x11 8x12",
     "222211222221122220221122222222222212122222222222212122222222222222222212222212222222"
     "222222222212122222221222222122222222222222222121212222222222222221212221222122222212"
     "2"),
    ("2x4 6x5 7x6 16x7 59x8 55x9 95x10 43x11 6x12",
     "028112222221212222222112222222222222225555525121525555222225522555225255525225522215"
     "522221255225252222222522122222212222222222222212222222222242222224212222222222222222"
     "222222222222221222222222222222222122222222222222222222222222211222222222222222222222"
     "2222212212122212222211222212212112112"),
]
SWB_LONG = [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 88, 96, 108, 120, 132, 144,
            160, 176, 196, 216, 240, 264, 292, 320, 352, 384, 416, 448, 480, 512, 544, 576, 608,
            640, 672, 704, 736, 768, 800, 832, 864, 896, 928]
SWB = {48000: SWB_LONG + [1024], 44100: SWB_LONG + [1024], 32000: SWB_LONG + [960, 992, 1024]}
SWB_SHORT = [0, 4, 8, 12, 16, 20, 28, 36, 44, 56, 68, 80, 96, 112, 128]
PEEK = 19                      # the longest code (scale factors)


def lookup(runs, digits, escapes=False):
    """A table over the next PEEK bits: (code length + sign bits, escape sequences)."""
    out = []; i = 0
    for r in runs.split():
        n, l = map(int, r.split("x"))
        for _ in range(n):
            d = int(digits[i]) if digits else 0
            esc = d // 3 if escapes else 0             # 4, 5: one, 8: two (never more than 2 signs)
            out += [(l + d - 3 * esc, esc)] * (1 << (PEEK - l))
            i += 1
    assert len(out) == 1 << PEEK
    return out


class Unsupported(Exception):
    pass


class Bits:
    def __init__(self, b, pos=0):
        self.b = b; self.pos = pos; self.end = len(b) * 8

    def u(self, n):
        p = self.pos
        if p + n > self.end:
            raise ValueError("read past the end")
        q = p + n
        self.pos = q
        v = int.from_bytes(self.b[p >> 3:(q + 7) >> 3], "big")
        return (v >> (-q & 7)) & ((1 << n) - 1)

    def peek(self):
        p = self.pos
        v = int.from_bytes(self.b[p >> 3:(p >> 3) + 4].ljust(4, b"\0"), "big")
        return (v >> (32 - PEEK - (p & 7))) & ((1 << PEEK) - 1)

    def skip(self, n):
        self.pos += n
        if self.pos > self.end:
            raise ValueError("read past the end")


# ---------------------------------------------------------------- AAC frame walk
class AacWalk:
    """walk(frame) -> [(element id, tag, first bit, data)], data only for id 4 (DSE)."""
    tables = None

    def __init__(self, rate):
        if rate not in SWB:
            raise Unsupported("no scale factor bands for %d Hz" % rate)
        self.long = SWB[rate]
        if AacWalk.tables is None:
            AacWalk.tables = [lookup(*b, escapes=i == 11) for i, b in enumerate(BOOKS)]

    def ics_info(self, r):
        r.skip(1)
        seq = r.u(2)
        r.skip(1)
        if seq != 2:
            sfb = r.u(6)
            if r.u(1):
                raise ValueError("prediction in AAC-LC")
            if sfb >= len(self.long):
                raise ValueError("max_sfb")
            return False, sfb, [1]
        sfb = r.u(4)
        if sfb >= len(SWB_SHORT):
            raise ValueError("max_sfb")
        groups = [1]
        g = r.u(7)
        for i in range(6, -1, -1):
            if g >> i & 1:
                groups[-1] += 1
            else:
                groups.append(1)
        return True, sfb, groups

    def ics(self, r, info):
        r.skip(8)                                      # global_gain
        short, max_sfb, groups = info or self.ics_info(r)
        w = 3 if short else 5
        sections = []
        for g in groups:
            k = 0
            while k < max_sfb:
                cb = r.u(4); n = 0
                while True:
                    x = r.u(w); n += x
                    if x != (1 << w) - 1:
                        break
                if cb == 12 or n == 0 or k + n > max_sfb:
                    raise ValueError("section")
                sections.append((g, cb, k, k + n))
                k += n
        t = self.tables[0]
        noise = False
        for g, cb, a, b in sections:                   # scale_factor_data
            if cb:
                for _ in range(b - a):
                    if cb == 13 and not noise:
                        noise = True
                        r.skip(9)
                    else:
                        r.skip(t[r.peek()][0])
        if r.u(1):                                     # pulse_data
            if short:
                raise ValueError("pulse data in short blocks")
            n = r.u(2)
            r.skip(6 + 9 * (n + 1))
        if r.u(1):                                     # tns_data
            for _ in range(8 if short else 1):
                n = r.u(1 if short else 2)
                res = r.u(1) if n else 0
                for _ in range(n):
                    r.skip(4 if short else 6)
                    order = r.u(3 if short else 5)
                    if order:
                        r.skip(1)
                        r.skip(order * (3 + res - r.u(1)))
        if r.u(1):
            raise ValueError("gain control in AAC-LC")
        swb = SWB_SHORT if short else self.long
        for g, cb, a, b in sections:                   # spectral_data
            if cb == 0 or cb > 11:
                continue
            t = self.tables[cb]
            for _ in range((swb[b] - swb[a]) * g // (4 if cb < 5 else 2)):
                n, esc = t[r.peek()]
                r.skip(n)
                for _ in range(esc):
                    k = 4
                    while r.u(1):
                        k += 1
                    if k > 12:
                        raise ValueError("escape")
                    r.skip(k)

    def walk(self, frame):
        r = Bits(frame)
        out = []
        while True:
            at = r.pos
            el = r.u(3)
            if el == 7:
                if r.end - r.pos >= 8:
                    raise ValueError("%d bits after ID_END" % (r.end - r.pos))
                return out + [(7, 0, at, None)]
            tag = r.u(4); data = None
            if el in (0, 3):                           # SCE, LFE
                self.ics(r, None)
            elif el == 1:                              # CPE
                info = None
                if r.u(1):
                    info = self.ics_info(r)
                    if r.u(2) == 1:
                        r.skip(info[1] * len(info[2]))
                self.ics(r, info)
                self.ics(r, info)
            elif el == 4:                              # DSE
                data = read_dse(r)
            elif el == 6:                              # FIL: its length is where others have the tag
                n = tag
                if n == 15:
                    n += r.u(8) - 1
                r.skip(8 * n)
                tag = n
            else:
                raise ValueError("element %d (coupling channel or program config)" % el)
            out.append((el, tag, at, data))


def read_dse(r):
    align = r.u(1)
    n = r.u(8)
    if n == 255:
        n += r.u(8)
    if align:
        r.pos = (r.pos + 7) & ~7
    return bytes(r.u(8) for _ in range(n))


def tail_dses(frame):
    """Every reading of the frame's end as "DSE, perhaps FIL, ID_END, zero bits to the byte": the best
    that can be done without parsing the frame. It assumes what the recordings show (tag 0, no byte
    alignment, few bytes). -> [(first bit, tag, data)]"""
    out = []
    r = Bits(frame)
    for pad in range(8):
        end = r.end - pad - 3
        r.pos = end
        if r.u(3) != 7 or r.u(pad):
            continue
        stops = [end]
        for n in range(0, 270):                        # a fill element of n bytes before ID_END
            at = end - 8 * n - (15 if n >= 15 else 7)
            if at < 0:
                break
            r.pos = at
            if r.u(3) == 6 and (r.u(4) == n if n < 15 else r.u(4) == 15 and r.u(8) + 14 == n):
                stops.append(at)
        for stop in stops:
            for n in range(1, 65):
                at = stop - 8 * n - 16
                if at < 0:
                    break
                r.pos = at
                if r.u(8) == 0x80 and r.u(8) == n:     # ID_DSE, tag 0, no alignment; count
                    out.append((at, 0, r.u(8 * n).to_bytes(n, "big")))
    return out


# ---------------------------------------------------------------- LATM/LOAS (as service/lib/latm.js)
class Latm:
    """AAC frames out of LOAS: one program, one layer, audioMuxVersion 0, AAC-LC."""
    def __init__(self):
        self.buf = b""; self.rate = None; self.subs = 0; self.channels = 0
        self.lost = 0; self.bad = 0

    def config(self, r):
        if r.u(1):
            raise Unsupported("audioMuxVersion 1")
        if not r.u(1):
            raise Unsupported("allStreamsSameTimeFraming 0")
        self.subs = r.u(6) + 1
        if r.u(4) or r.u(3):
            raise Unsupported("several programs or layers")
        aot = r.u(5); sf = r.u(4); self.channels = r.u(4)
        if aot != 2 or sf >= len(RATES) or self.channels == 0:
            raise Unsupported("audio object type %d, rate index %d, channels %d" % (aot, sf, self.channels))
        self.rate = RATES[sf]
        if r.u(3):
            raise Unsupported("GASpecificConfig flags")
        if r.u(3):
            raise Unsupported("frameLengthType")
        r.skip(8)
        if r.u(1):                                     # otherData: stands after the frames, not needed
            while r.u(9) & 256:
                pass
        if r.u(1):
            r.skip(8)

    def feed(self, es):
        b = self.buf + es; i = 0; out = []
        while i + 3 <= len(b):
            if b[i] != 0x56 or b[i + 1] & 0xE0 != 0xE0:
                i += 1; self.lost += 1
                continue
            n = 3 + ((b[i + 1] & 0x1F) << 8 | b[i + 2])
            if i + n > len(b):
                break
            r = Bits(b[i + 3:i + n])
            i += n
            try:
                if not r.u(1):
                    self.config(r)
                if self.rate is None:
                    continue
                for _ in range(self.subs):
                    ln = 0
                    while True:
                        x = r.u(8); ln += x
                        if x != 255:
                            break
                    out.append(r.u(8 * ln).to_bytes(ln, "big"))
            except ValueError:
                self.bad += 1
        self.buf = b[i:]
        return out


# ---------------------------------------------------------------- UECP
# Basic RDS character set (IEC 62106-4 table 4 = EN 50067 figure E.1), 0x80-0xFF; 0xFF is not assigned.
EBU = ("áàéèíìóòúùÑÇŞß¡Ĳ" "âäêëîïôöûüñçşğıĳ" "ªα©‰Ğěňőπ€£$←↑→↓" "º¹²³±İńűµ¿÷°¼½¾§"
       "ÁÀÉÈÍÌÓÒÚÙŘČŠŽĐĿ" "ÂÄÊËÎÏÔÖÛÜřčšžđŀ" "ÃÅÆŒŷÝÕØÞŊŔĆŚŹŦð" "ãåæœŵýõøþŋŕćśźŧ\ufffd")
assert len(EBU) == 128
EBU_LOW = {0x0A: " ", 0x24: "¤", 0x5E: "―", 0x60: "‖", 0x7E: "¯"}     # where 0x20-0x7E is not ASCII
NAMES = {0x01: "PI", 0x02: "PS station name", 0x03: "TP/TA", 0x04: "DI/PTYI", 0x05: "M/S", 0x06: "PIN",
         0x07: "PTY", 0x0A: "RT radio text", 0x0D: "real time clock", 0x13: "AF", 0x14: "EON AF",
         0x19: "CT on/off", 0x1A: "slow labelling", 0x24: "free-format group", 0x25: "in-house data",
         0x2E: "linkage", 0x30: "TMC", 0x3E: "PTYN", 0x40: "ODA configuration",
         0x42: "ODA free-format group", 0x46: "ODA data"}
# Length of a message element: fixed, or the position of its length byte (MEL counts what follows it).
FIXED = {0x01: 5, 0x02: 11, 0x03: 4, 0x04: 4, 0x05: 4, 0x06: 5, 0x07: 4, 0x0D: 9, 0x19: 2, 0x1A: 4,
         0x24: 7, 0x25: 7, 0x2E: 5, 0x3E: 11, 0x40: 8, 0x42: 8}
MEL_AT = {0x0A: 3, 0x13: 3, 0x14: 3, 0x30: 1, 0x46: 1}
# RadioText Plus (RT+) marks up to two parts of the radio text, each with one of 64 content types.
RTPLUS_AID = 0x4BD7
RTPLUS = {1: "title", 2: "album", 3: "track number", 4: "artist", 5: "composition", 6: "movement",
          7: "conductor", 8: "composer", 9: "band", 10: "comment", 11: "genre", 12: "news",
          13: "local news", 14: "stock market", 15: "sport", 16: "lottery", 17: "horoscope",
          18: "daily diversion", 19: "health", 20: "event", 21: "scene", 22: "cinema", 23: "TV",
          24: "date and time", 25: "weather", 26: "traffic", 27: "alarm", 28: "advertisement",
          29: "URL", 30: "other information", 31: "station, short", 32: "station, long",
          33: "programme now", 34: "programme next", 35: "programme part", 36: "programme host",
          37: "editorial staff", 39: "homepage", 41: "phone, hotline", 42: "phone, studio",
          43: "phone, other", 44: "SMS, studio", 45: "SMS, other", 46: "e-mail, hotline",
          47: "e-mail, studio", 48: "e-mail, other", 49: "MMS, other", 50: "chat", 51: "chat centre",
          52: "vote question", 53: "vote centre", 59: "place", 60: "appointment", 61: "identifier",
          62: "purchase", 63: "get data"}


def rds_text(b):
    b = b.split(b"\r")[0]                               # 0x0D ends a text, 0x0A is a line break
    return "".join(EBU[c - 128] if c >= 128 else EBU_LOW.get(c, chr(c) if c >= 32 else "") for c in b).strip()


def crc16(b):
    c = 0xFFFF
    for x in b:
        c ^= x << 8
        for _ in range(8):
            c = (c << 1 ^ 0x1021 if c & 0x8000 else c << 1) & 0xFFFF
    return c ^ 0xFFFF


class Uecp:
    """A byte stream in chunks -> frames (time, address, sequence, message, how it failed or None)."""
    def __init__(self):
        self.cur = None; self.frames = []; self.stray = 0; self.cut = 0; self.t = 0; self.bytes = 0

    def gaps(self):
        """Breaks in the sequence numbers (1-255, 0 is "not used") of the good frames: lost frames,
        or repeated ones, which may keep their number."""
        q = [f[2] for f in self.frames if f[4] is None and f[2]]
        return sum(b != a % 255 + 1 for a, b in zip(q, q[1:]))

    def feed(self, t, data):
        self.bytes += len(data)
        for b in data:
            if b == 0xFE:
                self.cut += self.cur is not None       # a frame that never ended
                self.cur = bytearray(); self.t = t
            elif self.cur is None:
                self.stray += 1                        # before the first start, or between frames
            elif b == 0xFF:
                self.frames.append(self.check(bytes(self.cur)))
                self.cur = None
            else:
                self.cur.append(b)

    def check(self, raw):
        m = bytearray(); it = iter(raw)
        for b in it:                                   # 0xFD n stands for 0xFD + n, n = 0-2
            if b == 0xFD:
                b = 0xFD + next(it, 3)
                if b > 0xFF:
                    return self.t, 0, 0, raw, "stuffing"
            m.append(b)
        if len(m) < 6:
            return self.t, 0, 0, bytes(m), "short"
        why = None
        if len(m) != m[3] + 6:
            why = "length"
        elif crc16(m[:-2]) != (m[-2] << 8 | m[-1]):
            why = "CRC"
        return self.t, m[0] << 8 | m[1], m[2], bytes(m[4:-2]), why


def elements(m):
    """The message elements of one frame; an unknown one takes the rest, its length is not known."""
    while m:
        k = MEL_AT.get(m[0])
        n = FIXED.get(m[0], len(m)) if k is None else k + 1 + m[k] if k < len(m) else len(m)
        yield m[:n]
        m = m[n:]


class Messages:
    """Message elements as lines of text; RT+ needs the radio text before it."""
    def __init__(self):
        self.rt = None

    def line(self, m):
        c = m[0]
        if c == 0x0A and len(m) >= 4 and len(m) == 4 + m[3]:    # MEC DSN PSN MEL, flags, text
            if m[3] == 0 or m[3] == 1 and not m[4] & 0x60:
                self.rt = None
                return "radio text: emptied"
            self.rt = m[5:]
            return "radio text: %s" % rds_text(self.rt)
        if c == 0x02 and len(m) == 11:
            return "station name: %s" % rds_text(m[3:])
        if c == 0x46 and len(m) == 10 and (m[2] << 8 | m[3]) == RTPLUS_AID and not m[4] & 0x40:
            if m[4] & 3 == 3:                          # buffer configuration: remove all groups
                return "RT+: earlier tags withdrawn"
            return "RT+: " + self.rtplus(int.from_bytes(m[5:], "big"))
        return "element 0x%02x %s, %d bytes" % (c, NAMES.get(c, "(not known here)"), len(m))

    def rtplus(self, v):
        """37 bits: item toggle, item running, then twice type (6), start (6), length - 1 (6; 5)."""
        out = []
        for t, a, n in ((v >> 29 & 63, v >> 23 & 63, v >> 17 & 63), (v >> 11 & 63, v >> 5 & 63, v & 31)):
            if t:
                what = "(no radio text yet)" if self.rt is None else "'%s'" % rds_text(self.rt[a:a + n + 1])
                out.append("%s = %s" % (RTPLUS.get(t, "content type %d" % t), what))
        return "%s, item %srunning" % (", ".join(out) or "no tags", "" if v >> 35 & 1 else "not ")


# ---------------------------------------------------------------- one recording
def audio_streams(data):
    """[(PID, stream type, ancillary_data_identifier or None)] of every audio stream in the PMTs."""
    sec = collections.defaultdict(SectionAsm); pmts = {}; out = {}
    for i, pid, pusi, scr, payload, pcr in packets(data):
        if pid != 0 and pid not in pmts:
            continue
        for s in sec[pid].push(pusi, payload):
            if pid == 0 and s[0] == 0:
                for k in range(8, len(s) - 4, 4):
                    if s[k] | s[k + 1]:
                        pmts[(s[k + 2] & 31) << 8 | s[k + 3]] = 1
            elif pid and s[0] == 2:
                k = 12 + ((s[10] & 15) << 8 | s[11])
                while k + 5 <= len(s) - 4:
                    n = (s[k + 3] & 15) << 8 | s[k + 4]
                    if s[k] in (0x03, 0x04, 0x11):
                        anc = [d[0] for t, d in descs(s[k + 5:k + 5 + n]) if t == 0x6B and d]
                        out[(s[k + 1] & 31) << 8 | s[k + 2]] = (s[k], anc[0] if anc else None)
                    k += 5 + n
    return [(p,) + out[p] for p in sorted(out)]


def pes_payloads(data, want):
    """(seconds, elementary stream bytes) of one PID; the time is that of the PES, from its PTS."""
    asm = PesAsm(); t0 = None; t = 0.0; done = []
    for i, pid, pusi, scr, payload, pcr in packets(data):
        if pid == want and payload:
            r = asm.push(i, pusi, payload)
            if r:
                done.append(r[1])
    r = asm.flush()
    for b in done + ([r[1]] if r else []):
        p = pes_parse(b)
        if p:
            if p[1] is not None:
                t0 = p[1] if t0 is None else t0
                t = (p[1] - t0) % (2 ** 33 / 90000.0)
            yield t, p[3]


def mp2_frames(es):
    """Layer II frames of (time, bytes) chunks, complete ones only."""
    buf = bytearray()
    for t, b in es:
        buf += b
        i = 0
        while i + 4 <= len(buf):
            if buf[i] == 0xFF and buf[i + 1] & 0xFE == 0xFC:
                br = buf[i + 2] >> 4; sf = buf[i + 2] >> 2 & 3
                if 0 < br < 15 and sf < 3:
                    n = 144 * MP2_KBIT[br] * 1000 // MP2_HZ[sf] + (buf[i + 2] >> 1 & 1)
                    if i + n > len(buf):
                        break
                    yield t, bytes(buf[i:i + n])
                    i += n
                    continue
            i += 1
        del buf[:i]


def do_mp2(es, uecp):
    n = ready = used = 0
    for t, f in mp2_frames(es):
        n += 1
        if f[-1] == 0xFD:                              # UECP_data_sync; before it length, data reversed
            ready += 1
            k = f[-2]
            if 0 < k < len(f) - 6:
                used += 1
                uecp.feed(t, f[-3:-3 - k:-1])
    print("  frames: %d read, %d with the UECP sync byte, %d with RDS bytes" % (n, ready, used))


def do_aac(es, uecp, tail, anc_id):
    # MPEG-4 ancillary data (TS 101 154 C.5.2) starts with 0xBC. So may a piece of a UECP frame: unless
    # the descriptor announces such data, only its well-known empty form counts as that.
    def is_mpeg4_ancillary(d):
        return d == b"\xbc\xc0\x00" or d[:1] == b"\xbc" and bool((anc_id or 0) & 0x20)

    latm = Latm(); walk = None
    n = used = 0
    layouts = collections.Counter(); kinds = collections.Counter(); errors = collections.Counter()
    t_uecp = Uecp(); cmp_ = collections.Counter()
    for t, b in es:
        for f in latm.feed(b):
            n += 1
            walk = walk or AacWalk(latm.rate)
            try:
                els = walk.walk(f)
            except ValueError as e:
                errors[str(e)] += 1
                continue
            layouts[" ".join({0: "SCE", 1: "CPE", 3: "LFE", 4: "DSE", 6: "FIL", 7: "END"}[e[0]] for e in els)] += 1
            rds = []
            for el, tag, at, d in els:
                if el == 4:
                    anc = is_mpeg4_ancillary(d)
                    kinds["tag %d %s" % (tag, "empty" if not d else "MPEG-4 ancillary data " + d.hex() if anc else "RDS")] += 1
                    if d and not anc:
                        rds.append((at, tag, d))
            used += bool(rds)
            for _, _, d in rds:
                uecp.feed(t, d)
            if tail:
                c = tail_dses(f)
                real = [(at, tag, d) for el, tag, at, d in els if el == 4 and d]
                cmp_["elements found"] += sum(x in c for x in real)
                cmp_["missed"] += sum(x not in c for x in real)
                cmp_["false readings"] += sum(x not in real for x in c)
                for x in c:
                    if not is_mpeg4_ancillary(x[2]):
                        t_uecp.feed(t, x[2])
    print("  AAC-LC in LATM, %s Hz, %d channels; bytes without LOAS sync %d, bad LOAS elements %d"
          % (latm.rate, latm.channels, latm.lost, latm.bad))
    print("  frames: %d read, %d parsed to their last byte, %d with RDS bytes" % (n, sum(layouts.values()), used))
    for e, k in errors.most_common():
        print("    parse error %dx: %s" % (k, e))
    print("  elements per frame: " + ", ".join("%s %dx" % x for x in layouts.most_common()))
    print("  data stream elements: " + (", ".join("%s %dx" % x for x in kinds.most_common()) or "none"))
    if tail:
        print("  from the end: " + ", ".join("%s %d" % x for x in cmp_.items()))
        ok = sum(f[4] is None for f in t_uecp.frames)
        print("    UECP from the end alone: %d frames, %d pass the CRC" % (len(t_uecp.frames), ok))


def analyze(path, show, tail):
    data = open(path, "rb").read()
    print("\n%s" % os.path.basename(path))
    streams = audio_streams(data)
    if not streams:
        print("  no MPEG or AAC LATM audio in the PMTs")
    for pid, st, anc in streams:
        print("  PID %d, type 0x%02x %s, ancillary data descriptor %s" % (
            pid, st, "AAC LATM" if st == 0x11 else "MPEG Layer II",
            "absent" if anc is None else "0x%02x%s" % (anc, " (RDS via UECP)" if anc & 0x40 else "")))
        u = Uecp()
        try:
            if st == 0x11:
                do_aac(pes_payloads(data, pid), u, tail, anc)
            else:
                do_mp2(pes_payloads(data, pid), u)
        except Unsupported as e:
            print("  not supported: %s" % e)
        why = collections.Counter(f[4] for f in u.frames)
        print("  UECP: %d bytes, %d frames, %d pass the CRC%s; bytes outside frames %d, frames cut by a new start %d, breaks in the sequence numbers %d%s" % (
            u.bytes, len(u.frames), why.pop(None, 0), "".join(", %d fail (%s)" % (k, w) for w, k in why.items()),
            u.stray, u.cut, u.gaps(), ", one unfinished at the end" if u.cur is not None else ""))
        msgs = Messages()
        got = collections.Counter(msgs.line(e) for f in u.frames if f[4] is None for e in elements(f[3]))
        for m, k in got.items():
            print("    %3dx %s" % (k, m))
        if show:
            for t, adr, seq, m, bad in u.frames:
                print("    %7.2f s  address %04x  sequence %3d  %s%s" % (t, adr, seq, m.hex(" "), "  [%s]" % bad if bad else ""))


if __name__ == "__main__":
    args = sys.argv[1:]
    files = [a for a in args if not a.startswith("--")]
    if not files or set(args) - set(files) - {"--frames", "--tail"}:
        sys.exit("usage: rds.py [--frames] [--tail] <file.ts>...")
    for p in files:
        analyze(p, "--frames" in args, "--tail" in args)
