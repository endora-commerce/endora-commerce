---
"@endora-commerce/contracts": minor
---

`PersonalOrganizationPort` gains `assertMembershipAllowed(organizationId, customerAccountId): Promise<void>`
(issue #1407). It resolves for a company organization and refuses a personal organization that is not the
account's own with `422 ORGANIZATION_PERSONAL`, token `assign_member`, `details.organizationId` and
`organizationName`. A personal organization is permanently tied to the customer it was created for, so any
other customer is refused, even after that customer is deleted or anonymized; the owner may always be moved
back in. A personal organization with no `personalAccountId` (created before the account link existed) is
refused while another customer is an active member of it. Reads only; writes nothing.

An implementation or a test fake of the port outside this repository must add the method.
