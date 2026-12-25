---
"@endora-commerce/contracts": minor
---

**Breaking.** `CatalogProductReadPort` gains the required method `listAccessoryLinksBySourceIds(sourceProductIds)`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change.

The admin-only `accessory` product link kind:

- `adminProductLinkKindSchema` / `AdminProductLinkKind` (new): `related`, `up_sell`, `cross_sell` and `accessory`. `bulkCreateLinksRequestSchema.links[].kind` and the admin link reply `productLinkSchema.kind` now use it, so the admin link routes accept and answer `accessory`.
- `productLinkKindSchema` / `ProductLinkKind`, `CatalogProductLinkRow.kind`, `CatalogCreateProductLinkInput.kind` and `CatalogProductLinkPort` are unchanged: they keep the three public kinds, and no existing port method ever returns an `accessory` link.
- `CatalogProductReadPort` gains the required method `listAccessoryLinksBySourceIds(sourceProductIds)`, answering `CatalogAccessoryLinkRow[]` (`{ id, sourceProductId, targetProductId, position }`, new) ordered by position. Like every method of the port it has no visibility policy: callers pass ids they have already vetted, and accessory links are admin data that never reach a buyer.

The admin product list's attribute filter:

- `adminProductAttributeFiltersSchema` / `AdminProductAttributeFilters` (new): `[{ key, values }]`, with `ADMIN_PRODUCT_ATTRIBUTE_FILTER_KEYS_MAX` (10), `ADMIN_PRODUCT_ATTRIBUTE_FILTER_VALUES_MAX` (20 per key) and `ADMIN_PRODUCT_ATTRIBUTE_FILTER_TERMS_MAX` (50 in total); a key may be named once.
- `adminProductListFiltersSchema`, and so `resolveProductIdsRequestSchema`, gain the optional `attributeFilters`.
