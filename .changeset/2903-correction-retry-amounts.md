---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-invoices': patch
'@endora-commerce/mod-returns': patch
---

Issue #2903: a return settlement retried after a failed commit is refused when it would credit other amounts than the corrective invoice already issued for the case.

- `ERROR_CODES.INVOICE_CORRECTION_AMOUNT_CHANGED` (422): a correction asked again under the same `idempotencyKey` with other amounts than the issued one, or a settlement asking for no correction while one stands. `details` carry the issued document's `correctionId`, `number`, `currency`, `total`, `lines` and `lineAmounts`, beside `requestedTotal` and `requestedLines`, with `idempotencyKey`. The English and Polish sentences name the document's number, total and amount on each line.
- `CorrectiveInvoicePort.validateCorrection` and `createCorrection` compare the correction already issued under the key with the input: the same units and gross on each order line, the same charges, the same order discount and the same total answer that document, as before; anything else is refused and nothing is issued. The issued document never changes.
- `CorrectiveInvoicePort.validateNoCorrection(idempotencyKey)` is new: it refuses with the same code, `requestedTotal` `0.00` and no `requestedLines`, when a correction is already issued under the key. An overlay that implements `correctiveInvoicePort` itself, or a test double typed as the port, adds the method.
- A settlement whose last step failed after the correction was issued can be settled again with the same amounts. Another approved amount, a fee turned into damages, or a replacement or repair is refused before the refund, and the case page shows the sentence. The debit note is asked first, so `DEBIT_NOTE_AMOUNT_CHANGED` is still the answer when the damages differ.
