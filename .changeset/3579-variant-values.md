---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
---

**Breaking.** The values of a variant are checked when they are written, and a value the product does not have is refused.

- `POST` and `PATCH /api/v1/admin/catalog/products/:productId/variants` and `createVariant` / `updateVariant` of `catalogProductCommandPort` refuse a value whose key is no variant axis of the product, or that its axis does not have, such as an option that does not exist: `400 ATTRIBUTE_VALUE_REJECTED`, with the key or the value in the details. A client that sent other keys or free text sends the value of an existing option of a variant attribute instead, and creates a missing option first. A product whose attribute set has no variant attribute refuses every value. A number sent as text (`"42"`) is stored as the number on a number attribute, and a number as its text on a text attribute. A missing axis is still accepted, and so is a value that is already stored and sent back unchanged.
- The two endpoints refuse a second complete variant with the same values: `409 VARIANT_COMBINATION_EXISTS`. The port stores it, so that a connector can exchange the values of two variants in two writes.
- `GET /api/v1/admin/catalog/products/:productId/variants` answers `problems` for each variant, and the *Variants* tab shows them: no value for an axis, a value that is gone, a key that is no variant attribute of the product, the same values as another variant.
- The shop no longer offers a variant that is incomplete or has the same values as another, unless the product has no other. Each variant of a product in `GET /api/v1/catalog/products/:slug` says so in the new field `offered`; it can still be ordered by its SKU.

Issue #3579.
