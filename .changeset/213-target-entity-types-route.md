---
'@endora-commerce/mod-url-redirects': minor
'@endora-commerce/contracts': minor
---

`GET /api/v1/admin/url-redirects/target-entity-types` (`url_redirects:read`) lists the entity types a redirect rule's entity target may name: `{ data: [{ entityType }] }`, ordered by `entityType`. They are the types registered in the address-source registry whose contributing module is switched on, so a type a later module registers is offered with no change to URL redirects, and the type of a module switched off is not. With URL redirects off the route answers `503 MODULE_DISABLED`. `@endora-commerce/contracts` adds `urlRedirectTargetEntityTypeSchema` and `urlRedirectTargetEntityTypeListResponseSchema` with their types.
