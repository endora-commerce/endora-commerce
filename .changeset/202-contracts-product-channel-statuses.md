---
'@endora-commerce/contracts': minor
---

`CatalogProductReadPort` (container name `catalogProductReadPort`, owner `catalog`) gains `listChannelStatuses(salesChannelId, productIds, options?)` (`specs/202-product-visibility-rules/`): the **stored** channel status (scope level `channel`) of each product on that channel — `'active'`, `'inactive'`, or `null` when the cell inherits the global status. Every id asked for is a key of the answered `Map`; per-language statuses are not consulted and no membership, archive or deletion filter applies, so the effective channel status is `stored ?? product.status`. `options.em` (the caller's MikroORM `EntityManager`, typed `unknown`) runs the read on the caller's transaction. Additive: an implementation of the port outside `catalog` must add the method.
