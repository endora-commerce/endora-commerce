---
"@endora-commerce/mod-organizations": minor
"@endora-commerce/mod-customers": minor
"@endora-commerce/mod-customer-accounts": minor
---

A customer can no longer be moved into another customer's personal organization (issue #1407). A personal
organization is permanently tied to the customer it was created for; any other customer is refused, even
after that customer is deleted or anonymized. The owner may always be moved back into their own. **Breaking
change: a request that used to succeed is now refused.** The status and code are new for these requests:

| Route or call | Was | Is | `details` |
| --- | --- | --- | --- |
| `POST /api/v1/admin/customers/:id/organization` with another customer's personal organization | `200`, the customer moved | `422 ORGANIZATION_PERSONAL`, token `assign_member`, nothing written | `organizationId`, `organizationName` |
| `MembershipPort.changeOrganization` in the mode `move` (`customer_account.organization.change`) into another customer's personal organization | the account moved, audited and announced | `422 ORGANIZATION_PERSONAL`, token `assign_member`, refused inside the Command before any write | `organizationId`, `organizationName` |

The rule is `organizations`', published as `PersonalOrganizationPort.assertMembershipAllowed`. Its unused
in-module form refused a personal organization with any active member as `409 VERSION_CONFLICT`; nothing
called it. `ORGANIZATION_PERSONAL` gains the token `assign_member` in the `organizations` manifest, with
its sentence in English and Polish. The admin customer picker already hid personal organizations, so an
operator using the screen sees no change. The mode `merge` already refused a personal organization and is
unchanged. No setting, permission or migration changes.
