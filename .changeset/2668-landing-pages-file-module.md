---
'@endora-commerce/mod-filter-landing-pages': minor
---

Filter landing pages can be exported and imported as a file, one row per page and language. The module publishes `filterLandingPageReadPort` and `filterLandingPageCommandPort`; an import names every refused row and applies the others as one audited change, `filter_landing_page.import`. It never deletes a page or a language and never changes the introduction or the footer. The module now requires `admin_roles` and `_i18n`, which every deployment has.
