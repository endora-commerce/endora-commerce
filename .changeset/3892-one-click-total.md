---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-carts': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-quick-order': minor
---

The product page shows what a one-click order costs before it is placed: the products, a discount, the delivery, a payment surcharge and the total, all gross, for the variant, quantity and unit chosen. The total is calculated by the code that places the order. The button of a private customer can be pressed only while the total is shown; the button of a company keeps working while it loads or when it cannot be calculated. An order that would cost more than the total shown is refused, and the page shows the new total.

- `GET /api/v1/quick-order/one-click/eligibility` takes `packagingUnitId`, and with a `quantity` its answer has the new `total`, or `total: null` and `totalRefusal` with the error code. Nothing is written or reserved.
- `POST /api/v1/quick-order/one-click` takes an optional `expectedTotal`, as `POST /api/v1/orders` does, and answers `409 ORDER_TOTAL_INCREASED` when the order costs more.
- New port methods: `CartWritePort.previewItem` and `OrderCommandPort.previewTotal`. An overlay or a test that implements one of these interfaces in full has to add them.
- The guide no longer advises shops that sell to consumers to leave `quick_order.one_click_buy_enabled` off.

Issue #3892.
