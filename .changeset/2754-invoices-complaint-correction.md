---
'@endora-commerce/mod-invoices': minor
---

Issue #2754 — a VAT invoice issued after a complaint was settled with a refund or a credit charges the goods at full value and carries no price-reduction line. Straight after it, under the order's returns lock, `InvoiceService` asks `returnCaseCommandPort.issuePendingCorrectiveInvoices` to issue the complaint's corrective invoice through the existing corrective path: it references the invoice, carries its sale date and reduces the goods at their VAT rate. The invoice's `paidTotal` does not net such a complaint's refund out; the correction accounts for it. A proforma still nets it.

`POST /api/v1/admin/orders/:orderId/invoices` answers `corrections` for a VAT invoice: each correction issued and each that failed with its error code. A failed correction leaves the invoice issued. `InvoiceService.issueWithOutcome` returns the detail and the corrections; `issue` is unchanged.

A complaint correction's line now names the day the reduction was agreed: *Obniżka ceny (reklamacja RMA-…, uzgodniona YYYY-MM-DD): product* (`lines.priceReductionAgreed`, `lines.priceReductionAgreedUnreferenced`), before or after the invoice alike. The corrective path no longer looks for a price reduction on the invoice it corrects, since a VAT invoice never carries one; no release shipped an invoice that did.

The manifest declares the new non-binding edge on `returns` (`returnCaseCommandPort`, `degrades-without`): with `returns` off, no correction follows an invoice.
