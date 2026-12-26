---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-orders': patch
'@endora-commerce/mod-returns': minor
---

A return refunds the discount of the line that comes back (issue #3406). A line paid in full is refunded in full, a free one refunds nothing, and a coupon on the whole order counts on each line in proportion to the units returned. Example: 3 x 312.34 net free and 1 x 9.53 net paid, both at 23 %. Returning the paid item refunds 11.72, and returning a free one 0.00. It was 0.12 and up to 11.61.

The refund, the corrective invoice and an invoice issued after the return now agree, with several VAT rates and with the VAT of the delivery and the payment surcharge. Once no paid goods are left at a VAT rate, a first invoice issued only then can be 0.01 off for that rate.

An order placed before the upgrade is refunded as before: its record does not say which products a discount came from.

`OrderReturnContextLine` gains the optional `discountAmount`, what the discount took off the line, gross. An overlay that builds this context and does not set it keeps the old split by value.
