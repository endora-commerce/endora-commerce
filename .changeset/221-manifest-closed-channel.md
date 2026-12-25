---
'@endora-commerce/mod-pwa': patch
---

On a sales channel closed to anonymous visitors, the web app manifest has the name, colours and icons set for the shop instead of the default ones (issue #3146). `GET /api/v1/storefront/pwa/config` and `GET /api/v1/storefront/pwa/icons/:spec` now answer there without signing in: the app name, colours, icons and display mode, the offline and notification switches and the public notification key. The reference storefront offers notifications there to signed-in customers only.
