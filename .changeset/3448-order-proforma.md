---
'@endora-commerce/mod-invoices': minor
---

An operator can issue a proforma for an order placed in the shop. It fills in the empty `pending` proforma that checkout stored until now, and the invoice list no longer shows those. A second proforma is refused with `PROFORMA_ALREADY_ISSUED` and the issued number, a cancelled order with `PROFORMA_ORDER_CANCELLED`. A proforma always takes the shop's own number and is ready at once, also where a vendor numbers the invoices. `InvoicePlacementApplyPort.createProformaForOrder` is deprecated.
