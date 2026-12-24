# SPDX-License-Identifier: GPL-3.0-or-later
import sys, http.server, threading
out, port, limit = sys.argv[1], int(sys.argv[2]), float(sys.argv[3])
class H(http.server.BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', '*')
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()
    def do_POST(self):
        n = int(self.headers.get('Content-Length', '0'))
        body = self.rfile.read(n)
        open(out, 'wb').write(body)
        self.send_response(200); self._cors(); self.send_header('Content-Length', '2'); self.end_headers(); self.wfile.write(b'ok')
        sys.stderr.write('report from %s, %d bytes\n' % (self.client_address[0], n))
        threading.Thread(target=srv.shutdown, daemon=True).start()
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('0.0.0.0', port), H)
timer = threading.Timer(limit, srv.shutdown)
timer.daemon = True   # do not keep the process alive after a report arrived
timer.start()
srv.serve_forever()
