---
'@endora-commerce/mod-seo': patch
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-cms': patch
'@endora-commerce/mod-sales-channels': patch
'@endora-commerce/mod-url-redirects': patch
---

The documentation describes the sitemap index as it ships, in English and Polish.

- **`@endora-commerce/mod-seo`** — the SEO page describes the index and its files, their names and limits, what is listed per type and where each type's `lastmod` comes from, the channels without a sitemap, the cache headers, the storefront host check and the `x-sitemap-request-host` header, `robots.txt` and `llms.txt`, the custom-storefront routes, the log events behind the SEO screen's messages, and contributing a sitemap source. Its off-state section warns that switching SEO off withdraws every channel's sitemap and the `Sitemap:` line in `robots.txt`. The `llms.txt` example no longer lists the search page.
- **`@endora-commerce/mod-catalog`** — the product detail's `paths.xDefault`, and when it is `null`.
- **`@endora-commerce/mod-cms`** — switching CMS off keeps the sitemap, without CMS pages.
- **`@endora-commerce/mod-sales-channels`** — the *Storefront URL* setting, and that a channel without a storefront address advertises no sitemap.
- **`@endora-commerce/mod-url-redirects`** — the sitemap files among the addresses a rule may not use, and one backend sitemap in place of two.
