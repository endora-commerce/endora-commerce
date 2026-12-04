---
"@endora-commerce/mod-organizations": patch
---

The invitation acceptance passes the module's caller grant for `customer_account.create`
(`buyerSelfServiceCalls` in the manifest, issue #2207) as the port option instead of
`buyerSelfService: true` on the input, and runs as before. `InvitationService` takes the grant as a
required `buyerSelfService` dep, and `OrganizationBuyerSelfServiceGrants` carries
`invitationAccountCreate`.
