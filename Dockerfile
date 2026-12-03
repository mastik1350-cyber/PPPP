# Kav AI + a real, persistent Chrome (for YouTube cookies that stay fresh)
FROM node:22-bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive \
    PUPPETEER_SKIP_DOWNLOAD=1 \
    CHROME_PATH=/usr/bin/google-chrome-stable \
    CHROME_PROFILE_DIR=/data/chrome-profile

# xvfb/x11vnc/novnc are used only by LOGIN_MODE=1 (the one-time login on your own computer)
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg tar fonts-liberation fonts-noto-core \
      xvfb x11vnc novnc websockify \
 && curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
 && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/google-chrome.list \
 && apt-get update && apt-get install -y --no-install-recommends google-chrome-stable \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts ./scripts
RUN npm install --omit=dev      # postinstall downloads yt-dlp into bin/
COPY . .
RUN mkdir -p /data/chrome-profile
EXPOSE 3000 6080
CMD ["sh", "scripts/start.sh"]
