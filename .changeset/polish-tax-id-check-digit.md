---
'@endora-commerce/mod-organizations': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-related-payers': minor
---

Requests that were accepted until now are refused with 422 when they carry a new Polish tax ID whose last digit does not match the other nine, through the HTTP routes and through the ports and Commands alike. The refusal says "Check the tax ID: the last digit does not match." at the field: at registration, in New organization (also a connector's `create`), Convert to company, Change tax ID and a new payer organization (`422 ORGANIZATION_TAX_ID_INVALID`); as the billing tax ID typed at checkout (`422 ORDER_BILLING_TAX_ID_INVALID`); and in a buyer's payer request or a payer's invitation (`422 RELATED_PAYER_TAX_ID_INVALID`). At registration and in a payer request the digit is checked from what was sent alone, before the tax ID is looked up, so the reply is the same whether a company holds that number or not. A tax ID that is already stored is never checked, nor is another country's, nor a branch's tax ID that is its parent's stored one.
