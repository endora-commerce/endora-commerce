---
'@endora-commerce/contracts': minor
---

`url-redirect-matcher`: the sitemap's files are protected paths. `isProtectedPath` now also answers `true` for a single top-level segment that is a sitemap file name (`/sitemap-products-3.xml`, `/sitemap-pages.xml`, the rule `PROTECTED_SITEMAP_FILE_RE`, equal to `SITEMAP_FILE_NAME_RE`), and `PROTECTED_PATHS` gains `/seo-sitemaps`, the storefront route those names are rewritten to. So no URL redirect rule can be saved on them and the matcher never matches them, as for `/sitemap.xml`. A stored rule on such an address stops matching.
