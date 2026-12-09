---
"@endora-commerce/mod-invoices": minor
---

`GET /api/v1/account/organization/invoices` and its attachment download follow the order-invoice rule: a buyer whose organization role holds `orders.view_organization` (the Administrator implicitly) reads every ERP-imported sale document of the organization; any other member reads only the documents of orders they placed, and is answered `404 NOT_FOUND` for the rest.
