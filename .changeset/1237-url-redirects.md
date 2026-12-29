---
'@endora-commerce/mod-url-redirects': patch
---

An address under `/q` is no longer given a language prefix when the target of a redirect is followed: the storefront serves `/q/<code>`, the address of a printed QR code, without one (#1237).
