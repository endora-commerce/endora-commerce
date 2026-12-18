---
'@endora-commerce/contracts': minor
---

`SettingWriteValidator` gains an optional `transactional?: boolean`, and `SettingWriteValidationInput` an optional `em?: unknown`. A validator that sets `transactional: true` runs inside the settings write's Command and receives that write's transaction as `em` (a MikroORM `EntityManager`, typed `unknown` because contracts take no ORM dependency), so a transaction-scoped lock it takes is held until the value commits, and it reads what the write reads.

Additive and optional: a validator that leaves `transactional` unset runs before the Command, as before, and receives no `em`. Opt in only when the rule needs that lock. A transactional validator holds the write's transaction and its connection for as long as it runs, so one that resolves a host name or reads on another connection must not set it.
