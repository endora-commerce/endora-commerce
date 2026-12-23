---
'@endora-commerce/cli': minor
---

The storefront that `create` scaffolds now serves the sitemap that the backend builds, so it no longer renders one of its own.

- `/sitemap.xml` is a sitemap index. It names the storefront's fixed pages (`sitemap-pages.xml`) and every file the backend's manifest (`GET /api/v1/storefront/seo/sitemap`) lists for the channel.
- `/sitemap-<type>-<n>.xml` and `/sitemap-pages.xml` are streamed from the backend and revalidated by `ETag`.
- A channel that is closed, set to `noindex`, or has no configured storefront address answers `404` at both addresses. A sitemap still being built answers `503` with `Retry-After: 120`. A sitemap asked for on a host other than the channel's configured one answers `503`.
- `robots.txt` and `llms.txt` name the sitemap the backend advertises for the channel, and name none when it advertises none or SEO is switched off.
- The search page now declares `noindex, follow` with no canonical, and is no longer listed in the sitemap or in `llms.txt`.

A custom storefront (ruling OQ-2) can serve the same sitemap in one of two ways:

- render the index from `GET /api/v1/storefront/seo/sitemap` and proxy `GET /api/v1/storefront/seo/sitemap/files/:name` and `GET /api/v1/storefront/seo/sitemap/pages`, as the reference storefront does, or
- keep proxying `GET /api/v1/catalog/sitemap.xml` as its `/sitemap.xml`, which now answers an index rather than a flat sitemap, and also serve `/sitemap-<type>-<n>.xml` at the host root by proxying the files route.

A storefront scaffolded before this release keeps serving its own `app/sitemap.ts` until it adopts the new routes. That sitemap keeps the 5 000-product cap and has no redirect filter, and it is still served with SEO switched off. The upgrade note for this release lists the files to delete, copy and edit, in its section on storefronts scaffolded before this release.
