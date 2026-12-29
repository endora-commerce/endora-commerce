---
"@endora-commerce/platform": minor
---

The API description (`GET /api/v1/_openapi.json`) lists the parameters and the request body of a route, taken from the Zod schemas the route checks the request with (#3432). It used to list the address and the method alone. Path parameters are listed for every route. Default values and examples are never written out. A route the document cannot describe in full is marked `x-request-described: false`: it may accept more than it lists.

New for the author of a module: the route option `config: { request: { body, query, params } }` names the schemas a handler parses by itself, so that the document can publish them. Nothing is validated with it, and a route without it works as before.
