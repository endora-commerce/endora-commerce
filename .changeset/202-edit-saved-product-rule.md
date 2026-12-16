---
"@endora-commerce/mod-product-visibility-rules": minor
"@endora-commerce/contracts": minor
---

A saved product rule can be read and its conditions edited (`specs/202-product-visibility-rules/`). `@endora-commerce/mod-product-visibility-rules` adds `GET /api/v1/admin/product-visibility/product-rules/:id` (`product_visibility:read`; the rule's definition, version as `ETag`, and the sales channels it governs). `POST …/website-rules/previews` now honours `If-Match`: a preview of a rule that changed since the version read answers `409 VERSION_CONFLICT`. The website rules screen opens a saved rule in the rule editor: a rule that governs no channel saves directly; one that governs a channel changes only through a preview of each channel's joining and leaving products, confirmed by the administrator. Choice options show by their label in the admin's language. `@endora-commerce/contracts`: `productRuleAttributesResponseSchema` (new in this release) answers `options` as `Array<{ key, labelDefault, label }>` rather than option keys, and `productRuleDetailSchema` / `ProductRuleDetail` are added.
