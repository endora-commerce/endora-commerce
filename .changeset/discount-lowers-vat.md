---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-promotions': minor
'@endora-commerce/mod-carts': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-invoices': minor
'@endora-commerce/mod-i18n': minor
---

**Breaking.** A coupon or a promotion now lowers the VAT of the goods it applies to (issue #926). A discount is a gross amount, as before, and the buyer pays the same total, except for a grosz where rounding allows no other. What changes is the VAT inside it: 10 % off goods of 100.00 net at 23 % and 50.00 net at 5 % leaves 90.00 and 45.00 net with 22.95 VAT, 157.95 together. Until now the whole VAT stayed on the order, and the invoice took the discount off on a line at 0 %.

An order placed before the upgrade keeps its discount without VAT, on its pages and on every invoice, correction and return, whenever they are issued.

What changes in the data:

- `taxTotal` of an order is the VAT after the discount.
- **To add up the net rows, take off `discountNet`, not `discountTotal`.** `subtotal - discountNet + deliveryNet + paymentSurchargeNet + taxTotal` makes `total`. The gross rows still take off `discountTotal`. Every order reply and both total previews carry `discountNet`.
- Each order line carries `discountAmount` and `discountNet`, what the discount takes off it, gross and net. `lineTotal` stays the line's gross before the discount. `orders.vat_method` is `per_rate_discount`.
- An invoice's goods line carries `discountNet`, and its `netValue` is after it, so `netValue` is no longer `quantity x unitNetPrice` on a discounted line. An order placed under the new rule has no line of the kind `discount`.
- The basket's `grandTotal` is the goods' net after the discount's net, and its `vat` carries `discountNet`. The basket used to take the gross discount off the net subtotal. The admin basket's `total` changes in the same way.
- In the orders CSV export `tax_total` is the VAT after the discount, and `vat_method` says `per_rate_discount`.
- `PromotionApplication` gains the optional `lineDiscounts`, the discount of each line of the snapshot, gross. An overlay's own promotion engine that does not answer it keeps working: the order spreads its discount over the lines by their gross. `DiscountResult` gains the optional `lineWeights`.

A buyer who sees net prices reads the discount net in the basket, the checkout, the order pages and the confirmation e-mail, with the coupon's gross amount beside its code. A buyer who sees gross prices reads it gross.
