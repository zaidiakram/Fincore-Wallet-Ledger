# One image for the API, the worker and migrations (same code, same version).
# Build from the repo root:  docker build -f backend/Dockerfile .
FROM node:24-alpine

WORKDIR /app
# Install dependencies first so this layer is cached when only source code changes.
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
RUN npm ci -w backend --no-audit --no-fund && npm cache clean --force

COPY backend/ backend/
WORKDIR /app/backend

# Non-root: the official image ships a "node" user.
USER node

EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 \
  CMD wget -qO- http://127.0.0.1:4000/health > /dev/null || exit 1

# TypeScript runs through tsx (no separate build step). Worker and migrations override this command.
CMD ["node", "--import", "tsx", "src/server.ts"]