---
'@endora-commerce/platform': minor
---

New `runAsAnonymous` in `@endora-commerce/platform/kernel`: the `preHandler` of a route that serves whoever a token, a password or a new account names, not whoever is signed in where the request is made (#3397). It drops the request's actor and derives the tenant context again. Declare it on such a route of your own module.
