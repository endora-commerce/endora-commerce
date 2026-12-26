---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-invoices': patch
'@endora-commerce/mod-orders': patch
'@endora-commerce/mod-returns': minor
---

A return refunds the discount of the line that comes back (issue #3406). A line paid in full is refunded in full, a free one refunds nothing, and a coupon on the whole order counts on each line in proportion to the units returned. Example: 3 x 312.34 net free and 1 x 9.53 net paid, both at 23 %. Returning the paid item refunds 11.72, and returning a free one 0.00. It was 0.12 and up to 11.61.

The refund, the corrective invoice and a proforma issued after the return now agree, with several VAT rates and with the VAT of the delivery and the payment surcharge. So does the first invoice of an order with a refused parcel. Where only the delivery and the payment surcharge are left at a VAT rate, that rate's VAT is counted from the gross: 5.27 at 23 % is 4.28 net and 0.99 VAT. An integration has to take a rate's VAT from `vatSummary` and not work it out from the net.

An amount withheld on a return is now placed on the proforma beside the delivery and the surcharge of its VAT rate. The total could be 0.01 off.

A free line that comes back refunds 0.00, and a proforma issued afterwards stays at what was paid. It could be 0.01 more.

An order placed before the upgrade is refunded as before: its record does not say which products a discount came from.

`OrderReturnContextLine` gains the optional `discountAmount`, what the discount took off the line, gross. An overlay that builds this context and does not set it keeps the old split by value. `OrderReturnedQuantity` gains the optional `refund`, the default refund of the line; without it a proforma after a return can be 0.01 more than the money kept.
