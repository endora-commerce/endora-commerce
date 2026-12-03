---
"@endora-commerce/mod-customer-accounts": minor
"@endora-commerce/mod-organizations": minor
"@endora-commerce/contracts": patch
---

The published customer-account write paths refuse putting an account into another customer's personal
organization (issue #2146), as the membership move already did (#1407). A personal organization is
permanently tied to the customer it was created for. The rule is `organizations`'. It now holds for every
caller of these paths, including an ERP connector, an overlay or a third-party module. **Breaking change:
a call that used to succeed is now refused.**

| Call | Was | Is |
| --- | --- | --- |
| `CustomerAccountCommandPort.create` with a personal `organizationId` | the account was created in it | `422 ORGANIZATION_PERSONAL`, token `assign_member`, inside `customer_account.create`; nothing written |
| `CustomerAccountMemberCommandPort.prepareCreate(...).command(...)` into a personal organization that is not the prepared account's own, run top-level or as a child Command | the account was created in it | `422 ORGANIZATION_PERSONAL`, token `assign_member`, first in the Command's run; nothing written, and a parent Command rolls back |
| `CustomerAccountMemberWritePort.attachToOrganization` (deprecated) into a personal organization that is not the account's own | the account was moved and audited | `422 ORGANIZATION_PERSONAL`, token `assign_member`, in the write's own transaction; nothing written or audited |
| `CustomerAccountLifecycleWritePort.setOrganization` (deprecated) into another customer's personal organization | already refused through `MembershipPort.changeOrganization` | unchanged; the refusal is now stated on the method |

`details` carries `organizationId` and `organizationName`.

The rule is read on the writer's own transaction, so it sees an organization written earlier in that
transaction. A join request's personal organization, provisioned for the prepared account's id, takes that
account and no other.

A brand-new account is never a personal organization's owner. So `create` refuses every personal
organization except a legacy one that predates `personalAccountId` and has no active member. Inside a
transaction, such a legacy organization's row is locked (`select … for update`) before its members are
counted, so two writes into it at once cannot both find it empty.

Unaffected:
- company organizations;
- company registration, the join request and standalone registration;
- personal-organization provisioning and the repair (`ensureForCustomerAccount`).

**`@endora-commerce/mod-organizations`:** the co-transactional seam `PersonalOrganizationProvisionApi`
(the `./ports` subpath) gains `assertMembershipAllowedWithin(em, organizationId, customerAccountId)`.
It applies the rule of `PersonalOrganizationPort.assertMembershipAllowed`, read on the caller's
`EntityManager`. An implementation or a test fake of the seam outside this repository must add the
method.

The doc comments in `@endora-commerce/contracts` state the refusal on the four methods. No setting,
permission or migration changes.
