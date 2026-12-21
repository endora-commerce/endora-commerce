---
'@endora-commerce/mod-invoices': minor
---

Issue #2787: a parcel refused and never delivered stays off the order's first VAT invoice.

- The first VAT invoice leaves off the quantities of return cases marked *Parcel refused — never delivered*, with the discount they carried and the delivery and surcharge their refusal refunded. What was withheld on a refused line stays charged on a *Retained on return* line. Every other return is still corrected after the invoice.
- An order whose every parcel was refused is not invoiced: `422 INVOICE_ORDER_REFUNDED` with `details.reason` `returned_in_full`.
- A correction of a refused parcel names it, *Delivery refused (return RMA-… of …): product* in English and its Polish equivalent in Polish, from the new keys `lines.deliveryRefused` and `lines.deliveryRefusedUnreferenced`.
