---
"@endora-commerce/mod-i18n": minor
---

`@endora-commerce/mod-i18n` declares seven new `FORBIDDEN` detail tokens, translated in en and pl, for an administrator whose product visibility is restricted (`specs/202-product-visibility-rules/` FR-087, FR-100). A client that maps `details.code` of a `403 FORBIDDEN` to a message gains seven cases. Every sentence says that the role has limited product visibility and asks for an administrator with full visibility; none names a category.

- `errors.FORBIDDEN.product_visibility_restricted_api_key_create` — creating an API key: en "Your role has limited product visibility, so it cannot create API keys. Ask an administrator with full product visibility."
- `errors.FORBIDDEN.product_visibility_restricted_impersonation_start` — starting an impersonation: en "Your role has limited product visibility, so it cannot log in as a customer. Ask an administrator with full product visibility."
- `errors.FORBIDDEN.product_visibility_restricted_product_feed_create` — creating a product feed: en "Your role has limited product visibility, so it cannot create product feeds. Ask an administrator with full product visibility."
- `errors.FORBIDDEN.product_visibility_restricted_product_feed_duplicate` — duplicating a product feed: en "Your role has limited product visibility, so it cannot duplicate product feeds. Ask an administrator with full product visibility."
- `errors.FORBIDDEN.product_visibility_restricted_product_feed_token_rotate` — replacing a product feed's link: en "Your role has limited product visibility, so it cannot replace a product feed's link. Ask an administrator with full product visibility."
- `errors.FORBIDDEN.product_visibility_restricted_product_feed_download` — downloading a product feed file: en "Your role has limited product visibility, so it cannot download product feed files. Ask an administrator with full product visibility."
- `errors.FORBIDDEN.product_visibility_restricted_product_feed_delivery_update` — saving a product feed's delivery settings: en "Your role has limited product visibility, so it cannot save a product feed's delivery settings. Ask an administrator with full product visibility."

It also adds `apiKeys.create.restricted.hint` (en "Limited product visibility: this role cannot create API keys.", pl "Ograniczona widoczność produktów: ta rola nie może tworzyć kluczy API."), the short reason the API keys screens show beside the create they disable for such an administrator (FR-102).
