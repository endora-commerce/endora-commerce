---
"@endora-commerce/mod-customers": minor
---

A customer's page has a **History** tab: what was changed on the account, by whom and when, with the first name, the last name and the custom fields before and after (#3627). New `GET /api/v1/admin/customers/:id/history`, under the page's own permission and reach; custom fields need `custom_fields:read`. The e-mail address, a block's reason, and every change recorded before this release are named without values. An operator who does not reach every organization sees changes from before the customer's last move without values.
