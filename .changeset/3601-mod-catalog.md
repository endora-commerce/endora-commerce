---
"@endora-commerce/mod-catalog": minor
"@endora-commerce/contracts": minor
---

**Breaking.** `description: null` or an empty text in a product update removes the description; it used to keep the old one. This holds for `PATCH /api/v1/admin/catalog/products/:id`, `PUT /api/v1/catalog/products/by-sku/:sku` and `catalogProductCommandPort.update`. A request without the field leaves the description alone, and the `PUT` may now leave it out: a known product keeps its text, a new one is created without (#3601).

New in `@endora-commerce/contracts`: `upsertProductRequestSchema` and `UpsertProductRequest`, the body of that `PUT`.
