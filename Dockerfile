# Build stage
FROM node:20-alpine AS builder

WORKDIR /app

# Copy workspace manifests before install (must match package-lock.json workspaces)
COPY package*.json ./
COPY packages/review-engine/package.json ./packages/review-engine/
COPY packages/cli/package.json ./packages/cli/
COPY packages/mcp/package.json ./packages/mcp/
COPY packages/dsh/package.json ./packages/dsh/

# Install all dependencies (including devDependencies for Vite build)
RUN npm ci

# Copy source files
COPY . .

# Build the frontend
RUN npm run build

# Production stage
FROM node:20-alpine AS production

# Only clip-enabled installations need an encoder. Recordings are a read-only
# external mount and must never be copied into the build context.
ARG WITH_REPLAY_CLIPS=0
RUN if [ "$WITH_REPLAY_CLIPS" = "1" ]; then apk add --no-cache ffmpeg && ffmpeg -hide_banner -encoders 2>&1 | grep -q libvpx-vp9; fi

WORKDIR /app

# Copy workspace manifests for production dependency install
COPY package*.json ./
COPY packages/review-engine/package.json ./packages/review-engine/
COPY packages/cli/package.json ./packages/cli/
COPY packages/mcp/package.json ./packages/mcp/
COPY packages/dsh/package.json ./packages/dsh/

# Install only production dependencies
RUN npm ci --omit=dev

# Copy built frontend and server runtime (kept root-owned & read-only for USER node)
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/study.local ./study.local
COPY server.js ./
COPY lib ./lib
COPY docs/research/hero-notes-7.42a.json ./docs/research/
COPY lessons ./lessons
COPY packages/review-engine/src ./packages/review-engine/src
COPY packages/review-engine/data ./packages/review-engine/data
COPY packages/cli/src ./packages/cli/src
COPY packages/mcp/src ./packages/mcp/src

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8080

USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD sh -c 'wget --no-verbose --tries=1 --spider "http://127.0.0.1:${PORT:-8080}/health" || exit 1'

CMD ["node", "--max-old-space-size=384", "server.js"]
