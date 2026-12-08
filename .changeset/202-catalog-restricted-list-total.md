---
"@endora-commerce/mod-catalog": patch
---

The admin product list of an administrator narrowed by a visibility category (`specs/202-product-visibility-rules/`), with no search, category, channel, stock or type filter, takes its total from the tab badge counts it already reads, so the visibility predicate runs twice per request instead of three times. The answer is unchanged.
