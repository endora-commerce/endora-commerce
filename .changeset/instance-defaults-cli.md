---
"@endora-commerce/cli": patch
---

Generated instances get the core application's runtime defaults:

- `endora new instance` writes a root `.dockerignore` that leaves every `.env` (at any depth, examples kept), `deploy/.env`, `node_modules`, build output, `backend/var` and `.git` out of the image build context; `endora upgrade` writes it into an instance that has none and leaves an existing one alone.
- `deploy/Dockerfile.backend` copies `apps/` and `backend/` instead of the whole tree, and runs the process as the base image's `node` user, owning the `backend/var` directory the compose example mounts a volume over.
- `compose.dev.yml` publishes every development service on `127.0.0.1`; `DEV_SERVICES_BIND_ADDRESS` in `.env` moves it. `developmentPublishedPorts` reads the bound form.
- `endora upgrade` reports an instance entry point that passes its own `trustedProxy` (or a Fastify `trustProxy`), which replaces what `TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_ADDRESSES` say. The analysis is exported as `@endora-commerce/cli/rules/trusted-proxy-entries.js`.
