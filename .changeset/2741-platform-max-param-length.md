---
"@endora-commerce/platform": patch
---

Issue #2741 — `buildServer` now passes a named path parameter of up to 320 characters to its route,
measured after percent-decoding, instead of Fastify's default of 100. A route parameter longer than
100 characters used to be answered `414 FST_ERR_MAX_PARAM_LENGTH` before any hook or handler ran, so
`GET /api/v1/catalog/products/resolve/:key` could not resolve a product URL key of 101–160 characters.
A 160-character key now reaches the route in any script, and the length of its percent-encoded form
does not count. A parameter longer than 320 characters is still refused with `414`.
