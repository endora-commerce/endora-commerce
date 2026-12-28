---
"@endora-commerce/mod-catalog": minor
---

**Breaking.** `description: null` or an empty text in a product update removes the description; it used to keep the old one. This holds for `PATCH /api/v1/admin/catalog/products/:id`, `PUT /api/v1/catalog/products/by-sku/:sku` and `catalogProductCommandPort.update`. A `PATCH` or a port call without the field leaves the description alone (#3601).
