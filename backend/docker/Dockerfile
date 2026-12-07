# syntax=docker/dockerfile:1.7
# One image for api + worker (runtime target) and a separate migrator target.
ARG NODE_IMAGE=node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

# ---------- dependencies (incl. dev, for build + migrate) ----------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

# ---------- build ----------
FROM deps AS build
COPY tsconfig.json tsconfig.build.json prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src
RUN npx prisma generate && npm run build

# ---------- migrator: runs `prisma migrate deploy` as the schema owner ----------
FROM deps AS migrator
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
# Fetch the schema engine at build time (install scripts were skipped in `deps`).
RUN npm rebuild @prisma/engines prisma
COPY prisma.config.ts ./
COPY prisma ./prisma
# pg-boss schema + queues + app-role grants (self-contained script, run after migrate deploy).
COPY --from=build /app/dist/scripts/bootstrapQueue.js ./dist/scripts/bootstrapQueue.js
RUN groupadd -g 10001 callsync && useradd -u 10001 -g 10001 -M -s /usr/sbin/nologin callsync
ENV HOME=/tmp NODE_ENV=production
USER 10001:10001
CMD ["sh", "-c", "node node_modules/prisma/build/index.js migrate deploy && node dist/scripts/bootstrapQueue.js"]

# ---------- runtime: production deps only, non-root ----------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
# --legacy-peer-deps: don't auto-install @prisma/client's build-time peers (prisma CLI, typescript).
# Runtime peers that ARE needed (e.g. @opentelemetry/api for pg-boss) are listed as direct deps.
RUN npm ci --omit=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
COPY --from=build /app/dist ./dist
RUN groupadd -g 10001 callsync && useradd -u 10001 -g 10001 -M -s /usr/sbin/nologin callsync \
 && mkdir -p /data/recordings && chown 10001:10001 /data/recordings && chmod 700 /data/recordings
USER 10001:10001
EXPOSE 3000
CMD ["node", "dist/api/server.js"]
