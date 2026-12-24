---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-cms': minor
'@endora-commerce/mod-seo': minor
---

`SitemapSource` gains the optional `entitiesAtPaths(channel, items)`: which of the source's entities holds each (language, logical path) on the channel, as its current address (`live`) or as a former key its owner still redirects (`former`), keyed by `addressClassKey`. It applies no availability and no audience. A source that does not implement it is unaffected; its paths stay unverified. The built-in `products`, `categories` and `cms` sources implement it over the same lookups their URL address sources already run for `classifyPaths`.

SEO now checks a path canonical override against these sources every time it is evaluated. A path that is a page's current address on that channel and language is evaluated as that page, with every reason that can make it inactive. A path that is a former key reports that the target redirects. A path that no page holds stays active and unverified. Whether a path is the page's own address is now compared as the storefront router compares paths: letter case, trailing slash, percent-encoding and the default language's prefix are ignored. The stored path is never rewritten.

The editors' status list can name the page a path resolves to. When a product, category or CMS page changes, the storefront's cached directives of every page that names it by identity are dropped at once; a change of a product's own SEO fields also drops its own.
