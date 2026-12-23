---
'@endora-commerce/mod-invoices': minor
---

Issue #2787: the invoices module issues debit notes for damages withheld on returns.

- A debit note documents damages, or a contractual penalty, outside VAT: no rate, no net, no VAT summary. One per return case, one line per order line naming the RMA number, the product and the operator's reason; on a refused parcel *Odszkodowanie za nieodebranie przesyłki — zwrot RMA-…: product* (damages for not taking delivery), without the reason. The note's lines, like its PDF, are in Polish. A note issued after the customer's data was erased, which leaves no reason, names the line with the generic `debitNote.reasonGeneric` (*związane ze zwrotem towaru*). It records the seller, the buyer, the order, the case, the day it was settled, and the VAT invoice and correction when they exist, and states that it was settled by set-off against the refund.
- Published as `debitNotePort`: `validateForReturn` is asked before any money moves, `issueForReturn` after the refund and the correction; asked again for a case, it answers the note already issued. A note with no amount is refused with `422 DEBIT_NOTE_EMPTY`.
- Numbered in a series of its own, `invoices.numbering.debit_note.pattern`, default `NK {seq}/{channel}/{YYYY}`; the system-default channel starts as `NK {seq}/{YYYY}`.
- `GET /api/v1/admin/debit-notes` (with `filter[orderId]` and `filter[returnCaseId]`), `GET /api/v1/admin/debit-notes/:id` and `GET /api/v1/admin/debit-notes/:id/pdf`, under `invoices:read` and the caller's reach. The PDF is a fixed layout, printed in Polish.
- *Debit notes* is a tab of Invoices and a command-palette action, `open-debit-notes`. A note is never in the invoice list, the order's documents, the storefront or `invoiceReadPort`, and issuing it emits no event. Its audit entry, `debit_note.issued`, names the note and holds no amount.
- A VAT invoice records as paid what was received less what was refunded less the damages of the order's returns, so the invoice less its corrections is what was paid less the refunds less the damages.
- A fee the operator gave a reason for is named with that reason on the correction's line only. The correction's `correctionReason`, and the `invoice.corrected.v1` payload, state the fee in the generic wording (`lines.returnFeeReason`). A correction whose return withheld damages names no fee: its reason and cause are the return's, or the refusal's.
- Migration `20261221T135630_invoices_debit_notes` creates `debit_notes` and `debit_note_lines`.
