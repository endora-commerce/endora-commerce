---
"@endora-commerce/contracts": minor
---

**Breaking.** `UpdateAddressInput.phone` may now be `null`, which removes the phone number. A class that implements `AddressServicePort` gets that value and the compiler does not warn: its `updateAddress` must store no phone number for `null`, and leave the stored one for `undefined`.

`AddressServicePort.updateAddress` takes an optional `expectedUpdatedAt`, which refuses the write with `409 VERSION_CONFLICT` when the address was changed since. An implementation that ignores it overwrites the other change. New: `adminUpdateAddressRequestSchema` and the type `AdminOrganizationAddress`. The zone props of an organization's page have an optional `addressesRevision` (#1294).
