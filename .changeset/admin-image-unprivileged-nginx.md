---
"@endora-commerce/cli": patch
---

The deployment examples `endora new instance` writes give the admin a smaller build context, and run nginx unprivileged. `deploy/Dockerfile.admin` copies `admin/` and `apps/` instead of the whole instance root, and its run stage runs nginx as the base image's `nginx` user on port 8080. The pid file moves to `/tmp`, and nginx's cache directory belongs to that user. The `admin` service in `deploy/compose.prod.yml` and `deploy/three-host/compose.admin.yml` publishes `${ADMIN_HOST_PORT}:8080` and probes port 8080. The `Dockerfile` written by `endora new storefront` runs the server as `node`, and owns `.next/standalone` and `.next/static` by that user. `endora upgrade` does not rewrite these files: the 0.115.0 upgrade notes give the lines for an existing instance.
