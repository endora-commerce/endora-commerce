---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-seo': minor
'@endora-commerce/mod-import-export': minor
---

The products import can write the robots directive and the canonical page (spec 220). No import file has these columns yet: the file adapter that reads `SEO_PRODUCT_FILE_COLUMNS` comes with spec 216.

- `@endora-commerce/contracts`: `SEO_PRODUCT_FILE_COLUMNS` has the rows `seo:robots` and `seo:canonical`, both refusing `NULL`. `readSeoPageRobotsCell(cell)` reads a robots token in any letter case.
- `@endora-commerce/mod-seo`: a check for each column, refusing one cell at a time as `invalid_robots` or `canonical_*`. The SEO screen, the product save and a file refuse a canonical cell through the same check. `seoProductMetaWritePort` stores `robots` and `canonical` beside the five metadata fields. A product change drops the cached directives of the product's page only when its robots directive or canonical changed, not on every SEO change.
- `@endora-commerce/mod-import-export`: the import report has a sentence for each of these refusals (English and Polish).
