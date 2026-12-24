---
'@endora-commerce/mod-url-redirects': patch
---

The compiled map marks automatic rules. The reference storefront checks its copy of the map before it follows one, and sends it with `private, no-store`: a page that returns to its former address is served there again within a few seconds, and no browser keeps the redirect that led away from it.
