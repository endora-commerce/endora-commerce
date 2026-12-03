---
"@endora-commerce/mod-organizations": patch
---

The storefront business registration, `organization.register`, and its join path,
`organization.join_request.create`, carry the module's buyer-self-service grants
(`ctx.buyerSelfServiceGrant`, issue #2172) instead of `buyerSelfService: true`, so a deployment's
tightened field rule still does not refuse the registering buyer. `makeRegisterOrganizationCommand`
and `makeRegistrationJoinRequestCommand` take the grant in their deps, and `RegistrationService` and
the plugin's `OrganizationsModuleOptions` take `buyerSelfServiceGrants`.
