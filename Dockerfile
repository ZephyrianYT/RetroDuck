FROM node:22-alpine
LABEL org.opencontainers.image.title="retro-hub" org.opencontainers.image.version="1.48.0"
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY server.mjs CHANGELOG.md ./
COPY core ./core
COPY public ./public
ENV PORT=8080 ROMS_DIR=/roms CORES_CACHE=/cache/cores NODE_ENV=production
RUN mkdir -p /cache/cores && chown -R node:node /cache
VOLUME ["/roms", "/cache"]
EXPOSE 8080
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/instance" || exit 1
CMD ["node", "server.mjs"]
