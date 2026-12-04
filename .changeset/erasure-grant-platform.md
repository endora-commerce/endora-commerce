---
"@endora-commerce/platform": minor
---

A declared erasure now runs only with the erasure grant the kernel minted for it (owner ruling
D-296.12, issue #2171). Since D-296.11 a declared erasure, and every Command under it, passed a
catch-all or prefix `admit`, and the bus decided "this is an erasure" from `command.action` alone, so
a Command any installed module named `customer_account.anonymized` passed a deployment's `'*'` rule
with every child it ran.

- `ctx.erasureGrant(action)` returns the frozen `ErasureGrant` of one of the module's own declared
  erasures, for its Command factories to close over. Composition refuses an action that is not a
  declared erasure, or that another module declared, with `ErasureGrantCompositionError` (exported
  from `@endora-commerce/platform/commands`, with the `ErasureGrant` type).
- `Command.erasure` carries the grant. The Command Bus refuses `500 COMMAND_ERASURE_UNBOUND` a
  declared erasure without its grant, and a grant that is not the one minted for the Command's own
  action, before root admission and before a child's admission, with or without middleware. Only a
  bound erasure starts the lineage its children pass catch-all admission under; the children need no
  grant of their own.
- `ErasureGrantRegistry` (`@endora-commerce/platform/composition`): a root builds one and hands it to
  `new CommandBus(…, { erasureGrants })` and `composeModules({ erasureGrantRegistry })`, which seals
  it after the form registry from `FormRegistry.erasureDeclarations()` and hands its `actions()` to
  the command-middleware seal.

Upgrade note: https://docs.commerce.endora.software/upgrading-an-instance/0.114.0/#after-0-114-0-erasure-grant
