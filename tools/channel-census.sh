#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# usage: tools/box-lock tools/channel-census.sh "<name>" "<url>"  -> one line: name|video|wxh|field order|audio list
# Probe depth can be raised for channels that need longer to show their PMT/first frames:
#   CENSUS_ANALYZE (microseconds, default 1500000), CENSUS_PROBESIZE (bytes, default 3000000),
#   CENSUS_TIMEOUT (seconds, default 14; keep it below BOX_LOCK_MAX)
name="$1"; url="$2"
out=$(timeout "${CENSUS_TIMEOUT:-14}" ffprobe -v fatal -rtsp_transport udp -analyzeduration "${CENSUS_ANALYZE:-1500000}" -probesize "${CENSUS_PROBESIZE:-3000000}" -show_entries 'stream=codec_type,codec_name,width,height,field_order' -of compact=p=0:nk=0 "$url" 2>/dev/null)
v=$(echo "$out" | grep 'codec_type=video' | head -1)
vc=$(echo "$v" | grep -o 'codec_name=[a-z0-9_]*' | cut -d= -f2)
w=$(echo "$v" | grep -o 'width=[0-9A-Z/]*' | cut -d= -f2); h=$(echo "$v" | grep -o 'height=[0-9A-Z/]*' | cut -d= -f2)
fo=$(echo "$v" | grep -o 'field_order=[a-z]*' | cut -d= -f2)
ac=$(echo "$out" | grep 'codec_type=audio' | grep -o 'codec_name=[a-z0-9_]*' | cut -d= -f2 | sort | uniq -c | awk '{printf "%s%sx%s", (NR>1?",":""), $2, $1}')
echo "${name}|${vc:-none}|${w:-?}x${h:-?}|${fo:-?}|${ac:-none}"
