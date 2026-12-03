---
"@endora-commerce/contracts": minor
---

`OrderCommandPort.place(ctx, request, options?)` and `OrderPlaceOptions` (`specs/186-aggregate-ports/`
US11): place an order for a customer from their basket through the Order aggregate's write port. It
runs the same `order.place` Command as the buyer's checkout. `request` is `PlaceOrderRequest`, and
the payer is its `payerOrganizationId`, checked by `related_payers` inside the placement.
`OrderPlaceOptions` extends `AggregateCommandOptions` (`source`, `extensions`; `expectedVersion` is
ignored) with `language`, `languageTag` and `workingBasketId`. The answer is `PlacedOrderRecord`.

**Deprecated since 0.114.0: `OrderPlacementPort.placeOrder`**, the port's only method, so the whole
`orderPlacementPort` may be removed from 0.115.0. Move the call; the arguments are unchanged:

- old: `orderPlacementPort.placeOrder(ctx, request, options)`
- new: `orderCommandPort.place(ctx, request, options)`

A class that implements `OrderCommandPort` must now implement `place`. `orders` is the only
implementer.
