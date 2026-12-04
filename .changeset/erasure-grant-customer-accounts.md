---
"@endora-commerce/mod-customer-accounts": patch
---

The retention sweep's scrub, `customer_account.anonymized`, carries the module's erasure grant
(`ctx.erasureGrant`, issue #2171), so it still passes a deployment's catch-all `admit` after the
Command Bus started refusing an erasure without its grant. `makeAnonymizeCustomerAccountCommand`
takes an optional `erasure`, and `CustomerAccountCommandService` an optional `anonymization` grant.
