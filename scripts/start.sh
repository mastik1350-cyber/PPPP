#!/bin/sh
set -eu

PROFILE="${CHROME_PROFILE_DIR:-/data/chrome-profile}"
CRD_HOME="/home/crd"
CRD_CONFIG_DIR="$CRD_HOME/.config/chrome-remote-desktop"
CRD_SESSION_BIN="/opt/google/chrome-remote-desktop/chrome-remote-desktop"

mkdir -p "$PROFILE" "$CRD_CONFIG_DIR"

# ---- LOGIN_MODE=1 (merged from the old root start.sh): one-time manual Google login over VNC, run on your own computer.
# It replaces the phone line entirely: only Chromium is started, on a virtual display that is shown at http://localhost:6080/vnc.html
if [ "${LOGIN_MODE:-}" = "1" ]; then
  mkdir -p /run/dbus
  eval "$(dbus-launch --sh-syntax)"
  export DBUS_SESSION_BUS_ADDRESS
  Xvfb :99 -screen 0 1280x800x24 &
  export DISPLAY=:99
  sleep 2
  if [ -n "${VNC_PASSWORD:-}" ]; then
    printf '%s' "$VNC_PASSWORD" | x11vnc -storepasswd - /tmp/vncpasswd >/dev/null 2>&1
    VNC_AUTH="-rfbauth /tmp/vncpasswd"
  else
    echo "[login-mode] WARNING: VNC_PASSWORD is not set - the remote view has no password." >&2
    VNC_AUTH="-nopw"
  fi
  x11vnc -display :99 -forever $VNC_AUTH -localhost -quiet &
  websockify --web /usr/share/novnc 6080 localhost:5900 &
  exec "${CHROME_PATH:-/usr/bin/chromium}" --no-sandbox --disable-dev-shm-usage \
    --user-data-dir="$PROFILE" \
    --no-first-run --no-default-browser-check https://accounts.google.com/
fi

# Chrome (both our own Puppeteer-controlled one and CRD's own session) wants the SYSTEM D-Bus, not just a
# per-process session bus — without it, every headful Chrome launch fails with "Failed to connect to socket
# /run/dbus/system_bus_socket". There is no init system here to start this automatically, so it is started by
# hand, once, before anything that might need it. "|| true" so a failure here never takes the whole script down.
mkdir -p /run/dbus
dbus-daemon --system --fork >/tmp/dbus-system.log 2>&1 || echo "[dbus] system bus did not start; see /tmp/dbus-system.log" >&2

cat > "$CRD_HOME/.chrome-remote-desktop-session" <<'EOF'
#!/bin/sh
set -eu
xhost +SI:localuser:root >/dev/null 2>&1 || true
exec /usr/bin/openbox-session
EOF
chown -R crd:crd "$CRD_HOME"
chmod 755 "$CRD_HOME/.chrome-remote-desktop-session"

PAIRED=0
if find "$CRD_CONFIG_DIR" -maxdepth 1 -type f -name 'host#*' -print -quit | grep -q .; then
  PAIRED=1
fi

if [ "$PAIRED" -eq 1 ]; then
  echo "[CRD] Existing pairing found; starting Chrome Remote Desktop without systemd"
  nohup sudo -u crd -H env \
    HOME="$CRD_HOME" DISPLAY= \
    XDG_SESSION_CLASS=user XDG_SESSION_TYPE=x11 \
    CHROME_REMOTE_DESKTOP_USE_XVFB=1 \
    CHROME_REMOTE_DESKTOP_DEFAULT_DESKTOP_SIZES=1280x800 \
    "$CRD_SESSION_BIN" --start --child-process --new-session --foreground \
    >/tmp/crd-host.log 2>&1 </dev/null &
  n=0
  until xdpyinfo -display :20 >/dev/null 2>&1; do
    n=$((n + 1))
    if [ "$n" -ge 60 ]; then
      echo "[CRD] Desktop did not become ready; falling back to local Xvfb"
      tail -n 25 /tmp/crd-host.log 2>/dev/null || true
      break
    fi
    sleep 1
  done
  if xdpyinfo -display :20 >/dev/null 2>&1; then
    export DISPLAY=:20
    export BROWSER_VIEW=1
    echo "[CRD] Desktop is ready on :20; Kav AI Chrome will be visible remotely"
  fi
fi

if [ -z "${DISPLAY:-}" ]; then
  Xvfb :99 -screen 0 1280x800x24 -nolisten tcp &
  export DISPLAY=:99
  export BROWSER_VIEW=1
  sleep 2
fi

exec node src/server.js
