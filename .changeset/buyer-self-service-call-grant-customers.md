---
"@endora-commerce/mod-customers": patch
---

The storefront registration passes the module's caller grant for
`customer_account.register_standalone` (`buyerSelfServiceCalls` in the manifest, issue #2207)
instead of `buyerSelfService: true`, and runs as before. `CustomerRegistrationService` takes the
grant as a required `buyerSelfService` dep, and the plugin options take
`registrationBuyerSelfService`.
