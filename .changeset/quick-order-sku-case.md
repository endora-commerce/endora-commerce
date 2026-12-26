---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-quick-order': minor
---

Issue #3410: the quick-order import matches a SKU regardless of letter case when only one product matches.

- `CatalogProductReadPort.findBySkus` and `findVariantsBySkus` take an optional `matchCase` (`CatalogSkuMatchOptions`). Without it, or with `'exact'`, the lookup is exact as before, so every existing caller answers what it did. With `'insensitive'` it answers every live product or variant whose SKU equals a requested one ignoring letter case, each with its stored SKU and not collapsed to one per SKU, so a caller can tell one match from several. A SKU is still unique case-sensitively.
- A catalog migration indexes `lower("sku")` among live rows on `products` and `product_variants`.
- The quick-order import, for the buyer and for the operator, asks exactly first. A SKU still unmatched is asked again ignoring letter case: one candidate is the match, and the recognised row shows the product's real SKU; two or more stay `product_not_found`, and the rejected row carries the new optional `ambiguousLetterCase: true` (`rejectedQuickOrderItemSchema`). The rejection reasons are unchanged. Only candidates the buyer or the administrator may see are counted.
- The operator's import preview names the reason for such a row: "More than one product has this SKU in a different letter case. Enter the SKU exactly as it is written.", in English and Polish. The storefront's quick-order page, which is not published as a package, says the same.
