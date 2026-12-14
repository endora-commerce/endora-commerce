---
"@endora-commerce/mod-organizations": patch
---

The storefront invitation limit — 30 invitations an hour per organization — is now counted in
Redis, one count per organization, so every API process of a deployment spends the same budget
instead of each process allowing 30 of its own. The window, the limit and the refusal are
unchanged: the 31st invitation is `429 RATE_LIMITED` with `Retry-After`. While Redis does not
answer, an invitation is refused with the same `429 RATE_LIMITED` and `Retry-After: 5`, and no
invitation is written or sent.
