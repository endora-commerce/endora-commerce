---
'@endora-commerce/mod-filter-landing-pages': minor
---

`filter_landing_pages` serves the storefront: `GET /api/v1/storefront/filter-landing-pages/categories/:categoryId` lists a category's landing pages in the request's channel and language, and `GET /api/v1/storefront/filter-landing-pages/resolve` answers what a `/c/<key>/<slug>` address is — the landing page with its content and language alternates, a redirect, or `404 FILTER_LANDING_PAGE_NOT_FOUND`. The module now announces `filter_landing_pages.changed.v1` for the landing pages a category change affects (`cause: 'category'`), and drops the storefront's tagged landing reads after every change.
