---
'@endora-commerce/mod-organizations': patch
'@endora-commerce/mod-orders': patch
'@endora-commerce/mod-related-payers': patch
---

A new Polish tax ID whose last digit does not match is refused with "Check the tax ID: the last digit does not match." at the field: at registration, in New organization, Convert to company, Change tax ID and a new payer organization (`422 ORGANIZATION_TAX_ID_INVALID`), and as the billing tax ID typed at checkout (`422 ORDER_BILLING_TAX_ID_INVALID`). A tax ID that is already stored is never checked, nor is another country's.
