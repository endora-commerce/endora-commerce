---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/demo-composition': patch
---

**Breaking.** A sales channel with category assignments now shows only the categories assigned to it. A category is shown on such a channel when it and every one of its ancestors are assigned there. A channel with no category assignments still shows every category.

- `@endora-commerce/contracts`: `CatalogCategoryReadPort.servedOnChannel(categoryIds, channelId)` answers which of the given categories a channel shows: live, active, every ancestor active, and assigned under the rule above. A channel id that names no channel shows nothing. **It is a new required method**: an implementation of `CatalogCategoryReadPort`, and a test double of it, must add it.
- `@endora-commerce/mod-catalog`: the storefront category tree (also served by `GET /api/v1/external/catalog/categories`), the category page content, the `/c/` key resolve, the listing's `filter[category]` and its facets, the categories named on product cards and on the product page all follow the rule. A category the channel does not show answers `404 CATEGORY_NOT_FOUND`, and narrows a listing to nothing. The tree and content reads accept a `channel` query parameter and refuse one that differs from the channel the request resolved to. A child category created in the admin or by the bulk import copies its parent's channel assignments, and a root category keeps the binding to the default channel. On upgrade, a migration assigns every live category that is on no sales channel to the system-default channel; a category already on another channel is left where it is. A change to a category's channel assignment flushes the cached category reads.
- `@endora-commerce/demo-composition`: the demo category tree is assigned to the system-default channel, as its products are, and those assignments are withdrawn on reset.
