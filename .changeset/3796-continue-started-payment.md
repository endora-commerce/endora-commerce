---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-orders": minor
"@endora-commerce/mod-payments": minor
---

**Breaking.** `PaymentPlacementApplyPort` in `@endora-commerce/mod-orders/ports` gains the required method `keepGatewayUrl`. A module of yours that provides this port must add it; no other module is affected.

A buyer who left the payment gateway's page can go back to it (#3796). While an attempt is open, `POST /api/v1/orders/:orderId/payments/retry` still answers `opened: false`, and `nextAction` is now `{ kind: 'redirect', url }` with the page the attempt was started on, instead of always `none`. It is `none` when the address is not known: an attempt started before this release, by an operator, or by an adapter that answers no address. If your storefront sends the buyer to a `redirect` whatever `opened` says, as ours does, it needs no change.

- The platform keeps the address a payment adapter answers, at placement and at a retry, in the new column `payments.gateway_url`, and clears it when the attempt or the order is over. Only the buyer who may pay the order is given it.
- The storefront does not offer to pay for a cancelled or completed order, and says what to do when the started payment cannot be opened again. The texts under `order.payment.retry.*` and `checkout.paymentFailure.retryHint` changed.
