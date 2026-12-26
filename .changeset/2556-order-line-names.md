---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-orders': minor
---

An order line records the product's name in every language of the order's sales channel, as it stood when the order was placed (`order_items.product_names`, `OrderItemRecord.productNames`, optional). So do the packaging unit (`packagingUnitSnapshot.names`) and the payment method (`paymentMethodSnapshot.names`). A line placed before this holds `null` and keeps its one name.
