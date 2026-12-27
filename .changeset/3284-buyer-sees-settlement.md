---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-returns': minor
'@endora-commerce/mod-invoices': minor
'@endora-commerce/mod-orders': minor
---

The buyer sees how a return or a complaint was settled, and is told by e-mail (issue #3284).

- `returns`: the storefront's read of a case carries what was withheld on each line with its reason, whether the parcel was refused, and the issued debit note; a guest's tracking view carries `resolutionType`. The reason typed for a refused parcel and the internal note stay with the shop.
- `returns`: settling a case sends one e-mail, `return_settled` or `return_guest_settled`, in place of the status e-mail of that transition. **Buyers begin to get it after the upgrade**; an operator edits or switches it off under Transactional emails.
- `invoices`: `invoices.email.send_on_issue` covers corrective invoices (`invoice_correction_issued`) and debit notes (`debit_note_issued`) too. Nothing is sent for documents issued before the upgrade. The debit note's e-mail leaves once the return is settled, and links the return only for a buyer who can open it; otherwise it carries the PDF.
- `DebitNotePort` gains `emailForReturn`; a deployment that replaces the port implements it.
- `invoices`: `GET /api/v1/orders/:id/debit-notes/:noteId/pdf` gives the debit note of a return to whoever may see the order.
- `orders`: the invoices of an order one pays for carry their `kind`, so the shop names a correction as a correction.
