---
"@endora-commerce/mod-customer-accounts": patch
"@endora-commerce/contracts": patch
---

A storefront registration (`customer_account.register_standalone`) and a first federated sign-in (`customer_account.register_social`) now write the account through a child `customer_account.create`, run in the registration's transaction after the personal organisation is created, as a business registration (`organization.register`) already did. For a module or overlay that hooks `customer_account.create`:

- a `beforeCommit` hook now runs on both registrations, and one that refuses refuses the registration: neither the account nor its personal organisation is written, and no audit-log entry is recorded;
- an `afterCommit` handler now gets an outbox row for each of them, whose `organizationId` is the new personal organisation. These runs carry no `extensions`, and `createStandalone` still refuses every `extensions` key;
- an integrator reading the audit log finds a `customer_account.create` entry for the new account beside the registration's own entry, with the same request id; only the registration's entry carries `buyerSelfServiceCaller`.

A deployment's field rules on the account's e-mail and names hold exactly the callers they held before. The two registrations are no longer listed as rule-check-only actions: their child `customer_account.create` is the writer the rules are checked on. The comment in `@endora-commerce/contracts`' `customer-account-hooks.ts` now names all three buyer registrations that run `customer_account.create` as a child.
