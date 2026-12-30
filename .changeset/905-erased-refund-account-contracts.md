---
'@endora-commerce/contracts': minor
---

Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept until 30 days after payout).

- `refundAccountViewSchema` gains an optional `keptAfterErasure: { until: string | null }`. The returns module fills it only in the operator's view, on the case of a customer who deleted their account and whose number is kept. `until` is 30 days after the payout, or `null` while the payout is still to come.
- `returnCaseDetailSchema` gains an optional `refundAccountWritable: boolean`, the operator's view only: whether `PUT /api/v1/admin/returns/:id/refund-account` takes a number now, which it does only while a refund is owed or can still be owed.
- New `refundAccountsKeptSchema` / `RefundAccountsKept` (`{ count }`): the answer of `GET /api/v1/admin/returns/customer-accounts/:customerAccountId/refund-accounts-kept`.
- `withdrawalAvailabilitySchema` gains an optional `nothingPaid: boolean` (issue #905): `true` when no payment is recorded for the order, so a withdrawal owes nothing yet. The withdrawal form then does not say that money comes back; the account number stays optional and can still be given.
