---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-payments': minor
'@endora-commerce/mod-returns': minor
---

**Breaking.** For authors of payment gateway modules: a refund handler answers `failed` only for a definite refusal before any money moved, and marks it with the new `nothingMoved: true` (issue #2903).

- `PaymentRefundResult.state` `failed` no longer covers an unknown result. A timeout, a lost connection or an error after the gateway accepted the refund is thrown. A handler that answers `failed` from a catch-all has to be changed.
- A handler that is not changed stays safe: a `failed` without `nothingMoved`, and any `failed` answer to a repeated request, leaves the refund unconfirmed. The return then cannot be settled another way until the gateway confirms the refund or the operator states, after checking with the provider, that it was not made (`refundNotMade`, recorded in the audit log). The settlement read says so with `refundUnconfirmed`.
- `PaymentRefundPort` gains `stateNotMade(idempotencyKey)`; a deployment that replaces the port implements it.
- A gateway refund made before the order had a paid payment now counts against that payment.
