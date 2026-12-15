---
"@endora-commerce/mod-orders": patch
---

The order confirmation e-mail writes its totals lines, the "no discounts" line and the address tax ID label in the order's language, from the `core` bundle and with the wording of the order's sales channel. This covers the `order.summaryText`, `order.discountsText` and address variables of the editable template, and also the built-in message. A German buyer therefore gets German labels once German is enabled and translated. A label the bundle does not carry, and a bundle that cannot be read, keep the built-in English or Polish label. The new `resolveOrderTotalsLabels(translateCore, language, salesChannelId)` resolves the labels. `buildOrderConfirmationVariables` and `buildOrderConfirmationEmail` take them as an optional last argument, which defaults to the built-in labels for the order's language.
