# SPDX-License-Identifier: GPL-3.0-or-later
"""Report receiver for the TV measurement packages (dev/e3/, dev/q1/, dev/u9/keytest/).

usage: python3 -I tools/recv-run.py <out-dir> <name> [--port 8765] [--limit 1800] [--stamp]
           [--relaunch-cmd "<command>"] [--relaunch-delay 6] [--relaunch-wait 60] [--max-relaunch 12]

The app POSTs text/plain JSON:
  /progress  after each step  -> one line appended to <out-dir>/<name>.progress.jsonl,
                                 its `say` text printed
  /report    once at the end  -> written to <out-dir>/<name>.json; the receiver exits 1 s later
Exit status 0 after a final report, 3 when the time limit (seconds) ran out first (the
progress file then holds whatever arrived). Start it before the app is launched; installs
may hang for minutes, so the default limit is generous.

--stamp: each progress line gets `recvAt`, this PC's time in ms when it arrived.
--relaunch-cmd (dev/q1/: the app ends itself and is started again, so that its start is
measured): a progress line with `"relaunch": true` runs the command --relaunch-delay seconds
later (the app needs a moment to end; a launch that comes too early only finds the old one).
When nothing arrives from the app within --relaunch-wait seconds after the command returned,
it is run once more. At most --max-relaunch runs in all. Each run is a line in
<out-dir>/<name>.launches.jsonl: { askedAt, startedAt, endedAt (ms, this PC's time), code, why }.
The command is split like a shell command line but run without a shell.
"""
import argparse
import http.server
import json
import os
import shlex
import subprocess
import sys
import threading
import time

ap = argparse.ArgumentParser()
ap.add_argument('outdir')
ap.add_argument('name')
ap.add_argument('--port', type=int, default=8765)
ap.add_argument('--limit', type=float, default=1800)
ap.add_argument('--stamp', action='store_true')
ap.add_argument('--relaunch-cmd', default='')
ap.add_argument('--relaunch-delay', type=float, default=6)
ap.add_argument('--relaunch-wait', type=float, default=60)
ap.add_argument('--max-relaunch', type=int, default=12)
args = ap.parse_args()
os.makedirs(args.outdir, exist_ok=True)
progress = os.path.join(args.outdir, args.name + '.progress.jsonl')
final = os.path.join(args.outdir, args.name + '.json')
launches = os.path.join(args.outdir, args.name + '.launches.jsonl')
state = {'final': False, 'launches': 0, 'posts': 0, 'running': False, 'awaiting': None}
lock = threading.Lock()
t0 = time.time()


def say(text):
    sys.stdout.write('[%7.1f s] %s\n' % (time.time() - t0, text))
    sys.stdout.flush()


def ms():
    return int(time.time() * 1000)


def relaunch(asked_at, why, again):
    """Runs the relaunch command; once more when the app then stays silent."""
    with lock:
        if state['final'] or state['launches'] >= args.max_relaunch:
            state['running'] = False
            if not state['final']:
                say('relaunch: not run (%d runs so far, the limit)' % state['launches'])
            return
        state['launches'] += 1
        token = state['launches']
        posts = state['posts']
    rec = {'askedAt': asked_at, 'startedAt': ms(), 'endedAt': None, 'code': None, 'why': why}
    try:
        r = subprocess.run(shlex.split(args.relaunch_cmd), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=150)
        rec['code'] = r.returncode
        rec['output'] = r.stdout.decode('utf-8', 'replace')[-300:]
    except Exception as e:
        rec['error'] = str(e)[:300]
    rec['endedAt'] = ms()
    with open(launches, 'a', encoding='utf-8') as f:
        f.write(json.dumps(rec) + '\n')
    say('relaunch (%s): exit %s after %.1f s' % (why, rec['code'], (rec['endedAt'] - rec['startedAt']) / 1000.0))
    with lock:
        state['running'] = False
        # the app may have reported already while the command was still running
        state['awaiting'] = token if state['posts'] == posts else None

    def check():
        with lock:
            quiet = state['awaiting'] == token and not state['final'] and not state['running']
            if quiet:
                state['awaiting'] = None
                state['running'] = again
        if quiet and again:
            say('relaunch: nothing from the app for %d s, once more' % args.relaunch_wait)
            relaunch(asked_at, 'no sign of the app after the launch', False)
        elif quiet:
            say('relaunch: still nothing from the app; it is left alone')
    t = threading.Timer(args.relaunch_wait, check)
    t.daemon = True
    t.start()


class H(http.server.BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', '*')
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_POST(self):
        n = int(self.headers.get('Content-Length', '0'))
        body = self.rfile.read(n)
        self.send_response(200)
        self._cors()
        self.send_header('Content-Length', '2')
        self.end_headers()
        self.wfile.write(b'ok')
        with lock:
            state['posts'] += 1
            state['awaiting'] = None
        if self.path.startswith('/progress'):
            p = None
            try:
                p = json.loads(body.decode('utf-8'))
            except Exception as e:
                say('progress (unreadable: %s)' % e)
            line = body.replace(b'\n', b' ')
            if args.stamp and isinstance(p, dict):
                p['recvAt'] = ms()
                line = json.dumps(p).encode('utf-8')
            with open(progress, 'ab') as f:
                f.write(line + b'\n')
            if isinstance(p, dict):
                say('progress %7.1f s  %s' % (p.get('t', 0) / 1000.0, str(p.get('say'))[:200]))
                if p.get('relaunch') is True and args.relaunch_cmd:
                    with lock:
                        busy = state['running']
                        state['running'] = True
                    if busy:
                        say('relaunch: asked while one is under way, ignored')
                    else:
                        t = threading.Timer(args.relaunch_delay, relaunch, [ms(), str(p.get('kind') or 'asked'), True])
                        t.daemon = True
                        t.start()
            return
        with open(final, 'wb') as f:
            f.write(body)
        try:
            r = json.loads(body.decode('utf-8'))
            say('report: ok=%s, %d bytes, %s' % (r.get('ok'), n, (r.get('error') or '')[:200]))
        except Exception as e:
            say('report (unreadable: %s), %d bytes' % (e, n))
        state['final'] = True
        threading.Timer(1.0, srv.shutdown).start()

    def log_message(self, *a):
        pass


srv = http.server.ThreadingHTTPServer(('0.0.0.0', args.port), H)
timer = threading.Timer(args.limit, srv.shutdown)
timer.daemon = True
timer.start()
say('listening on port %d, writing %s (limit %d s)' % (args.port, final, args.limit))
srv.serve_forever()
if not state['final']:
    say('time limit reached without a final report')
    sys.exit(3)
