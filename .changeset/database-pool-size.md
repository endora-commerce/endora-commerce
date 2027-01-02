---
"@endora-commerce/platform": minor
"@endora-commerce/cli": minor
---

The number of database connections one backend process may open is a setting of the deployment: `DATABASE_POOL_MAX`, 10 when it is empty, as before. Multiply it by the number of backend processes and keep the result below `max_connections` of PostgreSQL. A `compose.prod.yml` made before 0.118.0 has to pass the variable to the backend container: add `DATABASE_POOL_MAX: ${DATABASE_POOL_MAX:-}` beside `BACKEND_RATE_LIMIT_MAX`.
