# Offline-Tagflow Production App Image (Next.js + Antigravity CLI `agy`)
FROM node:20-bookworm-slim AS builder

WORKDIR /app

# Install curl/ca-certificates for Next/postinstall tooling if needed
RUN apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Install dependencies cleanly (ensure public/ exists for postinstall pdf.worker copy)
COPY package.json package-lock.json ./
RUN mkdir -p public \
    && npm ci --no-audit --no-fund

# Copy source and build Next.js production bundle
COPY . .
RUN npm run postinstall \
    && npm run build \
    && npm prune --omit=dev

# ── Runtime Stage ────────────────────────────────────────────────────────────
FROM node:20-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    STORAGE_PATH=/app/storage \
    NEXT_TELEMETRY_DISABLED=1 \
    PATH="/root/.local/bin:${PATH}"

# System tools required for agy CLI installer, healthchecks, and runtime TLS
RUN apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Install Antigravity CLI (`agy`) and expose globally on PATH
RUN curl -fsSL https://antigravity.google/cli/install.sh | bash \
    && ln -sf /root/.local/bin/agy /usr/local/bin/agy \
    && agy --version

# Copy production build, pruned dependencies, and static assets
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/next.config.ts ./next.config.ts
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/node_modules ./node_modules

# Pre-create persistent mount targets for storage and agy OAuth session state
RUN mkdir -p /app/storage /root/.gemini /root/.config/antigravity

EXPOSE 3000

CMD ["sh", "-c", "exec ./node_modules/.bin/next start -H ${HOSTNAME:-0.0.0.0} -p ${PORT:-3000}"]
