---
'@endora-commerce/mod-inventory': patch
---

**`WarehouseChannelReconciler` is safe when the API and the worker boot together on a fresh database** (issue #2130). Both processes run it at boot. Each found the new default channel unassigned and inserted its default-warehouse assignment, and the slower one failed on `wca_unique_pair` and aborted its boot. The insert is now idempotent (`on conflict do nothing`), and `assignmentsCreated` counts what this process inserted. Promoting an existing assignment to the default is unchanged.
