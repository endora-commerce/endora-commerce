---
"@endora-commerce/contracts": minor
---

`receivePaymentSchema` and `receivePaymentRequestSchema` accept two optional fields, `amount` (the settled amount in major units, a finite non-negative number) and `currency` (a three-letter ISO 4217 code). `ReceivePaymentResult` gains an optional `settlementMismatch: ReceivePaymentSettlementMismatch`, present only when a `success` was not applied because the reported amount or currency differs from what the payment attempt was owed. The new `ReceivePaymentSettlementMismatch` carries `amountDiffers`, `currencyDiffers`, `expectedAmount`, `expectedCurrency`, `notifiedAmount`, `notifiedCurrency`, `externalReference` and `recordedAt`. Both additions are optional, so existing callers of `receivePaymentPort.receive` and existing readers of its result compile unchanged.
