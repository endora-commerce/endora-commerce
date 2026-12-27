---
"@endora-commerce/mod-customer-accounts": minor
---

**Breaking.** Subscribers of `customer_account.created.v1` now also hear about private customers: a customer's own registration, a first federated sign-in, and an account that another module creates through the published ports. A subscriber meant for companies reads the organization, `organizationDetailsPort.findById(organizationId)`, and stops when `isPersonal` is `true`. The Command `customer_account.create` announces the event, once for every account after its commit.
