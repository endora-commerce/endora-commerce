---
"@endora-commerce/mod-quote-requests": minor
---

`POST /api/v1/admin/quote-requests/accessory-suggestions` (`rfqs:handle` and `catalog:read`) answers the accessories of a batch of 1–200 products: each accessory once, with the requested products that suggest it, ordered by the first suggesting product and then by link position. Inactive, archived and deleted accessories are left out, and only the requested products' own accessories are listed (one level). The route is narrowed to the requesting administrator's product visibility (`product_visibility_rules`): a requested product the administrator may not see suggests nothing, and an accessory they may not see is left out; with that module off nothing is narrowed, and while it is on and its rules cannot be read the route answers 5xx. The permissions are checked before the body, so an invalid body without `catalog:read` answers 403. Nothing is written. The route has no admin screen yet.

For code that composes the module itself: `QuoteRequestsModuleOptions` gains the required `accessorySuggestions`; a composition outside this repository must add it.
