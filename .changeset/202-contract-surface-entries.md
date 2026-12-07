---
"@endora-commerce/contracts": patch
---

The contract-surface entries `specs/202-product-visibility-rules/` adds to `@endora-commerce/contracts`, as `specs/conventions/contract-surface.md` derives them, for an overlay or integration deciding what it may depend on:

- **Port container names (frozen):** `adminProductVisibilityPort` and `productRuleGovernancePort` (owner `product_visibility_rules`), `catalogueReferencePricePort` (owner `price_lists`).
- **Port methods (stable, call):** `AdminProductVisibilityPort.resolveScope`, `systemScope`, `productPredicate`, `variantPredicate`, `filterVisible`, `checkLines`; `ProductRuleGovernancePort.governedChannels`, `meetsRule`, `excludedOnlyByRule`; `CatalogueReferencePricePort.resolve`, `designationStatus`, `designationStatuses`, `changeWatermark`, `designatableBooks`.
- **Hookable action ids (frozen `action` / `objectType`, additive-only `phases`):** the six refs of `CATALOG_HOOKABLE_ACTIONS` — `product.restore`, `product.bulk_update.undo` and `product.scopes.update` declare `beforeCommit` only; `product.update`, `product.scoped_values.save` and `product.scoped_values.import`, which are also `PRODUCT_HOOKABLE_ACTIONS`, declare `['beforeCommit', 'afterCommit']` with the `ProductOutbox` outbox data. Their hook data `ProductStatusHookData` (beside `ProductUpdateHookData` or `ProductScopedValuesHookData` on those three, and beside `ProductScopedValuesHookData` on `product.scopes.update`, a writer of the product field set) is additive-only. A bulk edit's per-product actions — `product.bulk_update.item`, `product.bulk_update.restore` and `product.bulk_update.scoped_status` — are module-local and never hookable, so they are not contract-surface entries.

None of them is `@deprecated`. The kernel's membership-governor types and the `onGoverned`, `governorToken` and `source` options of `SalesChannelMembershipPort` mutations are published on `@endora-commerce/platform/kernel`, whose barrels `check:platform-surface` holds; they are not contract-surface entries. The event `price_lists.catalogue_prices_changed` is a domain event with its own rule (a removed field is a new versioned event).
