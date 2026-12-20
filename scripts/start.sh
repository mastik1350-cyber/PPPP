#!/bin/sh
set -eu

PROFILE="${CHROME_PROFILE_DIR:-/data/chrome-profile}"
CRD_HOME="/home/crd"
CRD_CONFIG_DIR="$CRD_HOME/.config/chrome-remote-desktop"
mkdir -p "$PROFILE" "$CRD_CONFIG_DIR"

# CRD creates its own Xvfb desktop (normally :20). Openbox is the lightweight
# window manager; the Kav AI Puppeteer browser will run on that same display.
cat > "$CRD_HOME/.chrome-remote-desktop-session" <<'EOF'
#!/bin/sh
set -eu
xhost +SI:localuser:root >/dev/null 2>&1 || true
exec /usr/bin/openbox-session
EOF
chown -R crd:crd "$CRD_HOME"
chmod 755 "$CRD_HOME/.chrome-remote-desktop-session"

# On Render restarts, a prior pairing may still exist in this container's
# writable layer. Restore the CRD virtual desktop before starting Kav AI.
if find "$CRD_CONFIG_DIR" -maxdepth 1 -type f -name 'host#*.json' -print -quit | grep -q .; then
  echo "[CRD] Pairing found; starting the remote desktop session"
  nohup sudo -u crd -H env \
    HOME="$CRD_HOME" DISPLAY= \
    XDG_SESSION_CLASS=user XDG_SESSION_TYPE=x11 \
    CHROME_REMOTE_DESKTOP_USE_XVFB=1 \
    CHROME_REMOTE_DESKTOP_DEFAULT_DESKTOP_SIZES=1280x800 \
    /opt/google/chrome-remote-desktop/chrome-remote-desktop \
    --start --new-session --foreground >/tmp/crd-host.log 2>&1 </dev/null &
  n=0
  until xdpyinfo -display :20 >/dev/null 2>&1; do
    n=$((n + 1))
    if [ "$n" -ge 60 ]; then
      echo "[CRD] Desktop did not become ready; starting Kav AI without a visible display"
      tail -n 30 /tmp/crd-host.log 2>/dev/null || true
      break
    fi
    sleep 1
  done
  if xdpyinfo -display :20 >/dev/null 2>&1; then
    export DISPLAY=:20
    export BROWSER_VIEW=1
    echo "[CRD] Desktop is ready on :20; Chrome will be visible through Chrome Remote Desktop"
  fi
fi

exec node server.js
