---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-customer-accounts': minor
'@endora-commerce/mod-customers': minor
---

The customer's record in the admin lists the customer's consents to e-mails, withdrawn ones included, on the *Activity* tab: when and where each was given, for which shop and in which language, the exact text, and when and how it was withdrawn. The list is read only and needs `customers:read`. It is served by `GET /api/v1/admin/customers/:id/communication-consents`; `communicationConsentPort` gains `history(customerAccountId, language)`.
