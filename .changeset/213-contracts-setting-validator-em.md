---
'@endora-commerce/contracts': minor
---

`SettingWriteValidationInput` gains an optional `em?: unknown`: the settings write's own transaction (a MikroORM `EntityManager`, typed `unknown` because contracts take no ORM dependency). `settings` now hands it to every contributed write validator, so a validator can take a transaction-scoped lock that is held until the value commits, and read what the write reads.

Additive and optional: an existing validator ignores it and keeps working, and a validator written against it must still accept its absence.
