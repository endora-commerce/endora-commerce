---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
---

The product detail response's `paths.xDefault` (`productPagePathsSchema`) is now `string | null`. The catalog sends `null` when the product is not available to anonymous visitors in the channel's default language: that address answers 404, so no `hreflang="x-default"` should point at it. The sitemap already left it out in that case. A consumer that reads `paths.xDefault` must now handle `null`. The scaffolded storefront's product page leaves `x-default` out when the value is `null`. An older storefront that passes the value straight to Next's `alternates.languages` keeps working, because Next skips a `null` entry. An older backend always sends a string.
