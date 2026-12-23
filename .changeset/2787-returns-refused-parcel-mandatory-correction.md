---
'@endora-commerce/mod-returns': minor
'@endora-commerce/contracts': patch
---

Issue #2787: a refused parcel settled after the order's first VAT invoice has a mandatory correction.

- When a case marked *Parcel refused — never delivered* is settled after the first VAT invoice the platform issued for the order, that invoice covers goods never delivered, so their correction is mandatory, as it is for a return settled before the invoice. `GET /api/v1/admin/returns/:id/settlement` answers `correctiveInvoiceRequired: true`, the settlement shows *Create corrective invoice* ticked and disabled with a hint saying why, and `createCorrectiveInvoice: false` is ignored.
- A refused case settled before the first VAT invoice is unchanged: no correction, and its goods stay off that invoice. After a VAT invoice the platform issued, an ordinary return and a complaint settled with a refund or a credit are corrected as well (issue #2819); after a VAT invoice imported from an ERP the correction stays the operator's choice. While `invoices` is off nothing is mandatory.
- The contracts only describe the new `true` answer of `correctiveInvoiceRequired`; no shape changes.
