---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-sales-channels': minor
'@endora-commerce/mod-seo': patch
---

`GET /api/v1/storefront/sales-channel` answers `storefrontOrigin`: the origin of the channel's **Storefront URL** setting, else of `STOREFRONT_BASE_URL`, with any path dropped. It is `null` when neither is set, or when the value that applies is not an `http(s)` address or carries credentials. This is the origin the channel's sitemap lists. `PublicSalesChannelSchema` declares the member as optional and nullable, so a storefront that ignores it keeps working unchanged. The new export `configuredStorefrontOrigin({ setting, env })` from `@endora-commerce/contracts` applies the rule. `seo` now derives the sitemap origin through the same export, and the sitemap it serves is unchanged.

The reference storefront resolves canonical links, language alternates, `og:url`, breadcrumb, `Organization`, `ItemList` and `BlogPosting` structured data, and the `llms.txt` page links against that origin. It uses `NEXT_PUBLIC_SITE_URL` only when the channel names none, so a channel served on its own host names that host in its pages as in its sitemap. Canonical links an operator typed as absolute addresses are kept as written. Links inside a page stay relative. Where the backend's `STOREFRONT_BASE_URL` differs from the storefront's `NEXT_PUBLIC_SITE_URL`, canonical links move to the backend's value.
