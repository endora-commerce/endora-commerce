---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-seo': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-cms': minor
'@endora-commerce/mod-product-feeds': patch
---

**Breaking.** Every sales channel gets a sitemap index with files of about 10,000 addresses, built in the background and stored, in place of one document built in a request.

**Breaking for custom storefronts: `GET /api/v1/catalog/sitemap.xml` answers another document.** It answered a `<urlset>` with every page; it now answers a `<sitemapindex>` that names files at the storefront's own address, such as `https://shop.example.com/sitemap-products-1.xml`. A storefront that proxies this route must also serve those files, from `GET /api/v1/storefront/seo/sitemap/files/:name`. The index does not name the file of the storefront's fixed pages: a storefront that wants it builds its index from `GET /api/v1/storefront/seo/sitemap` and serves the file from `GET /api/v1/storefront/seo/sitemap/pages?path=/&path=/catalog`. The route answers `404` for a channel that advertises no sitemap (closed to anonymous visitors, inactive, `NOINDEX`, or without a storefront address) and `503 SITEMAP_NOT_BUILT` with `Retry-After` until the first build. It answers on a channel closed to anonymous visitors as well, with that `404`.

- **`@endora-commerce/contracts`**: `SitemapSource`, `SeoSitemapSourceRegistry`, `createSitemapChangeRelay` and the shapes they use, through which a module adds a type of page to the sitemap; an optional `SitemapSource.seoEntityType` names the SEO entity type its pages have. The schemas of the storefront and administrator sitemap reads. The storefront crawler-files response gains `sitemapUrl`, `null` when the channel advertises no sitemap. New error code `SITEMAP_NOT_BUILT`.
- **`@endora-commerce/mod-seo`**: the registry `seoSitemapSourceRegistry`, the three storefront routes above, and administrator reads with the state of each channel's build, its last failure and its files. `POST /api/v1/admin/seo/sitemap/:channelCode/regenerate` answers `202` when the rebuild is queued. `SeoMetaOverride` is joined by `SitemapChannelState`, `SitemapFile` and `SitemapChannelHostCheck`; `SitemapCache` is removed and its table dropped, its content being derived. `sitemapOptions` keeps `baseUrl`, at which a sitemap is no longer advertised, and `staleAfterMs`, which now applies only without a queue. `bullmq` and `ioredis` are new peer dependencies.
- **`@endora-commerce/mod-seo` works without `cms`.** It no longer declares `cms` among its dependencies: with `cms` off, the sitemap leaves CMS pages out and the metadata of a CMS page answers `404`.
- **`@endora-commerce/mod-catalog`, `@endora-commerce/mod-cms`**: contribute the `products`, `categories` and `cms` sources. A channel's sitemap lists the categories assigned to it, or every category when none is assigned.
- **`@endora-commerce/mod-product-feeds`**: comments only.
