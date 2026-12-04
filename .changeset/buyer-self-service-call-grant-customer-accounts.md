---
"@endora-commerce/mod-customer-accounts": patch
---

**Breaking change** for a module that calls `customerAccountCommandPort.createStandalone` or
`create` with `buyerSelfService`: the port checks the option against the caller grant the kernel
minted for `customer_account.register_standalone` or `customer_account.create` (issue #2207) and
refuses `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND` otherwise, before hashing a password or
building the Command. Pass `ctx.buyerSelfServiceCallGrant(action)` after listing the action in your
manifest's `buyerSelfServiceCalls`. `customerAccountMemberCommandPort.prepareCreate` no longer takes
a claim and holds no grant. A call without the option is unchanged.

Upgrade note: https://docs.commerce.endora.software/upgrading-an-instance/0.114.0/#after-0-114-0-buyer-self-service-call-grant
