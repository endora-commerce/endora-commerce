---
'@endora-commerce/contracts': minor
---

Issue #2754 — a complaint refunded before an order's first VAT invoice is corrected straight after it.

- `correctiveInvoiceOutcomeSchema` gains `awaiting_invoice` (a complaint's correction waits for the order's first VAT invoice) and `failed` (it could not be issued after the invoice). `returnCaseCorrectiveInvoiceSchema.invoiceId` is `null` in both. A client that switches over the outcome exhaustively has to handle the two.
- `issueInvoiceResponseSchema` gains an optional `corrections`: for a VAT invoice, the corrections issued straight after it (`issued: [{ returnCaseId, invoiceId, number }]`) and those that could not be (`failed: [{ returnCaseId, code }]`, `code` the refusal's error code or `INTERNAL`).
- New port `ReturnCaseCommandPort` (container name `returnCaseCommandPort`, owner `returns`) with `issuePendingCorrectiveInvoices(orderId, options?): Promise<PendingCorrectiveInvoices>`, and the `PendingCorrectiveInvoices` type.
- `OrderReturnRefund` gains optional `awaitingCorrection: true` for a complaint's refund whose correction waits for the invoice.
- `CorrectiveInvoiceInput` gains optional `reductionAgreedOn` (`YYYY-MM-DD`), the day a complaint's price reduction was agreed, which the correction's line names.

Additive for consumers apart from the two outcome values.
