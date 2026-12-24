---
'@endora-commerce/cli': patch
---

A storefront container that restarts no longer shows prices, products or pages as they were before a recent change (issue #3081). The storefront's supervisor, `scripts/supervise.mjs`, empties `.next/cache/fetch-cache` before it starts the server; `endora new storefront` writes the new script. A storefront created earlier has to take the file over, as the 0.117.0 upgrade note says.
