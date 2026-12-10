# Tasks: Quote conversion line consolidation

**Input**: `specs/205-quote-conversion-line-consolidation/`, which holds:
- `spec.md` (FR-001 – FR-041, US1–US4);
- `plan.md`;
- `research.md` (R-1 – R-10);
- `data-model.md`;
- `contracts/consolidation.md` (§1–§6);
- `quickstart.md`.

**Measured against**: the branch base `6b6ca49826` (every file the design cites was read there);
`origin/master` was `e1520f8937` at plan time with no change on the paths below. Before Phase 1, run:

`git fetch origin && git log 6b6ca49826..origin/master --oneline -- packages/modules/quote_requests packages/modules/carts/src/backend/services/cart-read-port.ts packages/modules/carts/src/backend/services/cart-line-pricing.ts packages/modules/carts/src/backend/services/cart-minimums.ts packages/modules/orders/src/backend/domain packages/modules/orders/src/backend/services/order-money.ts packages/modules/orders/src/backend/services/order-service.ts packages/modules/orders/src/backend/services/order-reorder-service.ts packages/contracts/src/settings.ts packages/contracts/src/line-bounds.ts`

Rebase if it prints anything.

**Tests are required** (Constitution III, NN). Every task that adds behaviour lists its
failing test first. Write the test, see it fail for the right reason, then implement.

**Shorthands.**
- `QR/` = `packages/modules/quote_requests/`.
- `MOD=@endora-commerce/mod-quote-requests`, `ORD=@endora-commerce/mod-orders`.
- `IT/` = `backend/test/integration/`.

**Test budget** (AGENTS.md § *Working agreement*, `specs/conventions/backend-test-suite.md`).
- Run only the files named in each **Verification** line.
- Run `pnpm run build:packages` after a package edit, before any `backend` run: backend tests
  resolve packages at `./dist`.
- **Forbidden**: `pnpm --filter backend run test`, `pnpm -r run …`.
- Co-located package tests run through the package's own vitest (`pnpm --filter $MOD exec vitest run <path>`).
- Backend tests run as `pnpm --filter backend exec vitest run <path>` against
  `pnpm run dev:infra:test`.
- Pull requests do not run the contract or integration suites (D-198). The builder runs the named
  files locally and reports which ran.

**Never edit** `IT/orders/place-order-quote-groups.test.ts` or
`IT/quote_requests/same-product-lines.test.ts`. US3 and SC-002 require them to pass **unmodified**.
Do not edit `packages/modules/carts/src/**` or `packages/modules/orders/src/**` source either
(research R-8). Only the test files named below may change there. If a Phase 4–5 test is red
against unchanged `orders` / `carts` code, **stop and report**; it is an analyze finding, not a
fix to make.

**Setting hygiene.** Every new integration file that switches the setting on resets it in
`afterEach`/`afterAll` (`h.settings.adminService.setValueForAllChannels(code, false, …)`, the
pattern of `IT/quote_requests/settings-channel.test.ts`). A value left on would turn the two
untouched regression files red in a shared run.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task).
- **[Story]**: US1 (consolidation), US2 (sections), US3 (off = unchanged), US4 (operator setting).

## Parallelism

**Single stream** (research R-10). Every source change is in `quote_requests` and they share
`QR/src/manifest.ts`, `QR/i18n/{en,pl}.json` and `QR/src/backend/services/rfq-service.ts`. The
`orders` / `carts` work is test files that need Phase 3. `[P]` marks only intra-phase
independence.

**Admin UI: none.** No block touches `admin/` or `storefront/`. The generic Settings screen
renders the boolean row from the manifest and the `settingLabels.*` keys. The designer reviews
only the setting's en/pl copy (T005, at checkpoint B).

---

## Phase 1 — Setup (≈ 0.5 h)

- [x] T001 Run the drift check above. Run `bash scripts/setup-worktree.sh` if `node_modules` is
  missing, then `pnpm run build:packages`. Confirm the two regression files are green on the
  untouched branch:
  `pnpm --filter backend exec vitest run test/integration/orders/place-order-quote-groups.test.ts test/integration/quote_requests/same-product-lines.test.ts`.
  Record the result; it is the baseline SC-002 is held to.

**Verification**: the two files above pass on the untouched branch.

**Baseline recorded** (2026-12-08, `2445282412`, drift check empty): 2 files, 13 tests passed.

---

## Phase 2 — Foundation: the setting, the pure merge, the audit states (≈ 3 h, unit only, no behaviour change)

- [x] T002 [P] [US1] **Test first**: new `QR/src/backend/services/conversion-consolidation.test.ts`
  for `consolidateSeedLines` (`contracts/consolidation.md` §2; data-model §3, I-1 – I-5). Cases:
  - off returns the same array reference;
  - `X×5@10 + X×3@10` → `X×8@10` (US1-1);
  - three-way `X×2, X×3, X×4` → `X×9` (US1-8);
  - prices differ → two lines (US1-6);
  - variants differ, and variant vs no variant → no merge;
  - currencies differ → no merge;
  - `'10.5'` vs `'10.5000'` → merge, first text kept (US1-7);
  - mixed outcome `[X×5@10, Y×2, X×3@10, X×8@9.5]` → `[X×8@10, Y×2, X×8@9.5]` in that order, the
    merged line at the first member's position (FR-013);
  - a key whose sum exceeds `LINE_QUANTITY_MAX` is emitted unmerged at its positions while
    another key still merges (research R-5);
  - Σ quantity per key preserved (I-3);
  - the input array is not mutated.
- [x] T003 [US1] Implement `QR/src/backend/services/conversion-consolidation.ts`:
  `ConversionSeedLine`, `consolidateSeedLines(lines, { consolidate })`. The key is
  product | variant ?? '' | `Number(unitPrice)` | currency (research R-3), and `LINE_QUANTITY_MAX`
  comes from `@endora-commerce/contracts`. Pure; no import outside contracts. The doc comment
  cites D2, D3, D6, Q-2 and why packaging unit is absent.
- [x] T004 [P] [US4] **Test first**: new `QR/src/backend/consolidation-setting.test.ts`. It
  reads the module's settings manifest and both bundles off disk and asserts:
  - the setting `quote_requests.consolidate_lines_on_conversion` is declared;
  - it is in group `quote_requests`, `valueType: 'boolean'`, `defaultValue: false`, not `hidden`,
    with no `readPermission` / `writePermission`;
  - `settingLabels.<code>.name` and `.description` exist in `QR/i18n/en.json` and `QR/i18n/pl.json`;
  - the en description is ≤ 120 characters (FR-001, FR-002).
- [x] T005 [US4] Declare it in `QR/src/manifest.ts`:
  - add `QUOTE_REQUESTS_SETTING_CODES.CONSOLIDATE_LINES_ON_CONVERSION`;
  - add the entry after `DEFAULT_VALIDITY_DAYS` with the FR-001 name and a full English
    description (what merges, the key, base pieces, the quote never changes, applies to later
    conversions);
  - update the header comment's key list.

  Add the two `settingLabels.*` keys to `QR/i18n/en.json` and `QR/i18n/pl.json` with the
  FR-002 proposed copy (the en description is 103 characters).
- [x] T006 [P] [US1] **Test first**: extend `QR/src/backend/services/quote-request-audit-sentinels.test.ts`:
  - `convertToOrderAuditState({ cartId, itemCount: 1, quoteLineCount: 2, consolidateLines: true })`
    records exactly those four keys;
  - `prepareBasketAuditState({ cartId, customerAccountId, itemCount: 1, quoteLineCount: 2, consolidateLines: true })`
    records the same four and no `customerAccountId`;
  - both states pass the `QUOTE_REQUEST_AUDIT_KEYS` sentinel.

  Update the existing `prepare_customer_basket` expectation (line ~274) to the widened state.
- [x] T007 [US1] In `QR/src/backend/services/quote-request-audit-state.ts`:
  - add `quoteLineCount` and `consolidateLines` to `QUOTE_REQUEST_AUDIT_KEYS` under the "basket"
    comment, classified as a count and a boolean (`specs/conventions/audit-state.md` list 1);
  - add `convertToOrderAuditState`;
  - widen `prepareBasketAuditState` (research R-7).

**Verification**: `pnpm run build:packages`; `pnpm --filter $MOD run typecheck`;
`pnpm --filter $MOD exec vitest run src/backend/services/conversion-consolidation.test.ts src/backend/consolidation-setting.test.ts src/backend/services/quote-request-audit-sentinels.test.ts`;
`pnpm --filter backend run check:text-budget`; `pnpm --filter backend run check:bundle-pairing`.

---

## Phase 3 — US1 + US3: conversion wiring, both callers, off-state (≈ 4 h) 🎯 MVP

**Goal**: with the setting on, both conversions seed one line per key. With it off, nothing changes.
**Independent test**: `IT/quote_requests/conversion-consolidation.test.ts`.

- [x] T008 [P] Test helper, new `backend/test/helpers/quote-consolidation.ts`:
  - `setConsolidation(h, value, channelCodes?)`, which writes for all channels or with
    `setValueForSubset`;
  - `acceptedMultiLineQuote(h, { groups?, items: [{ productId, quantity, agreedUnitPrice, groupKey?, packagingUnitId? }] })`,
    which follows `acceptedGroupedQuote` in `IT/orders/place-order-quote-groups.test.ts` (copy the
    flow; **do not import from or edit that file**) and `acceptedQuoteRequest` in
    `backend/test/helpers/quote-conversion.ts`;
  - `basketLines(h, customer)`, which reads the active basket's lines in order with `quantity`,
    `unitPrice`, `agreedQuantity` and `packagingUnit` (if any).
- [x] T009 [US1] **Test first**: new `IT/quote_requests/conversion-consolidation.test.ts`.
  `afterEach` resets the setting to `false`. Cases:
  - **on, customer convert**: `X×5@10 + X×3@10` → one line `X×8@10`, `agreedQuantity 8` (US1-1,
    FR-010, FR-011).
  - **on, admin `prepare-customer-basket`**: same basket. The reply's `itemCount` is `1` (US1-2,
    FR-030).
  - **on**: `X×5@10 + X×3@9.50` → two lines, nothing refused (US1-6, FR-012).
  - **on**: three-way `X×2, X×3, X×4` → `X×9` (US1-8).
  - **on**: `X×5` pieces + `X` as 2 boxes of 4 (a packaging unit of base quantity 4; quote
    quantity 8 pieces), both @10 → one line `X×13`, no packaging unit on the basket line (US1-9,
    Q-2). Packaging-unit fixture: `IT/quote_requests/packaging-units.test.ts`.
  - **on, basket order**: `[X@10 (A), Y (A), X@10 (B), Z (B)]` → basket `[X×sum, Y, Z]` (FR-013,
    US2-4).
  - **on, refusals unchanged** (FR-018): an unpriced line → `409 QUOTE_INCOMPLETE`; an archived
    product → `409 PRODUCT_NOT_FOUND`; a lapsed validity → `410 QUOTE_VALIDITY_ENDED`. In each
    case a basket that already held a line is unchanged.
  - **off (default)**: the same `X×5 + X×3` quote → two lines `X×5`, `X×3` for both the customer
    and the admin (US3-1, FR-020).
  - **audit** (FR-030): the `quote_request.convert_to_order` and
    `quote_request.prepare_customer_basket` entries carry
    `{ cartId, itemCount: 1, quoteLineCount: 2, consolidateLines: true }` when on and
    `{ …, itemCount: 2, quoteLineCount: 2, consolidateLines: false }` when off.
  - **switch after seeding** (US4-2, FR-023): seed with the setting off, switch it on, and read
    the basket. It still has two lines, and they check out as two order lines.
  - **re-conversion** (edge case): after the admin prepares the basket with the setting on, a
    second conversion with it off replaces the basket with two lines.
  - **the quote never consolidates** (FR-021, D5): after an on-conversion, `GET` the quote as
    customer and as admin. Both list two lines, and `quoteRequestReadPort.listItems` answers two.
- [x] T010 [US1] Wire it (plan § *Design* 1, 3; research R-1, R-2, R-6):
  - `QR/src/backend/plugin.ts`: add the optional `resolveConsolidateLinesOnConversion?: (salesChannelId: string) => Promise<boolean>`
    to `QuoteRequestsModuleOptions` beside `resolveDefaultValidityDays?`, and pass it into
    `new RfqService({…})` only when present.
  - `QR/src/backend/services/rfq-service.ts`:
    - `RfqServiceDeps` gains the same optional field, with a doc comment citing FR-003.
    - `seedBasketFromApproved`, after the archived-product check and before
      `replaceItemsForCustomer`, reads `consolidate` for `owner.salesChannelId` (absent → `false`),
      calls `consolidateSeedLines(lines, { consolidate })`, seeds the result, and returns
      `{ cartId, itemCount, quoteLineCount: items.length, consolidateLines: consolidate }`.
    - `convertToOrder` audits `convertToOrderAuditState(…)`.
    - Update the method's doc comment: the merge is the only place a conversion departs from one
      line per quote line, and `carts`' never-merge rule is untouched.
  - `QR/src/backend/services/rfq-admin-service.ts` `prepareCustomerBasket` audits the widened
    `prepareBasketAuditState`. Its reply stays `{ cartId, customerAccountId, itemCount }`.
  - `QR/src/backend/index.ts`: compose
    `resolveConsolidateLinesOnConversion: (channelId) => settingFor(QUOTE_REQUESTS_SETTING_CODES.CONSOLIDATE_LINES_ON_CONVERSION, z.boolean(), false, channelId)`.
    Use `settingFor`, **not** `setting()`.
- [x] T011 [P] [US1] **Test first**: new `IT/quote_requests/conversion-consolidation-channel.test.ts`
  (FR-003, Principle XII; harness of `IT/quote_requests/cross-channel-conversion.test.ts`).
  Cases:
  - the setting is on for channel A only (`setValueForSubset`) and off platform-wide. A quote on
    A merges; the same quote shape on channel B does not.
  - a quote raised on A and converted from B's storefront (199 T037) follows **A's** value, the
    basket's channel.
  - a legacy quote on no channel follows the channel converted on.
  - the admin prepare follows the quote's channel.

  Reset all values in `afterEach` (`resetValuesForSubset` plus the platform-wide `false`).
- [x] T012 [US3] **Test first, then pass**: in `IT/quote_requests/off-state.test.ts`, inside the
  existing `describe`:
  - add the new code as a second `settingWrite` probe, the default-validity case's pattern (line
    ~119); or add a sibling `it` if `expectModuleAbsent` takes one `settingWrite`;
  - add one `it`: set the setting `true`, switch `quote_requests` off (the conversion route is
    absent and the setting is not editable), switch it back on, check the stored value is still
    `true`, and check a conversion merges (spec edge case *Module off*,
    `specs/conventions/module-activation.md` rule 6).
- [x] T013 [US3] Regression run, no edits:
  - the two untouched files;
  - `IT/quote_requests/conversion.test.ts`, `admin-prepare-customer-basket.test.ts`,
    `cross-channel-conversion.test.ts`, `settings-channel.test.ts`, `archived-product.test.ts`;
  - the module's unit tests that construct `RfqService` by hand (`QR/src/backend/services/archived-product-lines.test.ts`,
    `rfq-customer-channel-name.test.ts`, `rfq-scope-language.test.ts`, `rfq-scope-visibility.test.ts`).

**Verification**: `pnpm run build:packages`; `pnpm --filter $MOD run typecheck && pnpm --filter $MOD run lint`;
`pnpm --filter backend run typecheck && pnpm --filter backend run lint` (new `backend/test/` files);
`pnpm --filter $MOD exec vitest run src/backend/services/conversion-consolidation.test.ts src/backend/services/quote-request-audit-sentinels.test.ts src/backend/services/archived-product-lines.test.ts src/backend/services/rfq-customer-channel-name.test.ts src/backend/services/rfq-scope-language.test.ts src/backend/services/rfq-scope-visibility.test.ts`;
`pnpm --filter backend exec vitest run test/integration/quote_requests/conversion-consolidation.test.ts test/integration/quote_requests/conversion-consolidation-channel.test.ts test/integration/quote_requests/off-state.test.ts test/integration/quote_requests/conversion.test.ts test/integration/quote_requests/admin-prepare-customer-basket.test.ts test/integration/quote_requests/cross-channel-conversion.test.ts test/integration/quote_requests/settings-channel.test.ts test/integration/quote_requests/archived-product.test.ts test/integration/quote_requests/same-product-lines.test.ts test/integration/orders/place-order-quote-groups.test.ts`.

**Phase 3 run recorded** (2026-12-08): the ten integration files above, 10 files, 91 tests passed; the seven module unit files, 46 tests passed.

### ✋ Checkpoint A — backend core review

`qa-engineer`, `code-reviewer` and `security-engineer` review in parallel, on a different model
than the builder. Their scope:
- the diff of Phases 2–3;
- that the setting is read with `settingFor(…, owner.salesChannelId)`;
- that the read happens after every refusal and before the basket clear;
- that the off path passes the original array;
- the audit keys' classification;
- that there are no `carts` / `orders` source edits.

---

## Phase 4 — US1 downstream: order, price, minimums, commitment, rounding (≈ 3 h, tests only)

**Goal**: prove FR-015 – FR-017 and FR-019 against unchanged `orders` / `carts` code (research R-8).
Every test here is expected **green on first run**. Red means stop and report.

- [x] T014 [P] [US1] In `packages/modules/orders/src/backend/domain/quote-request-source.test.ts`,
  add: a basket with one line `X×8@'10.0000'` against quote lines `X×5@'10'`, `X×3@'10'` is
  accepted (FR-015).
- [x] T015 [P] [US1] In `packages/modules/orders/src/backend/domain/quote-commitment.test.ts`,
  add (FR-017):
  - a merged line `quantity 8`, `quoteSeededQuantity 8` is relied on;
  - at `quantity 7` it is not;
  - a lapsed quote refuses with `'lapsed'` for the merged line exactly as for an unmerged one.
- [x] T016 [US1] New `IT/orders/place-order-consolidated-quote.test.ts`. The setting is on and
  reset in `afterAll`. Cases:
  - placed unchanged, the order has one line `X×8@10`, `source_quote_request_id` set, and the
    quote is `Completed` (US1-3, FR-015, SC-001);
  - after the basket line is changed to 7, the line is no longer priced at the agreement, with
    the same `priceSource` / unit price outcome as an unmerged quote line moved off its agreed
    quantity (US1-4, FR-016);
  - a lapsed validity after seeding refuses placement at the agreed price exactly as for an
    unmerged quote line (FR-017; the issue #167 fixture in `IT/orders/place-order-from-quote-request.test.ts`);
  - **rounding (Q-4, FR-019, FR-041)**: two quote lines `X×1@0.0050`. With the setting on, the
    order has one line `X×2` whose net is `0.01`, no adjustment line, no refusal. The same quote
    with the setting off gives two lines netting `0.02`. Assert on the order's line nets and
    subtotal, not the gross total.
- [x] T017 [P] [US1] New `IT/carts/quote-seeded-exemption-consolidated.test.ts` (FR-016
  minimums; fixtures of `IT/carts/quote-seeded-exemption.test.ts`):
  - product X has a catalogue minimum/step that 8 meets only through the quote's exemption;
  - `X×5 + X×3` merge to `X×8`;
  - the basket validation reports no minimum violation, and the order is placed (US1-5);
  - after the line is changed to 7, the minimum applies again.

**Verification**: `pnpm run build:packages`;
`pnpm --filter $ORD run typecheck && pnpm --filter $ORD run lint`; `pnpm --filter backend run typecheck && pnpm --filter backend run lint`;
`pnpm --filter $ORD exec vitest run src/backend/domain/quote-request-source.test.ts src/backend/domain/quote-commitment.test.ts`;
`pnpm --filter backend exec vitest run test/integration/orders/place-order-consolidated-quote.test.ts test/integration/carts/quote-seeded-exemption-consolidated.test.ts`.

---

## Phase 5 — US2: sections on an order with merged lines (≈ 2.5 h, tests only)

**Goal**: FR-013 and FR-014 (D4). **Independent test**: `IT/orders/place-order-consolidated-groups.test.ts`.

- [x] T018 [P] [US2] In `packages/modules/orders/src/backend/domain/quote-line-groups.test.ts`,
  add a `describe('205 — a merged basket line')` with pure `carryQuoteGrouping` cases:
  - quote `[floor 1: X×5@10, Y×2; floor 2: X×3@10]`, order `[X×8@10, Y×2]` → "floor 1" holds
    `X×8, Y×2` and "floor 2" is absent (US2-1);
  - with `Z×1` added in "floor 2", "floor 2" holds `Z×1` only (US2-2);
  - **coincidence**: quote `[A: X×5@10, B: X×3@10, C: X×8@9.5]`, order `[X×8@10, X×8@9.5]` →
    `X×8@10` in A, `X×8@9.5` in C, no B (US2-3, FR-014);
  - the same with the basket order reversed gives the same layout.
- [x] T019 [US2] New `IT/orders/place-order-consolidated-groups.test.ts`. The setting is on and
  reset in `afterAll`. It walks US2-1 – US2-4 end to end with `acceptedMultiLineQuote` (T008):
  convert, check the basket order, place, then read the order's groups and lines as customer and
  as admin. Do **not** import from or edit `IT/orders/place-order-quote-groups.test.ts`.

**Verification**: `pnpm run build:packages`;
`pnpm --filter $ORD run typecheck && pnpm --filter $ORD run lint`; `pnpm --filter backend run typecheck && pnpm --filter backend run lint`;
`pnpm --filter $ORD exec vitest run src/backend/domain/quote-line-groups.test.ts`;
`pnpm --filter backend exec vitest run test/integration/orders/place-order-consolidated-groups.test.ts test/integration/orders/place-order-quote-groups.test.ts`.

---

## Phase 6 — US3: what must never merge (≈ 1.5 h, tests only)

- [x] T020 [US3] New `IT/orders/seed-never-merges-with-consolidation.test.ts` (FR-022). The
  setting is **on** for all channels and reset in `afterAll`. Cases:
  - a **reorder** of a placed order holding product X on two lines at one price
    (`POST /api/v1/orders/:id/reorder`, `orders/src/backend/routes.ts`; fixtures of
    `backend/test/contract/orders/reorder.test.ts`) seeds two basket lines.
    `OrderReorderService` maps order lines one-to-one onto `replaceItemsForCustomer`, so this
    holds today; the test pins it with the setting on;
  - an **admin order creation** (`POST /api/v1/admin/orders`, fixtures of
    `IT/orders/admin-create-origin.test.ts`) with X twice at one price places two order lines.
- [x] T021 [US3] Regression, no edits:
  `IT/carts/seed-bookkeeping.test.ts` (never-merge seed order), the two untouched files, and
  `IT/orders/place-order-from-quote-request.test.ts`.

**Verification**: `pnpm --filter backend run typecheck && pnpm --filter backend run lint`;
`pnpm --filter backend exec vitest run test/integration/orders/seed-never-merges-with-consolidation.test.ts test/integration/carts/seed-bookkeeping.test.ts test/integration/orders/place-order-from-quote-request.test.ts test/integration/orders/place-order-quote-groups.test.ts test/integration/quote_requests/same-product-lines.test.ts`.

**Phases 4–6 run recorded** (2026-12-08): every test was green on its first run against unchanged `orders` / `carts` code (one T016 assertion was corrected to ignore the response's `requestId`). Integration: 8 files, 44 tests passed (the four new files, `seed-bookkeeping`, `place-order-from-quote-request` and the two untouched files). `orders` domain units: 3 files, 67 tests passed.

### ✋ Checkpoint B — downstream and regression review

`qa-engineer`, `code-reviewer` and `security-engineer` review Phases 4–6 in parallel. Their
scope:
- every FR in the map below has a passing test;
- the two untouched files show no diff (`git diff --stat origin/master -- <both>` is empty);
- no `orders` / `carts` source diff.

`designer` reviews the en/pl setting copy (T005) against the module's terminology ("oferta",
"pozycja") and `check:text-budget`.

---

## Phase 7 — US4 docs, generated artefacts, release intent (≈ 2 h)

- [x] T022 [P] [US4] `QR/docs/quote_requests.md` (FR-040, FR-002):
  - a row for `quote_requests.consolidate_lines_on_conversion` in the `## Settings` table
    (boolean, `false`);
  - under `## Conversion to order`, a section `### Consolidating lines of one product {#consolidating-lines}`
    that states:
    - the merge key (product, variant, agreed unit price compared as a value, currency;
      packaging unit is not part of it);
    - that quantities are summed in base pieces and lines in different packaging units merge;
    - that lines differing in price, variant or currency stay separate and nothing is refused;
    - the basket order (the first line's position);
    - the section rule (the first merged line's section; an emptied section does not appear);
    - that the quote, its revisions and its PDF never change;
    - that it is per sales channel, read for the basket's channel;
    - that it applies to conversions after the switch;
    - the rounding sentence of FR-002 (once, half-up, for the quantity ordered);
    - that reorder and admin order creation never merge;
    - the audit keys `quoteLineCount` and `consolidateLines`;
    - (checkpoint A) that after consolidation the agreed price holds at the summed quantity only:
      the buyer cannot take part of a merged line at the agreed price, and two lines at the same
      unit price are treated as one commitment;
    - (checkpoint A) that a legacy quote with no stored channel follows the setting of the channel
      it is converted on.
  - In `## Line groups`, the sentence "the order placed from it keeps the groups" gains a pointer
    to the new section.
- [x] T023 [US4] Polish mirror
  `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/quote_requests.md`, including the two
  checkpoint A items of T022 (summed-quantity commitment; legacy quote's channel). The new heading
  keeps the English id (`{#consolidating-lines}`). Then run
  `pnpm --filter backend run docs:translations:pin packages/modules/quote_requests/docs/quote_requests.md`,
  which updates `docs/translation-cache/pl/packages--modules--quote_requests--docs--quote_requests.md.json`
  (`docs/docs/contributing/documentation-i18n.md`).
- [x] T024 [US4] Run `pnpm --filter backend run composer:generate`. It regenerates
  `docs/docs/module-reference/quote-requests.md` (settings row). Update the Polish
  materialisation
  `docs/i18n/pl/docusaurus-plugin-content-docs/current/module-reference/quote-requests.md` and
  re-pin `generated:module-reference/quote-requests`. Run `pnpm --filter backend run manifests:generate`,
  plus `pnpm install --lockfile-only` if it changed anything. Commit every generated artefact.
- [x] T025 [P] `.changeset/205-quote-requests-line-consolidation.md`: `minor` for
  `@endora-commerce/mod-quote-requests`. Written for the consumer: the new setting, default off,
  what it does at conversion, the two audit keys, and that `itemCount` is unchanged
  (`specs/conventions/release-intent.md`; disclosure per `specs/conventions/commercial-data.md`).
  There is no upgrade-notes page: the release pull request owns those.
- [x] T026 Final static checks. Fix any finding in this change's own files only.
- [x] T027 Walk `quickstart.md` § *Manual walk* 1–7 on a local stack, and record the result in the
  merge request description together with the list of test files run.
  - Scripted part (2026-12-08, against the integration stack, not `pnpm run dev`): steps 2–5 and 7
    are exercised end to end by `conversion-consolidation.test.ts` (off → two lines, on → one
    X × 8, audit `itemCount`/`quoteLineCount`/`consolidateLines`) and
    `place-order-consolidated-groups.test.ts` (order X × 8 under the first section, the emptied
    section absent) and `place-order-consolidated-quote.test.ts` (order X × 8, quote `Completed`); step 6's quote views at the API (buyer, operator and the
    read port still see two lines, FR-021) by `conversion-consolidation.test.ts`; the PDF is not
    asserted by a test. All green.
  - Still for a human on `pnpm run dev`: step 1 (the Settings row visible and off, en and pl
    labels on language switch), step 6 by eye (admin and customer screens, and the PDF still printing two lines), the admin
    *Prepare customer basket* merged-lines message, and recording the walk in the merge request.

**Verification**: `pnpm --filter backend run check:docs-translations`;
`pnpm --filter backend run check:module-docs`; `pnpm --filter backend run check:text-budget`;
`pnpm --filter backend run overlay:check`; `pnpm run check:naming && pnpm run check:language`;
`pnpm --filter $MOD run typecheck && pnpm --filter $MOD run lint`; `pnpm changeset:status`;
`git status --porcelain` empty after the generators.

---

## FR → test map

| FR | Test file(s) |
| --- | --- |
| FR-001, FR-002 (setting, copy) | `QR/src/backend/consolidation-setting.test.ts` (T004); `check:text-budget` (T026) |
| FR-002, FR-040 (docs) | T022–T024; `check:docs-translations`, `check:module-docs` |
| FR-003 (per channel) | `IT/quote_requests/conversion-consolidation-channel.test.ts` (T011) |
| FR-010, FR-011 | `conversion-consolidation.test.ts` (unit, T002); `IT/quote_requests/conversion-consolidation.test.ts` (T009) |
| FR-012 | T002, T009 |
| FR-013 | T002, T009, `IT/orders/place-order-consolidated-groups.test.ts` (T019) |
| FR-014 | `orders/…/quote-line-groups.test.ts` (T018), T019 |
| FR-015 | `orders/…/quote-request-source.test.ts` (T014), `IT/orders/place-order-consolidated-quote.test.ts` (T016) |
| FR-016 | T016 (price), `IT/carts/quote-seeded-exemption-consolidated.test.ts` (T017) |
| FR-017 | `orders/…/quote-commitment.test.ts` (T015), T016 |
| FR-018 | T009 (refusals, basket untouched) |
| FR-019 / SC-003 | T016 (rounding) |
| FR-020 / SC-002 | T009 (off), T012, T013, T021: the two untouched files |
| FR-021 | T009 (quote reads), `IT/quote_requests/same-product-lines.test.ts` (untouched) |
| FR-022 | `IT/orders/seed-never-merges-with-consolidation.test.ts` (T020), `IT/carts/seed-bookkeeping.test.ts` |
| FR-023 | T009 (switch after seeding) |
| FR-030 | `quote-request-audit-sentinels.test.ts` (T006), T009 (entries and admin reply) |
| FR-041 | the union above |
| Principle XVII | `IT/quote_requests/off-state.test.ts` (T012) |

## Dependencies

- Phase 1 → 2 → 3 → checkpoint A → 4 → 5 → 6 → checkpoint B → 7.
- T003 needs T002; T005 needs T004; T007 needs T006. T010 needs T003, T005, T007 and T009
  (red).
- T011 and T012 need T010.
- Phases 4–6 need Phase 3: the merge must exist to produce the merged basket.
- Within Phase 4, T014, T015 and T017 are `[P]`. Within Phase 5, T018 is `[P]` with T019's
  setup.


## Implementation strategy

- **MVP = Phases 1–3.** The setting and the merge work for both conversions, the off-state is
  proven, and the existing suites are green. That alone makes the ERP case work.
- Phases 4–6 add the proof the spec requires (FR-041) without touching code.
- Phase 7 makes it findable and releasable.
- Do not release Phase 3 without Phase 7: an operator could not learn what the setting does
  (FR-040).
