#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# usage: tools/tv-q1.sh
#   environment: Q1_OUT (default: build/tv/q1 of this checkout), Q1_REPORT (receiver base URL;
#                else REPORT_BASE from the environment or tools/local.env, see tools/env.sh),
#                Q1_PARTS (comma-separated parts to run: keys,list,home,zap,soak; default all five.
#                Also `logos`, the channel list with logos, `programmes` and `kept`, the
#                programme data, `find`, the search for the box, `teletext`,
#                teletext and subtitles next to the picture, and the parts about the TV's
#                memory: `idle` and `rest`, the stream stopped before and after the long run,
#                `churn`, channel changes with and without a copy of the programme data, and
#                `after`, what the TV gets back when the app ends; these run only when named),
#                Q1_STARTS (comma-separated restarts after the first start: cold or warm; default
#                cold,cold,warm,warm,warm; "none": no restarts), Q1_SOAK_MIN (minutes of the long
#                run, default 240), Q1_SOAK_STILL=1 (the long run stays on one channel: no
#                change, no use of the interface), Q1_SAMPLE_S (seconds between two memory
#                samples, default 60), Q1_IDLE_MIN (minutes of `idle` and of `rest`, each,
#                default 40), Q1_CHURN_MIN (minutes of `churn`, default 45), Q1_CHURN_S (seconds
#                between two channel changes of `churn`, default 200, at most 280: the app writes
#                a copy every 300 s at most, so below that some changes have one and some not),
#                Q1_TTX_MIN (minutes the part `teletext` leaves teletext open, default 3),
#                Q1_PROC_S (seconds between two snapshots of all processes in every stretch of
#                memory samples, default 300), Q1_LOGO_PASSES=0 (the part `logos` only waits for the
#                logos and counts them, without scrolling the list), Q1_RETRY_S (seconds a channel
#                that does not play is left alone in a part that measures one, before the driver
#                chooses it again; only where the app does not try again by itself; default 20, 20
#                to 300, doubled at each failure up to 300; 0: the driver never, the app all the same),
#                Q1_STATIONS (for the part `stations`, which runs first and only when named in
#                Q1_PARTS: names of channels as in the channel list, separated by commas, upper or
#                lower case; each is tuned once), Q1_STATION_S (seconds on each, default 30)
# Builds the TV package of work package Q1 (the measurements against the targets, docs/measurements.md
# §2) into Q1_OUT: fritizen-q1.wgt, with the run sheet (dev/q1/RUN.md with the build filled in),
# the receiver (tools/recv-run.py as recv.py), the summary tool and BUILD.txt.
# The package is the app as the user gets it (`make wgt`: same application id
# Fritizen01.Fritizen and name, the interface, the real engine, the relay service) plus
#   - the measurement driver dev/q1/q1.js with dev/q1/calc.js, loaded before the app's scripts,
#     its configuration (window.FTV_Q1, window.FTV_BUILD) and a mark after each of the app's
#     scripts; dev/e3/common.js (loaded by the driver after the first picture);
#   - the service probe (dev/e3/service-probe.js as service/probe.js) as the service entry; it
#     loads service/main.js unchanged.
# Each build has its own run tag: a package measures once, after that (and after a break of
# more than 30 minutes) it behaves as the normal app. Installing it replaces the normal app
# and the other way round; the app's stored values stay (the run does not touch them).
set -eu
here=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$here"
out=${Q1_OUT:-build/tv/q1}
case "$out" in /*) ;; *) out="$here/$out" ;; esac
# shellcheck source=tools/env.sh
. tools/env.sh
if [ -z "${Q1_REPORT:-}" ]; then need_env REPORT_BASE tv-q1.sh; fi
report=${Q1_REPORT:-$REPORT_BASE}
parts=${Q1_PARTS:-}
starts=${Q1_STARTS:-}
soak_min=${Q1_SOAK_MIN:-240}
logo_passes=${Q1_LOGO_PASSES:-1}
soak_still=${Q1_SOAK_STILL:-0}
sample_s=${Q1_SAMPLE_S:-60}
idle_min=${Q1_IDLE_MIN:-40}
churn_min=${Q1_CHURN_MIN:-45}
churn_s=${Q1_CHURN_S:-200}
proc_s=${Q1_PROC_S:-300}
ttx_min=${Q1_TTX_MIN:-3}
retry_s=${Q1_RETRY_S:-20}
stations=${Q1_STATIONS:-}
station_s=${Q1_STATION_S:-30}

commit=$(git rev-parse --short HEAD)
git diff --quiet HEAD -- js css index.html config.xml service dev/q1 dev/e3/common.js dev/e3/service-probe.js 2>/dev/null || commit="$commit+changes"
[ -z "$(git status --porcelain -- dev/q1 2>/dev/null)" ] || case $commit in *+changes) ;; *) commit="$commit+changes" ;; esac
built=$(date -u +%Y-%m-%dT%H:%M:%SZ)
mkdir -p "$out"
make -s wgt >/dev/null

tmp=$(mktemp -d /tmp/fritizen-q1.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
unzip -q build/fritizen.wgt -d "$tmp"
mkdir -p "$tmp/dev/q1" "$tmp/dev/e3"
cp dev/q1/q1.js dev/q1/calc.js "$tmp/dev/q1/"
cp dev/e3/common.js "$tmp/dev/e3/"
cp dev/e3/service-probe.js "$tmp/service/probe.js"
python3 -I - "$tmp" "$report" "$commit" "$built" "$parts" "$starts" "$soak_min" "$logo_passes" "$soak_still" "$sample_s" "$idle_min" "$churn_min" "$churn_s" "$proc_s" "$retry_s" "$stations" "$station_s" "$ttx_min" <<'PY'
import json, re, sys
tmp, report, commit, built, parts, starts, soak_min, logo_passes, soak_still, sample_s, idle_min, churn_min, churn_s, proc_s, retry_s, stations, station_s, ttx_min = sys.argv[1:19]
path = tmp + '/index.html'
html = open(path, encoding='utf-8').read()
cfg = {'report': report, 'runTag': commit + ' ' + built, 'probe': 'http://127.0.0.1:8799', 'appId': 'Fritizen01.Fritizen'}
PARTS = ['stations', 'keys', 'list', 'logos', 'programmes', 'kept', 'find', 'teletext', 'home', 'zap', 'idle', 'soak', 'rest', 'churn', 'after']
if parts:
    want = [p.strip() for p in parts.split(',') if p.strip()]
    bad = [p for p in want if p not in PARTS]
    if bad:
        sys.exit('tv-q1.sh: unknown part(s) %s (%s)' % (', '.join(bad), ', '.join(PARTS)))
    cfg['parts'] = want
if starts:
    want = [] if starts == 'none' else [s.strip() for s in starts.split(',') if s.strip()]
    bad = [s for s in want if s not in ('cold', 'warm')]
    if bad:
        sys.exit('tv-q1.sh: Q1_STARTS takes cold and warm (or none), not %s' % ', '.join(bad))
    cfg['starts'] = want
minutes = float(soak_min)
if not 1 <= minutes <= 480:
    sys.exit('tv-q1.sh: Q1_SOAK_MIN must be between 1 and 480')
if minutes != 240:
    cfg['soakMs'] = int(minutes * 60000)
if logo_passes == '0':
    cfg['logoPasses'] = False
if soak_still not in ('0', '1'):
    sys.exit('tv-q1.sh: Q1_SOAK_STILL takes 0 or 1')
if soak_still == '1':
    cfg['soakStill'] = True
seconds = float(sample_s)
if not 5 <= seconds <= 600:
    sys.exit('tv-q1.sh: Q1_SAMPLE_S must be between 5 and 600')
if seconds != 60:
    cfg['sampleMs'] = int(seconds * 1000)
# name, value, least, most, what one of it is in ms, default, the driver's setting
for name, value, low, high, unit, default, key in (
        ('Q1_IDLE_MIN', idle_min, 1, 480, 60000, 40, 'idleMs'), ('Q1_CHURN_MIN', churn_min, 5, 480, 60000, 45, 'churnMs'),
        ('Q1_CHURN_S', churn_s, 30, 280, 1000, 200, 'churnChangeMs'), ('Q1_PROC_S', proc_s, 10, 3600, 1000, 300, 'procMs'),
        ('Q1_TTX_MIN', ttx_min, 1, 60, 60000, 3, 'ttxOpenMs')):
    n = float(value)
    if not low <= n <= high:
        sys.exit('tv-q1.sh: %s must be between %d and %d' % (name, low, high))
    if n != default:
        cfg[key] = int(n * unit)
retry = float(retry_s)
if retry != 0 and not 20 <= retry <= 300:
    sys.exit('tv-q1.sh: Q1_RETRY_S must be 0 or between 20 and 300')
if retry != 20:
    cfg['retryMs'] = int(retry * 1000)
names = [n.strip() for n in stations.split(',') if n.strip()]
if names and 'stations' not in cfg.get('parts', []):
    sys.exit('tv-q1.sh: Q1_STATIONS needs the part stations in Q1_PARTS')
if len(names) > 60:
    sys.exit('tv-q1.sh: at most 60 names in Q1_STATIONS')
if names:
    cfg['stations'] = names
stay = float(station_s)
if not 5 <= stay <= 600:
    sys.exit('tv-q1.sh: Q1_STATION_S must be between 5 and 600')
if stay != 30:
    cfg['stationMs'] = int(stay * 1000)
# The page keeps its Content-Security-Policy (no script written into the page), so the run
# measures the app as it is released: the configuration and the marks are files of their own,
# and the policy is widened only by the two addresses the driver reports to.
import os
os.makedirs(tmp + '/dev/q1/marks', exist_ok=True)
open(tmp + '/dev/q1/boot.js', 'w', encoding='utf-8').write(
    'window.FTV_Q1_T0=performance.now();window.FTV_BUILD=' + json.dumps({'commit': commit, 'builtAt': built}) +
    ';window.FTV_Q1=' + json.dumps(cfg) + ';\n')
# the scripts go after the policy line, which must be the first thing after the charset
csp = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]*)">', html)
if not csp:
    sys.exit('tv-q1.sh: no Content-Security-Policy line in index.html')
origin = re.match(r'https?://[^/]+', report)
if not origin:
    sys.exit('tv-q1.sh: the report address %s is not a URL' % report)
policy = csp.group(1)
if policy.count('connect-src ') != 1:
    sys.exit('tv-q1.sh: connect-src not found once in the policy')
policy = policy.replace('connect-src ', 'connect-src %s %s ' % (origin.group(0), cfg['probe']))
head = ('<meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
        '\n<script src="dev/q1/boot.js"></script>\n<script src="dev/q1/calc.js"></script>\n<script src="dev/q1/q1.js"></script>')
html = html.replace(csp.group(0), head)
# a mark after each of the app's scripts (the driver hooks in after js/store.js and js/main.js)
n = [0]
names = []
def mark(m):
    n[0] += 1
    names.append(m.group(1))
    f = 'dev/q1/marks/m%02d.js' % n[0]
    open(tmp + '/' + f, 'w', encoding='utf-8').write('window.FTV_Q1_MARK&&FTV_Q1_MARK(' + json.dumps(m.group(1)) + ');\n')
    return m.group(0) + '<script src="' + f + '"></script>'
html = re.sub(r'<script src="((?:js/|\$WEBAPIS/)[^"]+)"></script>', mark, html)
if n[0] < 20 or 'js/store.js' not in names or 'js/main.js' not in names:
    sys.exit('tv-q1.sh: the app scripts were not found in index.html (%d marks)' % n[0])
if re.search(r'<script(?![^>]* src=)', html):
    sys.exit('tv-q1.sh: a script without src is left in index.html (the policy would block it)')
open(path, 'w', encoding='utf-8').write(html)
# the service entry: the service probe, which loads service/main.js unchanged
c = tmp + '/config.xml'
xml = open(c, encoding='utf-8').read()
old, new = '<tizen:content src="service/main.js"/>', '<tizen:content src="service/probe.js"/>'
if xml.count(old) != 1:
    sys.exit('tv-q1.sh: %s not found exactly once in config.xml' % old)
open(c, 'w', encoding='utf-8').write(xml.replace(old, new))
PY
dest="$out/fritizen-q1.wgt"
rm -f "$dest"
(cd "$tmp" && zip -q -X -D -r "$dest" .)
cp tools/recv-run.py "$out/recv.py"
cp dev/q1/summary.js "$out/summary.js"
cp dev/q1/calc.js "$out/calc.js"
sha=$(sha256sum "$dest" | cut -d' ' -f1)
{
  echo "commit $commit"
  echo "built $built"
  echo "report $report"
  echo "parts ${parts:-all}"
  echo "starts ${starts:-cold,cold,warm,warm,warm}"
  echo "soak $soak_min min$([ "$soak_still" = 1 ] && echo ', on one channel')"
  echo "sample every $sample_s s, processes every $proc_s s"
  case ",$(echo "$parts" | tr -d ' ')," in *,idle,*|*,rest,*) echo "idle and rest $idle_min min each" ;; esac
  case ",$(echo "$parts" | tr -d ' ')," in *,churn,*) echo "churn $churn_min min, a change every $churn_s s" ;; esac
  case ",$(echo "$parts" | tr -d ' ')," in *,teletext,*) echo "teletext left open $ttx_min min" ;; esac
  if [ -n "$stations" ]; then echo "stations, $station_s s each: $stations"; fi
  if [ "$retry_s" = 0 ]; then echo "a lost stream: the app tries again by itself where its message offers it, the driver never"; else echo "a lost stream: the app tries again by itself where its message offers it, elsewhere the driver after $retry_s s"; fi
  echo "fritizen-q1.wgt $sha"
} > "$out/BUILD.txt"
python3 -I - dev/q1/RUN.md "$out/RUN.md" "$out" "$here" "$commit" "$built" "$sha" "$report" <<'PY'
import sys
src, dst, out, root, commit, built, sha, report = sys.argv[1:9]
t = open(src, encoding='utf-8').read()
for k, v in (('@OUT@', out), ('@ROOT@', root), ('@COMMIT@', commit), ('@BUILT@', built), ('@SHA@', sha), ('@REPORT@', report)):
    t = t.replace(k, v)
open(dst, 'w', encoding='utf-8').write(t)
PY
echo "$dest"
echo "$out/RUN.md (build $commit, $built)"
