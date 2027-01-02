---
---

A visitor who goes offline gets the offline page in the language of the address. The service worker keeps `/<language>/offline` once such a page was opened online, and answers with the page in the shop's own language where it has none. The middleware renders it without the visitor's session. The storefront publishes no package (#4059).
