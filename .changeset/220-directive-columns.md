---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-seo": minor
"@endora-commerce/mod-import-export": minor
---

The import/export files carry each page's robots directive and canonical page (specs 216 and 220).

- `@endora-commerce/contracts`: `SEO_META_SHEET_VALUE_COLUMNS` has the rows `robots` and `canonical`, after `ogImageUrl`; both refuse `NULL`.
- `@endora-commerce/mod-import-export`: the SEO metadata sheet exports and imports the two columns, and the products file's `seo:robots` and `seo:canonical` are documented.
- `@endora-commerce/mod-seo`: an import of the sheet and its undo write the two values, restore them, and announce the pages they changed, with every page that names one of them as its canonical page, through `SEO_PAGE_DIRECTIVES_CHANGED_EVENT`. An undo made while CMS is off names no key for a CMS page instead of failing.
- `@endora-commerce/mod-seo`: the storefront is told of up to 1 000 changed pages in one call instead of 200, which shortens a large import.
