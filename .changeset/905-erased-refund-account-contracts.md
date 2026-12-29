---
'@endora-commerce/contracts': minor
---

Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept until 30 days after payout).

- `refundAccountViewSchema` gains an optional `keptAfterErasure: { until: string | null }`. The returns module fills it only in the operator's view, on the case of a customer who deleted their account and whose number is kept. `until` is 30 days after the payout, or `null` while the payout is still to come.
- New `refundAccountsKeptSchema` / `RefundAccountsKept` (`{ count }`): the answer of `GET /api/v1/admin/returns/customer-accounts/:customerAccountId/refund-accounts-kept`.
