---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-payments': minor
'@endora-commerce/mod-returns': minor
---

A refund that a person sends is confirmed on the return case once it is paid out (issue #905). Before, a refund by bank transfer was recorded as issued when the case was settled, and nothing said whether the money had gone out.

- A settled case shows *Refund payout* with the amount to send, and *Mark as paid out*. The confirmation keeps its date and who made it, and may be taken back. The settlement state, the documents and the buyer's view do not change.
- A refund that a payment gateway made asks for nothing.
- Refunds settled before the upgrade ask for nothing either, except those recorded as `pending_manual`.
- New: `PUT /api/v1/admin/returns/:id/refund-payout`, the optional `refundPayout` of the admin's return detail, and the `details.code` values `no_payout_due` and `gateway_asked` of `RETURN_REFUND_STATEMENT_REFUSED`.
- **For a deployment that replaces `paymentRefundPort`:** the answer of `refund` may now carry `moneySent: true` beside `issued`. Set it when a gateway sent the money. Without it the case asks an operator to confirm the payout. A gateway's refund handler needs no change: the platform's `payments` sets it.
