# syntax=docker/dockerfile:1.7
# Admin — Vite + React SPA. Built to static assets, served by nginx.
#
# Build from the REPO ROOT (pnpm workspace must be visible):
#   docker build -f admin/Dockerfile \
#     --build-arg VITE_API_BASE_URL=https://api.example.com \
#     --build-arg VITE_STOREFRONT_BASE_URL=https://shop.example.com \
#     -t admin .
#
# VITE_API_BASE_URL is inlined into the bundle at BUILD time (host only, no
# /api/v1 suffix — the api-client appends the path). VITE_STOREFRONT_BASE_URL
# is the shop origin for admin storefront links and e-mail preview (issue #1879).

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
# admin and every package under `packages/` — and not over the whole build context, so the
# backend's and the storefront's sources never enter this build. The members it does not see
# are members the install below does not ask for (`--filter admin...`), and a member added
# under `packages/` is still found with nothing edited here.
FROM base AS manifests
WORKDIR /ctx
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY scripts/collect-workspace-manifests.sh scripts/
COPY admin/package.json admin/
COPY packages/ packages/
RUN sh scripts/collect-workspace-manifests.sh /manifests

FROM base AS build
# Manifests only, so this layer and the install below stay cached until a manifest, the
# lockfile or the workspace file changes — not on every source edit.
COPY --from=manifests /manifests/ ./
COPY tsconfig.base.json tsconfig.base.json
RUN pnpm install --frozen-lockfile --filter admin... --filter @endora-commerce/cms-components

COPY packages/ packages/
COPY admin/ admin/
# A workspace package whose build runs a repository-root script — `tsc && node
# ../../scripts/copy-package-assets.mjs` is the shape — needs that script inside the build
# context, so `scripts/` is one of this image's inputs and not a developer convenience.
# **Which packages those are is a property of the build closure below**, derived from every
# member's manifest, and it moves without this file moving: `build:admin` of pipeline 13398
# died on `Cannot find module '/app/scripts/copy-package-assets.mjs'` because a member of
# the closure had grown such a build step while this Dockerfile had not grown this line.
# Nothing in a source-tree check sees an absent one; the rule is
# `backend/test/unit/ci/image-root-script-supply.test.ts`, over all three images.
COPY scripts/ scripts/

# Every `@endora-commerce/*` package resolves through its own `exports` map at `./dist` (feature 080,
# T042), so all of admin's workspace dependencies are built, not just the one that ships a
# stylesheet. `admin^...` is admin's dependency closure *without* admin itself — running
# `admin`'s own build here would be `vite build` before the API base URL is set.
RUN pnpm --filter "admin^..." run build

ARG VITE_API_BASE_URL
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
ARG VITE_STOREFRONT_BASE_URL
ENV VITE_STOREFRONT_BASE_URL=$VITE_STOREFRONT_BASE_URL
# The deployment whose overlay admin layers the bundle holds
# (`specs/190-overlay-full-modules/` FR-081): `vite.config.ts` selects
# `src/deployments/<DEPLOYMENT>.generated.ts`, and unset is bare core's `none`.
# The layers live under `backend/src/apps/`, so that directory is copied too.
ARG DEPLOYMENT
ENV DEPLOYMENT=$DEPLOYMENT
COPY backend/src/apps/ backend/src/apps/
RUN pnpm --filter admin run build

# The content policy in `admin/nginx.conf` admits the API origin this bundle was just built
# against. Unset, the bundle falls back to http://localhost:3001, and so does the policy.
RUN origin="${VITE_API_BASE_URL:-http://localhost:3001}" && sed "s|\${ADMIN_API_ORIGIN}|${origin%/}|g" admin/nginx.conf > /tmp/admin-nginx.conf

# --- Runtime: static files behind nginx ---
FROM nginx:1.27-alpine AS run
# nginx runs as the image's own unprivileged `nginx` user rather than as root. Three things
# follow: the `user` directive goes (only root can switch users), the pid file moves to
# /tmp, and the cache directory that holds nginx's temporary files becomes that user's.
# The server listens on 8080, because only root may bind a port below 1024.
RUN sed -i -e '/^user /d' -e 's|^pid .*|pid /tmp/nginx.pid;|' /etc/nginx/nginx.conf \
  && chown -R nginx:nginx /var/cache/nginx
COPY --from=build /tmp/admin-nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/admin/dist /usr/share/nginx/html
USER nginx
EXPOSE 8080
