#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# A decoded teletext page (from the JSON that tsdata.py --out writes) as an HTML page, drawn
# as a level 1 decoder would: colours, mosaics, double height, held mosaics, concealed text
# left out. A picture of it: tools/screenshot.sh <out.html> <out.png> 960 1000
# usage: ttxhtml.py <dump.json> <page> <out.html> [font.woff2]
import html, json, sys
sys.path.insert(0, __import__("os").path.dirname(__import__("os").path.abspath(__file__)))
from tsdata import GERMAN, ENGLISH

COL = ["#000", "#f00", "#0f0", "#ff0", "#00f", "#f0f", "#0ff", "#fff"]
CW, CH = 24, 40


def render(pg):
    sub = GERMAN if pg["nat"] == 1 else ENGLISH
    cells = []
    skip = False
    for y in range(25):
        if skip:
            skip = False
            continue
        hexrow = pg["rows"].get(str(y))
        if hexrow is None:
            continue
        row = bytes.fromhex(hexrow)
        if y == 0:
            row = b"\x20" * 8 + row
        fg, bg, mosaic, sep, hold, dbl, conceal = 7, 0, False, False, False, False, False
        held = (0x20, False)
        rowdbl = False
        for x, c in enumerate(row[:40]):
            c &= 0x7F
            ch = " "; bits = None; this_sep = sep
            if c < 0x20:
                # set-at codes
                if c == 0x0C:
                    dbl = False; held = (0x20, False)
                elif c == 0x18:
                    conceal = True
                elif c == 0x19:
                    sep = False
                elif c == 0x1A:
                    sep = True
                elif c == 0x1C:
                    bg = 0
                elif c == 0x1D:
                    bg = fg
                elif c == 0x1E:
                    hold = True
                if hold and mosaic:
                    bits, this_sep = held
                cell_fg, cell_bg, cell_dbl = fg, bg, dbl
                # set-after codes
                if c <= 0x07:
                    fg = c; mosaic = False; conceal = False; held = (0x20, False)
                elif 0x10 <= c <= 0x17:
                    fg = c - 0x10; mosaic = True; conceal = False
                elif c == 0x0D:
                    dbl = True; rowdbl = True; held = (0x20, False)
                elif c == 0x1F:
                    hold = False
            else:
                cell_fg, cell_bg, cell_dbl = fg, bg, dbl
                if mosaic and (c < 0x40 or c >= 0x60):
                    bits = c; held = (c, sep)
                else:
                    ch = sub.get(c, chr(c))
            if conceal:
                ch = " "; bits = None
            cells.append((x, y, cell_fg, cell_bg, cell_dbl, ch, bits, this_sep))
        skip = rowdbl
    out = []
    for x, y, fg, bg, dbl, ch, bits, sep in cells:
        h = CH * (2 if dbl else 1)
        st = "left:%dpx;top:%dpx;width:%dpx;height:%dpx;background:%s;color:%s" % (x * CW, y * CH, CW, h, COL[bg], COL[fg])
        if bits is not None and bits != 0x20:
            inner = []
            m = [(0, 0, 1), (1, 0, 2), (0, 1, 4), (1, 1, 8), (0, 2, 16), (1, 2, 64)]
            hh = [h * 3 // 10, h * 4 // 10, h - h * 3 // 10 - h * 4 // 10]
            tops = [0, hh[0], hh[0] + hh[1]]
            for mx, my, bit in m:
                if bits & bit:
                    g = 3 if sep else 0
                    inner.append('<i style="left:%dpx;top:%dpx;width:%dpx;height:%dpx;background:%s"></i>' % (
                        mx * CW // 2 + g, tops[my] + g, CW // 2 - g, hh[my] - g, COL[fg]))
            out.append('<b style="%s">%s</b>' % (st, "".join(inner)))
        elif ch != " ":
            out.append('<b style="%s%s">%s</b>' % (st, ";line-height:%dpx" % CH + (";transform:scaleY(2);transform-origin:top" if dbl else ""), html.escape(ch)))
            if dbl:
                out.append('<b style="left:%dpx;top:%dpx;width:%dpx;height:%dpx;background:%s;z-index:-1"></b>' % (x * CW, y * CH, CW, h, COL[bg]))
        elif bg:
            out.append('<b style="%s"></b>' % st)
    return "".join(out)


if __name__ == "__main__":
    dump = json.load(open(sys.argv[1]))
    want = sys.argv[2]
    keys = [k for k in dump if k.split("/")[0] == want]
    if not keys:
        raise SystemExit("page %s not in the dump (pages: %d)" % (want, len(dump)))
    key = max(keys, key=lambda k: len(dump[k]["rows"]))
    font = sys.argv[4] if len(sys.argv) > 4 else ""
    page = """<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:T;src:url("file://%s")}
html,body{margin:0;background:#000}
#p{position:relative;width:%dpx;height:%dpx;background:#000;font:500 32px/40px T,monospace;isolation:isolate}
b{position:absolute;font-weight:500;text-align:center;overflow:visible;white-space:pre}
i{position:absolute}
</style><div id="p">%s</div>""" % (font, 40 * CW, 25 * CH, render(dump[key]))
    open(sys.argv[3], "w").write(page)
    print(key, "rows", len(dump[key]["rows"]))
