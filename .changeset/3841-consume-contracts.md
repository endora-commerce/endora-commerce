---
"@endora-commerce/contracts": minor
---

**Breaking.** `ORDER_TRANSITION_EFFECTS` gains `stock.consume`, the follow-up that takes a sent order's pieces off the stock (#3841), so `OrderTransitionEffectKind` and `orderPendingEffectSchema.effect` accept it. Code with a `Record<OrderTransitionEffectKind, …>` no longer compiles until it adds an entry for `stock.consume`; an exhaustive `switch` over the kind has to handle it. Ruled under D-307.

Also new: `orderStockOnCancelSchema` (`OrderStockOnCancel`), and `stockOnCancel` on the admin order response, present only for a sent order whose cancellation gives nothing back to the stock: the order lines and the pieces to add back by hand when the parcel returns, or no lines and `unlisted: true` when which pieces left the stock is not known here.
