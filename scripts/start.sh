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

exec node server.js
