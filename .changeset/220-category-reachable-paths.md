---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
---

**Breaking.** `CatalogCategoryReadPort` gains the required method `reachableStorefrontPaths(categoryIds, channelId)`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change.

`CatalogCategoryReadPort.reachableStorefrontPaths(categoryIds, channelId)` answers, per category, the logical storefront path in every channel language where an anonymous visitor reaches it (category id → language code, the channel's spelling → path, no language prefix); a category not reached is absent. Only categories the channel shows count, by the rule of `servedOnChannel`, which the category tree and listings follow too.
