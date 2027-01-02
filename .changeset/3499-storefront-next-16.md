---
"@endora-commerce/cli": patch
---

For a storefront created with `endora new storefront`: the reference storefront runs on Next.js 16 (`next ^16.5.3`), still built with webpack (`next build --webpack`, `next dev --webpack`). `POST /api/revalidate` expires each tag at once (`revalidateTag(tag, { expire: 0 })`), as it did on Next 15, so the first read after a backend write is fresh. `next build` no longer runs ESLint; lint runs as its own step. Visitors' browsers need nothing new. An existing storefront copy stays on Next 15 and keeps working with this release's packages; the upgrade note lists the hand changes for one that moves.
