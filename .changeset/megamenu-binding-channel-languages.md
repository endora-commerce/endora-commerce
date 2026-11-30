---
'@endora-commerce/mod-megamenu': patch
---

Picking a sales channel in a megamenu's *Add binding* row no longer fails with "Cannot read
properties of undefined (reading 'languages')". The panel read the channel's languages from a
`data` envelope that `GET /api/v1/admin/sales-channels/:code` does not send, so the language picker
stayed empty and no binding could be added from the admin — and a menu without a binding is not
shown on the storefront.
