"""Local server for Last Light Rescue.

Same as `python3 -m http.server`, but it serves the game folder no matter where it is started from and tells the
browser not to cache anything, so a normal reload always runs the latest build.

In the source tree it serves the production build in dist/ (run `npm run build` first). Inside the built game folder
(dist/tools/serve.py) it serves that folder.

usage: python3 tools/serve.py [port]            (default 8140)
       python3 tools/serve.py 8140 --cache      (let the browser cache, to measure repeat loads)
The game needs no internet: everything it loads is in the game folder.
"""
import http.server
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if os.path.exists(os.path.join(ROOT, 'js', 'main.ts')):
    ROOT = os.path.join(ROOT, 'dist')
    if not os.path.exists(os.path.join(ROOT, 'index.html')):
        sys.exit('No build yet: run `npm run build` first (or `npm run dev` to work on the source).')
CACHE = '--cache' in sys.argv
args = [a for a in sys.argv[1:] if not a.startswith('--')]


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.js': 'text/javascript', '.mjs': 'text/javascript', '.webp': 'image/webp',
                      '.m4a': 'audio/mp4', '.woff2': 'font/woff2', '.json': 'application/json'}

    def end_headers(self):
        self.send_header('Cache-Control', 'public, max-age=3600' if CACHE else 'no-store')
        super().end_headers()

    def log_message(self, fmt, *a):
        if os.environ.get('SERVE_QUIET'):
            return
        super().log_message(fmt, *a)


port = int(args[0]) if args else 8140
os.chdir(ROOT)
print(f'Last Light Rescue is running at http://127.0.0.1:{port}  (close this window to stop it)')
http.server.ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
