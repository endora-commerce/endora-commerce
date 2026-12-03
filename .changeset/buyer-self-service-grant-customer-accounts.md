---
"@endora-commerce/mod-customer-accounts": patch
---

The buyer's own writes carry the module's buyer-self-service grants (`ctx.buyerSelfServiceGrant`,
issue #2172) instead of `buyerSelfService: true`: `customer_account.register_standalone` and
`customer_account.create` when their caller passes the boolean option or input, and
`customer_account.register_social` always. The storefront registration, the invitation acceptance
and the federated sign-in run as before. `makeRegisterSocialCommand` takes the grant in its deps,
`makeRegisterStandaloneCommand`'s `buyerSelfService` option is the grant,
`CustomerAccountCommandService` takes optional `buyerSelfServiceGrants`, and a buyer's own write
asked of a factory or port holding no grant refuses rather than run without the claim.
