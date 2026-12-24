// SPDX-License-Identifier: GPL-3.0-or-later
//
// Whether a DVB subtitle service (ETSI EN 300 743) has shown anything yet: a
// page composition segment that lists a region. Many channels send none for
// hours. Nothing else of the subtitles is decoded here; that is the page's
// decoder (js/dvbsub/dvbsub.js).
//
// The display set begins with the display definition and the page composition,
// so the first TS packet of a PES tells it.
'use strict';

// The TS packet at b[o], the first one of a PES. -> the page ids of the
// compositions in it that show something ([] for most packets).
function shownPages(b, o) {
  const out = [];
  if ((b[o + 3] & 0xd0) !== 0x10) return out;        // scrambled, or no payload
  const end = o + 188;
  let p = o + 4;
  if (b[o + 3] & 0x20) p += 1 + b[p];
  if (p + 9 > end || b[p] || b[p + 1] || b[p + 2] !== 1 || b[p + 3] !== 0xbd) return out;
  p += 9 + b[p + 8];
  if (p + 2 > end || b[p] !== 0x20 || b[p + 1] !== 0) return out;
  p += 2;
  while (p + 6 <= end && b[p] === 0x0f) {
    const len = (b[p + 4] << 8) | b[p + 5];
    if (b[p + 1] === 0x10 && len > 2) out.push((b[p + 2] << 8) | b[p + 3]);
    p += 6 + len;
  }
  return out;
}

module.exports = { shownPages };
