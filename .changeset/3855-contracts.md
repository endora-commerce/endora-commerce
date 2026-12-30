---
"@endora-commerce/contracts": minor
---

The quick order finds a variant by its SKU (#3855). A hit of `CatalogQuickSearchPort` may carry `matchedVariants`, and a result of `GET /api/v1/quick-order/search` `variants`: at most ten variants whose own SKU matched, each with its SKU and, in the API, its label. `matchedOn` says `sku` for them too. A recognised line of `GET /api/v1/quick-order/preview` may carry `variantLabel`. All of it is optional.
