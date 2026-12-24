#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# usage: tools/capture.sh <channel name> <slug> [seconds=20]
#
# Records a short, unmodified MPEG transport stream from the FRITZ!Box and extracts the
# elementary streams next to it. Output goes to $FIXTURES_DIR (default <repo root>/fixtures):
#   <slug>.ts            the byte stream of 188-byte TS packets exactly as the box sent them
#   <slug>.ffprobe.txt   ffprobe stream listing of the .ts
#   <slug>.check.txt     sync/alignment check and packet count per PID
#   <slug>.h264 | .m2v   video elementary stream (Annex-B H.264 / MPEG-2 ES)
#   <slug>.aN.mp2|.ac3|.eac3|.aac|.latm   audio tracks (N = audio ordinal, 0-based)
#
# Why not "ffmpeg -c copy": ffmpeg's RTSP input hands over demuxed packets; re-muxing them
# regenerates PAT/PMT and drops SDT/EIT/NIT/TDT (PIDs 16, 17, 18, 20). So the capture is a
# tiny RTSP client (embedded below) that writes the RTP payloads (RTP/MP2T, payload type 33)
# unchanged. Stream tuning goes through tools/box-lock; only the network part holds the lock.
#
# Recordings are broadcasts: never commit them (fixtures/* is git-ignored).
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
BOX=${BOX:-192.168.178.1}
FIXTURES_DIR=${FIXTURES_DIR:-$ROOT/fixtures}

if [ $# -lt 2 ] || [ $# -gt 3 ]; then
  echo "usage: tools/capture.sh <channel name> <slug> [seconds=20]" >&2
  exit 2
fi
name=$1; slug=$2; secs=${3:-20}
case $slug in */*|"") echo "bad slug" >&2; exit 2;; esac
[ "$secs" -ge 1 ] && [ "$secs" -le 30 ] || { echo "seconds must be 1..30" >&2; exit 2; }

read -r -d '' PY <<'PYEOF' || true
import os, re, signal, socket, sys, time

def rtsp_capture(url, out, secs):
    m = re.match(r'rtsp://([^:/]+)(?::(\d+))?(/.*)$', url)
    host, port, path = m.group(1), int(m.group(2) or 554), m.group(3)
    ctrl = socket.create_connection((host, port), timeout=10)
    ctrl.settimeout(10)
    cseq = [0]
    sess = [None]

    def request(method, target, headers=()):
        cseq[0] += 1
        lines = ["%s %s RTSP/1.0" % (method, target), "CSeq: %d" % cseq[0],
                 "User-Agent: fritizen-capture"]
        if sess[0]:
            lines.append("Session: %s" % sess[0])
        lines += list(headers)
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
        status = int(text.split(" ")[1])
        return status, hdrs, body

    # a UDP socket pair on an even/odd port, as RTP requires
    rtp = None
    for p in range(20000, 20200, 2):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.bind(("", p))
            rtp = s
            break
        except OSError:
            s.close()
    rtp.settimeout(5)
    rtp.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4 << 20)
    cport = rtp.getsockname()[1]

    def teardown(*_):
        try:
            if sess[0]:
                request("TEARDOWN", url)
        except Exception:
            pass
        try:
            ctrl.close()
        except Exception:
            pass

    def on_term(*_):
        raise SystemExit(143)
    signal.signal(signal.SIGTERM, on_term)

    npk = nbytes = lost = bad = 0
    last = None
    try:
        st, h, _ = request("OPTIONS", url)
        st, h, body = request("DESCRIBE", url, ["Accept: application/sdp"])
        if st != 200:
            raise SystemExit("DESCRIBE failed: %d" % st)
        base = h.get("content-base", url)
        m = re.search(r"a=control:(\S+)", body.decode("latin1"))
        control = m.group(1) if m else "stream=1"
        target = control if control.startswith("rtsp://") else base.rstrip("/") + "/" + control
        st, h, _ = request("SETUP", target,
                           ["Transport: RTP/AVP/UDP;unicast;client_port=%d-%d" % (cport, cport + 1)])
        if st != 200:
            raise SystemExit("SETUP failed: %d" % st)
        sess[0] = h["session"].split(";")[0]
        st, h, _ = request("PLAY", url, ["Range: npt=0.000-"])
        if st != 200:
            raise SystemExit("PLAY failed: %d" % st)
        t0 = None
        with open(out, "wb") as f:
            while True:
                if t0 is not None and time.monotonic() - t0 >= secs:
                    break
                try:
                    d = rtp.recv(2048)
                except socket.timeout:
                    if t0 is None or time.monotonic() - t0 > secs:
                        raise SystemExit("no RTP data")
                    continue
                if len(d) < 12 or d[0] >> 6 != 2:
                    continue
                if t0 is None:
                    t0 = time.monotonic()
                seq = (d[2] << 8) | d[3]
                if last is not None and seq != (last + 1) & 0xFFFF:
                    lost += (seq - last - 1) & 0xFFFF
                last = seq
                off = 12 + 4 * (d[0] & 0x0F)
                if d[0] & 0x10:
                    off += 4 + 4 * ((d[off + 2] << 8) | d[off + 3])
                end = len(d)
                if d[0] & 0x20:
                    end -= d[-1]
                pl = d[off:end]
                if len(pl) % 188 or any(pl[i] != 0x47 for i in range(0, len(pl), 188)):
                    bad += 1
                    continue
                f.write(pl)
                npk += 1
                nbytes += len(pl)
    finally:
        teardown()
    print("rtp packets=%d bytes=%d lost=%d discarded=%d" % (npk, nbytes, lost, bad))

def ts_check(path):
    data = open(path, "rb").read()
    n = len(data)
    ok = n % 188 == 0
    print("file=%s size=%d  size%%188=%d  aligned=%s" % (os.path.basename(path), n, n % 188, ok))
    cnt = {}
    nosync = 0
    cc_err = 0
    ccs = {}
    for i in range(0, n - n % 188, 188):
        if data[i] != 0x47:
            nosync += 1
            continue
        pid = ((data[i + 1] & 0x1F) << 8) | data[i + 2]
        cnt[pid] = cnt.get(pid, 0) + 1
        afc = (data[i + 3] >> 4) & 3
        if pid != 0x1FFF and afc & 1:
            cc = data[i + 3] & 15
            p = ccs.get(pid)
            if p is not None and cc != (p + 1) & 15 and cc != p:
                cc_err += 1
            ccs[pid] = cc
    print("packets=%d  packets_without_0x47=%d  continuity_errors=%d" % (n // 188, nosync, cc_err))
    names = {0: "PAT", 16: "NIT", 17: "SDT/BAT", 18: "EIT", 20: "TDT/TOT", 0x1FFF: "null"}
    for pid in sorted(cnt):
        print("PID %5d (0x%04x) %-8s %7d packets" % (pid, pid, names.get(pid, ""), cnt[pid]))
    need = [0, 16, 17, 18, 20]
    missing = [p for p in need if p not in cnt]
    print("SI PIDs 0,16,17,18,20 present: %s" % ("yes" if not missing else "NO, missing %s" % missing))
    sys.exit(0 if ok and not nosync and not missing else 1)

if __name__ == "__main__":
    if sys.argv[1] == "rtsp":
        rtsp_capture(sys.argv[2], sys.argv[3], float(sys.argv[4]))
    else:
        ts_check(sys.argv[2])
PYEOF

# --- look the channel up by exact name ------------------------------------------------
url=
for list in tv tvsd radio; do
  m3u=$(curl -fsS --max-time 15 "http://$BOX/dvb/m3u/$list.m3u" | tr -d '\r') || continue
  url=$(printf '%s\n' "$m3u" | awk -v n="$name" '
    /^#EXTINF/ { sub(/^[^,]*,/, ""); cur = $0; next }
    /^rtsp:/   { if (cur == n) { print; exit } }')
  if [ -n "$url" ]; then echo "channel \"$name\" found in $list.m3u"; break; fi
done
[ -n "$url" ] || { echo "channel \"$name\" not found in tv/tvsd/radio.m3u" >&2; exit 1; }

mkdir -p "$FIXTURES_DIR"
ts=$FIXTURES_DIR/$slug.ts
base=$FIXTURES_DIR/$slug

# --- record (under the box lock; the helper sends TEARDOWN even when it is killed) ----
BOX_LOCK_MAX=$((secs + 20)) "$HERE/box-lock" python3 -I -c "$PY" rtsp "$url" "$ts" "$secs"

# --- check and probe -------------------------------------------------------------------
python3 -I -c "$PY" check "$ts" | tee "$base.check.txt"
ffprobe -hide_banner -i "$ts" > "$base.ffprobe.txt" 2>&1
ffprobe -v quiet -show_entries stream=index,codec_type,codec_name -of csv=p=0 "$ts" > "$base.streams.tmp"

# ffprobe prints csv fields as index,codec_name,codec_type
# --- extract elementary streams (stream copy only, no transcoding) -----------------------
rm -f "$base".h264 "$base".m2v "$base".a[0-9]*.*
ffx() { ffmpeg -nostdin -v error -y -i "$ts" "$@"; }
vdone=0; a=0
while IFS=, read -r idx codec type; do
  case $type in
    video)
      [ $vdone = 1 ] && continue
      case $codec in
        h264)       ffx -map 0:"$idx" -c copy -f h264 "$base.h264" ;;
        mpeg2video) ffx -map 0:"$idx" -c copy -f mpeg2video "$base.m2v" ;;
        *)          echo "video codec $codec not extracted" >&2 ;;
      esac
      vdone=1 ;;
    audio)
      case $codec in
        mp2)  ffx -map 0:"$idx" -c copy -f mp2 "$base.a$a.mp2" ;;
        mp3)  ffx -map 0:"$idx" -c copy -f mp3 "$base.a$a.mp3" ;;
        ac3)  ffx -map 0:"$idx" -c copy -f ac3 "$base.a$a.ac3" ;;
        eac3) ffx -map 0:"$idx" -c copy -f eac3 "$base.a$a.eac3" ;;
        aac)  ffx -map 0:"$idx" -c copy -f adts "$base.a$a.aac" ;;
        aac_latm)
          # raw LATM/LOAS exactly as in the PES payloads
          ffx -map 0:"$idx" -c copy -f data "$base.a$a.latm" || echo "LATM extraction failed" >&2
          # ADTS by stream copy works only if the muxer accepts aac_latm; it usually does not
          ffx -map 0:"$idx" -c copy -f adts "$base.a$a.aac" 2>/dev/null \
            || { rm -f "$base.a$a.aac"; echo "note: no ADTS .aac possible by stream copy for LATM" >&2; } ;;
        *)    echo "audio codec $codec not extracted" >&2 ;;
      esac
      a=$((a + 1)) ;;
  esac
done < "$base.streams.tmp"
rm -f "$base.streams.tmp"
ls -la "$base".*
