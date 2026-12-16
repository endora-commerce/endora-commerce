---
"@endora-commerce/contracts": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-delivery-methods": patch
---

Orders and checkout previews now use the basket lines' currency and refuse mixed currencies or incompatible delivery methods with `409 ORDER_CURRENCY_MISMATCH` before financial side effects. The storefront delivery catalogue offers only methods compatible with the active basket (or the channel default for an empty basket), including methods available in every channel. Admin order preview prices in the same channel currency as admin basket creation. Review the English and Polish order-currency upgrade guide before deploying to channels with no active compatible delivery method.
