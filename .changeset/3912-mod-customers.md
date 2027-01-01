---
"@endora-commerce/mod-customers": minor
---

`POST /api/v1/admin/customers/:id/impersonate` also answers `storefrontHandoff` (#3912), and the customer page's **Open storefront** link uses it, so the support session opens on the channel's storefront also when that is served from another host than the API.
