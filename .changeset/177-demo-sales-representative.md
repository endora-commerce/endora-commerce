---
"@endora-commerce/mod-admin-roles": patch
---

The seeded demo `sales_representative` role (`SALES_REPRESENTATIVE_PERMISSIONS`) holds what its
own codes declare as `requires`: `customers:read`, `orders:read` and `custom_fields:read` are added
beside `rfqs:handle`, `catalog:read`, `price_lists:read`, `crm:read`, `crm:write`, `tasks:read` and
`tasks:write`. A demo role seeded before keeps its permissions; the role editor lists the three.
