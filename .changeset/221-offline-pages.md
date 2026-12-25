---
'@endora-commerce/mod-pwa': patch
---

With caching switched on, the reference storefront always shows a page from the shop while there is a connection; a copy kept in the browser is used only without one. A copy is kept only of a page seen without signing in, on a sales channel open to anonymous visitors, and a new version of the storefront deletes the copies kept before. A storefront created earlier takes over `public/service-worker.js` and `middleware.ts` (with `lib/pwa/anonymous-page.ts`) together: with the worker alone, no page is kept for offline use.
