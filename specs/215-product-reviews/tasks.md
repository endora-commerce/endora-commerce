---
description: "Task list for feature 215 — product reviews"
---

# Tasks: Product reviews

**Input**: Design documents from `specs/215-product-reviews/`
**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: Required — Constitution III (TDD, non-negotiable). Every implementation task is preceded
by the test task that must fail first, and the task records the red it saw. Module tests are
co-located `*.test.ts(x)` beside their subjects (`specs/106-module-owned-tests/contracts/module-test-ownership.md`
§2); tests that need the harness (`setupTestDb`, the test server) live under
`backend/test/{contract,integration}/product_reviews/`.

**Organization**: phases follow the **pull-request order A → B → (C ∥ D ∥ E)**, with **R** (the `customer_accounts`
register, owner ruling S4) before E (plan § Summary,
research R-26). Inside a PR, tasks are grouped by user story. A phase never depends on a later PR.
Each PR ends with its own docs (EN + PL), changesets, regenerated artefacts and verification.

**Revision 4** (PR #2677 review): new tasks T012a, T031a, T035d, T036d, T091a, T104a, and — owner
ruling S4 — the PR R group T110–T121 (T094a, T098a, T102a withdrawn); extended
tasks name the review item they answer as *(review Xn)* or *(ruling S2/S4)*.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: parallel with its neighbours inside its phase (different file, no unfinished dependency).
- **[US#]**: the user story of `spec.md`; Setup, Foundational and Polish tasks carry none.
- No task carries an `[OQ-n]` tag: every question is ruled (`spec.md` § *Rulings dated 2026-12-17*;
  OQ-7 and OQ-8 in revision 3, made on the owner's behalf, owner informed, no override); a task
  carrying a ruling out cites the FR.

**Revision 2 (2026-12-17)** adds tasks with letter suffixes (`T035a` …) so that no existing id moves;
the new ones carry out the rulings, the returns condition and re-verification (OQ-4, FR-019), the
redaction (OQ-2, FR-027), the consent model (OQ-3, FR-060 – FR-067) and the Omnibus transparency
requirement (US9, FR-090 – FR-095).

## Path conventions

- Module: `packages/modules/product_reviews/` — `src/manifest.ts`, `src/backend/` (all composition in
  `src/backend/index.ts`, one delimited section per area, the `forms` layout), `src/migrations/`,
  `src/admin/`; `i18n/` and `docs/` at the package root.
- Contracts: `packages/contracts/src/product-reviews.ts` (+ `errors.ts`, `orders.ts`,
  `storefront-cache-tags.ts`, `admin-actions.ts`).
- Backend harness tests: `backend/test/contract/product_reviews/`, `backend/test/integration/product_reviews/`.
- Storefront: `storefront/` (tests in `storefront/test/reviews/`).
- Targeted runs:
  - `pnpm --filter @endora-commerce/contracts run test`
  - `pnpm --filter @endora-commerce/mod-product-reviews run test`
  - `pnpm --filter backend exec vitest run <path>` (contract/integration: `pnpm run dev:infra:test` + `TEST_DATABASE_URL`)
  - `pnpm --filter backend exec vitest run --config vitest.unit.config.ts <path>` (service-free unit files)
  - `pnpm --filter storefront exec vitest run <path>`, `pnpm --filter admin exec vitest run <path>`

## Standing rules for every task

1. **Read before writing** the routed convention for what the task does (`AGENTS.md` § *Where the rest
   of it lives*): `module-composition.md` before any port, route, worker, subscriber or boot hook;
   `module-activation.md` before any gate or off-state test; `module-migrations.md` before a
   migration or entity; `module-admin-surfaces.md` before permissions, palette, nav, record tabs;
   `audit-state.md` before any Command's state; `module-i18n.md` before any string;
   `module-documentation.md` before any docs page; `release-intent.md` before changesets;
   `backend-test-suite.md` before running backend suites; `building-packages.md` when a type-check
   and a test run disagree; `commercial-data.md` before writing a changeset body.
2. **Touch nothing outside `packages/modules/product_reviews/`** except the foreign-module changes
   listed in plan.md § *Foreign-module changes*. Otherwise stop and report.
3. **Rebuild a package you edited** (`pnpm --filter <pkg> run build`) before running another
   package's tests against it.
4. **Regenerate generated files, never edit or hand-merge them**: `composer:generate`,
   `manifests:generate` followed by `pnpm install --lockfile-only`, the OpenAPI baseline if a contract
   test asks for it. Commit them in the same PR as their inputs.
5. **Ledgers in the change that needs them**: `packages/contracts/src/errors.ts` + manifest
   `errorCodes` + `errors.<CODE>` in both bundles in the change that adds the code's first raise site;
   `backend/test/fixtures/error-code-routing/reference-ledgers.ts` (`MINTED_ERROR_CODES`);
   `backend/test/helpers/package-entities.ts` (new entities); `backend/test/migrator-driving-tests.ts`
   for a test that drives `down`; any derived ledger a check names (AGENTS.md trap 3).
6. **Never** put a title, body, display name, reply, internal note, rating value, e-mail address or a
   review's own `customerAccountId` / `organizationId` into an audit state, a log line, a queue
   payload or an event.
7. **Every read of a `@CustomerScoped` table goes through the tenancy guard**; widening only through
   `withSystemScope` / `enterSystemScope` with a named, non-empty reason constant.
8. **Never run `db:fresh`, `db:reset`, `setup` or `module:*`** against a database you did not create
   for the test.
9. **Commits**: `git commit -s` (DCO), no AI trailer, never on `master`; one branch per PR, off
   `origin/master`, stood up with `scripts/setup-worktree.sh`.

---

# PR A — Foundation

Branch `feat/215-a-product-reviews-foundation`. Ends with: the package, the off-by-default module,
its schema and registries, tenancy, rating-summary service, erasure, merge participation, the
maintenance worker and the first docs page. **No route, no admin screen, no storefront change.**
Changesets: `@endora-commerce/mod-product-reviews` minor (new package), `@endora-commerce/contracts`
minor.

## Phase 1: Setup

- [ ] T001 Measure the premises the plan rests on and record each answer under this task (stop and report on a "no"): (a) `auth`, `catalog`, `customer_accounts`, `orders`, `organizations`, `sales_channels`, `settings`, `transactional_emails` each declare `activation.nonDeactivatable` in `packages/modules/<id>/src/manifest.ts`; (b) `request.actor` carries `{ kind: 'customer', customerAccountId, organizationId }` for a storefront request with a valid session (`packages/modules/auth/src/backend/plugin.ts`); (c) `ctx.erasureGrant` and manifest `erasureActions` work as in `packages/modules/returns/src/backend/index.ts` around the erasure section; (d) whether `KnownIconNameSchema` (`packages/contracts/src/admin-actions.ts`) already has `Star` and `Flag`; (e) whether `@endora-commerce/admin-kit` exports a rating/star display; (f) that `CustomerDetailZoneProps.customerId` is a customer **account** id (`packages/modules/customers/src/admin/lib/customer-detail-tabs.ts`); (g) how `orders` represents a cancelled order (status code and/or `cancelledAt`) for T036; (h) the `forms` maintenance scheduler shape (`packages/modules/forms/src/backend/index.ts`, `forms-maintenance`); (i) that `ReturnRefundReadPort.listReturnedQuantities` counts only settled `return`-kind cases resolved with a refund or credit, per order item (`packages/modules/returns/src/backend/services/return-refund-read-service.ts`), and that `returns` declares an `activation` (deactivatable) and does not depend on `product_reviews`; (j) that `order.cancelled.v1` and `payment.refunded.v1` payloads carry `orderId`, and where `return.refund.settled.v1` is emitted (`return-settlement-service.ts`, `emitSettled`); (k) that `OrderRecord.paymentStatus` `refunded` is terminal and means the whole order (`packages/contracts/src/orders.ts` around line 655); (l) that the generic Settings screen edits a per-channel `json` setting (the `blog.url_prefix_by_language` precedent) and how a module registers a settings validator (the `returns` time-zone validator); (m) that `placeOrderRequestSchema` carries no `extensions` and the checkout page gates optional modules with `modules.isPresent` (research R-29); (n) that `payment.received.v1` and `payment.failed.v1` carry `orderId`, that `deferred` is assigned at placement for deferred-payment methods (`credit_limit`) and that `credit_limit` is still the only method marked `deferred` (ruling S2a: bank-transfer and pro-forma orders count only once paid); (o) that `customer_accounts` declares `activation.nonDeactivatable`, depends on neither `product_reviews` nor `orders`, and that its anonymisation Command can delete rows of its own new tables in the same write (owner ruling S4, research R-31); (p) that `OrderService.transitionPaymentStatus` emits no event today (review S3); (q) the `settings.value_changed` payload (`settingCode`, `salesChannelIds`) as the blog module reads it; (r) that the import adapter interface has `refusedToNarrowedProductScopes` (spec 202); (s) that a module resolves the platform's `cursorSeal` from its cradle as `returns` does, and that every process of an instance derives it from the same session key (PR R, T116a)
- [ ] T002 Create the package skeleton by copying `packages/modules/forms/`'s layout: `packages/modules/product_reviews/{tsconfig.json,tsconfig.build.json,tsconfig.ui.json,tsconfig.ui.build.json,vitest.config.ts,tailwind.css}` (vitest `name: 'mod-product-reviews'`), `src/migrations/index.ts` (empty list), `src/backend/index.ts` (`registerModule(ctx)` stub + empty `entities` export), `src/admin/index.ts` (empty contributions), `i18n/en.json` and `i18n/pl.json` (`{}`), `docs/` (empty)
- [ ] T003 Write the failing manifest test `packages/modules/product_reviews/src/backend/manifest.test.ts`: id `product_reviews`; `activation` `{ settingCode: 'product_reviews.enabled', default: false }`; `dependencies` exactly research R-2's list; no `permissions` and no `actions` yet (they arrive with their gates in PR B — a permission declared before its gate fails the permission inventory); `erasureActions: ['product_review.erase_personal_data']`; `merge.participates` for `ProductReview` and `ProductReviewReport` (`re_point`); `i18n.bundlesDir`, `docs.dir`; the one setting `product_reviews.enabled` (boolean, default `false`, group `product_reviews`); the test asserts the **exact** list of setting codes, so a later rating-related setting fails it (FR-094) — each PR that adds a setting extends the list
- [ ] T004 Implement `packages/modules/product_reviews/src/manifest.ts` to make T003 green (`errorCodes` start empty — standing rule 5)
- [ ] T005 Run `pnpm --filter backend run manifests:generate` (first render of `packages/modules/product_reviews/package.json`, `LICENSE`, `README.md`), `pnpm install`, `pnpm --filter @endora-commerce/mod-product-reviews run build`, `manifests:generate` again, then restore `pnpm-lock.yaml` and re-derive it with `pnpm install --lockfile-only` so the diff is the new importer only; confirm `backend/package.json` and `admin/package.json` gained `@endora-commerce/mod-product-reviews`; `pnpm install --frozen-lockfile` passes
- [ ] T006 [P] Write failing schema tests `packages/contracts/src/product-reviews.test.ts` for the PR A slice: `PRODUCT_REVIEW_STATUSES`, `PRODUCT_REVIEW_REJECTION_REASONS`, `PRODUCT_REVIEW_REPORT_REASONS`, `PRODUCT_REVIEW_SOURCES`, `PRODUCT_REVIEW_EVENTS` and their payload schemas (ids and codes only; a payload carrying `title` or `body` is refused by `.strict()`); and `PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS` in `packages/contracts/src/storefront-cache-tags.test.ts` (spelling, ≤ 256 characters)
- [ ] T007 Implement those exports in `packages/contracts/src/product-reviews.ts` and `packages/contracts/src/storefront-cache-tags.ts` per `contracts/ports-and-events.md` §4–§5; export from `packages/contracts/src/index.ts`; `pnpm --filter @endora-commerce/contracts run build` and its full suite green

## Phase 2: Foundational (blocks every story)

### Tests first

- [ ] T008 Write the failing migration test `backend/test/integration/product_reviews/migration.test.ts`: the three `init` tables and columns (data-model §1–§3); CHECKs refuse rating 0 and 6, an unknown status, `rejection_reason` on a non-rejected row, `(account, null)` and `(null, organisation)` attribution, `external_source` without `external_id`, a reply body without `replied_at`, a report with `resolved_at` while `open`; `verified` without a `verification_basis` and the reverse, basis `source` on a storefront row, basis `order` on an imported row, `verified_order_id` without basis `order`; `redacted_at` without `redacted_by_admin_user_id` or `redaction_reason`, an unknown `redaction_reason`; unique `(customer_account_id, product_id)` refuses a second authored review and allows two authorless ones; unique `(external_source, external_id)`; deleting a review cascades its reports; `down` removes everything. Uses `setupMigratorTestDb` and is listed in `backend/test/migrator-driving-tests.ts`
- [ ] T009 [P] Write the failing tenancy test `backend/test/integration/product_reviews/tenancy.test.ts` (Principle XI): reviews of org A, org B and an authorless one seeded under `withSystemScope`; an unrestricted admin reads three; a scoped admin for A reads one and never the authorless one; a customer of B reads only their own; no context throws `MissingTenantContextError`; the runtime classification registry lists `ProductReview`, `ProductReviewReport` customer-scoped and `ProductReviewRatingSummary` global

### Schema, entities and registries

- [ ] T010 [P] Create `packages/modules/product_reviews/src/backend/entities/product-review.entity.ts` (`@CustomerScoped()`, `organizationId` property present; header comment states the Principle XI review — research R-3 — and the attribution equivalence)
- [ ] T011 [P] Create `packages/modules/product_reviews/src/backend/entities/product-review-report.entity.ts` (`@CustomerScoped()`, `organizationId` present)
- [ ] T012 [P] Create `packages/modules/product_reviews/src/backend/entities/product-review-rating-summary.entity.ts` (`@GlobalEntity()`, composite primary key)
- [ ] T012a [P] Create `packages/modules/product_reviews/src/backend/entities/product-review-author-write.entity.ts` (`@CustomerScoped()`, no organisation column; data-model §3a, review S12)
- [ ] T013 Scaffold `pnpm --filter backend run migration:new -- --module product_reviews --name init` (run `composer:generate` first if the scaffolder does not yet know the module) and write the tables, CHECKs, indexes and partial unique indexes of data-model §1–§3a (including `pending_notified_at`, `unverified_storefront_count` and `product_review_author_writes`) in `packages/modules/product_reviews/src/migrations/<stamp>_product_reviews_init.ts`, `down` in reverse; list it in `src/migrations/index.ts` (T008 green)
- [ ] T014 Export the four entities in `entities` of `packages/modules/product_reviews/src/backend/index.ts`, add them to `backend/test/helpers/package-entities.ts`, run `pnpm --filter backend run composer:generate` and commit every regenerated artefact (`backend/src/db/{entities,migrations}-registry.generated.ts`, `backend/src/manifest-index.generated.ts`, `backend/src/composition.generated.ts`, `backend/test/entities.generated.ts`, `admin/src/modules.generated.ts`, docs sidebar and module map); run `pnpm --filter backend exec tsx scripts/check-entity-tenant-classification.ts` (T009 green)

### Audit state and rating summaries

- [ ] T015 [P] Write failing unit tests `packages/modules/product_reviews/src/backend/commands/product-review-audit-state.test.ts`: `snapshotProductReview()` keys ⊆ `PRODUCT_REVIEW_AUDIT_KEYS`; `changedFieldsOf(before, after)` names `rating`, `title`, `body`, `displayName`, `reply` sorted; a sentinel review (`'S470-TITLE'`, `'S470-BODY'`, `'S470-NAME'`, `'S470-REPLY'`, `'S470-NOTE'`, a fresh organisation id, `s470@example.test`, a fresh `verifiedOrderId`) passed through the snapshot leaves nothing for `expectNoAuditValues`; the snapshot carries `verificationBasis` and `redactionReason` codes (`@endora-commerce/test-kit/audit`)
- [ ] T016 Implement `packages/modules/product_reviews/src/backend/commands/product-review-audit-state.ts` (T015 green)
- [ ] T017 [P] Write failing integration tests `backend/test/integration/product_reviews/rating-summary.test.ts`: `recomputeProduct(em, productId)` writes one row per (channel, language) of approved reviews with exact count, sum, distribution, verified, text and unverified-storefront counts (`unverified_storefront_count` counts approved `storefront` reviews without a basis, never imported ones — review B1); drops a row that fell to zero; ignores pending/rejected; two concurrent recomputes of one product serialise on the advisory lock and leave the exact answer; two batches recomputing overlapping product sets in opposite input orders both finish (locks taken in ascending `product_id`, review N2); `readSummary({ channelIds, language | null })` sums pool rows and answers `averageRating` rounded to one decimal, `null` at zero; `readListingSummaries(productIds, channelIds)` answers only products with reviews
- [ ] T018 Implement `packages/modules/product_reviews/src/backend/services/rating-summary.service.ts` (research R-10; `pg_advisory_xact_lock(hashtext('product_reviews:summary:' || $1))`) (T017 green)

### Composition skeleton and bundles

- [ ] T019 Fill the composition sections of `packages/modules/product_reviews/src/backend/index.ts`: cradle type (deferred until first read, as `forms` T022 did), `lazyPort` holders with string literals and contract types for `customerAccountReadPort`, `catalogProductReadPort`, `catalogProductAvailabilityPort`, `orderReadPort`; the rating-summary service; an empty `ctx.routes` registrar; run `pnpm --filter backend run check:port-dependencies`, `check:container-imports`, `check:module-boundary`
- [ ] T020 [P] Seed `packages/modules/product_reviews/i18n/en.json` and `pl.json` (flat) with `settingLabels.product_reviews.enabled.{name,description}`; run `pnpm --filter backend exec vitest run --config vitest.unit.config.ts test/unit/_i18n/registered-bundles-shape.test.ts`, `pnpm --filter backend run check:bundle-pairing`, `check:text-budget`

**Checkpoint**: the schema migrates, the guard classifies and filters, summaries recompute exactly.

## Phase 3: User Story 7 — erasure (Priority: P1) — PR A

**Goal**: an anonymised customer's reviews lose every link to the person (FR-070, FR-071).
**Independent test**: spec US7.

### Tests first

- [ ] T021 [P] [US7] Write failing Command tests `packages/modules/product_reviews/src/backend/commands/review-erasure.command.test.ts` (real `CommandBus`, recording audit port): `product_review.erase_personal_data` nulls `customer_account_id`, `organization_id`, `display_name` and `verified_order_id` on the account's reviews, keeps rating, text, status, `verified` and `verification_basis` (FR-070, owner ruling OQ-2); deletes the account's reports and adjusts `open_report_count`; deletes the account's author-write rows; records one entry with `{ reviews, reports }` counts only and an `objectId` that is a fresh run id, not the account id (sentinels absent; review N7); revalidates each touched product's storefront tag after commit (review S6); a second run records nothing; the composed bus refuses it without the erasure grant (`COMMAND_ERASURE_UNBOUND`)
- [ ] T022 [P] [US7] Write a failing integration test `backend/test/integration/product_reviews/erasure.test.ts`: emitting `customer_account.anonymized.v1` erases at once; an account anonymised while the module was off is erased by `reconcile()`; the summaries of touched products are unchanged (status is unchanged)

### Implementation

- [ ] T023 [US7] Implement `packages/modules/product_reviews/src/backend/commands/review-erasure.command.ts` and `src/backend/services/review-erasure.service.ts` (the `returns` shape: cheap look first, advisory lock by account, `withSystemScope` reason constant, `reconcile()` paginated over authors with `customerAccountReadPort.findByIds` → `anonymizedAt`); register with `ctx.erasureGrant(PRODUCT_REVIEW_ERASE_PERSONAL_DATA_ACTION)` and `ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, …)` in `src/backend/index.ts` (T021, T022 green)
- [ ] T024 [P] Write failing unit tests `packages/modules/product_reviews/src/backend/workers/product-reviews-maintenance.test.ts`: the job asks `isPresent('product_reviews')` first and outside the scope; runs erasure reconcile then summary drift repair (`repairDrift()` compares stored rows with a fresh aggregate for a bounded batch of products and recomputes only those that differ) inside `enterSystemScope` with named reasons; then retention (research R-30, review N8) through one `product_review.retention_prune` Command with counts only: closed reports older than 180 days deleted, rejected reviews' `internal_note` cleared after 365 days (reason code kept), author-write rows older than 24 hours deleted; `hasWork` short-circuits; a stable scheduler id, daily, data-less
- [ ] T025 Implement `packages/modules/product_reviews/src/backend/workers/product-reviews-maintenance.ts`, `RatingSummaryService.repairDrift()`, and attach the scheduler through `ctx.worker` (the `forms-maintenance` shape) (T024 green); run `pnpm --filter backend run check:subscribe-seam` and `check:entry-presence`

## Phase 4: Foundational — organisation merge participation — PR A

- [ ] T026 [P] Write a failing participant test `packages/modules/product_reviews/src/backend/merge/organization-merge-participant.test.ts` with `expectMergeParticipant` (`@endora-commerce/test-kit/merge`): preview counts the loser's reviews and reports; `applyBatch` moves at most `batchSize` rows in one `product_review.merge_reassign` Command (audit `objectType: 'organization'`, `objectId` = survivor, `stateAfter = { mergeId, loserId, moved, ids }`, no event); a re-run moves nothing
- [ ] T027 Implement `packages/modules/product_reviews/src/backend/merge/organization-merge-participant.ts` and `src/backend/commands/review-merge-reassign.command.ts`; register `ctx.merge.participate('organization', 'product_reviews', …)`; run `pnpm --filter backend run check:merge-participation` (T026 green)

## Phase 5: User Story 8 — off-state, backend half (Priority: P2) — PR A

- [ ] T028 [US8] Write a failing off-state integration test `backend/test/integration/product_reviews/off-state.test.ts`: a fresh install resolves `product_reviews` absent (activation default `false`); while absent the anonymisation subscriber does not run and the maintenance worker processes nothing (the job is left waiting); switching on runs the missed erasure on the next maintenance pass; switching off drops no row and no setting; cover the deactivated-while-platform-available case specifically (`module-activation.md` item 6)
- [ ] T029 [US8] Make T028 green without per-handler checks (only `ctx.subscribe` / `ctx.worker` wiring); run `pnpm --filter backend exec vitest run test/contract/kernel/harness-parity.test.ts`

## Phase 6: PR A close-out

- [ ] T030 Write `packages/modules/product_reviews/docs/product-reviews/index.md` (a module with sub-pages gets a directory and an `index.md`, `module-documentation.md` item 1; review N1) (front matter `title`, `description`; overview, activation default off and why, what is stored, privacy and anonymisation — including that names stay stored, shown nowhere, while the module is off and are anonymised after re-activation, and that a hard uninstall drops the tables (review N9) — retention periods (research R-30), what later sections will cover) and its Polish translation under `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/product-reviews/index.md` with the translation-cache pin (`docs/docs/contributing/documentation-i18n.md`); `composer:generate`; `pnpm --filter backend run check:module-docs` and `check:docs-translations`
- [ ] T031 Write the changesets (`pnpm changeset`): `@endora-commerce/mod-product-reviews` minor (new module, installed off; the upgrade-note text for the release page: how an instance adds the package and runs `module:install product_reviews`), `@endora-commerce/contracts` minor (new exports); read `commercial-data.md` before writing the bodies
- [ ] T031a Release prerequisite (review S15, research R-26): open a release-checklist item for the package owner to register `@endora-commerce/mod-product-reviews` as an npm trusted publisher (GitHub Actions, organisation `endora-commerce`, repository `endora-commerce`, workflow `publish.yml`, environment `npm-publish`) before the first release that carries it, per `specs/conventions/release-intent.md`; until then `publish.yml` falls back to `ENDORA_NPM_TOKEN`. Record in PR A's description that the first release is blocked on it. Not a code task; the PR cannot close it, the owner does
- [ ] T032 Verify: `pnpm run build:packages`; `pnpm -r run typecheck`; `pnpm -r run lint`; `pnpm --filter @endora-commerce/mod-product-reviews run test`; `pnpm --filter @endora-commerce/contracts run test`; every `backend/test/{contract,integration}/product_reviews/` file; `pnpm --filter backend run test:unit:fast`; `composer:check`, `manifests:check`, `pnpm install --frozen-lockfile`; `check:port-dependencies`, `check:port-catches`, `check:module-boundary`, `check:subscribe-seam`, `check:entry-presence`, `check:merge-participation`, `check:module-docs`, `check:bundle-pairing`; `pnpm run check:naming && pnpm run check:language`; `pnpm --filter backend run check:release-intent -- --since origin/master`; grep `backend/test/**` for nothing removed (no file deleted in this PR)

---

# PR B — Write and moderate

Branch `feat/215-b-product-reviews-moderation`, after A is merged. Ends with: the submission and
author API, verified purchase, the public read API, moderation API and admin screens, record tabs,
palette, admin notifications, storefront revalidation. Changesets: `mod-product-reviews` minor,
`contracts` minor, `mod-orders` minor.

## Phase 7: Contracts and the `orders` read

- [ ] T033 [P] Write failing schema tests in `packages/contracts/src/product-reviews.test.ts` for `contracts/storefront-api.md` §1–§2 and `contracts/admin-api.md`: public review and summary shapes carry no account or organisation id; create/update inputs are `.strict()` and refuse `customerAccountId`, `organizationId`, `verified`, `status`, `salesChannelId`, `language`; `displayName` refuses `@`; rating bounds; bulk ids 1–200 distinct; summaries ids 1–60; admin list query defaults (`status: 'pending'`)
- [ ] T034 Implement them in `packages/contracts/src/product-reviews.ts`; add the error-code spellings to `packages/contracts/src/errors.ts` only as each first raise site lands (standing rule 5); build contracts (T033 green)
- [ ] T035 [P] Write failing tests for `OrderReadPort.listPurchasesOfProductForCustomer` beside the orders read-port implementation in `packages/modules/orders/src/backend/` (find the file that implements `findByIdForCustomer`): own order with the product → listed with its line ids and quantities; organisation colleague's order → listed only with `orders.view_organization`; another organisation's order → absent; variant line → listed; two lines of the product → both; cancelled order → absent; payment status `refunded`, `awaiting_payment`, `failed` → absent, one case each; `paid` and `deferred` → listed, one case each (ruling S2); an order of the organisation's roll-up subtree → listed with `orders.view_organization`; an order placed after `placedAtOrBefore` → absent; newest first; `limit` honoured, and a `limit` outside 1–20 refused (contracts/ports-and-events.md §1)
- [ ] T036 Add `OrderProductPurchase` and the method to `OrderReadPort` in `packages/contracts/src/orders.ts` (JSDoc per `contracts/ports-and-events.md` §1) and implement it in `orders` with one indexed query reusing the `findByIdForCustomer` rule, `orders`' own cancelled definition (T001 g) and `paymentStatus` (T001 k); `check:port-shape`; build both packages (T035 green); changeset `@endora-commerce/mod-orders` minor
- [ ] T035d [P] Write a failing test beside `OrderService.transitionPaymentStatus` in `packages/modules/orders/src/backend/` (review S3, ruling S2; contracts/ports-and-events.md §1d): an operator transition `awaiting_payment → paid`, and one `paid → refunded`, each emit one `order.payment_status_changed.v1` after commit with `{ orderId, organizationId, salesChannelId, from, to, actor: 'admin' }`; an `unchanged` decision emits nothing; a refused transition emits nothing; a Command that rolls back emits nothing; the Command result carries `from`
- [ ] T036d Declare `ORDER_PAYMENT_STATUS_CHANGED_EVENT` and `OrderPaymentStatusChangedEventV1` (typed with the existing `PaymentStatus`) in `packages/contracts/src/orders.ts`; extend the `order.payment_status_transition` Command's result with `from`; emit the event from `OrderService.transitionPaymentStatus` **after `commandBus.run` returns**, beside `drainForOrder`, skipping the `unchanged` decision — Commands have no after-commit step of their own (re-review N-new-1) (T035d green); changesets `contracts` and `mod-orders` minor (the event is additive)
- [ ] T035a [P] Write a failing test beside `packages/modules/returns/src/backend/services/return-settlement-service.ts`'s settlement tests: the emitted `return.refund.settled.v1` payload carries the case's `orderId`, and `null` for a case without a platform order; and a contracts test for `RETURN_REFUND_SETTLED_EVENT` / `ReturnRefundSettledEventV1` in `packages/contracts/src/returns.test.ts` (contracts/ports-and-events.md §1b)
- [ ] T036a Add `orderId` to the `emitSettled` payload and publish the event constant and type in `packages/contracts/src/returns.ts`; build both packages (T035a green); changeset `@endora-commerce/mod-returns` minor; nothing else in `returns` changes
- [ ] T035b [P] Write failing unit tests `packages/modules/product_reviews/src/backend/services/purchase-verification.service.test.ts` with fake ports (FR-012, owner ruling OQ-4): one order, nothing returned → verified with its id; one order of 2 units, 1 returned → verified (partial return keeps it); one order fully returned (across two lines of the product) → not verified; newest order fully returned and an older one kept → verified by the older; no candidate (none, cancelled or whole-refunded — `orders` already excludes them) → not verified; the cut-off is passed as `placedAtOrBefore` and `limit` is 20; `returns` absent → `returnRefundReadPort` is never resolved, nothing counts as returned, `returnsChecked: false`; `returns` present → its refusal is not caught; a complaint price reduction is not read (`listPriceReductions` never called) — ruling OQ-7
- [ ] T036b Implement `packages/modules/product_reviews/src/backend/services/purchase-verification.service.ts` (contracts/ports-and-events.md §1a); add the `lazyPort<ReturnRefundReadPort>` holder and the `nonBindingDependencies` entry `{ moduleId: 'returns', name: 'returnRefundReadPort', kind: 'degrades-without', whenAbsent, reason }` to the manifest (extend T003's expectation first); `check:port-dependencies`, `check:port-catches` (T035b green)
- [ ] T035c [P] Write a failing contracts test `packages/contracts/src/product-reviews.test.ts` for `PRODUCT_REVIEW_VERIFICATION_RULE` (`excludes`: `awaiting_payment`, `payment_failed`, `cancelled`, `refunded_in_full`, `returned_in_full`; `keeps`: `deferred_payment`, `organisation_order`, `complaint_money_goods_kept`, `partial_return`; disjoint; frozen) and `PRODUCT_REVIEW_REJECTION_REASONS` (equal to the `rejection_reason` CHECK's set, `other` included), implement them, and **generate** T035b's case table from the rule (`describe.each` over both lists: every `excludes` term removes or withholds the badge, every `keeps` term keeps or grants it — `organisation_order` with `orders.view_organization`, `deferred_payment` from placement), so a term added to the constant without a behaviour fails here (FR-091, rulings OQ-7, S2; review S1)

## Phase 8: User Story 1 — a signed-in customer reviews a product, API (Priority: P1) — PR B

**Goal**: FR-010 – FR-018, FR-030 – FR-034 at the API.
**Independent test**: spec US1 at the API.

### Tests first

- [ ] T037 [P] [US1] Write failing unit tests `packages/modules/product_reviews/src/backend/services/moderation-rules.test.ts`: blocked terms match whole words case- and diacritic-insensitively (`Głupi` matches `glupi`), in title, body or display name; `http://`, `https://`, `www.` count as a URL; `decideInitialStatus({ mode, verified, held })` answers per data-model §1's transition table; its input type has no rating (a `// @ts-expect-error` case passing `rating` proves it), and a property test over every mode × verified × held with ratings 1–5 asserts one answer per combination (FR-005, FR-094, SC-010)
- [ ] T038 [P] [US1] Write failing unit tests `packages/modules/product_reviews/src/backend/services/review-scope.test.ts` with a fake settings port: pool `own` → `[channel]`; `shared` → every channel whose value is `shared`, always including the request channel; `channel_enabled = false` → not offered; language rule `page_language` matches by primary language; `page_size` clamped 1–50; a null channel is refused before any query (Principle XII)
- [ ] T039 [P] [US1] Write failing Command tests `packages/modules/product_reviews/src/backend/commands/review-submission.command.test.ts`: `product_review.submit` stamps channel, language, attribution from the actor (organisation re-resolved through `customerAccountReadPort` when empty), `verified`, `verification_basis = 'order'`, `verified_order_id`, `verified_checked_at`, `verified_returns_checked` and `authored_at` from `PurchaseVerificationService.verify` with cut-off = the write time, status from `decideInitialStatus`; `verified_buyers` without a purchase → `PRODUCT_REVIEW_PURCHASE_REQUIRED`; a second review → `PRODUCT_REVIEW_ALREADY_EXISTS` with `details.reviewId` (also under a concurrent double submit — the unique index decides); the 31st author write in 24 h → `PRODUCT_REVIEW_RATE_LIMITED`, counting submits, edits and deletes together (a submit-edit-delete loop hits the cap; one `product_review_author_writes` row per write, inside the write's transaction, after a per-account `pg_advisory_xact_lock` so two concurrent writes of one account cannot both pass at 30 — a concurrency case proves exactly 30 succeed; review S12, re-review N-new-4); an unpaid (`awaiting_payment`) order → `verified = false`, and under `verified_buyers` → `PRODUCT_REVIEW_PURCHASE_REQUIRED` (ruling S2); an approved submit recomputes the product's summary in the same transaction; `product_review.update` re-evaluates verification with cut-off = the edit time and status (an approved review under `manual` returns to `pending`), clears `redacted_*`, honours `expectedVersion`; `product_review.delete` removes the row and recomputes; each emits its event after commit and records names-only state (sentinels); the rating value never appears in state
- [ ] T040 [P] [US1] Write failing contract tests `backend/test/contract/product_reviews/customer-routes.contract.test.ts`: every customer route answers 401 without a session (there is no anonymous submission path); `POST /api/v1/product-reviews` 201 shape; unavailable product → `404 PRODUCT_NOT_FOUND` identical to unknown; `channel_enabled = false` → `404 PRODUCT_REVIEWS_NOT_OFFERED`; eligibility reasons, with `wouldBeVerified` computed on a `verified_buyers` channel and `null` on a `signed_in` one (no orders query made — review S13); `PATCH` and `DELETE` answer `429 PRODUCT_REVIEW_RATE_LIMITED` once the shared cap is reached; `GET /api/v1/me/product-reviews` lists only own reviews across channels with `rejectionReason` and never `internalNote`; `PATCH` / `DELETE` of another customer's review → 404 indistinguishable from missing; `VERSION_CONFLICT`; 503 `MODULE_DISABLED` while off
- [ ] T041 [P] [US1] Write failing contract tests `backend/test/contract/product_reviews/public-routes.contract.test.ts`: `GET /api/v1/product-reviews/products/:id` returns approved only, newest first, page-language first under `all`, no ids of people anywhere in the body (deep scan), correct `pageCount`; summary equals the listable set (FR-033); `statementPolicy` and `moderationMode` answered (the policy cases are T066a's); `GET …/summaries` answers only available products with reviews and nothing for unavailable ids; both empty when `channel_enabled` or `listing_stars` is off; 503 while off
- [ ] T042 [US1] Write failing cross-channel and cross-tenant integration tests `backend/test/integration/product_reviews/scoping.test.ts`: a review on channel A is absent on B (`own`) and present on B when both are `shared`; an `own` channel never sees a `shared` channel's reviews; a request whose channel does not resolve fails closed; the public read's projection carries no account/organisation id; a customer of B cannot read, edit or delete A's review (404)

### Implementation

- [ ] T043 [US1] Implement `packages/modules/product_reviews/src/backend/services/moderation-rules.ts` (T037 green)
- [ ] T044 [US1] Implement `packages/modules/product_reviews/src/backend/services/review-scope.ts`; add the settings `channel_enabled`, `submission_policy`, `moderation_mode`, `channel_pool`, `language_display`, `page_size`, `blocked_terms` to the manifest with `settingLabels.*` in both bundles (≤ 120-character descriptions) (T038 green)
- [ ] T045 [US1] Implement `packages/modules/product_reviews/src/backend/commands/review-submission.command.ts` and `src/backend/services/author-review.service.ts` (eligibility with `wouldBeVerified` from T036b, rate limit, display-name default "First L.") (T039 green)
- [ ] T046 [US1] Implement `packages/modules/product_reviews/src/backend/services/public-review-read.service.ts` (one `PRODUCT_REVIEWS_PUBLIC_READ_REASON` constant for `withSystemScope`, availability through `catalogProductAvailabilityPort.filterAvailable` with `productAudienceOf(request)`), `src/backend/routes.public.ts` and `src/backend/routes.customer.ts` registered in `ctx.routes`; declare `PRODUCT_REVIEW_NOT_FOUND`, `PRODUCT_REVIEW_ALREADY_EXISTS`, `PRODUCT_REVIEW_PURCHASE_REQUIRED`, `PRODUCT_REVIEW_RATE_LIMITED`, `PRODUCT_REVIEWS_NOT_OFFERED` (errors.ts, manifest `errorCodes`, `errors.<CODE>` in both bundles, `MINTED_ERROR_CODES`) (T040, T041, T042 green)

## Phase 9: User Story 2 — an operator moderates reviews (Priority: P1) — PR B

**Goal**: FR-020 – FR-026.
**Independent test**: spec US2.

### Tests first

- [ ] T047 [P] [US2] Write failing Command tests `packages/modules/product_reviews/src/backend/commands/review-moderation.command.test.ts`: `approve`, `reject` (reason required — a missing reason is refused by the schema; `other` without an internal note → `PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED`; the internal note kept off the audit state; open reports closed and `open_report_count` zeroed), `reply_set` / `reply_remove`, `reports_dismiss`, `remove`; `expectedVersion` → `VERSION_CONFLICT`; approving an approved review answers the row and records nothing; invalid transitions → `PRODUCT_REVIEW_INVALID_TRANSITION`; every change of the approved set recomputes the summary in the same transaction; events after commit; sentinel tests and `PRODUCT_REVIEW_AUDIT_KEYS` for every Command
- [ ] T048 [P] [US2] Write failing contract tests `backend/test/contract/product_reviews/admin-routes.contract.test.ts`: `product_reviews:read` for GETs and `product_reviews:moderate` for writes (403 otherwise, before validation); list filters and sorts of `contracts/admin-api.md`; with `status = pending`, a `rating` filter or a `rating_*` sort → `400 VALIDATION_FAILED`, and `oldestPendingAt` answered (review S7); summaries carry `rejectedDistribution` (FR-028); with `product_visibility_rules` present and a narrowed administrator, the list, summaries, detail and writes see only visible products (an invisible product's review → 404, a bulk id fails `PRODUCT_REVIEW_NOT_FOUND`), and with it absent the list is unrestricted (review S8); detail with reports by reason only; bulk-moderate answers `{ succeeded, failed }` with one Command per id and a failure isolated; a scoped admin gets 404 for an out-of-reach or authorless review; summaries per writing channel; 503 while off
- [ ] T049 [P] [US2] Write failing unit tests `packages/modules/product_reviews/src/backend/services/pending-notifier.test.ts`: on `submitted` with status `pending` (and `status_changed` to `pending`) records one `all_admins` notification with `titleMessage`/`bodyMessage` keys, the English fallback sentence, product name, channel name and the oldest pending age only (no review text); a second trigger for the same review within 24 hours records nothing and sets nothing (`pending_notified_at`, review S12); does nothing when `notify_pending` is off; asks `effectiveState.isPresent('admin_notifications')` **before** resolving the port and never catches its refusal
- [ ] T050 [P] [US2] Write a failing unit test `packages/modules/product_reviews/src/backend/services/storefront-revalidation.test.ts`: each of the module's events drops `product_reviews:product:<id>` and `product_reviews:summaries` through the injected revalidator; so do the reply set and remove, erasure (each touched product) and import (each touched product, once per batch), each called by its service after `commandBus.run` returns (a Command has no after-commit step); the maintenance run drops `product_reviews:all` when the stored settings fingerprint differs from the current one or is missing, and not when it matches (re-review N-new-6); a `settings.value_changed` for one of the module's channel settings drops `product_reviews:all` and the summaries tag, and one for a foreign setting drops nothing (review S6, FR-039); a revalidator failure does not fail anything
- [ ] T047a [P] [US2] Write failing Command tests `packages/modules/product_reviews/src/backend/commands/review-redaction.command.test.ts` (FR-027, owner ruling OQ-2): `product_review.redact` replaces title, body and/or display name, sets `redacted_at`, `redacted_by_admin_user_id`, `redaction_reason`; leaves rating, status and verification untouched; works on an authorless (imported or anonymised) review; recomputes the summary's `text_review_count` when title and body become empty; refuses a body with `rating` (strict schema) and `other` without a note; `expectedVersion`; emits `product_review.redacted.v1`; **the audit entry, asserted both ways**: present — `actorAdminUserId` = the acting administrator, the entry time, `stateAfter.redactedAt`, `stateAfter.redactionReason`, `stateAfter.changedFields` (sorted names), the review id; absent — the original and the new title, body and display name, and the internal note (`expectNoAuditValues` over sentinels for all five); **the original never survives**: with a sentinel original (`'S215-PHONE-600100200'`) the audit entry's state, the emitted event, every log line captured during the run and the review row hold no trace of it, and the module has no table that could (a test listing the module's entities asserts no history/value-store entity exists); an author edit afterwards clears `redacted_*`
- [ ] T047b [P] [US2] Write failing tests for re-verification (FR-019, research R-5a): `packages/modules/product_reviews/src/backend/commands/review-reverify.command.test.ts` — `product_review.reverify` re-runs verification with the review's `authored_at` cut-off; verified → unverified when the verifying order is now fully returned, refunded, cancelled, or its payment failed; unverified → verified when an order of the author's reach became `paid` (ruling S2, grant direction); verified moves to another qualifying older order; re-verification uses the review's **stored** `customer_account_id` and `organization_id` with today's visibility rule — an author who moved organisation keeps only orders of the stored organisation that they may still read, and an author who lost `orders.view_organization` loses a colleague's order (one case each; review S14, FR-019); the status never changes (also under `auto_approve_verified`); a change recomputes `verified_count` in the same transaction and emits `product_review.verification_changed.v1`, no change records nothing; imported (`source`) and anonymised reviews are skipped; system actor, names-only state. And `src/backend/services/reverify-subscribers.test.ts` — revoke: `order.cancelled.v1`, `payment.failed.v1`, `payment.refunded.v1`, `return.refund.settled.v1` and `order.payment_status_changed.v1` with `to` not `paid`/`deferred` each select reviews by `verified_order_id`; grant: `payment.received.v1` and `order.payment_status_changed.v1` with `to` `paid` or `deferred` select the unverified storefront reviews of the order's organisation on the order's products written no earlier than placement, reading the order only through `orderReadPort.findById` and `listItems`; every subscriber ignores a payload without a string `orderId` (and `return.refund.settled.v1` with `orderId: null`) and runs one Command per review under `enterSystemScope` with a named reason (contracts/ports-and-events.md §1c)
- [ ] T047c [P] [US2] Extend `packages/modules/product_reviews/src/backend/workers/product-reviews-maintenance.test.ts` (failing): the run re-checks `order`-verified reviews with `verified_returns_checked = false` once `returns` is present, `order`-verified reviews whose `verified_checked_at` is older than 30 days, and unverified storefront reviews written in the last 90 days (the grant direction — this is what covers an order stuck in `awaiting_payment` that is paid without an event this module saw, ruling S2), through `product_review.reverify`; **each** of the two passes is bounded — at most 5 000 reviews per run, oldest `verified_checked_at` first (a never-checked review first), with a case proving the unverified pass stops at the bound and resumes the next run (FR-019, SC-011; re-review N-new-7)

### Implementation

- [ ] T051 [US2] Implement `packages/modules/product_reviews/src/backend/commands/review-moderation.command.ts` (T047 green)
- [ ] T052 [US2] Implement `packages/modules/product_reviews/src/backend/services/admin-review.service.ts` and `src/backend/routes.admin.ts` (gates as `preHandler`); add `permissions` (`product_reviews:read`, `:moderate` with `requires`) to the manifest and `adminRoles.permission.*` labels to both bundles; declare `PRODUCT_REVIEW_INVALID_TRANSITION` and `PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED`; add the `nonBindingDependencies` entry for `product_visibility_rules` / `adminProductVisibilityPort` (`degrades-without`), asking presence before resolving it; run `pnpm --filter backend exec vitest run test/contract/admin_users/permission-inventory.test.ts` (T048 green)
- [ ] T053 [US2] Implement `packages/modules/product_reviews/src/backend/services/pending-notifier.ts` and its `ctx.subscribe` registrations; add `pending_notified_at` handling, the setting `notify_pending` and the `nonBindingDependencies` entry for `admin_notifications` / `adminNotificationRecordPort` (`degrades-without`, `whenAbsent` sentence); `check:port-dependencies`, `check:port-catches` (T049 green)
- [ ] T054 [US2] Register `productReviewsStorefrontRevalidator` (`StorefrontRevalidator` over `STOREFRONT_BASE_URL` / `REVALIDATE_SECRET`, the `forms` shape) its own-event `ctx.subscribe` registrations, the `settings.value_changed` subscription and the post-`commandBus.run` revalidation calls of reply, erasure and import, and the maintenance run's settings-fingerprint check in `packages/modules/product_reviews/src/backend/index.ts` (T050 green)
- [ ] T051a [US2] Implement `packages/modules/product_reviews/src/backend/commands/review-redaction.command.ts` and `PUT /api/v1/admin/product-reviews/:id/content` in `routes.admin.ts` (`product_reviews:moderate`); extend T048 with the redaction route's 403/404/422 cases first (T047a green)
- [ ] T051b [US2] Implement `packages/modules/product_reviews/src/backend/commands/review-reverify.command.ts`, `src/backend/services/reverify-subscribers.ts` and their three `ctx.subscribe` registrations; add the `verification_changed` and `redacted` events to the revalidation subscriber (extend T050 first); `check:subscribe-seam` (T047b green)
- [ ] T051c [US2] Add the re-check pass to `product-reviews-maintenance` (T047c green)

### Admin UI

- [ ] T055 [P] [US2] Write failing admin tests in `packages/modules/product_reviews/src/admin/pages/ProductReviewsPage.test.tsx` and `src/admin/components/ReviewDrawer.test.tsx` (recreate `tsconfig.ui.test.json` from `packages/modules/forms/` and re-run `manifests:generate`): default *Pending* tab oldest first, with no rating filter and no rating sort offered on it and the oldest pending age in its header; on another tab with a rating filter **or a `rating_asc` / `rating_desc` sort** active the bulk *Reject* action is disabled with its hint, and enabled again when both are cleared (review S7, re-review); the product tab shows the rejected-rating distribution beside the approved one (FR-028); filters; selection and bulk approve/reject with per-row failure display; drawer shows product, channel, language, display name, customer link, verification basis and verifying-order link and last check, *Edited by the shop* with reason, reports by reason, internal note; the reject dialog requires a reason and, for *Other*, a note, and offers no rating-based choice; bulk reject acts on selected rows only (no "select all matching"); the *Edit text* (redaction) form has no rating field and confirms that the original is not kept; write controls absent without `product_reviews:moderate`; delete asks for confirmation; enum labels through `defineEnumLabels` in both languages
- [ ] T056 [US2] Implement `packages/modules/product_reviews/src/admin/api/product-reviews-client.ts`, `src/admin/lib/labels.ts`, `src/admin/components/{ReviewDrawer,RatingStars}.tsx` (reuse an `admin-kit` rating display if T001 e found one), `src/admin/pages/{ProductReviewsPage,ReportedReviewsPage}.tsx`, routes and sidebar entries in `src/admin/index.ts`, all copy in both bundles; run `pnpm --filter backend run i18n:hardcoded` and `check:text-budget` (T055 green)
- [ ] T057 [US2] Add the palette actions `open-product-reviews` and `open-reported-product-reviews` to the manifest (`contracts/admin-surfaces.md` §1) with `actions.*` keys and `keywordsKey` Polish words in both bundles; add `Star` / `Flag` to `KnownIconNameSchema` in `packages/contracts/src/admin-actions.ts` and `admin/src/lib/admin-actions/icon-map.ts` if T001 d found them absent; run `registered-bundles-shape.test.ts`, `pnpm --filter backend run check:action-route-permissions`, `pnpm --filter admin exec vitest run test/unit/palette-coverage.test.ts`
- [ ] T058 [P] [US2] Write failing tests for the contributed record tabs: `packages/modules/product_reviews/src/admin/components/ProductReviewsTab.test.tsx` (per-channel summary table, the product's reviews with the same actions, immediate writes stated) and `CustomerReviewsTab.test.tsx`; plus a host-side case proving the contributions render in `product.editor.tabs` and `customer.detail.tabs` with ids `product_reviews.reviews` and are absent while the module is off (`specs/197-universal-record-tabs/` RT14 test-only contributor pattern)
- [ ] T059 [US2] Implement and register the two tab contributions in `packages/modules/product_reviews/src/admin/index.ts` (T058 green); `composer:generate`

## Phase 10: PR B close-out

- [ ] T060 [US8] Extend `backend/test/integration/product_reviews/off-state.test.ts` and add `packages/modules/product_reviews/src/admin/off-state.test.tsx`: every public, customer and admin route answers 503 `MODULE_DISABLED` while off; no sidebar entry, palette action, record tab or settings group; settings not editable; all restored after switching on
- [ ] T061 Extend the docs page (EN + PL, cache pins): writing reviews; verified purchase — the rule (orders the author may read, paid or on deferred payment terms, not cancelled, not refunded as a whole, not fully returned; an order awaiting payment or whose payment failed does not count, ruling S2), its re-evaluation in both directions, the `returns`-absent degrade and why a complaint settled with money keeps the badge (ruling OQ-7); moderation modes, blocked terms, the required rejection reasons, why the *Pending* queue has no rating filter and bulk reject is off while filtering by rating (review S7); **the legal warning (FR-095)**: under Directive (EU) 2019/2161 as implemented in Polish law (UOKiK) rejecting, hiding or redacting reviews because they are negative is a misleading practice, rejection only on a listed reason, redaction only to remove personal data or offensive words and never to change the meaning, and that redaction keeps no copy; anonymisation (review kept as *Anonymous customer*); channel pools and language display, permissions, the admin queue and tabs; `check:module-docs`, `check:docs-translations`
- [ ] T062 Changesets: `mod-product-reviews` minor, `contracts` minor (schemas, error codes, `OrderReadPort` method, the returns event type, icons), `mod-orders` minor, `mod-returns` minor; regenerate and commit artefacts (`composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`)
- [ ] T063 Verify as T032, plus `pnpm --filter '!backend' run test` (orders, returns, contracts, the module's UI tests) and `pnpm --filter admin exec vitest run`

---

# PR C — Storefront (US1 UI, US3, US5)

Branch `feat/215-c-product-reviews-storefront`, after B. Changesets: `mod-product-reviews` minor
(reports), `contracts` minor if schemas change; the storefront is an application.

## Phase 11: User Story 5 — abuse reports, backend (Priority: P2)

- [ ] T064 [P] [US5] Write failing Command tests `packages/modules/product_reviews/src/backend/commands/review-report.command.test.ts`: `product_review.report` writes one report per shopper and review (a repeat writes nothing), increments `open_report_count`, refuses the author (`PRODUCT_REVIEW_OWN_REVIEW`), refuses a non-approved or out-of-channel review as not found; names-only state with sentinels
- [ ] T065 [P] [US5] Write failing contract tests `backend/test/contract/product_reviews/report-route.contract.test.ts`: `POST /api/v1/product-reviews/:id/reports` 401 anonymous, 204 first and repeat, 404 for a review not visible on the channel, 422 for the author, 503 while off
- [ ] T066 [US5] Implement `packages/modules/product_reviews/src/backend/commands/review-report.command.ts` and the route in `routes.customer.ts`; declare `PRODUCT_REVIEW_OWN_REVIEW` (T064, T065 green)
- [ ] T066a [P] [US9] Write failing tests for the verification statement setting (FR-090, research R-27): a manifest case for `product_reviews.verification_statement` (per channel, `json`, default `{}`, extend T003's list); a settings-validator unit test `packages/modules/product_reviews/src/backend/services/verification-statement.test.ts` (accepts `{ "pl-PL": "…" }`, refuses a non-object, a non-string value, a text over 1 000 characters, a key that is not a language-code shape; a stored invalid value reads as `{}`); and a public-route contract case: `verificationStatement` is the operator text for the page language by primary-language match, `null` for a language without one, `null` with `offered: false`; and public reviews carry `verification`, `imported`, `editedByShop` per FR-092 for the four kinds (order, source, imported-none, none — the last rendered *Not verified*) and a redacted one; **`statementPolicy` (review B1)**: an `own` pool on a `verified_buyers` channel with only verified or imported reviews → `verified_buyers`; a `shared` pool joining a `verified_buyers` and a `signed_in` channel → `signed_in` even when every visible review is verified; a channel switched from `signed_in` to `verified_buyers` that still shows an unverified storefront review → `signed_in`, and `verified_buyers` once that review is deleted or verified (the summary's `unverified_storefront_count` falls to zero)
- [ ] T066b [US9] Implement the setting, its validator registration and labels in both bundles, the `verificationStatement` and `statementPolicy` resolution in `public-review-read.service.ts` and the marker projection (T066a green)

## Phase 12: User Stories 3 and 9 — reviews on the product page, listings, structured data, verification statement and markers (Priority: P1)

**Goal**: FR-030 – FR-039 and FR-090 – FR-093 on the reference storefront.
**Independent test**: spec US3 and US9.

### Tests first

- [ ] T067 [P] [US3] Write failing unit tests `storefront/lib/seo/product-reviews-json-ld.test.ts` for `withProductReviewsJsonLd` (`contracts/storefront-rendering.md` §3): unchanged for `null`, zero reviews, or a non-`Product` object; `aggregateRating` values equal the summary (one decimal), `reviewCount` omitted when no text reviews; `review` has the page's reviews that have a display name, an anonymous review counted in `aggregateRating` but absent from `review`, and `review` omitted when every review on the page is anonymous (review N10, FR-038); input object not mutated; the result serialised through `JsonLd` escapes `</script>` in a review body
- [ ] T068 [P] [US3] Write failing component tests `storefront/test/reviews/product-reviews-section.test.tsx`: summary with distribution and text equivalents; list markup (`article`, `h3`, `time datetime`, star `aria-label`), body escaped with line breaks and no anchors for URLs; language label only for another language; each verification marker of FR-092 and *Edited by the shop*; shop reply; the verification statement above the list — the operator text when given, else the built-in default for `statementPolicy` in en-US and pl-PL — also with zero reviews (SC-009); a storefront review without a basis shows *Not verified* (review B1); the inline summary near the title links to `#reviews`; pagination links `?reviewsPage=N#reviews`; *Sign in to write a review* for an anonymous viewer; nothing rendered when `offered` is false
- [ ] T068a [P] [US9] Write a failing test `storefront/test/reviews/verification-statement.test.tsx` and compose the built-in statements from `PRODUCT_REVIEW_VERIFICATION_RULE` (`contracts/storefront-rendering.md` §6): for both policies, all three moderation modes and both languages (en-US, pl-PL), the rendered statement contains exactly one clause per `excludes` and per `keeps` term (`statement.rule.<list>.<term>` keys exist in both catalogues, a term without a key fails, a key without a term fails), exactly the moderation clause of the given mode (`statement.moderation.<mode>`), the *Not verified* clause, and one reason label per `PRODUCT_REVIEW_REJECTION_REASONS` code, `other` included (`statement.reason.<code>`); the English text names the complaint-with-goods-kept case as keeping the badge, an unpaid or failed-payment order as not counting, deferred payment as counting from placement, and organisation orders (FR-091, SC-009, rulings OQ-7, S2; review S1)
- [ ] T069 [P] [US3] Write a failing SSR test `storefront/test/reviews/pdp-reviews.ssr.test.tsx` over the PDP route with a mocked backend: with the module present and reviews, the HTML holds the inline summary, the section and one `Product` JSON-LD with `aggregateRating.ratingCount` equal to the stated count; `?reviewsPage=2` renders page 2 and its JSON-LD lists page 2's reviews, the canonical unchanged; with the module absent no reviews request is made and the HTML has no review markup and no `aggregateRating`; with zero reviews no `aggregateRating`
- [ ] T070 [P] [US3] Write a failing test `storefront/test/reviews/product-card-rating.test.tsx`: `ProductCard` renders stars and count with a `rating` prop and nothing without; the stars and count are one link whose `href` is the product URL with `#reviews` (review S16, FR-037); and a listing-route test that one summaries request is made per page (only when present) and its results are passed to the cards

### Implementation

- [ ] T071 [US3] Implement `storefront/lib/api/product-reviews.ts` (public page and summaries reads tagged with `PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS`, session reads `no-store`) and `storefront/lib/i18n/messages/reviews.ts` (`defineMessages`, `en-US` + `pl-PL`, including the two built-in statements and the four marker labels of `contracts/storefront-rendering.md` §6)
- [ ] T072 [US3] Implement `storefront/lib/seo/product-reviews-json-ld.ts` (T067 green)
- [ ] T073 [US3] Implement `storefront/components/reviews/{RatingStars,RatingSummary,RatingSummaryInline,ProductReviewsSection,ReviewItem,ReviewsPagination}.tsx` (UX laws: `.claude/skills/ux-laws/SKILL.md`; WCAG 2.2 AA) (T068 green)
- [ ] T074 [US3] Wire `storefront/app/(catalog)/p/[slug]/page.tsx`: fetch only when `modules.isPresent('product_reviews')`, read `reviewsPage` through `storefront/lib/url-typed-values.ts`, render the inline summary and the section, and pass the JSON-LD through `withProductReviewsJsonLd`; leave `seo.ts` unchanged (research R-12 §4) (T069 green)
- [ ] T075 [US3] Add the optional `rating` prop to `storefront/components/ProductCard.tsx` and the batched summaries fetch to the listing routes under `storefront/app/(catalog)/{c/[slug],catalog,search}/`; add the setting `listing_stars` to the manifest with labels (T070 green)
- [ ] T076 [US3] Run `pnpm --filter backend run i18n:hardcoded` (storefront walk) and `pnpm -r run typecheck` (the `defineMessages` parity); run the storefront conformance suite and record that the PDP's declared types still pass

## Phase 13: User Story 1 — the write UI and the account area (Priority: P1)

- [ ] T077 [P] [US1] Write failing tests `storefront/test/reviews/review-form.test.tsx`: the form posts through a server action without JavaScript; star radios in a `fieldset` with labels; counters; each error code maps to a catalogue message and an unknown code to the generic failure; success text differs for `pending` and `approved`; focus moves to the status message; `already_reviewed` shows the edit link, `purchase_required` the explanation; the *Shown publicly as: …* hint shows the typed name and the *Anonymous customer* label when the field is emptied (review N11, FR-011)
- [ ] T078 [US1] Implement `storefront/components/reviews/ReviewForm.tsx`, its server actions and the eligibility read; mount it in the section for signed-in viewers (T077 green)
- [ ] T079 [P] [US1] Write failing tests `storefront/test/reviews/account-reviews.test.tsx`: `/account/reviews` lists own reviews with status, rejection-reason label and reply; edit reuses the form; delete confirms; the layout answers not-found while the module is off; the account navigation entry exists only while present
- [ ] T080 [US1] Implement `storefront/app/(account)/account/reviews/{layout.tsx,page.tsx}` (*WL-1*, research R-32 D10: under the `account` segment, so it serves `/account/reviews` and adds no top-level segment) (`requireModulePresent('product_reviews')`) and the navigation entry in `storefront/app/(account)/layout.tsx` (T079 green)
- [ ] T081 [P] [US5] Write failing tests `storefront/test/reviews/report-review.test.tsx` and implement `storefront/components/reviews/ReportReviewButton.tsx` (signed-in non-authors only, reason select, thank-you state)

## Phase 14: PR C close-out

- [ ] T082 [US8] Write `storefront/test/reviews/off-state.test.tsx`: with the module absent the PDP, listings and account render no review element and make no reviews request, and `/account/reviews` is not found; present again → all back
- [ ] T083 Extend the docs (EN + PL, pins): what shoppers see, structured data and Google's rules (rating only where reviews are visible, never on the organisation), the verification statement — the built-in texts, how to override them per channel and language, and that the operator is answerable for a custom text being true (FR-095) — and the four markers, listing stars, the custom-storefront note (call the public API and merge the JSON-LD); `check:module-docs`, `check:docs-translations`
- [ ] T084 Changesets (`mod-product-reviews` minor; `contracts` if changed); verify as T063 plus `pnpm --filter storefront exec vitest run test/reviews`, `pnpm --filter storefront run build`; record a manual Google Rich Results test of a staging PDP (SC-004) in the PR description

---

# PR D — Import and export (US4)

Branch `feat/215-d-product-reviews-import`, after B (independent of C and E). Changesets:
`mod-product-reviews` minor, `contracts` minor, `mod-import-export` minor.

## Phase 15: User Story 4 — import historical reviews (Priority: P2)

### Tests first

- [ ] T085 [P] [US4] Write failing type/shape tests in `packages/contracts/src/product-reviews.test.ts` for `ProductReviewImportRow`, `ProductReviewImportReport` and the `productReviewImportPort` container name marker (`contracts/ports-and-events.md` §2); implement them and build contracts
- [ ] T086 [P] [US4] Write failing integration tests `backend/test/integration/product_reviews/review-import.test.ts` for `ReviewImportService.importBatch`: every refusal of `contracts/import-csv.md` §1 with its reason and 0-based index; a variant SKU resolves to its product; a language the channel does not offer is refused; dry run writes nothing and answers the same report; a write runs one `product_review.import` Command per ≤ 500 rows with counts-only state (sentinels); `(source, external_id)` duplicates are skipped and counted (also within one file); a row without `source` or `external_id` is refused (review S11); a row `source = endora` whose `external_id` is an existing review's id is a duplicate, so an export re-imported into the same instance creates nothing; a `rejected` row gets reason `other` and the system note *"Rejected in the source system; imported."* (review N6); `verified_at_source = true` without `source`/`external_id` is refused with its own message, and the Command's state counts `verifiedAtSource` and `notVerified` rows (review S10); touched products recomputed in ascending `product_id` order and revalidated after commit; original `created_at` kept; imported rows authorless with `source = 'import'`; `verified_at_source = true` → `verified`, basis `source`, no `verified_order_id`, never passed to the verification service; empty or `false` → unverified; an empty `author_name` → `display_name` null (owner ruling OQ-1); summaries of touched products recomputed; `exportRows()` round-trips
- [ ] T087 [P] [US4] Write failing tests `packages/modules/import_export/src/backend/services/adapters/product-reviews.adapter.test.ts`: header, `owners: ['product_reviews', 'catalog']`, `exportPermission: 'product_reviews:read'`, `importPermission: 'product_reviews:import'`, `refusedToNarrowedProductScopes: true` (review S8), column-level refusals raised in the adapter (rating not a number, missing required column, `verified_at_source` not `true`/`false`, the revision-1 header `verified` refused with a hint naming `verified_at_source`), rows handed to the port with `dryRun`, export rows guarded by the shared `csvCell`

### Implementation

- [ ] T088 [US4] Implement `packages/modules/product_reviews/src/backend/services/review-import.service.ts` and `src/backend/commands/review-import.command.ts`; publish `ctx.di.providePort('productReviewImportPort', …)` (T086 green)
- [ ] T089 [US4] Implement `packages/modules/import_export/src/backend/services/adapters/product-reviews.adapter.ts`, add it to `ImportExportService`'s adapter table with `lazyPort<ProductReviewImportPort>(ctx, 'productReviewImportPort')`, add the `nonBindingDependencies` entry (`degrades-without`, `whenAbsent`) to `packages/modules/import_export/src/manifest.ts` and the entity label to its bundles; `check:port-dependencies`, `check:port-catches` (T087 green)
- [ ] T090 [US4] Add `product_reviews:import` (`requires: ['product_reviews:read']`) to the manifest with labels; run the permission inventory
- [ ] T091 [US4] Write and pass a failing contract test `backend/test/contract/product_reviews/import-centre.contract.test.ts` through the centre's routes: the entity is listed only while both owners are present; import offered only with `product_reviews:import`; a dry run of `packages/modules/product_reviews/src/backend/fixtures/product-reviews-sample.csv` reports its deliberate bad rows with spreadsheet row numbers; a second import creates nothing; while `product_reviews` is off the entity is an unknown slug
- [ ] T091a [US4] Write and pass a failing contract test `backend/test/contract/product_reviews/import-scope.contract.test.ts` (reviews S8, S9; `contracts/import-csv.md`): an administrator with narrowed product visibility is refused `403` on import and export; an organisation-scoped administrator's export holds only reviews of the organisations they reach and no authorless row; an organisation-scoped administrator's import is refused `403 PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY` before any row is read; declare that code

## Phase 16: PR D close-out

- [ ] T092 Write `packages/modules/product_reviews/docs/product-reviews/import.md` (EN) — columns (`source` and `external_id` required), dry run, idempotency, who may import and export (reviews S8, S9), the `verified_at_source` evidence warning (FR-095, review S10), the Magento 2 mapping table and example query of `contracts/import-csv.md` §2, notes for Shopware/WooCommerce/Trustpilot exports (column mapping only) — and its Polish translation with pin; link it from the module page; `check:module-docs`, `check:docs-translations`
- [ ] T093 Changesets (`mod-product-reviews`, `contracts`, `mod-import-export`, all minor); regenerate artefacts; verify as T063

---

# PR R — The communication-consent register in `customer_accounts` (US6 consent storage; owner ruling S4)

Branch `feat/215-r-communication-consents`, independent of A–D, **merged before PR E** (research R-26,
R-31). Contract: `contracts/communication-consents.md`. It changes only `customer_accounts`,
`contracts` and the storefront; it never names `product_reviews`. Changesets:
`@endora-commerce/mod-customer-accounts` minor (its own, with an upgrade note: one new table, four
new routes — the fourth, the read-only link check, from amendment WL-1), `@endora-commerce/contracts` minor. The newsletter consents are **not** migrated (#2690).
Former tasks T094a, T098a and T102a are withdrawn: the consent table, its Commands and the
`ungatedRoutes` documentation widening no longer exist.

**Amendment WL-1 (owner ruling of 2026-12-17; FR-068, FR-069; research R-32; contract §3, §7, §9).**
An unusable withdrawal link lands on *This link no longer works*, with a sign-in path to the account
consent list. New tasks T122–T124, T126–T128 here and T125 in PR E; T114, T118 and T119 are amended in
place where they said otherwise (marked *WL-1*).

## Phase R1: Tests first

- [ ] T110 [P] [US6] Write failing contracts tests `packages/contracts/src/communication-consents.test.ts` for the types and Zod schemas of `contracts/communication-consents.md` §1–§3 (purpose-code shape `<moduleId>.<snake_case>`, `source` and `withdrawalSource` enums, `textHash` 64 lowercase hex, token a base64url `cursorSeal` token of bounded length, the list response `.strict()` with `label` nullable and `offered`), and assert that `CommunicationConsentSource` and `CommunicationConsentWithdrawalSource` each carry a parseable D-302 `@extensible unknown values: …` marker (re-review F3; the `check:release-intent` contract-surface reader's grammar), then implement and export them from the barrel
- [ ] T111 [P] [US6] Write a failing migration test `backend/test/integration/customer_accounts/communication-consents-migration.test.ts`: the table of §4 (and no token table), FK to `customer_accounts(id)`, `source` / `withdrawal_source` CHECKs, provenance columns set together, withdrawal columns set together, the partial unique index refusing a second active consent per account and purpose and allowing one per purpose and a new one after withdrawal; and a tenancy case: the entity `@CustomerScoped()`, `check-entity-tenant-classification` green
- [ ] T112 [P] [US6] Write failing unit tests `packages/modules/customer_accounts/src/backend/services/communication-consent-purpose-registry.test.ts`: `register` refuses a code without the contributor's prefix and a duplicate code; **with the contributor off, `resolveText` is never called and `labelMessage` never resolved** (spies assert zero calls) — `state` and `grant` refuse `COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE` and the list answers `label: null` (re-review F1); withdrawal and `activeAmong` never consult presence; an unregistered stored code is treated as off, still withdrawable and listed
- [ ] T113 [P] [US6] Write failing Command tests `packages/modules/customer_accounts/src/backend/commands/communication-consent.commands.test.ts` (real `CommandBus`, recording audit port; FR-064, FR-065): `grant` stores purpose, `granted_at`, source, channel, language, provenance, the text from the purpose's `resolveText` (a spec 206 override included) and its SHA-256 when the caller's `textHash` matches; a stale hash → `COMMUNICATION_CONSENT_TEXT_CHANGED`, nothing written (review S5); a contributor not present → `COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE`; a grant while one is active writes nothing; `withdraw` sets `withdrawn_at` / `withdrawal_source`, nothing active → nothing recorded; a renewed grant is a new row and both stay; names-only audit (`purposeCode`, `source`, `language`, `salesChannelId`, `provenanceKind`, ids) with a sentinel text, **its hash** (re-review F2), token and e-mail absent (`expectNoAuditValues`); `activeAmong` answers exactly the active subset; `withdrawalToken` answers the same token for repeated calls on one consent, `null` with no active consent, a different token after withdraw and re-grant, and stores nothing (re-review N-d1, N-d2); `withdrawalToken` seals with `cursorSeal` under the purpose `customer_accounts.consent-withdrawal.v1` (a token sealed for another purpose does not open), and nothing is stored (re-review K1)
- [ ] T114 [P] [US6] Write failing contract tests `backend/test/contract/customer_accounts/communication-consents.contract.test.ts` (§3): `GET /api/v1/me/communication-consents` and `DELETE …/:purposeCode` answer 401 anonymous, list only the caller's active consents with their stored text, and withdraw with source `account`; `POST /api/v1/communication-consents/withdraw` answers `204` for every token whose MAC verifies — withdrawing (`email_link`) only the consent the token was issued for, and writing nothing for an already withdrawn consent (idempotent `204`); *WL-1*: a deleted row and an **anonymised account** answer `422 COMMUNICATION_CONSENT_LINK_INVALID` and write nothing (one case each; research R-32 D3); a token of a consent withdrawn and then re-granted leaves the new grant active (re-review N-d1) — and `422 COMMUNICATION_CONSENT_LINK_INVALID` for a tampered token, a malformed token, a token sealed for another purpose and a token sealed under a different session key (re-review K1, K2), with no database read before the seal opens (a spy on the repository); under a named system-scope reason; a consent of a purpose whose contributor is **switched off** is listed with `label: null` and its stored text, and is withdrawable by both routes, with no call into the contributor (re-review F1); `offered` is false when no registered purpose's contributor is present
- [ ] T122 [P] [US6] *WL-1* Write failing contract tests in `backend/test/contract/customer_accounts/communication-consents.contract.test.ts` for `POST /api/v1/communication-consents/withdraw/check` (contract §3; FR-068): for each class — malformed body, over-long token, tampered token, a token sealed for `returns.guest-tracking.v1`, a token sealed under a different session key, a token naming a deleted row, a token of an anonymised account — `422 COMMUNICATION_CONSENT_LINK_INVALID` with a body byte-identical across the classes and to `withdraw`'s; an active and an already withdrawn consent → `204`; **no write, no Command, no audit entry** in any case (row and audit-port spies); no database read before the seal opens; `GET` is not routed; the route's rate limit answers `429` past its ceiling; a sentinel token appears in no log line, and the refusal's log line carries the class (`unreadable` / `not_opened` / `no_row`) only
- [ ] T115 [P] [US6] Extend `packages/modules/customer_accounts/src/backend/commands/customer-account-anonymize.command.test.ts` (failing): anonymisation deletes the account's consent rows in the same write and its audit state stays counts-only

## Phase R2: Implementation

- [ ] T116 [US6] Create `CustomerCommunicationConsent` (`@CustomerScoped()`), scaffold `pnpm --filter backend run migration:new -- --module customer_accounts --name communication_consents`, update `package-entities.ts`, `composer:generate`, commit every regenerated artefact (T111 green)
- [ ] T116a [US6] The withdrawal-link seal (re-review K1 and its correction; contract §4). Resolve the platform's `cursorSeal` from the composition (as `returns` does in `packages/modules/returns/src/backend/index.ts`) and wrap it as `consentWithdrawalLinks` with the purpose `customer_accounts.consent-withdrawal.v1`. Tests first, in `packages/modules/customer_accounts/src/backend/services/consent-withdrawal-links.test.ts`: one consent id seals to one token on repeated calls and in two separately composed instances with the same session key (the `start`/`worker` case); a different session key cannot open it; a token sealed for `returns.guest-tracking.v1` does not open here and vice versa; nothing is written to `settings` or any table. No stored key, no boot hook, no `settings` dependency
- [ ] T117 [US6] Implement the purpose registry (`providePort('communicationConsentPurposeRegistry', …)`), `communicationConsentPort`, the Commands `communication_consent.grant` / `.withdraw`, the token derivation and verification (the seal opened — its GCM tag authenticated by `node:crypto` in constant time — **before** any database lookup) and the deletion in the anonymisation Command; declare `COMMUNICATION_CONSENT_TEXT_CHANGED`, `COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE` and `COMMUNICATION_CONSENT_LINK_INVALID` (manifest `errorCodes`, `errors.ts`, both bundles) (T112, T113, T115 green)
- [ ] T118 [US6] Implement the four routes (*WL-1*: the fourth is the check of T126) through `customer_accounts`' `ctx.routes` (T114 green); run the error-code routing ledgers and `check:port-dependencies`
- [ ] T119 [P] [US6] Write failing storefront tests, then implement (re-review K2, K3, N-d3; contract §7): `storefront/app/consent/withdraw/link/route.ts` — `GET ?token=` sets the `consent_withdraw_token` cookie (`HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`, `Max-Age=900`) and answers `303` to the clean withdrawal page built with `localizePath` for the request's URL language state (*WL-1*: only after the read-only check of contract §3 answered `204`, `5xx`, `429` or failed; a `422` goes to T127's page), with `Referrer-Policy: no-referrer` and `Cache-Control: no-store`; a malformed token → `303` with no cookie (*WL-1*: to `/consent/withdraw/invalid`, T124); tested that the `Location` carries no query and that the response renders no HTML (so no analytics tag); **a prefixed-channel test**: `/pl/consent/withdraw/link?token=…` sets a `Path=/` cookie, redirects to `/pl/consent/withdraw`, and the button there withdraws (re-review K3); and `storefront/app/consent/withdraw/page.tsx` — renders without the cookie, mounts no analytics component of its own, and a test with analytics consent granted asserts no URL the tags could read contains the token; one *Withdraw consent* button whose server action reads the cookie, posts the token in the body, deletes the cookie and shows the confirmation on `204`, and (*WL-1*) a `303` to *This link no longer works* on `422 COMMUNICATION_CONSENT_LINK_INVALID` or a missing cookie (one test each, in T124); no withdrawal on page load; copy in en-US and pl-PL; no token echoed; the `token` query parameter masked in the storefront's request logging; **not** conditioned on any module's presence; and `storefront/app/(account)/account/communication-consents/page.tsx` (*WL-1*: under the `account` segment, so it serves `/account/communication-consents`; research R-32 D9) with its account-navigation entry (the caller's active consents with stored text — the label when present, none when `null` — and a *Withdraw* button each; the entry shown only when the list is non-empty or `offered` is true, the page answering always — tested both ways, re-review N-d4), messages in `storefront/lib/i18n/messages/communication-consents.ts`

- [ ] T123 [P] [US6] *WL-1* Write failing return-address tests `storefront/test/consent/withdraw-landing.test.ts` for `storefront/lib/consent/withdraw-landing.ts` (contract §9.3, §9.4; FR-069): `landingAction(false)` → `{ labelKey: 'communicationConsents.withdrawInvalid.signIn', href: '/login?next=%2Faccount%2Fcommunication-consents%23consents' }`, under a prefixed URL state `/pl/login?next=…`; `landingAction(true)` → the `…manage` key and `/account/communication-consents#consents` (prefixed `/pl/…`); `sanitiseNext` keeps `/account/communication-consents#consents` with its fragment; and, as the open-redirect guard of this flow, the sign-in action, the second-step page and the forced set-up page each turn a `next` of `https://evil.example`, `//evil.example`, `/\evil.example`, `/%2F%2Fevil.example`, `/%252F%252Fevil.example` and `/<TAB>/evil.example` into `/account`, while the constant reaches the final `Location` as `/pl/account/communication-consents#consents` after a sign-in under `/pl`; the landing page given `?next=https://evil.example&returnTo=//evil.example` renders the constant href only
- [ ] T124 [P] [US6] *WL-1* Write failing storefront page tests `storefront/test/consent/withdraw-invalid.test.tsx` (contract §7, §9; FR-068, FR-069, SC-013; ux-laws §4, §6), **one test per failure class**, each driving the real entry point with the backend answer that class produces (the backend half is T114 / T122): (1) unreadable — the link route handler given an empty, truncated and over-long token answers `303` to `/consent/withdraw/invalid` with no cookie and no backend call; (2) tampered, (3) sealed under a rotated session key, (4) sealed for another purpose, (5) customer deleted or anonymised — the check answers `422`, the handler answers `303` to the page, no cookie; (6) expired — the withdrawal page's server action with the cookie lapsed and with it absent, and with `withdraw` answering `422` after a valid check, redirects `303` to the page. Then the page itself: `200`; `robots` `noindex, nofollow`; `Cache-Control: private, no-store`; `Referrer-Policy: no-referrer`; the rendered HTML (`renderToString`) **identical** for all six classes; under `/pl/` the Polish copy and a `/pl/login?next=…` action, unprefixed on a channel whose default is not prefixed the default language, and an `Accept-Language: pl` request on a prefixed-default channel answered by the middleware's `307` to `/pl/consent/withdraw/invalid`; signed out one primary action *Sign in to manage e-mail preferences* plus the password-reset text link, signed in one primary action *Manage e-mail preferences* and no sign-in link; no token, class name, account, purpose or e-mail address in the output; a query string ignored. Not link failures: a `5xx`, a `429` and a network error from the check set the cookie and `303` to `/consent/withdraw`; the same from `withdraw` keep the cookie and render `communicationConsents.withdraw.unavailable` in a `role="status"` region present before it has text. Idempotent success: `withdraw` answering `204` for an already withdrawn consent renders the same confirmation as a first withdrawal. The list page: its heading has `id="consents"` and `tabIndex={-1}`, and under `jsdom` the focus island focuses it when the fragment is `#consents` and not otherwise

## Phase R3: PR R close-out

- [ ] T126 [US6] *WL-1* Implement `POST /api/v1/communication-consents/withdraw/check` through `customer_accounts`' `ctx.routes` with the `returns` guest-route rate-limit pattern, the shared verification of `withdraw` (seal first, then the row) without its Command, and the `422` for a token whose row is gone in both routes (T114, T122 green); error-code routing ledgers; `check:port-dependencies`
- [ ] T127 [US6] *WL-1* Implement `storefront/lib/consent/withdraw-landing.ts`, `storefront/app/consent/withdraw/invalid/page.tsx`, the link route handler's check call and its `303` to the page, the withdrawal page's `303` to the page and its *unavailable* state, the move of the list to `storefront/app/(account)/account/communication-consents/page.tsx` with `id="consents"` and its focus island, `consent` in `RESERVED_TOP_LEVEL_SEGMENTS`, and the eight keys of contract §9.5 in `storefront/lib/i18n/messages/communication-consents.ts` (en-US and pl-PL) (T123, T124 green); `check:storefront-indexability`, `check:naming`, `pnpm --filter storefront run typecheck`
- [ ] T120 Extend `packages/modules/customer_accounts/docs/customer_accounts.md` and its Polish translation (with the translation-cache pin): the register, what is stored as proof, withdrawal by link and in the account, that a purpose's consents stay valid while its module is off and apply again when it is on, how a module declares a purpose, the withdrawal links — sealed with the instance's session key, so rotating that key (an operator action on the deployment's environment, which also signs everyone out and voids `returns`' guest links) makes every link already sent land on *This link no longer works* (*WL-1*, detailed by T128), while the account list still withdraws; `check:module-docs`, `check:docs-translations`
- [ ] T128 *WL-1* Extend the same `customer_accounts` docs page, English and Polish (translation-cache pin): what a customer sees when a withdrawal link no longer works (one page, in the e-mail's language, that does not say why), the one-click path through sign-in to *E-mail consents*, which links stop working and when (a session-key rotation voids all of them; a deleted or anonymised account's links), and that a link for a consent already withdrawn confirms again without writing; `check:module-docs`, `check:docs-translations`, `pnpm run check:language`
- [ ] T121 Changesets (`mod-customer-accounts` minor with the upgrade note, `contracts` minor; read `commercial-data.md` first); regenerate artefacts; verify as T032 plus `pnpm --filter storefront exec vitest run test/consent` and the `customer_accounts` package tests

---

# PR E — Review requests with consent (US6)

Branch `feat/215-e-product-reviews-requests`, after B **and R** (independent of C and D). Changesets:
`mod-product-reviews` minor, `contracts` minor. The account toggle and the checkout consent field ship
here; the withdrawal page and the account consent list are PR R's. Owner ruling OQ-3: consent, not
opt-out; owner ruling S4: consent is the register's, read and written only through its port.

## Phase 17: User Story 6 — consent and review-request e-mails (Priority: P3)

### Tests first

- [ ] T094 [US6] Extend `backend/test/integration/product_reviews/migration.test.ts` (failing) for the `requests` table of data-model §4: unique `order_id`, the status/skip-reason CHECKs (`no_consent` allowed, `opted_out` refused), partial index on scheduled rows; no token column
- [ ] T095 [P] [US6] Write failing unit tests `packages/modules/product_reviews/src/backend/services/review-request-scheduler.test.ts` for the `order.status_changed.v1` subscriber: schedules one `product_review_request.schedule` only when `to` equals `request_trigger_status`, `requests_enabled` is on for the payload's channel **and the order's placing customer holds an active consent** — asked of `communicationConsentPort.activeAmong` with purpose `product_reviews.review_requests` (FR-060); without consent nothing is written; a second change of the same order schedules nothing (unique); a malformed payload is dropped; the subscriber only inserts (producer); names-only audit; and a unit test that the contribution boot hook registers the purpose with the module's prefix, its `resolveText` (override-resolved `requestConsent.text`) and label, without a presence probe
- [ ] T096 [P] [US6] Write failing integration tests `backend/test/integration/product_reviews/review-request-sweep.test.ts`: rows claimed with `for update skip locked` (two concurrent sweeps send once); consent withdrawn after scheduling (through the register) → `skipped/no_consent` and nothing sent (SC-012); a consent granted after the request was due still sends (the check is "active now"); cancelled order → `cancelled/order_cancelled`; > 14 days past due → `skipped/late`; no remaining product → `skipped/nothing_to_review`; the e-mail goes through `templateEmailPort.trySend` with code `product_reviews.review_request`, the customer's preferred language, the order's channel, `messageId` = request id, and a withdrawal link to the register's `/consent/withdraw/link?token=…` with the token from `withdrawalToken` for the customer's active consent; the link carries the channel's URL language prefix, built as the e-mail's product links are; products listed are available on the channel and not yet reviewed; presence asked first; bounded to 200 per pass
- [ ] T097 [P] [US6] Write failing contract tests `backend/test/contract/product_reviews/request-consent.contract.test.ts`: `GET`/`POST`/`DELETE /api/v1/me/product-reviews/request-consent` answer 401 anonymous; `GET` answers `offered` and the register's `active`, `text` (en and pl) and `textHash`; `POST` writes through the register (one `communication_consent.grant` entry, purpose `product_reviews.review_requests`, provenance `order` for `checkout`); `POST` with a stale `textHash` → `409 COMMUNICATION_CONSENT_TEXT_CHANGED` and no row; `POST` with `checkout` and someone else's `orderId` → 404 `ORDER_NOT_FOUND`; `POST` while requests are off on the channel → 422 `PRODUCT_REVIEW_REQUESTS_NOT_OFFERED`; `DELETE` withdraws through the register; every route answers 503 while off

### Implementation

- [ ] T098 [US6] Create the `ProductReviewRequest` entity (`@CustomerScoped()`, data-model §4), scaffold `migration:new -- --module product_reviews --name requests`, update `package-entities.ts`, `composer:generate` (T094 green)
- [ ] T099 [US6] Implement `packages/modules/product_reviews/src/backend/services/review-request-scheduler.ts`, the schedule Command and its `ctx.subscribe('order.status_changed.v1', …)`, and the purpose-registration contribution hook with the `requestConsent.text` and `consentPurpose.reviewRequests.label` copy in both module bundles; add the settings `requests_enabled`, `request_trigger_status`, `request_delay_days` with labels, extending T003's list (T095 green)
- [ ] T100 [US6] Implement `packages/modules/product_reviews/src/backend/services/review-request.service.ts`, the send/skip Commands and the `product-reviews-requests` job scheduler (every 15 min, data-less, stable id) attached through `ctx.worker` (T096 green)
- [ ] T101 [US6] Contribute the `product_reviews.review_request` e-mail defaults (subject and body in English and Polish, variables: customer first name, order number, product list with review links, **consent withdrawal link**) from a **contribution-only** boot hook into `emailDefaultsPort` (no presence probe, `module-activation.md` item 3); a unit test asserts the hook registers both languages and that both bodies contain the withdrawal-link variable
- [ ] T102 [US6] Implement the consent routes over `communicationConsentPort` (T097 green) — through `ctx.routes` like every other route, none ungated; declare `PRODUCT_REVIEW_REQUESTS_NOT_OFFERED`; extend the erasure Command (T023) to delete the account's requests (FR-070; consents are deleted by `customer_accounts`' anonymisation, T115), the retention Command (T024) to delete finished requests 180 days after they closed (FR-072), and the merge participant (T027) to re-point `ProductReviewRequest.organizationId`, with their tests extended first
- [ ] T103 [P] [US6] Write failing storefront tests and implement the *Review requests* toggle on `/account/reviews` (`storefront/app/(account)/account/reviews/page.tsx`, research R-32 D10; unticked unless active; on → `POST { source: 'account', textHash }`, off → `DELETE`; the consent text beside it; on `409 COMMUNICATION_CONSENT_TEXT_CHANGED` the new text is shown and the customer asked to confirm again)
- [ ] T103a [P] [US6] Write failing tests `storefront/test/reviews/checkout-consent.test.tsx` and then implement `storefront/components/reviews/ReviewRequestConsentField.tsx` and its mount in `storefront/app/(commerce)/checkout/page.tsx` (research R-29, `contracts/storefront-rendering.md` §7): rendered only when present, signed in and `offered && !active`; the checkbox is unticked, not required, in its own `fieldset`, labelled with the backend's text, separate from the terms and any newsletter box (FR-064); after a successful placement with the box ticked, one `POST /api/v1/me/product-reviews/request-consent` with `{ source: 'checkout', orderId, textHash }`, `textHash` being the hash of the text the checkbox rendered (review S5); unticked → no call; **fail-safe, one test each (FR-066, ruling OQ-8)**: (1) a failing consent call (5xx, network error, 503 `MODULE_DISABLED`, 409 `COMMUNICATION_CONSENT_TEXT_CHANGED`) leaves the confirmation unchanged and the order placed; (2) it is logged once with ids and the error code and without the consent text; (3) afterwards the consent state read answers `active: false` and the account page offers the unticked toggle, through which the buyer can still consent; (4) a backend integration case in `review-request-sweep.test.ts` (T096): an order whose checkout consent was never recorded schedules and sends nothing; a failed placement → no call; with the module absent no consent read is made and no field rendered. No change to `orders`, `placeOrderRequestSchema` or the placement action's order logic

## Phase 18: PR E close-out

- [ ] T104 [US8] Extend the off-state tests: while off no request is scheduled and the sweep sends nothing (jobs left waiting); every consent route of this module answers 503; the storefront renders neither the checkout checkbox nor the account toggle and the checkout makes no consent call; recorded consents stay valid in the register and apply after switching on (the sweep sends on a consent granted before the off period and not withdrawn); after switching on, due requests within the grace window are sent (consent re-checked) and older ones closed as late
- [ ] T104a [US8] Write and pass the off-state test of owner ruling S4 in `backend/test/integration/product_reviews/off-state.test.ts`: with a granted review-request consent and `product_reviews` switched off, **every** route of `product_reviews` answers `503 MODULE_DISABLED` (enumerated from the registered routes, so a route added later is covered — none is exempt), while the register's `POST /api/v1/communication-consents/withdraw` with the e-mail's token answers `204`, sets `withdrawn_at` and `withdrawal_source = 'email_link'` and writes one `communication_consent.withdraw` entry, and the register's account list shows and withdraws another such consent; after switching on, the withdrawn consent stays withdrawn and a consent not withdrawn is active again. Its storefront twin in `storefront/test/reviews/off-state.test.tsx`: with `isPresent('product_reviews')` false, `/consent/withdraw/link?token=…` → `/consent/withdraw` and `/account/communication-consents` render and work; every reviews surface renders nothing
- [ ] T125 [US8] *WL-1* Extend the storefront twin of T104a, `storefront/test/reviews/off-state.test.tsx` (FR-062, FR-068; acceptance scenario 17): with `isPresent('product_reviews')` false, a review-request e-mail's withdrawal link in each failure class of T124 lands on `/consent/withdraw/invalid` with the same output as with the module on, its signed-out action leads through `/login?next=…` to `/account/communication-consents#consents`, and that list renders with the review-request consent (label `null`, stored text) and withdraws it
- [ ] T105 Extend the docs (EN + PL, pins): the checkout consent box is a presence-gated section of the reference checkout, and a generic checkout extension mechanism is tracked in #2681; review requests require the customer's prior consent — cite the Polish Electronic Communications Law (*Prawo komunikacji elektronicznej*, art. 398) as the reason (FR-067); how consent is collected (checkout checkbox, account toggle), that it is stored as proof (time, source, channel, language, text) in the platform's communication-consent register, withdrawal (e-mail link, account — also while the module is off), the trigger status and delay, and that the feature is off by default; `check:module-docs`, `check:docs-translations`
- [ ] T106 Changesets (`mod-product-reviews`, `contracts`); regenerate artefacts; verify as T063 plus the storefront tests touched (`pnpm --filter storefront exec vitest run test/reviews`, `pnpm --filter storefront run build`)

---

# Final phase: Polish and cross-cutting verification (after the last PR)

- [ ] T107 [US8] Consolidated off-state test `backend/test/integration/product_reviews/off-state.test.ts` reaches every surface of FR-080 in one run (API, workers, subscribers, import entity, admin contributions) and its storefront twin `storefront/test/reviews/off-state.test.tsx` covers PDP (statement and markers included), listings, account (consent toggle included), checkout (no consent field, no consent call) and the withdrawal page (the one surface that still renders, ruling S4); both green
- [ ] T108 Walk `quickstart.md` end to end on a fresh `pnpm run setup` database and record the result in the last PR's description
- [ ] T109 Re-check the FR → test table below against the merged tree; any FR without a green test is a defect to fix before closing issue #2671

---

## Dependencies & Execution Order

### Phase dependencies

- PR A (Phases 1–6) has no dependency; Phase 2 blocks Phases 3–5.
- PR B (Phases 7–10) needs A merged; Phase 7 blocks 8 and 9; T045 needs T036 and T036b; T051b needs
  T036a (the `orderId` on the returns event) and T036d (the `order.payment_status_changed.v1` event).
- PR R (T110–T121) is independent of A–D and must be merged before PR E; T095, T096, T097 and T104a
  need T117 and T118.
- T031a blocks the first **release** carrying the package, not any merge.
- PR C (Phases 11–14), PR D (Phases 15–16) and PR E (Phases 17–18) each need B merged and are
  independent of each other.
- The final phase runs after the last of C, D, E.

### Within each story

Tests first and red → entities/migrations → services/Commands → routes → admin/storefront UI →
docs → changesets → verification.

### Parallel opportunities

- Phase 2: T010–T012 entities; T015 and T017 tests.
- Phase 8: T037, T038, T039, T040, T041 in parallel; then T043–T046 in order.
- Phase 7: T035, T035a, T035b, T035c, T035d in parallel.
- Phase 9: T047–T050 and T047a–T047c in parallel; T055 and T058 in parallel.
- Phase 12: T066a, T067–T070 and T068a in parallel.
- Phase R1: T110–T115 in parallel; T119 beside T116–T118; T116a before T117.
- Phase 17: T095, T096, T097 in parallel; T103 and T103a in parallel.
- After B: three developers can take C, D and E.

### Parallel example: User Story 1 tests (PR B)

```text
T037 moderation-rules.test.ts
T038 review-scope.test.ts
T039 review-submission.command.test.ts
T040 customer-routes.contract.test.ts
T041 public-routes.contract.test.ts
```

## Implementation Strategy

### MVP

PR A + PR B + PR C = reviews written, moderated and shown with rich results (US1, US2, US3, US7,
US8). Because the module is installed off, A and B can merge without exposing anything.

### Incremental delivery

1. A — foundation (invisible).
2. B — operators can moderate reviews written through the API; product and customer tabs.
3. C — shoppers see and write reviews; search engines see ratings. **Switch-on point for a shop.**
4. D — migration from Magento and others (often wanted before C goes live on a migrating shop —
   D can be merged before C).
5. R — the communication-consent register in `customer_accounts` (any time; invisible until a
   module registers a purpose).
6. E — review requests, off by default (after R).

## Requirement traceability

| FR | Tests |
| --- | --- |
| FR-001, FR-002 | T003, T028 |
| FR-003, FR-004 | T038, T044, T066a, T075, T099 (settings), T060 (not editable while off) |
| FR-005 | T003 (exact settings list), T037 |
| FR-010 | T040 |
| FR-011 | T033, T039, T077 (*Shown publicly as*) |
| FR-012, FR-013 | T035, T035b, T035c, T039 |
| FR-014, FR-015, FR-016 | T039, T040 (FR-016: submit, edit and delete counted together) |
| FR-017 | T037, T039 |
| FR-018 | T039, T040, T079 |
| FR-019 | T035a, T035d, T047b (both directions; stored attribution), T047c |
| FR-020 – FR-023 | T047, T048 (no rating filter/sort on pending), T055 (bulk reject off under a rating filter) |
| FR-024 | T015, T021, T039, T047, T047a, T047b, T064, T086, T095, T113 (sentinels) |
| FR-025 | T049 (once per review per day, oldest pending age) |
| FR-026 | T058 |
| FR-027 | T047a (audit present and absent), T048, T055 |
| FR-028 | T048, T055 |
| FR-030 – FR-034 | T038, T041, T042, T066a |
| FR-035, FR-036 | T068, T069 |
| FR-037 | T041, T068 (inline summary → `#reviews`), T070 (tile → `#reviews`) |
| FR-038 | T067 (anonymous reviews not listed), T069 |
| FR-039 | T050 (reply, erasure, import, settings changes included) |
| FR-040, FR-041 | T064, T065, T081 |
| FR-050 – FR-054 | T086, T087, T091, T091a |
| FR-055 | T092 |
| FR-060, FR-061, FR-063 | T095, T096, T097, T101, T103 |
| FR-062 | T097, T114, T116a, T119, T104a (withdrawal through the register while reviews is off) |
| FR-064 – FR-066 | T096, T097, T103, T103a, T110, T111, T113 (text hash), T114 |
| FR-067 | T105 |
| FR-068 | T114, T122, T124, T125 (with `product_reviews` off), T126, T127 |
| FR-069 | T123 (return address, open-redirect guard), T124 (language, action by session, focus), T125, T127 |
| FR-070, FR-071 | T021, T022, T024, T102, T115 |
| FR-072 | T024 (retention), T104 (consents kept) |
| FR-080 | T028, T060, T082, T104, T104a, T107 |
| FR-081 | T020, T056, T057, T071, T076, T099, T117, T119, T124, T127 |
| FR-082 | T030, T061, T083, T092, T105, T120, T128 |
| FR-090, FR-091 | T017 (`unverified_storefront_count`), T035c, T066a (`statementPolicy`: mixed pool, policy switch), T068, T068a |
| FR-092 | T066a, T068 (*Not verified*), T086 |
| FR-093 | T047b, T047c |
| FR-094 | T003, T037, T047, T048, T055 |
| FR-095 | T061, T083, T092 (`verified_at_source` evidence warning) |
