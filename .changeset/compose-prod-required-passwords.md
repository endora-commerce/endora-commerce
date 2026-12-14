---
"@endora-commerce/cli": minor
---

`endora new instance` renders production compose examples that need a database password and a
Redis password before they start. In `deploy/compose.prod.yml` and
`deploy/three-host/compose.backend.yml`, `POSTGRES_PASSWORD` is now a required
`${POSTGRES_PASSWORD:?…}` expansion, so `docker compose` stops with a message naming it while it
is unset or empty, where it used to interpolate an empty value with a warning. Redis now starts
with `--requirepass` from a new required `REDIS_PASSWORD`. The backend's `REDIS_URL` is
`redis://:${REDIS_PASSWORD}@redis:6379`, and the Redis healthcheck authenticates through
`REDISCLI_AUTH`.

The matching `.env.example` files leave `POSTGRES_PASSWORD` and the new `REDIS_PASSWORD` empty
instead of carrying a placeholder. Each comes with how to generate it: `openssl rand -hex 32`,
hex because the value goes unescaped into `DATABASE_URL` and `REDIS_URL`.

`compose.dev.yml` is unchanged. Its values keep their inline defaults, and its Redis takes no
password. Instances scaffolded earlier keep their own files: `endora upgrade` does not rewrite
`deploy/`. To adopt the change there, add a `REDIS_PASSWORD` to the deployment's `.env` and apply
the same edits to the compose file.
