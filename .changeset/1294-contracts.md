---
"@endora-commerce/contracts": minor
---

`AddressServicePort.updateAddress` takes an optional `expectedUpdatedAt`, which refuses the write with `409 VERSION_CONFLICT` when the address was changed since, and `phone: null` to remove the phone number. New: `adminUpdateAddressRequestSchema` and the type `AdminOrganizationAddress`. The zone props of an organization's page have an optional `addressesRevision` (#1294).
