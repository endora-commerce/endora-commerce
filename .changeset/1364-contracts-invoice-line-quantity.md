---
'@endora-commerce/contracts': patch
---

Issues #1364 and #2754 — the JSDoc on `invoiceLineSchema.quantity` states the price-reduction rule in published fields only: on a correction or a proforma, a line with `quantity` 0 and a non-zero `netValue` is a price reduction of goods listed on that document or on the original it corrects. On a proforma it is negative and taxed at the goods' rate: a complaint refunded before the proforma was issued. A VAT invoice never carries one: a complaint refunded before the first invoice is documented by a corrective invoice issued straight after it. Read its value from `netValue` / `grossValue`; `unitNetPrice` is informational. Until now the comment named only corrections. The schema itself is unchanged.
