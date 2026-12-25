---
"@endora-commerce/platform": minor
"@endora-commerce/cli": minor
---

`BACKEND_RATE_LIMIT_MAX` and `BACKEND_RATE_LIMIT_DISABLED` now work on every instance. They were documented, but an instance made with `endora new instance` did not read them, so its limit was always 1000 requests a minute from one client address.

- `@endora-commerce/platform`: `buildServer` reads both variables itself when its caller passes neither `rateLimitMax` nor `disableRateLimit`; a passed option still wins. An instance needs no change in its own code. An unset or empty limit stays 1000. A limit that is not a positive whole number is reported by a warning at start, and 1000 applies. `true` and `1` switch the limiter off, as before; any other value except `false` and `0` is reported and leaves it on.
- `@endora-commerce/cli`: the `compose.prod.yml` and `.env.prod.example` of a new instance carry `BACKEND_RATE_LIMIT_MAX`.

An instance that already sets one of the variables gets it applied from this release on: check the value before the upgrade. All pages the storefront renders count as one client, so a shop with much traffic sets a higher limit; the deployment checklist says how to pick it.
