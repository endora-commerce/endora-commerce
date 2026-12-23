---
'@endora-commerce/mod-returns': minor
---

**BREAKING:** `POST /api/v1/admin/returns/:id/settlement` now requires `deductionReason` (1–200 characters) on every return line approved below its default, with or without `deductionKind`; without it the request answers `422 VALIDATION_FAILED`, `details.code` `deduction_reason_required`, `details.returnCaseItemId`. A client that settled a reduced line with `lines: [{ "returnCaseItemId": "…", "approvedRefundAmount": 80 }]` must now send `lines: [{ "returnCaseItemId": "…", "approvedRefundAmount": 80, "deductionReason": "Damaged packaging" }]` (and `"deductionKind": "damages"` for damages; no kind is a fee). Ruled under D-307.

Issue #2787: the operator says whether an amount withheld on a return line is a fee or damages, and damages get a debit note.

- The settlement asks, for each return line approved below its default, *Fee / part of the sale (with VAT)* or *Damages / contractual penalty (debit note, outside VAT)*, with neither preselected (a refused parcel's one kind, *Damages*, is chosen already) and a hint under each, and a required *Reason* whose label names the document that prints it. A fee stays on the invoice and the correction names it with the operator's reason. Damages are credited with the goods in full and documented on a debit note issued by invoices, checked before any money moves and issued after the refund and the correction.
- `deductionReason` is required on a reduced return line: `422 VALIDATION_FAILED`, `details.code` `deduction_reason_required`. No kind is a fee. A kind on a line that withholds nothing, or on a complaint line, answers `deduction_not_applicable`.
- A refused parcel withholds damages only: a fee, or no kind, answers `delivery_refused_withheld` with `allowedKinds: ["damages"]`, and the settlement offers only *Damages* on its lines.
- With invoices off the settlement warns and settles, recording the note `unavailable`; a failed note is recorded `failed`. `POST /api/v1/admin/returns/:id/debit-note` (`returns:write`) issues it later, recorded as `return_case.debit_note.record`: `503` while invoices is off, `409 INVALID_TRANSITION`, `details.code` `debit_note_not_pending`, when nothing is pending.
- The case page shows each line's deduction and the case's debit note, with its download and its retry. The admin detail carries `items[].deduction` and `debitNote`; the storefront's does not. `return.settled` names each reduced line's kind and the note's outcome and id, never an amount or a reason.
- The customer's and the guest's erasure clear the reason on the lines of the erased cases; an issued note keeps its copy.
- Migration `20261221T133825_returns_deduction_kind_and_debit_note` adds the kind, amount and reason to `return_case_items` and the note's outcome, id and number to `return_cases`. A line settled before it reads as a fee and gets no note.
