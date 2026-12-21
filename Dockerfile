# Kav AI + Chromium with a persistent profile (for YouTube cookies)
# Debian Trixie is required by Google's current Chrome Remote Desktop package,
# which depends on the newer t64 system libraries unavailable in Bookworm.
FROM node:22-trixie-slim
ENV DEBIAN_FRONTEND=noninteractive \
    PUPPETEER_SKIP_DOWNLOAD=1 \
    CHROME_PATH=/usr/bin/chromium \
    CHROME_PROFILE_DIR=/data/chrome-profile

# Use Debian's Chromium package; this avoids downloading Google's signing key
# from dl.google.com during the Docker build.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates tar fonts-liberation fonts-noto-core \
      xvfb x11vnc novnc websockify chromium dbus-x11 curl gnupg \
      xserver-xorg-core xserver-xorg-video-dummy \
      pulseaudio pulseaudio-utils sudo openbox x11-utils x11-xserver-utils pamtester \
 && rm -rf /var/lib/apt/lists/*

# Chrome Remote Desktop (optional, paired via the /browser/crd-pair HTTP route in browser.js — Render's free
# plan has no interactive shell to run the usual one-time pairing command in). Only Google's own apt repo
# carries this package, unlike Chromium above. Its own packaged scripts set up PulseAudio's audio-pipe module
# automatically for a CRD session — that's why pulseaudio is installed above. Audio only reaches you this way
# through Chrome Remote Desktop itself: the plain VNC view (BROWSER_VIEW/LOGIN_MODE) has no audio at all, since
# the VNC protocol only ever carries picture, never sound.
RUN curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google-crd.gpg \
 && echo "deb [signed-by=/usr/share/keyrings/google-crd.gpg] http://dl.google.com/linux/chrome-remote-desktop/deb/ stable main" \
      > /etc/apt/sources.list.d/chrome-remote-desktop.list \
 && apt-get update && apt-get install -y --no-install-recommends chrome-remote-desktop \
 && rm -rf /var/lib/apt/lists/*

# Limit the maximum virtual Xorg framebuffer size on the 512 MiB Render instance.
# 3072 KiB supports a practical 1024x600/1024x768 desktop but rejects the
# 1536x730 mode requested by the previous client session.
RUN if grep -q XORG_DUMMY_VIDEO_RAM /opt/google/chrome-remote-desktop/chrome-remote-desktop; then sed -i 's/XORG_DUMMY_VIDEO_RAM = .*/XORG_DUMMY_VIDEO_RAM = 3072 # KiB/' /opt/google/chrome-remote-desktop/chrome-remote-desktop && echo '[CRD] Xorg framebuffer memory capped at 3072 KiB'; else echo '[CRD] XORG_DUMMY_VIDEO_RAM setting not found; keeping package default'; fi

# Run the legacy single-process CRD host as an unprivileged account.
# The app itself remains root so Puppeteer can manage the shared Chrome profile.
RUN getent group chrome-remote-desktop >/dev/null 2>&1 || groupadd --system chrome-remote-desktop
RUN useradd --create-home --uid 10001 --shell /bin/bash crd \
 && usermod -aG chrome-remote-desktop crd \
 && test -x /opt/google/chrome-remote-desktop/start-host \
 && test -x /opt/google/chrome-remote-desktop/chrome-remote-desktop \
 && test -x /usr/bin/openbox-session \
 && test -x /usr/bin/xdpyinfo \
 && test -x /usr/bin/xhost

WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts ./scripts
RUN npm install --omit=dev
COPY . .
RUN mkdir -p /data/chrome-profile
EXPOSE 3000 6080
CMD ["sh", "scripts/start.sh"]
 /opt/google/chrome-remote-desktop/chrome-remote-desktop; then \
      sed -i -E 's/^XORG_DUMMY_VIDEO_RAM = [0-9]+ # KiB$/XORG_DUMMY_VIDEO_RAM = 3072 # KiB/' /opt/google/chrome-remote-desktop/chrome-remote-desktop \
      && echo "[CRD] Xorg virtual framebuffer video memory capped at 3072 KiB"; \
    else \
      echo "[CRD] XORG_DUMMY_VIDEO_RAM setting not found; keeping package default"; \
    fi

# Run the legacy single-process CRD host as an unprivileged account.
# The app itself remains root so Puppeteer can manage the shared Chrome profile.
RUN getent group chrome-remote-desktop >/dev/null 2>&1 || groupadd --system chrome-remote-desktop
RUN useradd --create-home --uid 10001 --shell /bin/bash crd \
 && usermod -aG chrome-remote-desktop crd \
 && test -x /opt/google/chrome-remote-desktop/start-host \
 && test -x /opt/google/chrome-remote-desktop/chrome-remote-desktop \
 && test -x /usr/bin/openbox-session \
 && test -x /usr/bin/xdpyinfo \
 && test -x /usr/bin/xhost

WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts ./scripts
RUN npm install --omit=dev
COPY . .
RUN mkdir -p /data/chrome-profile
EXPOSE 3000 6080
CMD ["sh", "scripts/start.sh"]
 /opt/google/chrome-remote-desktop/chrome-remote-desktop; then sed -i -E 's/^XORG_DUMMY_VIDEO_RAM = [0-9]+ # KiB$/XORG_DUMMY_VIDEO_RAM = 3072 # KiB/' /opt/google/chrome-remote-desktop/chrome-remote-desktop && echo "[CRD] Xorg virtual framebuffer video memory capped at 3072 KiB"; else echo "[CRD] XORG_DUMMY_VIDEO_RAM setting not found; keeping package default"; fi

# Run the legacy single-process CRD host as an unprivileged account.
# The app itself remains root so Puppeteer can manage the shared Chrome profile.
RUN getent group chrome-remote-desktop >/dev/null 2>&1 || groupadd --system chrome-remote-desktop
RUN useradd --create-home --uid 10001 --shell /bin/bash crd \
 && usermod -aG chrome-remote-desktop crd \
 && test -x /opt/google/chrome-remote-desktop/start-host \
 && test -x /opt/google/chrome-remote-desktop/chrome-remote-desktop \
 && test -x /usr/bin/openbox-session \
 && test -x /usr/bin/xdpyinfo \
 && test -x /usr/bin/xhost

WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts ./scripts
RUN npm install --omit=dev
COPY . .
RUN mkdir -p /data/chrome-profile
EXPOSE 3000 6080
CMD ["sh", "scripts/start.sh"]
 /opt/google/chrome-remote-desktop/chrome-remote-desktop; then \
      sed -i -E 's/^XORG_DUMMY_VIDEO_RAM = [0-9]+ # KiB$/XORG_DUMMY_VIDEO_RAM = 3072 # KiB/' /opt/google/chrome-remote-desktop/chrome-remote-desktop \
      && echo "[CRD] Xorg virtual framebuffer video memory capped at 3072 KiB"; \
    else \
      echo "[CRD] XORG_DUMMY_VIDEO_RAM setting not found; keeping package default"; \
    fi

# Run the legacy single-process CRD host as an unprivileged account.
# The app itself remains root so Puppeteer can manage the shared Chrome profile.
RUN getent group chrome-remote-desktop >/dev/null 2>&1 || groupadd --system chrome-remote-desktop
RUN useradd --create-home --uid 10001 --shell /bin/bash crd \
 && usermod -aG chrome-remote-desktop crd \
 && test -x /opt/google/chrome-remote-desktop/start-host \
 && test -x /opt/google/chrome-remote-desktop/chrome-remote-desktop \
 && test -x /usr/bin/openbox-session \
 && test -x /usr/bin/xdpyinfo \
 && test -x /usr/bin/xhost

WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts ./scripts
RUN npm install --omit=dev
COPY . .
RUN mkdir -p /data/chrome-profile
EXPOSE 3000 6080
CMD ["sh", "scripts/start.sh"]
