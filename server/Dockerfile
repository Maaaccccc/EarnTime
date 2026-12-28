FROM node:22-alpine
WORKDIR /app/server
ENV NODE_ENV=production DATA_DIR=/data GAMES_DIR=/app/games APK_DIR=/app/APKUpdate PORT=8080
COPY server/package*.json ./
RUN npm ci --omit=dev
COPY server/ ./
COPY games/ /app/games/
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://localhost:8080/healthz || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.js"]
