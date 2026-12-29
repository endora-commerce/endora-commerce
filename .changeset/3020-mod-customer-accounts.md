---
"@endora-commerce/mod-customer-accounts": minor
---

When an account is anonymised, its consents to e-mails are kept as proof for six years after the end of the year, with the customer's address encrypted, instead of being deleted. An administrator with the new permission `communication_consent_proofs:read` finds a proof by the address or the order number, and every search is recorded. No role is given the permission on installation. `bullmq` and `ioredis` are new peer dependencies (#3020).
