---
"@endora-commerce/mod-organizations": minor
---

An organization's page has a **History** tab: what was changed, by whom and when, with the values before and after for the name, the tax ID, the VAT status, the fulfilment strategy and the custom fields (#1031). The values are in the module's own table `organization_value_changes`, written in the transaction of the change, and never in the platform audit log, its export or the webhooks. New `GET /api/v1/admin/organizations/:id/history`, under the page's own permission; custom fields need `custom_fields:read`. The legal name, the registered address, the customer group and the order-confirmation recipients are named without values, and so is every change recorded before this release. Anonymising a private customer's organization, and converting it to a company, delete its rows. A migration creates the table.
