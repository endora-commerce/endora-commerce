---
'@endora-commerce/mod-seo': patch
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-cms': patch
---

The sitemap follows changes within two minutes: only the files that hold a changed page are rendered again, and only those whose content changed are written.

- **`@endora-commerce/mod-catalog`, `@endora-commerce/mod-cms`** report the changes of their products, categories and pages to the sitemap themselves, a bulk import and a changed home page included.
- **`@endora-commerce/mod-seo`** follows the storefront address, languages, default robots and redirect rules of a channel, and the modules switched on or off. The whole sitemap is still refreshed every 6 hours, which repairs a change that was missed.
