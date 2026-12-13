---
"@endora-commerce/contracts": minor
---

`ERROR_CODES` gains `PAYMENT_REFUND_EXCEEDS_REMAINING` and `PAYMENT_REFUND_AMOUNT_CHANGED`, the two
`422` refusals the `payments` module's `paymentRefundPort` answers before a gateway refund is
called: a refund above what the paid payment can still refund (`details.requested`, `maximum`,
`currency`), and a refund whose idempotency key was already used for another amount
(`details.requested`, `recorded`, `currency`). `payments` declares and translates both.
