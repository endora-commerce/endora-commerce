---
'@endora-commerce/platform': minor
---

`SettingsReadPort.getMany` takes an optional third argument, `options?: SettingsReadOptions` (exported from `@endora-commerce/platform/kernel`). With `options.em`, a MikroORM `EntityManager` such as the caller's write transaction, the read is made on that entity manager, past the settings cache, and nothing it reads is cached. `settings` drops its cache only after a write commits, so a caller that has waited for that write under a lock reads the committed value this way rather than the value the cache may still hold.

Additive: without the argument `getMany` reads through the cache as before, and an implementation of the port that ignores it still type-checks.
