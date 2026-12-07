---
"@endora-commerce/mod-i18n": minor
---

`@endora-commerce/mod-i18n` declares two new `FORBIDDEN` detail tokens, translated in en and pl, for an administrator whose product visibility is restricted (`specs/202-product-visibility-rules/` FR-100): `errors.FORBIDDEN.product_visibility_restricted_api_key_create` (creating an API key) and `errors.FORBIDDEN.product_visibility_restricted_impersonation_start` (starting an impersonation). A client that maps `details.code` of a `403 FORBIDDEN` to a message gains two cases. Both sentences say that the role has limited product visibility and ask for an administrator with full visibility; neither names a category.

It also adds `apiKeys.create.restricted.hint` (en "Limited product visibility: this role cannot create API keys.", pl "Ograniczona widoczność produktów: ta rola nie może tworzyć kluczy API."), the short reason the API keys screens show beside the create they disable for such an administrator (FR-102).
