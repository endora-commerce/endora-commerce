---
"@endora-commerce/mod-product-visibility-rules": patch
"@endora-commerce/mod-price-lists": patch
"@endora-commerce/mod-inventory": patch
"@endora-commerce/mod-catalog": patch
---

Fixes to the product visibility rules (`specs/202-product-visibility-rules/`):

- `@endora-commerce/mod-product-visibility-rules`: the website-rule worker runs its membership passes (`apply`, `evaluate`, `reconcile`) one at a time across processes, under a Postgres advisory lock. A pass that finds another running does not wait: an evaluation is skipped until the next 30 s poll, an apply or a reconcile is put back on the queue for 15 s. Each is logged at info. `startWebsiteRuleWorker` takes a required `lock` (`createWebsiteRulePassLock(emFactory, log)`), and `runWebsiteRuleJob` takes it as a sixth argument and answers `'ran' | 'skipped' | 'deferred'`. The steady-state evaluation no longer clears a product's mark when a flags generation swap or a flag refresh re-marked the product while the evaluation ran, so such a product no longer keeps a stale channel membership until the hourly reconcile.
- `@endora-commerce/mod-price-lists` and `@endora-commerce/mod-inventory`: a composition that passes `productVisibility` without `resolveAdminUserId` is refused on the first admin request that needs the caller's product scope, as `@endora-commerce/mod-catalog` already refuses it, instead of answering with the system's unrestricted scope. The modules' own compositions pass both and are unaffected.
- `@endora-commerce/mod-catalog`: a bulk edit's Restore (`product.bulk_update.restore`) shows on the dashboard's Recent Activity card again, as "restored product". The restricted bulk-operation list matches selections to products by primary key, and a bulk edit reads the requester's product visibility and a channel status's governance once per 25 products instead of once per product.
