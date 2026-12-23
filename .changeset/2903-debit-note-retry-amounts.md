---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-invoices': patch
'@endora-commerce/mod-returns': patch
---

Issue #2903: a return settlement retried with other damages than the debit note already issued for the case is refused.

- `ERROR_CODES.DEBIT_NOTE_AMOUNT_CHANGED` (422): a debit note asked again for a return case with other line amounts or another total than the note issued for it.
- `debitNotePort.validateForReturn` and `issueForReturn` compare the note already issued for the case with the input: the same amount on each order line and the same total answer that note, as before; other amounts are refused with `422 DEBIT_NOTE_AMOUNT_CHANGED` and nothing is issued. `details` carry the issued note's `debitNoteId`, `number`, `currency`, `total`, `lines` and `lineAmounts`, beside `requestedTotal` and `requestedLines`, with `returnCaseId`. The English and Polish sentences name the note's number, total and amount on each line.
- A settlement whose last step failed after the note was issued can be settled again. With the same damages it takes that note; with other damages it is refused before the refund and the correction, and the case page shows the sentence.
