---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-url-redirects': minor
---

URL redirects names the administrator behind a bulk deletion and a tester run, beside the id it already answered.

- `@endora-commerce/contracts`: `urlRedirectOperationSchema` adds `requestedByName` and `urlRedirectTestRunSchema` adds `createdByName`, each a string or `null` and always present.
- `@endora-commerce/mod-url-redirects`: `GET /operations` and every answer that carries a tester run (`GET /test-runs`, `GET /test-runs/:id`, `POST /test-runs/live`, `POST /test-runs/:id/cancel`) give the administrator's first and last name, else the e-mail, also for an account deleted since. The *Bulk deletions* page shows that name under *Deleted by*, *You* for the caller's own rows, and the id when there is no name. The names are read from `admin_users` once per answer; the module declares it as `degrades-without` rather than as a dependency, so without `admin_users` the names are `null` and the ids stay. The audit log keeps recording the id only.
