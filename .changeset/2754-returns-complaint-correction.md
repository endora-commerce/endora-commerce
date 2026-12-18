---
'@endora-commerce/mod-returns': minor
'@endora-commerce/mod-i18n': patch
---

Issue #2754 — a complaint settled with a refund or a credit before the order's first VAT invoice records its refund's corrective invoice as `awaiting_invoice` instead of `not_due`; a return settled before the invoice stays `not_due`. The new `returnCaseCommandPort` (`ReturnCorrectiveInvoiceService`) issues those corrections straight after the invoice, through `correctiveInvoicePort.createCorrection` with the input the settlement builds (`buildCorrectionInput`, shared by both), and records each outcome, `issued` or `failed`, through the Command `return_case.corrective_invoice.record`. Its audit-log entry holds the refund and the correction by id, the outcome and the trigger code (`invoice_issued` or `operator`).

The Command lives in `src/backend/commands/return-case-corrective-invoice-record.command.ts`. A case whose lines cannot be read or whose outcome cannot be recorded is reported in `failed` for that case, and the next case is still attempted; only a `ModuleDisabledError` is thrown.

`POST /api/v1/admin/returns/:id/corrective-invoice` (`returns:write`) issues a waiting, failed or legacy `not_due` complaint's correction, under the order's returns lock; an issued one answers as it is, and one whose order still has no VAT invoice answers its outcome unchanged. The case screen shows a waiting and a failed corrective invoice, both with *Issue corrective invoice*, and reads the session only where that action can appear.

The correction is mandatory for a complaint settled with money before the order's first VAT invoice: the settlement ignores `createCorrectiveInvoice: false` for it, the prefill answers `correctiveInvoiceRequired: true`, and the settlement form shows the option ticked and disabled with a hint. Whether the order has its VAT invoice is read through `invoices`' published `invoiceReadPort.listForOrder`, a new `degrades-without` edge in the manifest; with `invoices` off the correction is not mandatory.

The day a complaint's reduction was agreed is the calendar day in the channel's `returns.time_zone`, not the UTC day, both at the settlement and after the invoice (`calendarDay` is exported from `domain/withdrawal-period.ts`; `createReturnsTimeZoneResolver` is shared by the plugin and the port).

`listForOrder` marks a complaint's refund whose correction waits with `awaitingCorrection: true`.

**Complaints 0.115.0 left on `not_due`.** 0.115.0 recorded a complaint settled with money before the order's first VAT invoice as `not_due`. Nothing is backfilled; at runtime a complaint's `not_due` is read as `awaiting_invoice`: `issuePendingCorrectiveInvoices` picks it up after the order's first VAT invoice, `listForOrder` marks it `awaitingCorrection`, and the case offers *Issue corrective invoice* for it. The refund keeps no reason of its own, so the case's `kind = complaint` is what tells it apart: in 0.115.0 `not_due` was written only for `order_not_invoiced`, and since 0.116.0 no complaint is recorded `not_due`. A return's `not_due` is final and untouched.

**Migration.** One migration widens the `refunds_corrective_invoice_outcome_check` constraint to `awaiting_invoice` and `failed`. Its `down` maps both to `not_requested`. Rows written before it are not backfilled: a complaint settled before the upgrade keeps `not_due` on its row and is picked up at runtime, as above.

`@endora-commerce/mod-i18n` ships the sentence for the new `INVALID_TRANSITION` detail token `corrective_invoice_not_pending` (a case with no corrective invoice waiting), in English and Polish.
