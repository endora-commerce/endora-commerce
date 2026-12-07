---
"@endora-commerce/mod-organizations": minor
---

Adds `POST /api/v1/organizations/invitations/accept`, which redeems a member invitation with its token in the request body (`acceptInvitationByTokenRequestSchema`) and answers as the path form. `POST /api/v1/organizations/invitations/:token/accept` is deprecated in 0.115.0 and may be removed from 0.116.0; until then it answers as before and the request log masks its token segment.
