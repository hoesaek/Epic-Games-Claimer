FROM node:24-trixie-slim

LABEL org.opencontainers.image.source="https://github.com/hoesaek/Epic-Games-Claimer"

ENV NODE_ENV=production \
    IN_CONTAINER=1 \
    DATA_DIR=/data \
    DISPLAY=:99

# Chromium + virtual screen (Xvfb) + remote access (x11vnc, noVNC)
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        chromium \
        fonts-liberation \
        fonts-noto-color-emoji \
        novnc \
        tini \
        websockify \
        x11vnc \
        xvfb \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY app/ ./
COPY entrypoint.sh /usr/local/bin/entrypoint.sh

# sed: protects against a checkout made on Windows with CRLF line endings
RUN sed -i 's/\r$//' /usr/local/bin/entrypoint.sh \
    && chmod +x /usr/local/bin/entrypoint.sh \
    && mkdir -p /data /tmp/.X11-unix \
    && chmod 1777 /tmp/.X11-unix \
    && chown node:node /data

VOLUME /data
EXPOSE 8080 6080

HEALTHCHECK --interval=60s --timeout=10s --start-period=20s \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

ENTRYPOINT ["tini", "--", "/usr/local/bin/entrypoint.sh"]
CMD ["node", "index.js"]
