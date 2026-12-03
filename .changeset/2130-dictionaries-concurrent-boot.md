---
'@endora-commerce/mod-dictionaries': patch
---

**The dictionary seed reconciler is safe when the API and the worker boot together on a fresh database** (issue #2130). Both processes run it at boot. Each read the same countries and Polish translations as missing and inserted them, and the slower one failed on `countries_pkey` and aborted its boot. Missing countries and translations now go in one statement per table, in key order, with `on conflict do nothing`, and the summary counts what this process inserted. A seeded country whose alpha-3 code, numeric code or default flag another row already holds is now skipped rather than failing the boot. Existing rows are still never updated.
