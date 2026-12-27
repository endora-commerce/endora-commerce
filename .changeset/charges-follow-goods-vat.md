---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-invoices': minor
'@endora-commerce/mod-returns': patch
'@endora-commerce/email-components': minor
'@endora-commerce/mod-i18n': minor
'@endora-commerce/mod-delivery-methods': patch
'@endora-commerce/mod-payment-methods': patch
'@endora-commerce/mod-import-export': minor
---

**Breaking.** The delivery and the payment surcharge of a new order take the VAT rate of its goods (issue #904). Their prices do not change: they are gross, and the VAT is taken out of them. When the goods have several rates, each price is split in proportion to the net value of the goods at each rate. Goods sold without VAT are delivered without VAT. A promotion that makes the delivery free or cheaper now lowers the delivery itself, so there is no VAT on it.

An order placed before the upgrade keeps both without VAT, on its pages and on every invoice, correction and return, whenever they are issued.

What changes in the data:

- `taxTotal` is the order's whole VAT. It used to leave out the delivery and the surcharge, because they carried none.
- `deliveryTotal` is what the buyer pays for the delivery, and `discountTotal` what was taken off the goods. A delivery discount used to be in `discountTotal`.
- **Add up the net rows or the gross rows, never a mix.** `subtotal + taxTotal + deliveryTotal + paymentSurcharge - discountTotal` no longer makes `total`. `subtotal + deliveryNet + paymentSurchargeNet + taxTotal - discountTotal` does, and so does `subtotalGross + deliveryTotal + paymentSurcharge - discountTotal`.
- Every order reply and both total previews carry `subtotalGross`, `deliveryNet`, `paymentSurchargeNet` and `vatRows`, the VAT per rate, so that a client computes none of them. `vatRows` is `null` on an order whose lines do not reproduce its VAT, one placed before 0.108.0.
- **The orders CSV export** follows the same meaning: `tax_total` holds the VAT of the delivery and the surcharge, `delivery_total` is what was charged and `discount_total` is without the delivery discount. Adding `subtotal`, `tax_total` and `delivery_total` counts the VAT of the charges twice. The new last column `vat_method` says which rule a row follows: `per_rate_charges` for this one.
- `appliedPromotions[].amount` still holds what each promotion took off, a free delivery included, so these amounts no longer add up to `discountTotal`.
- When the products are free, or cost too little to take a rounding difference, a charge can be lowered by it. The previews and the order carry the lowered amount.
- `chargeLines` holds the split of both charges as the order stored it, and `orders.vat_method` is `per_rate_charges`.
- An invoice, a proforma or a correction can hold several lines of the kind `delivery` or `payment_surcharge`, one per rate. Every line of a correction now records its `lineKind`; its goods, price reduction and discount lines used to carry `null`.
- **The proforma opened at placement lists every line of the order**, built as the invoice's lines are: the goods, the delivery and the surcharge per rate. It is worded in the languages of the order's documents. It used to state the total alone. A proforma already opened stays as it is. `InvoicePlacementApplyPort.createProformaForOrder` takes the placed order and its items as the optional `contents`; without it the proforma states the total alone, as before.
- `OrderRecord.vatMethod` is new and optional.
- `OrderReturnContext.chargeLines` is new and required: an overlay that builds this context must set it. `null` says the charges carry no VAT. `OrderReturnContext.vatMethod` stays `per_rate` for the new orders.

The checkout, the order pages and the confirmation e-mail show net rows to a buyer who sees net prices and gross rows to one who sees gross prices only, with the VAT per rate. The administration panel shows net rows. `OrderTotalsLabels` gains `subtotalGross`, `taxIncluded`, `net` and `gross`, with their `emailComponents.orderTotals.*` keys, and the `core` keys `orderCreate.summary.delivery`, `.discount`, `.paymentSurcharge`, `.subtotal`, `.tax` and `.total` are removed: the screen uses the `orderDetail.totals.*` keys.
