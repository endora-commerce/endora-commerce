---
'@endora-commerce/mod-returns': minor
---

Issue #2787: a return settled before the order's first VAT invoice is corrected straight after it.

- Each return case settled with a refund or a credit before the first invoice gets its own corrective invoice, issued straight after that invoice under the returns lock, in the order the refunds were recorded. The invoice less its corrections is what was paid less what was refunded. One that cannot be issued leaves the invoice issued, shows as failed on its case, and is issued from the case with *Issue corrective invoice*, now offered on a return as on a complaint.
- Before the first invoice the correction is mandatory for a return: the settlement answers `correctiveInvoiceRequired: true`, shows *Create corrective invoice* ticked and disabled, and ignores `createCorrectiveInvoice: false`. After the invoice the choice is the operator's, as before.
- When a line came back in full before the invoice after a complaint on it, the return case that completes it issues one correction crediting the return refund and the complaint money together. The complaint gets no correction of its own for that line; its outcome is recorded as issued with that document, and its audit entry `return_case.corrective_invoice.record` carries `includedInReturnCaseIds`.
- A correction names the return and the day it was settled in `returns.time_zone`, and states an amount the operator withheld below the line's default as a gross fee included in the sale.
- Outcomes recorded before the upgrade are read at runtime, with no migration. On an order not invoiced yet, a return's `not_due` and a return's or complaint's `not_requested` are shown as `awaiting_invoice` and corrected after the invoice. On an order invoiced before the upgrade nothing changes.
- A complaint left failed on an invoice issued under 0.116.0, whose line returned in full before that invoice, is refused with `409 RETURN_CORRECTION_MANUAL_REQUIRED` and nothing is issued: hand it to the accountant for a manual correction.
- A case with a refund but no product line and no charge refunded, which no filing path creates, is never issued a correction that would credit nothing: it is recorded failed through `return_case.corrective_invoice.record`, reported with `RETURN_CORRECTION_NO_LINES`, and refused from the case with `422 RETURN_CORRECTION_NO_LINES` until it is repaired. A case with no product line that refunds a charge is corrected for that charge.
