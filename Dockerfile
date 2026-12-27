# The MCP server is TypeScript: compile it with the dev dependencies, ship only dist/
FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
COPY packages/core/package*.json ./packages/core/
COPY packages/api/package*.json ./packages/api/
COPY packages/mcp/package*.json ./packages/mcp/
RUN npm ci
COPY packages/core ./packages/core
COPY packages/mcp ./packages/mcp
RUN npm run build -w @anno-api/mcp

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
COPY --from=build /app/packages/mcp/dist ./packages/mcp/dist

# MCP server (not the default command): node packages/mcp/dist/server.js
# It keeps its accounts and tokens in SQLite; mount a volume on /data.
ENV STORAGE_PATH=/data/app.sqlite
RUN mkdir /data && chown node:node /data

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + (process.env.HEALTHCHECK_PATH || '/healthz')).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "packages/api/src/index.js"]
