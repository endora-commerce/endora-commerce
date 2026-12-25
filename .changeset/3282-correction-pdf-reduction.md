---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-invoices': minor
'@endora-commerce/mod-i18n': patch
---

Issue #3282: a corrective invoice names the invoice it corrects and states a reduction instead of an amount to pay.

- The PDF of a correction issued from this release on prints the corrected invoice's number and issue date, its KSeF number once recorded, and *Kwota zmniejszenia (na korzyść nabywcy)* in place of the paid, amount due, overpayment and total rows. The payment date and method are left out when the correction has none. A correction issued earlier keeps its print: the new column `invoices.correction_wording` is `null` on it, and nothing is backfilled.
- `InvoiceDetail.amountDue` is 0 on every correction that lowers the amount, earlier ones included. A platform correction always does; an imported one does when its total is negative. Stored amounts and their signs do not change.
- `InvoiceDetail` has three new optional fields: `correctedInvoice` (`id`, `number`, `issuedAt`, `ksefReferenceNumber`), `reductionAmount` and `correctionWording`. `@endora-commerce/contracts` exports `correctedInvoiceRefSchema` and `correctionWordingSchema` with their types.
- Invoice templates have the merge fields `invoice.correctedNumber`, `invoice.correctedIssuedAt`, `invoice.correctedKsefNumber` and `invoice.reduction`. A template that uses the header and totals blocks needs no change.
- The admin invoice screen links the corrected invoice and shows the reduction in place of *Paid* and *Amount due*.
