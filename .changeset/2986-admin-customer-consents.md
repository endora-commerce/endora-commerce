---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-customer-accounts': minor
'@endora-commerce/mod-customers': minor
---

**Breaking.** `CommunicationConsentPort` gains the required method `history(customerAccountId, language)`. A deployment that replaces the port adds it: it returns every consent the account has given, withdrawn ones included, newest first, as `CommunicationConsentRecord[]`, and an empty list for an account the caller may not see. A decorator of the port forwards it. Without it the deployment no longer compiles, and the customer's record cannot load the consents. Code that only calls the port changes nothing.

The customer's record in the admin lists the customer's consents to e-mails, withdrawn ones included, on the *Activity* tab: when and where each was given, for which shop and in which language, the exact text, and when and how it was withdrawn. The list is read only and needs `customers:read`. It is served by `GET /api/v1/admin/customers/:id/communication-consents`.
