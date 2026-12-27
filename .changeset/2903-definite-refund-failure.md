---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-payments': minor
'@endora-commerce/mod-returns': minor
---

**Breaking.** For authors of payment gateway modules: a refund handler answers `failed` only for a definite refusal before any money moved, and marks it with the new `nothingMoved: true` (issue #2903).

- `PaymentRefundResult.state` `failed` no longer covers an unknown result. A timeout, a lost connection or an error after the gateway accepted the refund is thrown. A handler that answers `failed` from a catch-all has to be changed.
- A handler that is not changed stays safe: a `failed` without `nothingMoved`, and any `failed` answer to a repeated request, leaves the refund unconfirmed. The return then cannot be settled another way until the gateway confirms the refund, the provider reports it on the payment, or the operator states, after checking with the provider, what became of it: that it was made (`refundMade`, with the provider's reference and the date), or that it was not (`refundNotMade`). Both are recorded in the audit log and need no installed gateway (issue #3342). The settlement read carries `refundUnconfirmed`, and says when the second is not taken; a statement that is not is refused with the new `409 RETURN_REFUND_STATEMENT_REFUSED`.
- `PaymentRefundPort` gains `stateNotMade(idempotencyKey)` and `stateMade(idempotencyKey, made)`, and `PaymentRefundRecordView` gains `reported` and `otherStatedMade`; a deployment that replaces the ports implements them.
- A gateway refund made before the order had a paid payment now counts against that payment.
