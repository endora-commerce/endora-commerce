---
"@endora-commerce/mod-catalog": minor
---

A product listing that reaches its 5-second time limit in the database answers `503 CATALOG_LISTING_TIMED_OUT` with `Retry-After: 10` instead of `500 INTERNAL`: a numbered page, and a list with a `q` in the default ordering or by name. The filter counts (`GET /api/v1/catalog/filters`) are now under the same limit and answer the same way. They had none, so a slow count held a database connection until it finished. The answer carries `Cache-Control: private, no-store` (#3576).

A storefront of its own should show the products when only the counts were refused, and must not read either refusal as an empty list. No migration.
