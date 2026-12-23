---
'@endora-commerce/contracts': patch
'@endora-commerce/mod-seo': patch
---

A sitemap build that cannot read the URL redirect rules now fails under its own code, `redirects_unreadable`, and the sitemap card says so in plain words. The sitemap built before stays served, the build is retried by itself, and a channel that never had a sitemap keeps answering "not built yet". The storefront's index stays available while the rules cannot be read: only the file with the storefront's own pages answers 503. With URL redirects switched off there are no rules to read, and the build succeeds.
