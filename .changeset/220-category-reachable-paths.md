---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
---

`CatalogCategoryReadPort.reachableStorefrontPaths(categoryIds, channelId, options?)` answers, per category, the logical storefront path in every channel language where an anonymous visitor reaches it (category id → language code, the channel's spelling → path, no language prefix); a category not reached is absent. With `{ memberOnly: true }` only categories shown on the channel count: every category on a channel with no category assignments, else the assigned ones — the rule the category tree and listings already follow. An implementation of the port outside `catalog` must add the method.
