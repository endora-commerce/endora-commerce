---
'@endora-commerce/mod-cms': patch
---

A CMS page asked for in a language it does not have now leads, with a temporary redirect, to the
version it has: the sales channel's default language first, then the channel's other languages in
their order. The storefront's language switcher leads to the home page in a language the page does
not exist in.
