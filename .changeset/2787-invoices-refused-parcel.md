---
'@endora-commerce/mod-invoices': minor
---

Issue #2787: a parcel refused and never delivered stays off the order's first VAT invoice.

- The first VAT invoice leaves off the quantities of return cases marked *Parcel refused — never delivered*, with the discount they carried and the delivery and surcharge their refusal refunded. Nothing is charged for a refused parcel: it is refunded in full, and a VAT invoice never carries a *Retained on return* line. Every other return is still corrected after the invoice.
- An order whose every parcel was refused is not invoiced: `422 INVOICE_ORDER_REFUNDED` with `details.reason` `returned_in_full`.
- A correction of a refused parcel names it, *Delivery refused (return RMA-… of …): product* in English and its Polish equivalent in Polish, from the new keys `lines.deliveryRefused` and `lines.deliveryRefusedUnreferenced`.
- A corrective invoice with no line and no charge is refused at the port, from `validateCorrection` and `createCorrection`, before a number is drawn: `422 INVOICE_CORRECTION_EMPTY` with `details.originalInvoiceId`. An order with no invoice still answers `order_not_invoiced`.
