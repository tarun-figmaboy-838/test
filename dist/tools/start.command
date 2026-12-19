#!/bin/sh
# Last Light Rescue launcher (macOS / Linux): double-click to play.
# Serves the game on your own computer only (127.0.0.1) and opens it in your browser.
# Nothing is downloaded: the whole game is in this folder.
cd "$(dirname "$0")/.." || exit 1
PORT=8140
while lsof -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; do PORT=$((PORT + 1)); done
( sleep 1; (open "http://127.0.0.1:$PORT" 2>/dev/null || xdg-open "http://127.0.0.1:$PORT" 2>/dev/null) ) &
exec python3 tools/serve.py "$PORT"
