---
'@endora-commerce/mod-filter-landing-pages': minor
'@endora-commerce/contracts': minor
'@endora-commerce/mod-cms': patch
---

The filter landing page screens need no permission beyond `filter_landing_pages:read` and `filter_landing_pages:write`. The module answers the sales channels and the categories they offer from two reads of its own, `GET /api/v1/admin/filter-landing-pages/sales-channels` and `GET /api/v1/admin/filter-landing-pages/categories`, whose answers `@endora-commerce/contracts` describes. A version that the shop serves has an "Open in shop" link beside its address, built, as in the sitemap, on the channel's own storefront address or else on the instance's `STOREFRONT_BASE_URL`; with neither configured there is no link.

`@endora-commerce/mod-cms` mounts the category and landing page canvases through one shared component; both behave as before.
