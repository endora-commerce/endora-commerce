---
'@endora-commerce/mod-price-lists': minor
---

A change to a price list that moves no price now no longer makes the shop work out the price order again. This covers every change before the list starts, and new dates, new members and switching it on again while it is in force. A new set of sales channels works out only the channels added or removed. When a list starts or ends, the price order follows by itself as before, also after a restart in between. `price_lists.catalogue_prices_changed` is announced as before.
