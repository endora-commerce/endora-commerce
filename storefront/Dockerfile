# syntax=docker/dockerfile:1.7
# Storefront — Next.js 15 (App Router, SSR). Standalone output → slim runtime.
#
# Build from the REPO ROOT (pnpm workspace must be visible):
#   docker build -f storefront/Dockerfile \
#     --build-arg NEXT_PUBLIC_API_BASE_URL=https://api.example.com \
#     --build-arg NEXT_PUBLIC_SITE_URL=https://example.com \
#     --build-arg NEXT_PUBLIC_SALES_CHANNEL_CODE=pl_default \
#     --build-arg NEXT_PUBLIC_DEFAULT_LOCALE=en-US \
#     -t storefront .
#
# NEXT_PUBLIC_* values are inlined into the browser bundle at BUILD time, so they
# must be passed as build args. The server-side fetcher reads BACKEND_BASE_URL at
# RUNTIME (set by compose to the internal http://backend:3001).
#
# NEXT_PUBLIC_SITE_URL is this shop's own PUBLIC origin and is not an address of
# the backend. It is what every canonical link, the sitemap, robots.txt and
# llms.txt name. Build without it and the image serves `http://localhost:3000` in all of them —
# the fallback in storefront/lib/seo/site-url.ts — with nothing to say so, which
# is what every image this repository built did until 2026-09-06. It cannot be
# repaired on a running container: measured on this tree, `next build` inlines
# the value and drops the variable's name from `.next/server` entirely.
# `/robots.txt` and `/llms.txt` are rendered per request, and the origin in the
# addresses they name is that inlined value all the same.

FROM node:22.22.2-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app

# --- Workspace manifests, derived rather than listed ---
# Which directories are workspace members is stated once, in `pnpm-workspace.yaml`; this stage
# asks pnpm instead of keeping a second copy of the answer here. The list this replaced had
# already drifted twice in `backend/Dockerfile` and was missing two members here, and 63 more
# module packages are coming. See `scripts/collect-workspace-manifests.sh`.
#
# The collector runs over the paths this image builds from — the workspace description, the
# storefront and every package under `packages/` — and not over the whole build context, so
# the backend's and the admin's sources never enter this build. The members it does not see
# are members the install below does not ask for, and a member added under `packages/` is
# still found with nothing edited here.
FROM base AS manifests
WORKDIR /ctx
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY scripts/collect-workspace-manifests.sh scripts/
COPY storefront/package.json storefront/
COPY packages/ packages/
RUN sh scripts/collect-workspace-manifests.sh /manifests

# --- Build ---
FROM base AS build
# Manifests only, so this layer and the install below stay cached until a manifest, the
# lockfile or the workspace file changes — not on every source edit.
COPY --from=manifests /manifests/ ./
COPY tsconfig.base.json tsconfig.base.json
RUN pnpm install --frozen-lockfile --filter storefront... --filter @endora-commerce/cms-components

COPY packages/ packages/
COPY storefront/ storefront/
# `next build` runs ESLint, and `storefront/eslint.config.js` extends the
# repository-root one — which is outside this image's build context without
# this line. It failed non-fatally (`⨯ ESLint: Cannot find module
# '/app/eslint.config.js'`) so the build carried on and the lint step silently
# checked nothing. Same shape as `backend/Dockerfile`'s missing `scripts/`:
# a Dockerfile copying a subset while a build step needs a repo-root file.
COPY eslint.config.js eslint.config.js
# **No `COPY scripts/ scripts/` here, and that is a measurement rather than an omission.**
# A workspace package whose build runs a repository-root script — `tsc && node
# ../../scripts/copy-package-assets.mjs` is the shape — needs that script in the build
# context, and `backend/Dockerfile` and `admin/Dockerfile` copy the whole directory for
# exactly that reason. This image cannot: `storefront/tsconfig.json` includes `test/**`,
# `test/tailwind-module-package-sources.test.ts` imports `../../scripts/tailwind-source-scan.ts`,
# and that file imports `../backend/scripts/lib/workspace-packages.js` — which this image
# deliberately does not carry. Measured on this tree: with the line, `next build` fails on
# `Type error: Cannot find module '../backend/scripts/lib/workspace-packages.js'`; without
# it, the image builds. A root script this image can never hold is not a supply.
#
# So this file supplies **exactly the paths its build closure asks for**, which is a derived
# fact and one that moves without this file moving. That is how `build:admin` broke in
# pipeline 13398. The day a package in `storefront^...` grows such a build step,
# `backend/test/unit/ci/image-root-script-supply.test.ts` goes red naming the path, and the
# answer is a `COPY` of **that path**, not of the directory holding it.
#
# One path so far: every package's `build` starts by deleting its own `dist`
# (issue #443 — `tsc` deletes nothing, so the output of a deleted source otherwise survives
# every later build), and that step is a repository-root script.
COPY scripts/clean-package-dist.mjs scripts/clean-package-dist.mjs

# Every `@endora-commerce/*` package resolves through its own `exports` map at `./dist` (feature 080,
# T042), so all of the storefront's workspace dependencies are built, not just the one
# that ships a stylesheet. `storefront^...` is that dependency closure *without* the
# storefront itself — its own build has to run after the NEXT_PUBLIC_* args are set.
RUN pnpm --filter "storefront^..." run build

ARG NEXT_PUBLIC_API_BASE_URL
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_SALES_CHANNEL_CODE
ARG NEXT_PUBLIC_DEFAULT_LOCALE
ENV NEXT_PUBLIC_API_BASE_URL=$NEXT_PUBLIC_API_BASE_URL \
    NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL \
    NEXT_PUBLIC_SALES_CHANNEL_CODE=$NEXT_PUBLIC_SALES_CHANNEL_CODE \
    NEXT_PUBLIC_DEFAULT_LOCALE=$NEXT_PUBLIC_DEFAULT_LOCALE \
    NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter storefront run build

# --- Runtime ---
FROM base AS run
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
# Standalone bundle reproduces the monorepo layout (outputFileTracingRoot=repo root):
#   .next/standalone/storefront/server.js + .next/standalone/node_modules
# Owned by `node`, the user the server runs as below: Next.js writes its cache under
# `storefront/.next` while it serves.
COPY --from=build --chown=node:node /app/storefront/.next/standalone ./
COPY --from=build --chown=node:node /app/storefront/.next/static ./storefront/.next/static
COPY --from=build /app/storefront/public ./storefront/public
# The command is a supervising parent, not the server itself (issue #152). Docker restarts a
# container whose process has exited and does nothing for one that is only `unhealthy`, so a
# server that is alive but no longer answering stayed down. `scripts/supervise.mjs` runs
# `storefront/server.js` as its child, forwards SIGTERM/SIGINT/SIGHUP and the child's exit
# code, probes it over HTTP, and after a run of unanswered probes kills it and exits non-zero
# so the restart policy brings the container back. Dependency-free: it is one file beside the
# standalone tree. Its `STOREFRONT_SUPERVISOR_*` variables are in
# docs/docs/deployment/storefront-supervisor.md.
#
# Run it with an init in front (`init: true` in compose, `docker run --init`): the supervisor
# handles its signals as PID 1, but an init is what reaps an orphaned grandchild.
COPY --from=build /app/storefront/scripts/supervise.mjs ./storefront/scripts/supervise.mjs
# The unprivileged user the base image ships; nothing the server does needs root.
USER node
EXPOSE 3000
CMD ["node", "storefront/scripts/supervise.mjs", "storefront/server.js"]
