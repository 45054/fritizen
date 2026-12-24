// SPDX-License-Identifier: GPL-3.0-or-later
//
// The subtitle pages of a teletext stream, from its page headers: a page whose
// header has the flag C6 is one (ETSI EN 300 706 clause 9.3.1.3). For each its
// national option (C12 to C14, the character set of its text) and whether it has
// carried text yet: many channels send such pages empty for hours. Nothing else
// of the teletext is decoded here; that is the page's decoder (js/teletext/ttx.js).
//
// EN 300 472 puts the data on a fixed grid, so a TS packet can be looked at by
// itself: the PES header with the data_identifier fills 46 bytes, a data unit
// has 46, and four of them make the 184 bytes of a TS packet.
'use strict';

const UNIT = 46;
const START_BOX = 0xd0;            // 0x0B with its parity bit, as it travels: a subtitle's text is in a box
const REV = new Uint8Array(256);

// A byte as it travels (bits reversed) -> the Hamming 8/4 value, 0xff for
// anything that is not an exact code word: a damaged header names no page.
const NIBBLE = new Uint8Array(256).fill(0xff);
for (let d = 0; d < 16; d++) {
  const d1 = d & 1;
  const d2 = (d >> 1) & 1;
  const d3 = (d >> 2) & 1;
  const d4 = d >> 3;
  const p1 = 1 ^ d1 ^ d3 ^ d4;
  const p2 = 1 ^ d1 ^ d2 ^ d4;
  const p3 = 1 ^ d1 ^ d2 ^ d3;
  const p4 = 1 ^ p1 ^ d1 ^ p2 ^ d2 ^ p3 ^ d3 ^ d4;
  NIBBLE[(p1 << 7) | (d1 << 6) | (p2 << 5) | (d2 << 4) | (p3 << 3) | (d3 << 2) | (p4 << 1) | d4] = d;
}
for (let i = 0; i < 256; i++) for (let k = 0; k < 8; k++) if (i & (1 << k)) REV[i] |= 128 >> k;

// The data unit at b[i]: a row with a letter in a box?
function boxedText(b, i) {
  let k = i + 6;
  while (k < i + UNIT && b[k] !== START_BOX) k++;
  for (k++; k < i + UNIT; k++) if ((REV[b[k]] & 0x7f) > 0x20) return true;
  return false;
}

class SubtitlePages {
  // max: at most so many pages
  constructor(max) {
    this.max = max;
    this.list = [];                    // [{ no (100..899), nat (0..7), text }] in the order they came
    this.open = [null, null, null, null, null, null, null, null];   // the page under reception per magazine, while it has no text
  }

  // Packets are missing, perhaps a header: the rows that follow may belong to another page.
  lost() { this.open.fill(null); }

  // The TS packet at b[o]. Returns true if there is something new: a page, or the first text of one.
  push(b, o) {
    if (b[o + 1] & 0x80) { this.lost(); return false; }   // marked as damaged
    if ((b[o + 3] & 0xf0) !== 0x10) return false;    // scrambled, or not a full payload
    let news = false;
    for (let i = o + 4 + (b[o + 1] & 0x40 ? UNIT : 0); i + UNIT <= o + 188; i += UNIT) {
      if ((b[i] !== 0x02 && b[i] !== 0x03) || b[i + 1] !== 0x2c) continue;
      const a1 = NIBBLE[b[i + 4]];
      const a2 = NIBBLE[b[i + 5]];
      if (a1 === 0xff || a2 === 0xff) continue;
      const mag = a1 & 7;
      if (a1 > 7 || a2 !== 0) {
        // a row of the page under reception (1 to 24; the packets above carry no text)
        const page = this.open[mag];
        if (page === null || ((a1 >> 3) | (a2 << 1)) > 24 || !boxedText(b, i)) continue;
        page.text = true;
        this.open[mag] = null;                       // nothing more to find out about it
        news = true;
        continue;
      }
      const control = NIBBLE[b[i + 13]];             // C11 to C14
      if (control !== 0xff && (control & 1)) this.open.fill(null);   // magazines in series: every page ends here
      this.open[mag] = null;
      const flags = NIBBLE[b[i + 11]];
      if (flags === 0xff || !(flags & 8)) continue;
      const units = NIBBLE[b[i + 6]];
      const tens = NIBBLE[b[i + 7]];
      if (units > 9 || tens > 9) continue;           // not a page a viewer can choose
      const no = (mag || 8) * 100 + tens * 10 + units;
      let page = null;
      for (let k = 0; k < this.list.length; k++) if (this.list[k].no === no) page = this.list[k];
      if (page === null) {
        if (this.list.length >= this.max || control === 0xff) continue;
        page = { no: no, nat: ((control >> 3) & 1) | ((control >> 1) & 2) | ((control << 1) & 4), text: false };
        this.list.push(page);
        news = true;
      }
      if (!page.text) this.open[mag] = page;
    }
    return news;
  }
}

module.exports = { SubtitlePages };
