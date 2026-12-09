---
"@endora-commerce/contracts": minor
---

Adds `weakSecretReason(value)` and `MIN_SECRET_BYTES`, the rule a production boot and the storefront apply to a signing or encryption key (unset, a `change-me…` placeholder, or under 32 bytes), and `acceptInvitationByTokenRequestSchema` / `AcceptInvitationByTokenRequest`, the body of `POST /api/v1/organizations/invitations/accept`: `{ token, password, firstName, lastName }`.
