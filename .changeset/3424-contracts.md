---
'@endora-commerce/contracts': minor
---

**Breaking.** The date part of `issuedAt` is no longer the date an invoice, a proforma, a correction or a debit note has printed: the document is dated by the day in its sales channel's time zone, and `issuedAt` names the day in UTC. The types only grow, so the compiler does not warn. Code that takes the day out of `issuedAt`, such as an accounting export or an e-invoice, reads `issuedOn` instead, or `documentDayOf(document)`.

`issuedOn` is new on `Invoice`, `DebitNote`, `InvoiceRecord`, `CorrectedInvoiceRef` and the lists of invoices and debit notes. `documentDayOf` answers it, and for a document issued before the day was stored the one it has printed.
