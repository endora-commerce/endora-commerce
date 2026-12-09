---
"@endora-commerce/platform": minor
---

The request log masks a token a URL carries. Every request line replaces with `[REDACTED]` the value of a path or query parameter named `token`, anything ending in `token` or `secret`, `signature`, `sig`, `apikey`, `api_key` or `password` (`LOG_MASKED_PARAMETERS`), and a route adds names of its own with the new route option `config.logMaskedParameters`, carried by the `./http` subpath. A logged object's `token`, `apiKey`, `clientSecret` and password fields are now redacted one level deeper as well (`*.*.name`).
