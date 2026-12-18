#!/bin/sh
mkdir -p "${CHROME_PROFILE_DIR:-/data/chrome-profile}"

if [ "$LOGIN_MODE" = "1" ]; then
  Xvfb :99 -screen 0 1280x800x24 &
  export DISPLAY=:99
  sleep 2
  x11vnc -display :99 -forever -nopw -localhost -quiet &
  websockify --web /usr/share/novnc 6080 localhost:5900 &
  exec "${CHROME_PATH:-/usr/bin/chromium}" --no-sandbox --disable-dev-shm-usage \
    --user-data-dir="${CHROME_PROFILE_DIR:-/data/chrome-profile}" \
    --no-first-run --no-default-browser-check https://accounts.google.com/
fi

# BROWSER_VIEW=1: watch the real browser live over VNC WHILE the phone line keeps running (unlike LOGIN_MODE,
# which replaces the phone line entirely). Open http://<this service>.onrender.com:6080/vnc.html in a browser.
# Needs BROWSER_VIEW=1 set on both this script and browser.js's own headless choice (same variable, read there).
if [ "$BROWSER_VIEW" = "1" ]; then
  Xvfb :99 -screen 0 1280x800x24 &
  export DISPLAY=:99
  sleep 2
  x11vnc -display :99 -forever -nopw -localhost -quiet &
  websockify --web /usr/share/novnc 6080 localhost:5900 &
fi

exec node server.js
