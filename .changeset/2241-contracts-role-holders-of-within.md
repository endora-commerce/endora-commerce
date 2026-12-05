---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-customer-accounts": minor
---

`CustomerAccountRoleCommandPort.holdersOfWithin(em, organizationId, roleId)` (issue #2241): lists every account holding an Organization role, blocked and deleted ones included, on the caller's `EntityManager` and transaction. It takes no lock, writes nothing and loads nothing into the caller's unit of work. `customer_accounts` implements it on `customerAccountRoleCommandPort`.

`CustomerAccountRoleCommandPort` is now generic over the caller's `EntityManager` type, `CustomerAccountRoleCommandPort<EM = unknown>`, because `@endora-commerce/contracts` holds no MikroORM import (`AdminNotificationRecordPort` is the precedent). Resolve it as `CustomerAccountRoleCommandPort<EntityManager>`; the bare name still compiles, with `em` typed `unknown`.

**Deprecated since 0.115.0: `CustomerAccountRoleCommandPort.holdersOf`**, the same read on a database connection of its own. It may be removed from 0.116.0. Pass the `EntityManager` your Command runs on:

- old: `customerAccountRoleCommandPort.holdersOf(organizationId, roleId)`
- new: `customerAccountRoleCommandPort.holdersOfWithin(ctx.em, organizationId, roleId)`

A class that implements `CustomerAccountRoleCommandPort` must now implement `holdersOfWithin`. `customer_accounts` is the only implementer.
