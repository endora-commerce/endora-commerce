---
"@endora-commerce/contracts": patch
"@endora-commerce/mod-carts": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-delivery-methods": patch
---

Orders use the sales channel's default currency. Checkout offers matching delivery methods and refuses incompatible delivery or pricing-confirmed line currencies; placement retains price-change recovery for stale baskets. Currency-mismatch responses include `deliveryMethodCurrency` when the delivery method is the mismatch. `GET /api/v1/delivery-methods` lists only methods matching the channel currency. The required `CartReadPort.findPriceDrift` method lets consumers identify current price drift without changing the cart; preview remains read-only and never reprices the basket. Existing open quotes in another currency cannot be ordered after a channel currency change; no currency conversion occurs.

Checkout review now shows delivery, VAT and gross amount rows before placement for every storefront buyer. A preview that cannot be read never blocks placement, which checks the amounts itself.
