---
'@endora-commerce/mod-invoices': minor
---

A proforma sent by e-mail uses a template of its own, `proforma_issued`, instead of the invoice's: it names the document a proforma and asks for the payment. A changed `invoice_issued` template stays in use for invoices and corrections, and no longer applies to proformas (issue #3459).
