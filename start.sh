#!/bin/sh
mkdir -p "${CHROME_PROFILE_DIR:-/data/chrome-profile}"

# A real (non-headless) Chrome needs a D-Bus session bus, or it fails to start at all in this minimal image.
start_dbus() {
  mkdir -p /run/dbus
  eval "$(dbus-launch --sh-syntax)"
  export DBUS_SESSION_BUS_ADDRESS
}

# x11vnc's password: required before the view is used for anything real like typing a Google password into it.
# Without VNC_PASSWORD set, the view still starts (so it is not a silent failure) but with NO password at all —
# anyone who reaches the URL can watch and control it. Set VNC_PASSWORD on this service before relying on that.
vnc_auth_args() {
  if [ -n "$VNC_PASSWORD" ]; then
    printf '%s' "$VNC_PASSWORD" | x11vnc -storepasswd - /tmp/vncpasswd >/dev/null 2>&1
    echo "-rfbauth /tmp/vncpasswd"
  else
    echo "[browser-view] WARNING: VNC_PASSWORD is not set — the remote view has no password at all." >&2
    echo "-nopw"
  fi
}

if [ "$LOGIN_MODE" = "1" ]; then
  start_dbus
  Xvfb :99 -screen 0 1280x800x24 &
  export DISPLAY=:99
  sleep 2
  x11vnc -display :99 -forever $(vnc_auth_args) -localhost -quiet &
  websockify --web /usr/share/novnc 6080 localhost:5900 &
  exec "${CHROME_PATH:-/usr/bin/chromium}" --no-sandbox --disable-dev-shm-usage \
    --user-data-dir="${CHROME_PROFILE_DIR:-/data/chrome-profile}" \
    --no-first-run --no-default-browser-check https://accounts.google.com/
fi

# BROWSER_VIEW=1: watch (and, with VNC_PASSWORD set, control) the real browser live over VNC WHILE the phone
# line keeps running (unlike LOGIN_MODE, which replaces the phone line entirely). Open
# http://<this service>.onrender.com:6080/vnc.html in a browser — if Render actually forwards that second
# port to this service is not yet confirmed; that needs a real test once this is deployed.
# Needs BROWSER_VIEW=1 set on both this script and browser.js's own headless choice (same variable, read there).
if [ "$BROWSER_VIEW" = "1" ]; then
  start_dbus
  Xvfb :99 -screen 0 1280x800x24 &
  export DISPLAY=:99
  sleep 2
  x11vnc -display :99 -forever $(vnc_auth_args) -localhost -quiet &
  websockify --web /usr/share/novnc 6080 localhost:5900 &
fi

exec node server.js
