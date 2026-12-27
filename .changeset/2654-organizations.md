---
"@endora-commerce/mod-organizations": minor
---

The module no longer announces `customer_account.created.v1` itself: `customer_accounts` does, for every account. Registrations, invitations and members an operator creates are announced once, as before.
