---
"@endora-commerce/cli": patch
---

For a storefront created with `endora new storefront`: the service worker is registered under the build's own version, `NEXT_PUBLIC_BUILD_ID` where the deployment sets one and the build id Next wrote at `next build` otherwise, so each deployment installs a new worker and a visitor who goes offline sees the current offline page. The new worker keeps the scripts of the build before it for a tab still open on that build, removes older caches, and takes over without reloading a page; a tab of the build before offers the reload. An existing storefront copy keeps its worker until it takes over `components/PwaRegister.tsx`, `public/service-worker.js`, `lib/pwa/` and the `PwaRegister` line in `app/layout.tsx`.
