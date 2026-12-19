---
'@endora-commerce/mod-seo': patch
---

The storefront address service and the crawler-file preview now take the rung order and the origin rule from `pickStorefrontAddress` and `storefrontOriginOf` in `@endora-commerce/contracts`, which the URL redirects tester shares. The answers are unchanged: the same three rungs in the same order, and the same origin, refused for an address with credentials or a scheme other than `http(s)`.
