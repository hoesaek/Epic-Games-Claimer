#!/bin/sh
# Starts the virtual screen and noVNC, then hands over to the application.
set -eu

# Fix the ownership of the volume (bind mounts are often root-owned), then drop root.
if [ "$(id -u)" = "0" ]; then
    mkdir -p "$DATA_DIR"
    chown -R node:node "$DATA_DIR"
    export HOME=/home/node
    exec setpriv --reuid=node --regid=node --init-groups "$0" "$@"
fi

# x11vnc hangs when Docker grants a huge open-files limit.
ulimit -n 65536 2>/dev/null || true

# Leftovers from a previous run of this container would keep Xvfb from starting.
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99 /tmp/vncpass

Xvfb "$DISPLAY" -screen 0 1280x800x24 -nolisten tcp &
tries=0
while [ ! -S /tmp/.X11-unix/X99 ]; do
    tries=$((tries + 1))
    if [ "$tries" -gt 50 ]; then
        echo "Xvfb n'a pas démarré." >&2
        exit 1
    fi
    sleep 0.2
done

if [ -n "${VNC_PASSWORD:-}" ]; then
    x11vnc -storepasswd "$VNC_PASSWORD" /tmp/vncpass >/dev/null 2>&1
    vnc_auth="-rfbauth /tmp/vncpass"
else
    echo "ATTENTION : VNC_PASSWORD est vide, le navigateur est accessible sans mot de passe." >&2
    vnc_auth="-nopw"
fi
# shellcheck disable=SC2086
x11vnc -display "$DISPLAY" $vnc_auth -localhost -rfbport 5900 -forever -shared -xkb -quiet -bg -o /tmp/x11vnc.log >/dev/null

websockify --web /usr/share/novnc 6080 localhost:5900 >/tmp/websockify.log 2>&1 &

exec "$@"
