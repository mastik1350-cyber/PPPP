#!/bin/sh
set -eu

PROFILE="${CHROME_PROFILE_DIR:-/data/chrome-profile}"
CRD_HOME="/home/crd"
CRD_CONFIG_DIR="$CRD_HOME/.config/chrome-remote-desktop"
CRD_SESSION_BIN="/opt/google/chrome-remote-desktop/chrome-remote-desktop"

# Forward Chrome Remote Desktop's own diagnostics to Render logs.
: > /tmp/crd-host.log
tail -n 0 -F /tmp/crd-host.log &

mkdir -p "$PROFILE" "$CRD_CONFIG_DIR"

# Restore the encrypted Chrome profile before checking whether CRD pairing exists.
# Missing Drive settings do not prevent the rest of the service from starting.
if [ -f /app/scripts/restore-profile.js ]; then
  node /app/scripts/restore-profile.js || echo "[אחסון] שחזור פרופיל נכשל; ממשיך בהפעלה רגילה" >&2
fi

# Start the system D-Bus before either graphical Chrome process needs it.
mkdir -p /run/dbus
dbus-daemon --system --fork >/tmp/dbus-system.log 2>&1 || echo "[dbus] system bus did not start; see /tmp/dbus-system.log" >&2
# CRD calls pam_acct_mgmt() for its dedicated service account on each
# connection. In this restricted container, pam_unix cannot reliably perform
# its shadow-helper privilege transition. Permit only the dedicated CRD user
# at the account-management stage; reject every other username.
if [ -f /etc/pam.d/chrome-remote-desktop ] && [ ! -f /etc/pam.d/chrome-remote-desktop.original ]; then
  cp /etc/pam.d/chrome-remote-desktop /etc/pam.d/chrome-remote-desktop.original
fi
cat > /etc/pam.d/chrome-remote-desktop <<'EOF'
#%PAM-1.0
account sufficient pam_succeed_if.so quiet user = crd
account required pam_deny.so
EOF
chown root:root /etc/pam.d/chrome-remote-desktop
chmod 0644 /etc/pam.d/chrome-remote-desktop

# Run a direct PAM account-management test at startup so the container logs
# prove the exact check CRD performs. Also assert that arbitrary users fail.
if command -v pamtester >/dev/null 2>&1; then
  if pamtester chrome-remote-desktop crd acct_mgmt >/dev/null 2>&1; then
    echo "[CRD] PAM account test passed for crd"
  else
    echo "[CRD] ERROR: PAM account test failed for crd"
  fi
  if pamtester chrome-remote-desktop pam-denied-check acct_mgmt >/dev/null 2>&1; then
    echo "[CRD] ERROR: PAM policy unexpectedly allowed an unrelated user"
  else
    echo "[CRD] PAM policy correctly rejects unrelated users"
  fi
fi
# CRD performs a PAM local-account check on every remote connection.
# useradd creates the service account locked when no password is supplied.
# Give this dedicated, non-login service account a random password and remove
# account expiry; CRD clients still authenticate with their separate CRD PIN.
if passwd -S crd 2>/dev/null | awk '{print $2}' | grep -qx 'L'; then
  CRD_RANDOM_PASSWORD="$(od -An -v -N32 -tx1 /dev/urandom | tr -d ' \011\012\015')"
  printf 'crd:%s\n' "$CRD_RANDOM_PASSWORD" | chpasswd
  unset CRD_RANDOM_PASSWORD
fi
chage -E -1 -M 99999 crd
echo "[CRD] PAM account state: $(passwd -S crd 2>/dev/null | awk '{print $2}'); account expiry disabled"
if [ -f /etc/pam.d/chrome-remote-desktop ]; then
  echo "[CRD] PAM service configuration is present"
else
  echo "[CRD] ERROR: /etc/pam.d/chrome-remote-desktop is missing"
fi
stat -c '[CRD] permissions %U:%G %a %n' /etc/shadow /usr/sbin/unix_chkpwd 2>/dev/null || true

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
    CHROME_REMOTE_DESKTOP_DEFAULT_DESKTOP_SIZES=1024x640 \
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
  Xvfb :99 -screen 0 1024x640x24 -nolisten tcp &
  export DISPLAY=:99
  # Keep the fallback Chrome headless until a CRD pairing request explicitly
  # switches DISPLAY to :20. This avoids racing two visible Chrome windows.
  sleep 2
fi

exec node server.js
