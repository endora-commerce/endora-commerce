---
'@endora-commerce/mod-catalog': minor
---

`GET /api/v1/catalog/products` accepts `page` (issue #2698): page N of the listing in its default ordering, newest first, with `limit` products a page (1 to 96 beside `page`, 50 when absent). The answer adds `pageInfo: { page, pageSize }` (`productListPageInfoSchema` from `@endora-commerce/contracts`). Its `pagination.cursor` continues after the page, and `hasMore` says whether a product follows. A page past the end answers `200` with no product. A request without `page` answers exactly as before.

`page` is refused with `400 VALIDATION_FAILED`, on path `page`, when it is not an integer from 1 to 25 000, when it is repeated, and beside `cursor`, `q`, `ids`, `changedSince`, a `sort` other than `relevance` or `-createdAt`, `minPrice` or `maxPrice`. A `limit` above 96 beside `page` is refused on path `limit`, before the listing's cap of 200 applies. Numbered pages are read from PostgreSQL whatever `CATALOG_SEARCH_BACKEND` says. The page statement runs under a 5-second statement time limit, and reaching it fails the request with the ordinary server error. When the product count is cached for the caller and the page starts at least one full page beyond it, the page is answered empty without reading products.
