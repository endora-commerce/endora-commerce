---
"@endora-commerce/contracts": minor
---

The `buyerSelfService` option of `CustomerAccountCommandPort` is the caller's grant (owner ruling
D-296.15, `specs/189-command-middleware/` FR-067, issue #2207). The boolean let any installed module
that resolves the port have the field rules skipped on a customer account it created.

**Breaking change.** `createStandalone(input, options)` and `create(input, options)` take
`options.buyerSelfService` typed `BuyerSelfServiceCallGrant` (new, nominal, type-only); `true` no
longer compiles. `CustomerAccountCreateInput` no longer has a `buyerSelfService` field: move the
claim from the input to the options.

```ts
// before
await accounts.createStandalone(input, { buyerSelfService: true });
await accounts.create({ ...input, buyerSelfService: true });
// after — in registerModule:
const grant = ctx.buyerSelfServiceCallGrant('customer_account.register_standalone');
// …and where you call the port:
await accounts.createStandalone(input, { buyerSelfService: grant });
```

- `ModuleManifest.buyerSelfServiceCalls`: the owner actions a module calls with a buyer-self-service
  claim; listing one twice is refused.
- `ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND`: the owner port's 500 for a claim that is
  not a caller grant the composition minted for its action.

Upgrade note: https://docs.commerce.endora.software/upgrading-an-instance/0.114.0/#after-0-114-0-buyer-self-service-call-grant
