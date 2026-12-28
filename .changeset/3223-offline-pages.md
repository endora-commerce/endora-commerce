---
'@endora-commerce/mod-pwa': patch
---

With caching switched on, the storefront keeps the home page, listings, product pages and search results for offline use in every language of the channel, also under an address with a language prefix. The offline page says that the page cannot be shown without a connection. A storefront of your own takes `public/service-worker.js` over together with `middleware.ts` and `lib/pwa/anonymous-page.ts`, which now names the language prefix in `x-storefront-anonymous-page-prefix`.
