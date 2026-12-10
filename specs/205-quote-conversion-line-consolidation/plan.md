# Implementation Plan: Quote conversion line consolidation

**Branch**: `feat/205-quote-conversion-line-consolidation` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/205-quote-conversion-line-consolidation/spec.md` (clarification exhausted; owner
decisions D1–D6 and answers Q-1 – Q-4 of 2026-12-08).
**Measured against**: the branch base `6b6ca49826` (the spec's measurement); every file cited
was read there. `origin/master` was `e1520f8937` at plan time, and
`git log 90ef266868..origin/master -- packages/modules/quote_requests packages/modules/carts/src/backend/services/cart-read-port.ts packages/modules/orders/src/backend/domain packages/contracts/src/settings.ts`
printed nothing. tasks.md's header carries the wider drift check to re-run before Phase 1.

## Summary

One opt-in boolean setting of `quote_requests`, `quote_requests.consolidate_lines_on_conversion`
(default `false`), and one pure function in the same module,
`consolidateSeedLines` (`packages/modules/quote_requests/src/backend/services/conversion-consolidation.ts`).
`RfqService.seedBasketFromApproved` — the one seeding step behind both the customer's
`convertToOrder` and the administrator's `prepareCustomerBasket` — reads the setting for the
basket's channel (`owner.salesChannelId`) after every existing refusal, folds the seed lines
by the merge key product + variant + agreed unit price (numeric) + currency, and hands the
result to the unchanged `carts.replaceItemsForCustomer`. That port already writes
`agreedQuantity` = the seeded quantity, so a merged line carries the sum as its agreed quantity
without a change in `carts`. `orders` needs no change either: the provenance judge, the
section carry and the commitment check already match on product, variant and price, and the
spec's *Context* shows the carry's second pass gives D4's section rule. They get tests, not
code. Both conversion audits gain `quoteLineCount` and `consolidateLines` (Q-3). No migration,
no contract change, no admin UI change, no new dependency.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.22.2 (repo baseline)
**Primary Dependencies**: existing only. These are Zod, MikroORM, the platform settings read
port (`settingsReadPort.get`, through `quote_requests`' own `settingFor` helper in
`packages/modules/quote_requests/src/backend/index.ts`) and `LINE_QUANTITY_MAX` from
`@endora-commerce/contracts`. **No new dependency.**
**Storage**: none new. The setting row is registered by the settings manifest reconciler at
boot from `quote_requests`' `defineModuleSettingsManifest`, as every setting is. No migration.
**Testing**: Vitest.
- Module co-located unit tests: `packages/modules/quote_requests/src/**/*.test.ts` and
  `packages/modules/orders/src/backend/domain/*.test.ts`, run through each package's own vitest.
- Backend integration tests: `backend/test/integration/{quote_requests,orders,carts}/`, run as
  `pnpm --filter backend exec vitest run <path>` against `pnpm run dev:infra:test`.
- Not allowed: the whole backend suite and `pnpm -r run`.

**Target Platform**: backend API. Admin is covered by the generic Settings screen, with no new
admin code. The storefront is unchanged.
**Project Type**: modular monorepo. One owning module (`quote_requests`); `orders` and `carts`
get new tests only.
**Performance Goals**: one extra settings read per conversion (read-through Redis + per-process LRU,
`packages/platform/src/kernel/settings/settings.service.ts`),
and one O(n) pass over the quote's lines. Negligible.
**Constraints**:
- FR-020: off-state behaviour is byte-identical.
- The two named regression files pass without modification (SC-002).
- FR-018: every refusal is decided before the merge and before the basket is cleared.
**Scale/Scope**: a quote has tens to hundreds of lines. One setting, one function, two audit
states, docs (en + pl), one changeset.

## Constitution Check

*Gate before Phase 0, re-checked after Phase 1 (verdict at the end of this section).*

| Principle | Verdict | How |
| --- | --- | --- |
| I. Modular architecture (NN) | Pass | The merge lives in `quote_requests` (D6). It calls `carts` only through the published `CartWritePort.replaceItemsForCustomer` (unchanged) and reads settings through the composed `settingsReadPort`. `orders` is untouched. Nothing imports another module's internals. |
| II. API-first | Pass | No HTTP shape changes. `itemCount` in the admin `prepare-customer-basket` reply keeps its meaning (FR-030). The setting is served by the existing generic settings API. Documented in `contracts/consolidation.md`. |
| III. TDD (NN) | Pass | Every block in `tasks.md` starts with failing tests. Every FR maps to a named test file (tasks.md § *FR → test map*). Downstream behaviour that should already hold is proven by new tests. If such a test is red, that is a finding for analyze, not a silent fix. |
| IV. YAGNI / dependencies | Pass | No dependency. No abstraction beyond one pure function. Price equality uses the `Number()` comparison the `orders` matchers already use (research R-3), not a decimal library. |
| V. TypeScript / VI. Naming (NN) | Pass | Setting code `quote_requests.consolidate_lines_on_conversion` follows `settingCodeRe` and the module's snake_case codes. Identifiers are camelCase; `check:naming` is in the final block. |
| VII. SEO / storefront | N/A | No storefront change. |
| VIII. English (NN) | Pass | Code, docs and commits are in English. Polish appears only in `i18n/pl.json` and the Polish doc materialisations. |
| IX. UI reuse | Pass | No new UI. The generic Settings screen renders a boolean row from the manifest and `settingLabels.*`. |
| X. Queue consumers | N/A | No background work. |
| XI. Multi-tenant isolation (NN) | Pass | No new read or write paths. The merge runs inside `seedBasketFromApproved` on lines already read under the quote's visibility checks (`findVisibleForCustomer` / `findVisibleForAdmin`). The audit states carry counts and a boolean only (`specs/conventions/audit-state.md` list 1). |
| XII. Sales-channel scoping (NN) | Pass | The setting is read for the basket's resolved channel, `owner.salesChannelId`: the quote's channel, or for a legacy quote the channel converted on (FR-003, research R-2). A non-UUID or unresolved channel falls back to `false` (off) through `settingFor`'s existing degrade, so it fails closed to today's behaviour. A cross-channel test is in tasks.md (T011). |
| XIII. Command Bus auditing (NN) | Pass, with a note | No new sensitive write. The two conversions already audit through `#audit` (`recordAuditFromContext`). They are hand-audited sites that predate this feature, are not in scope to migrate, and are not made worse. This feature only adds two list-1 keys to their state. |
| XIV. Extensibility | N/A | No new field on an entity. |
| XV. Untouched core / overlay | Pass | Core change by the owning module. An overlay can switch the setting per instance. |
| XVI. Command palette | N/A | No new admin surface. The Settings screen is already reachable. |
| XVII. Operator-toggleable modules (NN) | Pass | The setting belongs to `quote_requests`' own settings group, so it disappears and is not editable while the module is off, like the module's other settings. The conversion routes are already absent while off. The off-state test gains the new setting's write and its value surviving the flip (T012). |

**Gate verdict (pre-research)**: pass, no violations. **Post-design re-check**: pass. Phase 1
added no module, port, route, entity or dependency. Complexity Tracking is empty.

## Project Structure

### Documentation (this feature)

```text
specs/205-quote-conversion-line-consolidation/
├── spec.md              # product-owner; clarified
├── plan.md              # this file
├── research.md          # R-1 … R-10 (decisions, alternatives rejected)
├── data-model.md        # no persistence change; the setting, the merge key, the merged seed line, audit states
├── contracts/
│   └── consolidation.md # the setting, the pure function's contract, audit states, unchanged HTTP shapes
├── quickstart.md        # the targeted runs and a manual walk
├── checklists/          # product-owner
└── tasks.md             # speckit.tasks
```

### Source Code (repository root)

```text
packages/modules/quote_requests/
├── src/manifest.ts                                   # + setting entry, + QUOTE_REQUESTS_SETTING_CODES.CONSOLIDATE_LINES_ON_CONVERSION
├── src/backend/index.ts                              # + resolveConsolidateLinesOnConversion composed with settingFor(…, channelId)
├── src/backend/plugin.ts                             # + optional option, threaded into RfqService
├── src/backend/services/conversion-consolidation.ts  # NEW pure consolidateSeedLines
├── src/backend/services/conversion-consolidation.test.ts   # NEW unit
├── src/backend/consolidation-setting.test.ts         # NEW unit: manifest entry + both bundles' labels
├── src/backend/services/rfq-service.ts               # seedBasketFromApproved reads the setting, merges, returns counts; convertToOrder audit
├── src/backend/services/rfq-admin-service.ts         # prepareCustomerBasket audit (reply unchanged)
├── src/backend/services/quote-request-audit-state.ts # + 2 keys, + convertToOrderAuditState, prepareBasketAuditState widened
├── src/backend/services/quote-request-audit-sentinels.test.ts # + cases
├── i18n/en.json, i18n/pl.json                        # + settingLabels.<code>.name / .description
└── docs/quote_requests.md                            # Settings row + "Consolidating lines of one product" section

packages/modules/orders/src/backend/domain/
├── quote-line-groups.test.ts      # + merged-line cases (tests only)
├── quote-request-source.test.ts   # + merged-line case (tests only)
└── quote-commitment.test.ts       # + merged-line case (tests only)

backend/test/integration/
├── quote_requests/conversion-consolidation.test.ts          # NEW: US1, US3-1, US4-2, FR-018, FR-021, FR-030
├── quote_requests/conversion-consolidation-channel.test.ts  # NEW: FR-003 per channel and cross-channel
├── quote_requests/off-state.test.ts                         # + the setting while off / restored (XVII)
├── orders/place-order-consolidated-quote.test.ts            # NEW: FR-015, FR-016 price, FR-017, FR-019
├── orders/place-order-consolidated-groups.test.ts           # NEW: US2 1–4 (FR-013, FR-014)
├── orders/seed-never-merges-with-consolidation.test.ts      # NEW: FR-022 (reorder, admin order creation)
└── carts/quote-seeded-exemption-consolidated.test.ts        # NEW: FR-016 minimums

docs/ (generated and translated)
├── docs/module-reference/quote-requests.md                   # composer:generate (settings table row)
├── i18n/pl/docusaurus-plugin-content-docs/current/module-reference/quote-requests.md
├── i18n/pl/docusaurus-plugin-content-docs/current/modules/quote_requests.md
└── translation-cache/pl/{generated:module-reference--quote-requests.json, packages--modules--quote_requests--docs--quote_requests.md.json}

.changeset/205-quote-requests-line-consolidation.md         # minor, @endora-commerce/mod-quote-requests
```

**Structure Decision**: extend `quote_requests` at its existing seam (D6). No new module, port or
package. `carts` and `orders` are not edited; files under them change only to add tests.
**Untouched on purpose**:
- `backend/test/integration/orders/place-order-quote-groups.test.ts` and
  `backend/test/integration/quote_requests/same-product-lines.test.ts`. US3 and SC-002 require
  them to pass unmodified; new cases go into new files.
- `packages/modules/carts/src/backend/services/cart-read-port.ts`. Its "never merged" rule
  stays, and reorder relies on it.

## Design

**1. Where the merge sits** (research R-1). In `seedBasketFromApproved`, after the validity check,
the empty check, the per-line unpriced check (which builds `lines`) and the archived-product
check. Before `this.deps.carts.replaceItemsForCustomer`:

```ts
const consolidate = (await this.deps.resolveConsolidateLinesOnConversion?.(owner.salesChannelId)) ?? false;
const seedLines = consolidateSeedLines(lines, { consolidate });
// … replaceItemsForCustomer(owner, seedLines, { sourceQuoteRequestId: rfq.id })
return { cartId, itemCount: seeded.items.length, quoteLineCount: items.length, consolidateLines: consolidate };
```

A failed settings read throws before the basket is cleared (research R-6).

**2. The pure function** (`contracts/consolidation.md` §2). Input and output are the seed-line
shape the call site already builds (`{ productId, variantId?, quantity, unitPrice, currency }`).
- With `consolidate: false` it returns the input array itself, so the off state is identical by
  construction (FR-020).
- With `consolidate: true` it groups lines by
  `productId | variantId ?? '' | Number(unitPrice) | currency`. Each group goes out at the
  position of its first member, with `quantity` = sum and `unitPrice` = the first member's text.
- If a group's sum would exceed `LINE_QUANTITY_MAX`, that group's lines are emitted unmerged at
  their own positions (spec *Assumptions*; research R-5).

**3. The setting** (research R-2, R-4).
- Declared in `quote_requests`' settings manifest: group `quote_requests`, `valueType: 'boolean'`,
  `defaultValue: false`, not `hidden`, no extra read or write permission.
- Its English name and full manifest description are in the manifest. `settingLabels.<code>.name`
  and `.description` (en ≤ 120 characters, pl) are in the module's bundles.
- It is read through a new optional module option, `resolveConsolidateLinesOnConversion(salesChannelId)`,
  composed in `index.ts` as `settingFor(code, z.boolean(), false, salesChannelId)`. This is the
  per-channel helper the expiry sweep uses. It is not `setting()`, which reads the module's
  settings channel and would break FR-003.
- Absent option means off, so the hand-built `new RfqService({…})` in unit tests keeps compiling
  and behaving as today.

**4. Audit** (research R-7). `QUOTE_REQUEST_AUDIT_KEYS` gains `quoteLineCount` (a count) and
`consolidateLines` (a boolean). Both are list-1 shapes. `convertToOrder` records
`convertToOrderAuditState(…)`, a new helper beside `prepareBasketAuditState`, which gains the
same two keys. `itemCount` stays the number of basket lines. The admin reply and the admin success
message are unchanged (FR-030).

**5. Downstream** (research R-8). There are no code changes in `orders` or `carts`. Each FR they
carry (FR-014 – FR-017, FR-019) is proven by a new test against the unchanged code:
- `judgeQuoteRequestSource` matches on product, variant and `Number(price)`, so a merged line
  vouches.
- `carryQuoteGrouping` cannot claim a merged-away quote line in pass 1, because quote quantities
  are positive integers and every part is strictly less than the sum. Pass 2 then takes the first
  unclaimed same-key line in display order.
- `quotesReliedOn` reads `quoteSeededQuantity` = `agreedQuantity` = the sum.
- `order-money.ts` rounds each line once.

## Risks and items for analyze

Listed for `product-owner` analyze. None is decided here beyond the stated default.

1. **FR-003's gloss is stale against 199.** FR-003's main clause says "the channel the basket is
   seeded on". Its gloss says "the channel the customer converts on", but since
   `specs/199-quote-request-parties/` T037 the customer's conversion seeds the **quote's**
   channel (`rfq.salesChannelId ?? salesChannelId`, `rfq-service.ts` `convertToOrder`). The
   design follows the main clause (`owner.salesChannelId`). The two differ only for a
   cross-channel conversion. Should the spec's gloss be corrected?
2. **Quantity-cap default.** A key whose summed pieces exceed `LINE_QUANTITY_MAX` (1,000,000)
   is seeded unmerged, without refusing. This is the spec's own default, which the owner may
   override.
3. **Settings read failure fails the conversion.** `settingFor` absorbs `SettingNotRegistered`
   (quiet) and `SettingOutOfScopeForChannel` (warned), both read as off. Anything else (a driver
   error) propagates and the conversion answers 500 with the basket untouched. Should it instead
   degrade to off? The architect's choice is fail-closed, the module's documented rule (research R-6).
4. **Audit key names** `quoteLineCount` / `consolidateLines`. Q-3 fixed the content but not the
   names.
5. **Admin success copy.** `rfq.detail.convert.success` keeps saying "{count} line(s)" with the
   basket count (FR-030). With merging on, it can be smaller than the number of quote lines the
   operator sees. This was decided by Q-3, but the designer may want to review the copy.
6. **"Public" setting.** The orchestrator's brief called the setting "public". The settings
   manifest has no such flag. Here it means visible on the generic Settings screen (not `hidden`)
   and gated by the ordinary `settings:read` / `settings:write`. It is **not** added to the
   storefront settings route `/api/v1/storefront/settings/quote-requests`, because the
   storefront has no use for it (YAGNI).
7. **Downstream tests that turn out red.** If a Block C/D test fails against unchanged `orders`
   or `carts` code, that contradicts the spec's *Context*. The builder stops and reports it for an
   owner or architect decision rather than editing those modules.

## Complexity Tracking

None. No constitution violation, no new dependency, module, port, table or migration.

## Handoff

- **Next step**: `product-owner` runs `speckit.analyze` on `spec.md` + `plan.md` + `tasks.md`.
  Implementation waits until analyze is clean.
- **Builder**: `endora-commerce-dev`, one stream (research R-10).
- **Reviewers**: one checkpoint after the backend core (Phase 2), one after the downstream and
  regression proof (Phase 4). There is no UI block. The designer reviews only the setting copy
  (en/pl) at checkpoint B.
