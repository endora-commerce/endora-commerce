---
'@endora-commerce/mod-customers': patch
---

The retention sweep now has the IP address and the user agent erased on every audit entry the anonymized customer caused, on whatever record the entry sits, including entries written before 0.110.0 and entries about the customer's orders (#3585). It passes the customer's personal organization and `networkDetailsOutsideTargets: 'subject-caused'` to `AuditRedactionPort.redact`. Those entries keep their state, action, object and time; an entry an operator wrote keeps the operator's address. Consents and withdrawal statements stay in their own stores. Customers anonymized before this release are not re-run by this change.
