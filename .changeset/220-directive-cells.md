---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-seo': minor
'@endora-commerce/mod-import-export': minor
---

The groundwork for the robots directive and the canonical page in the import files (spec 220).

- `@endora-commerce/contracts`: `readSeoPageRobotsCell(cell)` reads a robots token in any letter case.
- `@endora-commerce/mod-seo`: the SEO screen, the product save and a file refuse a canonical cell through one check. For a file, each target page is looked up once, in batches.
- `@endora-commerce/mod-import-export`: the import report has a sentence for `invalid_robots` and for each `canonical_*` refusal (English and Polish).
