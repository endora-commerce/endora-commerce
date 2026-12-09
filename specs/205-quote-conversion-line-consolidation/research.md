# Research: Quote conversion line consolidation

Every decision below is written as decision → rationale → alternatives rejected. All paths
were measured on `origin/master` `e1520f8937`. Module paths are relative to
`packages/modules/`.

## R-1 — The merge is a pure function in `quote_requests`, called inside `seedBasketFromApproved`

**Decision.**
- New file `quote_requests/src/backend/services/conversion-consolidation.ts`, exporting
  `consolidateSeedLines(lines, { consolidate })`.
- It is called once, in `RfqService.seedBasketFromApproved`
  (`quote_requests/src/backend/services/rfq-service.ts`). The call comes after every existing
  refusal (validity, empty quote, unpriced line, archived/unavailable product) and immediately
  before `this.deps.carts.replaceItemsForCustomer(owner, …)`.

**Rationale.**
- Owner decision D6 places the merge at this site.
- `grep -rn "seedBasketFromApproved(" packages/modules` shows exactly two callers:
  `RfqService.convertToOrder` and `RfqAdminService.prepareCustomerBasket`. One site therefore
  covers both conversions (FR-010).
- Calling it after the refusals keeps FR-018 true by construction: a refused conversion never
  reaches the merge or the basket clear.
- A pure function is unit-testable without a server. This is where the cases that cannot be
  produced through the database are tested: `10.5` vs `10.5000` (the `numeric(14,4)` column
  normalises the text) and a sum above `LINE_QUANTITY_MAX`.

**Alternatives rejected.**
- *Merge in `carts.replaceItemsForCustomer`* (an option flag). Rejected by D6. The port's
  "one line per seed line, never merged" rule (`carts/src/backend/services/cart-read-port.ts`)
  is what reorder and admin order creation rely on (FR-022). It would also widen a published
  port (`specs/conventions/contract-surface.md`) for one caller.
- *Merge inside the two callers.* That duplicates the logic and the setting read, and the two
  copies could drift apart.
- *Merge the quote's lines (entities) instead of the seed lines.* The seed line already carries
  exactly the key parts (product, variant, price text, currency) and the quantity. Merging the
  entities would need a second projection and invites touching the quote (D5, FR-021).
- *Name it `merge…` in `quote_requests/src/backend/merge/`.* That directory is the organization
  merge participant (`organization-merge-participant.ts`); the name would mislead.

## R-2 — The setting is read for `owner.salesChannelId`, through the module's per-channel `settingFor`

**Decision.**
- New optional module option `resolveConsolidateLinesOnConversion: (salesChannelId: string) => Promise<boolean>`.
  It is declared beside `resolveDefaultValidityDays?` in `QuoteRequestsModuleOptions`
  (`quote_requests/src/backend/plugin.ts`), passed into `RfqServiceDeps`, and composed in
  `quote_requests/src/backend/index.ts` as
  `(channelId) => settingFor(QUOTE_REQUESTS_SETTING_CODES.CONSOLIDATE_LINES_ON_CONVERSION, z.boolean(), false, channelId)`.
- `seedBasketFromApproved` asks it with `owner.salesChannelId`. Absent, it reads as `false`.

**Rationale.**
- FR-003's governing clause is "the channel the basket is seeded on". In
  `seedBasketFromApproved` that is `owner.salesChannelId`:
  - for the customer, `rfq.salesChannelId ?? salesChannelId` (199 T037);
  - for the admin, `rfq.salesChannelId ?? fallbackChannelId`.
- `settingFor` is the helper the expiry sweep uses to read a named channel (issue #239).
  Settings resolve per-channel value → platform-wide value → default
  (`packages/contracts/src/settings.ts`).
- `settingFor` already degrades a `null` or non-UUID channel to the fallback with a once-per-process
  warning. The fallback here is `false`, today's behaviour, which is the fail-closed direction
  (Principle XII).
- Making the option optional matches `resolveDefaultValidityDays?`. The four hand-built
  `new RfqService({…})` in unit tests (`archived-product-lines.test.ts`,
  `rfq-customer-channel-name.test.ts`, `rfq-scope-language.test.ts`,
  `rfq-scope-visibility.test.ts`) compile and behave unchanged.

**Alternatives rejected.**
- *`setting()` (no channel).* It resolves `settingsChannelResolver()`, the module's settings
  channel, not the basket's. That contradicts FR-003 for any instance with two channels.
- *Inject the whole `settingsReadPort` into `RfqService`.* That exposes every setting to the
  service and moves the narrowed error handling (`SettingNotRegistered`,
  `SettingOutOfScopeForChannel`) out of the one place that owns it.
- *Read the channel the customer converts on (FR-003's gloss).* Since 199 T037 that is not the
  basket's channel for a cross-channel conversion. The quote's lines are priced in the quote
  channel's currency and the basket lives there. Listed for analyze (plan § *Risks* 1).

## R-3 — Price equality is `Number(a) === Number(b)`, carried as `Number(unitPrice)` in the key

**Decision.**
- The merge key is `${productId}\u0000${variantId ?? ''}\u0000${Number(unitPrice)}\u0000${currency}`.
- The merged line carries the **first** member's `unitPrice` text. No price is recomputed
  (FR-011).

**Rationale.**
- The prices downstream of the conversion are compared exactly this way: `judgeQuoteRequestSource`
  (`orders/src/backend/domain/quote-request-source.ts`) and `carryQuoteGrouping`'s `samePrice`
  (`orders/src/backend/domain/quote-line-groups.ts`). Any two lines the merge treats as one
  price, `orders` treats as one price too, so the merge can never produce a basket line that the
  provenance judge or the section carry reads differently.
- Agreed prices are `numeric(14,4)`: at most 10 integer digits and 4 decimals, 14 significant
  digits. Below IEEE-754 double's 15 exact decimal digits, `Number()` maps distinct stored values
  to distinct doubles and equal values (`10.5`, `10.5000`) to one. That is the "decimal value"
  comparison D2 asks for.

**Alternatives rejected.**
- *Compare the strings.* `10.5` and `10.5000` would not merge (US1-7).
- *A decimal library* (`decimal.js` and similar). It is a new runtime dependency (Principle IV)
  for a comparison that `Number` answers exactly at this precision.
- *Scaled `BigInt` (× 10⁴).* It is exact too, but it diverges in form from the `orders` matchers
  for no gain. A future change to one comparison would have to remember the other.

## R-4 — The setting's declaration and copy

**Decision.**
- Code `quote_requests.consolidate_lines_on_conversion`, exported as
  `QUOTE_REQUESTS_SETTING_CODES.CONSOLIDATE_LINES_ON_CONVERSION` (`quote_requests/src/manifest.ts`).
- Group `quote_requests`, `valueType: 'boolean'`, `defaultValue: false`.
- No `hidden`, `salesChannelCodes`, `readPermission` or `writePermission`.
- Manifest `name` is the FR-001 English name. The manifest `description` is a full English
  sentence set, the fallback shown to an English reader.
- `i18n/en.json` / `i18n/pl.json` gain `settingLabels.quote_requests.consolidate_lines_on_conversion.name`
  and `.description`. The English description is at most 120 characters
  (`specs/conventions/module-i18n.md`, enforced by `check:text-budget`). The FR-002 proposed copy
  fits: the English description is 103 characters. Final wording is the designer's, at checkpoint B.

**Rationale.**
- This matches the module's other settings (`DEFAULT_VALIDITY_DAYS`, `EXPIRY_DAYS`).
- The spec's assumption says no new permission.
- A per-channel value is still possible without `salesChannelCodes`: the generic screen sets a
  value for a subset of channels (`SettingsAdminPort.setValueForSubset`). `salesChannelCodes` would
  instead *restrict* which channels may hold a value, which nobody asked for.

**Alternatives rejected.**
- *A storefront-readable setting* (adding it to `/api/v1/storefront/settings/quote-requests`).
  The storefront does nothing with it; this is YAGNI.
- *An `enumOptions` string (`off` / `on` / future modes).* The spec defines a boolean (FR-001).
- *A dedicated module settings screen.* The generic Settings screen renders a boolean row. A
  `hidden` setting with its own UI is for settings managed in one bespoke place (PWA), which this
  is not.

## R-5 — Sum above `LINE_QUANTITY_MAX`: that key's lines are seeded unmerged

**Decision.** If the summed quantity of one key would exceed `LINE_QUANTITY_MAX`
(`packages/contracts/src/line-bounds.ts`, 1,000,000 pieces):
- every line of that key is emitted as its own seed line, at its own position;
- the other keys still merge;
- nothing is refused.

**Rationale.** This is the spec's stated default (*Assumptions*, "in keeping with D2's
'nothing is blocked'"). Seeding a line past the bound would create a basket line that `carts`
refuses to change and `orders` may refuse to place.

**Alternatives rejected.**
- *Refuse the conversion.* That contradicts D2 and FR-012.
- *Cap at the maximum and seed a remainder line.* That splits one quote line across two basket
  lines, and no owner decision covers it.
- *Clamp.* It loses pieces.

The owner may override this at analyze (plan § *Risks* 2).

## R-6 — A settings read that fails fails the conversion, before the basket is touched

**Decision.**
- The setting is read inside `seedBasketFromApproved`, after the refusals and before
  `replaceItemsForCustomer`.
- `settingFor`'s narrowed handler absorbs `SettingNotRegistered` (quietly) and
  `SettingOutOfScopeForChannel` (with a once-per-process warning), and both read as `false`.
- Every other error propagates unchanged and in full (the module's rule: "a bare `catch` around a
  port call turns fail-closed into fail-open", `index.ts` comment on `setting`). The request
  answers 500 and the basket is untouched.

**Rationale.**
- Because the read happens before the clear-then-seed, a failure leaves the buyer's existing
  basket as it was.
- Silently treating a broken settings store as "off" would seed un-merged lines for an instance
  whose ERP refuses them. That is the very failure this feature removes, made invisible.

**Alternatives rejected.**
- *Catch everything and read as off.* That is fail-open, the defect the module's settings comment
  records.
- *Read the setting before the refusals.* That costs a read on refused conversions, and it would
  let a settings outage mask a refusal the buyer should have seen.

Listed for analyze (plan § *Risks* 3).

## R-7 — Audit content: two new list-1 keys, one helper per action

**Decision.**
- `QUOTE_REQUEST_AUDIT_KEYS` (`quote_requests/src/backend/services/quote-request-audit-state.ts`)
  gains:
  - `quoteLineCount`: the number of quote lines converted (`items.length`);
  - `consolidateLines`: the setting value this conversion read.
- New `convertToOrderAuditState({ cartId, itemCount, quoteLineCount, consolidateLines })`.
- `prepareBasketAuditState` gains the same two inputs and still omits `customerAccountId`.
- `seedBasketFromApproved` returns `{ cartId, itemCount, quoteLineCount, consolidateLines }`.
- `itemCount` remains `seeded.items.length`, the number of **basket** lines.
- The admin reply `{ cartId, customerAccountId, itemCount }` is unchanged.

**Rationale.**
- Q-3 decides the content.
- `specs/conventions/audit-state.md` list 1 admits counts and booleans; neither key is a
  quantity, a price or free text.
- The sentinel test (`quote-request-audit-sentinels.test.ts`) holds every recorded state to the
  key list, so the new keys must be classified there on purpose.

**Alternatives rejected.**
- *Record the merged keys or quantities.* Quantities are list 2 (must not be recorded). The
  revision already holds the lines.
- *Change `itemCount` to quote lines.* That contradicts FR-030.
- *Name the flag `consolidated`.* It would read as "something was merged", but the flag records
  the setting (which can be on while nothing merges). `consolidateLines` mirrors the setting's
  verb. The names are listed for analyze.

## R-8 — `orders` and `carts` need tests, not code

**Decision.** No edit to `orders` or `carts` source. Each downstream FR is proven by a new test
against the unchanged code (tasks.md Phases 3–4).

**Rationale.** Each file below was read at the branch base for this decision, and each vouches
for a line by the **basket line's own** `agreedQuantity` or by product + variant + price, never
by matching a quote line's quantity. That is what makes a merged line indistinguishable from any
quote-seeded line.
- *Basket line* (`cart-read-port.ts` `replaceItemsForCustomer`): `agreedQuantity: line.quantity`
  and `agreedUnitPrice: line.unitPrice` for a sourced seed. A merged seed line gets the sum and
  the common price (FR-011). Lines are created a millisecond apart in seed order, so the basket
  reads back in the order the merge emits (FR-013).
- *Pricing and minimums*:
  - `carts/src/backend/services/cart-line-pricing.ts` returns no agreement when
    `agreed.quantity !== quantity`, where `agreed.quantity` is the item's `agreedQuantity`.
  - `cart-minimums.ts` exempts on `quoteSeededQuantity` = the item's `agreedQuantity`.
  - At placement, `orders/src/backend/domain/quote-source-exemption.ts`
    (`quoteSourceHonoursExemptions`) honours the exemption when `judgeQuoteRequestSource` accepts
    and validity has not lapsed. `OrderService` feeds it `quoteRequestReadPort.listItems`, and
    that judge never compares quantities (FR-016).
- *Provenance* (`judgeQuoteRequestSource`): it needs one basket line with a quote line's product,
  variant and `Number(price)`, and a merged line satisfies that (FR-015).
- *Commitment* (`quotesReliedOn`, `quote-commitment.ts`): it compares `quantity` with
  `quoteSeededQuantity` (= `agreedQuantity`) per line (FR-017).
- *Sections* (`carryQuoteGrouping`):
  - In pass 1 (product + variant + quantity + price), a merged line of sum S can only claim a
    quote line of its key with quantity S. Every quote line of its key was merged into it and
    is ≥ 1 (`z.number().int().positive()` on every quote line write), so each is < S. No claim
    is made.
  - An unmerged line of another price is claimed by its own exact match in pass 1, before the
    merged line reaches pass 2. That is US2-3.
  - In pass 2 (product + variant + price), the first unclaimed quote line of its key in display
    order is claimed: the first merged line (D4).
  - Unclaimed groups are dropped by `assemble` (FR-014).
- *Rounding* (`orders/src/backend/services/order-money.ts` `orderTotalsMoney`): each line's net
  is `lineAmountHalfUp(unitPrice, quantity)`, and the subtotal is the nets' sum (FR-019, Q-4).
- *Reorder* (`orders/src/backend/services/order-reorder-service.ts`): order lines map one-to-one
  onto `replaceItemsForCustomer` seed lines, so it keeps never merging (FR-022).

**Alternatives rejected.**
- *Teach `carryQuoteGrouping` about merged lines* (e.g. a `mergedFrom` list on the basket line).
  That needs a `cart_items` column, a `carts` → `orders` contract change and a migration, to
  re-derive what pass 2 already gives.
- *Edit the matchers defensively.* That is a change no test demands, in modules this feature
  does not own.

If a Phase 3/4 test is red, the builder stops and reports it (plan § *Risks* 7).

## R-9 — Off-state and Principle XVII

**Decision.** No new gate.
- The setting sits in `quote_requests`' own settings group, which is absent and not editable
  while the module is off.
- The conversion routes are already absent while off.
- `backend/test/integration/quote_requests/off-state.test.ts` gains the new setting in an
  `expectModuleAbsent(… settingWrite …)` case. It also gains one case proving the stored value
  survives an off/on flip and applies again (spec edge case *Module off*).

**Rationale.** `specs/conventions/module-activation.md` rule 6 requires an off-state test for
every new surface. The setting is the only new surface.

**Alternatives rejected.** *A separate off-state file.* `off-state.test.ts` already holds the
module's off-state cases, including the sibling default-validity setting
(`specs/192-quote-request-draft-share/` T033).

## R-10 — One build stream, no UI block

**Decision.** One builder, sequential phases. No admin or storefront code. The designer reviews
the setting's en/pl copy only.

**Rationale.**
- Every source change is in `quote_requests` and shares `manifest.ts`, `i18n/{en,pl}.json` and
  `rfq-service.ts`.
- The `orders` and `carts` work is test files that depend on the backend core.
- Two builders would wait on each other.

**Alternatives rejected.** *A parallel stream for downstream tests.* They need the setting and
the merge to exist first; they are only parallel within their phase (marked `[P]`).
