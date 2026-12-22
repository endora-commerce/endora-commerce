---
'@endora-commerce/contracts': minor
---

Issue #2787: an amount withheld on a return line is a fee or damages, and damages are documented on a debit note. Every addition is optional on the wire.

- `deductionKindSchema` (`fee` | `damages`) and `debitNoteOutcomeSchema` (`issued` | `failed` | `unavailable`).
- The settlement request's lines take `deductionKind` and `deductionReason` (1–200 characters). The prefill's items carry `allowedDeductionKinds`, `["damages"]` on a refused parcel, and the prefill carries `debitNoteAvailable`.
- The admin case detail's items carry `deduction` (`returnCaseItemDeductionSchema`: `kind`, `amount`, `reason`, the reason `null` on a line settled before 0.117.0 or once erased), and the detail carries `debitNote` (`outcome`, `id`, `number`).
- `DebitNotePort` (`validateForReturn`, `issueForReturn`), with `DebitNoteInput`, `DebitNoteLineInput` and `DebitNoteResult`: one note per return case, keyed by its id. `debitNoteSchema`, `debitNoteLineSchema`, `adminDebitNotesListQuerySchema` and `adminDebitNoteListResponseSchema` describe the admin read. A note publishes no event.
- `OrderReturnRefund.damages?`: the gross damages a case withheld, which a reader stating what was paid toward VAT documents takes off.
- `ERROR_CODES.DEBIT_NOTE_EMPTY` (422): a debit note with no line or no amount.
