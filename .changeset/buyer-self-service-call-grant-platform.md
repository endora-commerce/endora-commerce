---
"@endora-commerce/platform": minor
---

The kernel mints a caller grant per entry of a manifest's `buyerSelfServiceCalls`, and an owner
port checks it before it builds a buyer's own Command (owner ruling D-296.15, issue #2207).

**Breaking change.** An owner port that offers a `buyerSelfService` option and asks for the check
refuses `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND` anything but that grant — a bare `true`, a
copy, the owner's own grant, another action's, another composition's — and writes nothing. List
the owner's action in your manifest and pass `ctx.buyerSelfServiceCallGrant(action)`:

```ts
// manifest
buyerSelfServiceCalls: ['customer_account.create'],
// registerModule
const grant = ctx.buyerSelfServiceCallGrant('customer_account.create');
```

- Composition fails with `BuyerSelfServiceCallGrantCompositionError` (exported from
  `@endora-commerce/platform/commands`) for an action no manifest lists in
  `buyerSelfServiceActions`, the caller's own action, an owner that is not one of the caller's
  `dependencies`, `acknowledgedDependencies` or `refuses-without` edges, or a grant the manifest
  does not list.
- `ctx.buyerSelfServiceCallCheck(action)` hands an owner the check for one of its own actions; a
  module asking for another module's is refused.
- `BuyerSelfServiceCallGrantRegistry` and `buyerSelfServiceCallsFrom(manifests)`
  (`@endora-commerce/platform/composition`); `composeModules` seals the registry from
  `commandHooks.buyerSelfServiceCalls` right after the owner grants. The bus never accepts a caller
  grant as `Command.buyerSelfService`.

Upgrade note: https://docs.commerce.endora.software/upgrading-an-instance/0.114.0/#after-0-114-0-buyer-self-service-call-grant
