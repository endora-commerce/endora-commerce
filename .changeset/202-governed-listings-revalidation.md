---
"@endora-commerce/mod-catalog": patch
"@endora-commerce/contracts": minor
---

A product joining or leaving a sales channel that a website rule governs (`specs/202-product-visibility-rules/`) now shows on the storefront from the next request in product listings and category pages read from the database; storefront search and type-ahead follow once `@endora-commerce/mod-search`'s queued index has caught up (see that package's note on queued index updates), and a product that left the channel is never shown by them meanwhile. `@endora-commerce/mod-catalog`: when a batch of `sales_channels.membership_changed` events touches a governed channel, the storefront revalidation also drops the listing and search reads (`catalog:products`) once for that batch. The governed channels come from `productRuleGovernancePort`, read once per batch. A channel no rule governs keeps the 60 s cache window, and so does every channel while `product_visibility_rules` is off or absent. `@endora-commerce/contracts`: `CATALOG_PRODUCT_STOREFRONT_CACHE_TAGS.listings` (`'catalog:products'`) is added, the tag of every storefront product listing and search read.
