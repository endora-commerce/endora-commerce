---
"@endora-commerce/mod-seo": patch
---

The sitemap leaves out a page's `x-default` link when a public URL redirect rule covers that address and the channel's default language carries a URL prefix, so the sitemap and the storefront's page head name the same alternates (issue #3095). The page's language versions stay listed. A rule on another language's address leaves the `x-default` in place.
