---
'@endora-commerce/mod-url-redirects': patch
---

The page a `410` rule answers is now in the page's language: the address's language prefix, else the
sales channel's default language, the same as the document's `lang`. Before, an address without a
language prefix asked for with no `Accept-Language` header was answered in English under a Polish
`lang`. The module documentation says so.
