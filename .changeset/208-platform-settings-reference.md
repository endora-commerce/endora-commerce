---
"@endora-commerce/platform": minor
---

A `core` migration adds the nullable `settings.reference_source` and `settings.reference_filter` columns. The `Setting` entity carries `referenceSource` and `referenceFilter`, and the manifest reconciler inserts them and keeps them in sync with the manifest on every boot. Rolling the migration back requires rolling the code back too, because the entity and the reconciler name both columns.
