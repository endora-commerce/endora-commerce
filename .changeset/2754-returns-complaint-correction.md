---
'@endora-commerce/mod-returns': minor
'@endora-commerce/mod-i18n': patch
---

Issue #2754 — a complaint settled with a refund or a credit before the order's first VAT invoice records its refund's corrective invoice as `awaiting_invoice` instead of `not_due`; a return settled before the invoice stays `not_due`. The new `returnCaseCommandPort` (`ReturnCorrectiveInvoiceService`) issues those corrections straight after the invoice, through `correctiveInvoicePort.createCorrection` with the input the settlement builds (`buildCorrectionInput`, shared by both), and records each outcome, `issued` or `failed`, through the Command `return_case.corrective_invoice.record`. Its audit-log entry holds the refund and the correction by id, the outcome and the trigger code (`invoice_issued` or `operator`).

`POST /api/v1/admin/returns/:id/corrective-invoice` (`returns:write`) issues a failed correction again, under the order's returns lock; an issued one answers as it is. The case screen shows a waiting and a failed corrective invoice, with *Issue corrective invoice* for the failed one.

`listForOrder` marks a complaint's refund whose correction waits with `awaitingCorrection: true`.

**Migration.** One migration widens the `refunds_corrective_invoice_outcome_check` constraint to `awaiting_invoice` and `failed`. Its `down` maps both to `not_requested`. Rows written before it are not backfilled: a complaint settled before the upgrade that says `not_due` keeps it.

`@endora-commerce/mod-i18n` ships the sentence for the new `INVALID_TRANSITION` detail token `corrective_invoice_not_pending` (a case with no corrective invoice waiting), in English and Polish.
