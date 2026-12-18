---
'@endora-commerce/contracts': minor
---

Issue #2754 — a complaint refunded before an order's first VAT invoice is corrected straight after it.

- `correctiveInvoiceOutcomeSchema` gains `awaiting_invoice` (a complaint's correction waits for the order's first VAT invoice) and `failed` (it could not be issued after the invoice). `returnCaseCorrectiveInvoiceSchema.invoiceId` is `null` in both. A client that switches over the outcome exhaustively has to handle the two.
- `issueInvoiceResponseSchema` gains an optional `corrections`: for a VAT invoice, the corrections issued straight after it (`issued: [{ returnCaseId, invoiceId, number }]`) and those that could not be (`failed: [{ returnCaseId, code }]`, `code` the refusal's error code or `INTERNAL`; `returnCaseId` is `null` for a failure that belongs to no one case, such as `MODULE_DISABLED`). The type `IssuedInvoiceCorrections` names it.
- New port `ReturnCaseCommandPort` (container name `returnCaseCommandPort`, owner `returns`) with `issuePendingCorrectiveInvoices(orderId, options?): Promise<PendingCorrectiveInvoices>`, and the `PendingCorrectiveInvoices` type.
- `OrderReturnRefund` gains optional `awaitingCorrection: true` for a complaint's refund whose correction waits for the invoice, including a complaint 0.115.0 recorded as `not_due`.
- `settlementPrefillSchema` gains optional `correctiveInvoiceRequired`: `true` on an open complaint whose order has no VAT invoice yet, where the correction is mandatory.
- `CorrectiveInvoiceInput` gains optional `reductionAgreedOn` (`YYYY-MM-DD`), the calendar day in the shop's time zone a complaint's price reduction was agreed, which the correction's line names.

Additive for consumers apart from the two outcome values.
