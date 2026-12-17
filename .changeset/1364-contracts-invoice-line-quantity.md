---
'@endora-commerce/contracts': patch
---

Issue #1364 — the JSDoc on `invoiceLineSchema.quantity` states the price-reduction rule for every document, in published fields only: on an invoice, a proforma or a correction, a line with `quantity` 0 and a non-zero `netValue` is a price reduction of goods listed on that document or on the original it corrects. On an invoice or a proforma it is negative and taxed at the goods' rate: a complaint refunded before the invoice was issued. Read its value from `netValue` / `grossValue`; `unitNetPrice` is informational. Until now the comment named only corrections. The schema itself is unchanged.
