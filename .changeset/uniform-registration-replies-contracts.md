---
"@endora-commerce/contracts": minor
---

`registerOrganizationResponseSchema` is now the one reply of `POST /api/v1/organizations/register`, `{ outcome: 'registration_received' }`, strict, the same for every tax ID. `registerOrganizationRegisteredResponseSchema` and `registerOrganizationJoinRequestResponseSchema` are removed: the reply no longer carries `organization`, `customerAccount`, `emailVerificationSent` or `emailConfirmationSent`. See *Registration and invitations answer every tax ID and address the same way* in the 0.115.0 upgrade notes.
