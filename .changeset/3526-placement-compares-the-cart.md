---
"@endora-commerce/mod-carts": minor
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-payment-methods": patch
"@endora-commerce/mod-i18n": patch
"@endora-commerce/contracts": patch
---

**Breaking.** `CartPlacementApplyPort` gains the required method `closeForOrder(em, { judged, orderId })`. It locks the cart, compares it with `judged`, the cart as `readActiveForPlacement` or `readWorkingForPlacement` answered it, and closes it, or throws `409 VERSION_CONFLICT` (`details.code: 'cart_changed'`) when the cart is another by now, or with `'cart_ordered'` when another order was placed from it. An implementation or a test double of the port outside this repository no longer compiles until it has the method. It replaces `completeForOrder`, which closes the cart without the comparison and is deprecated for one release. A caller of that one moves to `closeForOrder` and calls it before it starts a payment.

An order no longer fails with `500` after its payment was started because the cart changed while it was being placed, and two orders placed from one cart at once no longer start two payments (#3526). A product added meanwhile goes into the buyer's next cart. Any other change is refused with `409` before a payment is started, and the buyer can order again. A second order from the same cart is told that the order is already placed. The abandonment sweep skips a cart that is being ordered from.

For gateway adapters: `onStorefrontOrderCreated` is called after the cart was compared and locked, so never for a changed cart and never for two orders of one cart. The shipping adapter, the credit reservation, the proforma, a `beforeCommit` hook and the commit still follow and can roll the order back. So a payment started for an order that then fails is still possible: that order does not exist, and the buyer's next attempt calls the adapter again with a new `orderId`. An adapter recognises it by that: a payment whose `orderId` has no order. The cart stays locked while the adapter runs. A buyer's or an operator's change of the cart waits for it for at most 10 seconds and is then refused with `409 VERSION_CONFLICT` (`details.code: 'cart_busy'`).
