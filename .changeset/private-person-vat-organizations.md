---
"@endora-commerce/mod-organizations": minor
---

**Breaking.** A private person is charged VAT like any other buyer, also on saved baskets, open quotes and quotes accepted but not ordered yet. A personal organization is created with
`vatStatus: 'vat_payer'`; it was `vat_exempt`, so a customer who registered privately, or signed in
with Google or Microsoft, was shown the net price as gross and placed the order with no VAT.

A migration makes the existing personal organizations `vat_payer` too. One whose VAT status an operator
or an integration set, by the audit log, keeps it. The migration logs how many it changed and how many
it left. Saved baskets, open quotes and quotes accepted but not ordered yet show VAT from then on: the
agreed net price stays, and the amount to pay grows by the VAT. Placed orders, their invoices and
returns are not changed.

The admin panel labels the status of a private person *VAT charged* instead of *VAT payer*.
