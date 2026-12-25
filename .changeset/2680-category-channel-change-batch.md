---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-search': patch
'@endora-commerce/mod-catalog': patch
---

**Breaking.** `CatalogCategoryReadPort` gains the required method `listProductIdsInSubtrees(categoryIds)`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change.

A write that assigns many categories to sales channels at once, such as a categories bulk import, no longer does a separate step for each category (issue #2680).

- `@endora-commerce/mod-search` collects the category channel changes of one commit and handles each channel once: one read of whether the channel shows only its assigned categories, then one read of the products under all the changed categories, or of the channel's products when that answer changed. A category deletion takes the same path.
- `@endora-commerce/mod-catalog` posts the storefront's category tag once per commit for such changes, not once per category.
- `@endora-commerce/contracts`: `CatalogCategoryReadPort` gains `listProductIdsInSubtrees(categoryIds)`, which is `listProductIdsInSubtree` over a set in one read. `catalog` implements it.
