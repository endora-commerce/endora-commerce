---
---

Storefront only: a page's `hreflang` language links leave out every language whose address a public URL redirect rule covers on the channel, matched with the channel's public map and the matcher the middleware applies, so the page head and the sitemap name the same languages (issue #3041). When the default language is left out, the `x-default` link goes with it, and a page left with one language names none. The canonical is unchanged. A page waits at most 150 ms for the map; when the map has not answered by then, or cannot be read, the links are as before.
