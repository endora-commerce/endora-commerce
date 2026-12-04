---
"@endora-commerce/platform": minor
---

A buyer-self-service claim now runs only with the grant the kernel minted for its action (owner
ruling D-296.14, issue #2172). `Command.buyerSelfService` makes the field-rule check skip a buyer's
own storefront write, and the Command Bus checked only that some manifest listed the action in
`buyerSelfServiceActions`, so a Command any installed module built with another module's action
and `buyerSelfService: true` was exempted.

**Breaking change.** `Command.buyerSelfService` is typed `BuyerSelfServiceGrant` (exported from
`@endora-commerce/platform/commands`, with `BuyerSelfServiceGrantCompositionError`); `true` no
longer compiles, and a Command that still carries it is refused at run time. Replace the flag with
the module's own grant:

```ts
// before
return { action: 'organization.register', /* … */ buyerSelfService: true, run };
// after — in registerModule:
const registration = ctx.buyerSelfServiceGrant('organization.register');
// …and in the factory:
return { action: 'organization.register', /* … */ buyerSelfService: registration, run };
```

- `ctx.buyerSelfServiceGrant(action)` returns the frozen grant of an action the module's own
  manifest lists in `buyerSelfServiceActions`, judged at the call: composition refuses an action no
  manifest lists, or another module's, with `BuyerSelfServiceGrantCompositionError`.
- The Command Bus refuses `500 COMMAND_BUYER_SELF_SERVICE_UNBOUND` a claim that is not the grant
  minted for the Command's hook key — a bare `true`, a copy, another module's grant, another
  composition's — before root admission and before a child's admission, with or without middleware.
  `checkFieldRules` binds its probe's claim the same way (`FieldRuleProbe.buyerSelfService` is the
  grant too). A claim on an action no manifest lists is still `UndeclaredBuyerSelfServiceActionError`.
  Children inherit a bound claim and need no grant.
- `BuyerSelfServiceGrantRegistry` (`@endora-commerce/platform/composition`): a root builds one and
  hands it to `new CommandBus(…, { buyerSelfServiceGrants })` and
  `composeModules({ buyerSelfServiceGrantRegistry })`, which seals it before the first module
  registers from `commandHooks.buyerSelfServiceActions`.

Upgrade note: https://docs.commerce.endora.software/upgrading-an-instance/0.114.0/#after-0-114-0-buyer-self-service-grant
