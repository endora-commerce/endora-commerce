---
'@endora-commerce/mod-transactional-emails': patch
---

**Starting the API and the worker at the same moment on a database that has never booted no longer aborts one of them** (issue #2066). Both processes reconcile the declared transactional e-mails at boot; each read the same definitions as missing and inserted them, and the slower one failed with `manifest reconciliation failed` on a duplicate key (Postgres `23505`) on `transactional_emails`. The insert of a missing definition is now idempotent (`on conflict ("code") do nothing`), and a definition another process inserted first is refreshed as a later boot would refresh it. What the reconciler updates, what it leaves to operators and what it prunes are unchanged.
