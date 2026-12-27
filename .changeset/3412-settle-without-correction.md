---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-payments': minor
'@endora-commerce/mod-returns': minor
---

**Breaking.** For a deployment that replaces or decorates `paymentRefundPort`: `PaymentRefundPort` gains the required `statePaidByHand(input)`. Code that only calls the port changes nothing.

A started return settlement whose corrective invoice can no longer be issued can be finished without it (issue #3412). Before, every attempt to finish was refused, and the case held back the order's other returns and its first VAT invoice for good.

- The case page offers *Finish without the corrective invoice* once the invoice is refused and the money has moved, or the operator states that they paid it by hand. It sends no money.
- The operator may enter the number and date of the document that replaces the correction; the case page and the audit log hold it. Without one the case stays marked *Correction to issue*, with a filter on the returns list and an entry in the command palette, until the correction is issued or the document is entered.
- New: `withoutCorrectiveInvoice` on the settlement request, `PUT /api/v1/admin/returns/:id/corrective-invoice/replacement`, the list filter `correction=to_issue`, the outcome `replaced`, and the refusal `409 RETURN_CORRECTION_WAIVER_REFUSED`.
- **For clients that switch over the values:** the outcome of a corrective invoice can now be `replaced`, and `correctiveInvoice.reason` can now be `refused` or `replaced`.
- `paymentRefundPort.statePaidByHand(input)` records a refund the operator paid by hand as made, so nobody pays it again and it counts against what the payment can still refund. It takes the input of `refund`, sends no money and may be repeated. What to write in a replaced port: record the refund under `input.idempotencyKey` as `issued`, also when it was `pending_manual`, `failed` or never recorded, and answer `true`; answer `false`, changing nothing, while a gateway may have made it. A port that records no refunds answers `true`. A decorator forwards the call.
