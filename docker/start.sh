#!/bin/sh
# MCP speaks on standard output, so everything else must stay off it.
set -e
: "${VNC_PASSWORD:?Set VNC_PASSWORD: anyone with it can use the browser}"
Xvfb :99 -screen 0 1280x800x24 >/dev/null 2>&1 &
sleep 1
fluxbox >/dev/null 2>&1 &
x11vnc -storepasswd "$VNC_PASSWORD" /tmp/vnc >/dev/null 2>&1
x11vnc -display :99 -rfbauth /tmp/vnc -localhost -forever -shared >/dev/null 2>&1 &
websockify --web /usr/share/novnc 6080 localhost:5900 >/dev/null 2>&1 &
exec node /app/scripts/cli.cjs mcp --no-sandbox "$@"
