---
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-product-reviews': patch
---

The order status that asks for a review is chosen from the shop's order statuses in the settings, instead of typed as a code: a mistyped code was saved without a warning and no request was ever sent. A saved code that no status has stays, shown as *Unknown status* with what follows from it, until another status is chosen. `orders` contributes the list to `settings.setting.input` for any `string` setting declared with `referenceSource: 'orders.status'`, for administrators with `orders:read`.
