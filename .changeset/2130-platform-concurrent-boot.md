---
'@endora-commerce/platform': patch
---

**Starting the API and the worker at the same moment on a database that has never booted no longer aborts one of them on the default sales channel or the settings manifests** (issue #2130). Both processes run `DefaultChannelReconciler` and `ManifestReconciler` at boot; each found the same rows missing and inserted them, and the slower one failed on a duplicate key (Postgres `23505`) on `sales_channels`, `setting_groups` or `settings`. The inserts are now idempotent (`on conflict do nothing`). A setting group or setting is written together with its declared channel scope in one statement, so the process that loses the race reads the row back complete and reconciles it as a later boot would. The process that loses the default-channel race reports `no_change` with the channel the other one inserted. What the reconcilers update, what they leave to operators, and the dry-run path are unchanged.
