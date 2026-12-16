---
"@endora-commerce/mod-i18n": minor
---

`@endora-commerce/mod-i18n` declares two more `FORBIDDEN` detail tokens, translated in en and pl, for an administrator whose product visibility is restricted (`specs/202-product-visibility-rules/` D32, FR-110). A client that maps `details.code` of a `403 FORBIDDEN` to a message gains two cases; neither sentence names a category.

- `errors.FORBIDDEN.product_visibility_restricted_product_feed_generate` — generating a product feed: en "Your role has limited product visibility, so it cannot generate product feeds. Ask an administrator with full product visibility."
- `errors.FORBIDDEN.product_visibility_restricted_product_feed_selection_update` — changing which products or prices a product feed holds: en "Your role has limited product visibility, so it cannot change which products or prices a product feed holds. Ask an administrator with full product visibility."
