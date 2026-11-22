FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000

# Copy workspace package manifests
COPY package*.json ./
COPY packages/core/package*.json ./packages/core/
COPY packages/api/package*.json ./packages/api/
COPY packages/mcp/package*.json ./packages/mcp/

# Install production dependencies only
RUN npm ci --omit=dev

# Copy source packages
COPY packages/core ./packages/core
COPY packages/api ./packages/api

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + (process.env.HEALTHCHECK_PATH || '/healthz')).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "packages/api/src/index.js"]
