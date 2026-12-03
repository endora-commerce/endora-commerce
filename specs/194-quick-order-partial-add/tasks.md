# Tasks: Quick order adds the lines it can and reports the rest

**Input**: `specs/194-quick-order-partial-add/` (spec, plan, research, data-model, contracts).
**Written to**: the owner's answers to OQ-1 to OQ-4 (2026-12-02), which are the recommended
answers (A) of each. `plan.md` §*If the owner answers differently* does not apply.
**Tests**: required (Constitution III). Every implementation task is preceded by a task that writes
a test that must **fail for the right reason** before the implementation starts. Run the failing
test and record its failure message in the commit or the pull request description.
**Pull requests do not run the contract or integration suites** (D-198). Each phase's
*Verification* line names the files to run by hand against `pnpm run dev:infra:test`. Report which
ones ran.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: US1 to US4 from `spec.md`

---

## Phase 0: Preparation

- [x] T001 Run `pnpm run build:packages` in the worktree. Then run the drift command from
  `plan.md`'s header. If anything newer than `3225518d4` touches the listed paths, read it before
  you continue.
- [x] T002 Re-read `research.md` R-2 and R-9 and `contracts/quick-order-build-api.md` §3. Confirm
  that OQ-1 to OQ-4 are answered. If one is still open, build to its recommended answer and say so
  in the pull request.
- [x] T003 [P] Confirm the admin's existing translations for `CART_PRODUCT_QUOTE_ONLY`,
  `CART_PRODUCT_UNPRICED`, `CART_LINE_CAP_EXCEEDED` and `LINE_QUANTITY_EXCEEDED` (`errors.<CODE>`
  in `packages/modules/carts/i18n/*.json` and `packages/modules/_i18n/i18n/*.json`). Decide
  whether the on-behalf page can reach them through its translator or needs its own keys (T032).
- [x] T004 [P] Run `git grep -n "quick-order/build" -- backend/test storefront/test admin/test` and
  list every assertion that expects a basket build to answer `404` or a write-step `422`. Known so
  far: `backend/test/contract/quick_order/build.test.ts:303-325` (old US4 #16),
  `backend/test/contract/catalog/scoped-availability-all-consumers.test.ts:368-382` (row 13),
  `backend/test/integration/carts/scoped-availability.test.ts:125-149`, and
  `quick-order-build-service.test.ts:153-…` ("lets a resolution failure propagate"). Also check
  `backend/test/fixtures/organization-roles/pre-upgrade-outcomes.ts:558-561`. Add any other
  finding to T013.
  **Done (2026-12-02).** One more finding: `backend/test/contract/quick_order/cart-language.contract.test.ts`
  (issue #1293) pinned a cart build `404` in two cases; they are rewritten in T011. Every other
  hit is a `quote_request` build, a permission refusal, an `onBehalfOf` tenancy guard
  (`customer-scoped-allowed-set-predicate.test.ts`, refused before any line) or a `200`, and
  `pre-upgrade-outcomes.ts` records `200` for the cart build. T003: `carts`' bundle has
  `errors.CART_PRODUCT_QUOTE_ONLY`, `…UNPRICED` and `…LINE_CAP_EXCEEDED`, and `_i18n`'s `core`
  bundle has `errors.LINE_QUANTITY_EXCEEDED`; the on-behalf page's translator is scoped to
  `quick_order`, so T032 adds the module's own keys.

---

## Phase 1: Contracts (Constitution II, shape first)

**Goal**: the response and preview shapes exist and are tested. The service returns `index` in the
same push, so nothing goes red.

- [x] T005 [US1] **Test first.** Create `packages/contracts/src/quick-order.test.ts`. It must:
  - parse one example of each `quickOrderBuildReportLineSchema` variant;
  - **reject** a `product_not_found` entry that carries `productName` (`.strict()`, FR-003);
  - reject `refused` without `code`, and reject a negative `index`;
  - check that `quickOrderBuildResponseSchema` accepts `addedCount` and a mixed `rejected`;
  - check that `quickOrderPreviewSchema` parses a **0.113-era preview** whose `notAdded` has no
    `reason` and reads it as `below_minimum` (FR-019);
  - check that `quickOrderPreviewSchema` parses `notAdded: { reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' }`,
    and rejects a `code` of 65 characters or one that is lower-case.

  Run it and see it fail (the schemas are missing).
- [x] T006 [US1] In `packages/contracts/src/quick-order.ts`:
  - add `quickOrderBuildReportLineSchema` and `QuickOrderBuildReportLine`;
  - widen `quickOrderBuildResponseSchema.rejected`, and add `addedCount`;
  - widen `quickOrderPreviewNotAddedSchema` to the `below_minimum | refused` union, with the
    `reason` default on read.

  Use the text in `contracts/quick-order-build-api.md` §3 and `data-model.md` §2. Make sure the
  barrel exports the new names. T005 should now pass.
- [x] T007 [US1] Run `pnpm --filter @endora-commerce/contracts run build` and fix the type errors
  this exposes in consumers. Expected:
  - `quick-order-build-service.ts` `rejectionsOf` needs `index`. Add `index: outcome.index` only;
    the behaviour change is T011.
  - `storefront/lib/api/quick-order.ts` types.
  - `quick-order-client.ts` types.

  Make **no** behaviour change in this task.

**Verification**: `pnpm --filter @endora-commerce/contracts exec vitest run src/quick-order.test.ts`;
`pnpm -r run typecheck`.

---

## Phase 2: Backend (US1, US2, US4)

**Goal**: a basket build adds what it can and reports the rest. This is the MVP for API clients.

### Unit: the mapping (co-located)

- [x] T008 [US1] **Test first.** In
  `packages/modules/quick_order/src/backend/services/quick-order-build-service.test.ts`:
  - change the "one addItems batch with onLineError throw" expectation (`:84-99`) to `'report'`;
  - replace "lets a resolution failure propagate" (`:153-…`) with cases that:
    - (a) map a `failed` 404 outcome to `product_not_found` **with exactly five keys**, built from
      the request item. Give the fake outcome a `details` object and an `error.message` naming a
      product, and assert that neither appears in the result;
    - (b) map a `failed` 422 `CART_PRODUCT_QUOTE_ONLY` outcome to `refused` with that `code` and
      no `details`;
    - (c) map `below_minimum` with `index`;
    - (d) for a mixed batch, check request-order sorting and that
      `addedCount + rejected.length === items.length`;
    - (e) for an all-failed batch, check `200`-shape `addedCount: 0`, `cartId` present (OQ-1 (A));
    - (f) propagate a `ModuleDisabledError` thrown by the fake `cartWrite.addItems`, with no report
      (US4 #2, FR-008);
    - (g) for target `quote_request`, check that the result has no `addedCount` and no `rejected`
      and that `createForCustomer` is called as before (FR-010).

  Run the tests and see (a), (b), (d) and (e) fail.
- [x] T009 [US1] In `quick-order-build-service.ts`:
  - switch `buildCart` to `onLineError: 'report'`;
  - replace `rejectionsOf` with `reportOf(items, outcomes)` as `plan.md` §Design describes, and
    return `addedCount`;
  - rewrite the comments that describe the old 404 behaviour (the class comment and `buildCart`'s).

  T008 should now pass.

### Contract: HTTP behaviour

- [x] T010 [US1] **Test first.** In `backend/test/contract/quick_order/build.test.ts`:
  - rewrite old US4 #16 as **US1 #2 [F1, SC-002]**. Build `[D × 1, H × 5]` with H hidden, then
    `[D × 1, U × 5]` with U unknown, then `[D × 1, X × 5]` with X archived. Expect `200` each time
    and D in the basket. Expect the `rejected` entries to be equal after `productId` is removed. The
    body must not contain H's or X's name in any language, and must not contain `minimum`.
  - add **US1 #1/#4 [SC-001]**: 40 lines, 2 unknown and 1 below a minimum. Expect 37 added,
    `rejected` with three entries in order, and `addedCount: 37`.
  - add **US1 #5 [SC-003]**: line 0 available, line 1 quote-only, line 2 available. Expect `200`,
    lines 0 and 2 in the basket, and line 1 `refused` `CART_PRODUCT_QUOTE_ONLY`. Add the same for an
    unpriced product.
  - add **US2 #1 and #3**: every line unknown gives `200`, `addedCount: 0`, and a basket unchanged
    (or created empty). Every line below a minimum gives the same status and shape.
  - keep US4 #17 (201 items) and the permission tests unchanged and green.

  Run them and see the new cases fail on `404` and `422`.
- [x] T011 [US1] **Test first.** In `backend/test/contract/quick_order/cart-language.contract.test.ts`,
  add **US1 #3**: a product that is available at the channel's default language and switched off
  for the request's `Accept-Language` is reported `product_not_found`, and that entry is equal
  (after `productId` is removed) to an unknown id's. The available line is added. Out-of-channel
  is covered in T010 (H hidden by channel assortment). Make sure one of T010's hidden products is
  hidden **by channel** and another **by audience**, and name which is which in the test.
- [x] T012 [US4] **Test first, or confirm it already holds.** Add a contract case that makes the
  cart port's dependency answer `ModuleDisabledError` (use the harness's existing module-disable
  helper, as other `off-state` tests do). Expect the build to answer `503 MODULE_DISABLED`, with no
  `rejected`, and the basket unchanged. Re-run `backend/test/integration/quick_order/off-state.test.ts`
  as it is (US4 #1).
- [x] T013 [US1] Update every test T004 listed to the new behaviour:
  - In `scoped-availability-all-consumers.test.ts` row 13, replace `expectSingleNotFound(build)` with a
    helper `expectSingleReported(build)`. It builds `[target, on]` and checks `200`, then checks that
    the `rejected[0]` entries are identical for absent, off and archived, and that `on` is added.
  - Make the same change in `backend/test/integration/carts/scoped-availability.test.ts:125-149`.
  - Do not weaken the property. It is still "one answer for every unavailable cause", and nothing is
    disclosed.
- [x] T014 [US1] Confirm that T010 to T013 pass with T009's implementation, and fix only
  `quick-order-build-service.ts` if they do not. `carts` must not change. If a test seems to need a
  `carts` change, stop and report.

### Operator route

- [x] T015 [US3] **Test first.** In `backend/test/contract/quick_order/admin-build.test.ts`, add
  **US3 #1**: an on-behalf build `[D × 1, H × 5]` answers `200`, with D added to the customer's
  basket and H reported the same as in the buyer's build. Then **US3 #3**: an on-behalf
  `quote_request` build behaves as before. T009 should already satisfy both. If it does not, fix it
  in the service, not in the route.

**Status (2026-12-02).** T010 to T015 ran against the test Postgres (5441) after the services came
back: the six Phase 2 verification files, 59 tests, green (`build.test.ts` re-run alone after the
T012 change, 13 of 13). The failing-first evidence for the unit mapping is T008's (10 cases failing
on `'throw'` mode and the missing `addedCount` before T009). For the contract files, the module
was built once from the pre-T009 service: 13 of the 27 cases in `build.test.ts`,
`cart-language.contract.test.ts` and `admin-build.test.ts` failed on the old `404`, the old
`422` and the missing `index`/`addedCount`, then passed on the new build.

**Finding from T012, fixed in review (PR #2148).** With `carts` off on the platform axis (it is
`nonDeactivatable`), the **buyer's** build answered `403 ORGANIZATION_PERMISSION_REQUIRED`, not
`503 MODULE_DISABLED`: `QuickOrderBuildService.build` judged `carts.create` before anything else, and
with `carts` off that code is not grantable. The service now decides the target's owning module
(`carts` or `quote_requests`) first, through the platform's `effectiveState` and
`ModuleDisabledError`, for the buyer and the operator alike (FR-008). `build.test.ts` pins `503`
on both routes with `carts` off, and on the buyer's quote build with `quote_requests` deactivated;
both cases failed on `403` before the change. The service's unit tests cover the order (presence
before the permission and before any port call).

**Review checkpoint A (backend).** The contract shape matches `contracts/quick-order-build-api.md`.
No `carts` diff. The F1 tests are rewritten, not deleted.

**Verification**:

- `pnpm --filter @endora-commerce/mod-quick-order exec vitest run src/backend/services/quick-order-build-service.test.ts`
- `pnpm --filter backend exec vitest run test/contract/quick_order/build.test.ts test/contract/quick_order/cart-language.contract.test.ts test/contract/quick_order/admin-build.test.ts test/contract/catalog/scoped-availability-all-consumers.test.ts test/integration/carts/scoped-availability.test.ts test/integration/quick_order/off-state.test.ts`
- `pnpm --filter backend exec vitest run test/contract/kernel/openapi-baseline.test.ts`. This
  must stay green **without** a re-record.

---

## Phase 3: Storefront (US1 and US2 on the page)

**Goal**: the buyer sees what was added and what was not, and can correct and rebuild only the lines
that were not added.

- [x] T016 [P] [US1] **Test first.** Create `storefront/test/account/quick-order-partial-add.test.tsx`
  for `previewAfterBuild`. Export it from a small module if `page.tsx` cannot be imported in tests,
  for example `storefront/lib/quick-order/preview-after-build.ts`; follow how
  `quick-order-build-limit.test.tsx` reaches `overBuildLimit`. Check that:
  - (a) entries join by `index`, including two preview rows with the same `productId:variantId`
    (R-4);
  - (b) `product_not_found` moves to `rejected` as `{ line, raw: 'SKU,qty', reason: 'product_not_found' }`;
  - (c) `refused` stays recognised with `notAdded: { reason: 'refused', code }`, and a malformed
    code becomes `UNKNOWN`;
  - (d) `below_minimum` stays as today;
  - (e) added lines are dropped (FR-016);
  - (f) an empty report gives an empty preview.
- [x] T017 [P] [US1] **Test first.** Extend `storefront/test/account/batch-below-minimum.test.tsx`,
  or add to the new file, for `quickOrderBuildRejectionText` per reason, in `en` and `pl`:
  - `product_not_found` reads exactly `quickOrder.reason.product_not_found` (the import's text) and
    shows the typed SKU;
  - `refused` with `CART_PRODUCT_QUOTE_ONLY` reads the commerce error sentence;
  - an unknown code reads `quickOrder.build.refused`.
- [x] T018 [US1] Implement:
  - `previewAfterBuild` (it replaces `linesNotTaken`);
  - the `confirmAction` changes (typed `rejected`, `rejected` count = all reported lines);
  - the report section listing kept recognised rows with `notAdded`, then kept rejected rows.

  Files: `storefront/app/(account)/quick-order/page.tsx`, the helper module from T016, and
  `storefront/lib/batchReport.ts` (per-reason text). T016 and T017 should now pass.
- [x] T019 [US1] Add the `quickOrder.build.refused` key in `en-US` and `pl-PL` to
  `storefront/lib/i18n/messages/core.ts`. `defineMessages` makes a missing Polish key a `tsc`
  error.
- [x] T020 [US1] Replace the local `QuickOrderBuildResponse` and `QuickOrderBuildRejectedLine` in
  `storefront/lib/api/quick-order.ts` with the contracts types, or align them field for field.
- [x] T021 [US2] **Test first.** Add a page-level test (render with a mocked preview and searchParams,
  as `quick-order-keeps-input.test.tsx` does) for these cases:
  - `built=cart&sent=2&rejected=2` with one recognised `refused` row and one rejected
    `product_not_found` row. The page shows `quickOrder.build.noneAdded`, both lines, no basket
    link and no checkout link.
  - `sent=40&rejected=3`. The page shows "37 of 40" and a basket link.
  - FR-018. The URL never carries a code or SKU of a line. Extend
    `storefront/test/url-errors/no-free-text-in-url.test.ts` if it enumerates the page's
    redirects.

  Then make the page pass. (Built in `storefront/test/url-errors/quick-order-and-quote.test.tsx`,
  which already mocks the page's APIs and the backend-held preview; it also covers US1 #8, the
  rebuild that sends only the kept lines. `no-free-text-in-url.test.ts` needed no change: the
  page's redirects are unchanged.)

**Verification**: `pnpm --filter storefront exec vitest run test/account/quick-order-partial-add.test.tsx test/account/batch-below-minimum.test.tsx test/account/quick-order-keeps-input.test.tsx test/account/quick-order-build-limit.test.tsx test/url-errors`;
`pnpm --filter storefront run typecheck && pnpm --filter storefront run lint`.

---

## Phase 4: Admin on-behalf page (US3)

- [x] T030 [P] [US3] **Test first.** Extend `admin/test/modules/quick_order/import-below-minimum.test.tsx`,
  or add `admin/test/modules/quick_order/build-report.test.tsx`, for `buildRejectionLabel`, which
  must:
  - give `below_minimum` its existing text;
  - read `product_not_found` with `onBehalf.reason.product_not_found`;
  - read `refused` with `CART_PRODUCT_QUOTE_ONLY` using the label T003 chose;
  - read an unknown code with `onBehalf.build.refusedGeneric`.

  Also test that the alert renders one list item per entry, keyed by `index`, with two entries for
  the same product.
- [x] T031 [US3] Update `packages/modules/quick_order/src/admin/pages/QuickOrderOnBehalfPage.tsx`
  (`buildRejectionLabel`, the list key) and the types in
  `packages/modules/quick_order/src/admin/api/quick-order-client.ts`.
- [x] T032 [US3] Add the keys to `packages/modules/quick_order/i18n/en.json` and `pl.json`: always
  `onBehalf.build.refusedGeneric`, plus the per-code keys if T003 found no reachable translation.
  Then run the admin i18n check that covers module bundles. (T003: the module's translator does
  not reach `carts`' or `core`'s `errors.<CODE>`, so the four per-code keys are the module's own,
  plus `onBehalf.build.rejectedLine` naming the line by its SKU. `onBehalf.build.rejectedTitle`
  drops its "below the minimum" tail, since the alert now lists every reason.)
- [x] T033 [US3] (Review, PR #2148.) The cart success line showed *Cart built* even when
  `addedCount` was `0`. It now shows only when a line was added, with the count
  (`onBehalf.success.cartAdded`, en and pl, replacing `onBehalf.success.cart`); a build that added
  nothing shows only the list of lines not added. `build-report.test.tsx` covers both, and failed
  first.

**Verification**: `pnpm --filter admin exec vitest run test/modules/quick_order`;
`pnpm --filter @endora-commerce/mod-quick-order run typecheck`; `pnpm --filter admin run typecheck`.

---

## Phase 5: Documentation, release intent, final checks

- [x] T040 [P] Rewrite the *The build* section of `packages/modules/quick_order/docs/quick_order.md`
  (`:83-96`). Target `cart` now adds what it can and reports `rejected[]` with `index`, `reason`
  (`below_minimum`, `product_not_found`, `refused` + `code`) and `addedCount`. A build that adds
  nothing answers `200`. Every unavailable cause reads `product_not_found`, which supersedes
  `specs/163-product-data-scopes/contracts/consumers.md` row 13's single not-found for this route.
  A module that is off still refuses the whole request. One-click and `quote_request` are
  unchanged. Update the storefront paragraph about kept lines (`:98-135`) to match R-9.
- [x] T041 Update the Polish page
  `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/quick_order.md` and its cache entry
  in the same pull request. Then run `pnpm --filter backend run check:docs-translations`.
- [x] T042 [P] Add the two changesets from `contracts/release-intent.md`:
  `.changeset/194-contracts-quick-order-build-report.md` and
  `.changeset/194-mod-quick-order-partial-add.md`. Run `pnpm changeset:status`.
- [x] T043 Add the upgrade-note text from `contracts/release-intent.md` as a section of the
  existing 0.114.0 page, `docs/docs/upgrading-an-instance/0.114.0.md`, with an explicit
  `{#after-0-114-0-quick-order-partial-add}` anchor, and the same section in its Polish translation
  under `docs/i18n/pl/docusaurus-plugin-content-docs/current/upgrading-an-instance/0.114.0.md`.
  Re-pin the translation (`pnpm --filter backend run docs:translations:pin <page>`) and run
  `check:docs-translations` (OQ-2 = A, owner 2026-12-02: the note ships in this pull request).
- [x] T044 Run the full set of checks from `plan.md` §*Checks the merge request must pass*. Report
  each command and its result, including the contract files run by hand. (Done 2026-12-02: the
  results are in the implementation report; copy them into the pull request description. `i18n:coverage` needs Postgres and was not re-run
  after the services came back.)

---

## Follow-ups (outside this feature)

- **Backend-translated messages for 200-body line reports**: issue #2143 (OQ-4 = A, owner
  2026-12-02). This feature ships machine tokens only (`reason`, `kind`, `code`), and
  the storefront and the admin translate them. `specs/conventions/module-i18n.md` (*Where the
  translation happens*) puts an HTTP response in the case where the backend can resolve the
  reader's language, so the target state is a backend-resolved `message` beside each token. The
  follow-up wires a module-message translator for 200 bodies and adds `message` to all four line
  reports at once: quick-order build `rejected[]` (this feature), shopping list to cart `skipped`,
  quote request to cart `droppedLines`, and order reorder `unavailableItems`. The addition is
  additive and does not break this contract (`research.md` R-5).

## FR → test map

| FR | Test(s) |
| --- | --- |
| FR-001 | T008 (d), T010 US1 #1/#4 |
| FR-002 | T008 (d), T010 |
| FR-003 | T005 (strict), T008 (a), T010 US1 #2 [F1], T011, T013 |
| FR-004 | T008 (c), T010 US1 #4 |
| FR-005 | T008 (b), T010 US1 #5 |
| FR-006 | T008 (d), (e), T010 |
| FR-007 | T008 (e), T010 US2 #1/#3, T021 |
| FR-008 | T008 (f), T012 |
| FR-009 | T010 (US4 #17 and the permission tests, unchanged) |
| FR-010 | T008 (g), T015 US3 #3 |
| FR-011 | T005 |
| FR-012 | T042 (changeset status), the pull request label |
| FR-013 | T021 |
| FR-014 | T016 (b), T017 |
| FR-015 | T016 (c), (d) |
| FR-016 | T016 (e) |
| FR-017 | T016 (a) |
| FR-018 | T017, T019, T021 |
| FR-019 | T005 (0.113 preview fixture) |
| FR-020 | T030 |
| FR-021 | T040, T041 (`check:docs-translations`) |

## Dependencies

- Phase 1 blocks everything.
- Phase 2 blocks Phases 3 and 4. They need the real response to run their page-level tests
  meaningfully, but their unit tests (T016, T017, T030) may start after Phase 1.
- Phases 3 and 4 are independent of each other.
- Phase 5 comes after everything else.

## Implementation strategy

The MVP is Phases 1 and 2: API clients and the operator's API get partial builds. Phase 3 is what
the issue's buyers see, so ship it in the **same pull request**. Without it, the storefront would
send a below-minimum report through `previewAfterBuild`'s predecessor and silently drop
`product_not_found` lines from the kept preview. The pull request carries the `breaking change`
label.
