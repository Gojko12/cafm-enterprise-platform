# V109 (Section 158): WP-4 production container image for the CAFM Enterprise
# Platform (web portal + mobile PWA). Multi-stage: the build stage installs
# dependencies and runs the full cloud build (code-health gate, shared schema,
# mobile PWA, wasm copy, Next.js); the runtime stage ships the workspace on
# node:20-bookworm-slim and starts Next.js exactly like render.yaml does.
# Plan/BIM files live in the app volume (/app/apps/web-portal/.data); see
# docker-compose.yml and docs/DOCKER-START.md.
FROM node:20-bookworm-slim AS build
WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*
# Same pnpm as package.json "packageManager" (9.15.9), via corepack.
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
# Browser-side tokens are baked in at BUILD time (NEXT_PUBLIC_ for Next.js,
# VITE_ for the mobile PWA) - the same pattern as the Render pipeline.
# docker-compose.yml fills both build args from CAFM_SYNC_TOKEN in .env.
ARG NEXT_PUBLIC_CAFM_SYNC_TOKEN
ARG VITE_CAFM_SYNC_TOKEN
ENV NEXT_PUBLIC_CAFM_SYNC_TOKEN=$NEXT_PUBLIC_CAFM_SYNC_TOKEN \
    VITE_CAFM_SYNC_TOKEN=$VITE_CAFM_SYNC_TOKEN
# Workspace manifests first so the dependency install layer-caches cleanly.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web-portal/package.json apps/web-portal/
COPY apps/mobile-app/package.json apps/mobile-app/
COPY packages/shared-schema/package.json packages/shared-schema/
COPY services/functions-core/package.json services/functions-core/
RUN pnpm install --frozen-lockfile
# Sources, then the same build the Render pipeline runs (build-cloud.cjs:
# code-health gate, shared-schema build, mobile PWA into public/mobile,
# wasm copy, next build with the .next-cloud distDir).
COPY . .
RUN pnpm run build:cloud

FROM node:20-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
COPY --from=build /app /app
# Writable volume target for plan/BIM files (LocalFileStorageAdapter root).
RUN mkdir -p /app/apps/web-portal/.data \
  && chown -R node:node /app/apps/web-portal/.data
EXPOSE 3000
USER node
WORKDIR /app/apps/web-portal
# Same start command as render.yaml.
CMD ["pnpm", "exec", "next", "start", "--hostname", "0.0.0.0", "--port", "3000"]
