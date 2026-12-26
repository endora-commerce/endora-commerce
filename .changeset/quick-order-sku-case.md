---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
---

Issue #3410: the catalog can look up SKUs ignoring letter case, on request.

- `CatalogProductReadPort.findBySkus` and `findVariantsBySkus` take an optional `matchCase` (`CatalogSkuMatchOptions`). Without it, or with `'exact'`, the lookup is exact as before, so every existing caller answers what it did. With `'insensitive'` it answers every live product or variant whose SKU equals a requested one ignoring letter case, each with its stored SKU and not collapsed to one per SKU, so a caller can tell one match from several. A SKU is still unique case-sensitively.
- A catalog migration indexes `lower("sku")` among live rows on `products` and `product_variants`.
