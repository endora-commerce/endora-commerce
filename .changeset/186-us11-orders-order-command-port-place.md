---
"@endora-commerce/mod-orders": minor
---

`orderCommandPort.place` (`specs/186-aggregate-ports/` US11) places an order for a customer through
the buyer checkout's own `order.place` Command. There is one placement path: the same stock, credit,
promotion, payment and proforma writes, the same command hooks, announcements and confirmation
e-mail, and the same related-payer check. The caller's `source` is recorded in the `order.place`
entry beside the ambient actor, and `extensions` reach the `order.place` hooks. A malformed `source`
or an unclaimed extension key is refused with `422` before anything is written.

- The entry and the hook origin follow who is acting, never the entry point or `source`:
  `order.place_on_behalf` (`on_behalf`) when the customer context names an administrator in
  `impersonatorAdminUserId`; else `order.place`, with origin `storefront` under a `customer` actor
  and `integration` under any other (a worker's `system` actor, or `withSystemScopeActingFor`).
- A request refused with `422 VALIDATION_FAILED` before the placement (a malformed `source`, a body
  outside the checkout's schema) removes the working basket `workingBasketId` named, as a refused
  placement does. `OrderService.discardRefusedWorkingBasket` is that cleanup.
- **`orderPlacementPort.placeOrder` is deprecated and delegates to `place`.** Its request is now
  parsed with the checkout's schema (`placeOrderRequestSchema`), so a request outside that schema,
  such as a payer together with a billing override, is refused with `422 VALIDATION_FAILED` instead
  of reaching the placement.
- `OrderService.placeOrder` takes a `caller` option (`source`, `extensions`) for the port.
