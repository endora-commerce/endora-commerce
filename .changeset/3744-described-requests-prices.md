---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-price-lists': minor
---

The API description lists what the price book lists, the price history, the price explanation, the two price writes, the
display mode overrides and the resolved price of a product accept (issue #3744). Each of these requests now has a schema
in `@endora-commerce/contracts`.

A request accepted until now is still accepted. `GET /api/v1/storefront/products/:id/resolved-price` failed with
`500 INTERNAL` for a repeated `currency` and for a `variantId` that is empty or no id; both are now refused with
`400 VALIDATION_FAILED`. It also recognises a `variantId` in capital letters or without hyphens, for which it answered
the price of the product.

`PUT /api/v1/admin/price-books/:id/rows` names a wrong body before a missing version, where a request has both.
