---
"@endora-commerce/contracts": patch
"@endora-commerce/mod-carts": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-delivery-methods": patch
---

Orders use the sales channel's default currency. Checkout offers matching delivery methods and refuses incompatible delivery or pricing-confirmed line currencies; placement retains price-change recovery for stale baskets. Currency-mismatch responses distinguish delivery from line prices, and preview never reprices the basket. Existing open quotes in another currency cannot be ordered after a channel currency change; no currency conversion occurs.
