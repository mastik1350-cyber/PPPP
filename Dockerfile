# Kav AI + Chromium with a persistent profile (for YouTube cookies)
FROM node:22-bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive \
    PUPPETEER_SKIP_DOWNLOAD=1 \
    CHROME_PATH=/usr/bin/chromium \
    CHROME_PROFILE_DIR=/data/chrome-profile

# Use Debian's Chromium package; this avoids downloading Google's signing key
# from dl.google.com during the Docker build.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates tar fonts-liberation fonts-noto-core \
      xvfb x11vnc novnc websockify chromium \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts ./scripts
RUN npm install --omit=dev
COPY . .
RUN mkdir -p /data/chrome-profile
EXPOSE 3000 6080
CMD ["sh", "scripts/start.sh"]
