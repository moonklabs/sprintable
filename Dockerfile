# ─── Stage 1: Dependencies ───
FROM node:22-alpine AS deps
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/web/package.json apps/web/package.json
COPY packages/core-storage/package.json packages/core-storage/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/sdk/package.json packages/sdk/package.json
COPY packages/storage-api/package.json packages/storage-api/package.json
COPY packages/cli/package.json packages/cli/package.json
COPY ee/packages/storage-saas/package.json ee/packages/storage-saas/package.json
RUN pnpm install --frozen-lockfile --ignore-scripts

# ─── Stage 2: Build ───
FROM node:22-alpine AS builder
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/web/node_modules ./apps/web/node_modules
COPY --from=deps /app/packages ./packages
COPY . .

# Environment variables for build
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_FASTAPI_URL=http://localhost:8000
ARG LICENSE_CONSENT=
ENV NODE_ENV=production
ENV NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL
ENV NEXT_PUBLIC_SUPABASE_ANON_KEY=$NEXT_PUBLIC_SUPABASE_ANON_KEY
ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL
ENV NEXT_PUBLIC_FASTAPI_URL=$NEXT_PUBLIC_FASTAPI_URL
ENV LICENSE_CONSENT=$LICENSE_CONSENT

# story 5156 — this file is the one docker-compose.yml builds the frontend from (a user's own machine). Without a heap limit `pnpm build` died
# after about 45 seconds with «FATAL ERROR: Reached heap limit … JavaScript heap out of memory» on a Docker VM of 7.75 GiB (Node sizes the
# heap from the machine and webpack outgrew it). The limit must stay BELOW that VM's memory, not only above Node's default: the same VM
# ran out of memory itself («cannot allocate memory», exit 137) with 6144 — the value apps/web/Dockerfile uses on an 8 GB deploy worker where
# nothing else runs — and builds with 4096, alone and next to the backend build. Measured on 7.75 GiB; a smaller Docker VM was not tried.
# Builder stage only: the runner image does not carry it.
ENV NODE_OPTIONS=--max-old-space-size=4096

RUN pnpm build

# ─── Stage 3: Runtime ───
FROM node:22-alpine AS runner
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3108
ENV HOSTNAME=0.0.0.0

# Copy built artifacts
COPY --from=builder /app/apps/web/.next/standalone ./
COPY --from=builder /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder /app/apps/web/public ./apps/web/public
COPY --from=builder /app/packages/db/supabase/migrations ./migrations

# AC7: Environment validation script
COPY scripts/validate-env.sh /app/validate-env.sh
COPY scripts/run-migrations.sh /app/run-migrations.sh
RUN chmod +x /app/validate-env.sh /app/run-migrations.sh

# psql for migrations
RUN apk add --no-cache postgresql-client

EXPOSE 3108

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:3108/api/health || exit 1

# AC5: validate env → auto-run migrations (if DATABASE_URL set) → start
ENTRYPOINT ["/bin/sh", "-c", "/app/validate-env.sh && if [ -n \"$DATABASE_URL\" ]; then /app/run-migrations.sh \"$DATABASE_URL\"; fi && node apps/web/server.js"]
