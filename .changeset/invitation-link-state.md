---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-organizations': minor
---

Issue #3411: `POST /api/v1/organizations/invitations/inspect` says whether an invitation link can still be redeemed, so the invitation page can say on first opening that a link is no longer valid.

- The body is `{ token }`, as on `accept`; the answer is `{ data: { usable } }` and nothing else.
- `usable` is `false` alike for a used, expired, revoked or unknown token, so the answer tells nothing that submitting the form would not.
- The route is open whatever the sales-channel access rule, and limited to 60 requests per 10 minutes per visitor address (the one the storefront forwards when trusted as a proxy) (`429 RATE_LIMITED`).
- It only reads, and answers `Cache-Control: no-store`; an inspected invitation stays redeemable.
- `inspectInvitationRequestSchema` and `inspectInvitationResponseSchema` are new in `@endora-commerce/contracts`.

The storefront's invitation page asks this before it shows its form: a link that can no longer be redeemed shows the "no longer valid" view at once, and any other outcome (a refusal, no answer within 3 seconds, an error) shows the form as before, so accept decides.
