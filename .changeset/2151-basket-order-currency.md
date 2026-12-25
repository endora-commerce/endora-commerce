---
"@endora-commerce/contracts": patch
"@endora-commerce/mod-carts": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-delivery-methods": patch
---

**Breaking.** `CartReadPort` gains the required method `findPriceDrift({ cart, items, organizationId })`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change. It answers `CartLinePriceDrift[]`, the basket lines whose stored price or currency is no longer current, without changing the cart; an empty array means none.

Orders use the sales channel's default currency. Checkout offers matching delivery methods and refuses incompatible delivery or pricing-confirmed line currencies; placement retains price-change recovery for stale baskets. Currency-mismatch responses include `deliveryMethodCurrency` when the delivery method is the mismatch. `GET /api/v1/delivery-methods` lists only methods matching the channel currency. Preview remains read-only and never reprices the basket. Existing open quotes in another currency cannot be ordered after a channel currency change; no currency conversion occurs.

Checkout review now shows delivery, VAT and gross amount rows before placement for every storefront buyer. A preview that cannot be read never blocks placement, which checks the amounts itself.
