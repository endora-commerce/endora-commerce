---
"@endora-commerce/mod-customer-accounts": minor
"@endora-commerce/contracts": patch
---

The published customer-account write ports refuse putting an account into another customer's personal
organization (issue #2146), as the membership move already did (#1407). A personal organization is
permanently tied to the customer it was created for. The rule is `organizations`', asked through
`PersonalOrganizationPort.assertMembershipAllowed`, so it now holds for every caller of these ports,
including an ERP connector, an overlay or a third-party module. **Breaking change: a call that used to
succeed is now refused.**

| Call | Was | Is |
| --- | --- | --- |
| `CustomerAccountCommandPort.create` with a personal `organizationId` | the account was created in it | `422 ORGANIZATION_PERSONAL`, token `assign_member`, before the Command runs; nothing written |
| `CustomerAccountMemberWritePort.attachToOrganization` (deprecated) into a personal organization that is not the account's own | the account was moved and audited | `422 ORGANIZATION_PERSONAL`, token `assign_member`, before the write; nothing written or audited |
| `CustomerAccountLifecycleWritePort.setOrganization` (deprecated) into another customer's personal organization | already refused through `MembershipPort.changeOrganization` | unchanged; the refusal is now stated on the method |

`details` carries `organizationId` and `organizationName`. A brand-new account is never a personal
organization's owner, so `create` refuses every personal organization except one that predates
`personalAccountId` and has no active member. The owner may still be bound back into their own personal
organization through `attachToOrganization`. Company organizations are unaffected. The core callers
of `create` already kept away from a personal organization (the admin member create refuses one with
token `add_member`; a personal organization cannot issue an invitation) and keep their own refusal. Personal-organization provisioning, registration and the repair
(`ensureForCustomerAccount`) do not go through these ports and are unchanged.

The doc comments of the three methods in `@endora-commerce/contracts` state the refusal. No signature,
setting, permission or migration changes.
