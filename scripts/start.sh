#!/bin/sh
set -eu

PROFILE="${CHROME_PROFILE_DIR:-/data/chrome-profile}"
CRD_PROFILE="${CRD_PROFILE_DIR:-/data/crd-profile}"
mkdir -p "$PROFILE" "$CRD_PROFILE" /home/crd
chown -R crd:crd "$CRD_PROFILE" /home/crd

# Keep a virtual desktop available for the visible Chromium session.
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp &
export DISPLAY=:99
export BROWSER_VIEW=1

# Give Xvfb time to initialize, then start the Kav AI server.
sleep 2
exec node server.js
