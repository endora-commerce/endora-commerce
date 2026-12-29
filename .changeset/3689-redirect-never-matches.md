---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-url-redirects': minor
---

The list of URL redirects marks a rule that can never redirect, because its old address lies in an area the storefront itself needs, and says what to do (#3689). It marks rules saved before a release protected the area, too, and changes none of them. The rule's `health` is then `source_protected`, a new value of `UrlRedirectHealth`, by which the list can be filtered.
