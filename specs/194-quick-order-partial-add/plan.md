# Implementation Plan: Quick order adds the lines it can and reports the rest

**Branch**: `feat/438-quick-order-partial-add` | **Date**: 2026-12-02 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/194-quick-order-partial-add/spec.md`. Issue #438 (labels: feature, storefront,
breaking change).
**Measured against**: `origin/master` `3225518d4` (2026-12-02; `@endora-commerce/contracts`
`0.113.0`). Before building, check for upstream drift:
`git log origin/master --oneline -- packages/modules/quick_order packages/contracts/src/quick-order.ts packages/contracts/src/carts.ts 'storefront/app/(account)/quick-order' storefront/lib/batchReport.ts`.
**Owner decisions**: OQ-1 to OQ-4 are closed (owner, 2026-12-02), each with the recommended
answer (A); `spec.md` *Owner decisions* records them. The plan was written to those answers, so
nothing moves. One refinement from OQ-2 = A: the upgrade note is written in **this** pull request,
on the existing 0.114.0 page (`docs/docs/upgrading-an-instance/0.114.0.md`) and its Polish
translation, with the translation re-pinned, instead of being handed to the release pull request
(T043). From OQ-4 = A: a follow-up, filed by the owner as issue #2143, wires a backend-translated `message`
for all four 200-body line reports together (`tasks.md`, *Follow-ups*). §*If the owner answers
differently* is kept as the record of the alternatives.

## Summary

A basket build from quick order (`target: 'cart'`, buyer and operator routes) stops refusing the
whole batch when one line cannot be added. `QuickOrderBuildService.buildCart` switches its
`CartWritePort.addItems` call from `onLineError: 'throw'` to `'report'`. This is the mode shopping
lists and quote conversion already use. It maps each line's outcome into a per-line report keyed by
request `index`, with three reasons:

- `below_minimum`: unchanged, plus `index`.
- `product_not_found`: every 404, so an unavailable product reads exactly as an unknown one
  (Constitution XII).
- `refused`: a resolved line the basket would not write, with the API error code.

The response gains `addedCount`. A build that adds nothing answers `200` with `addedCount: 0`
(OQ-1). `carts` is not touched. The storefront keeps the lines that were not added on the
quick-order page, each where the buyer can act on it. A below-minimum or refused line stays
buildable with its verdict. An unavailable line joins the import's unrecognised rows with the
import's wording. Lines are matched by `index`. The admin on-behalf page renders the new reasons.
The change is an in-place break of `/api/v1`, shipped as 0.x `minor` changesets with an upgrade
note (OQ-2). One-click buy, the quote-request target and the order API intake are unchanged (OQ-3).

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.17 (repo baseline)
**Primary Dependencies**: existing only: Zod 4 (`packages/contracts`), Fastify routes in
`quick_order`, Next.js 15 server actions (storefront), React 19 + admin-kit (admin page)
**Storage**: none new. The quick-order preview stays in Redis under its existing key and TTL, and
only its JSON shape widens (`data-model.md` §2)
**Testing**: Vitest. Co-located unit tests in `packages/contracts/src` and
`packages/modules/quick_order/src`. Backend contract tests under `backend/test/contract/quick_order/`.
Storefront tests under `storefront/test/account/`. Admin tests under `admin/test/modules/quick_order/`
**Target Platform**: backend API, storefront (SSR), admin SPA
**Project Type**: web monorepo; one domain module (`quick_order`) plus its two frontends
**Performance Goals**: no regression at the 200-item limit. `'report'` mode does the same per-line
reads as `'throw'`, without stopping at the first failure. The worst case (200 unresolvable lines)
is 200 resolutions, which a successful 200-line build already does today
**Constraints**: no change to `carts` or `CartWritePort`. No existence leak through the report
(FR-003). A module that is off still refuses the whole request (FR-008)
**Scale/Scope**: ~2 backend source files, 1 contracts file, 3 storefront files, 2 admin files, 2
i18n bundles (en+pl) per surface, the module documentation page (en+pl), 2 changesets

## Constitution Check

*Gate before Phase 0: passed. Re-checked after Phase 1 design: passed.*

| Principle | Verdict | Notes |
| --- | --- | --- |
| I. Modular architecture (NN) | Pass | Only `quick_order` changes. It uses `CartWritePort`, a published port, in a mode the port already documents (`packages/contracts/src/carts.ts:1150-1152`). No import of `carts` internals. |
| II. API-first | Pass, owner-ruled | The shape is defined first in `packages/contracts/src/quick-order.ts` (`contracts/quick-order-build-api.md` §3). The breaking response change is versioned as a 0.x `minor` with an upgrade note (`contracts/release-intent.md`), as in OR-4. The owner accepted it without a compatibility window (OQ-2 = A, 2026-12-02). |
| III. TDD (NN) | Pass | `tasks.md` orders a failing test before each implementation task. Every FR maps to a test (*FR → test map* in `tasks.md`). |
| IV. YAGNI & minimal dependencies | Pass | No new dependency, setting, port option or table. A request-echoed SKU and a partial/whole switch were rejected (R-4, R-10). |
| V. TypeScript / VI. Naming (NN) / VIII. English (NN) | Pass | New identifiers follow existing names (`quickOrderBuildReportLineSchema`, `addedCount`). Artefacts are in English. Polish appears only in `pl` bundles and the Polish documentation page. |
| VII. SEO / performance | Pass | The storefront page stays a Server Component with server actions. No client bundle growth beyond strings. |
| IX. UI reuse | Pass | The storefront reuses the existing build report section, the preview's rejected-rows table and `batchReport.ts` helpers. The admin reuses the existing `Alert` list. No new primitive. |
| X. Queue consumers | N/A | No background work. |
| XI. Multi-tenant isolation (NN) | Pass | Unchanged. The basket is the buyer's own, resolved by `carts` from `customerAccountId`/`organizationId`, and there is no "no-organization" path beyond what the build already tolerates for carts. |
| XII. Sales-channel scoping (NN) | Pass, and strengthened | Availability is still judged only by `carts`' `#resolveLine` at the request's channel and scope language through the sanctioned availability port. The report collapses every 404 cause into one `.strict()` entry (FR-003, SC-002). Cross-channel and cross-language tests are in `tasks.md` (T010, T011). |
| XIII. Command Bus auditing (NN) | Pass | No new sensitive write. `carts`' existing line write records its `line_added` audit row per added line. `quick_order` writes nothing. |
| XIV. Custom fields | N/A | |
| XV. Untouched core / overlay | Pass | A core change by the core team. Overlays that read the build response are told by the changeset and the upgrade note. |
| XVI. Command palette | N/A | No new admin surface. The on-behalf page already has its palette action. |
| XVII. Operator-toggleable modules (NN) | Pass | `quick_order` off: routes absent (existing off-state test re-run). `carts`/`catalog`/pricing off: whole-request `503`, never per line, because `rethrowIfModuleDisabled` runs inside the seam (`cart-service.ts:644`, `:722`). Pinned by T008 (f) and T012. |

**Verdict: pass.** Principle II's release shape is settled by the owner's OQ-2 = A.

## Project Structure

### Documentation (this feature)

```text
specs/194-quick-order-partial-add/
├── spec.md
├── plan.md                         # this file
├── research.md                     # R-1 … R-10
├── data-model.md                   # report entry, kept-line verdict, line state
├── quickstart.md
├── contracts/
│   ├── quick-order-build-api.md    # status table, Zod shapes, old→new mapping
│   └── release-intent.md           # changesets and upgrade-note text
└── tasks.md
```

### Source code (repository root)

```text
packages/contracts/src/
├── quick-order.ts                         # report union, addedCount, preview verdict union
└── quick-order.test.ts                    # NEW: schema tests (co-located)

packages/modules/quick_order/
├── src/backend/services/
│   ├── quick-order-build-service.ts       # 'report' mode + outcome mapping (reportOf)
│   └── quick-order-build-service.test.ts  # rewritten throw-mode cases, new mapping cases
├── src/admin/api/quick-order-client.ts    # response types follow contracts
├── src/admin/pages/QuickOrderOnBehalfPage.tsx  # per-reason labels, key by index
├── i18n/en.json, i18n/pl.json             # onBehalf.build.notAdded.*
└── docs/quick_order.md                    # The build section

docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/quick_order.md  # Polish page

backend/test/contract/quick_order/
├── build.test.ts                          # F1 case rewritten; partial, none-added, refused cases
├── cart-language.contract.test.ts         # language unavailability → product_not_found
└── admin-build.test.ts                    # operator partial build

storefront/
├── lib/api/quick-order.ts                 # response types from @endora-commerce/contracts
├── lib/batchReport.ts                     # per-reason text
├── lib/i18n/messages/core.ts              # en + pl keys (refused fallback)
├── app/(account)/quick-order/page.tsx     # previewAfterBuild by index; report lists both kinds
└── test/account/quick-order-partial-add.test.tsx   # NEW

admin/test/modules/quick_order/import-below-minimum.test.tsx   # extended (or a sibling file)

.changeset/194-contracts-quick-order-build-report.md
.changeset/194-mod-quick-order-partial-add.md

docs/docs/upgrading-an-instance/0.114.0.md                                          # upgrade note (OQ-2 = A)
docs/i18n/pl/docusaurus-plugin-content-docs/current/upgrading-an-instance/0.114.0.md  # its Polish translation, re-pinned
```

**Structure decision.** Extend `quick_order`. There is no new module, and no change to `carts`
(R-1). The storefront and the admin are this module's only consumers of the route.

## Design

### Backend: `QuickOrderBuildService.buildCart`

1. Call `cartWrite.addItems` with `onLineError: 'report'`. Keep `language` and `languageTag` as
   they are. Do **not** pass `onBelowMinimum` (its default is `'report'`, as today) or
   `workingBasket`.
2. Map `result.outcomes` with a pure function, `reportOf(items, outcomes)`, which replaces
   `rejectionsOf`:
   - `added` → `addedCount += 1`.
   - `below_minimum` → the existing entry plus `index`.
   - `failed` with `error.status === 404` → `{ index, productId, variantId, quantity, reason: 'product_not_found' }`.
     Build it from the **request item only**, never by spreading the outcome.
   - `failed`, other status → `{ …base, reason: 'refused', code: error.code }`.
   - An outcome index with no request item: skip it, as `rejectionsOf` does.
   - Sort by `index`. `addedCount = items.length - rejected.length`, and assert that this equals
     the count of `added` outcomes in a unit test, not at runtime.
3. Return `{ target: 'cart', cartId, checkoutUrl, addedCount, rejected }`.
4. `ModuleDisabledError` and any non-`HttpError` are thrown by `carts` itself. `buildCart` adds no
   `catch` (the same reasoning as in `cart-conversion-service.ts:270-272`).
5. Update the class and method comments, which currently say "a line the buyer may not have
   answers the unknown id's 404 and nothing is added".

The routes (`routes.ts`, `routes.admin.ts`) do not change. They already return
`{ data: result }`.

### Storefront: `storefront/app/(account)/quick-order/page.tsx`

- `confirmAction` reads `result.rejected` as `QuickOrderBuildReportLine[]` (typed from
  contracts, and still validated defensively, as `linesNotTaken` does today).
- `previewAfterBuild(preview, rejected)` replaces `linesNotTaken`. It joins by `index` into
  `preview.recognized`, the array the build was sent from, in order. It produces:
  - `below_minimum` → recognised row with `notAdded: { reason: 'below_minimum', … }` (names cut
    to `REPORT_NAME_MAX`, as today);
  - `refused` → recognised row with `notAdded: { reason: 'refused', code }`; a `code` that fails
    `^[A-Z][A-Z0-9_]{0,63}$` is dropped to `'UNKNOWN'`;
  - `product_not_found` → `rejected` row `{ line: row.line, raw: `${row.sku},${row.quantity}`, reason: 'product_not_found' }`.
- The URL still carries `built=cart`, `sent` and `rejected`, where `rejected` is now every reported
  line. The report section lists the kept recognised rows that have `notAdded`, then the kept
  rejected rows, cut to `rejected` count, as `notAdded` is cut today. A row reads
  `quickOrderBuildRejectionText`, extended so that:
  - `below_minimum` reads as today;
  - `refused` reads `commerce.error.<code>` through `COMMERCE_API_ERROR_KEYS`, or
    `quickOrder.build.refused` when the code is not in the table;
  - `product_not_found` reads `quickOrder.reason.product_not_found`, the import's key.
- The none-added sentence and the basket link logic do not change (`sentCount > notAddedCount`).

### Admin: `QuickOrderOnBehalfPage`

`buildRejectionLabel` switches on `reason`:

- `below_minimum`: existing keys.
- `product_not_found`: `onBehalf.reason.product_not_found`, the import's key, which already exists.
- `refused`: `onBehalf.build.refused.<code>` with a fallback `onBehalf.build.refusedGeneric`.

The list is keyed by `index`. `quick-order-client.ts`' local response types follow the contract
(or are replaced by imports from `@endora-commerce/contracts`, which the package already depends
on).

### i18n (en + pl)

- Storefront `core.ts`: `quickOrder.build.refused` (fallback). The rest reuse existing keys.
- `quick_order` `i18n/{en,pl}.json`: `onBehalf.build.refusedGeneric`, and
  `onBehalf.build.refused.CART_PRODUCT_QUOTE_ONLY`, `…CART_PRODUCT_UNPRICED`,
  `…CART_LINE_CAP_EXCEEDED` and `…LINE_QUANTITY_EXCEEDED`. Check first whether the admin already
  has keys for these error codes in the `core` bundle (`packages/modules/_i18n/i18n/{en,pl}.json`,
  `errors.<CODE>`). If it does, reuse them instead of adding four, and keep only the generic
  fallback.

## Delivery order

1. **Contracts** (tasks Phase 1). Write the schemas and their tests. Nothing consumes the new
   variants yet, and everything stays green, because the old entry plus `index` is the
   `below_minimum` variant. The service must start returning `index` in the same commit.
2. **Backend** (Phase 2, US1 + US2 + US4). Write the service mapping and switch the mode, then the
   contract tests. **Review checkpoint A.**
3. **Storefront** (Phase 3, US1 storefront + US2 storefront).
4. **Admin** (Phase 4, US3).
5. **Docs, changesets, verification** (Phase 5).

## Test strategy

Every task block starts with a failing test. Pure mapping goes in co-located unit tests
(`quick-order-build-service.test.ts`, `quick-order.test.ts`). HTTP shape, status and
disclosure go in backend contract tests. A pull request does **not** run the contract or
integration suites (D-198; AGENTS.md traps), so every phase's *Verification* names the files to run
by hand, and the builder reports which ones ran. The off-state integration test is re-run, not
changed.

## Checks the merge request must pass

`pnpm run build:packages`. Typecheck and lint for `@endora-commerce/contracts`,
`@endora-commerce/mod-quick-order`, `backend`, `storefront` and `admin`.
`pnpm --filter backend run test:unit:fast`. `pnpm --filter '!backend' run test` (contracts, the
module's co-located tests, storefront and admin). The contract files named in `tasks.md`, run
against `pnpm run dev:infra:test`. `pnpm run check:naming && pnpm run check:language`.
`pnpm --filter backend run check:docs-translations`. `pnpm changeset:status`. The OpenAPI baseline
needs **no** re-record: the route has no response schema in it
(`backend/test/fixtures/openapi-baseline.json:10430-10437`). If
`backend/test/contract/kernel/openapi-baseline.test.ts` goes red, that is a defect to find, not a
fixture to regenerate.

## Risks

| Risk | Mitigation |
| --- | --- |
| A report entry leaks a hidden product (a name, a minimum, a different shape). | `.strict()` `product_not_found` variant; built from the request item only; contract test SC-002 compares hidden, out-of-channel, out-of-language and unknown entries byte-for-byte and greps the body for the product's names in every language. |
| Some other test or fixture expects the build's `404`. Known: `backend/test/contract/catalog/scoped-availability-all-consumers.test.ts` row 13 (`expectSingleNotFound(build)`, `:368-382`), `backend/test/integration/carts/scoped-availability.test.ts:125-149`, and possibly `backend/test/fixtures/organization-roles/pre-upgrade-outcomes.ts:558`. These are the executable form of `specs/163-product-data-scopes/contracts/consumers.md` row 13, the "single not-found" of the batch seam. | T004 greps `backend/test/**` and `storefront/test/**` for `quick-order/build` and lists every expectation of a build `404` before any code changes. T013 rewrites the two known tests to the equivalent property under the new behaviour: one identical `product_not_found` entry for absent, off, archived and out-of-language products, and the available line added. The 163 document is left as history. This spec's FR-003 supersedes its row 13 for the quick-order build, and the module documentation says so. |
| An old preview in Redis fails the new schema and is discarded at deploy. | `reason` defaults to `below_minimum` on read (`data-model.md` §2); covered by a unit test with a 0.113 preview fixture. |
| A third-party client relies on the `404`. | OQ-2. The changeset and upgrade note give the old→new mapping. |
| The storefront joins by `index`, but the preview changed between build and redirect. | The join uses the preview loaded **inside** `confirmAction`, the same array the build was sent from. Nothing reloads it in between. |

## If the owner answers differently

- **OQ-1 (B), 422 when nothing is added.** `buildCart` throws `422 QUICK_ORDER_NOTHING_ADDED` with
  `details: { code: 'nothing_added', lines }` when `addedCount === 0`. This includes the
  all-below-minimum case, which is a second behaviour change and needs its own changeset line. Add
  the code to `quick_order`'s manifest `errorCodes` with `en` and `pl` sentences. The storefront's
  `confirmAction` catch reads `details.lines` and keeps the lines, as on success. Note that the
  basket would still be created by `carts` before the throw; avoiding that needs a `carts` change
  and is out of this plan.
- **OQ-2 (B), opt-in.** Add `onUnavailable: z.enum(['report', 'refuse']).default('refuse')` to
  the request. Choose the mode from it. The storefront and admin send `'report'`. Changesets become
  non-breaking `minor` additions.
- **OQ-3 (B), one-click.** Out of reach without a `carts` change (`workingBasket` refuses
  `'report'`). Re-plan.
- **OQ-4 (B), backend message.** This needs a translator facility for 200 bodies first. It should
  be a separate feature, and this plan does not change.

## Complexity Tracking

No constitution violation; nothing to justify. **No new runtime, development or workspace
dependency.** No new table, migration, setting, permission, palette action, port or port option.

## Handoff to `endora-commerce-dev`

Build from `tasks.md` in phase order. Phases 3 and 4 may run in parallel after checkpoint A.

- Read `research.md` R-2 (the mapping) and R-9 (storefront placement) before you start.
  `contracts/quick-order-build-api.md` §3 is the authority for the shape.
- Do not change `carts`. If a test seems to need it, stop and report.
- Do not regenerate the OpenAPI baseline.
- Report which contract files you ran by hand. They do not run on the pull request (D-198).
- The owner's answers to OQ-1 to OQ-4 (2026-12-02) are the recommendations, so
  §*If the owner answers differently* does not apply.
