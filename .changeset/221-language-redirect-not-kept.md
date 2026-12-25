---
'@endora-commerce/mod-sales-channels': patch
---

Switching on the prefix of the default language no longer leaves returning visitors in a redirect loop (issue #3050). The reference storefront sent the redirect from `/pl/…` to `/…` with leave to keep it for an hour, so a browser that had kept it went back and forth between the two addresses. No language redirect is kept by a browser or a cache any more. A storefront created earlier takes the change over in its `middleware.ts`.
