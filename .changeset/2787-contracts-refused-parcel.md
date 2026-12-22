---
'@endora-commerce/contracts': minor
---

Issue #2787: a return case can record that its parcel was refused and never delivered. Every addition is optional.

- `returnCaseDetailSchema.deliveryRefused` (boolean) on the admin case detail, and `setDeliveryRefusedRequestSchema` / `SetDeliveryRefusedRequest` (`{ deliveryRefused: boolean }`) for `PUT /api/v1/admin/returns/:id/delivery-refused`.
- `OrderReturnedQuantity.deliveryRefused?: true`: `listReturnedQuantities` now returns a refused case's quantities on rows of their own, so one order line can have two rows. A reader that keys the rows by order line should sum them.
- `OrderRefundedCharges.deliveryRefused` (`{ delivery, surcharge }`): the part of the delivery and surcharge refunds carried by refused cases.
- `CorrectiveInvoiceInput.deliveryRefused?: true`: the correction documents a refused parcel, and the issuing module names its lines as a refused delivery. It only names the lines.
- `ERROR_CODES.INVOICE_CORRECTION_EMPTY` (422): a corrective invoice with no line and no charge, which would credit nothing; `details.originalInvoiceId` names the invoice.
