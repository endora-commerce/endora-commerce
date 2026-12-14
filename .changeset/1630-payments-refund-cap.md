---
"@endora-commerce/mod-payments": minor
"@endora-commerce/mod-returns": patch
---

`paymentRefundPort` caps a gateway refund at what the order's paid payment can still refund, and
recognises a retry by its `idempotencyKey`. Each key gets a row in the new
`payment_refund_records` table (`Migration20261213T153842PaymentsRefundRecords`), written as
`pending` with the payment row locked, before the gateway is called. The gateway's answer is
stored on the row after the lock is released. Both writes are Commands,
`payment.refund_claim` and `payment.refund_record`, and their audit entries record ids, the key
and the state, never an amount.

- A new or failed key above `amount − max(refundedAmount, the payment's other issued and pending
  refunds)` is refused with `422 PAYMENT_REFUND_EXCEEDS_REMAINING` (`requested`, `maximum`,
  `currency`), and the `GatewayRefundHandler` is not called.
- A key already issued (or `pending_manual`) for the same amount is replayed: the stored answer is
  returned and the handler is not called. A return settlement retried after its corrective
  invoice failed therefore settles instead of being refused or refunded twice.
- A key reused for another amount is refused with `422 PAYMENT_REFUND_AMOUNT_CHANGED`
  (`requested`, `recorded`, `currency`).
- A key left `pending` by a handler that threw is sent to the handler again, uncapped, with the
  same key.

A gateway order without a paid payment row is refunded as before. Both codes are declared in the
payments manifest, with English and Polish sentences. `GatewayRefundHandler` and
`@endora-commerce/contracts` are unchanged. The returns module page documents the two refusals
on its settlement route.
