---
"@endora-commerce/mod-orders": minor
---

Placing an order is one Command, `order.place` (issue #1887). Every path — a buyer's checkout,
one-click and reorder, an administrator's create or impersonated checkout, and the API-key intake —
commits the order, its stock and credit, the promotion usage rows, the payment row, the proforma,
the cart's completion, its audit entry and its outbox rows in one transaction.

- **A buyer's own order now records an audit entry**, `order.place`. An administrator's order
  records `order.place_on_behalf` and an API key's `order.place_via_api_key`, each written once, in
  the placement's transaction, with the actor of the ambient context. `order.place_via_api_key` is no
  longer a best-effort write after the commit. An order created on the admin screen no longer names
  the customer in its entry's impersonated-customer column.
- **The manifest declares the hookable action `order.place`** (`ORDER_HOOKABLE_ACTIONS.place`). All
  three audit actions run as it; the hook data's `origin` says which. A `beforeCommit` hook runs after
  the usage rows are written, and its refusal rolls the whole placement back.
- **The origin is decided by who is acting**, never by the entry point: `api_key` when the order is
  placed with an API key, else `on_behalf` when an administrator impersonates the buyer (or creates
  the order), else `storefront` under a `customer` actor, else **`integration`** — a `system` actor,
  or a job run under `withSystemScopeActingFor` with no impersonation. An `integration` placement
  records `order.place`.
- `order.created.v1` and `promotion.used.v1` are still emitted after the commit.
- **`OrderService.placeOrder` requires the Command Bus** (the `commandBus` its composition passes) and
  an ambient tenant context. Code that builds an `OrderService` by hand and places orders must pass
  one; a test placing from a bare body wraps the bus in `withSystemScope`.
- `OrderApiIntakeDeps.auditLogService` is removed: the intake no longer writes the entry itself.
