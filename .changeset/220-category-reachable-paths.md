---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
---

`CatalogCategoryReadPort.reachableStorefrontPaths(categoryIds, channelId)` answers, per category, the logical storefront path in every channel language where an anonymous visitor reaches it (category id → language code, the channel's spelling → path, no language prefix); a category not reached is absent. Only categories the channel shows count, by the rule of `servedOnChannel`, which the category tree and listings follow too. An implementation of the port outside `catalog` must add the method.
