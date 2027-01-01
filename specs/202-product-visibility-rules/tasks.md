---
description: "Tasks for spec 202 — product visibility rules"
---

# Tasks: Product visibility rules — admin roles by catalogue price, and a configurable website rule

**Input**: `specs/202-product-visibility-rules/` — spec.md, plan.md, research.md (R-n), data-model.md,
contracts/ (ports.md, admin-api.md, events-and-errors.md), quickstart.md.
**Measured against**: `origin/master` `c3e8a8755`. Re-run before each phase:
`git log --oneline c3e8a8755..origin/master -- packages/modules/{catalog,price_lists,sales_channels,admin_users,orders,quote_requests,carts,inventory,import_export} packages/contracts/src packages/platform/src/kernel/sales-channels packages/platform/src/kernel/ports packages/admin-kit/src/components/{product-picker,product-browser} backend/src/db backend/test/fixtures/openapi-baseline.json`.
**Squashed history**: The build history of this spec was squashed for PR #2388 (2026-12-11); commit
hashes that no longer name a commit of this branch were removed. Hashes that remain resolve on the
branch or on `origin/master`.
**Rebased (2026-11-25, after Phase 3)** onto `origin/master` **`26a40f13a`** (#1910, MikroORM 7.2.11 with legacy decorators): entity decorators come from `@mikro-orm/decorators/legacy`; no file this plan cites by line changed in that drift except entity imports (`price_lists` entities, catalog ordering). Phase 4 on is built on MikroORM 7; earlier line citations stay as measured at `c3e8a8755`.
**Conflict note (M8, L2)**: spec 192 (fork branch at `53db5236f`, not merged) also edits
`packages/contracts/src/errors.ts`, `packages/contracts/src/index.ts`,
`backend/test/.../error-code-routing/reference-ledgers.ts`, `packages/modules/_i18n/i18n/{en,pl}.json`,
`packages/modules/carts/docs/carts.md`, `docs/docs/upgrading-an-instance.md` (en + pl — T094's release
and upgrade note must merge there, not overwrite), `backend/test/fixtures/openapi-baseline.json` and the generated
migrations registry (`backend/src/db/migrations-registry.generated.ts`) — files of T003, T004, T008,
T025, T092, T094. Whichever merges
second regenerates the registry and the baseline (never hand-merges) and re-checks the error-code ledger.
*Resolved (2026-12-01)*: 192 merged first (PR #2009); this branch merged `master` `ba325b30f`,
regenerating the registries and keeping the baseline (its contract test passes
unchanged). 192's three codes (`RFQ_ALREADY_SHARED`, `RFQ_SHARE_CUSTOMER_UNAVAILABLE`,
`RFQ_NOT_SHARED`) do not overlap this spec's. The release note moved to
`docs/docs/upgrading-an-instance/0.114.0.md` (master now gives each release a page of its own).
**Tests**: required (Principle III). Every implementation task is preceded, in the same phase, by
its failing test task.

Abbreviations: `PVR/` = `packages/modules/product_visibility_rules/src/`, `CAT/` =
`packages/modules/catalog/src/`, `PL/` = `packages/modules/price_lists/src/`, `KSC/` =
`packages/platform/src/kernel/sales-channels/`, `CON/` = `packages/contracts/src/`,
`BT/` = `backend/test/`. Module package `@endora-commerce/mod-product-visibility-rules`.

## Format: `[ID] [P?] [Stream] [Story] Description`

- **[P]** parallel within the phase (different files, no dependency).
- **[A]/[B]** stream (plan.md § *Parallel builders*); no tag = foundation, single stream.
- Owner answers are recorded in spec.md (*Session 2026-11-25 — plan stage*): OQ-A A, OQ-B B, OQ-C A,
  OQ-D A, OQ-E A, OQ-F A, OQ-G 1, OQ-H signed off, I-2 A, I-3 A, I-4 A, plus Q1 A (first
  channel status write after admission exempt), Q2 A (rule keeps the previous price
  evaluation during a designation rebuild), Q3 (admin reorder / clone-to-quote and checkout of a
  converted quote also accept rule-excluded products), H2 A (only the channel-row status counts). No task of Phases 1 – 10 is pending an owner answer; block 9a-3's product-owner confirmations were answered on 2026-12-03 (spec.md D11 – D14; plan.md § *Open for the product owner*) and analyze round 6 is clean, so T118 – T134 may start. Phase 11's owner questions are answered
  (2026-11-30, spec.md *Session 2026-11-30*): Q-S1 accepted (FR-061 sentence), Q-S2 **yes** (queue
  every per-product index update — T108 – T111 keep the `product.*`, category and `reindexProducts`
  rows), Q-S3 accepted, Q-S4 accepted and documented in T115. Spec 192 merged to `master` on
  2026-11-30 (PR #2009), so the gate on Phases 9a / 9b is met; see Phase 9a's gate note for what
  192 changed.
- Threat model: `threat-model.md` (TM-1 – TM-22; TM-17 – TM-19 added 2026-12-03 for block 9a-3; TM-22 added 2026-12-09, amended 2026-12-11, for § *Review round 1 — PR #2388*); mapping at the end of this file.

---

## Phase 1 — Foundation: module, contracts, schema (no behaviour)

- [x] T001 Scaffold `packages/modules/product_visibility_rules/` (package.json, tsconfig, `src/backend/index.ts`
  with empty `registerModule`, `i18n/{en,pl}.json`, `docs/`), mirroring a recent module package
  (`packages/modules/related_payers/`). Register in `pnpm-workspace` globs if needed.
- [x] T002 `PVR/manifest.ts`: id, `activation` deactivatable **default off** (R-3, OQ-C), permissions
  `product_visibility:read`, `product_visibility:manage` (`requires` read), `dependencies`
  [`catalog`, `price_lists`, `admin_roles`, `currencies`, `sales_channels`, `audit_logs`], palette
  action stubs, `errorCodes` (events-and-errors.md §2). Permission labels pl+en in the module's own
  bundle (`module-admin-surfaces.md` item 4).
  *Build note*: id, activation (default off), dependencies and the settings group landed in Phase 1;
  the permissions, the palette action and `errorCodes` landed in Phase 3 with the routes that enforce
  and raise them — the permission inventory refuses a grantable code no gate enforces. `errorCodes`
  grows with each later code's raise site (T004 note).
- [x] T003 [P] `CON/product-visibility.ts` (new) + export from `CON/index.ts`: scope (with an explicit
  `system` member — TM-3), predicate as the union `none | sql | deny` (no `null` — TM-3), rule
  definition with Zod bounds (TM-11), admin API request/response schemas (contracts/ports.md §1, §2, §4;
  admin-api.md §1). Tests first: `CON/product-visibility.test.ts` (rule definition limits, nesting,
  threshold enum, overview shape).
- [x] T004 [P] `CON/errors.ts`: the ten codes of events-and-errors.md §2; `CON/price-lists.ts`:
  `CatalogueReferencePricePort`, `DesignationStatus`, `CataloguePricesChangedEventSchema`.
  *Build note (Phase 1)*: the `price-lists.ts` half and the spellings (`PRODUCT_VISIBILITY_ERROR_CODES`)
  landed in Phase 1; each code joins `ERROR_CODES`, the manifest and the minted-codes ledger with its
  first raise site (repo convention), and `CHANNEL_MEMBERSHIP_GOVERNED` with the kernel governor (T063).
  *Status (Phase 10)*: nine of the ten codes are in `ERROR_CODES` (`CON/errors.ts`) with their raise
  sites; the `price-lists.ts` half is done. **Remaining:** `PRODUCT_NOT_IN_VISIBILITY_CATEGORY` joins
  `ERROR_CODES`, `PVR/manifest.ts` `errorCodes` and the minted-codes ledger with its first raise site,
  the order / quote line checks. **Re-planned 2026-12-02 (R-23)**: the only raise site is the port's
  `assertLinesInCategory` in PVR (owner `product_visibility_rules` in the routing ledger), built in
  **T080a** together with the `ERROR_CODES`, manifest, ledger and bundle entries. *Done*: T080a is done and
  `PRODUCT_NOT_IN_VISIBILITY_CATEGORY` is in `ERROR_CODES` (`CON/errors.ts`), so all ten codes are there.
- [x] T005 Migration 1 (configuration): `pnpm --filter backend run migration:new -- --module product_visibility_rules --name visibility_configuration`
  — `visibility_categories`, `visibility_category_conditions`, `visibility_role_mappings`,
  `catalogue_price_designations`, `product_rules`, `website_rule_attachments` (data-model.md §1;
  role mapping with the `target` column, I-2).
- [x] T006 Migration 2 (derived): `catalogue_price_generations`, `product_catalogue_prices`,
  `variant_catalogue_prices`, `catalogue_price_stale_products`, `website_rule_previews`,
  `website_rule_preview_changes`, `website_rule_admissions`, `website_rule_stale_products` (§2, §3)
  with the indexes listed.
- [x] T007 Entities under `PVR/backend/entities/`; classify each as platform-global in the tenancy
  classification the CI check reads (`specs/conventions/check-inventory.md`).
- [x] T008 Regenerate and commit: `pnpm --filter backend run composer:generate`,
  `manifests:generate`, `pnpm install --lockfile-only`.

**Verification**: `pnpm --filter @endora-commerce/contracts exec vitest run src/product-visibility.test.ts`;
`pnpm -r run typecheck`; `pnpm run check:naming && pnpm run check:language`;
`pnpm --filter backend exec vitest run test/contract/admin_users/permission-inventory.test.ts test/unit/_i18n/registered-bundles-shape.test.ts`;
migration up/down on a fresh test DB (`backend-test-suite.md` § *Which backend test command*).

---

## Phase 2 — `price_lists`: catalogue reference price and change event (R-4, R-6)

- [x] T009 [P] Failing unit tests `PL/backend/services/book-pricing.catalogue-reference.test.ts`:
  fixed profile [base, designated]; designated row wins; designated silent → base (OQ-1 b);
  variant lines (fixed and adjustment of base); zero vs unpriced; sale books excluded.
- [x] T010 [P] Failing integration test `BT/integration/price_lists/catalogue-reference-identity.test.ts`:
  for a channel whose only everyone book is the designated one, `resolve` ≡ `resolveLinePrices`
  (guest, quantity 1) per line, every precedence preset; undesignated ≡ base book.
- [x] T011 [P] Failing test `…/catalogue-designation-status.test.ts`: every reason of
  `DesignationStatus` incl. `not_regular` (sale book), deleted, unbound, re-audienced, window.
- [x] T012 Implement `BookPricing.catalogueReference(...)` and `designationStatuses(...)` in
  `PL/backend/services/book-pricing.ts` (reuse `#listingLines`, `resolve(..., fixedProfile)`, the
  `namedBookPublishability` statement + type check); `PL/backend/services/catalogue-reference-price.ts`
  (port implementation incl. `designatableBooks` and `changeWatermark()` — a durable value read from
  `price_lists`' own tables that moves on every write or status flip that emits the event of T014;
  TM-7 (5); test in T011).
- [x] T013 Register `catalogueReferencePricePort` with `ctx.di.providePort` in `PL/backend/index.ts`;
  JSDoc per composition item 2/8.
- [x] T014 Failing test then implementation: `price_lists.catalogue_prices_changed` emitted once
  per bump by the writer from `PL/backend/services/pricing-generation.ts` `afterBump` path, payload
  mapped from `SurfaceChange` (none → not emitted); status-sweep flip emits; **exception**: a bump with `announceCataloguePrices: false` (the Organization merge participant's
  step; spec 192 R-13) emits nothing and does not move the watermark
  (`BT/integration/price_lists/catalogue-prices-changed-event.test.ts`).
- [x] T015 [P] Pricing set in the same change (pricing.md): `specs/pricing/current-model.md`
  (consumer + entry point), `worked-examples.md` vectors for the three OQ-1 cases and their test under
  `BT/integration/price_lists/worked-examples/`, `PL` module docs en+pl.
- [x] T016 Changeset for `@endora-commerce/mod-price-lists` and `@endora-commerce/contracts`
  (`release-intent.md`).

**Verification**: `pnpm --filter @endora-commerce/mod-price-lists exec vitest run src/backend/services/book-pricing.catalogue-reference.test.ts`;
`pnpm --filter backend exec vitest run test/integration/price_lists/catalogue-reference-identity.test.ts test/integration/price_lists/catalogue-designation-status.test.ts test/integration/price_lists/catalogue-prices-changed-event.test.ts test/integration/price_lists/worked-examples test/integration/price_lists/listing-prices-batch.test.ts test/integration/price_lists/pricing-surfaces-agree.test.ts`;
`pnpm --filter backend run check:port-dependencies && pnpm --filter backend run check:port-catches`;
`pnpm --filter backend exec vitest run test/unit/docs/pricing-removed-mechanisms.test.ts`.


---

## Phase 3 — Configuration backend (US2; FR-001, FR-010 – FR-014, FR-020 – FR-026, FR-070, FR-071, FR-076, FR-077, FR-086; TM-4, TM-13)

- [x] T017 [P] Failing integration tests `BT/integration/product_visibility_rules/configuration.test.ts`:
  category CRUD, ≥1 condition, inactive currency kept and shown, delete of mapped category refused
  naming roles (FR-013), `platform_admin` mapping refused (FR-022), designation refused for
  non-regular / non-everyone / unbound / wrong-currency / missing book (RQ-1 A, US2-8) but a draft or
  scheduled book accepted and reported not in force, clear → base, ships no categories (FR-014);
  **TM-4 c** is no longer reachable end to end (FR-026 makes every `product_visibility:manage` holder
  unrestricted), so it is kept as defence in depth and tested in T020's unit test with a stubbed scope;
  **FR-060**: a mapping, category, condition or user's-role change applies to that user's next admin
  request (integration case: change, then one request, no sign-in);
  **FR-020 / FR-025 (I-2)**: a role can be mapped to a category **or to `unrestricted`**;
  **FR-026 (OQ-G 1)**: mapping a role holding a self-lifting permission (`*`,
  `product_visibility:manage`, `platform.modules.activate`, `admin_users:manage`) to a category or to
  unrestricted is refused (`409 ROLE_NOT_MAPPABLE`); a mapped role that later gains such a permission
  is reported `unrestricted — mapping without effect` on the overview (re-read on every request; role
  edits in `admin_roles` do not call this module); **FR-086**: overview warns on a mapped or
  fail-closed role holding `audit_log:read`.
- [x] T018 [P] Failing test `…/configuration-audit.test.ts`: one audit entry per write with actor,
  before, after (FR-070, `audit-state.md`); read permission sees, cannot write (US2-4).
- [x] T019 Commands under `PVR/backend/commands/` (category, role mapping, designation) and
  `PVR/backend/services/visibility-config.service.ts`; designation validation through
  `catalogueReferencePricePort.designationStatus` + `designatableBooks`; the role-mapping Command
  takes a target `{ kind: 'category', id } | { kind: 'unrestricted' }` (I-2) and refuses
  `platform_admin` and every role holding a self-lifting permission (FR-022, FR-026, OQ-G 1).
- [x] T020 `PVR/backend/routes.admin.ts` (admin-api.md §1 config rows) through `ctx.routes`;
  `requireAdmin('product_visibility:read' | ':manage')` as route `preHandler`; every write route
  additionally resolves the caller's own scope and answers `403 FORBIDDEN` unless `unrestricted`
  (TM-4 c, defence in depth). Unit test first: `PVR/backend/routes.admin.config-guard.test.ts` with a
  stubbed `resolveScope` answering `restricted` / `no_category` for a holder of
  `product_visibility:manage` ⇒ every write route `403`, nothing written (M2).
- [x] T021 Overview read: role effects (`unrestricted` / `mapped_unrestricted` / `mapped` /
  `unmappable_unrestricted` / `mapping_without_effect` / `sees_no_products` — FR-023, FR-024, FR-026)
  from `permissionService` + `adminRolePort.list` (TM-4 b: `mapping_without_effect` flags a mapped role
  that gained a self-lifting permission); warning flag on a mapped or fail-closed role holding
  `audit_log:read` (FR-086 — the only warning); designation statuses;
  served generation; `notApplied: true` is impossible while off (screens absent) — the off-state
  notice lives in the activation texts (T077).
- [x] T022 Audit references (`auditReferenceRegistry`) and history labels pl+en.
- [x] T023 Scheduling hooks: a designation set/clear enqueues a whole rebuild of the currency
  (consumed in Phase 4; until then the job type exists and is a no-op test double).
- [x] T024 Off-state test `BT/integration/product_visibility_rules/off-state.config.test.ts`: routes
  absent while off (deactivated-while-available case), configuration kept, restored on enable
  (`module-activation.md` item 6); **TM-4 d / TM-13**: the module's activation and deactivation each
  leave an audit entry naming the actor in the existing lifecycle ledger (verify; if it does not,
  record a defect for the platform rather than auditing from this module); **FR-077**: no
  configuration route answers while off (it cannot be prepared before the first enable); **FR-076**:
  installing / deploying with the module present and off changes no read, write or membership.
- [x] T025 Contract tests for the config API shapes `BT/contract/product_visibility_rules/config-api.contract.test.ts`
  (incl. the mapping target union and role effects) and OpenAPI baseline update.

**Verification**: `pnpm --filter @endora-commerce/mod-product-visibility-rules exec vitest run src/backend/routes.admin.config-guard.test.ts`;
`pnpm --filter backend exec vitest run test/integration/product_visibility_rules/configuration.test.ts test/integration/product_visibility_rules/configuration-audit.test.ts test/integration/product_visibility_rules/off-state.config.test.ts test/contract/product_visibility_rules`;
`pnpm --filter backend run check:port-dependencies && pnpm --filter backend run check:command-coverage && pnpm --filter backend run check:error-translations && pnpm --filter backend run check:off-state-coverage`;
`pnpm --filter backend exec vitest run test/contract/admin_users/permission-inventory.test.ts`.

---

## Phase 4 — Catalogue-price flags and the admin scope (US1 core; FR-002 – FR-007, FR-060 – FR-062, SC-008; TM-3, TM-7, TM-8, TM-12)

OQ-A **A** (decided): ≤ 60 s targeted, ≤ 150 s catalogue-wide or designation change, line checks exact.

- [x] T026 [P] Failing integration test `BT/integration/product_visibility_rules/catalogue-price-flags.test.ts`:
  SC-001 matrix (4 categories × 5 price states + configurable product) from real price books;
  generation swap on designation change; targeted refresh after a row write; zero vs none; **TM-7**:
  (1) a price change landing between the refresh's engine read and its write keeps its mark;
  (2) a targeted refresh racing a swap never writes into the swapped-away generation;
  (3) marks taken while n+1 builds are applied to n+1 after the swap; (6) a crashed or partial build is
  never swapped and restarts; **Q2 A**: during a designation rebuild the served (previous) generation
  stays readable for the website-rule evaluator while admin scopes drop the currency.
- [x] T027 `PVR/backend/services/catalogue-price-flags.ts`: build generation (batches of 1 000 via
  `catalogueReferencePricePort.resolve`), swap only after a complete build, targeted refresh in one
  transaction holding the generation row lock (reads `served_generation` inside it), clear only marks
  with `marked_at` earlier than the refresh's read start, keep marks across a build and re-apply after
  the swap, delete of the old generation (data-model.md §2, R-5, R-17).
- [x] T028 `PVR/backend/workers/catalogue-price-flags-worker.ts` via `ctx.worker` (BullMQ, idempotent,
  `enterSystemScope`); **TM-12** coalescing: one running + one queued rebuild per currency
  (deduplicated job ids), mark batches deduplicated.
- [x] T029 Subscriber (`ctx.subscribe('price_lists.catalogue_prices_changed', …)`) → marks / whole
  rebuild per R-6. **TM-12**: payload parsed with `CataloguePricesChangedEventSchema`, treated as a
  **hint** only (no amount or flag ever copied from it), arrays over the cap (1 000 ids) degrade to a
  whole-currency rebuild. **TM-7 (5)**: the mark is written durably before the handler returns. Test
  `BT/integration/product_visibility_rules/flags-change-feed.test.ts` (targeted ≤ 60 s; catalogue-wide →
  rebuild; malformed / oversized / spoofed payload ⇒ only a rebuild, never a flag value).
- [x] T030 Drift poll (**TM-7 (5)**): each build and refresh records the `price_lists` change
  watermark it consumed; a repeatable job every 2 minutes compares it with the current one
  (`catalogueReferencePricePort.changeWatermark()`, T012 — contracts/ports.md §3) and enqueues a whole
  rebuild of the designated currencies when it moved without a matching mark; nightly rebuild stays the last
  resort. Test `…/flags-drift.test.ts` (an announcement dropped ⇒ corrected ≤ 2 min + build time).
- [x] T031 First-enable / re-enable bootstrap: on presence change to on (boot-time check of
  `catalogue_price_generations`), enqueue a build of every active currency; until a currency has a
  served generation its conditions are not met (fail-closed). Test in `…/flags-bootstrap.test.ts`;
  **off state (M3)** in `…/off-state.flags.test.ts`: module off ⇒ subscriber, drift poll and flags
  worker do not run (jobs left waiting), tables kept; on again ⇒ build enqueued.
- [x] T032 [P] Failing unit tests `PVR/backend/services/admin-visibility-scope.test.ts`: scope per role
  (platform_admin; each self-lifting permission ⇒ unrestricted even when mapped — FR-026, OQ-G 1;
  mapped to `unrestricted` — FR-025; mapped to a category; unmapped with `rfqs:handle` and no
  self-lifting permission ⇒ `no_category`; unmapped other ⇒ unrestricted — FR-021 – FR-023); designation not in force drops its currency; inactive currency drops; **TM-7 (4)** a
  currency whose served generation was built for another designation than the current one drops;
  predicate union `none` / `sql` / `deny` (**TM-3 (3)**, no `null`); **TM-3 (4)** a role-resolution
  refusal, an unreadable mapping or designation read gives `no_category` or throws — never
  `unrestricted`; **TM-8** identifier allow-list (`"alias"."column"` only, anything else throws),
  every fragment's `?` count equals `params.length`, no literal but constants; `checkLines` +
  `noFixedPrice` truth table (FR-043).
- [x] T033 `PVR/backend/services/admin-visibility-scope.ts`: `resolveScope` per request (role via
  `permissionService.resolveRole`, mapping, `designationStatuses`, active currencies via
  `currencyReadPort`, served-generation snapshot check), never catches; `productPredicate`,
  `variantPredicate`, `filterVisible`, `checkLines` (live, R-8); `systemScope()` constant for
  storefront / connector / system callers (**TM-3 (1)**). Every consumer applies `designationStatuses`
  at read time — flags and `resolve` answer the designation as if in force (R-4).
- [x] T034 Register `adminProductVisibilityPort` with `ctx.di.providePort` (JSDoc: owner-off sentence
  for `degrades-without` consumers; "embed the fragment inside parentheses with its params in order";
  no cross-request cache of scope or fragments — TM-8).
- [x] T035 Perf bench `BT/perf/product_visibility_rules/admin-list-visibility.bench.ts` (R-16; 50 000
  products, 150 000 variants, 3 currencies): rebuild time per currency, targeted refresh latency,
  predicate cost in isolation; **SC-008**: at 50 000 products a targeted change is reflected in admin
  reads ≤ 60 s and a catalogue-wide / designation change ≤ 150 s, with no product qualifying only
  through the rebuilding currency shown meanwhile (asserted). Record numbers in research.md R-5/R-16.

**Verification**: `pnpm --filter @endora-commerce/mod-product-visibility-rules exec vitest run src/backend/services/admin-visibility-scope.test.ts`;
`pnpm --filter backend exec vitest run test/integration/product_visibility_rules/catalogue-price-flags.test.ts test/integration/product_visibility_rules/flags-change-feed.test.ts test/integration/product_visibility_rules/flags-drift.test.ts test/integration/product_visibility_rules/flags-bootstrap.test.ts test/integration/product_visibility_rules/off-state.flags.test.ts`;
`pnpm --filter backend run check:subscribe-seam && pnpm --filter backend run check:port-dependencies && pnpm --filter backend run check:module-boundary && pnpm --filter backend run check:queue-names`;
`PERF_RUN=true pnpm --filter backend exec vitest run test/perf/product_visibility_rules/admin-list-visibility.bench.ts` (recorded, not CI).

---

## Phase 5a — [A] Catalog admin reads and writes (US1; FR-030 – FR-036, FR-038, RQ-3 A; TM-1, TM-3, TM-5, TM-6)

Stream A owns `packages/modules/catalog/**` and `PL/backend/services/price-book-reads.ts`.

- [x] T036 [P] [A] Failing contract test `BT/contract/catalog/visibility-route-inventory.test.ts`
  (**TM-1, TM-5**): derive **every** registered `/api/v1/admin/catalog/**` route from the app;
  each is either exercised or on an allow-list of routes proven product-free (the allow-list is in the
  test, reviewed). For each product-bearing route and method: a hidden product (and a hidden variant)
  answers exactly as a random non-existent id — full envelope (status, `error.code`, message,
  `details` shape, headers other than request id) — and writes nothing, for each request shape (valid
  body/query, schema-invalid body, schema-invalid query, semantically invalid body, non-UUID id,
  HEAD/OPTIONS); a **spy pre-interceptor** registered on a product route is **not invoked** for a
  hidden id; bulk-operations list / detail / undo (`CAT/backend/routes.admin.ts:479-560`) included;
  unrestricted unchanged. Price-book and SEO edits outside `catalog` unaffected (FR-038, US1-10).
  *Build note*: the route table comes from the OpenAPI document; `PRODUCT_FREE` and `COLLECTION_ROUTES` (each naming the test that covers it) are two-way. Bulk-operation list / detail / undo are held in T042's test (named there), price-book / SEO edits (FR-038) in T044's. Answers are compared with the ids the caller sent masked (a route echoing its own id tells nothing).
- [x] T037 [P] [A] Failing integration test `BT/integration/catalog/visibility-list.test.ts`: list both
  branches, `total`, `counts` (incl. early-empty return), paging 30/12 → pages 10 + 2 (US1-4, SC-002),
  `resolve-ids`, `batch-by-id`, `/variants`, `visibility` flag and no-category message (US1-6, US1-11),
  admin global search incl. `hasMore` (FR-034); platform admin and unrestricted **byte-identical**
  responses to a module-absent run (SC-003); a restricted user's PATCH / scoped-values / bulk write on
  a visible parent leaves non-qualifying variants unchanged (US1-12); **TM-6**: product detail's
  variant-derived aggregates (variant count, axis/option value lists, stock totals, price ranges,
  media) computed from visible variants only; a payload naming a hidden variant id answers as that
  route answers a non-existent id; option/axis changes never regenerate or delete hidden variants;
  list responses carry `Cache-Control: private, no-store` with the module on, off **and absent from
  the composition** (FR-036, L5,
  TM-14); **FR-079** (admin side): no visibility rule ever resurfaces an inactive, archived or deleted
  product on any admin read (each state × restricted / unrestricted). The governed-channel side of
  FR-079 is stream B's (T055, T056, T068 — N5).
  *Build note*: Cache-Control is held on and off (both axes) in this test; "absent from the composition" is held at the wiring by `CAT/backend/services/admin-product-visibility.test.ts` (the port is never resolved, every scope is the system's) — the harness cannot compose the app without the module. Written after the code it holds.
- [x] T038 [A] `CAT/backend/index.ts`: resolve `adminProductVisibilityPort` per request behind
  `effectiveState.isPresent('product_visibility_rules')` (absent ⇒ `systemScope`-equivalent
  `unrestricted`; present and throwing ⇒ propagates, **TM-3 (4)**); `CAT/manifest.ts`
  `nonBindingDependencies` entry kind `degrades-without` with `whenAbsent` + reason.
- [x] T039 [A] `CAT/backend/services/catalog-admin.service.ts`: the scope is a **required** parameter
  of the named type (`AdminProductReadScope`, incl. the `system` member) on every read and write the
  admin routes use — `listProducts` (restricted ⇒ statement branch), `#adminListFilters`,
  `#productListCounts`, `resolveProductIds`, `listProductsByIds`, `listVariants`, product detail and
  its variant aggregates (FR-031, TM-6), writes through the parent merge hidden variants back untouched;
  an architecture test `CAT/backend/services/admin-scope-required.test.ts` fails on a call site that
  omits it (**TM-3 (1)**); `Cache-Control: private, no-store` on the list routes **regardless of the module's state** (FR-036,
  TM-14).
  *Build note*: the admin product detail carries no variant-derived aggregate (only `GET …/variants` lists variants), so TM-6 is held on that list; no admin route regenerates variants from options. Scope type is `AdminProductReadScope` (= contracts' `AdminProductVisibilityScope`); the architecture test also covers `narrowProductIds`, `isProductHidden`, `searchProducts`, `bulkUpdate` and the bulk-operation `list` / `get` / `undo`.
- [x] T040 [A] `CAT/backend/services/catalog-admin-search.service.ts` + `admin-search-provider.ts`:
  predicate inside the search statement; the provider passes `adminUserId` (`CON/admin-search.ts:267`).
- [x] T041 [A] Guard (**TM-5**, R-7): a plugin-scope `addHook('preHandler')` on the plugin that mounts
  the catalog admin routes — runs after schema validation and before the route-level `preHandler` chain
  and the API interceptor dispatcher (`packages/platform/src/http/interceptors/dispatch.ts:19-98`),
  keyed on `request.routeOptions.url`; when hidden it makes the route answer **its own** not-found
  (a per-route not-found map derived and checked by T036), never a generic 404. Hidden-vs-absent may be
  logged server-side at debug only.
  *Build note*: routes that parse their own body or query before the product is read (scoped values, scopes, editor preference, URL keys, content, links and their order) are `'in-handler'` in `HIDDEN_ANSWERS` (since renamed `BY_ID_ROUTES`): the guard abstains and the handler asks at its lookup, after parsing — an API pre-interceptor on those routes does see a hidden id (documented in `hidden-product-guard.ts`). **Known item for the checkpoint security review** (coordinator decision: not changed now).
- [x] T042 [A] Bulk operations (**FR-033**, **TM-1**, `CAT/backend/routes.admin.ts:479-560`,
  `catalog-bulk-update.service.ts`, bulk-operation worker): request-time narrowing of ids and of the
  select-all set; operation **list / detail** for a restricted caller show only operations whose
  selection has no hidden product (hidden ids never appear in `payload` or results); **undo** answers
  not-found when any affected product is hidden from the caller; the worker resolves
  `resolveScope(requestedByAdminUserId)` at execution and re-checks **per product at write time**
  (**TM-3 (2)**). Test `BT/integration/catalog/bulk-operations-visibility.test.ts`.
  *Build note*: for a restricted caller the selection is narrowed to existing visible ids before it is applied or queued (a missing id is dropped as a hidden one is, so the two cannot be told apart); the per-product write-time re-check answers `product_not_found`.
- [x] T043 [A] Price book grid (spec edge): `catalog`'s `pageProductsByAdminName` port takes the caller's
  scope (required, TM-3) and applies `productPredicate` in its statement, count included
  (`PL/backend/services/price-book-reads.ts:426-440`).
  *Build note*: `CatalogAdminNamePageQuery.scope` is **optional** (coordinator decision): absent = the system scope, so the port change is compatible (no D-293.7 break). `price_lists/…/admin-name-page-scope.test.ts` holds that every `pageProductsByAdminName` call there passes it.
- [x] T044 [A] `PL/backend/services/price-book-reads.ts` `lines` page: pass the scope to T043, drop
  non-qualifying variant lines through `adminProductVisibilityPort.filterVisible`; `PL/manifest.ts`
  `degrades-without` entry (stream A owns `PL/manifest.ts` for this). Row **edits** stay unrestricted
  (FR-038). Test `BT/integration/price_lists/book-lines-visibility.test.ts`, including the **off
  state** (M3): module off ⇒ the grid's pages and counts identical to module-absent.
  *`rows` export*: resolved by T102 (owner 2026-11-26). `GET …/product-lines` stays as it is (coordinator decision): addressed by product id, FR-038.

- [x] T102 [A] FR-094 (owner ruling 2026-11-26) — price-book row export and replace for a restricted
  user. **Failing test first** `BT/integration/price_lists/book-export-visibility.test.ts`: (1) a
  restricted export omits hidden products' rows and labels; (2) a restricted `replace` with a
  narrowed file keeps hidden rows and deletes visible rows missing from the file; (3) its dry-run
  reports no deletion of hidden rows and its counts do not reveal them; (4) an unrestricted replace
  as today; (5) module off as today. Then `PL/backend/services/price-book-reads.ts` (rows page) and the
  `writeRows` replace path (`price-book-batch.ts`: hidden rows kept, set-based through
  `adminProductVisibilityPort`, no per-row port call). Merge, upsert by id and explicit `delete` stay
  unrestricted (FR-038).
  *Build note*: `PriceBookProductVisibility.hiddenRowIds` is one `filterVisible` call for a set of stored rows (a row is hidden when its product is not visible or its variant does not qualify; a row naming no product is visible; a deleted target reads as hidden, as in T042). The export drops hidden rows before labels, search and count. `writeRows` takes the product scope from `productScopeOf(request)` (not `currentPriceBookScope()`, which is the book scope) and hands `planBatch` the hidden ids in both modes: a `replace` keeps them (they stay in `final`, so the row limit and overlap checks see the real book) and leaves them out of `removed`; an overlap with a hidden row is refused without `rowId` and without its id in the message (FR-082). Tests: `BT/integration/price_lists/book-export-visibility.test.ts`, `PL/backend/services/price-book-batch.test.ts`.
  *Leftover* (**resolved**): the book header's `rowCount` (`GET /price-books/:id`, list) counted every row, so it minus the export's count revealed how many rows are hidden. Resolved by checkpoint 1 fix round F1-1 and FR-094's amendment (owner ruling 2026-11-26): `rowCount`, `tierStarts` and a price-history entry's `lineCount` are recounted over the rows a narrowed admin can list.

**Verification (5a)**: `pnpm --filter backend exec vitest run test/contract/catalog/visibility-route-inventory.test.ts test/integration/catalog/visibility-list.test.ts test/integration/catalog/bulk-operations-visibility.test.ts test/integration/price_lists/book-lines-visibility.test.ts test/contract/catalog/admin-list-routes.test.ts test/contract/catalog/products-resolve-ids.test.ts test/contract/catalog/products-admin-list-filters.test.ts test/contract/catalog/admin-product-variants-read.test.ts test/contract/catalog/admin-variants.test.ts`;
`pnpm --filter @endora-commerce/mod-catalog exec vitest run src/backend/admin-search-provider.test.ts src/backend/services/admin-scope-required.test.ts`;
`pnpm --filter backend run check:port-dependencies && pnpm --filter backend run check:port-catches && pnpm --filter backend run check:module-boundary`.

## Phase 5b — [A] Catalog: cross-references, error details, aggregates, assistant tools, hookable actions, off state (FR-080 – FR-082; TM-2, TM-3, TM-6)

- [x] T045 [A] FR-080 (OQ-D A): links / grouped items / bundle options omit hidden
  targets for restricted callers; adding a hidden target answers target-not-found. Test
  `BT/integration/catalog/visibility-cross-references.test.ts`.
  *Build note*: an existing link, grouped item or bundle option whose target is hidden answers its route's own not-found on update / remove / reorder and is not changed.
- [x] T046 [A] FR-082, **TM-2**: `URL_KEY_TAKEN` (`CAT/backend/services/url-key.service.ts:324-337`) and the
  integration-mode issues (`:309-316`) drop `heldByProductId` / `heldByProductName` when the holder is
  hidden from the caller (key and channel only); sweep every `HttpError` message and `details` in
  `catalog` and `price_lists` that names a product other than the addressed one (grep `heldBy`,
  `productId`, `name` in details) and redact the same way (the `sales_channels` part of the sweep is
  stream B's, in T065). Test
  `BT/integration/catalog/visibility-error-details.test.ts` (product save, scoped values, bulk, variants).
  *Build note*: done for `URL_KEY_TAKEN` and `URL_KEY_REDIRECT_TAKEOVER_REQUIRED` on the operator's paths (`PUT …/url-keys`, the scoped-values save); integration mode (connector, CSV) holds no admin scope and keeps naming holders. The rest of the sweep found no catalog refusal naming a product other than one the caller sent (`SKU_ALREADY_EXISTS` names the SKU only); `price_lists` was **not** swept — open.
  *Sweep*: `price_lists` refusals name only ids the caller sent (`Product <id> not found.`, a variant not of the product) — none names a holder, nothing to redact. The test covers `PUT …/url-keys` and the scoped-values save (written after their code, which was wired earlier); bulk and variant refusals name no other product.
- [x] T047 [A] **FR-031**, **TM-6** aggregate inventory: category `productCount`
  (`CAT/backend/services/catalog-category-read.service.ts:257-268`), attribute-set `productCount` and the
  `assertNotInUse` error details (`attribute-set.service.ts:118-140,319,536-545`),
  `attributes/:idOrKey/usage`, `attributes/:idOrKey/scope-change-preview`: narrowed with the same
  predicate for a restricted caller (narrowing chosen for every row: it follows FR-031 "no response
  counts hidden products"; listed in the FR-088 docs table, T094). Test
  `BT/integration/catalog/visibility-aggregates.test.ts`.
  *Build note*: the admin category tree carries no product count (`countLiveProductsByCategory` is a port read for system callers), so nothing to narrow there. The attribute delete Command's guard still counts every product; only the usage dialog is narrowed.
- [x] T048 [A] FR-081 (OQ-E A). **Failing test first** `BT/integration/catalog/visibility-assistant-tools.test.ts`
  (US1-17: a hidden product asked through each catalog tool is not found and not written; a confirm
  executed later re-resolves the scope), then: the assistant tools `catalog` contributes to
  `promptActionToolRegistry` resolve `resolveScope(invokingAdminUserId)` **at tool execution** (also on a
  later confirm), never from an ambient request (**TM-3 (2)**).
  *Build note*: search, the four bulk-field tools and Archive / Restore resolve the invoking admin's scope at preview and again at confirm; the bulk-progress reader reads as the system (the selection was narrowed when queued).
- [x] T049 [A] `CAT/manifest.ts`: declare hookable (`beforeCommit`), with hook data contracts carrying
  the before/after global status, archive flag and the channel-scoped status cells written (needed by
  T068), **every catalog Command that writes a global status, an archive flag, a channel-scoped status
  or channel-scoped values** (H1; inventory at `c3e8a8755`, research R-11 table):
  `product.update` (`catalog-admin.service.ts:693`), `product.restore` (`:1525`), `product.bulk_update`
  (`catalog-bulk-update.service.ts:599`), `product.bulk_update.undo` (`bulk-operation.service.ts:727`),
  `product.scopes.update` (`product-scopes.service.ts:862`), `product.scoped_values.save`
  (`commands/scoped-values.commands.ts:119`), `product.scoped_values.import`
  (`services/scoped-values-import.ts:304` — connector `catalogProductScopeWritePort.applyScopes` and the
  CSV import). **Verified, not hooked**: `product.scoped_values.copy_to_channels`
  (`scoped-values.commands.ts:324`) copies only text fields — `name`, `description`, gallery alt texts,
  attachment and packaging-unit names, string attributes scoped Channel × language (`copyable`,
  `scoped-values.commands.ts:259-266`) — never a status, so it cannot reactivate; its channel-scoped
  writes for a governed pending channel are covered by T070 (`resolveRequestScope` at `:284`, `:298`). A test
  in `CAT/backend/hookable-status-writers.test.ts` lists every Command action whose run writes
  `status` or a channel-scoped cell and fails on one not declared hookable. Contract-surface entry +
  changeset.
  *Final-review note (2026-11-30, FR-113)*: the bulk restore and the bulk channel status no longer run
  `product.restore` / `product.scopes.update`; they run `product.bulk_update.restore` and
  `product.bulk_update.scoped_status`, never hookable, listed with `product.bulk_update.item` in the
  test's `UNHOOKED_STATUS_WRITERS` (research R-11, amended).
  *Merge follow-up (2026-12-02, FR-113)*: the field-rule check on the bulk channel status is keyed on
  the action name, which the merge of master changed. `product.bulk_update.scoped_status`
  (`ProductScopesService.writeStatusForBulkEdit`) is registered as a scoped rule-check-only writer of
  `status` (`CAT/backend/forms/product-field-set.ts`, `PRODUCT_BULK_UPDATE_SCOPED_STATUS_RULE_CHECK`)
  and listed in `CAT/manifest.ts` `ruleCheckActions`. End to end in
  `BT/contract/catalog/products-bulk-scoped-status-field-rules.test.ts`: a bulk `scopedStatus` at
  Channel or Channel × language that a declared rule on `status` refuses fails per product
  (`FIELD_RULE_VIOLATION`, or `FIELD_WRITE_FORBIDDEN` for a `writePermission`). The run reports the
  failure, and the scope row and its audit entry are not written. A compliant value is written, and
  the single `PATCH …/scopes` write is held to the same rule. The test goes red when the writer
  registration is removed. Removing only the `ruleCheckActions` entry leaves it green, because the
  seal's namespace fallback still gives the action to `catalog`. The list itself is pinned by the
  unit test `CAT/backend/forms/product-field-set.test.ts` (`ruleCheckActions`).
- [x] T050 [A] Off-state test `BT/integration/catalog/visibility-off-state.test.ts`: module off ⇒ every
  read/write above identical to module-absent; on again ⇒ narrowing back; **TM-3 (4)** module present
  but its port throwing ⇒ 5xx, never unfiltered.
  *Build note*: written after the code it holds (it is the off-state characterisation); green on its first run.

**Verification (5b)**: `pnpm --filter @endora-commerce/mod-catalog exec vitest run src/backend/hookable-status-writers.test.ts`;
`pnpm --filter backend exec vitest run test/integration/catalog/visibility-assistant-tools.test.ts test/integration/catalog/visibility-cross-references.test.ts test/integration/catalog/visibility-error-details.test.ts test/integration/catalog/visibility-aggregates.test.ts test/integration/catalog/visibility-off-state.test.ts test/contract/catalog/visibility-route-inventory.test.ts`;
`pnpm --filter backend run check:port-dependencies && pnpm --filter backend run check:port-catches && pnpm --filter backend run check:module-boundary`;
`PERF_RUN=true` bench of T035 extended to HTTP pages (budget R-16) — not done in 5b; done and recorded by T098 (research R-16).

## Phase 5c — [A] Other admin product read paths (FR-083 – FR-085, SC-009; TM-9 — OQ-H signed off)

Accepted rows of the signed-off table (inventory writes by id, price-book row writes, audit log and
notifications, feeds, CMS / blog / CRM / tasks — FR-086, FR-087) have no task here; they go into the
FR-088 docs table (T094).
*(Superseded in part 2026-12-09 by spec D27, extended 2026-12-11 by the owner's answers to OP-27a –
OP-27e: product feeds are no longer accepted as a whole. A restricted user's feed create, token
rotate, file download, duplicate and delivery target update are refused (FR-087, US5-19 – US5-28,
threat model TM-22); the other feed actions stay accepted. Those refusals are planned in § *Review
round 1 — PR #2388* (T139 – T144; docs T145, T146).)*

- [x] T051 [P] [A] Failing tests `BT/integration/product_visibility_rules/other-admin-reads.test.ts`,
  one block per narrowed / refused row: inventory admin lists with counts and paging (FR-083) and the
  set-stock assistant tool (FR-081), price history by product and change lines (FR-084), products
  export / import `403` (FR-085). **SC-009** sweep test `BT/integration/product_visibility_rules/sc-009-surfaces.test.ts`:
  for a restricted user every surface of FR-080 – FR-085 returns or acts on zero hidden products and
  no error answer names a hidden product (FR-082) — reuses the fixtures of T045, T046, T048.
  **Off state (M3)**: `BT/integration/product_visibility_rules/off-state.other-admin-reads.test.ts` —
  module off ⇒ every 5c surface identical to module-absent (no narrowing, no `403`).
  *Build note*: `other-admin-reads.test.ts` holds the price-history block (T053), the export/import block (FR-085, T054) and the inventory block (FR-083 + the set-stock tool; committed red, then green with T052). `sc-009-surfaces.test.ts` sweeps every FR-080 – FR-085 surface and the FR-094 row export over one fixture (reads clean of hidden ids, SKUs and names, with a non-vacuity check on the administrator's answers; error answers; assistant tools); `off-state.other-admin-reads.test.ts` holds every 5c surface plus the row export equal to the platform administrator's on both off axes. Both were green on their first run: every surface they sweep was built, red first, in T045 – T054 and T102.
- [x] T052 [A] `inventory` (`packages/modules/inventory/src/backend/routes.admin.ts:124-615`,
  `prompt-tools.ts:86-101`): admin lists narrowed through the port (product predicate on its product
  column); the set-stock tool resolves the product through the scoped lookup (hidden ⇒ not found);
  `inventory/manifest.ts` `degrades-without` entry.
  *Build note*: `inventory/backend/services/admin-product-visibility.ts` is the module's adapter (presence probed in `index.ts`, absent = system scope). The landing KPIs, `/levels`, `/low-stock`, `/legacy` and `/availability-notifications` embed the caller's `productPredicate` in their statements (counts, totals and pages included; `deny` answers empty without a statement); a scope that narrows nothing leaves each statement as before. The set-stock tool answers a hidden product with the missing product's `404 PRODUCT_NOT_FOUND` in preview and again at execution, writing nothing. Writes by product id (`PUT /levels`, thresholds, import) stay unrestricted (FR-038).
- [x] T053 [A] `price_lists` price history (`PL/backend/routes.price-books.ts:536-567`):
  `…/price-history/products/:productId` answers as absent for a hidden product; `…/:changeId/lines`
  drops hidden products' lines. Row **edits** stay unrestricted (FR-038).
  *Build note*: the product's history answers a hidden product as one with none (after the book is read through its scope); a change's lines keep lines naming no product. `price_lists` asks the port (`filterVisible`, `productPredicate`) — it never reads `products`.
  *Off state*: `other-admin-reads.test.ts` holds both history reads equal to the platform administrator's with the module off on both axes.
- [x] T054 [A] `import_export` products adapter
  (`packages/modules/import_export/src/backend/services/adapters/products.adapter.ts`): export and
  import of products refused `403` for a non-unrestricted scope, one check through the port, resolved
  at job execution for the requester.
  *Build note*: the request is synchronous (no job), so the scope is resolved per request for the requester; the adapter flag `refusedToNarrowedProductScopes` marks the products entity. Off state held in `other-admin-reads.test.ts`.

**Verification (5c)**: `pnpm --filter backend exec vitest run test/integration/product_visibility_rules/other-admin-reads.test.ts test/integration/product_visibility_rules/sc-009-surfaces.test.ts test/integration/product_visibility_rules/off-state.other-admin-reads.test.ts test/integration/inventory test/integration/import_export`;
`pnpm --filter @endora-commerce/mod-import-export exec vitest run src/backend/services/adapters/products.adapter.test.ts`;
`pnpm --filter backend run check:port-dependencies && pnpm --filter backend run check:port-catches`.
*Run 2026-11-26* (with T102): all green — the backend command exactly as written 23 files / 160 tests, `products.adapter.test.ts` 50/50, both checks clean.

---

## Phase 6 — [B] Website rule backend (US4; FR-050 – FR-053, FR-055 – FR-058, FR-061, FR-072; TM-11)

Stream B owns the files listed in plan.md § *Parallel builders*.

- [x] T055 [P] [B] Failing unit tests `PVR/backend/services/product-rule-evaluator.test.ts`: all/any,
  one nesting level, boolean / choice / price conditions, missing value ⇒ not met (FR-057), inactive /
  archived / deleted never member (FR-079); **TM-11**: an attribute deleted or re-scoped after save evaluates
  "not met"; no definition value reaches SQL or a JSON path.
- [x] T056 [P] [B] Failing integration tests `BT/integration/product_visibility_rules/website-rule.test.ts`:
  attach requires preview (FR-053); counts per channel; confirm applies **exactly** the snapshot
  (SC-004); stale preview refused; second rule on a channel refused, one rule on two channels (US4-7);
  detach leaves membership and deletes the channel's `website_rule_admissions` rows (FR-058); no rule ⇒ membership unchanged on install/enable (US4-1, FR-052);
  audit `source` names the rule (FR-072); **FR-079 (N5)**: attaching or changing a rule never adds an
  inactive, archived or deleted product to a governed channel, and the preview never counts one as a
  join; **TM-11**: confirm by anyone but the session admin who
  created the preview ⇒ not found; per-admin cap on concurrent previews (3) and a size cap on
  `website_rule_preview_changes` (2 000 000 rows) ⇒ `409 WEBSITE_RULE_PREVIEW_LIMIT`; Zod bounds on `sales_channel_ids` (≤ 50),
  conditions (≤ 20), option keys (≤ 100), string lengths, under the route `bodyLimit`.
  *(Checkpoint 1 fix round F1, 2026-11-26: the file exists and passes — 19/19, run alone on a
  fresh database; ticked late, the box had not followed the tree.)*
- [x] T057 [B] `PVR/backend/services/product-rule-evaluator.ts` (pure, re-validates attribute keys at
  evaluation) + rule Commands and routes (create/update/delete; attribute validation through
  `catalogAttributeReadPort`).
- [x] T058 [B] Preview job + tables (caps of T056), confirm (`attach` / `change` Commands; creator check
  against the session), apply job writing the snapshot with the governor token in transactions of 500
  (`PVR/backend/services/website-rule.service.ts`, `PVR/backend/workers/website-rule-worker.ts`);
  **`website_rule_admissions` writers (M4, N2)**: the apply job inserts a row per governor-token add,
  deletes it per governor-token remove and deletes all rows of a channel on detach (LOW 17; asserted
  in T056); the reactivation hook (T068) deletes the row with every token removal it makes and sets
  `post_admission_status_seen` on the first channel-status write — no other writer.
- [x] T059 [B] Steady state: marks from `product.created.v1` / `product.updated.v1` /
  `product.archived.v1` / `product.deleted.v1` and from flag refreshes; debounced evaluation job (30 s);
  window-boundary delayed jobs from `designationStatus.window`; hourly reconcile per governed channel.
  **Q2 A**: while a currency's designation rebuild runs, the rule's price conditions on that currency
  read the served (previous) generation — no product leaves and re-joins the channel because of the
  rebuild; the swap marks only products whose flags changed.
  Test `…/website-rule-timing.test.ts` (US4-2, US4-5, US4-11, SC-005; designation change ⇒ zero
  transient leave/join events; a rule change emits exactly one `sales_channels.membership_changed` per
  product that joined or left — LOW 12) with a controllable clock.
- [x] T060 [B] `productRuleGovernancePort` (FR-055) via `ctx.di.providePort`; test
  `PVR/backend/services/product-rule-governance-port.test.ts` (`governedChannels`, `meetsRule`, owner
  off ⇒ 503).
- [x] T061 [B] Off-state test `…/off-state.website-rule.test.ts`: no evaluation, jobs left waiting,
  memberships as last computed; on again ⇒ reconcile enqueued.

**Verification**: `pnpm --filter @endora-commerce/mod-product-visibility-rules exec vitest run src/backend/services/product-rule-evaluator.test.ts src/backend/services/product-rule-governance-port.test.ts`;
`pnpm --filter backend exec vitest run test/integration/product_visibility_rules/website-rule.test.ts test/integration/product_visibility_rules/website-rule-timing.test.ts test/integration/product_visibility_rules/off-state.website-rule.test.ts`;
`pnpm --filter backend run check:subscribe-seam && pnpm --filter backend run check:port-dependencies`.

---

## Phase 7 — [B] Kernel governance and admission (US4; FR-054, FR-059, FR-092, FR-093; TM-10)

- [x] T062 [P] [B] Failing unit tests `KSC/sales-channel-membership.governor.test.ts`: per method
  (`addToChannel`, `removeFromChannel` incl. fallback, `bindToDefaultIfEmpty`, `copyMemberships`,
  `replaceChannelsForEntity`, `clearChannelsForEntity`) × (ungoverned, governed skip, governed refuse,
  governor token); zero-channel floor waived only for a token write and for a request that named a
  governed channel which was skipped — every other last-channel removal still refused (R-10); governor
  of an absent module ignored; non-product entity types untouched. **TM-10**: a token not issued by
  the registry (structurally identical object) is rejected (identity check); registration after boot
  or a second governor for one module id throws; `governs()` throwing ⇒ the write is refused, never
  "not governed"; a caller-supplied `source` without the token is ignored in the audit row.
- [x] T063 [B] `KSC/membership-governors.ts` (registry, module-private `WeakSet` of issued tokens,
  frozen after boot; the token type is opaque and not constructible from the `./kernel` barrel) and
  `KSC/sales-channel-membership.service.ts` semantics (R-10); `packages/platform/src/kernel/ports/sales-channel.ts`
  additive options/result; error code + pl/en message (rule label rendered as text only); audit
  `source` honoured only with the token. Changeset for `@endora-commerce/platform`.
- [x] T064 [B] **TM-10** bridge-writer inventory test `BT/unit/kernel/channel-product-bridge-writers.test.ts`:
  greps `packages/**` for statements writing the channel-product bridge table and fails on any file
  other than `KSC/sales-channel-membership.service.ts` (two-way: a listed writer that disappears fails
  too).
- [x] T065 [B] `packages/modules/sales_channels/src/backend/routes.admin.ts:387-431`: pass
  `onGoverned: 'refuse'`; contract test `BT/contract/sales_channels/governed-membership.contract.test.ts`
  (US4-3 manual refusal, translated, membership unchanged). Also the `sales_channels` part of the
  FR-082 error-details sweep (moved here from T046, stream B owns the module): no error answer names
  a product hidden from the caller other than the addressed one. **N8**: failing test first in
  `BT/contract/sales_channels/error-details-visibility.contract.test.ts` for every refusal of the
  channel-side membership routes; if the sweep finds no `details` / message naming another product,
  the task records that evidence (the grep and its empty result) in the PR and the test asserts the
  current shapes so a later regression fails.
- [x] T066 [B] `PVR/backend/services/membership-governor.ts`: `governs` reads `website_rule_attachments`
  on the passed `em`; contributed from the module's boot hook (contribution sink, filtered by
  presence); the token is held in a module-local closure of the website-rule service and **never
  registered in the DI container** (TM-10).
- [x] T100 [B] **FR-059 / TM-10: channel delete onto a governed default** (coordinator decision,
  option b — refuse; R-10, P9, spec.md:688-690). Failing test first
  `BT/integration/sales_channels/delete-governed-default.test.ts`: (1) default governed for
  product, the deleted channel holds product orphans, `fallbackToDefault=true` ⇒ `422
  ENTITY_WOULD_HAVE_ZERO_CHANNELS` naming the rule and a count, no product id, channel kept, no
  bridge, audit or lifecycle row changed; (2) non-product orphans only ⇒ rebind as today; (3)
  default ungoverned ⇒ rebind as today; (4) governed channel deleted onto an ungoverned default ⇒
  rebind as today; (5) module off with an attachment row ⇒ as today (in T069's
  `off-state.governance.test.ts`). Then an additive `isGoverned(entityType, channelId, { em? })` on
  the membership service and `SalesChannelMembershipPort` (a throwing governor propagates;
  changeset), the refusal in `sales_channels` `SalesChannelsService.delete` before any write, the
  plain refusal's details reduced to counts per entity type (FR-082), pl + en sentence, T064 ledger
  reason updated.
- [x] T101 [B] **Rows of a channel deleted while governed** (coordinator decision, option a — no
  change to `sales_channels`). Failing test first
  `BT/integration/product_visibility_rules/channel-deleted-cleanup.test.ts`: a governed channel
  deleted ⇒ its `website_rule_attachments` and `website_rule_admissions` rows go, other channels'
  stay; a second delivery changes nothing; a deactivate leaves the rows; module off ⇒ nothing
  subscribes, and the reconcile once back sweeps them. Then a PVR `ctx.subscribe` on
  `sales_channels.lifecycle_changed` (a delete emits it; no dedicated delete event exists) sweeping
  the rows of every channel that no longer resolves, and the same sweep at the start of the hourly
  reconcile.
- [x] T067 [A] (after T063 is on the shared branch) `CAT/backend/services/catalog-bulk-update.service.ts:562,570,576`:
  `onGoverned: 'refuse'` + enqueue-time refusal when the patch names a governed channel; test in
  `BT/integration/catalog/bulk-update-governed-channel.test.ts`.
- [x] T068 [B] (after T049, T058, T066 and T070 — not parallel) Failing integration test
  `BT/integration/product_visibility_rules/admission.test.ts` then the `beforeCommit` hooks on **every**
  Command T049 declares (`product.update`, `product.restore`, `product.bulk_update`,
  `product.bulk_update.undo`, `product.scopes.update`, `product.scoped_values.save`,
  `product.scoped_values.import`); the connector cases are driven through
  `catalogProductScopeWritePort.applyScopes` (and the CSV import), not only the admin routes.
  **Owner H2 A**: only the **channel status (scope level `channel`)** counts for reactivation; a
  per-language status (`channel_language`) never does — test case: on an admitted product, a
  per-language status inactive → active written through `applyScopes` leaves the membership in place,
  marks nothing and leaves `post_admission_status_seen` **unset** (N3). Create / duplicate /
  import / connector-shaped calls skipped on a governed channel (US4-3); global transition to active /
  un-archive ⇒ governed memberships removed in the same transaction with the token and the product
  marked; a **channel status** (scope level `channel`) moving to active on a governed channel ⇒ that one
  membership removed (FR-092, OQ-F A) — **except** the first channel-status write on that channel
  after the product's admission, even inactive → active (FR-093, Q1 A; read from the admissions
  ledger; the hook sets `post_admission_status_seen`). **N2**: every token removal the hook makes
  deletes that (channel, product) admissions row in the same transaction; the next admission by the
  apply job inserts a fresh row, so the exemption applies again — test case: admit → first
  channel-status write (exempt) → later inactive → active (evicted, row deleted) → re-admit → first
  channel-status write after re-admission exempt again;
  **inherit cases (FR-092 as worded before the 2026-11-30 amendment)**: (1) on a governed channel, a stored channel
  status `inactive` cleared to inherit while the global status is active ⇒ a reactivation: membership
  removed in the same transaction, re-admitted ≤ 5 min; (2) the same clear while the global status is
  inactive ⇒ not a reactivation (nothing removed, nothing marked); (3) the first channel-status write
  after admission that writes inherit is still exempt (FR-093); a write that does not move status to active is no reactivation; never on the governed
  channel before admission, admitted ≤ 5 min (US4-6, FR-059, SC-005); a product deactivated, archived
  or deleted is never re-admitted while so (FR-079, N5); remove + re-admit keeps
  channel-scoped values.
- [x] T068a [B] (owner decision 2026-11-30, after `specs/193-admin-form-extensions/` D-300.8 made
  each bulk product write `product.bulk_update.item`, never hookable) A bulk edit — inline, queued,
  assistant tools — never switches on a product on a governed channel: global status inactive →
  active, or the channel status → active on that governed channel (the first-write exemption does not
  apply to a bulk edit), fails that product as `governed_reactivation`
  (`PRODUCT_REACTIVATION_GOVERNED`, en + pl), writes nothing for it, and the rest proceed. Decided in
  `catalog` from the kernel membership governor (no hook, no call into PVR); nothing refused while the
  module is off. Tests: `BT/integration/product_visibility_rules/admission.test.ts` (replaces the
  bulk eviction case), `BT/integration/catalog/bulk-update-governed-channel.test.ts` (off-state),
  `CAT/backend/services/catalog-bulk-update.service.test.ts`,
  `CAT/backend/services/catalog-admin-bulk-reactivation.test.ts`,
  `CAT/backend/hookable-status-writers.test.ts` (constant-named actions resolved).
  *Final-review note (2026-11-30, FR-113)*: "bulk restore … stay hooked" no longer holds. A bulk
  restore of a product whose global status is active, on a governed channel, fails the same way
  (refused inside its `product.bulk_update.restore` Command); the bulk channel status runs
  `product.bulk_update.scoped_status` and is refused inside it too. Neither is hookable, so a bulk
  run leaves no website-rule row behind its undo. Tests: `admission.test.ts` (bulk restore refused /
  allowed, queued restore + undo, bulk scoped path not hooked), `bulk-update-governed-channel.test.ts`
  (both paths, off state), `catalog-bulk-update.service.test.ts`,
  `catalog-admin-bulk-reactivation.test.ts`.
  *Post-admission note (2026-11-30, research R-11 resolved)*: the first-write exemption now also
  needs the write's effective `before` to equal `website_rule_admissions.admitted_channel_status`
  (recorded at admission through `catalogProductReadPort.listChannelStatuses`; existing rows `null`,
  never exempt), so admit → bulk channel status `inactive` → editor `active` evicts again. Migration
  `Migration20261130T111117ProductVisibilityRulesAdmittedChannelStatus`. Tests: `admission.test.ts`
  (bulk path, recorded status, Q1 A pending case, null row), `PVR/backend/services/website-rule.reactivation.test.ts`,
  `CAT/backend/services/catalog-product-read.channel-statuses.test.ts`,
  `BT/contract/catalog/product-read-port-channel-statuses.test.ts`.
- [x] T069 [B] ("hook not run" case built with T068) Off-state test `BT/integration/product_visibility_rules/off-state.governance.test.ts`:
  module off ⇒ no write refused or skipped, hook not run, pending-admission scoped values refused as
  today (FR-073).
- [x] T070 [A] (after T060, T063, T066) **FR-093 (I-4)** — the refusal seam is
  `resolveRequestScope` (`CAT/backend/services/scoped-values-state.ts:181-215`, `not_a_member` at
  `:204`), shared by the save (`commands/scoped-values.commands.ts:127,284,298`), the import / connector
  path (`services/scoped-values-import.ts:241`), the scope resolution of the scoped-values service
  (`services/scoped-values.service.ts:50`, L1) and the read (`scoped-values-read.service.ts:324`), plus
  the twin checks in `product-scopes.service.ts:243` and `url-key.service.ts:275`. **N6**: every one of
  these writers stores pending values for a governed channel (connector `applyScopes`, CSV import,
  admin save, copy to channels, scopes update, URL keys) — FR-093 as approved by the owner. Add an option
  `governedPending: ReadonlyMap<channelId, languages[]>` that **callers** build from
  `productRuleGovernancePort.governedChannels()` (presence-probed; absent ⇒ empty ⇒ today's
  `SCOPE_INVALID`) and the channel's own languages; `resolveRequestScope` itself stays pure. Writes
  for a governed channel the product is not a member of are stored and never add a membership.
  **Read side (decided, R-11)**: the admin read at `scoped-values-read.service.ts:324` accepts a
  governed pending channel for an unrestricted caller (shows the pending values, documented in T094);
  for a restricted caller the product is already subject to FR-033. Failing test first
  `BT/integration/product_visibility_rules/pending-admission-values.test.ts`, driven through
  `catalogProductScopeWritePort.applyScopes`, the CSV import, the admin save, copy to channels, the
  scopes update and the URL-key write: a write before
  admission is stored, readable by an unrestricted admin, the product appears on admission with those
  values, a write on an ungoverned non-member channel is still `SCOPE_INVALID`.

**Verification**: `pnpm --filter @endora-commerce/platform exec vitest run src/kernel/sales-channels`;
`pnpm --filter backend exec vitest run test/unit/kernel/channel-product-bridge-writers.test.ts test/contract/sales_channels/governed-membership.contract.test.ts test/contract/sales_channels/error-details-visibility.contract.test.ts test/integration/catalog/bulk-update-governed-channel.test.ts test/integration/product_visibility_rules/admission.test.ts test/integration/product_visibility_rules/pending-admission-values.test.ts test/integration/product_visibility_rules/off-state.governance.test.ts test/contract/kernel/harness-parity.test.ts`;
`pnpm --filter backend run check:kernel-boundary && pnpm --filter backend run check:platform-surface && pnpm --filter backend run check:port-catches && pnpm --filter backend run check:container-imports`.

### ✅ Review checkpoint 1 — backend block (after Phases 1 – 7)

Independent QA, code and security review in parallel, on a model other than the
author's, against `threat-model.md` TM-1 – TM-14 (re-review Phases 4, 5a/5b, 7); `endora-commerce-product-owner`
checks the **ungated** backend FRs — FR-001 – FR-036, FR-038, FR-050 – FR-062, FR-070 – FR-073,
FR-075, FR-077 – FR-088, FR-092, FR-093 — traceability (M5, L6; FR-074 and FR-076 are UI strings and
the activation text, accepted at checkpoint 2). FR-037, FR-039 – FR-043, FR-090, FR-091 are gated on spec 192 and
are reviewed at checkpoints 3a – 3c only. Gate: findings closed before Phase 8.

### Checkpoint 1 fix round — F1

Owner rulings and coordinator decisions of 2026-11-26 (catalog, price_lists, inventory,
import_export, contracts, spec).

- [x] F1-1 Price-book header and list `rowCount` / `tierStarts` and a price-history entry's
  `lineCount` recounted over the rows a narrowed admin can list (FR-094 amended);
  `BT/integration/price_lists/book-header-count-visibility.test.ts` (the two `it.fails` flipped;
  tier starts, history and duplicate cases added).
- [x] F1-2 Stock CSV export and import refused `403` to a restricted or no-category admin (FR-085,
  FR-086 amended); `BT/integration/import_export/stock-csv-visibility.test.ts` (module-off case
  included).
- [x] F1-3 A URL key held by a hidden product's redirect is taken for a narrowed operator, no
  takeover (Edge Cases); `BT/integration/catalog/url-key-takeover-visibility.test.ts`.
- [x] F1-4 Warehouse totals (`GET /warehouses`, `/warehouses/:id`) narrowed (FR-083 note);
  `other-admin-reads.test.ts` + `off-state.other-admin-reads.test.ts`.
- [x] F1-5 Changesets: `202-inventory-admin-visibility.md` added; import-export, price-book grid and
  catalog changesets amended (stock CSV, book counts, URL-key detail fields as a type change).
- [x] F1-6 One shared `degrades-without` shell: `createDegradingAdminProductVisibility` (contracts);
  catalog, price_lists and inventory adapters keep only their extras (behaviour unchanged).
- [x] F1-7 URL_KEY_* detail fields optional stated as a type change in
  `.changeset/202-catalog-admin-visibility.md` (minor: `0.x`, D-225); admin readers already guard.
- [x] F1-8 T043 guard walks every `pageProductsByAdminName` caller in `packages/`
  (`admin-name-page-scope.test.ts`).
- [x] F1-9 T041 — `catalog/src/backend/hidden-product-guard.interceptors.test.ts`: no `phase: 'pre'`
  registration targets an in-handler route; residual risk in research R-20.
- [x] F1-10 `PRICE_BOOK_ROW_LIMIT` / `PRICE_BOOK_ROW_OVERLAP` accepted oracles (spec Edge Cases,
  research R-20).
- [x] F1-11 QA W1 — `catalogue-prices-changed-event.test.ts` records at emission; 3 isolated runs green.
- [x] F1-12 QA G3 — `off-state.catalog-references.test.ts` (FR-080 grouped / bundle, FR-082 holder
  naming, redirect takeover, FR-094 header count, with the module off).

### Checkpoint 1 fix round — F2

- [x] F2-1 Governor enlisted in the caller's transaction: token write audits through `recordWithin`
  and defers the cache drop through `afterScope`; refuse and skip leave nothing (unit tests).
- [x] F2-2 The container holds a frozen register-only governor facade, not the registry (both
  composition roots). The caller's module id is not checked: the contribution is one platform-wide value.
- [x] F2-3 Channel delete onto a governed default: no orphan count in details or sentences; a
  composition without the membership port fails closed. `for share` on the attachment row: not done
  (needs a new port method; the hourly reconcile covers the race).
- [x] F2-4 Reconcile after a presence change (an epoch every process bumps on a presence transition,
  through the new `effectiveState.onPresenceInstalled`), not after a worker stall.
- [x] F2-5 `governedChannels()` resolves channels in one `listAll`; `governingFor(channelId)` for the
  single-channel questions and the deleted-channel sweep uses the batch.
- [x] F2-6 A channel delete's `sales_channels.lifecycle_changed` is pinned on the emitting side.
- [x] F2-7 `WebsiteRuleService.limits` frozen at composition; tests use `withLimits`.
- [x] F2-8 Bridge-writer ledger scans `backend/src` and any `${….table}` write (no new writer).
- [x] F2-9 Task-id prefixes dropped from this spec's comments in the owned packages.

---

## Phase 8 — Admin UI (US2, US4, FR-023 banner, FR-024, FR-071, FR-074; TM-4, TM-13, TM-14)

- [x] T071 [P] Failing component tests `admin/test/modules/product_visibility_rules/ConfigurationPage.test.tsx`:
  categories, designations (only designatable books offered; not-in-force reason shown), role mapping
  (target `unrestricted` offered; `platform_admin` and self-lifting roles shown "unrestricted — cannot
  be mapped"; "sees no products" listed; `mapping_without_effect` and FR-086 warnings shown),
  read-only for `:read` and for a non-unrestricted caller (TM-4 c).
  *(Done: 13 cases; read-only also for a manage holder whose own role is restricted.)*
- [x] T072 `PVR/admin/pages/ConfigurationPage.tsx` + API client; admin-kit primitives only (IX).
  *(Done: page + sections, API client, enum labels; module's admin layer and generated registry.)*
- [x] T073 [P] Failing tests `…/WebsiteRulesPage.test.tsx`: rule editor (attribute picker limited to
  boolean/choice non-scoped), attach flow with mandatory preview → confirm, stale/expired/capped
  handling, detach; the rule label rendered as text only.
  *(Done: 13 cases incl. the rebuild notice of T079.)*
- [x] T074 `PVR/admin/pages/WebsiteRulesPage.tsx` (+ preview polling).
  *(Done: new rules and renames only — no read of a saved rule's definition exists, so a `change` preview of an attached rule is not offered; see report.)*
- [x] T075 Role screens (R-14): zones `admin_users.roles.list.columns` and
  `admin_users.roles.editor.aside` in `AdminZoneNameSchema` + props map, rendered in
  `packages/modules/admin_users/src/admin/pages/AdminRolesPage.tsx`; module contributions; test
  `admin/test/modules/admin_users/AdminRolesPage.visibility-zone.test.tsx`.
  *(Done: one overview read serves every row; text-only list zone inside the row button.)*
- [x] T076 Product list banner for no-category / restricted callers from the list response's
  `visibility` field (catalog admin, stream A file `CAT/admin/…` — coordinate); test
  `admin/test/modules/catalog/ProductList.visibility-banner.test.tsx` (LOW 15); **TM-14**: confirm the
  admin SPA query cache is dropped on sign-out and on a `401` (admin-shell; fix there if not).
  *(Done: `CAT/admin/components/ProductVisibilityBanner.tsx`; TM-14 confirmed by inspection, no fix needed — no query cache, `App` unmounts the signed-in tree on logout and on the 401 trap.)*
- [x] T077 Failing test first (L3): `BT/unit/product_visibility_rules/activation-texts.test.ts` (moved
  from T078) and the palette-coverage case for the two actions; then palette actions (two), nav entry
  with `requiredPermission`, i18n pl+en for every string incl.
  the FR-073 warning; **TM-13**: the module's activation description and deactivation consequence
  text on `/platform/modules` state that every restricted role becomes unrestricted while off;
  **FR-076 (M10)**: the activation text states that turning it on applies FR-023 at once (unmapped
  roles holding `rfqs:handle` see no products until mapped).
  *(Done: activation texts pinned in en/pl; `open-website-rules`; module reference re-pinned.)*
- [x] T078 Off-state UI test: no nav, palette, zone contribution, banner while off; **TM-14** test that
  a second admin signing in on the same tab sees no list rows cached from the first.
  *(Done: `admin/test/modules/product_visibility_rules/off-state.test.tsx`, `…/second-admin-same-tab.test.tsx`; both green on first run — behaviour predates the change; palette: a case in `BT/integration/product_visibility_rules/off-state.config.test.ts`, both axes, green on PG.)*
- [x] T079 UX pass against `.claude/skills/ux-laws/SKILL.md` (states: loading, empty, error, refused,
  building generation).
  *(Done: loading skeleton, empty states, load/refresh errors with retry, refusals as the server's sentence, read-only notices, building notices on both screens.)*
- [x] T103 [B] **Read and edit a saved rule (FR-053 change, US4-5) + choice option labels** (gap left by T074). Failing tests first in
  `BT/integration/product_visibility_rules/website-rule.test.ts` (read, direct save with a stale `If-Match`, stale change preview,
  option labels), `…/off-state.website-rule.test.ts` (the new route absent while off) and
  `admin/test/modules/product_visibility_rules/WebsiteRulesPage.test.tsx`; then `GET …/product-rules/:id` (`product_visibility:read`;
  definition, version as `ETag`, live attachments), `If-Match` on `POST …/website-rules/previews` (409 `VERSION_CONFLICT` when the rule
  moved), `/attributes` options as `{ key, labelDefault, label }`, and the rule editor opening a saved rule: unattached ⇒ `PATCH` with
  `If-Match`; attached ⇒ `change` preview → confirm (shared preview flow with the attach dialog). contracts/admin-api.md updated.
  *(Done: a rule with grouped conditions — API only — is not opened, so a save cannot drop its groups.)*

**Verification**: `pnpm --filter @endora-commerce/mod-product-visibility-rules build` first (the admin tests read the
module's `dist/admin` through `modules.generated`; rebuild `@endora-commerce/mod-catalog` too after a banner change), then
`pnpm --filter admin exec vitest run test/modules/product_visibility_rules test/modules/admin_users/AdminRolesPage.visibility-zone.test.tsx test/modules/catalog/ProductList.visibility-banner.test.tsx test/unit/palette-coverage.test.ts`;
`pnpm --filter backend exec vitest run test/unit/product_visibility_rules/activation-texts.test.ts`;
`pnpm --filter backend run check:admin-zones`; `pnpm --filter backend exec vitest run test/unit/_i18n/registered-bundles-shape.test.ts`;
`pnpm --filter admin run typecheck && pnpm --filter admin run lint`.
The two backend `vitest run` commands above need Postgres and Redis through the default config; without them, run them from
`backend/` as `pnpm exec vitest run --config vitest.unit.config.ts <paths>` (no services).

### Checkpoint 2 fix round

Designer, QA and T103 findings of review checkpoint 2; owner ruling 2026-11-27 on the threshold copy. Each behaviour fix
landed red test first.

- [x] C2-01 Threshold labels per owner ruling: `gte_zero` "has a catalogue price, including zero (“no fixed price”)",
  `gt_zero` "catalogue price above zero" (pl and en).
- [x] C2-02 Roles: the effect cell ends in words ("Limited to one category") beside the mapping column; "Cannot be mapped"
  once per row with its reason; the table is labelled by the section heading.
- [x] C2-03 Roles: the mapping select stays focusable while its write is in flight (`aria-disabled`, change ignored), shows
  the pending choice, reverts on refusal; busy state per role.
- [x] C2-04 Roles: leaving a mapping for none asks first (kit confirm dialog); the status line says what the role now sees
  (only {category} / no products / all products). The overview does not say which roles handle quote requests, so every
  mapped role is asked, with "if" wording (deviation; a pre-write effect needs a contract change).
  **Resolved** (owner, 2026-11-30): the overview reports `handlesQuoteRequests` per role; only those roles are asked, in definite words.
- [x] C2-05 Preview flow (attach and change): focus moves to Confirm when ready; buttons and selects `aria-disabled` while
  busy; refusals said in the always-mounted polite region; "This is taking longer than usual." with "New preview" after
  ~75 s; one retry on a transport error; "Nothing will change." for 0/0; "Products leaving the channel:".
- [x] C2-06 Sales channels: a failed read is said once; the attach dialog says when every channel already has a rule.
- [x] C2-07 Configuration screen: re-reads the overview every ~8 s while a currency is being rebuilt, stops on unmount,
  says when it is done; read-only reason first; FR-073 off-warning as information; the unmapped notice links to Roles.
- [x] C2-08 Category and rule dialogs offer only active currencies (a saved inactive one stays shown).
- [x] C2-09 Repeated buttons have unique names that start with the visible text (rules, channels, categories, price books,
  conditions); after removing a condition focus moves to the next remove button, else to "add condition".
- [x] C2-10 Rule editor: starts with one condition; says when no attribute can be used; focuses the first invalid field;
  Save and "Preview changes" wait (`aria-disabled`, with the reason) until `/attributes` has loaded; refusals in its polite
  region; after `VERSION_CONFLICT` or a stale change confirm offers "Load the current version" (re-reads, dialog stays open).
- [x] C2-11 Role zones: the editor link reads "Open product visibility" without manage, points at `#role-<id>`, and that row
  takes focus; the role editor's existing unsaved-changes prompt intercepts the link. The list zone reserves its line while
  loading. The shared in-flight overview read is keyed by the signed-in admin's id (no session epoch in the kit).
- [x] C2-12 Product list banner: one sentence with the category name; a sentence without it when the name is null.
- [x] C2-13 Nav: "Website rules" entry after "Product visibility", same permission, absent while the module is off.

### ✅ Review checkpoint 2 — UI block

`endora-commerce-designer` plus independent code and QA review in parallel (on a model other than the author's);
`endora-commerce-product-owner` accepts US1 (except its gated scenarios US1-9, US1-13, US1-14, US1-20), US2 and US4
(except its gated scenarios US4-10, US4-12 and US4-13 — N4, R1; accepted at checkpoint 3c), plus FR-074 and FR-076,
against quickstart.md (M5). Release before checkpoints 3a – 3c ships no gated behaviour: Phases 9a/9b do
not start until spec 192 merges (it merged on 2026-11-30, PR #2009).

---

## Phase 9a — lines, picker, marker (US3, FR-037, FR-039 – FR-043, RQ-2 C; TM-15)

**Gate met**: spec 192 (issue #1901, PR #2009) merged to `master` on 2026-11-30. This branch merged
`master` `ba325b30f`. **Re-designed 2026-12-02** with the owner answers
Q1 – Q4 (spec.md *Session 2026-12-02*). The design is plan.md § *Phases 9a / 9b — design*, research
R-23 (line checks) and R-24 (9b allowance). Every path and line below was re-measured on that tip.

**Merged `origin/master` (`ba3d2bc255`) (2026-12-02)**, before 9a-1; see plan.md
§ *Sequencing*. Re-checked every path and line cited in T080 – T093 against the merge:
- **Unchanged**: every cited line. Master touched none of the cited `quote_requests`, `carts`,
  `orders/backend/routes.ts` and `orders` services files (one comment line in
  `quote-request-notification.entity.ts`, which nothing here cites), nor the admin-kit picker /
  browser, nor the cited `inventory`, `catalog` and PVR services. `CON/product-scopes.ts:365`
  (`ProductAvailabilityScope`) is still line 365.
- **Changed, no line cited**: `orders/backend/index.ts` (T081 wires the shell there) lost the
  deprecated `orderTransitionPort` registration and imports (186 T107); `orders/backend/plugin.ts`
  one line. `CON/catalog.ts` (T086's list row and detail schemas) lost the removed narrow write ports
  and their types; `CON/errors.ts` (T080a's `PRODUCT_NOT_IN_VISIBILITY_CATEGORY`) gained the
  191 join-request codes, `REGISTRATION_CONFLICT_CHANGED`, `COMMAND_FIELD_INPUT_MISSING` and
  `FIELD_PROJECTION_INVALID`: add the code where
  the catalog / visibility group sits, not by line.
- **T070's writers**: `catalogProductScopeWritePort` is gone; the connector write is
  `catalogProductCommandPort.applyScopedValues`, which runs the same `runScopedImport`. The PVR
  integration tests call it. `product.scopes.update` is now a hookable scoped writer of the product
  field set, and the bulk channel status (`product.bulk_update.scoped_status`) its rule-check-only
  writer (merge commit message).

What 192 changed, and where this phase meets it:
- **Writes**:
  - Admin create and modify are the Commands `makeCreateOnBehalfCommand` (`:652`) and
    `makeModifyQuoteRequestCommand` (`:407`) in
    `quote_requests/backend/commands/quote-request-admin-commands.ts`. The route
    (`routes.admin.ts:160`, `:176`) and `quoteRequestCommandPort` (`services/quote-request-command-port.ts:74`,
    `:83`) both run them.
  - The new hookable write `quote_request.share` (`commands/share-command.ts`) gets **no** check and
    **no** hook (Q1).
  - Neither operator action is hookable, and PVR's `dependencies` do not reach `quote_requests`. The
    check therefore runs inside `run`, so **no command hook and no `commandHookOrder` entry** is
    needed (R-23 decision 2).
- **Pairing**: `pairLines` (`services/line-carry-over.ts:84`) decides existing vs new (Q2). A by-id
  pairing can change the variant (`:132`), which is the Q4 case. A `splitFromId` line is unpaired, so
  it is new.
- **Unpriced lines**: 192 allows operator lines with no agreed price (192 FR-013) and refuses the
  share with `QUOTE_INCOMPLETE`. The marker is separate and never blocks the share (Q3).
- **Screens**: 192 rewrote `RfqCreatePage.tsx` and `RfqDetail.tsx`
  (`packages/modules/quote_requests/src/admin/pages/`). Both still mount the admin-kit
  `ProductPicker` / `ProductBrowserDialog` (`RfqCreatePage.tsx:870-886`, `RfqDetail.tsx:1888`), for
  products only (no variant chooser).
- **Orders**: admin create `orders/backend/routes.ts:856`, preview `:876`, reorder `:1483`,
  clone-to-quote `:1507`.
- **Contracts**: `QuoteRequestRecord.sharedWithCustomer` is required. The admin DTO gains `sharedAt` /
  `sharedByAdminUserId`. New codes `RFQ_ALREADY_SHARED`, `RFQ_SHARE_CUSTOMER_UNAVAILABLE` and
  `RFQ_NOT_SHARED` do not overlap this spec's code.
- **TM-15**: 192 adds no SKU or paste-by-SKU input.

### Phase 9a-1 — line checks, backend (block 1 of 3)

- [x] T080a [P] **Port and shell, tests first.**
  - **Failing tests** in `CON/product-visibility.test.ts` and
    `PVR/backend/services/admin-visibility-scope.test.ts`:
    - the shell `createDegradingAdminProductVisibility` (`CON/product-visibility.ts:197`) gains
      `checkLines`, `assertLinesInCategory` and `noFixedPrice`;
    - with the module absent, or a `system` / `unrestricted` scope, these never call the port: they
      resolve, answer visible, or answer an empty set;
    - `assertLinesInCategory` throws `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`;
    - `details` is exactly `[{ path }]` for the offending lines, in input order, with the caller's
      path verbatim and no other key (TM-15);
    - a variant line is judged on its own variant (FR-005);
    - a `no_category` scope refuses every line.
  - **Then**:
    - the method in `PVR/backend/services/admin-visibility-scope.ts` (over `checkLines`, `:197`) and
      the port type (contracts/ports.md §1);
    - **T004 remainder**: `PRODUCT_NOT_IN_VISIBILITY_CATEGORY` joins `ERROR_CODES` (`CON/errors.ts`),
      `PVR/manifest.ts` `errorCodes`, the routing ledger
      (`BT/fixtures/error-code-routing/reference-ledgers.ts`, `to: 'product_visibility_rules'`, with
      the raise site in the reason) and the PVR bundles (en + pl sentence; it names no product or
      category).
  - `noFixedPrice` is declared here but implemented in T085a; until then the stub answers an empty
    set.
  - *Acceptance*: FR-037 / FR-041 refusal shape (admin-api.md §3); TM-15.
- [x] T080 [P] **Failing integration test** `BT/integration/orders/admin-order-visibility.test.ts`.
  - **Refusals**: create, preview, reorder and clone-to-quote refuse an out-of-category product or
    variant. `details` is `[{ path: 'items.<i>' }]` only (no category, price or flag — TM-15) and
    nothing is saved: no order, no working basket, no inline address, no seeded cart, no quote.
  - **Indexes**: `<i>` for reorder and clone is the order line's index in display order.
  - **Preview** answers the refusal, not a per-line `messages` entry (FR-039).
  - **Marker**: no marker field on any order answer.
  - **Unchanged**: the storefront reorder and clone; an unrestricted caller; an API-key intake order
    (it does not pass through these paths).
  - **US1-20**: when a base-book row is removed, an admin order line for that product is refused at
    once, before the flags refresh (live check, OQ-A).
  - **FR-087**: one case submitted with a CRM opportunity hand-off body (R-19).
  - **C1**: the clone-to-quote case is T082's failing test.
  - *Acceptance*: FR-037, FR-039, US1-9, US1-13, US1-14 (no marker on order create; screen half in T086), US1-20, RQ-2 C, TM-15.
- [x] T083 [P] **Failing integration test** `BT/integration/quote_requests/visibility-lines.test.ts`,
  through both the admin route and `quoteRequestCommandPort`.
  - **Create**: a hidden line is refused with `items.<i>`. Nothing is created and **no business id is
    consumed**: the next create gets the next number.
  - **Modify after a share** (lines re-sent without ids, paired by `pairLines` — Q2):
    - (a) a paired out-of-category line keeps quantity and price edits and can be removed (FR-042,
      US3-2);
    - (b) an unpaired line with that product is refused (US3-2 "adds the same product in a new
      line");
    - (c) a `splitFromId` line split off it is refused. A `splitFromId` line sent **without** a
      variant, split off a line whose stored variant is non-qualifying, is refused: it is judged on
      the variant it inherits;
    - (d) a by-id line naming a different variant of the same product is refused when that variant is
      out of category, and accepted when it qualifies; its price and quantity are untouched (Q4);
    - (e) a line whose product changes is refused (US3-1).
  - **Share** of a quote holding an out-of-category line succeeds and re-checks nothing (Q1).
  - **Per variant**: a visible configurable product with one qualifying and one non-qualifying
    variant (US3-5).
  - **FR-087**: one case from a CRM opportunity hand-off.
  - **Regression**: `BT/integration/quote_requests/same-product-lines.test.ts` stays green.
  - *Acceptance*: FR-041, FR-042, US3-1, US3-2, US3-5; Q1, Q2, Q4; FR-087.
- [x] T081 `orders`, admin create and preview.
  - `orders/backend/services/admin-product-visibility.ts` (new): the module-local shell, as in
    `inventory/backend/services/admin-product-visibility.ts`, with the presence probe; wired in
    `orders/backend/index.ts`.
  - **Create**: `OrderCreationAdminService.create` (`order-creation-admin-service.ts:136`) checks after
    `assertNoArchivedProducts` (`:196`) and before the custom fields and addresses.
  - **Preview**: the route `routes.ts:876` checks after `assertCustomerInScope` (`:886`).
  - **Scope**: `OrderCreationAdminService.create` requires `adminUserId: string`; the system scope is
    named (`AdminLineCheckOperator`), never inferred from a missing id (review 3a, D3).
  - **Manifest**: `orders/manifest.ts` gets a `degrades-without` entry for
    `adminProductVisibilityPort` (whenAbsent: "order lines are not checked against a visibility
    category").
  - The API-key intake (`order-api-intake-service.ts`) is untouched: it never calls this service.
  - *Acceptance*: T080's create and preview cases pass (FR-037, FR-039).
- [x] T081a `orders`, admin reorder: `OrderReorderService.reorder` (`order-reorder-service.ts:72`)
  takes the required option `lineCheck: OrderLineCheck` (`AdminLineCheckOperator | { kind: 'buyer' }`,
  `orders/backend/services/admin-product-visibility.ts:78`). The admin route (`routes.ts:1498`) passes
  `{ kind: 'admin', adminUserId }`; the buyer route (`:1476`) passes `{ kind: 'buyer' }`, which checks
  nothing. The check runs after `loadArrangedOrderLines` (`:99`) and before `replaceItemsForCustomer`.
  *Acceptance*: T080's reorder cases (FR-039, per variant, nothing seeded; buyer reorder unchanged).
- [x] T082 `orders`, clone-to-quote: the required `CloneOptions.lineCheck: OrderLineCheck` — the admin
  route (`routes.ts:1523`) passes `{ kind: 'admin', adminUserId }`, the buyer route (`:1540`)
  `{ kind: 'buyer' }`; an `actor: 'operator'` clone with the buyer's check is refused. `OrderCloneToQuoteService.clone` (`order-clone-to-quote-service.ts:56`) checks after
  `loadArrangedOrderLines` (`:80`) and before `rfq.createForCustomer`. The failing case is in T080.
  *Acceptance*: T080's clone-to-quote cases (FR-039, C1; no quote created; buyer clone unchanged).
- [x] T084 `quote_requests`.
  - **Failing unit cases first** in `quote_requests/backend/commands/quote-request-admin-commands.test.ts`:
    which indexes modify checks (unpaired; by-id with a changed variant; `splitFromId`; a paired line
    with an unchanged or absent variant key is not checked), and **with which variant**: the one the
    line will be stored with (the body's key, else the paired row's, else the `splitFromId` row's).
  - **Then**:
    - `QuoteRequestAdminCommandDeps` (`:96`) gains `productVisibility`, wired in
      `quote_requests/backend/index.ts` through a module-local shell
      (`services/admin-product-visibility.ts`, new);
    - **create** (`:652`) checks every line after `operatorLineProducts` (`:732`), before the
      custom-field merge and numbering;
    - **modify** (`:407`) checks after `pairLines` (`:473`) and `planLineGrouping` (`:492`), before
      `em.remove(existing)` (`:498`). Line `i` is checked iff `paired[i] === null`, or its effective
      variant (`body.items[i].variantId` when the key is sent, else the row's) differs from
      `paired[i].variantId`. The check is passed the variant the write loop (`:500` on) will store:
      the body's key, else the paired row's, else the `splitFromId` row's, else `null`. Compute it once
      and use it for both;
    - the scope is `lineCheckScope(shell, operator)`: a named `QuoteRequestOperator`
      (`{ kind: 'admin', adminUserId }` or `{ kind: 'system' }`), never a system inferred from a
      missing id; on the port a customer context is refused in block 9a-3 (T120, FR-095);
    - `quote_requests/manifest.ts` gets a `degrades-without` entry;
    - `share-command.ts` is untouched.
  - *Acceptance*: T083 passes, and `same-product-lines.test.ts` and the existing
    `quote-request-admin-commands.test.ts` stay green (FR-041, FR-042, Q1, Q2, Q4).
- [x] T088 Off-state test `BT/integration/product_visibility_rules/off-state.lines.test.ts`. With the
  module off, the order paths and quote create / modify refuse nothing, and no `noFixedPrice` field
  appears (the field half is extended in T085). With the module **absent**, the `orders` and
  `quote_requests` shells never resolve the port.
  *Acceptance*: FR-073 and SC-003 for the line paths (constitution XVII).

**Verification (9a-1)**:
- `pnpm --filter @endora-commerce/contracts exec vitest run src/product-visibility.test.ts`
- `pnpm --filter @endora-commerce/mod-product-visibility-rules exec vitest run src/backend/services/admin-visibility-scope.test.ts`
- `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/commands/quote-request-admin-commands.test.ts`
- `pnpm --filter backend exec vitest run test/integration/orders/admin-order-visibility.test.ts test/integration/quote_requests/visibility-lines.test.ts test/integration/quote_requests/same-product-lines.test.ts test/integration/product_visibility_rules/off-state.lines.test.ts`
- error-code routing ledger test
- `pnpm --filter backend run check:port-dependencies && pnpm --filter backend run check:port-catches`
- `pnpm -r run typecheck`

### ✅ Review checkpoint 3a — line checks backend

Independent code, security and QA review in parallel, on a model other than the
author's.
- **Security**: TM-15 details shape; the system scope is named (`kind: 'system'`), never inferred
  from a missing id and never "unrestricted";
  refusal before numbering and writes; no hook added.
- `endora-commerce-product-owner` accepts FR-037, FR-039, FR-041, FR-042, US1-9, US1-13, US1-14 (backend half), US1-20,
  US3-1, US3-2 and US3-5 (backend), and the Session 2026-12-02 answers Q1, Q2 and Q4 as built (T083, T084).

### Phase 9a-2 — marker and refusal on screens (block 2 of 3; after 9a-1)

- [x] T085 [A] **Failing contract test** `BT/contract/catalog/no-fixed-price-field.contract.test.ts`
  (C1).
  - `noFixedPrice: true` appears on `GET /api/v1/admin/catalog/products` rows and on
    `GET …/products/:id` only for a restricted caller whose only met condition is `gte_zero` at price
    0.
  - It is absent for unrestricted callers (byte-identical answers, SC-003) and with the module off.
  - **M7**: the admin quote line (`GET`, `PATCH`, `POST /api/v1/admin/quote-requests[/:id]`,
    `POST …/:id/share`) carries `noFixedPrice: true` for such a line, whatever its agreed price; it is
    absent for unrestricted callers.
  - The customer's quote replies never carry it.
  - *Acceptance*: FR-043, M7, OQ-12, SC-003.
  - *Build note (2026-12-04)*: the catalogue is `visibility-lines-fixture.ts`'s plus a second
    category "EUR ≥ 0" for the marker operator, with `103` and the configurable product's red variant
    at EUR 0 (flags rebuilt). The unrestricted cases also compare the list and detail byte for byte
    with the module-off answers. DB-backed: written and type-checked, run on CI; the failing-first
    evidence is the unit cases of T085a / T085b (the positive cases cannot pass before them).
- [x] T085a `noFixedPrice(scope, productIds)` in `PVR/backend/services/admin-visibility-scope.ts`, read
  from the flags tables (`has_positive`, the served generation, in-force designations only), with a
  unit case.
  - `catalog`: the admin list row and detail schemas in `CON/catalog.ts` gain the optional
    `noFixedPrice?: true`.
  - `catalog/backend/services/admin-product-visibility.ts` decorates the list page and the detail
    for a restricted scope (one call per page).
  - Changeset.
  - *Acceptance*: T085's catalog cases.
  - *Build note (2026-12-04)*: **deviation** — `CON/catalog.ts` has no Zod schema for the admin list
    row or the detail (the route's `serializeAdminProduct` is local), so the field is published as
    `adminProductNoFixedPriceSchema` / `AdminProductNoFixedPrice` in `CON/product-visibility.ts`,
    beside `adminProductListVisibilitySchema`. The decoration is `withNoFixedPrice(visibility, scope,
    rows)` in `catalog/backend/services/admin-product-visibility.ts`, reached through
    `CatalogRequestVisibility.withNoFixedPrice(request, rows)`; `batch-by-id`, variant rows and the
    write answers are not decorated. The port's read marks a product visible through a `gte_zero`
    condition with no `has_positive` row at any condition's currency and served generation; a scope
    with no `gte_zero` condition reads nothing. Changeset
    `.changeset/product-visibility-rules-no-fixed-price-marker.md`.
- [x] T085b `quote_requests`: `quoteRequestItemSchema` (`CON/quote-requests.ts:46`) gains
  `noFixedPrice?: true` (admin replies only, documented like `referencePrice`).
  - `RfqAdminService.getById` (`rfq-admin-service.ts:503`) and every admin answer of the full quote
    run `checkLines` through the T084 shell for a restricted scope.
  - Customer serializers are untouched.
  - Changeset.
  - *Acceptance*: T085's quote line cases.
  - *Build note (2026-12-04)*: the T084 shell gains `noFixedPriceLines(operator, lines)` (over
    `checkLines`); `RfqAdminService` routes every `serializeFull(…, true)` — detail, create, modify,
    share, approve, cancel, assign — through one private `#adminView`, which returns the serializer's
    object untouched when nothing is marked. `QuoteRequestAdminCommandDeps.productVisibility` narrows
    to `Pick<QuoteLineVisibility, 'assertLinesInCategory'>`. Unit cases:
    `quote_requests/backend/services/admin-product-visibility.test.ts`,
    `rfq-admin-service-no-fixed-price.test.ts`.
  - *Build note (2026-12-04, review fixes)*: the six writes (create on behalf, modify, share,
    approve, cancel, assign) answer through `#adminViewAfterWrite`: a failed `noFixedPriceLines`
    read after the Command committed logs the whole error (`{ err, quoteRequestId, operation,
    operatorKind, adminUserId }`, error level) and answers the serializer's dto unmarked, so a
    retried create no longer duplicates the quote. `getById` still fails loud. Admission is
    unchanged (`assertLinesInCategory`, before commit, fail-closed). `RfqAdminServiceDeps.log?`
    is filled from the module's `options.log`. `GET /api/v1/admin/catalog/products/:id` is now
    `onRequest: noStore` like the list (the hidden-product guard is an app-level `preHandler`, so it
    still answers first); `visibility-list.test.ts` probes the detail header (DB-backed).
- [x] T086 [P] **Failing component tests.**
  - **Admin-kit picker and browser** (`admin/test/kit/kit-pickers.test.tsx`,
    `admin/test/kit/kit-product-browser.test.tsx`):
    - the marker shows only when the host passes `showNoFixedPriceMarker` and the row has
      `noFixedPrice`;
    - there is no marker without the prop, and none for unrestricted callers (US3-3, OQ-12).
  - **Quote screens** (`admin/test/modules/quote_requests/RfqCreatePage.no-fixed-price.test.tsx`,
    `RfqDetail.no-fixed-price.test.tsx`):
    - the exact texts are en "no fixed price" and pl "brak ustalonej ceny";
    - the marker shows while the line has no agreed price above 0 and hides once a price > 0 is
      typed or stored (Q3);
    - it stays on the line in the picker or search;
    - it is distinguishable from 192's unpriced note (`rfqCreate.line.priceMissing`): a different
      element and text;
    - the share action's enabled state is the same with and without the marker.
  - **Order screens**: a case in `admin/test/modules/orders/OrderCreatePage.product-browser.test.tsx`
    asserts no marker on order create.
- [x] T087 Implement T086.
  - `ProductBrowserItem` (`product-browser/types.ts`) gains `noFixedPrice?: boolean`, mapped in
    `product-browser-api.ts`.
  - `ProductPicker.tsx` and `ProductBrowserDialog.tsx` take the prop `showNoFixedPriceMarker` and
    render an admin-kit `Badge`.
  - `RfqCreatePage.tsx` and `RfqDetail.tsx` pass the prop and render the line badge under the Q3
    rule.
  - The fixed texts go in the admin-kit bundle (en + pl, not editable).
  - Changeset.
  - *Acceptance*: T086 passes (FR-040, FR-043, Q3, US3-3, US3-4, OQ-12, RQ-2 C).
  *Build note*: one kit component, `NoFixedPriceMarker` (neutral outline `Badge`, words not colour),
  used by the picker, the browser and both quote screens. The texts are `productBrowser.marker.noFixedPrice`
  in the kit's `core` bundle (`packages/modules/_i18n`, where the other `productBrowser.*` keys live).
  In **Modify** Q3 reads the agreed field as typed (it opens with agreed ?? desired), so a line whose
  customer proposed a price above 0 shows no marker there while the overview (stored agreed price
  null) shows it — product-owner to confirm. The picker's marker is per product; a stored line's is per
  variant (the server's). `batch-by-id` needs no field: the picker warms its selection through
  `GET /products/:id`, which carries it; only catalog's own screens call `batch-by-id`.
  *Build note (2026-12-04, review fixes)*: **Modify** no longer reads the opening field as agreed:
  a kept or split line shows the marker while its stored `agreedUnitPrice` is not above 0, until
  the operator edits the field (text differs from the card's opening value, `baselineLines`; a
  split line compares to its source line's), after which the typed price decides; an added or
  switched line keeps the typed rule; Overview unchanged. Supersedes the "product-owner to confirm"
  above. `NoFixedPriceMarker` gains a darker border (`border-muted-foreground/50`) and a decorative
  `Tag` icon so it is not read as the *Inactive* outline badge. The QA characterisation case is in
  `RfqDetail.no-fixed-price.test.tsx`, flipped, with typing, edit-to-0 and split cases.
- [x] T087a **Refusal on screens, failing tests first**
  (`admin/test/modules/orders/OrderCreatePage.visibility-refusal.test.tsx`,
  `admin/test/modules/quote_requests/RfqDetail.visibility-refusal.test.tsx`, and a case in
  `RfqCreatePage.*`):
  - a `PRODUCT_NOT_IN_VISIBILITY_CATEGORY` answer marks the rows named by `details[].path`
    (`items.<i>` → the i-th line the page sent) and shows the translated sentence once;
  - on `OrderCreatePage.tsx`, a preview refusal leaves the form editable and marks the lines.
  - Then implement in the three pages.
  - *Acceptance*: FR-037, FR-041 "naming the lines" as the operator sees it; no product data in the
    message.
  *Build note*: the reading is shared in admin-kit (`productVisibilityLineRefusalOf`,
  `refusedLineKeys`); each page captures the keys of the lines it sent at send time and maps
  `items.<i>` through them. The row note is a module key, `visibility.line.outside` in `orders` and
  `quote_requests` (en "Outside your visibility category", pl "Poza Twoją kategorią widoczności" —
  owner to confirm), with an icon; the sentence is shown once. `ProductPicker` gained `invalid` /
  `ariaDescribedBy` so Modify can tie the note to the product field. Beyond the task: Save / Create
  stay disabled while a marked line remains (in Modify, while the save would still send it — quantity 0
  leaves it out), and a refused save (not a background preview) moves the
  focus to the first marked line. `RfqCreatePage.visibility-refusal.test.tsx` holds the quote-create
  case.
  *Build note (2026-12-04, review fixes)*: row note `visibility.line.outside` now "Outside your
  visibility category. Remove this line to continue." (pl "Poza Twoją kategorią widoczności. Usuń
  pozycję, aby kontynuować."); while a marked line remains the sticky bar's note is
  `visibility.refused.hint` ("Remove the marked lines to continue.", in `orders` and
  `quote_requests`), describing the primary (D16 pattern). The refusal sentence is its own state on
  all three screens and goes once no marked line would be sent; other errors stay (a refusal naming
  no line still shows as the error). The order preview message sits in an always-mounted
  `role="status"` wrapper (inner Alert `live="off"`). Note rows top-aligned; focused fields get
  `scroll-mb-32` (WCAG 2.4.11); Modify's `save` returns early while `refusedOnForm` (guards the
  leave dialog's `saveRef`). Index-shift cases on both create screens: a line added through a group's
  own *Add product* is held after a line the create sends later, so `items.0` is not the first line
  held; each case fails under the mutation "create `sentKeys` from the unfiltered lines" (verified,
  then restored). The preview-path mutation is killed by the invalid-quantity case.
  `admin/test/kit/kit-refused-line-keys.test.ts` installed from QA.
- [x] T087b Documentation and release for 9a.
  - The PVR module page (en + pl) gains the line refusal code and the order / quote line row of the
    timing table. *(Amended 2026-12-03)* The *Not in this release* rewrite and the 9a-1 upgrade-note
    items (D1 breaking changes, P4) moved to T132 / T133; T087b removes only the marker sentence
    from *Not in this release* and, if T132 has not merged yet, the line-check sentence too. It is
    never edited at the same time as T132 – T134 (plan.md § *Parallel builders*).
  - The `orders` and `quote_requests` module pages each get a sentence on the refusal.
  - The release note section in `docs/docs/upgrading-an-instance/0.114.0.md` (+ pl) for the marker
    and the screens only.
  - Regenerate the OpenAPI baseline (`backend/test/fixtures/openapi-baseline.json`) and run
    `manifests:generate` (never hand-merge).
  - Changesets for `contracts`, `orders`, `quote_requests`, `catalog`, `admin-kit` and PVR.
  - *Acceptance*: `module-documentation.md`, `release-intent.md`, and the OpenAPI baseline contract
    test green.
  *Build note (2026-12-04)*: docs only, after T132 – T134 merged. PVR page (package `docs/` + pl):
  *A refused line on the screens* under *Order and quote lines* (row note, the server's sentence
  once, which button stays disabled and what lifts the mark per screen); a new section *The "no
  fixed price" marker* (who sees it, where, hidden once priced on screen but answered by the API
  whatever the price, the Modify-versus-Overview difference, information only); the timing row for
  the line check and the marker; three surface-table rows (new line refused, existing line kept,
  `noFixedPrice` on list / detail / quote lines); *Not in this release* keeps only the sales-team
  allowance sentence. `orders` and `quote_requests` pages (+ pl): one paragraph each.
  `0.114.0.md` (+ pl): two operator bullets (screens, marker), the `noFixedPrice` API bullet, and
  the breaking `QuoteLineVisibility.noFixedPriceLines` bullet. The four changesets already named
  contracts, orders, quote_requests, catalog, admin-kit, i18n and PVR, all minor: unchanged. The
  OpenAPI baseline was **not** regenerated here (verified unchanged on CI after T085 – T085b) and
  its contract test did not run locally (no Docker); no manifest or registry changed, so
  `manifests:generate` was not needed. Pins by name; `check:docs-translations`,
  `check:module-docs`, `check:doc-snippets`, `check:language`, `check:release-intent --since
  origin/master` and the docs build (en + pl) green. For the product owner: the Modify-versus-
  Overview marker difference and the row note wording "Outside your visibility category" / "Poza
  Twoją kategorią widoczności" are documented as built and still await confirmation.
- [x] T088 (extend) Off-state: the `noFixedPrice` fields are absent with the module off.
  *Build note (2026-12-04)*: `off-state.lines.test.ts` gains an "EUR ≥ 0" operator and `103` at EUR 0;
  on, the catalog list, detail and quote line carry the marker (baseline); off on either axis none
  does and the port is not called.

**Verification (9a-2)**:
- `pnpm --filter backend exec vitest run test/contract/catalog/no-fixed-price-field.contract.test.ts test/integration/product_visibility_rules/off-state.lines.test.ts test/contract/quote_requests`
- `pnpm --filter admin exec vitest run test/kit/kit-pickers.test.tsx test/kit/kit-product-browser.test.tsx test/modules/quote_requests test/modules/orders/OrderCreatePage`
- OpenAPI baseline contract test
- `pnpm run check:language`

### ✅ Review checkpoint 3b — marker and screens

The same reviewers as 3a, plus `endora-commerce-designer`: marker legibility, distinct from the unpriced state, pl
text fit.
`endora-commerce-product-owner` accepts:
- FR-040: products are narrowed by the list of Phase 5a. The variant half is the server's (T083 per
  variant), because no quote screen has a variant chooser.
- FR-043.
- US3-3 and US3-4.
- US1-14 (screen half: no marker on order create) and the refusal as the operator sees it (T087a).
- Q3 (hide once priced) as built (T086, T087).

## Phase 9a-3 — restricted-role refusals (FR-095 – FR-103, US5, SC-010; owner decisions 2026-12-03 D1 – D5, D7 – D10, P1 – P4)

**Design**: plan.md § *Block 9a-3 — design*, research R-25, contracts/admin-api.md §4, ports.md §7,
events-and-errors.md §2, threat-model.md TM-17 – TM-19. Measured when 9a-1 was built, before the squash.
**Analyze gate**: the spec (header, 2026-12-03) requires FR-095 – FR-101 to be re-analysed before
they are built. **Met 2026-12-03**: `endora-commerce-product-owner` ran `speckit.analyze` (round 6,
`analysis.md`) clean on this plan and these tasks, and answered the items of plan.md § *Open for the
product owner* (spec.md D11 – D14; FR-100, FR-102 amended).
**Sequencing**: after 9a-1 (met). Runs as stream D in its own checkout, in parallel with 9a-2
(stream C) — code files disjoint (plan.md § *Parallel builders*); the generated artefacts and the
release / docs files are serialised (T132 – T134 vs T087b). Before starting: `git log` the files below
against `origin/master` for drift, as the Phase 9a gate note did.
**Failing first**: every test task below names which of its cases fail today. Cases marked
**regression pin** pass on the current tree and must stay green; they are not evidence of the change.

### Part 9a-3a — refusals, backend (checkpoint 3d-1)

- [x] T118 [P] **Port caller rules, failing unit tests first** (FR-095, D3, P3).
  - `quote_requests/backend/services/command-port-operator.test.ts` (extend):
    - **fails today**: `kind: 'customer'` with no administrator throws `HttpError` `403 FORBIDDEN` with
      no `details`;
    - pins: an impersonation actor (`kind: 'customer'`, `actorAdminUserId` = the real administrator)
      answers `{ kind: 'admin', adminUserId: <real> }`; `kind: 'admin'` with no id throws a plain
      `Error`; `system` / API key answer `{ kind: 'system' }`.
  - `quote_requests/backend/services/quote-request-command-port.test.ts` (extend), **fails today**: for
    each of `create`, `update`, `setCustomFieldValues`, `assign`, `approve`, `cancel`,
    `sendDocument`, with the operator dep throwing the 403: the method rejects with it **even when
    its input is invalid** (no `VALIDATION_FAILED`, no `source` 422 first), and `admin()` /
    `documents()` are never called.
  - Then T120.
- [x] T119 [P] **Failing integration test** `BT/integration/quote_requests/command-port-callers.test.ts`
  (new), resolving `quoteRequestCommandPort` from the container and running each call inside a
  `TenantContext`:
  - **US5-7, fails today**: a customer context (no impersonation) calling each of the seven methods
    gets `403 FORBIDDEN`; nothing is written — no quote row, no history row, no audit entry, no
    notification, and the next operator create gets the next business number (none consumed). Run
    once with `product_visibility_rules` **off**: still `403` (P3).
  - **US5-8, regression pin** (9a-1 already resolves the impersonating administrator): an
    impersonation context whose real administrator is domestic adds an out-of-category line through
    `create` and `update` → `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`, `details = [{ path: 'items.<i>' }]`;
    with an unrestricted real administrator the same call succeeds.
  - **US5-9 port half, regression pin**: under `withSystemScope` and under an API-key context, `create`
    with an out-of-category product succeeds with the module on.
  - *Acceptance*: FR-095, FR-096 (port), US5-7, US5-8, US5-9.
- [x] T120 Implement T118 / T119 (`quote_requests`).
  - `command-port-operator.ts`: the customer branch throws `new HttpError(403, ERROR_CODES.FORBIDDEN,
    '…')` (English, generic; no token, no details). Update the file's doc comment: the customer context
    is refused, never read as the system.
  - `quote-request-command-port.ts`: every method resolves `await this.deps.operator()` as its first
    statement, then parses; `#options` takes the resolved operator instead of resolving it.
  - `CON/quote-requests.ts`: the `QuoteRequestCommandPort` doc comment (`:1322`) and the
    `create` note (`:943`) state the caller table of ports.md §7 (doc-comment hunk only).
  - *Acceptance*: T118, T119 pass; `quote-request-admin-commands.test.ts`,
    `BT/integration/quote_requests/visibility-lines.test.ts` stay green.
- [x] T121 [P] **Contracts, failing tests first** (`CON/product-visibility.test.ts`, extend):
  - `isRestrictedAdmin(shell, id)`: absent ⇒ `false` and the port is never resolved; `system`,
    `unrestricted` (each `reason`) ⇒ `false`; `restricted`, `no_category` ⇒ `true`; a throwing port
    while present ⇒ rejects (not caught).
  - Then add `isRestrictedAdmin` and `PRODUCT_VISIBILITY_RESTRICTED_REASON` (`CON/product-visibility.ts`);
    `ImpersonationPort.assertMayStart({ adminUserId })` (`CON/admin-users.ts:295`, doc block with the
    owner-off sentence); `adminMeResponseSchema` (`CON/admin.ts:101`) gains
    `productVisibilityRestricted: z.literal(true).optional()`; `productVisibilityRoleWarningSchema`
    (`CON/product-visibility.ts:512`) gains `integrations_manage`, `customers_impersonate`.
  - *Acceptance*: contracts unit tests and `pnpm -r run typecheck` (the new port method makes
    `admin_users`' adapter fail to compile until T125 — land T121 and T125 in one commit, or stub
    `assertMayStart` to the T125 behaviour).
  - *Built 2026-12-03 (block 9a-3a)*: everything above except the
    `productVisibilityRoleWarningSchema` widening, which moved to **T131**. Widening the enum makes
    `PVR/admin/lib/labels.ts`'s exhaustive `roleWarningLabels` fail to compile, so it needs T131's
    labels and bundle keys in the same change; the server emits neither warning before T131. The
    `ImpersonationPort.assertMayStart` hunk landed with T125.
- [x] T122 [P] **API-key refusal, failing tests first** (FR-098, FR-100).
  - Unit `api_keys/backend/services/api-key-service.product-visibility.test.ts` (new), **fails
    today**: with the reader answering restricted, `create` rejects `403 FORBIDDEN` with
    `details` exactly `{ reason: 'product_visibility_restricted', code:
    'product_visibility_restricted_api_key_create' }`; the binding ports are never called; no
    `API_KEY_SCOPE_NOT_HELD` even when the scopes exceed the issuer's; no row persisted, no audit.
    Unrestricted: today's behaviour (the existing `scope-ceiling.test.ts` cases stay green).
  - Integration `BT/integration/api_keys/product-visibility-refusal.test.ts` (new):
    - **US5-1, US5-2 (fail today)**: a domestic role and a fail-closed role, each holding
      `integrations:manage`, `POST /api/v1/admin/api-keys` → the refusal; no key listed afterwards,
      no `bearerToken` in the body; en and pl sentences by the caller's language equal FR-100's texts;
      the body names no category.
    - **P2 (fails today)**: the same answer, byte for byte, for a body binding an existing organisation,
      an unknown one, and none.
    - **US5-4, pins**: platform administrator, a self-lifting role, a role mapped to unrestricted, an
      unmapped role without `rfqs:handle` → `201` as today.
    - **US5-5, pins**: module switched off, and module absent → `201` for the domestic role.
    - **US5-6, pin**: a key created before the role was mapped keeps authenticating with its scopes
      after the mapping (D7).
    - **FR-100 timing (fails today)**: map the role between two creates → the second is refused.
    - `GET` and `DELETE /api/v1/admin/api-keys[/:id]` work for the domestic role (FR-098).
  - Then T123.
- [x] T123 Implement T122 (`api_keys`, `_i18n`).
  - `ApiKeyService` constructor gains a required `issuerRestriction: { isRestricted(adminUserId):
    Promise<boolean> }`; `create`'s `createdByAdminUserId` becomes required `string` (the route is its
    only caller in the tree); the refusal is `create`'s first statement, `details.code` written as a
    literal, with one `warn` log line (request id, administrator id, action; no category).
  - Wiring: `api_keys/backend/index.ts` (beside `listAdminPermissions`, `:81`) builds it from
    `createDegradingAdminProductVisibility({ isPresent: () => effectiveState.isPresent('product_visibility_rules'),
    port: () => lazyPort(ctx, 'adminProductVisibilityPort') })` + `isRestrictedAdmin`;
    `plugin.ts` `IntegrationsModuleOptions` passes it.
  - `api_keys/manifest.ts` `nonBindingDependencies`: the `degrades-without` entry (ports.md §7).
  - `_i18n`: token `product_visibility_restricted_api_key_create` in `FORBIDDEN.tokens`
    (`_i18n/src/manifest.ts:177`), sentences in `_i18n/i18n/{en,pl}.json` (P1 verbatim).
  - *Acceptance*: T122 passes; `check:error-translations`, `check:port-dependencies`,
    `check:port-catches` green.
- [x] T124 [P] **Impersonation refusal, failing tests first** (FR-099, FR-100, P2, D8).
  - Unit `admin_users/backend/services/impersonation-service.product-visibility.test.ts` (new), **fails
    today**: restricted ⇒ `start` rejects with the `…_impersonation_start` refusal after the
    administrator row is read and before `customerAccounts.findById` / `findInOrganization`; no audit
    `recordWithin`, no reason row, no `createSession`. `assertMayStart` gives the same error; it
    resolves for unrestricted and with the reader answering "absent".
  - Integration `BT/integration/admin_users/impersonation-product-visibility.test.ts` (new):
    - **US5-3 (fails today)**: a domestic role holding `customers:impersonate` on
      `POST /api/v1/admin/organizations/:id/impersonate` and on
      `POST /api/v1/admin/customers/:id/impersonate` → the refusal; no `Set-Cookie` for the session or
      the shadow cookie; `GET /api/v1/admin/me` with the admin cookie still answers (session untouched).
    - **P2 (fails today)**: on the customers route the status and body are identical for an existing
      customer, an unknown UUID, a non-UUID id and a soft-deleted customer; on the organisations route
      for an existing and an unknown organisation / customer pair.
    - **US5-4, US5-5, pins**: unrestricted roles and the module off / absent start as today.
    - **US5-13 (D8), pin for the running session**: start while unrestricted; map the role; the
      impersonation cookie still answers a buyer route (`GET /api/v1/cart`) until ended; a second start
      is refused.
    - en and pl sentences equal FR-100's; the body names no category.
  - Then T125.
- [x] T125 Implement T124 (`admin_users`, `customers`, `_i18n`).
  - `ImpersonationService` gains the restriction reader and `assertMayStart(adminUserId)`; `start`
    calls it after `:76-81`, before `:89`. `createImpersonationPort` (`admin-user-ports.ts:166`) exposes
    `assertMayStart`; one `warn` log line per refusal, as T123. Wiring in
    `admin_users/backend/index.ts` / `plugin.ts:146` as in T123; the
    `degrades-without` entry in `admin_users/manifest.ts` `nonBindingDependencies`.
  - `customers/backend/routes.admin.ts`: the impersonate route's pre-handlers become
    `[requireAdmin('customers:impersonate'), refuseRestrictedImpersonationStart, requireCustomerId,
    requireCustomerExists]`; the new pre-handler resolves the acting administrator
    (`resolveModerationActor`) and calls `impersonationService.assertMayStart`. No other route of the
    file changes.
  - `_i18n`: token `product_visibility_restricted_impersonation_start` and its en / pl sentences.
  - *Acceptance*: T124 passes; `BT/integration/admin_users/impersonation-reason-store.test.ts` and
    `admin_users/backend/services/impersonation-service.test.ts` stay green.
- [x] T126 **`/admin/me` field, failing contract test first** (FR-102 server half).
  - `BT/contract/admin_users/admin-me-product-visibility.contract.test.ts` (new), **fails today**:
    `data.productVisibilityRestricted === true` for a domestic and for a fail-closed role; absent for
    the platform administrator, an unrestricted role, and with the module off or absent; the rest of
    the answer is identical with and without the module.
  - **Also fails today**: with the module present and the scope read throwing, `/me` still answers
    `200` without the field and the error is logged in full; a `ModuleDisabledError` is not swallowed.
  - Then `admin_users/backend/routes.admin.ts:106` sets it from the T125 reader, catching only that
    read's failure (R-25 decision 6); regenerate the OpenAPI baseline.
  - *Acceptance*: the contract test and the OpenAPI baseline test pass.
  *Build note*: the OpenAPI baseline did not change — for `/admin/me` it records only
  `responses.200.description` (`backend/test/fixtures/openapi-baseline.json:4432`), not the response body.
  *Build note (checkpoint 3d-1)*: a `ModuleDisabledError` from the read is now handled like any other
  failure — the field is omitted and the error logged in full — since sign-in never depends on the module.
- [x] T127 [P] **Regression pins for the paths that stay unchecked** (FR-096, FR-097, US5-9, US5-10),
  `BT/integration/orders/restricted-bypass-regressions.test.ts` (new). **All cases pass today**; they
  pin D2 and D4 against a later change.
  - `POST /api/v1/external/orders` with an `orders:write` key places an order holding a product outside
    every category, module on (US5-9 intake half).
  - An administrator impersonating a customer (session started while unrestricted, then the role
    mapped — the D8 window — and, separately, an unrestricted one) runs the buyer reorder
    (`POST /api/v1/orders/:id/reorder`) and clone (`POST /api/v1/orders/:id/clone-to-quote`) of an
    order holding such a product: both succeed, the lines are exactly the stored order's, and the
    port's `assertLinesInCategory` is not called (spy) (US5-10).
  - *Acceptance*: FR-096, FR-097.

**Verification (9a-3a)**:
- `pnpm --filter @endora-commerce/contracts exec vitest run src/product-visibility.test.ts`
- `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/services/command-port-operator.test.ts src/backend/services/quote-request-command-port.test.ts src/backend/commands/quote-request-admin-commands.test.ts`
- `pnpm --filter @endora-commerce/mod-api-keys exec vitest run src/backend/services`
- `pnpm --filter @endora-commerce/mod-admin-users exec vitest run src/backend/services/impersonation-service.test.ts src/backend/services/impersonation-service.product-visibility.test.ts`
- `pnpm --filter backend exec vitest run test/integration/quote_requests/command-port-callers.test.ts test/integration/quote_requests/visibility-lines.test.ts test/integration/api_keys/product-visibility-refusal.test.ts test/integration/admin_users/impersonation-product-visibility.test.ts test/integration/admin_users/impersonation-reason-store.test.ts test/integration/orders/restricted-bypass-regressions.test.ts test/contract/admin_users/admin-me-product-visibility.contract.test.ts`
- OpenAPI baseline contract test; `_i18n` `registered-bundles-shape` unit test
- `pnpm --filter backend run check:error-translations && pnpm --filter backend run check:port-dependencies && pnpm --filter backend run check:port-catches && pnpm --filter backend run check:port-shape`
- `pnpm -r run typecheck`

### ✅ Review checkpoint 3d-1 — refusals backend

Independent code, security and QA review in parallel, on a model other than the
author's.
- **Security**: the refusal precedes every target lookup and the bodies are identical (P2); `details`
  carries only `reason` and `code`, and neither the message nor any header hints at a category or at
  mapped versus fail-closed; the customer refusal precedes the parse and touches no dependency; an
  impersonation is judged as the real administrator; the scope read is never caught; the two
  `degrades-without` edges and the absent / off paths; the one deliberate catch on `/me` (a courtesy
  flag only, logged, `ModuleDisabledError` re-thrown); TM-17 – TM-19.
- **QA**: the cases marked "fails today" were seen failing before the change (in the PR or the
  builder's log); the regression pins are green before and after.
- `endora-commerce-product-owner` accepts FR-095 – FR-101 (server), US5-1 – US5-10, US5-13 and the wire spelling of
  the tokens (R-25 decision 5).

### Part 9a-3b — screens and overview (checkpoint 3d-2; after T126)

- [x] T128 [P] **`useAuth` exposes the restriction, failing test first**
  (`admin/test/kit/admin-auth-product-visibility.test.tsx`, new; the `/me` stubbing as in
  `admin/test/kit/admin-preferences-carry-over.test.tsx`): `productVisibilityRestricted` is `true` when `/admin/me` carries
  the field and `false` when it is absent; `refresh()` updates it. Then
  `packages/admin-kit/src/lib/auth.tsx` (`AuthContextValue`, `:128`; the `/me` read, `:235`).
- [x] T129 [P] **Failing component tests** (FR-102, US5-11, the stale-screen fallback).
  - `admin/test/modules/api_keys/ApiKeysPage.product-visibility.test.tsx` (new):
    - restricted: "Create API key" has `aria-disabled="true"`, stays in the tab order, does not
      navigate when activated, and its `aria-describedby` text is the always-visible hint `core`
      `apiKeys.create.restricted.hint` (en, and pl with the pl bundle; D16), not FR-100's sentence;
      the list and revoke stay enabled;
    - restricted with an empty key list: no create action is offered, and the reason is said once,
      beside the header action;
    - unrestricted, and with the flag absent (module off): enabled as today;
    - `ApiKeyCreatePage` opened by URL while restricted: the hint shown above the form, the fields
      disabled (a disabled `<fieldset>`), the submit `aria-disabled` and sending nothing;
    - **fallback**: flag absent, the create answers `403` with `details.reason =
      'product_visibility_restricted'` → the page shows the answer's `message`, not the generic
      permission text.
  - `admin/test/modules/customers/CustomerDetail.product-visibility.test.tsx` (new): the same shapes
    for "Impersonate" (`detail.action.impersonate`), its `aria-describedby` text the hint `customers`
    `detail.impersonate.restricted.hint` (D16); the fallback shows the refusal's own sentence; the
    other actions of the page are unchanged.
  - The organisation screens: no case — no such action exists (R-25); the designer confirms at 3d-2.
- [x] T130 Implement T129 in `ApiKeysPage.tsx`, `ApiKeyCreatePage.tsx` (`api_keys/src/admin/pages/`) and
  `CustomerDetail.tsx` (`customers/src/admin/pages/`): the reason is the D16 hint — `core`
  `apiKeys.create.restricted.hint` and `customers` `detail.impersonate.restricted.hint` — always
  visible beside the control and linked by `aria-describedby` (plan.md § *Admin UI*; precedents
  `SaveSessionActions.tsx`, `RowActionMenuItem.disabledReason`).
  *Acceptance*: T128, T129 pass.
  *Build note (block 9a-3b)*: the reason is **visible text** linked by `aria-describedby`, shown on
  hover, on focus and at a glance (R-25 decision 6, the designer's call): beside *New API key*, above
  the create form, and as the second line of the *Impersonate* entry. The kit has no hover-text
  primitive and `HelpTip` rejects hover-only text (WCAG 1.4.13, touch). Radix skips a `disabled` menu
  item on the arrow keys, so the kit's `RowActionMenuItem` gained `disabledReason` (focusable,
  `aria-disabled`, no action, menu stays open). The empty key list offers no create while restricted
  (one reason per screen). The stale-screen fallback needed no code: both screens already showed the
  refusal's `message`; the cases are pins.
  *Checkpoint 3d-2 fix round (owner decisions 2026-12-04)*: the reason beside the three controls is a
  short hint (≤ 80 characters) — `core` `apiKeys.create.restricted.hint` and `customers`
  `detail.impersonate.restricted.hint`, en and pl; FR-100's full sentence stays the server refusal's
  message only. The create form's fields are a disabled `<fieldset>` while restricted. The list
  header's reason reads left-aligned under the action on a phone and right-aligned from `sm` up.
  `RowActionMenuItem`'s props are a union (`disabledReason` takes no action, link, title or
  destructive styling; an empty reason is none); the kit `Button` styles `aria-disabled` itself and the
  menu item shows `not-allowed` on an `aria-disabled` entry.
- [x] T131 **Overview warnings, failing tests first** (FR-103, FR-086, US5-12).
  - `BT/integration/product_visibility_rules/configuration.test.ts` (extend): a mapped role and a
    fail-closed role holding `integrations:manage` / `customers:impersonate` carry
    `integrations_manage` / `customers_impersonate` in `roles[].warnings` (both when both); an
    unrestricted role holding them carries none; the existing `audit_logs_read` cases stay green.
    `BT/integration/product_visibility_rules/off-state.config.test.ts` stays green (no overview while
    off).
  - `admin/test/modules/product_visibility_rules/ConfigurationPage.test.tsx` (extend): each warning is
    shown on its role's row, the role named by the row, the permission described in words (D17), en
    and pl; `real-bundles.test.tsx` stays green.
  - [x] *Open item (D17, follow-up in 9a-3c)*: a case asserting the warning text shows neither
    `integrations:manage` nor `customers:impersonate` (the codes), en and pl. *Done in 9a-3c*: the
    case renders the module's real `en.json` / `pl.json`, finds both warnings on the role's row and
    asserts the row's text holds neither code; a regression pin (green on the tree it was added to),
    shown to fail when a code is injected into the pl warning.
  - Then `productVisibilityRoleWarningSchema` (`CON/product-visibility.ts`) gains
    `integrations_manage` and `customers_impersonate` (moved here from T121, see its build note),
    `PVR/backend/services/visibility-config.service.ts:138`, `PVR/admin/lib/labels.ts:31`,
    `PVR/admin/components/RolesSection.tsx:200`, and `roleWarning.integrations_manage` /
    `roleWarning.customers_impersonate` in `PVR/i18n/{en,pl}.json` (the role's users cannot create API
    keys / log in as a customer while restricted; no category named).
  *Build note (block 9a-3b)*: warnings are emitted in one fixed order (`audit_logs_read`,
  `integrations_manage`, `customers_impersonate`). The copy names the permission by its capability, as
  the audit warning does; the role is named by its row.

**Verification (9a-3b)**:
- `pnpm --filter admin exec vitest run test/modules/api_keys test/modules/customers/CustomerDetail.product-visibility.test.tsx test/modules/customers/CustomerDetail.impersonation.test.tsx test/modules/product_visibility_rules test/kit/admin-auth-product-visibility.test.tsx`
- `pnpm --filter backend exec vitest run test/integration/product_visibility_rules/configuration.test.ts test/integration/product_visibility_rules/off-state.config.test.ts`
- `pnpm run check:language`

### ✅ Review checkpoint 3d-2 — screens and overview

The same reviewers as 3d-1, plus `endora-commerce-designer`: the disabled-with-reason pattern — the
hint always visible beside the control, reachable by keyboard, touch and screen reader (D16) — pl text
fit on both screens, the warnings'
legibility on the overview, and confirmation that no organisation screen offers "Log in as customer".
`endora-commerce-product-owner` accepts FR-102, FR-103, US5-11, US5-12 and SC-010.

### Part 9a-3c — docs and release (after 3d-2; serialised with T087b)

- [x] T132 **Documentation** (FR-088, FR-096, FR-097, FR-101). Pages: the PVR page in three copies
  (`docs/docs/modules/product-visibility-rules.md`,
  `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/product-visibility-rules.md`,
  `packages/modules/product_visibility_rules/docs/product-visibility-rules.md` — keep the English
  copies identical); the `api_keys`, `admin_users` and `customers` module pages (package `docs/` and
  their `docs/docs/modules/` + pl copies).
  - *Accepted oracles*: add "a quote modify's paired stored line whose product is hidden **and**
    archived answers `409 PRODUCT_ARCHIVED` — the user already holds that line, so the answer reveals
    only that its product is archived".
  - New section on who is checked: the callers acting with the system scope (API keys, workers, the
    external order intake `POST /api/v1/external/orders`) and that a restricted user cannot reach them
    by creating a key; an impersonating administrator acts as the customer on the buyer routes (reorder
    and clone unchecked) and cannot start an impersonation while restricted; the customer refusal on
    `quoteRequestCommandPort`; the two refusals with their sentences and `details`.
  - The D8 window: an impersonation running when the role becomes restricted continues until it is
    ended or expires — at most **30 days** after it started; neither changing the role nor signing out
    of the Admin UI ends it — and
    how to end it sooner: the administrator ends it, or an operator deactivates that administrator or
    resets their password, which revokes the impersonations they started. Keys created earlier keep
    working (D7).
  - Document only what FR-088, FR-096, FR-097 and FR-101 list; nothing beyond them about
    impersonation.
  - The disabled actions, each with its always-visible short hint (D16: "New API key", the create
    form's disabled fields, no create in the empty list; "Impersonate" on the customer detail), and
    the two new overview warnings on the role's row, the permission described in words (D17).
  - *Not in this release*: rewrite to what is still pending — the 9a-2 marker and the 9b sales-team
    allowance — or only 9b if T087b has merged (plan.md § *Parallel builders*). The line checks are
    shipped (9a-1) and leave this section here.
  - One or two sentences each on the `api_keys` page (create refused for restricted roles, list and
    revoke unchanged, earlier keys kept), the `admin_users` page (impersonation start refused, running
    sessions kept, `/admin/me` field) and the `customers` page ("Log in as customer" disabled, the
    route's refusal before the customer lookup).
  - *Acceptance*: `module-documentation.md`; `pnpm run check:language`; the docs build.
  *Build note (9a-3c)*: the English site copy `docs/docs/modules/product-visibility-rules.md` is not
  committed (`module-documentation.md` item 1: `composer:generate` places it from the module's own
  `docs/`), so the English edit is the package page and the site copy is regenerated. New sections on
  the PVR page: *Order and quote lines* with *Callers that act with the system scope*, *An
  impersonating administrator*, *The customer context on the quote port*, *Refusals for a restricted
  administrator*, *Impersonations already running* and *What the Admin UI shows*; the role-mapping
  warnings, the hidden + archived oracle, the off-state bullets and *Not in this release* (marker and
  sales-team allowance left; 9a-2 has not merged). The surface-table rows and the timing row for
  order / quote lines stay T087b's. Polish pages re-pinned by name; `check:docs-translations`,
  `check:module-docs`, `check:doc-snippets` and `check:language` green.
- [x] T133 **Upgrade note** `docs/docs/upgrading-an-instance/0.114.0.md` and its pl copy
  (`docs/i18n/pl/docusaurus-plugin-content-docs/current/upgrading-an-instance/0.114.0.md`), section
  *Product visibility rules ships off* (`:397`) (FR-101, D1, P4).
  - Fix its opening: "nothing changes until an operator turns it on" is no longer true for composers
    (the breaking changes below) or for the port's customer refusal, which applies with the module off.
  - **For module and overlay authors — breaking (0.x minor, D1)**: the required `productVisibility`
    option of the `orders` and `quote_requests` modules; the required `lineCheck` option of
    `OrderReorderService.reorder` and `OrderCloneToQuoteService.clone` (`operatorAdminUserId`
    removed); `OrderCreationAdminService.create` requires `adminUserId: string`; the `kind` of
    `QuoteRequestOperator`; the new port methods (`assertLinesInCategory`, `noFixedPrice`,
    `ImpersonationPort.assertMayStart`); `ApiKeyService.create` requires `createdByAdminUserId` and the
    service and `ImpersonationService` take the restriction reader.
  - **For API clients — behaviour (P4)**: for a restricted administrator `422
    PRODUCT_NOT_IN_VISIBILITY_CATEGORY` comes before `404` and `409` on the operator quote create /
    modify and the admin order create; a restricted administrator keeps, re-quantities and removes an
    existing hidden line on a quote modify; a customer context on `quoteRequestCommandPort` gets `403`
    (D3); a restricted administrator's API-key create and impersonation start get `403` with
    `details.reason = 'product_visibility_restricted'` (D5); `/admin/me` may carry
    `productVisibilityRestricted`.
  - **For operators**: the disabled actions and the new overview warnings; earlier keys and running
    impersonations are kept (D7, D8, 30 days).
  - Header (`:15`): its "Every change below is additive" covers only the *Admin form extensions,
    continued* section; leave it, and make sure no sentence of this section claims additivity.
  - *Acceptance*: `pnpm run check:language`; the docs build.
  *Build note (9a-3c)*: three migrations named (the third alters the module's own
  `website_rule_admissions`, so "create and extend"); sub-sections *For operators*, *For API clients
  and integrators* and *For module and overlay authors* with their own anchors, en and pl. The
  header's "Every change below is additive" is the opening of *Admin form extensions, continued*
  and scopes to that section only; left as it is, and the PVR section now says which of its changes
  apply whether the module is on or off.
- [x] T134 **Changesets and generated artefacts** (FR-101: all stay **minor**, D1).
  - Fix `.changeset/202-order-quote-line-checks.md`: drop "a caller with no administrator is never
    refused"; say the system scope is named and a customer context on `quoteRequestCommandPort` is
    refused (once T120 has merged); add the required `productVisibility` option of `orders` and
    `quote_requests`.
  - New `.changeset/202-restricted-role-refusals.md`, minor for `@endora-commerce/contracts`,
    `@endora-commerce/mod-quote-requests`, `@endora-commerce/mod-api-keys`,
    `@endora-commerce/mod-admin-users`, `@endora-commerce/mod-customers`, `@endora-commerce/mod-i18n`,
    `@endora-commerce/admin-kit` and `@endora-commerce/mod-product-visibility-rules` (the Admin UI
    pages ship in the module packages; no separate admin app package changes).
  - Regenerate the OpenAPI baseline and run `manifests:generate` / `composer:generate`; never
    hand-merge with stream C.
  - *Acceptance*: `release-intent.md`; the changeset lint; the OpenAPI baseline contract test.
  - *Status (2026-12-03, compliance fix round)*: changesets done. `202-order-quote-line-checks.md` is fixed
    as above. The refusals are split one file per meaning instead of the one file named above:
    `202-api-keys-restricted-issuer.md` (api-keys, contracts), `202-customers-impersonation-refusal.md`,
    `202-i18n-restricted-refusals.md`, and the admin-users half added to `202-admin-ui.md`.
    `@endora-commerce/admin-kit` changed in block 9a-3b (`useAuth().productVisibilityRestricted`,
    `RowActionMenuItem`'s `disabledReason`, the `aria-disabled` look of `Button` and of a menu entry)
    and carries `.changeset/202-admin-kit-product-visibility-restricted.md`.
    `check:release-intent` and `manifests:check` are green. **Open:** the OpenAPI baseline was not
    regenerated or run in that round, so this task stays unticked.
  - *Status (2026-12-04, block 9a-3c)*: `check:release-intent` (plain and `--since origin/master`),
    `manifests:check`, `overlay:check` and `pnpm install --frozen-lockfile --lockfile-only` green.
    **Still open:** the OpenAPI baseline (`backend/test/contract/kernel/openapi-baseline.test.ts`,
    regenerated with `UPDATE_OPENAPI_BASELINE=1`) boots the backend test server against Postgres,
    and the build environment had no database, so it was neither regenerated nor run. Run it on a
    machine with the test services; the second stream to merge regenerates, never hand-merges.
  - *Status (2026-12-04, fork CI)*: `test/contract/kernel/openapi-baseline.test.ts` and
    `test/contract/http/malformed-id.contract.test.ts` ran against Postgres on the fork CI:
    2 files, 28 tests, 0 failed. The committed baseline already matches, so nothing was regenerated.
    Ticked.

**Verification (9a-3c)**: `pnpm run check:language`; docs build; OpenAPI baseline contract test;
`pnpm --filter backend run check:error-translations`; `pnpm -r run typecheck`.

`endora-commerce-product-owner` accepts FR-088 (2026-12-03 additions), FR-101 and the documentation half of
FR-096 / FR-097.

## Phase 9b — sales-team purchase paths for rule-excluded products (block 3 of 3; FR-090, FR-091, OQ-B B, Q3, N1, H2 A)

Design: research R-24, **R-26 decision 4**, contracts/ports.md §2 and §6, plan.md § *Sales-team
allowance*.
**Re-measured** (2026-12-04, after the merge of `origin/master`, before the squash). Master made order
placement one Command (`order.place`, issue #1887), so the placement half of T093 now lives inside
that Command's `write`. Every other 9b file is unchanged by the merge. The anchors below are the
merged tree's. Before starting, `git log` these files against `origin/master` for further drift.
- **The allowance**: one optional flag, `ProductAvailabilityScope.admitRuleExcluded`, answered by
  `catalog`.
- **For the ids today's rule drops**, `catalog` asks `productRuleGovernancePort.excludedOnlyByRule`
  and re-judges the admitted ids:
  - **dropped**: the membership clause;
  - **status**: the **channel-row** status only, `coalesce(c.status, ap.status)`, never per-language
    (H2 A, N1);
  - **unchanged**: window, audience, archive and delete — "as if the product were on that
    channel" (FR-090).
- **Owner N1**: the stored channel status counts whenever it was written; no stored value is not
  inactive.
- **Not parallel to 9a-1**: this block edits `orders/backend/routes.ts` and services that 9a-1 edits.
- **9b-C1 – C3 resolved by the owner on 2026-12-02** (research R-24; spec.md *Session 2026-12-02*);
  the owner confirmed all three defaults:
  - **C1**: window and audience still apply to a rule-excluded line;
  - **C2**: the checkout of an operator-reordered cart does not keep such a line, as today;
  - **C3**: `POST /cart/from-quote-request/:id` is not an accepted-quote conversion, as today.

  The tasks below are written to these answers (T089, T090, T092).
- **Shared quotes only**: every customer action on an unshared quote answers as for a missing quote
  (192 FR-004; e.g. `cart-conversion-service.ts:226`); the accepted-quote conversion needs an approved,
  hence shared, quote. Every 9b test shares the quote first (`BT/helpers/quote-request-share.ts`).

- [x] T089 [P] **Failing integration test** `BT/integration/carts/quote-conversion-rule-excluded.test.ts`.
  An accepted, shared quote has a line whose product (or variant) is absent from the request channel
  **only** because of the website rule.
  - **Kept** on every accepted-quote conversion path: the buyer's convert-to-order and the admin
    `prepare-customer-basket`. Paths: `convertToOrder` (`rfq-service.ts:1205`) →
    `seedBasketFromApproved` (`:1212`, defined `:1238`, `Approved` check `:1243`) →
    `replaceItemsForCustomer` (`:1353`, `quoteRequestId` stamped at `cart-read-port.ts:150`), and
    `prepareCustomerBasket` (`rfq-admin-service.ts:785`, `:797`; route `routes.admin.ts:222`).
  - **9b-C3 (resolved)**: the buyer's `POST /cart/from-quote-request/:id` (`cart-conversion-service.ts:203`,
    membership read `:245`) drops the line as `not_purchasable`, as today.
  - **Kept downstream**: in the cart view and the approval, and through checkout and order placement.
  - **Dropped or refused as today**, a line absent for any other reason: inactive, archived,
    deleted, a non-member of an ungoverned channel, **restricted to another organisation**, or
    **outside its publication window**.
  - **Quote origin is verified**: a cart line whose claimed quote does not vouch at placement
    (issue #167) gets no allowance. That covers a basket whose `sourceQuoteRequestId` names a
    quote of another organisation, an already-ordered quote, or lines that do not match the quote.
  - **No placement entry admits a line that is not bound to a vouched quote**: the same
    rule-excluded product in a one-click working basket (`orderCommandPort.place`) and in an
    API-intake order is refused as today.
  - **Fails today — the port places a vouched quote-bound basket** (B1, analyze round 7; FR-090,
    D18): the buyer's converted cart, placed through `orderCommandPort.place` under the buyer's own
    context, **keeps** the rule-excluded line when the quote vouches, and **refuses** it (today's
    out-of-channel answer) when the claimed quote does not vouch. Placement admits by the vouched
    quote whichever entry places (ports.md §6). This case is in this file, not in
    `BT/integration/orders/order-command-port.place.test.ts`, which has no quote-bound case.
  - **Cart view**: the admitted line reads available and carries no product link (no slug, no
    effective URL key), because the product URL still answers 404 (FR-051).
  - **N1 (owner)**: the setup stores a channel status for the governed non-member product.
    - `inactive` ⇒ dropped or refused;
    - `active`, or inherited (no stored value) ⇒ kept;
    - the value counts whenever it was written.
  - **US4-13**: a rule-excluded product with an inactive channel status, pending or left over, is
    dropped.
  - **Storefront unchanged**: the listing, search, type-ahead and URL still hide the product, and a
    buyer's own add of it is refused (FR-051).
  - **Module off or rule detached** ⇒ today's behaviour (FR-090).
  - **H2 A / US4-12**: a sales-team-only product active on the channel row but inactive in **every**
    channel language, with FR-093 pending cells, is kept through conversion, checkout and placement.
  - **Regression**: `BT/integration/carts/cart-read-equals-placement.test.ts` and
    `BT/contract/carts/cart-conversions.contract.test.ts` stay green.
  - *Acceptance*: FR-090, US4-10, US4-12, US4-13, N1, H2 A, FR-051, FR-073, 9b-C1, 9b-C3, D18
    (the port case), D21 (the cart view: available, judged on its minimums, no product link).
  *Build note (2026-12-04)*: written, typechecked and linted here (no Docker). Red first on the fork
  CI against the pre-change tree: 8 of this file's cases failed there (14 of 44 across
  the three new DB files). Shared fixture `BT/helpers/rule-excluded-fixture.ts` (product, exclude / detach /
  reattach, channel status, every-language off, window, audience, inactive, archive, soft delete,
  teardown, on the system-default channel). Covers: kept through the buyer's convert and the
  operator's prepare-customer-basket (view available with `productSlug` null, preview total with
  no below-minimum message, checkout 201); minimums reported and exempt; N1 active stored and H2 A
  kept; D18 port kept when vouched and refused `404` when not; dropped for stored inactive,
  window, audience, inactive, archived, deleted; origin not vouched (other organisation, already
  ordered, no agreed line left); an unbound line, a wrong quote mark and the API intake refused;
  storefront page, listing and add unchanged; 9b-C3 from-quote-request drops the line; module off
  on both axes; rule detached. Not covered: submit-for-approval end to end (needs an organisation
  with approval roles; the shared helper is unit-tested) and type-ahead / search (Meilisearch).
  *Fix round (2026-12-04, checkpoint 3c)*: CI failed the other-organisation case
  (`410 QUOTE_VALIDITY_ENDED`, `withdrawn`, not `404`). That is today's answer, not a regression:
  on the pre-change tree too, issue #167's commitment check (`#quoteCommitmentRefusal`) runs before the
  minimums step that raises the unavailable-line `404`, and the vouch moving ahead of the catalogue
  read did not move either. `withdrawn` is the token for a gone or no-longer-binding quote as well,
  so nothing about the other organisation's quote is told; the case now pins `410` and that no
  order is written. Added: a variant line (variant A of a configurable product the rule leaves
  out, kept through convert and checkout, ordered on variant A) and a non-member of a channel no
  rule governs (detached), dropped as today. Fixture gains `configurable(label)`.
- [x] T090 [P] **Failing integration test** `BT/integration/orders/admin-order-rule-excluded.test.ts`.
  - **Accepted** (Q3): admin order create (working basket and placement), preview and clone-to-quote
    accept a rule-excluded product.
  - **Admin reorder** seeds it: today it has no channel filter (`order-reorder-service.ts:127`) and its
    re-pricing reads no membership (`cart-service.ts:1493`), and the test pins that. **9b-C2 (resolved)**: the customer's
    later checkout of that cart refuses the line as today. The test pins this so an answer changes it
    visibly.
  - **Still refused**: other out-of-channel products, **and (9b-C1) a rule-excluded product outside
    its publication window or restricted to another audience**, on create, preview and clone-to-quote.
  - **Restricted users**: T080's category check still applies first (FR-091, FR-037, FR-039).
  - **Module off** ⇒ today.
  - **H2 A / US4-12**: the same product inactive in every channel language passes create, preview
    and clone-to-quote.
  - **R4 / US4-13**: a rule-excluded product whose stored channel status is inactive is refused on
    create, preview and clone-to-quote with today's out-of-channel answer.
  - *Acceptance*: FR-091, Q3, 9b-C1, 9b-C2, US4-12, US4-13.
  *Build note (2026-12-04)*: written, typechecked and linted here (no Docker). Red first on the fork
  CI against the pre-change tree: 3 of this file's cases failed there; green after the
  fix round. Create, preview and clone-to-quote accept the kept product and H2 A; reorder seeds
  it and the buyer's own checkout refuses it (`404`, 9b-C2); stored inactive, window, audience and
  inactive refused on all three paths as today; the restricted administrator meets `422
  PRODUCT_NOT_IN_VISIBILITY_CATEGORY` first, then `201` once an EUR price is set; module off on
  both axes answers as today. Reuses `setupVisibilityLinesFixture`.
- [x] T091 PVR: compose `ProductRuleGovernanceDeps.channelStatuses`
  (`PVR/backend/services/product-rule-governance.ts:28`) in `PVR/backend/index.ts` from
  `catalogProductReadPort.listChannelStatuses`. Until then the method fails closed (`:51`).
  - Extend `PVR/backend/services/product-rule-governance-port.test.ts`: inactive stored ⇒ `false`;
    active or none ⇒ `true`; a per-language row is never read; ungoverned ⇒ all `false` (US4-13).
  - No SQL against another module's table.
  - *Acceptance*: ports.md §2 (N1, H2 A; LOW 11).
  *Build note (2026-12-04)*: `channelStatusesFrom(() => catalogProductReadPort)` in
  `product-rule-governance.ts`, wired in the module's `index.ts` through `lazyPort`. Unit:
  `channelStatusesFrom` cases (inactive ⇒ false; active or none ⇒ true, the read recorded;
  ungoverned ⇒ all false, no read) failed first; "active stored ⇒ true" and "variant judged by its
  product" are pins.
- [x] T091a `catalog` + contracts.
  - **Failing contract test first** `BT/contract/catalog/availability-admit-rule-excluded.contract.test.ts`:
    - without the flag, the answer is identical;
    - with the flag, only ids that `excludedOnlyByRule` admits are added;
    - a per-language inactive status is ignored for them and nobody else;
    - window, audience and channel-row inactive still refuse;
    - with the module absent, the flag changes nothing.
  - **Then**:
    - `ProductAvailabilityScope.admitRuleExcluded?: true` (`CON/product-scopes.ts:365`, unchanged by the merge);
    - `ruleExcludedAvailabilityCondition` in `catalog/backend/services/product-availability.sql.ts`
      (beside `availabilityCondition`, `:92`);
    - the second pass in `product-availability.service.ts` `filterAvailable` (`:228`, today's
      condition built at `:236`), behind catalog's existing presence probe on
      `productRuleGovernancePort`. `effectiveOrderRules` (`:377`) reads channel-scope rows with no
      membership clause, so it needs no change;
    - changeset.
  - *Acceptance*: ports.md §6; FR-090 / FR-091 "absent for any other reason" kept refused.
  *Build note (2026-12-04)*: `ProductAvailabilityScope.admitRuleExcluded?: true`.
  `product-availability.sql.ts` shares one private clause builder; `availabilityCondition` is
  byte-identical to before, `ruleExcludedAvailabilityCondition` drops membership and reads
  `coalesce(channel cell, global status)`. `ProductAvailabilityService` takes an optional
  `RuleExcludedSource`; `filterAvailable` runs a second pass over the ids the first dropped only
  with the flag, behind `isPresent('product_visibility_rules')`, no try/catch. Manifest
  `whenAbsent` of `productRuleGovernancePort` reworded (≤ 200 chars) and the module reference
  regenerated (en; pl mirrored). Unit tests (second pass, SQL) were written after the code; the DB
  contract `BT/contract/catalog/availability-admit-rule-excluded.contract.test.ts` was red first on
  the fork CI against the pre-change tree (3 cases failed there) and is green after the fix
  round. Fix round (checkpoint 3c): the second pass's membership test of the dropped ids is
  a `Set`.
- [x] T092 `carts`. *Precondition met*: the owner confirmed plan.md item 8 as **D21** (2026-12-04):
  an admitted line in the cart view reads available, is judged on its minimums and has no product
  link.
  - **`addItems`** (`CON/carts.ts:1195`, `cart-service.ts:607`) gains the option
    `admitRuleExcluded`. It reaches the **one** availability read inside the batch, `#resolveLine`
    (`:1013`, `filterAvailable` at `:1057`). The batch minimums (`#judgeBatch`, `:806`) re-use the
    products `#resolveLine` vetted and read only `effectiveOrderRules`, so they need nothing
    (corrected 2026-12-04, research R-26 decision 4). Only admin order create (T093) sets it.
    `cart-conversion-service.ts` is **not** changed (9b-C3 resolved).
  - **Reads and approval** admit the products of lines carrying `quoteRequestId`, through a second
    `availableRecords` ask (`cart-availability.ts:42`) with the flag over those products only:
    - the cart view, `GET /cart` (`carts/backend/routes.ts:521`). The admitted ids feed the line's
      availability and the minimums (`evaluateCartViewMinimums`, `:551`), but **not** the slug and
      URL key (`effectiveKeysAt`, `productMetaOf`). Those stay over today's set (FR-051);
    - submit-for-approval: `cart-approval-service.ts:206-221`, the `availableOnly` it hands
      `assertCartMeetsMinimums` (`cart-minimums.ts:367`, read at `:395`).

    The flag's only writer is `replaceItemsForCustomer` with `sourceQuoteRequestId`
    (`cart-read-port.ts:105`, stamped `:150`); verified that no other carts code writes a line's
    `quoteRequestId`.
  - **No new port edge.** Changeset.
  - *Acceptance*: T089 (cart view and approval keep the line; placement half in T093).
  *Build note (2026-12-04)*: `quoteLineRecords` in `cart-availability.ts`; `GET /cart` feeds the
  admitted records to the minimums only (`productMetaOf` and the effective keys stay on today's
  set, so the slug is null, D21); submit-for-approval uses the same helper. `addItems` threads
  `admitRuleExcluded` through the batch path (`#resolveLine`); the single add is untouched.
  `CartWritePort.addItems` options gain the flag (contract type pin in
  `order-minimum-shapes.test.ts` updated). Unit test written after the code.
  *Fix round (2026-12-04, checkpoint 3c, security W2)*: `quoteLineRecords` takes the basket's
  `sourceQuoteRequestId`; a line is quote-bound only when its `quoteRequestId` equals it, and a
  basket with no source quote admits nothing (placement still vouches the quote itself). The
  by-product, not by-line binding is stated as an invariant beside the helper and beside
  `quoteBoundProductIds`. Red first: the helper's source-match case and two of the new
  `cart-approval-service.quote-lines.test.ts` cases (another quote, no source) failed on the
  previous helper; the bound-line case there is a pin. A setter guard
  (`BT/unit/product_visibility_rules/admit-rule-excluded-setters.test.ts`) fails when a module source
  outside the reviewed list names `admitRuleExcluded` (checked red with a probe file, then removed).
- [x] T093 `orders` and `quote_requests`.
  - **Placement** (`OrderService.placeOrder`, `order-service.ts:1928`), inside the `order.place`
    Command's `write` (`makeOrderPlaceCommand`, `:2034`; `write` from `:2037`):
    - Move `#vouchedQuoteRequestSource` (`:1803`, called today at `:2222`) **before**
      `readBasketCatalogue` + `availableOnly` (`:2207-2213`). The vouch needs only the basket's
      lines. Moving it keeps the lock order documented at `:1791-1802`: the request's advisory lock
      first, then the `stock_levels` row locks. The catalogue read (`readBasketCatalogue`,
      `placement-minimums.ts:45`) and `#namesAt` (`order-service.ts:3395`) are `catalog` port reads
      that do not run on the placement transaction and take no row lock. **The builder re-confirms
      this before moving the call.**
      `#quoteCommitmentRefusal` (`:1732`, called at `:2234`) stays after it.
    - `availableOnly` (`placement-minimums.ts:152`) gains `admitRuleExcludedIds`: a second
      `filterAvailable` ask with the flag, over **only** the products of lines whose
      `quoteRequestId` (`CartItemRecord.quoteRequestId`, `CON/carts.ts:934`) equals the vouched `sourceQuoteRequestId`. A refused vouch (`sourceQuoteRequestId`
      `null`) admits nothing.
    - Nothing is added to the `order.place` hook data or outbox (`contracts/src/order-hooks.ts`).
  - **Checkout total preview** (`previewTotal`, `:1514`): the same reordering. Its lock-free twin
    `#previewedQuoteRequestSource` (`:1655`) moves before the catalogue read (`:1638-1644`).
  - **Admin create** (`order-creation-admin-service.ts`):
    - the working basket's `addItems` (`:332`) with `admitRuleExcluded: true`;
    - the `placeOrder` call (`:340`) with the internal option `admitRuleExcluded: true`, beside
      `atChannelDefaultLanguage` (`:359`). For admin create every basket line is admitted (Q3 a),
      not only quote-bound ones.
  - **Where the option may live** (checkpoint 3c checks this):
    - `admitRuleExcluded` is an option of `placeOrder`'s **internal** options (`order-service.ts:1937-1987`)
      only;
    - it is never a field of `OrderPlaceOptions` (`CON/orders.ts:1939`) or `OrderPlacementPort`;
    - `OrderCommandService.place` (`order-command-port.ts:187`) never forwards it;
    - it is never derived from the placement's `origin`.

    New unit test `orders/backend/services/order-command-port.admit-rule-excluded.test.ts` (with a
    stub `orders()`): `place` hands `placeOrder` no `admitRuleExcluded`, whatever the options and
    the ambient actor. A quote-bound basket placed through the port is T089's failing-first case
    (kept when the quote vouches, refused when not). The existing cases of
    `BT/integration/orders/order-command-port.place.test.ts` stay green.
  - **Admin preview** (route `orders/backend/routes.ts:879`): the non-members of
    `filterEntityIdsInChannel` (`:1003`) are re-asked with the flag (`filterAvailable` with the flag)
    and treated as members, beside today's `filterAvailable` (`:1015`) and `inChannel` (`:1021`).
  - **Clone-to-quote**: `OrderCloneToQuoteService.clone` (`order-clone-to-quote-service.ts:116`)
    passes the option of T093c when `actor: 'operator'` (`:122`). The admin route is
    `routes.ts:1523`.
  - **Admin reorder**: no change; its case is in T090.
  - `orders/manifest.ts` needs no new entry: 9b adds no edge.
  - Changeset.
  - *Acceptance*: T090, and T089's placement half.
  *Build note (2026-12-04)*: `placeOrder` vouches the quote source before `readBasketCatalogue`;
  `availableOnly` takes `admitRuleExcludedIds` = `quoteBoundProductIds(items, vouched id)` (null
  vouch admits nothing) or every basket product under the internal `admitRuleExcluded` option
  (admin create only, never on `OrderPlaceOptions`). `previewTotal` reordered the same way. Lock
  order unchanged (plain selects on a forked EM). Admin create passes the flag to `addItems` and
  `placeOrder`; admin preview re-asks the non-members with it; operator clone passes it via T093c.
  Unit: three `placement-minimums` cases failed first; the `orderCommandPort.place` field-pick
  test (three actors) is a pin.
- [x] T093c `quote_requests`: `CreateForCustomerOptions` (`CON/quote-requests.ts:1527`) gains the
  explicit option `admitRuleExcluded?: true` (contracts, additive). `createForCustomer`
  (`rfq-service.ts:574`) passes it to `#acquirableProductsById` (`:275`, `filterAvailable` `:299`)
  from its create call (`:592`) only. The helper's other callers, the buyer's modify (`:738`) and
  resubmit (`:951`), never pass it.
  - The option is **never derived** from `minimums: 'warn'`. The admin quick-order build creates
    through the same method with `minimums: 'warn'` (`quick_order/backend/services/quick-order-build-service.ts:236`),
    and must not admit.
  - The buyer's quote routes (`routes.customer.ts:177`) and `cart-conversion-service.ts:131` never
    set it.
  - Changeset.
  - *Acceptance*: T090's clone-to-quote cases. A unit case in `rfq-scope-language.test.ts`:
    `createForCustomer(..., { minimums: 'warn' })` without the flag does **not** admit a
    rule-excluded product, so the operator path the quick-order build uses stays as today.
  *Build note (2026-12-04)*: `CreateForCustomerOptions.admitRuleExcluded?: true`;
  `createForCustomer` passes it to `#acquirableProductsById` on create only (modify / resubmit do
  not). The operator's `OrderCloneToQuoteService` sends `{ minimums: 'warn', admitRuleExcluded:
  true }`. The explicit-option case and the clone expectation failed first; `warn` alone and
  buyer-never are pins.
- [x] T093a Restore the website rules page's help sentence (`rules.page.help`, `PVR/i18n/en.json` +
  `pl.json`) once FR-090 / FR-091 ship. en: "Products the rule leaves out stay available to the sales
  team." pl: "Produkty pominięte przez regułę pozostają dostępne dla zespołu sprzedaży." It was
  removed on 2026-11-30 because this phase was not built.
  *Acceptance*: FR-090 / FR-091 shipped; texts en + pl; `check:language`.
  *Build note (2026-12-04)*: en and pl restored verbatim; `check:language` green.
- [x] T093b Documentation and release for 9b.
  - Module pages: PVR (sales-team paths), `carts` (`carts/docs/carts.md`: quote lines kept),
    `catalog` (the availability flag), en + pl.
  - PVR page, import section (research R-26 decision 3): a products import's *Check file* step does
    not report that a real run will take a reactivated product off a governed channel until the rule
    re-admits it (FR-092). This is a side effect, not a refusal: the rule refuses no import row.
  - FR-088 table, the **D18 row**: `orderCommandPort.place` is judged by who acts and its caller is
    the gate:
    - a customer acts as the buyer;
    - an impersonating administrator acts as the customer;
    - system and API key act with the system scope;
    - an administrator without an impersonation is **not checked**. This is accepted, because no
      shipped admin route places through the port and every administrator entry that chooses a
      basket's lines is checked.

    The caller-rules follow-up is the open item in § *Open items outside this spec*.
  - The release note section in `0.114.0.md` (+ pl).
  - OpenAPI baseline if any schema moved.
  - Changesets.
  - *Acceptance*: `module-documentation.md`, `release-intent.md`.
  *Build note (2026-12-04)*: PVR page (package + pl): import bullet (FR-092), D18 row and the
  accepted admin-paths row in the table, *Not in this release* replaced by *Sales-team purchase
  paths* (`#sales-team-paths`), the `productRuleGovernancePort` author bullet. `carts` page: one
  paragraph under the accepted-quote conversion. `catalog` page: an extension-points bullet for
  the flag. Generated module reference for `catalog` regenerated (manifest text). `0.114.0.md` (+
  pl): an operator bullet, an API bullet, and an *Additive* author list. Changeset
  `product-visibility-rules-sales-team-quote-lines.md`, minor for contracts, catalog, carts,
  orders, quote_requests and PVR. OpenAPI baseline **not** changed: no route schema moved (only
  internal port and option types). Pins by name; `check:docs-translations`, `check:module-docs`,
  `check:language`, `manifests:check` and `check:release-intent --since origin/master` green.

**Verification (9b)**:
- `pnpm --filter backend exec vitest run test/integration/carts/quote-conversion-rule-excluded.test.ts test/integration/orders/admin-order-rule-excluded.test.ts test/contract/catalog/availability-admit-rule-excluded.contract.test.ts test/integration/carts/cart-read-equals-placement.test.ts test/contract/carts/cart-conversions.contract.test.ts test/integration/orders/admin-order-visibility.test.ts`
- `pnpm --filter @endora-commerce/mod-product-visibility-rules exec vitest run src/backend/services/product-rule-governance-port.test.ts`
- `pnpm --filter @endora-commerce/mod-orders exec vitest run src/backend/services/order-command-port.admit-rule-excluded.test.ts`
- `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/services/rfq-scope-language.test.ts` (T093c's
  unit cases, beside the existing `createForCustomer` availability cases)
- `pnpm --filter backend exec vitest run test/integration/orders/order-command-port.place.test.ts` (regression)
- `pnpm --filter backend run check:port-dependencies && pnpm --filter backend run check:port-catches`
- `pnpm -r run typecheck`

### ✅ Review checkpoint 3c — sales-team allowance

*Accepted with conditions 2026-12-07: see `acceptance-checkpoint-9b.md`.*

An independent security review, on a model other than the author's, re-checks:
- no buyer-initiated path sets the flag;
- the quote origin is vouched before placement admits a line. The vouch now runs before the
  availability read inside the `order.place` Command's `write`, and the lock order still holds;
- `admitRuleExcluded` is unreachable from `orderCommandPort.place` / `OrderPlaceOptions` and is
  never derived from `origin` or from `minimums: 'warn'`;
- an admitted line in the cart view gets no product link;
- window and audience still apply.

Independent QA and code review in parallel, on a model other than the author's.
`endora-commerce-product-owner` accepts:
- US4-10, US4-12 and US4-13;
- FR-090 and FR-091;
- the answers to 9b-C1 – C3 as built.

---

## Phase 9c — admin quick order on behalf (FR-104, FR-037, FR-039, FR-041, FR-088, FR-101; US5-14 – US5-18; owner D19; research R-26 decision 2; threat model TM-21)

**Gate met (2026-12-04)**:
1. the owner answered item 6 with A (**D19**);
2. the product owner added FR-104 and US5-14 – US5-18, and FR-037 / FR-039 / FR-041 / FR-088 /
   FR-101 now point to this entry;
3. `analysis.md` round 7 is clean for 9c.

The tasks line-check the build and narrow the import (D19). The round-7 items C1, C2 and C4 are
folded into T135 and T136 below.
Measured after the 2026-12-04 merge of `origin/master`, before the squash. Module `quick_order` only, plus its manifest, docs and changeset.
Disjoint from 9b, so it may run as its own stream in a separate checkout. The generated artefacts
and the release / docs files are serialised as in plan.md § *Parallel builders*.
**Failing first**: every case marked "fails today" must be seen failing before the change.

- [x] T135 [P] **Failing integration test first**
  `BT/integration/quick_order/admin-quick-order-visibility.test.ts`. A restricted administrator holds
  `orders:write`; the build targets an in-scope customer (`assertOnBehalfOfInScope`,
  `quick_order/backend/routes.admin.ts:69`). Cases:
  - **Fails today**, target `cart` (`quick-order-build-service.ts:182`): a line whose product or
    variant (FR-005) is outside the category refuses the whole build. The answer is
    `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` with `details = [{ path: 'items.<i>' }]`. The customer's
    basket is unchanged.
  - **Fails today**, target `quote_request` (`:236`): the same refusal, and no quote request or
    business id is created.
  - **Fails today — fail-closed** (FR-023; C1): an administrator whose role is fail-closed
    (`no_category`) is refused for **every** line, on both targets, with every line's
    `items.<i>`, and nothing is written.
  - **Fails today — a missing product** (FR-104 product-owner clarification; C2): a line naming a
    product or variant that does not exist is refused like a hidden one for a restricted
    administrator. The whole build answers `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` with that line's
    path, on both targets. It is indistinguishable from a hidden line.
  - **Regression pin — the same line, unrestricted** (C2): an unrestricted administrator keeps
    today's answer:
    - target `cart`: the per-line report (`product_not_found` by index), with the other lines added;
    - target `quote_request`: today's whole-request answer.
  - Unchanged:
    - every line visible: the build answers as today;
    - an unrestricted administrator, and the module absent or off: today's answers (FR-073);
    - a rule-excluded line is judged as today (FR-104; 9b's flag is never set here);
    - the buyer's own build (`POST /api/v1/quick-order/build`), including one made by an
      impersonating administrator, runs no category check (FR-097);
    - **the buyer's own import** (C4), by the buyer and by an impersonating administrator: a SKU
      the buyer may see is recognised as today. No category narrows it (US5-18).
  - *Acceptance*: FR-104, US5-14 (basket), US5-15 (quote), US5-17, US5-18, FR-037 / FR-039 / FR-041
    pointers, FR-023, FR-073, FR-097.
  - *Build note (2026-12-07)*: written, typechecked and linted; **not run here** (no Docker), so its
    failing-first is for the fork CI to show. The fingerprint compares the customer's baskets with
    their lines and the quote requests (count and business ids). Extra cases: an existing basket
    line survives a refused cart build; a missing variant id of a visible product is refused too;
    TM-3 (4) on both routes (scope read failing ⇒ 5xx, nothing written). The rule-excluded case is
    pinned on the unrestricted administrator's cart build (the line is reported
    `product_not_found`, no admission): for a restricted one the fixture's product is outside the
    category and the visibility refusal comes first. The buyer's paths assert that the port's line
    refusal and filter are not asked (not that the port is never touched). The failing-first of the
    build check was observed at unit level (`quick-order-build-service.test.ts`, below).
- [x] T135a `quick_order`: the build check.
  - A module-local shell `quick_order/backend/services/admin-product-visibility.ts` over
    `createDegradingAdminProductVisibility` with the presence probe, copied in shape from
    `orders/backend/services/admin-product-visibility.ts`.
  - `QuickOrderBuildOptions` (`quick-order-build-service.ts:61`) gains a **required-when-operator**
    `lineCheck: AdminLineCheckOperator`. The admin route passes
    `{ kind: 'admin', adminUserId }` from the request's administrator. An `actor: 'operator'` call
    without it throws a programming error: never inferred, and never the system scope by omission
    (security review 3a).
  - The check runs in `build` after the item-count bounds (`:136-146`) and **before** `buildCart` /
    `buildQuoteRequest`, so nothing is written. `items.<i>` is the request index.
  - Composition in `quick_order/backend/index.ts`.
  - The error-code ledger: add `quick_order` to the consumers named in the reason of
    `PRODUCT_NOT_IN_VISIBILITY_CATEGORY` in
    `backend/test/fixtures/error-code-routing/reference-ledgers.ts`. This is text only: the owner
    module is unchanged (C6).
  - *Acceptance*: T135; FR-104.
  - *Build note (2026-12-07)*: `QuickOrderProductVisibility` (`assertLinesInCategory`,
    `filterVisible`, both through `lineCheckScope`) in
    `quick_order/backend/services/admin-product-visibility.ts`, with its own unit test.
    `QuickOrderBuildOptions` is a union: `actor: 'operator'` requires `lineCheck`; a call without it
    throws before anything is asked, and an `admin` check on a service composed without the shell
    throws rather than passing. The check sits after the presence check and the item bounds and
    before both targets. The route takes the administrator from the platform's
    `adminContextResolver` (401 with none), never from the body. Failing first: 7 new unit cases in
    `quick-order-build-service.test.ts` failed before the change (both targets refused, both
    "all visible" builds, both "no lineCheck" programming errors, the "not composed" case); the
    existing operator cases now name `{ kind: 'system' }`. Ledger reason text updated.
- [x] T136 [P] **Failing test first**, then `quick_order`: the import narrowing.
  - Test: extend `quick_order/backend/services/import-pipeline.test.ts` with a stub visibility, and
    add a case to T135's integration file. **Fails today**: a restricted administrator's paste of a
    hidden product's SKU and a hidden variant's SKU each come back under `rejected` with
    `product_not_found`, and a row whose attribute columns fit only a hidden variant comes back with
    `variant_not_resolved`. Each rejected entry and the summary are byte-identical to the answer for
    an unknown SKU, or for a combination no variant has: same `line`, `raw` and `reason`, and the
    counts exclude it. Attribute columns are matched against visible variants only: a hidden variant
    never makes a row ambiguous, and a product whose variants are all hidden answers
    `variant_not_resolved` for every row. A merged row that holds a hidden product is rejected under
    its reported line.
  - Code: `QuickOrderImportPipeline.run` gains an optional visibility filter, applied after
    resolution and before merging and the minimums warning. The admin route
    (`routes.admin.ts:80-93`) supplies it for the request's administrator through T135a's shell
    (`filterVisible`). The buyer's import never supplies it.
  - **Fails today — fail-closed** (FR-023; C1): an administrator whose role is fail-closed gets
    **every** pasted row answered as an unknown SKU (`rejected`, `product_not_found`), with a
    `recognizedCount` of 0.
  - Unrestricted administrator, module absent or off: unchanged.
  - *Acceptance*: FR-104, US5-16, US5-17, FR-088 row, FR-005, FR-023, FR-073.
  - *Build note (2026-12-07)*: deviation in *where*, for the same answer: the filter runs once, right
    after the three lookups (product ids, by-SKU variant ids, by-parent variant ids), and drops the
    hidden products and by-SKU variants **before** any row is judged; a variant resolved through
    attribute columns is checked once resolved (resolution runs against all the product's variants,
    so which variant the columns name never depends on visibility). Filtering after the loop would
    have left three tells: hidden rows at the end of `rejected` instead of in place, and
    `product_archived` / `variant_ambiguous` / `variant_not_resolved` for a hidden product. Pinned
    by comparing whole responses with the same file where the hidden SKUs do not exist. Failing
    first: 7 new cases in `import-pipeline.test.ts` failed before the change; the "no filter"
    case is a regression pin.
  - *Fix round (checkpoint 3e, security B1)*: the attribute-column path was an existence oracle
    (a hidden variant answered `product_not_found`, a non-matching value `variant_not_resolved`,
    and hidden variants counted toward `variant_ambiguous`). Now the by-parent variants are
    filtered through the visible variant ids **before** the columns are matched, so a hidden variant
    of a visible product answers exactly as a combination no variant has (`variant_not_resolved`)
    and never makes a row ambiguous (D1, FR-005, FR-033); a product with variants but none visible
    answers `variant_not_resolved`, never a simple product. Failing first: 3 cases (hidden match
    reads as a non-matching value, 2 visible + 1 hidden resolves to the visible one, all hidden →
    `variant_not_resolved`); the integration file's hidden-attribute row and a new ambiguity case
    were rewritten to match. spec.md's FR-104 import bullet and US5-16 still say "resolved to a
    variant through attribute columns … exactly as a row whose SKU is unknown": left to the product
    owner.
- [x] T137 `quick_order` manifest: a `degrades-without` entry on `product_visibility_rules`
  (`adminProductVisibilityPort`), with `whenAbsent` "every administrator's quick-order build and
  import behave as before: nothing is narrowed or refused" and a reason citing FR-037 / FR-041.
  Regenerate with `manifests:generate` / `composer:generate`, and run `pnpm install --lockfile-only`.
  - *Acceptance*: `check:port-dependencies`, `check:port-catches`, `manifests:check`.
  - *Build note (2026-12-07)*: `nonBindingDependencies` entry; composition probes
    `effectiveState.isPresent('product_visibility_rules')` in front of `lazyPort`. Generated module
    reference regenerated (en; the pl row written by hand and pinned). `manifests:generate` also
    added the optional `lucide-react` peer (T138a's icon); lockfile updated.
- [x] T138 Documentation and release for 9c.
  - FR-088 table (PVR module page, en + pl): rows for the quick-order import (narrowed) and build
    (refused per line).
  - `quick_order` module page: the operator's screen under limited product visibility.
  - Upgrade note (`docs/docs/upgrading-an-instance/0.114.0.md` + pl): the behaviour change and the
    new manifest edge (FR-101).
  - Changeset (minor, `@endora-commerce/mod-quick-order`).
  - *Acceptance*: `module-documentation.md`, `release-intent.md`, `check:language`.
  - *Build note (2026-12-07)*: **`0.114.0` was released on master** (`chore: version packages`), and
    master already holds `0.115.0.md`, created by an ordinary change. So the note is a new
    `docs/docs/upgrading-an-instance/0.115.0.md` (+ pl, pinned) with master's front matter, intro
    and only this section; it will meet master's page as an add/add conflict at the next master
    merge. The older product-visibility sections in this branch's `0.114.0.md` were not moved: they
    have to move to the next version's page at that merge too. Module pages (package + pl): the
    `quick_order` page gains *Under limited product visibility*; the PVR page gains the two FR-088
    rows (the D18 row was there), the quick order in *Order and quote lines*, and the screen in *A
    refused line on the screens*. Sibling pages are named, not linked (`check:module-docs`
    `foreign-module-link`). Changeset `product-visibility-rules-quick-order-on-behalf.md`, minor for
    `mod-quick-order` and `mod-product-visibility-rules`.
- [x] T138a [UI] **Failing component test first**
  `admin/test/modules/quick_order/QuickOrderOnBehalfPage.visibility-refusal.test.tsx`.
  - Then `quick_order/admin/pages/QuickOrderOnBehalfPage.tsx` (build at `:130`) shows the translated
    refusal once and marks the line rows from `details[].path` `items.<i>`, as `OrderCreatePage.tsx`
    does (9a-2 pattern). The form stays usable.
  - An import row narrowed by T136 reads exactly as an unknown SKU's row (or, through attribute
    columns, as a combination no variant has): no new state.
  - *Acceptance*: FR-104, US5-14, US5-15 (the refusal on the screen); `ux-laws`
    (`.claude/skills/ux-laws/SKILL.md`); en + pl; designer review at checkpoint 3e.
  - *Build note (2026-12-07)*: the refusal is read with admin-kit's `productVisibilityLineRefusalOf`
    and `refusedLineKeys` over the sent rows' file lines; the server sentence shows once, alone, in
    the page's existing alert (other failures keep today's `ApiError.message`). Marked rows carry
    an `EyeOff` icon and `onBehalf.visibility.line.outside`. The page has no `StickyFormActions` and
    no way to edit a row, so the row text points at the file, and both build buttons are disabled
    while a marked row is on the preview, with `onBehalf.visibility.refused.hint` visible beside
    them and linked by `aria-describedby`; a new preview (or the next build) clears it. The clicked
    button is disabled by the refusal, so the focus moves to the first marked row's note
    (`tabIndex={-1}`). Failing
    first: all 12 cases (en + pl) failed before the change; the "other failure" and "narrowed row"
    cases are regression pins that failed only because the new keys were missing.
  - *Fix round (checkpoint 3e, designer)*: the focused note starts with an `sr-only`
    `onBehalf.visibility.line.context` ("Line {line}, SKU {sku}: ") inside the focused element; the
    refusal's sentence is announced once, by a `role="status"` region mounted empty from the first
    render with the banner inside at `live="off"` (other failures stay assertive alerts); the focus
    moves through a one-shot flag set by the refusal; `focus:` ring; `flex-wrap` on the buttons and
    `min-w-48` on a SKU cell that holds a note; copy now names "the file or the pasted CSV", and the
    hint reads "Fix the marked rows and preview again to build." Failing first: the 4 marking cases
    (en + pl) failed on the region and the row context.

**Verification (9c)**:
- `pnpm --filter backend exec vitest run test/integration/quick_order/admin-quick-order-visibility.test.ts`
- `pnpm --filter @endora-commerce/mod-quick-order exec vitest run src/backend/services/import-pipeline.test.ts src/backend/services/quick-order-build-service.test.ts`
- `pnpm --filter admin exec vitest run test/modules/quick_order/QuickOrderOnBehalfPage.visibility-refusal.test.tsx`
- `pnpm --filter backend run check:port-dependencies && pnpm --filter backend run check:port-catches`
- `pnpm -r run typecheck`

### ✅ Review checkpoint 3e — admin quick order

An independent security review, on a model other than the author's, re-checks that:
- the check precedes every write for both targets;
- the operator is named and never inferred;
- the import's rejected row is indistinguishable from an unknown SKU (fields and summary);
- the buyer's paths are untouched;
- the scope read is never caught.

Independent QA and code review run in parallel. `endora-commerce-designer` reviews T138a.
`endora-commerce-product-owner` accepts FR-104, US5-14 – US5-18 and D19 as built, and confirms the
FR-104 product-owner clarification (a missing product is refused like a hidden one).

*Acceptance (product owner, 2026-12-07)*: FR-104, US5-14 – US5-18, D19 (with its
2026-12-04 clarification), T135 – T138a accepted with conditions; see `acceptance-checkpoint-9c.md`.
The missing-product refusal is judged as built and awaits the owner's confirmation.

---

## Phase 10 — Documentation, release intent, final verification

- [x] T094 [P] Module documentation en + pl (`PVR`'s package-root `docs/`, `module-documentation.md`):
  configuration, timing table (plan.md), off-state warning and "default off at upgrade: no restriction
  until enabled" (TM-13, also in the release note), connector note (R-10), accepted oracles (TM-15:
  SKU / URL-key "already taken", line refusal code, own category name), **"a `*` role is not a
  restrictable role" and the self-lifting permissions** (TM-4 e; FR-026: such roles are always
  unrestricted and unmappable), the **FR-088 table** of every admin surface returning product data
  (narrowed / refused / accepted, with reasons — the signed-off OQ-H table plus the TM-6 aggregates),
  the timing bounds of FR-060 / FR-062, "configure right after the first enable" (FR-077, I-3), and
  the FR-076 release note ("ships off; nothing changes until an operator turns it on").
  *Done*: `packages/modules/product_visibility_rules/docs/product-visibility-rules.md` + pl, and the release
  note as a section of `docs/docs/upgrading-an-instance/0.114.0.md`
  (`#after-0-114-0-product-visibility-rules`; moved there from the hub page by the 2026-12-01 merge) + pl. The gated
  parts (line refusal code, the order / quote line row of the timing table) are not documented as shipped:
  the page says order and quote lines are not checked in this release; add them with Phase 9a.
  *Build note (2026-12-07, merge of `origin/master` at `ee895d87eb`)*: `0.114.0` was released on
  master, so the sections this spec had added to `0.114.0.md` (+ pl) — this release note and
  *Storefront search index updates are queued* — moved to `docs/docs/upgrading-an-instance/0.115.0.md`
  (+ pl), beside the quick-order section; the in-place edit of the 0.114.0 catalog bullet became a 0.115.0
  authors bullet (`product.scopes.update` is now hookable). `0.114.0.md` is master's again.
  *(2026-12-14: `0.115.0` was released upstream without PR #2388, so these sections now live in
  `docs/docs/upgrading-an-instance/0.116.0.md` (+ pl), anchors `#after-0-116-0-product-visibility-rules*`,
  `#after-0-116-0-product-visibility-quick-order*` and `#after-0-116-0-search-index-queue`;
  `0.115.0.md` is master's again.)*
- [x] T095 [P] `docs/docs/architecture/` note on the membership governor (kernel) en + pl.
  *Done*: `docs/docs/architecture/channel-membership-governors.md` + pl, in the Architecture sidebar.
- [x] T096 Changesets for every touched package (`release-intent.md`); contract-surface entries for the
  new ports and the kernel options (`contract-surface.md`).
  *Done*: the branch's changesets already named every touched package (`check:release-intent --since`
  the merge base: 0 violations); added `202-product-visibility-docs.md` and `202-contract-surface-entries.md`.
  Contract-surface entries are derived from markers, not listed: the three ports carry `Container name:`
  and `CATALOG_HOOKABLE_ACTIONS` are `HookableActionRef`s (`check:port-shape` 0 violations). The kernel
  options are on `@endora-commerce/platform/kernel`, a platform barrel, which the convention keeps off the
  contract surface — nothing to add there.
- [x] T097 Regenerate and verify generated artefacts (`composer:generate`, `manifests:generate`,
  lockfile); grep `backend/test/**` for anything derived from moved/added paths (AGENTS.md traps).
- [x] T098 Perf: run T035 bench end to end; record restricted vs unrestricted p95 and rebuild times in
  research.md R-16 and `specs/pricing/read-paths-and-performance.md` §7 (new row).
  *Follow-up (2026-11-30)*: the rule apply misses FR-061 with a live search index (R-16); owner
  decision "Queue index updates" → Phase 11 (R-22, T104 – T117), closed by a re-run (T117).
- [x] T099 *(run after Phase 11, so the walk sees the queued search index)* Walk quickstart.md on a fresh `pnpm run setup` database; record results in the PR, including
  the **SC-006** timing (category + mapping + website rule configured in under 5 minutes, stopwatch
  from the first screen to the confirmed preview).
  *Done 2026-12-01*: walked again on the branch as merged with `master`, with Redis,
  Meilisearch and the search worker; record in `quickstart-walk-p11.md` (SC-006 and the FR-061 / SC-005
  search checks included).

**Verification**: `pnpm -r run typecheck && pnpm -r run lint`; `pnpm --filter backend run test:unit:fast`;
`pnpm --filter '!backend' run test` for touched packages; `pnpm --filter backend run check:module-docs && pnpm --filter backend run check:docs-translations && pnpm --filter backend run check:release-intent`;
the targeted backend files of Phases 2 – 9b; full backend suite runs on `master` after merge (D-198).

---

## Phase 11a — `search` index-sync queue, backend (FR-061, SC-005, FR-059; research R-22; owner decision 2026-11-30 "Queue index updates")

After T098, before T099 (the quickstart walk then sees the queued path). **Owner answers of
2026-11-30 (plan.md § *Owner answers — Phase 11*):** Q-S2 yes — every per-product index update is
queued (`product.*`, category subtree, `reindexProducts`, membership), so T110 and T111 keep all those
rows and nothing stays inline in queued mode; Q-S1 / Q-S3 / Q-S4 accepted. One stream; it owns
`packages/modules/search/**`, `CON/search.ts` and `BT/integration/search/index-sync-queue.test.ts`
(plan.md § *Parallel builders*). `SRCH/` = `packages/modules/search/src/backend/`.
**[PG]** = needs the Postgres, Redis and Meilisearch services (`pnpm run dev:infra:test`); every
other test here runs in `test:unit:fast` or the package's own suite. Owner per task: the module
named; builder `endora-commerce-dev`. Re-measure before starting:
`git log --oneline <the branch's base>..origin/master -- packages/modules/search packages/platform/src/events packages/platform/src/kernel/sales-channels packages/contracts/src/search.ts`
(at `4d77386d82`: only `271f1b5c55`, a version bump).

- [x] T104 [P] **Owner `search`.** Failing unit tests `SRCH/services/search-indexer-sync-products.test.ts`
  over a fake Meilisearch client and fake ports: `syncProducts(em, ids)` makes, per channel, **one**
  `addDocuments` (publishable members) and **one** `deleteDocuments` (every other id: non-member,
  unpublishable, archived, missing from `findByIds`) and awaits that batch's tasks; reads are batched
  (one `findByIds`, one `listAssignmentsForProducts`, one `filterEntityIdsInChannel` and one
  `describeChannelAvailability` per channel); `upsertProduct(id)` ≡ `syncProducts([id])` (the
  documents equal today's per-product output for the fixture of `search-indexer-attribute-values.test.ts`);
  a refused task throws `SearchIndexTaskFailed` carrying the task's **whole** `error` object
  (`meilisearchError`: `message`, `code`, `type`, `link`) and `indexUid` (extend
  `search-indexer-task-wait.test.ts`).
- [x] T105 [P] **Owner `search`.** Failing unit tests `SRCH/services/search-index-sync.test.ts` over an
  in-memory pending store and a test clock (R-22 items 1 – 9): marking an id three times syncs it
  once; claim-before-read — an id re-marked while its batch is in flight is synced again by the next
  batch with the newer state; batches of 500, claimed into the in-flight set; on an unreachable engine
  / `SearchIndexTaskStillRunning` / a task failure of type `internal`, `system` or `auth` the batch
  goes back with its **oldest** score and the back-off (2 s doubling to 60 s, cleared on success)
  holds the next passes, nothing bisected; a second concurrent pass without the lease does nothing;
  the heartbeat keeps the lease through a batch longer than its 60 s TTL and release is by token; ids
  left in-flight by a dead pass are re-queued first by the next holder; a refused document
  (`type: 'invalid_request'`) is bisected to the one poison product, which is logged at `error` with
  the full Meilisearch error and the batch's product ids and is not re-marked;
  `rethrowIfModuleDisabled` first in the catch (ids put back); an idle pass enters no system scope;
  `search.index.products_synced` names only channels recorded by membership-change marks, at most
  once per 30 s and once on empty (channels popped before the pending count is read), nothing for a
  stretch of product edits only; inline mode (no queue connection)
  calls `syncProducts([id])` at once and announces nothing; pass summary log fields
  (`drained`, `batches`, `poisoned`, `pending`, `oldestPendingAgeMs`, `durationMs`) and the `warn`
  above 4 min.
- [x] T106 [P] [PG] **Owner `search`.** Failing integration test
  `BT/integration/search/index-sync-queue.test.ts`, queued mode through
  `setupBackendServer({ moduleOverrides: { searchIndexSync: … } })` on the harness's `redis`, passes
  driven with `runSearchIndexSyncPass`: a plain `addManyToChannel` of 3 products on an **ungoverned**
  channel (the governor token is private to `product_visibility_rules`) is **not**
  in the channel index after the call, is after one pass; `removeManyFromChannel` deletes them; a
  product update re-indexes after a pass; the Redis store's `ZADD LT` / `ZPOPMIN` / lease expiry
  and the claim script (pending → in-flight) against the real Redis; **off-state** (`module-activation.md`): `search` off ⇒ nothing marked,
  the worker's work gate refuses the job; Meilisearch unreachable (bad host) ⇒ ids kept, the error
  log carries the Meilisearch detail. Keys are namespaced per test file and deleted in `afterAll`;
  any BullMQ queue built is closed. **FR-061 / Q-S1 / Q-S3**: with the removal committed and the
  pass **not yet run**, the storefront search read (`catalog`'s public listing / search route, which
  hydrates hits through `catalogProductAvailabilityPort.filterAvailable`) and type-ahead return
  **no** hit for the evicted product — no name, price or URL — while the index still holds its
  document; only a facet count / `estimatedTotalHits` may still include it; after the pass the
  document is gone.
- [x] T107 [P] **Owner `packages/contracts`.** `SearchIndexProductsSyncedEventSchema` and
  `SEARCH_INDEX_PRODUCTS_SYNCED_EVENT` in `CON/search.ts` (`contracts/events-and-errors.md` §1a), its
  failing schema test first beside the other `search` contract tests; `SearchReindexPort.reindexProducts`
  doc says "queued" (signature unchanged). `pnpm --filter @endora-commerce/contracts run build`.
- [x] T108 **Owner `search`** (after T104). `SRCH/services/search-indexer.ts`: `syncProducts`;
  `upsertProduct` / `deleteProduct` delegate to it; `reindexCategorySubtree` returns the subtree ids
  for marking; `SearchIndexTaskFailed` keeps `meilisearchError` + `indexUid`; HTTP-level client
  errors keep their `cause`. T104 green; existing `search-indexer-*.test.ts` unchanged and green.
  *Build note*: the existing tests' assertions are unchanged, their fakes now answer the batched
  reads (`findByIds`, `filterEntityIdsInChannel`, `deleteDocuments`); `cross-module-ports.test.ts`
  asserts the batched product read (`findByIds(['p1'])`, the kernel `SalesChannel` read answered
  empty) instead of `findById`; `category-activation.test.ts` spies `syncProducts`. The subtree ids
  come from a new `categorySubtreeProductIds`; `reindexCategorySubtree` stays and writes the
  subtree through `syncProducts` in batches. More than one failed task of a batch throws
  `SearchIndexBatchFailed` (an `AggregateError` carrying each).
- [x] T109 **Owner `search`** (after T105, T107, T108). `SRCH/services/search-index-sync.ts`: the Redis
  store (`search:index_sync:{pending,inflight,changed_channels,lease,retry_at}`; claim, put-back,
  lease heartbeat and token release as Lua scripts), `createSearchIndexSync` (queued |
  inline, decided by `moduleQueueRedis`), the throttled wake (`jobId: 'search.index_sync.wake'`,
  `delay: 1 000`, `removeOnComplete`/`removeOnFail`), `runSearchIndexSyncPass` (lease, batches,
  put-back, back-off, bisect, announcement, logs with full error detail — never `err.message`
  alone). T105 green.
- [x] T110 **Owner `search`.** Failing unit tests: `SRCH/services/search-event-subscriber.test.ts` —
  every per-product handler (`product.created/updated/archived/deleted.v1`, product
  `sales_channels.membership_changed`, `category.updated.v1` subtree) calls `mark`, the membership
  handler with its `channelId` (recorded after the id), a non-product member type is ignored, `defaultLogger` logs the full error (name, message, stack,
  `meilisearchError`, `cause`); `SRCH/workers/search-index-sync-worker.test.ts` — built only when
  `searchRunWorkers && moduleQueueRedis`, attached through `ctx.worker` (`check:subscribe-seam`),
  `concurrency: 1`, scheduler `search.index_sync.tick` every 10 s, the job runs one pass inside
  `enterSystemScope` only when the set is non-empty; `searchReindexPort.reindexProducts` marks.
- [x] T111 **Owner `search`** (after T109, T110). `SRCH/workers/search-index-sync-worker.ts` (queue
  `search.index_sync`), `SRCH/index.ts` (subscriptions → `searchIndexSync.mark`; the
  `searchIndexSync` registration; worker via `ctx.worker`; `reindexProducts` → mark),
  `SRCH/services/search-event-subscriber.ts` (handlers mark; full-error `defaultLogger`);
  `packages/modules/search/package.json` peers `bullmq ^5`, `ioredis ^5` (dev `^5.76.1` /
  `^5.10.1`), then `manifests:generate` + `pnpm install --lockfile-only` (AGENTS.md traps). T106 and
  T110 green; `check:port-catches`, `check:subscribe-seam`, `check:entry-scope` (the worker's
  `new Worker` site scoped the way `platform/src/commands/outbox/drain-worker.ts` is) and
  `check:queue-names` 0 violations.
  *Build note*: `check:port-catches` reports one violation, in
  `catalog/.../product-page-revalidation.ts` `#touchesGoverned` (from before Phase 11;
  nothing in `search` is reported) — T113's file. The lease heartbeat's `setInterval` is ledgered in
  `check:entry-scope`'s `NO_SCOPE_NEEDED`. T106 was written after T111's code was committed, so it
  did not run red first.

**Verification**: `pnpm run build:packages`; `pnpm --filter @endora-commerce/mod-search run typecheck && pnpm --filter @endora-commerce/mod-search run test`;
`pnpm --filter @endora-commerce/contracts run test`; `pnpm --filter backend exec vitest run test/integration/search/index-sync-queue.test.ts` [PG];
the existing search integration files `pnpm --filter backend exec vitest run test/integration/search` [PG] (inline mode, unchanged);
`pnpm --filter backend exec vitest run test/integration/product_visibility_rules/website-rule` [PG] (harness inline, unchanged);
`pnpm --filter backend run check:port-catches && pnpm --filter backend run check:subscribe-seam && pnpm --filter backend run check:entry-scope && pnpm --filter backend run check:queue-names`; `pnpm -r run lint`.

### Review checkpoint 4 — search backend block (after T111)

Independent code, security (event as a hint, no tenant data in Redis keys or logs beyond
ids and Meilisearch errors, system scope only with work) and QA review in parallel, on a
model other than the builder's; `endora-commerce-product-owner` checks R-22's consistency table against FR-059.

*Build note — fix round after checkpoint 4 (2026-12-01).* Where it differs from T105 / T106 /
T109 above, R-22 (items 1, 3, 7) is current: bisection only for a **deterministic** failure
(document-level Meilisearch codes, an HTTP 4xx other than 401/403/404/408/429, a document build
error), not every `invalid_request`; a single refused product is **quarantined** in
`search:index_sync:poison` (not dropped), with a backstop (≥ 2 refused and more than half the batch
⇒ nothing quarantined, back-off) and a stuck alert after five failures of one head; the failure
log carries the cause once, inside `error`, and an HTTP refusal's body as `meilisearchError`; ids
must be UUIDs; a pass that lost its lease neither completes nor puts back; every full reindex and
the attribute-settings rewrite run under the drain's lease. QA's real-Redis probe is kept in
`BT/integration/search/index-sync-queue.test.ts` (`check:test-ownership`: it needs the harness), with
the governed-eviction FR-061 case, the organisation merge, archive / delete wiring and the pinned
short page (Q-S3).

## Phase 11b — `catalog` listing invalidation after catch-up, release, closing measurement (R-21 amended, R-22)

- [x] T112 [P] **Owner `catalog`.** Failing cases in
  `CAT/backend/services/product-page-revalidation.test.ts`: `search.index.products_synced` naming a
  governed channel drops `catalog:products` once; naming only ungoverned channels drops nothing; with
  `product_visibility_rules` off the governance port is not asked; a failed governed-channel read
  drops the tag; an unparsable payload is logged in full and drops the tag only if a channel is
  governed or the governed read fails — nothing otherwise.
- [x] T113 **Owner `catalog`** (after T107, T112). `ProductPageRevalidation.indexSynced(channelIds)`
  reusing `#touchesGoverned`; `ctx.subscribe(SEARCH_INDEX_PRODUCTS_SYNCED_EVENT, …)` in
  `CAT/backend/index.ts` beside the `sales_channels.membership_changed` subscription. T112 green.
  *Built (2026-12-01):* the payload is parsed by `indexSyncedHandler`
  (`SearchIndexProductsSyncedEventSchema`); an unparsable one is logged at `warn` with the payload
  and the Zod issues and counts as **every channel** — the listings drop when any channel is
  governed (or the governed read fails), and nothing drops while nothing is governed or
  `product_visibility_rules` is off (FR-073; contracts §1a's "treated as every channel"). A batch
  keeps at most `REVALIDATION_MAX_CHANNELS` (200) channel ids, past which it also counts as every
  channel. The drop at commit stays (R-21 as amended). The event is dispatched in the draining
  (worker) process, so that process needs `STOREFRONT_BASE_URL` and `REVALIDATE_SECRET` as well.
  *Review checkpoint 5:* a process without them logs one `warn` per process and drops nothing;
  channel ids are lower-cased as a batch collects them; the unparsable-payload `warn` goes through
  `boundedLogValue` (8 KB cap with a truncation marker, depth 8, secrets redacted).
- [x] T114 [PG] **Owner `product_visibility_rules` (bench).** Extend
  `BT/perf/product_visibility_rules/admin-list-visibility.bench.ts`: the website-rule case runs the
  **queued** path (`moduleOverrides: { searchIndexSync: … }`, closed in `afterAll`), asserts
  `rule_apply_ms < 300 000`, and records the dispatch of `sales_channels.membership_changed`
  **per subscriber** (`search`, `catalog`'s revalidation — wrap each handler, not the bus) and
  `rule_pending_after_apply`; a new case under `PERF_MEILI=true` (live Meilisearch, 4 channels)
  drives `runSearchIndexSyncPass` to an empty set and records `index_catch_up_ms`,
  `index_products_per_s`, documents written per channel, failures (must be 0), and **asserts rule
  confirm → set empty ≤ 300 000 ms** (FR-061 end to end; the 60 s / 4 min split is recorded, not
  asserted).
- [x] T115 [P] **Owner `search` + `product_visibility_rules` (docs).** Search module page en + pl
  (package-root `docs/`): how index updates are queued, the catch-up, the log lines and fields an
  operator reads (`oldestPendingAgeMs`, the `warn` above 4 min, poisoned documents and how to
  re-index), what needs a worker process, and the **Redis-loss durability note (Q-S4, owner
  2026-11-30)**: the pending set lives in Redis; losing Redis data while
  `search.reindex_interval_minutes = 0` leaves the index stale until the product changes again or an
  operator runs *Reindex products* — keep the periodic reindex on (default 10 min) or reindex after
  a Redis loss; the note names the setting and the action as the admin UI shows them. PVR page en + pl: the timing table's storefront-search row
  (plan.md § *Timing*). `check:module-docs`, `check:docs-translations`.
  **Added at review checkpoint 4 (2026-12-01)** — the operator page also says:
  - **One Redis database per deployment.** The `search:index_sync:*` keys carry no deployment
    prefix (owner 2026-11-30: no prefix in 202, the same as the command outbox; an upstream issue
    for a platform-wide key prefix is pending), so two deployments must never share a Redis
    database.
  - **Standalone Redis ≥ 6.2.** The store uses multi-key Lua scripts and `ZADD … LT`; Redis Cluster
    is not supported.
  - **A search worker process must run** (a process in the worker role). An API-only process with a
    queue connection marks and never drains; it logs one `warn` at boot
    (`searchIndexSyncNoWorker: true`) saying so.
  - **What repairs edits made while `search` was off** (as the code behaved when this was written): the
    module's subscriptions are gated, so nothing is marked while it is off, and marks already
    pending stay in Redis and drain on re-enable. The edits themselves are repaired by the periodic
    full reindex: its timer keeps polling every 60 s while the module is off and runs the sweep on
    its first tick after re-enable when `search.reindex_interval_minutes` > 0 (deferred by 60 s
    while a drain pass holds the index lease). With the interval at 0 nothing repairs them until
    each product changes again or an operator runs *Reindex products*.
  - **The full reindex and the drain never write together.** *Reindex products*, the CLI, the
    `search_reindex` bulk operation, the attribute-settings rewrite and the periodic sweep take the
    drain's lease: the sweep skips and retries in 60 s, the admin button waits 30 s and then answers
    503 (nothing reindexed, try again), the CLI waits 10 min and exits 1, the bulk operation waits
    5 min and is then marked failed with the reason (run it again), the attribute rewrite waits 10 s
    and is then deferred to the next drain pass (`search:index_sync:settings_dirty`, a `warn` with
    `searchIndexSettingsDeferred`). A reindex that loses the lease part-way stops writing and fails
    (`searchIndexReindexLeaseLost`); run it again.
  - **The poison set** `search:index_sync:poison` (sorted set: product id, score = when it was
    set aside). Inspect: `ZRANGE search:index_sync:poison 0 -1 WITHSCORES`; each entry has an
    `error` log line with `searchIndexPoisoned: true` and the full Meilisearch error. Retry one:
    fix the product and save it (the save marks it; a successful write removes it from the set),
    or `ZADD search:index_sync:pending <now-ms> <id>`. Clear: `DEL search:index_sync:poison`
    (it only lists; nothing reads it back). Also the alertable log fields:
    `searchIndexSyncStuck` (the same head failed five passes in a row), `searchIndexMarkFailed`
    (a mark failed — Redis down), `searchIndexSyncPoisonBackstop`, `searchIndexSyncLeaseLost`,
    `searchIndexInvalidProductIds`.
- [x] T116 **Owners `search`, `packages/contracts`, `catalog` (release intent).** Changesets
  (`release-intent.md`): `.changeset/202-search-index-queue.md` — `@endora-commerce/mod-search`
  **minor** (new peer dependencies `bullmq`, `ioredis`; per-product index updates queued; a worker
  process is required for the index to follow — the release note says so; `reindexProducts` now
  queues), `@endora-commerce/contracts` **minor** (new event schema), `@endora-commerce/mod-catalog`
  **patch** (listing tag dropped after an index catch-up on a governed channel). Re-run
  `composer:generate` / `manifests:generate`, `pnpm install --lockfile-only`; grep `BT/**` for
  anything derived from the added paths (T097's step). `check:release-intent --since` the merge
  base: 0 violations.
- [x] T117 [PG] **Closing — re-run the T098 bench** (owner `product_visibility_rules`, builder
  `endora-commerce-dev`; same machine notes as R-16): the whole file at 50 000 products, twice, plus the
  `PERF_MEILI=true` case once. Record in research R-16 (*T098 follow-up*) and R-22 (*Performance
  targets*: measured replaces estimate) and `specs/pricing/read-paths-and-performance.md` §7. Fix the
  bench's regression bound for `search`'s per-event dispatch from the measured mean (R-22 expects
  ≤ 2 ms) and commit it with the numbers. If confirm → empty > 300 s: apply R-22's tuning ladder
  (channel-scoped writes, then pipelined batches, then 1 000 per batch), re-run;
  if still over, stop and hand FR-061 / SC-005 to the product owner with the measured number (the
  fallback wording in the Phase 11 hand-off) — do not loosen the assertion.
  *Done (2026-12-01):* three whole-file runs and three `PERF_MEILI=true` runs (the second with the
  bench products on all four channels, `PERF_MEILI_MEMBERS=all`; the third with `catalog`'s
  revalidation pointed at a stand-in storefront); rule confirm → index current
  **35.4 / 36.0 / 31.8 s**, commit 20.5 / 16.2 / 15.9 s, catch-up 14.9 / 19.8 / 15.9 s — no tuning
  step needed. Run C's restricted admin search delta was +52 ms (1.9 ms over; **accepted by the owner
  2026-12-01** under the counts ruling, R-16).
  `search`'s dispatch bound set to 1.5 ms (measured 0.255 – 0.341 ms). Numbers in R-16 (*T117
  closing run*), R-22 (*Performance targets*, *Measured*) and the read-paths document §7.

**Verification**: `pnpm --filter @endora-commerce/mod-catalog run test -- product-page-revalidation`;
`PERF_RUN=true pnpm --filter backend exec vitest run test/perf/product_visibility_rules/admin-list-visibility.bench.ts` [PG]
(and with `PERF_MEILI=true`); `pnpm --filter backend run check:module-docs && pnpm --filter backend run check:docs-translations && pnpm --filter backend run check:release-intent`;
`pnpm -r run typecheck && pnpm -r run lint`.

### Review checkpoint 5 — after T117

Same reviewers as checkpoint 4 on the catalog diff and the bench; `endora-commerce-product-owner` accepts FR-061 /
SC-005 against T117's numbers (or rules on the fallback wording).

---

## Walk-through follow-ups

From the admin browser walk-through (configuration screen, role editor, `/platform/modules`).

- [x] WT-1 Roles at 390 px: below the kit's desktop tier (`useViewportTier`) each role is a stacked
  row — name, what it sees, then the mapping select at full width — instead of the three-column
  table in an `overflow-x-auto` wrapper; the `#role-<id>` target stays on the row
  (`RolesSection.tsx`; `ConfigurationPage.test.tsx` "stacks each role …").
- [x] WT-2 Price books per currency: designated, not-in-force, building and the shop's base currency
  (public `GET /api/v1/i18n/config`, a failed read pins nothing) are listed first, alphabetically;
  the rest wait behind a "Show other currencies (n)" disclosure (`aria-expanded`) with a code
  filter (`ListToolbarSearch`). A row does not move while its button may hold focus: one listed
  first stays first until the screen is reopened, one in the open disclosure stays there until it
  closes, then moves up if it was designated (`DesignationsSection.tsx`; four tests under
  "currencies without a designation wait behind a disclosure"). Inactive currencies without a
  designation are hidden like any other.
- [x] WT-3 Role editor: the `admin_users.roles.editor.aside` zone renders above the role editor
  instead of below the permission tree and Save; the page has no side column
  (`AdminRolesPage.tsx`; placement assertion in `AdminRolesPage.visibility-zone.test.tsx`).
- [x] WT-4 *(not built — accepted by the owner 2026-12-01 for FR-076)* Activation confirm on
  `/platform/modules`: **not changed.** The platform offers no
  per-module confirm-on-enable hook (`ModuleActivationSchema` is `{ settingCode, default }` or
  `{ nonDeactivatable, reason }`; `ModuleActivationControl` confirms only a switch-off). The
  activation consequence (FR-076, TM-13) stays in the manifest description beside the switch.
  Needs a platform change to do more. The owner accepted the manifest description as FR-076's
  activation confirm, because the platform has no confirm-on-enable hook.

## Open items outside this spec

- *(follow-up, owner decision D18, 2026-12-04; threat model TM-20)* Caller rules for
  `orderCommandPort.place` and `cartWritePort` on the pattern of FR-095: who may call them, and which
  callers are checked against an administrator's visibility category. Not built in this spec; this
  spec only documents the port's treatment in the FR-088 table (T093b). Tracked here, not as a task
  of this feature. **Done** 2026-12-27, issue #2389.
- *(pre-existing, outside this feature's scope; moved here at the final acceptance 2026-12-07; formerly WT-5)* An admin quote write still answers
  an error after its Command committed when `serializeFull` itself throws (or, on the share, the
  read-back `findVisibleForAdmin`): the change is saved, the answer says it failed, and a retried
  create makes a second quote. The review-fix round made only the "no fixed price" read degrade
  (T085b build note). Making the whole post-commit answer safe — answer the committed id and
  version, or serialize inside the Command — is a quote_requests change of its own.

---

## FR → test map

| FR / SC | Tests |
| --- | --- |
| FR-001 – FR-007 | T009 – T011, T017, T026, T032 |
| FR-010 – FR-014 | T003, T017 |
| FR-020 – FR-026 | T017, T032, T071, T075 |
| FR-030 – FR-036, FR-038 | T036, T037, T042 – T044, T047, T050 (FR-031 aggregates: T037, T047; FR-033 bulk operations: T036, T042; FR-036 `no-store`: T037) |
| FR-037, FR-039 | T080a, T080 (incl. clone-to-quote and US1-20), T081, T081a, T082, T087a; quick-order pointer (FR-104): T135, T135a |
| FR-040 – FR-043 | FR-041 quick-order pointer (FR-104): T135 (quote target), T135a; T083 (incl. Q1, Q2, Q4 cases), T084, T085 (contract `noFixedPrice`, list, detail and quote line), T085a, T085b, T086 (picker / browser / quote screens, Q3 hide-once-priced, pl + en texts), T087, T087a |
| FR-050 – FR-053, FR-056 – FR-058 | T055, T056 |
| FR-054, FR-055, FR-059 | T060, T062, T064, T065, T067, T068 |
| FR-060 – FR-062 | T017 (FR-060 next-request integration case), T026, T029, T030, T032, T035, T059 |
| FR-070 – FR-077 | T018, T024, T031, T044, T050, T051, T061, T069, T078, T088 |
| FR-079 | T037 (admin reads), T055, T056, T068 (governed channel, stream B) |
| FR-080 – FR-082 | T045, T046, T048 (assistant-tools test, 5b), T051 (SC-009 sweep), T065 (sales_channels details) |
| FR-083 – FR-085 | T051 – T054 |
| FR-086 – FR-088 | T017, T021 (FR-086 audit warning), T094 (docs); 2026-12-03 additions: T131 (FR-086 + FR-103 warnings), T132 (FR-088 hidden + archived `409` oracle, system-scope callers, buyer-side impersonation, refusals, D8 window, disabled actions and warnings); 2026-12-04 additions: T093b (the D18 row for `orderCommandPort.place`), T138 (quick-order import narrowed, build refused per line) |
| FR-095 | T118, T119 (US5-7 incl. module off — P3; US5-8), T120 |
| FR-096 | T119 (US5-9 port half), T127 (external intake), T132 (docs) |
| FR-097 | T127 (US5-10 buyer reorder / clone under impersonation), T132 (docs) |
| FR-098 | T122 (unit + integration: US5-1, US5-2, P2, list / revoke unchanged), T123 |
| FR-099 | T124 (both routes, P2 incl. non-UUID / unknown / deleted, admin session untouched), T125 |
| FR-100 | T122, T124 (unrestricted kinds US5-4, module off / absent US5-5, next-request timing, en / pl texts, no category), T122 US5-6 (D7), T124 US5-13 (D8), `backend/test/integration/auth/session-destroy-all-for-admin.test.ts` (D8 early-end paths) |
| FR-101 | T133 (upgrade note D1 + P4), T134 (changesets minor), T132 (module pages); T138 (quick-order upgrade-note line, `quick_order` module page, changeset) |
| FR-104 | T135 (US5-14, US5-15, US5-17, US5-18; fail-closed; missing product), T135a, T136 (US5-16, US5-17; fail-closed), T137, T138, T138a |
| FR-102 | T126 (`/admin/me`), T128, T129 (disabled + hint en / pl, keyboard, screen reader, enabled when off, stale-screen fallback), T130 |
| FR-103 | T131 |
| US5-1 – US5-13 | US5-1, 2, 4, 5, 6: T122 · US5-3, 13: T124 (US5-13 also `backend/test/integration/auth/session-destroy-all-for-admin.test.ts`) · US5-7, 8: T119 · US5-9: T119, T127 · US5-10: T127 · US5-11: T129 · US5-12: T131 |
| SC-010 | T119, T122, T124 (100 % refused / today's), T129, T131 |
| FR-090, FR-091 | T089 (incl. N1 setup, US4-12, US4-13, audience / window still refused), T090, T091, T091a, T092, T093, T093c (9b-C1 – C3, resolved 2026-12-02) |
| FR-087 (CRM opportunity paths) | T080, T083 (one case each; R-19 verified no separate path) |
| FR-092, FR-093 | T049 (hookable inventory test), T068 (incl. H2 A: a per-language status write never reactivates), T070 |
| SC-001 – SC-007 | T026, T037, T056, T059, T068, T035/T098, T099 (SC-006 timing) |
| FR-061 / SC-005 search index (R-22; Q-S1 sentence: evicted product never shown after commit) | T104 – T106 (T106: evicted product hidden before the pass), T110, T112 (catch-up invalidation), T114, T117 (commit and catch-up measured) |
| Q-S2 (queue every per-product update) | T105, T108 – T111 (T106 `product update` case) |
| Q-S4 (Redis-loss note for operators) | T115 |
| Session 2026-12-02 Q1, Q2, Q4 | T083 (a) – (e), T084 unit cases |
| Session 2026-12-02 Q3 | T085, T086, T087 |
| Session 2026-12-02 9b-C1 | T089, T090, T091a |
| Session 2026-12-02 9b-C2 | T090 |
| Session 2026-12-02 9b-C3 | T089 |
| SC-008 | T035 (asserted at 50 000 products), T026, T032 |
| SC-009 | T051 (`sc-009-surfaces.test.ts`) |
| FR-087 product feeds (D27; US5-19 – US5-28) | T139 (guard unit), T140 (envelope, P2, which routes carry the guard), T141 (US5-19 – US5-28 against the database), T142, T143 |
| FR-088, FR-101 (D27 docs and upgrade note) | T145, T146 |
| FR-105 – FR-107 product feed reads (D28 – D30; US5-29 – US5-38), FR-088 / FR-101 additions | FR-105: T150 (unit token view and placement; DB US5-29 – US5-32), T153; FR-106: T151 (unit selection and template narrowing; DB US5-33 – US5-35), T153; FR-107: T152 (unit narrowing and CSV; DB US5-36 – US5-38), T153; FR-088 / FR-101: T158, T159 (planned 2026-12-11, plan.md § *Review round 1, addendum 2*) |
| FR-108 website-rule passes never overlap (US4-14, US4-15) | T156 (unit worker outcomes; DB: the holder outlives an idle-transaction timeout, the fence stops a pass whose holder was lost, the bump waits for an in-flight batch), T157 (holder timeouts off, fencing epoch, migration); operator note T158, T159. Builds on `0226c41509` (the lock) |
| FR-033 per-write re-check (re-affirmed 2026-12-11) | T154 (unit: the check per write kind; DB: a product hidden after its chunk's read is skipped and unwritten, statement count), T155 (the check inside each write); code finding against `ba94b336c9` |
| Maintainer's review items 3 – 7 and nits (PR #2388) | T146 (items 3 – 7, filing, conditional, Recent Activity), T147 (url-keys page, two changesets), T148 (squashed hashes) |

## Threat-model finding → task map (`threat-model.md` at `868445291`)

| Finding | Tasks (each phase's Verification line runs the named tests) |
| --- | --- |
| TM-1 bulk operations outside the inventory | T036 (all `/api/v1/admin/catalog/**`), T042 (list/detail/undo, per-product worker check); 2026-12-11 (FR-033 re-affirmed): T154, T155 (the check inside each bulk write) |
| TM-2 `heldBy*` in URL-key conflicts | T046 (redaction + details sweep), T094 (residual oracle) |
| TM-3 required scope, union predicate, no catch | T003, T032, T033, T034, T038, T039 (architecture test), T042, T043, T048, T050 |
| TM-4 self-lifting roles | T017, T019 (mapping refused, OQ-G 1), T020 (403), T021 (`mapping_without_effect`), T024 (activation audit), T032 (always unrestricted), T071, T094 |
| TM-5 guard placement | T036 (spy interceptor, full envelope, HEAD/OPTIONS, non-UUID), T041 (plugin-scope hook, route's own not-found) |
| TM-6 aggregates | T037, T039, T047 (all narrowed), T094 (docs table) |
| TM-7 stale-visible races | T026, T027, T029, T030, T031, T032 |
| TM-8 SQL fragment surface | T032, T033, T034 |
| TM-9 other admin read paths | plan.md § *TM-9 surfaces* (signed off, OQ-H); T051 – T054; T021 warning; T094 table |
| TM-10 governor token | T062, T063, T064, T066 |
| TM-11 preview / confirm / evaluation | T055, T056, T057, T058 (the per-channel admin scope check is not applicable: the platform has no per-channel admin scope) |
| TM-12 event spoofing, rebuild amplification | T028, T029 |
| TM-13 module off lifts restrictions | T024, T077, T094 |
| TM-14 client caches | T037, T039 (`no-store`), T076, T078 |
| TM-15 accepted oracles (note) | T080, Phase 9a gate note, T094 |
| TM-15 (2026-12-03) hidden + archived `409` on a paired quote line | T132 |
| TM-16 checked items (note) | no task |
| TM-17 restricted administrator mints an API key | T122, T123, T126, T129 – T131, T132 |
| TM-18 restricted administrator impersonates a customer (D8 window accepted) | T124, T125, T126, T127, T129 – T131, T132 |
| TM-19 customer context on the in-process port | T118, T119, T120 |
| TM-22 restricted administrator takes product data out through a product feed (D27; OP-27a – OP-27e; D28 – D30) | T139, T140, T141, T142, T143, T144; docs T145, T146; record T149; 2026-12-11 (D28 – D30): T150 – T153, checkpoint 3g, docs T158, T159, record T160; 2026-12-14 (D31): T161 – T165, T170; 2026-12-14 (D32): T171 – T178 |
| TM-12 (by analogy) `search.index.products_synced` is a hint | T112 (channel ids only; unparsable ⇒ drop), checkpoint 4 |

---

## Review round 1 — PR #2388 (2026-12-11)

**Input**: the upstream maintainer's review of PR #2388 and spec.md D27 (*Session 2026-12-09*; open
points OP-27a – OP-27e closed by the owner 2026-12-11), FR-087, FR-088, FR-101, US5-19 – US5-28,
threat-model.md TM-22. **Design**: plan.md § *Review round 1 — PR #2388 (2026-12-11): D27 product
feed refusals — design*. **Measured at** `c53e380215`, **re-measured at `6eb79f923d`** (2026-12-11, after
`origin/master` `d7c13c65f3` was merged as `e328e045ae`); the line numbers below are the re-measured ones.
**Analyze gate**: `endora-commerce-product-owner` runs `speckit.analyze` on this section and the plan
addendum before T139 starts; Part A starts only when that round is clean. **Round 8 (analysis.md,
2026-12-11) is clean** after the line and assumption fixes it lists.
**Sequencing**: Part A (T139 – T144) is one builder in one stream; review checkpoint 3f; then Part B
(T145 – T148; T149, the spec record, was done in analyze round 8) is one tech writer, because B documents A's option names and A's behaviour.
**Drift**: `origin/master` `d7c13c65f3` is merged (`e328e045ae`) and the line numbers below were
re-read at `6eb79f923d`; what the merge changed (admin-route guard check, destination check on the
delivery `PUT`, token binding, the 0.115.0 note's +846 lines) is in plan.md § *Sequencing*. Before
starting, run `git log --oneline 6eb79f923d..origin/master -- packages/modules/product_feeds packages/modules/_i18n docs/docs/upgrading-an-instance/0.115.0.md backend/test/fixtures/openapi-baseline.json`
and re-read every line number below if it prints anything.
**Failing first**: as Phase 9a-3, every test task names the cases that fail today; cases marked
**regression pin** pass today and must stay green.

### Part A — D27 build: five refusals on six routes (checkpoint 3f)

Abbreviation: `PF/` = `packages/modules/product_feeds/src/`.

- [x] T139 [P] **Guard, failing unit tests first** (FR-087, P2, TM-22),
  `PF/backend/product-visibility-refusal.test.ts` (new), against the factory of T142 with a fake
  reader, resolver and logger:
  - **fails today** (the module does not exist): with the reader answering restricted, each of the
    five codes' pre-handler rejects `HttpError` `403 FORBIDDEN` whose `details` are **exactly**
    `{ reason: 'product_visibility_restricted', code: <code> }` and whose message is FR-087's English
    sentence for that code; one `warn` line with the administrator id and the action, and no feed id,
    run id or category in it.
  - unrestricted ⇒ resolves, no log line; the reader is asked once per request with the resolved
    administrator id, never cached between two calls (FR-060).
  - a reader that rejects ⇒ the pre-handler rejects with **that** error (not caught, not turned into
    the refusal or a pass) (TM-22, TM-3 (4)).
  - a type-level case: the factory accepts only the five codes (a sixth string does not compile).
  - *Acceptance*: FR-087 (sentences, `details`), TM-22 (no catch).
  *Build note (2026-12-11)*: seen red first (the module did not exist), green after T142 (15 cases).
  The `warn` line's fields are exactly `adminUserId`, `action`, `reason`; the actions are
  `product_feed.{create,duplicate,token_rotate,download,delivery_update}`. The type-level case is a
  `@ts-expect-error`, held by the package `typecheck`, not by vitest.
- [x] T140 [P] **Envelope, placement and guard coverage, failing contract test first**,
  `backend/test/contract/product_feeds/restricted-refusals.contract.test.ts` (new; setup as
  `backend/test/contract/product_feeds/feeds-crud.test.ts`, roles and mappings through
  `backend/test/integration/product_visibility_rules/fixtures.ts` `roleWith` / `call`), a domestic role
  and a fail-closed role, each holding `product_feeds:write` and `product_feeds:read`, every case run
  for both. The delivery routes mount only when `product_feeds` has its delivery config and service
  (`plugin.ts:669-675`, `:1082`: only with `options.credentials`): the setup asserts the platform administrator's
  `GET …/delivery` answers `200` first, so a `PUT` case cannot pass on a `404`. A `PUT` now resolves
  its destination (`ecb5878e16`): an unrestricted user's `PUT` pin uses a host that passes it, as
  `delivery-config.test.ts` does (`partner.example` names), or it answers `422
  OUTBOUND_DESTINATION_NOT_ALLOWED`; the restricted user's refusal precedes that check.
  - **fails today**: each of the six routes (create, duplicate, token rotate, both downloads,
    delivery `PUT`) answers `403` with `error.code = 'FORBIDDEN'` and `error.details` exactly the
    pair; no `Content-Disposition`, no `Content-Type` other than JSON, no token or `url` anywhere in
    the body.
  - **P2, fails today**: per route, the answer without its `requestId` is byte-for-byte the same for
    an existing feed, an unknown UUID and a non-UUID id; on the run download also for an existing
    and an unknown run; on create, duplicate and delivery `PUT` also for a valid and a malformed body
    (the refusal precedes the body parse: plan.md, *Consequence, recorded*).
  - **fails today**: `HEAD` on both download routes answers `403` (Fastify's exposed `HEAD` route
    carries the pre-handler).
  - **regression pins (guard coverage)**: the same restricted role gets today's answer, never
    `details.reason = 'product_visibility_restricted'`, on `GET` list and detail, `PATCH`, `DELETE`,
    `POST …/generate`, `POST …/token/revoke`, runs, run detail, run issues, the issues CSV export,
    the selection preview, template duplicate (`POST /api/v1/admin/feed-templates/:id/duplicate`,
    `routes.templates.ts:224`), and of delivery `GET`, `DELETE`, `GET …/attempts`
    and `POST …/delivery/test` (US5-26).
  - a role **without** `product_feeds:write` on the six routes still gets today's `403` from
    `requireAdmin` with no `details.reason` (the permission check comes first).
  - *Acceptance*: FR-087 (placement, `details`), US5-19 – US5-21, US5-24 – US5-26 (wire shape), TM-22.
  *Build note (2026-12-11)*: written, typechecked and linted; **not run and not seen red**: the build
  environment has no Postgres. The guard-coverage pins compare each restricted role's status with an
  unmapped twin role holding the same permissions; the state-changing routes, generate (a queued
  manual run may refuse the next one, and the harness runs no worker) and the delivery test
  (rate-limited per feed) get a fresh feed per caller. The malformed bodies are schema-invalid JSON
  (Fastify rejects broken JSON syntax before any pre-handler), and one case asserts the platform
  administrator gets `400` for them. Until it runs, placement is held without a database by
  `PF/backend/routes.restricted-refusal.test.ts` (T142 note).
- [x] T141 [P] **Behaviour against the database, failing integration tests first**,
  `backend/test/integration/product_feeds/product-visibility-refusals.test.ts` (new; patterned on
  `backend/test/integration/api_keys/product-visibility-refusal.test.ts`: `setupBackendServer`,
  `withModuleOff`, `speaking(role, language)`, `sameAnswer`; a published file and a run's file
  produced as `backend/test/integration/product_feeds/generation.test.ts` does):
  - **US5-19, US5-24 (fail today)**: a domestic role and a fail-closed role, each holding
    `product_feeds:write`, create and duplicate → refused; the `product_feeds` row count is
    unchanged (the token lives on that row, `token_hash`), and no audit entry is written for the attempt.
  - **US5-20 (fails today)**: both roles, rotate → refused; the feed's `token_hash` and `token_prefix` are unchanged and its
    public URL (`GET /api/v1/public/product-feeds/:token`) still serves the file.
  - **US5-21 (fails today)**: both roles, both downloads → refused with no file bytes, whoever created the feed
    (a feed created by the platform administrator and one created by the role itself before it was
    mapped).
  - **US5-25 (fails today)**: both roles, delivery `PUT` on a feed with a stored target and on one without →
    refused; the `product_feed_deliveries` row (or its absence), its `credentialCode` and the
    `credentials` configuration it points at are unchanged.
  - **US5-26, regression pin**: both roles, delivery test on a feed with a target (delivery
    mounted, as T140's setup asserts) → the same status and body
    shape as the platform administrator gets on that feed, no visibility refusal, no attempt row
    that delivers a file.
  - en and pl sentences by the administrator's stored language equal FR-087's five pairs; the body
    names no category.
  - **FR-060 timing (fails today)**: map the role between two creates → the first succeeds, the
    second is refused.
  - **US5-22, US5-27, pins**: the platform administrator, a role holding a self-lifting permission,
    a role mapped to unrestricted, and an unmapped role that is not fail-closed → today's answers
    (`201` create and duplicate, `200` rotate, file bytes on both downloads, `200` delivery `PUT` to a
    destination that passes the outbound check, as in T140).
  - **US5-22, US5-28, pins**: `withModuleOff('product_visibility_rules', 'deactivated' |
    'platform-unavailable')` → the domestic and fail-closed roles get today's answers on all six
    routes.
  - **US5-23, pin (D7 pattern, OP-27d)**: a feed created and a token rotated before the role was
    mapped keep serving on the public route after the mapping; a scheduled or manual run still
    publishes; a delivery target set before the mapping still receives the run's file (adapter
    fake as `delivery.test.ts`).
  - *Acceptance*: US5-19 – US5-28, FR-087, FR-060, FR-073, TM-22.
  *Build note (2026-12-11)*: written, typechecked and linted; **not run and not seen red** (no
  Postgres here). "No audit entry" is counted on `audit_log_entries` by the role's
  `actor_admin_user_id`; the delivery row and its `credential_configurations` row are compared as
  `row_to_json`. "Whoever created the feed": each role's own feed is created while it is unmapped
  (domestic) or mapped to unrestricted (fail-closed), then the role is restricted again. The
  delivery test and US5-23 use a recording `sftp` adapter, as `delivery.test.ts`: US5-25's "the
  next run delivers where it did before" is a run after the refusal sent to the stored directory, and
  US5-26's "the connection is checked" is one adapter check per caller, restricted roles included.
- [x] T142 Implement T139 – T141 (`product_feeds`). **Lands in one commit with T143**: the codes are
  raised here and declared there, and `check:error-translations` fails on either alone (as T123 did).
  - `PF/backend/product-visibility-refusal.ts` (new): the five codes as a union type
    `ProductFeedRefusalCode`, the English sentences (FR-087 verbatim), `ProductFeedActorRestriction`
    (`{ isRestricted(adminUserId): Promise<boolean> }`), and the factory
    `createProductFeedRefusal({ restriction, resolveAdminUserId, log })` returning
    `refuseRestricted(code)`, a pre-handler that raises the `HttpError` of plan.md (reason from
    `PRODUCT_VISIBILITY_RESTRICTED_REASON`). Doc comment states FR-087, P2 and "not caught".
  - `PF/backend/routes.admin.ts`: `ProductFeedsAdminRoutesDeps` (`:69`) gains `refuseRestricted`;
    create (`:227`), duplicate (`:270`), token rotate (`:304`), run download (`:419`) and published
    download (`:436`) take `{ preHandler: [deps.requireAdmin(PRODUCT_FEEDS_WRITE_PERMISSION),
    deps.refuseRestricted('<code>')] }`. No other route changes.
  - `PF/backend/routes.delivery.ts`: `ProductFeedsDeliveryRoutesDeps` (`:38`) gains `refuseRestricted`;
    `PUT …/delivery` (`:65`) takes it with `…_delivery_update`. `POST …/delivery/test` (`:80`),
    `GET`, `DELETE` and attempts unchanged.
  - `PF/backend/plugin.ts`: `ProductFeedsModuleOptions` (`:331`) gains the required
    `feedActorRestriction`, `resolveAdminUserId` and `log` (plan.md); the factory is built once and
    passed to both route registrations (`:1069-1093`). `requireAdmin(…)` stays first in each array:
    `buildServer` refuses at boot an admin route without a marked guard (`28d99dcae1`).
  - `PF/backend/index.ts`: `ProductFeedsCradle` (`:94`) gains `adminContextResolver`; the build
    (`:180`) passes `resolveAdminUserId: (request) => ctx.cradle<ProductFeedsCradle>().adminContextResolver(request).adminUserId`,
    `log: ctx.log`, and `feedActorRestriction` over `createDegradingAdminProductVisibility` +
    `isRestrictedAdmin`, as `api_keys/src/backend/index.ts:101-132`, with the same comment (the build also keeps
    `requireAdmin: deferRequireAdmin(…)`, `index.ts:193`).
  - `PF/manifest.ts`: a `nonBindingDependencies` array after `docs` (`:268`) with the
    `degrades-without` entry on `adminProductVisibilityPort` (plan.md; worded as
    `api_keys/src/manifest.ts:109-129`, `whenAbsent`: product feeds are created, duplicated,
    rotated, downloaded and delivered as today; no administrator is refused for their product
    visibility).
  - `backend/test/unit/product_feeds/boot-reconcile-presence.test.ts`: **no change**, run as a pin.
    It stubs `productFeedsModule` and composes `registerModule` with no `requireAdmin` and no
    `adminContextResolver` registered, so `registerModule` must resolve neither, nor the
    `adminProductVisibilityPort`, at build time (all three stay lazy). Nothing else in the tree
    builds `productFeedsModule` (`grep -rn "productFeedsModule(" backend packages`: `index.ts` only).
  - *Acceptance* (with T143): T139 – T141 pass; the module's existing suites stay green
    (`BT/contract/product_feeds/*`, `BT/integration/product_feeds/{delivery,public-fetch,command-coverage,module-owned-surface-off-state,credentials-off-delivery}.test.ts`).
  *Build note (2026-12-11)*: as planned; each of the six routes spells its options inline, as this
  task prescribes (a local helper building that object was tried and failed
  `check:action-route-permissions`: the palette action `create-product-feed` targets the create route
  and the check reads its gate statically). Beyond the plan: the module also exports
  `PRODUCT_FEED_REFUSAL_CODES` (the five codes as a tuple, from which the union type is derived; T139
  asserts it), and `PF/backend/routes.restricted-refusal.test.ts` is added, a database-free placement
  test over the real route registrations with dependencies that throw on use: the six routes and both
  `HEAD`s refuse after `requireAdmin(product_feeds:write)` with no dependency touched, and the twelve
  other routes never ask the restriction (checked to fail when the delivery `PUT` loses its guard).
  `boot-reconcile-presence.test.ts` green unchanged; the module's package suite green (38 files). The
  backend contract and integration suites named in the acceptance were not run (no Postgres).
- [x] T143 **Translations** (`_i18n`; same commit as T142).
  - `packages/modules/_i18n/src/manifest.ts` (`:230-240`): the five tokens on `FORBIDDEN`, after
    `product_visibility_restricted_impersonation_start`, with a comment naming spec 202 D27 / FR-087.
  - `packages/modules/_i18n/i18n/en.json`, `pl.json` (after `:926`):
    `errors.FORBIDDEN.product_visibility_restricted_product_feed_{create,token_rotate,download,duplicate,delivery_update}`,
    FR-087's en and pl sentences verbatim.
  - *Acceptance*: `check:error-translations` green; `_i18n` `registered-bundles-shape` unit test green;
    T141's language cases pass.
  *Build note (2026-12-11)*: done in the same commit as T142; the sentences were checked against
  `spec.md` FR-087 programmatically (all ten verbatim). `check:error-translations`, the `_i18n` package
  suite and `test/unit/_i18n/*` (incl. `registered-bundles-shape`) green; T141's language cases not
  run (no Postgres).
- [x] T144 **Release intent and generated artefacts** (FR-101).
  - `.changeset/202-product-feeds-restricted-refusals.md` (new; `"@endora-commerce/mod-product-feeds": minor`),
    on the model of `.changeset/202-api-keys-restricted-issuer.md`: the five refusals with their
    routes, codes and `details`; after the permission and before the feed, the run and the body
    (a malformed body is refused too, unlike the API-key create); module absent / off and unrestricted
    users unchanged; the delivery test, edit, generate and every other route unchanged; existing feeds,
    tokens, URLs and delivery targets keep working; no Admin UI change; for a composition that builds
    the module itself: `ProductFeedsModuleOptions` gains the required `feedActorRestriction`,
    `resolveAdminUserId` and `log`, with a before / now line.
  - `.changeset/202-i18n-restricted-refusals.md`: extend from two tokens to seven (the five keys and
    their en sentences).
  - OpenAPI baseline: run the contract test; expected **unchanged** (plan.md). Regenerate only if it
    fails, and say so in the commit.
  - `pnpm --filter backend run check:docs-translations`: if the manifest edge makes the generated
    reference `generated:module-reference--product-feeds` stale, bring its pl copy up to date and
    re-pin it in this commit (`docs/docs/contributing/documentation-i18n.md`); otherwise no docs here.
  - *Acceptance*: `pnpm changeset:status` lists `mod-product-feeds` and `mod-i18n` as minor;
    `check:release-intent -- --since origin/master` green.
  *Build note (2026-12-11)*: both changesets written; `pnpm changeset:status` lists
  `mod-product-feeds` and `mod-i18n`; `check:release-intent -- --since origin/master` green. The
  OpenAPI baseline contract test was **not run** (it needs the database) and the baseline was not
  regenerated. `check:docs-translations`, `check:module-docs` and `manifests:check` stayed green with
  the manifest edge, so no generated reference or pl pin moved and no docs are in this part.

**Verification (Part A)**:
- `pnpm --filter @endora-commerce/mod-product-feeds exec vitest run src/backend/product-visibility-refusal.test.ts`
- `pnpm --filter backend exec vitest run test/contract/product_feeds/restricted-refusals.contract.test.ts test/contract/product_feeds/feeds-crud.test.ts test/contract/product_feeds/delivery-config.test.ts test/contract/product_feeds/runs.test.ts test/contract/product_feeds/public-endpoint.test.ts`
- `pnpm --filter backend exec vitest run test/integration/product_feeds/product-visibility-refusals.test.ts test/integration/product_feeds/delivery.test.ts test/integration/product_feeds/command-coverage.test.ts test/integration/product_feeds/module-owned-surface-off-state.test.ts test/integration/product_feeds/credentials-off-delivery.test.ts test/unit/product_feeds/boot-reconcile-presence.test.ts`
- `pnpm --filter backend exec vitest run test/integration/api_keys/product-visibility-refusal.test.ts test/integration/admin_users/impersonation-product-visibility.test.ts` (the precedent's suites, as pins on the shared tokens)
- OpenAPI baseline contract test; `_i18n` `registered-bundles-shape` unit test
- `pnpm --filter backend run check:error-translations && pnpm --filter backend run check:port-dependencies && pnpm --filter backend run check:port-catches && pnpm --filter backend run check:port-shape && pnpm --filter backend run check:docs-translations`
- `pnpm --filter @endora-commerce/mod-product-feeds run typecheck` and `pnpm -r run typecheck`

### Review checkpoint 3f — product feed refusals

Independent code, security and QA review in parallel, on a model other than the author's.
- **Security**: exactly the six routes carry the guard, second after `requireAdmin`, before any
  params, body or entity read; `HEAD` on the downloads refused; bodies identical across existing,
  unknown and malformed ids (P2); `details` exactly `{ reason, code }`, message and log name no
  category, feed or run; the scope read is never caught; the `degrades-without` edge and the absent /
  off paths; `delivery/test` unguarded and delivering nothing; TM-22.
- **QA**: the "fails today" cases were seen failing before the change; the pins are green before and
  after; the guard-coverage list in T140 matches the module's route table at the reviewed commit.
- `endora-commerce-product-owner` accepts FR-087 (product feeds), US5-19 – US5-28 and the five keys'
  wire spelling, and records them for the maintainer's confirmation (spec D27, *product-owner
  choices*).

*Superseded in part 2026-12-11 (spec D28 – D30)*: the guard-coverage list above still holds for the
refusal, but list, detail, `PATCH`, token revoke, the two previews and the run issues and export now
read the restriction to mask or narrow (Part C). `PF/backend/routes.restricted-refusal.test.ts`'s
"never asks the restriction" case is narrowed by T150.

### Part B — Docs (one tech writer, after checkpoint 3f)

The maintainer's review items, verbatim (file:line as the maintainer cited them; at `6eb79f923d`,
after the master merge grew the note by 846 lines, the `BY_ID_ROUTES` bullet is `0.115.0.md:687-689`
and step 3's sentence `:281-285`; in the pl copy find them by their text):

> - **3. `BY_ID_ROUTES` (`0.115.0.md:488`, step 3 at `:200`).** The note tells overlay authors to add their route to a constant internal to `catalog` (`hidden-product-guard.ts:108`). An overlay cannot edit core, and a by-id product route an overlay mounts in its own plugin scope is not guarded and raises no error. **Decision: reword**, e.g. "a by-id product route outside catalog is not guarded; call `adminProductVisibilityPort` yourself." No new API.
> - **4. Missing under "For module and overlay authors"** (they apply whether the module is on or off):
>   - `errorDetailSchema.issue` (contracts `errors.ts:1793`) and `HttpError.details[].issue` (platform `error-envelope.ts:30`) are now optional.
>   - The url-key holder fields in `product-url-keys.ts:176` are now optional; `catalog/docs/catalog/url-keys-and-redirects.md:132` still documents them as always present.
> - **5. Field-slot projections.** `product.bulk_update.scoped_status` is a new writer of product `status`, so an overlay `fieldSlotHook` that projects `status` is refused at boot until it lists that action in `unprojected` (`platform/src/kernel/forms/seal.ts:1432-1477`). One sentence in the D-300.36 bullet.
> - **6. `SalesChannelMembershipPort`.** On a governed channel, writes are now skipped by default (409 with `onGoverned: 'refuse'`). The port gains `addManyToChannel`, `removeManyFromChannel` and `isGoverned`, which breaks implementers and fakes. Add a bullet linking `architecture/channel-membership-governors.md`.
> - **7.** Now fixed in code (one declaration, aliased). The note should state that `CATALOG_HOOKABLE_ACTIONS.productUpdate`, `productScopedValuesSave` and `productScopedValuesImport` are aliases of the `PRODUCT_HOOKABLE_ACTIONS` refs with the intersection hook data. The changesets `202-catalog-hookable-status-writers.md` and `202-contract-surface-entries.md` describe where those three are declared wrongly and must be corrected.
> - **Nits:**
>   - `listChannelStatuses` is filed under "Additive" but `assertMayStart` under "Breaking"; file them the same way.
>   - Step 3 and the `commandHookOrder` bullet read as unconditional, but apply only when the module is in the deployment.
>   - Bulk restores now audit as `product.bulk_update.restore`. Code now lists it in catalog's Recent Activity (commit `8a3a482b93`); mention it in the notes.
>   - About 37 commit hashes cited in the spec (e.g. `04cf59e0ae` in `tasks.md`) do not resolve on this branch: the build history was squashed into the PR branch. **Decision:** replace them with a single note that the build history was squashed for the PR, and drop the dangling hashes. Keep hashes that do resolve on this branch (`git cat-file -e <sha>^{commit}`).

Every English page edited below has its pl copy brought up to date in the same commit and re-pinned
by name: `pnpm --filter backend run docs:translations:pin <English paths>`, then
`check:docs-translations` (pins under `docs/translation-cache/pl/`).

- [ ] T145 **D27 documentation** (FR-087, FR-088, FR-101; after T144).
  - `packages/modules/product_visibility_rules/docs/product-visibility-rules.md`:
    - surface table, row at `:356` ("Product feeds; product inputs and mentions in CMS, blog, CRM,
      projects, tasks" — **Accepted**): split. Product feed create, duplicate, token rotate, both file
      downloads and the delivery target update → **Refused** (a restricted user; codes in the
      refusals table); edit, generate, delete, token revoke, runs and the other feed actions →
      **Accepted** (they hand no file to the user, OP-27c); the delivery connection test →
      **Accepted** (checks a connection, delivers no product data, OP-27b); **webhooks** →
      **Accepted**, stating that they are unchanged: they carry ids and SKUs only, and the
      configuration overview's `integrations:manage` warning covers them (maintainer, D27); CMS,
      blog, CRM, projects and tasks product inputs keep their row.
    - *Refusals for a restricted administrator* table (`:470`, rows at `:477-478`): five rows
      (action, route(s), code, en sentence), the download row naming both routes; and the sentences
      around it that say "Two actions would let a restricted administrator place a product on an
      order or a quote", "Both answer" and "Listing and revoking API keys are unchanged" (`:472`,
      `:480`, `:491`), which are no longer true of seven actions: the feed refusals are about product
      data leaving through a file, not about an order line (pl copy: "Dwie akcje" at `:491`).
    - the existing D7 paragraph (keys created earlier keep working) gains the feed equivalent:
      existing feeds, tokens, public URLs, scheduled runs and delivery targets keep working, and a
      public URL a restricted user already holds stays readable (accepted, OP-27d); no Admin UI
      control is disabled for these refusals (OP-27e).
  - `packages/modules/product_feeds/docs/product_feeds.md`: a section on restricted product
    visibility: the five refusals as shipped (routes, codes, `details`, en sentences), only with
    `product_visibility_rules` present and on, after the permission and before the feed, run and
    body; the delivery test, edit and generate are not refused; earlier links and delivery targets
    keep working; the download link in the screens shows the refusal as a JSON page.
  - pl: `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/{product-visibility-rules,product_feeds}.md`
    with FR-087's pl sentences verbatim; re-pin both English sources.
  - *Acceptance*: FR-088's D27 list, FR-101's module-page clause; `check:docs-translations` green.
  - *2026-12-11*: written in the same pass as T158 (same pages; the FR-105 – FR-108 additions), after checkpoint 3g.
- [ ] T146 **The 0.115.0 upgrade note, English and Polish** (FR-101, items 3 – 7, nits;
  `docs/docs/upgrading-an-instance/0.115.0.md` and
  `docs/i18n/pl/docusaurus-plugin-content-docs/current/upgrading-an-instance/0.115.0.md`).
  *(2026-12-14: `0.115.0` was released upstream without this PR; read `0.115.0.md` as `0.116.0.md`
  (+ pl), anchors `#after-0-116-0-*`, in this task and in T159. The line numbers are stale; the
  0.116.0 note's step 1 is the step 3 named below.)*
  - **D27**: in *Product visibility rules ships off* — *For operators* and *For API clients and
    integrators*: the five product feed refusals as a behaviour change (routes, codes,
    `details.reason`), only with the module present and on; the delivery test, edit and generate
    unchanged; existing feeds and links keep working. *For module and overlay authors* →
    **Breaking**: `ProductFeedsModuleOptions` gains the required `feedActorRestriction`,
    `resolveAdminUserId` and `log` (before / now, as the `IntegrationsModuleOptions` bullet).
  - **Item 3**: step 3 (`:276-285`, the sentence at `:281-285`) and the bullet at `:687-689` — reword: an overlay cannot add to
    `BY_ID_ROUTES` (internal to `catalog`, `hidden-product-guard.ts:108`); a by-id product route
    an overlay mounts outside the catalog's route scope is not guarded and raises no error, so the
    overlay calls `adminProductVisibilityPort` itself. No new API is named.
  - **Item 4**: two bullets under *For module and overlay authors* stating they apply whether the
    module is on or off: `errorDetailSchema.issue` (`packages/contracts/src/errors.ts:1817`) and
    `HttpError.details[].issue` (`packages/platform/src/http/error-envelope.ts:30`) are optional; the
    url-key holder fields (`packages/contracts/src/product-url-keys.ts:176-177`, `heldByProductId`,
    `heldByProductName`) are optional.
  - **Item 5**: one sentence in the bullet "**`product.scopes.update` is now hookable.**" (the
    D-300.36 rule-check bullet, `:821-830`): `product.bulk_update.scoped_status` is a new writer of
    product `status`, so an overlay `fieldSlotHook` that projects `status` is refused at boot until
    it lists that action in `unprojected` (`packages/platform/src/kernel/forms/seal.ts:1432-1477`).
  - **Item 6**: a **Breaking** bullet: `SalesChannelMembershipPort` gains `addManyToChannel`,
    `removeManyFromChannel` and `isGoverned` (an implementation or fake outside this repository must
    add them); on a channel a governor governs, a membership write is skipped by default, and
    `onGoverned: 'refuse'` answers `409` instead; link `../architecture/channel-membership-governors.md`
    (the pl page links its pl copy). Say that governing happens only while a governor module is
    present and on; the port shape breaks regardless.
  - **Item 7**: the hookable-actions text states that `CATALOG_HOOKABLE_ACTIONS.productUpdate`,
    `.productScopedValuesSave` and `.productScopedValuesImport` are aliases of
    `PRODUCT_HOOKABLE_ACTIONS.update`, `.scopedValuesSave` and `.scopedValuesImport`, declared once,
    with the intersection hook data (`ProductStatusHookData & ProductUpdateHookData` /
    `& ProductScopedValuesHookData`); read the declaration in `packages/contracts/src/catalog-hooks.ts`
    before writing.
  - **Nit, filing — decision**: both under **Breaking**. `listChannelStatuses` is a required method of
    `CatalogProductReadPort` (`packages/contracts/src/catalog.ts:2806`), so an implementation outside
    the repository breaks exactly as with `assertMayStart`: move it into the "New port methods"
    bullet and leave under *Additive* only the `excludedOnlyByRule` behaviour sentence.
  - **Nit, conditional**: step 3 and the `commandHookOrder` bullet (`:679-687`) say they apply when
    `product_visibility_rules` is in the deployment (on or off), not to every deployment.
  - **Nit, Recent Activity**: in the same bullet (`:825-829`), after the bulk restore's audit action:
    catalog's Recent Activity lists `product.bulk_update.restore` beside `product.restore`
    (`8a3a482b93`), so bulk restores appear on the dashboard card as before.
  - Re-pin `docs/docs/upgrading-an-instance/0.115.0.md` after the pl page matches.
  - *Acceptance*: FR-101; every item above has its sentence in both languages; the heading outline
    of the two pages matches (`structure-divergence` clean).
  - *2026-12-11*: written in the same pass as T159 (same pages; the FR-105 – FR-108 additions), after checkpoint 3g.
- [ ] T147 [P] **The pages and changesets the review names outside the note** (items 4 and 7).
  - `packages/modules/catalog/docs/catalog/url-keys-and-redirects.md:132`: the conflict's holder
    fields are present only when the caller may see the holder (optional), not always; pl copy
    `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/catalog/url-keys-and-redirects.md`;
    re-pin.
  - `.changeset/202-catalog-hookable-status-writers.md`: replace "catalog declares each once, with
    both phases" with: `@endora-commerce/contracts` declares the three once, in
    `PRODUCT_HOOKABLE_ACTIONS`, and the three `CATALOG_HOOKABLE_ACTIONS` entries are aliases of those
    refs with the intersection hook data.
  - `.changeset/202-contract-surface-entries.md`: the hookable-action bullet says the same (aliases,
    one declaration, one hook-data type per action id), consistent with
    `.changeset/202-product-hookable-actions-one-declaration.md`.
  - *Acceptance*: the three changesets agree with `packages/contracts/src/catalog-hooks.ts`;
    `check:docs-translations` green.
- [ ] T148 **Squashed build history** (nit 4). The build history was squashed into the PR branch,
  so many hashes the spec cites do not name a commit of this branch.
  - **Test reachability, not existence**: `git cat-file -e <sha>^{commit}` succeeds in a checkout
    that still holds the pre-squash objects (it does for `04cf59e0ae` here), so it cannot tell. Keep a
    hash only if `git merge-base --is-ancestor <sha> HEAD` succeeds (or it is on `origin/master`).
    At `c53e380215` a first pass (9 – 12 character tokens, `HEAD` only) found about 54 distinct cited
    commits that fail it (the maintainer counted about 37); recount under this task's own rule;
    the files citing them: `tasks.md`, `plan.md`, `research.md`, `analysis.md`, `threat-model.md`,
    `quickstart-walk-p10.md`, `quickstart-walk-p11.md`, `acceptance-checkpoint-{2,5,9a-2,9a-3,9b,9c}.md`,
    `acceptance-final.md`, `contracts/ports.md`, `contracts/events-and-errors.md` (all under
    `specs/202-product-visibility-rules/`; `spec.md`, the changesets and the docs cite none).
  - Drop each dangling hash with the words around it that only point at it ("at `…`", "(commit
    `…`)"), keeping the sentence's meaning; where a hash measured a line number ("measured at"),
    say "measured before the squash".
  - One note, in `tasks.md`'s header after **Measured against**: "The build history of this spec
    was squashed for PR #2388 (2026-12-11); commit hashes that no longer name a commit of this
    branch were removed. Hashes that remain resolve on the branch or on `origin/master`."
  - *Acceptance*: rerun the check over `specs/202-product-visibility-rules/` (every 7 – 40 character
    hex token that `git cat-file` resolves must pass `merge-base --is-ancestor` against `HEAD` or
    `origin/master`): zero failures, except `04cf59e0ae` where § *Review round 1* quotes the
    maintainer and names it as the example (left verbatim).
- [x] T149 [P] **Spec record for D27** (consistency; done by the product owner in analyze round 8,
  2026-12-11, `analysis.md`).
  - `threat-model.md` §3, TM-22 row: names T139 – T146 and checkpoint 3f instead of "none yet".
  - `contracts/events-and-errors.md` §2 and `contracts/admin-api.md` §4: the five codes beside the API
    key and impersonation ones, with their six routes, `details` and the body-parse order; the "not yet
    planned" markers point at T139 – T144.
  - *Acceptance*: `speckit.analyze` (product owner) finds no D27 gap between spec, plan, tasks,
    contracts and threat model: round 8. Re-run only if D27's text changes.

**Verification (Part B)**:
- `pnpm --filter backend run check:docs-translations` (after `docs:translations:pin` of every English
  page edited: `packages/modules/product_visibility_rules/docs/product-visibility-rules.md`,
  `packages/modules/product_feeds/docs/product_feeds.md`,
  `packages/modules/catalog/docs/catalog/url-keys-and-redirects.md`,
  `docs/docs/upgrading-an-instance/0.115.0.md`)
- `pnpm changeset:status` and `pnpm --filter backend run check:release-intent -- --since origin/master`
- the T148 reachability loop over `specs/202-product-visibility-rules/`: zero failures (bar the quoted example)
- `endora-commerce-product-owner` accepts FR-088 and FR-101 for D27 and the maintainer's items 3 – 7
  and nits against the diff; the PR answer to the maintainer cites the commit.

### Part C — D28 – D30, FR-033 per write, FR-108 fence (2026-12-11; checkpoint 3g)

**Input**: spec.md *Session 2026-12-11 — owner direction after the security review of the D27 build*
(D28 – D30, FR-105 – FR-108, US5-29 – US5-38, US4-14, the FR-033 record), threat-model.md TM-1, TM-22.
**Design**: plan.md § *Review round 1, addendum 2*. **Measured at** `f741aebe85`. **Owner
position**: the product owner's choices under D29 / D30, global run counts, no UI copy change and
FR-033 "at the moment of the write" are built as written (plan.md, *Owner position*).
**Analyze gate**: `endora-commerce-product-owner` runs `speckit.analyze` on Part C / D and the plan
addendum before T150 starts. *Run 2026-12-11 (`analysis.md`, round 9): the two gaps it found in T151
and T153 are fixed below; its warn items for the architect (R9-W1 – R9-W3) are listed there, each with the
text to add.* **Drift**: before starting, run
`git log --oneline f741aebe85..origin/master -- packages/modules/{product_feeds,catalog,product_visibility_rules} packages/contracts/src/product-feeds.ts packages/contracts/src/catalog.ts packages/contracts/src/product-visibility.ts`
and re-read every line number below if it prints anything.
**Streams** (disjoint files; parallel builders allowed, each in its own checkout):
- **C1** `product_feeds` (+ the contracts comment): T150 – T153. Owns `PF/**`,
  `packages/contracts/src/product-feeds.ts`, `BT/{contract,integration}/product_feeds/**`, and the
  changesets `202-product-feeds-restricted-refusals.md` (extended) and `202-contracts-feed-token-comment.md` (new).
- **C2** `catalog`: T154, T155. Owns `CAT/backend/services/{catalog-bulk-update.service.ts,catalog-admin.service.ts,catalog-bulk-update.service.test.ts}`,
  `BT/integration/catalog/bulk-update-per-write-visibility.test.ts`, changeset `202-bulk-update-per-write-visibility.md` (new).
- **C3** `product_visibility_rules`: T156, T157. Owns `PVR/backend/{workers,services/website-rule.service.ts,entities/website-rule-pass-epoch.entity.ts,index.ts}`,
  `PVR/migrations/**`, the generated migration registry, `BT/integration/product_visibility_rules/**`,
  `BT/integration/search/index-sync-queue.test.ts`, `BT/perf/product_visibility_rules/admin-list-visibility.bench.ts`,
  changeset `202-website-rule-pass-fence.md` (new).
**Builders do not edit `tasks.md`.** The three streams share this file, so no builder ticks a task, adds
a note or changes a line number in it: each reports what it built, ran and saw failing in its build
note, and the coordinator ticks the tasks after the streams are merged (T160 was ticked by the
product owner in `analysis.md` round 9). Read-only crossings, none of which a stream may change:
C1's database tests import `settleFlags` from `BT/integration/product_visibility_rules/fixtures.ts`
and C2's pin list runs `BT/integration/product_visibility_rules/admission-bulk-undo.test.ts`, both
C3's directory; C3 changes `website-rule-fixtures.ts` only, never `fixtures.ts`.
**Failing first**: each test task names the cases that fail today; **regression pin** cases pass
today and must stay green. **The DB suites do not run on a pull request** (D-198): run each task's
`BT/contract` and `BT/integration` files with `TEST_DATABASE_URL` on `pnpm run dev:infra:test`, or
through `.github/workflows/backend-suite.yml` (`workflow_dispatch`) on the branch, and say in the
build note which ran.

Abbreviations as Part A (`PF/`); `CAT/` = `packages/modules/catalog/src/`, `PVR/` =
`packages/modules/product_visibility_rules/src/`, `BT/` = `backend/test/`.

#### Stream C1 — product feeds (FR-105 – FR-107)

- [ ] T150 [P] [C1] **FR-105 masked link, failing tests first** (D28, US5-29 – US5-32, TM-22).
  - `PF/backend/services/feed-dto.test.ts` (new), unit:
    - **fails today**: `toFeedDto(row, feeds, 'masked')` on a live, recoverable token answers
      `url === publicUrlFor(feed, prefix + '…')`, `urlIsLive: false`, `prefix` / `rotatedAt` /
      `revokedAt` as stored, and `revealTokenFor` is **never called** (spy);
    - `'live'` answers today's working link (`urlIsLive: true`); a revoked token answers
      `url: null`, `urlIsLive: false` for both; a token with no prefix the same (regression pins);
    - type-level: `toFeedDto(row, feeds)` without the third argument does not compile
      (`@ts-expect-error`, held by the package `typecheck`).
  - `PF/backend/product-visibility-refusal.test.ts` (changed): `createProductFeedViewer` — restricted
    ⇒ `linkViewFor` answers `'masked'`, unrestricted ⇒ `'live'`; asked once per call with the
    resolved administrator, never cached between calls; a reader that rejects ⇒ the same error, not
    caught. The existing T139 cases stay green unchanged (the refusal's dependency is
    `Pick<…, 'isRestricted'>`).
  - `PF/backend/routes.restricted-refusal.test.ts` (changed): the "never asks the restriction" case
    is split: list, detail, `PATCH` and token revoke ask it **once, first in the handler, before any
    dependency** (and never refuse); the other eight routes of `UNGUARDED` still never ask it.
  - `BT/integration/product_feeds/product-visibility-feed-link.test.ts` (new; setup as
    `BT/integration/product_feeds/product-visibility-refusals.test.ts`: `setupBackendServer`,
    `roleWith`, `withModuleOff`), a domestic role and a fail-closed role holding `product_feeds:read`
    and `:write`, a feed created by the platform administrator (its `issuedToken.token` kept as the
    plaintext to search for):
    - **US5-29 (fails today)**: list and detail answer the masked `url` and `urlIsLive: false` for
      both roles; the plaintext token appears nowhere in either raw body;
    - **US5-30 (fails today)**: `PATCH` answers the masked form; token revoke answers `url: null`,
      `urlIsLive: false` (pin) and the link stops serving (pin);
    - **US5-31, pins**: the platform administrator, a self-lifting role, a role mapped to
      unrestricted and an unmapped role that is not fail-closed get the working link with
      `urlIsLive: true` on list, detail and `PATCH`; `withModuleOff('product_visibility_rules',
      'deactivated' | 'platform-unavailable')` gives the restricted roles the working link;
    - **US5-32, pin**: after the restricted reads, `GET /api/v1/public/product-feeds/:token` still
      serves the file; `token_hash`, `token_prefix`, `token_revoked_at` unchanged;
    - **FR-060 (fails today)**: map the role between two detail reads ⇒ live, then masked.
  - *Acceptance*: FR-105, US5-29 – US5-32, TM-22 (no plaintext, no catch).
- [ ] T151 [P] [C1] **FR-106 narrowed previews, failing tests first** (D29, US5-33 – US5-35).
  - `PF/backend/services/product-selection.preview-visibility.test.ts` (new), unit over fake ports:
    - **fails today**: with a narrower hiding some channel members, `countProductIds(scope, narrower)`
      counts only visible ones on both the SQL path (`countSellable` receives only visible ids) and
      the walk path (a stock or price criterion); `sampleProducts` holds only visible products; a
      narrower hiding every member ⇒ `0` and `[]`;
    - the narrower is asked once per membership page (≤ 1 000 ids), never per product;
    - `null` ⇒ the ports receive exactly today's arguments; `iterateProductIds(scope)` (the run's
      entry) never asks a narrower, and a narrowing `countProductIds` / `sampleProducts` does **not**
      go through it (regression pin: a spy on the public method sees no call from either preview
      path; the walk-path and sample cases above fail if the preview walks unnarrowed ids).
  - `PF/backend/services/template-preview.visibility.test.ts` (new), unit:
    - **fails today**: a hidden product ⇒ the same `HttpError` (status, code, message) as
      `findById` answering `null`, and `hydrateItems` is never called; a named hidden variant of a
      visible product ⇒ exactly the unknown-variant error; no variant named ⇒ the first **visible**
      item is rendered; a product whose every variant is hidden ⇒ the unknown-product error, with or
      without a variant named;
    - **fails today (spelling)**: a **visible** product named in upper case (`request.productId` is
      the catalog record's `product.id` upper-cased) and a visible variant named in upper case are
      **rendered**, not refused: the fake narrower answers database-spelled (lower-case) ids, as the
      real `filterVisible` does (`admin-visibility-scope.ts:168-192` returns the ids it read, not the
      caller's spelling), so a compare against the request's spelling would answer a visible product
      as unknown; the same upper-case request for a **hidden** product still answers exactly the
      unknown-product error;
    - `null` ⇒ today's behaviour (pin).
  - `BT/integration/product_feeds/product-visibility-previews.test.ts` (new; products priced so the
    domestic role sees some and not others, flags settled with `settleFlags` from
    `BT/integration/product_visibility_rules/fixtures.ts`), domestic and fail-closed roles holding
    `product_feeds:read` and `catalog:read`:
    - **US5-33 (fails today)**: template preview on a hidden product: the raw body without its
      `requestId` equals the body for a random unknown UUID, status `404`; a hidden variant of a
      visible product equals the body for an unknown variant id on that product; no variant named
      on a product with a hidden first variant renders a visible one;
    - **US5-34 (fails today)**: selection preview whose rule matches visible and hidden products ⇒
      `matchedCount` and the sample hold only visible ones; only hidden ⇒ `matchedCount: 0`,
      `sample: []`;
    - **US5-35, pins**: unrestricted kinds and the module off ⇒ today's answers;
    - pin: a feed run on the same channel still emits the hidden products (runs are not narrowed).
  - *Acceptance*: FR-106, US5-33 – US5-35, FR-005 (variants), TM-22.
- [ ] T152 [P] [C1] **FR-107 narrowed run issues, failing tests first** (D30, US5-36 – US5-38).
  - `PF/backend/services/run-issue-visibility.test.ts` (new), unit over a fake narrower and catalog:
    keeps a row naming no product or variant; keeps a visible product's row and a visible variant's
    row; leaves out a hidden product's row, a hidden variant's row of a visible product, a row whose
    product is soft-deleted (absent from `findByIds(…, { liveOnly: true })`), a row whose variant no
    longer exists or belongs to another product, and a row naming a variant but no product; one
    `findByIds`, one `listVariantsByProductIds` and one `visible` call per batch.
  - `PF/backend/run-issue-csv.test.ts` (changed): `streamIssueCsv(em, runId, null)` yields today's
    bytes (pin); with a narrow function, only kept rows, header unchanged.
  - `BT/integration/product_feeds/product-visibility-run-issues.test.ts` (new; a run and its
    `feed_run_issues` rows inserted directly: visible product, hidden product, hidden variant of a
    visible product, soft-deleted product, feed-level row; severities and reasons mixed), domestic
    and fail-closed roles:
    - **US5-36 (fails today)**: the list holds exactly the visible and feed-level rows, with and
      without `severity` / `reason` filters; with `limit=1` and the first-ordered row hidden, the
      answer is the first **visible** row (the limit applies after narrowing); each kept row equals
      the platform administrator's row byte for byte;
    - **US5-37 (fails today)**: the CSV holds exactly the list's rows (all filters off), header
      unchanged, `Content-Disposition` as today;
    - **US5-38, pins**: run detail, runs list and feed detail answer `consideredCount`,
      `emittedCount`, `skippedCount`, `warningCount`, `issueOverflow` and `publishedItemCount` as
      recorded for every user; unrestricted kinds and the module off get every row.
  - *Acceptance*: FR-107, US5-36 – US5-38, FR-023 (fail-closed), TM-22.
- [ ] T153 [C1] **Implement T150 – T152** (`product_feeds`, the contracts comment, release intent).
  - `PF/backend/product-visibility-refusal.ts`: `ProductFeedActorRestriction` (`:64`) gains
    `narrowerFor(adminUserId): Promise<ProductFeedVisibilityNarrower | null>`;
    `ProductFeedVisibilityNarrower = { visible(ids: { productIds?: readonly string[]; variantIds?: readonly string[] }): Promise<{ productIds: ReadonlySet<string>; variantIds: ReadonlySet<string> }> }`;
    `createProductFeedRefusal` (`:89`) takes `Pick<ProductFeedActorRestriction, 'isRestricted'>`;
    new `createProductFeedViewer({ restriction, resolveAdminUserId })` with `linkViewFor(request)`
    and `narrowerFor(request)`; doc comment cites FR-105 – FR-107 and "not caught".
  - `PF/backend/index.ts` (`:218`): `feedActorRestriction.narrowerFor` over the shell at `:165`
    (`scopeFor`, then `narrowsAdminProducts(scope) ? { visible: (ids) => productVisibility.filterVisible(scope, ids) } : null`).
  - `PF/backend/services/feed-dto.ts`: `FeedLinkView`; `toFeedDto(row, feeds, link)` (`:42`),
    `tokenView(feed, feeds, link)` (`:81`) per plan.md.
  - `PF/backend/routes.admin.ts`: deps (`:70`) gain `viewer` and `catalogProducts`; list (`:224`),
    create (`:235`), detail (`:261`), `PATCH` (`:279`), duplicate (`:289`), revoke (`:357`) read
    `await deps.viewer.linkViewFor(request)` first in the handler; selection preview (`:168`) passes
    `await deps.viewer.narrowerFor(request)`; issues (`:412`) and export (`:432`) narrow as plan.md
    (export resolves the narrower before setting headers); `streamIssueCsv` (`:563`) takes the third
    argument.
  - `PF/backend/services/run-issue-visibility.ts` (new): `keepVisibleIssues` per plan.md.
  - `PF/backend/services/product-selection.service.ts`: `channelProductIds(id, narrower)` (`:151`),
    `countProductIds(scope, narrower)` (`:224`), `sampleProducts(scope, limit, narrower)` (`:253`).
    `countProductIds`' walk path (`:237`) and `sampleProducts` (`:259`) both read through
    `iterateProductIds(scope)` today, so the narrower must reach the walk: move the body of
    `iterateProductIds` (`:184`) into a **private** iterator `#iterate(scope, narrower)` that takes
    the narrower as a required argument (`null` = narrows nothing) and passes it to
    `channelProductIds`; `countProductIds`' walk path and `sampleProducts` call `#iterate` with their
    narrower; the public `iterateProductIds(scope)` keeps its signature, delegates to
    `#iterate(scope, null)` and stays the run's only entry (`feed-generation.service.ts:704`), so a
    run is never narrowed (FR-087). No other caller of `iterateProductIds` exists
    (`grep -rn iterateProductIds packages backend`: the run, the service and one test stub).
  - `PF/backend/routes.templates.ts`: deps (`:55`) gain `viewer`; the preview route (`:250`) passes
    `await deps.viewer.narrowerFor(request)` to `preview`.
  - `PF/backend/services/template-preview.service.ts`: `preview(request, narrower)`,
    `loadSampleItem` (`:290`) per plan.md, reusing its existing throws verbatim. **Compare the
    catalog record's `product.id`** (what `findById` answered, `:300`) against the narrower's answer,
    and each hydrated item's own `variantId` for the variants, never `request.productId` or
    `request.variantId`: `filterVisible` answers the database's spelling of an id, so a visible
    product named in upper case would otherwise read as hidden (a false `404`) while the same product
    in lower case renders.
  - `PF/backend/plugin.ts`: the viewer built once beside the refusal (`:1082`), passed to the admin
    and template route registrations (`:1090-1120`), with `catalogProducts`.
  - `packages/contracts/src/product-feeds.ts:904-919`: the `url` / `urlIsLive` doc comment (plan.md).
  - Release intent: extend `.changeset/202-product-feeds-restricted-refusals.md` (masked link,
    narrowed previews and issues, only with the module on and for restricted users; run counts
    unchanged; the **Breaking** options line now names `feedActorRestriction.narrowerFor`); new
    empty changeset `.changeset/202-contracts-feed-token-comment.md` for the comment.
  - *Acceptance*: T150 – T152 pass; T139 – T141 stay green; the module's package suite green;
    `check:port-catches`, `check:port-dependencies`, `check:release-intent -- --since origin/master`
    green; the OpenAPI baseline contract test unchanged.

**Verification (C1)**:
- `pnpm --filter @endora-commerce/mod-product-feeds exec vitest run src/backend/services/feed-dto.test.ts src/backend/product-visibility-refusal.test.ts src/backend/routes.restricted-refusal.test.ts src/backend/services/product-selection.preview-visibility.test.ts src/backend/services/template-preview.visibility.test.ts src/backend/services/run-issue-visibility.test.ts src/backend/run-issue-csv.test.ts`
- DB, new: `pnpm --filter backend exec vitest run test/integration/product_feeds/product-visibility-feed-link.test.ts test/integration/product_feeds/product-visibility-previews.test.ts test/integration/product_feeds/product-visibility-run-issues.test.ts`
- DB, pins: `pnpm --filter backend exec vitest run test/contract/product_feeds/restricted-refusals.contract.test.ts test/contract/product_feeds/feeds-crud.test.ts test/contract/product_feeds/runs.test.ts test/integration/product_feeds/product-visibility-refusals.test.ts test/integration/product_feeds/generation.test.ts test/integration/product_feeds/module-owned-surface-off-state.test.ts`
- OpenAPI baseline contract test; `pnpm --filter backend run check:port-catches && pnpm --filter backend run check:port-dependencies`
- `pnpm --filter @endora-commerce/mod-product-feeds run typecheck`, `pnpm --filter @endora-commerce/contracts run typecheck`

#### Stream C2 — catalog (FR-033)

- [ ] T154 [P] [C2] **FR-033 per-write check, failing tests first** (TM-1, TM-3 (2)).
  - `CAT/backend/services/catalog-bulk-update.service.test.ts` (changed; its `catalogAdmin` fakes
    gain `isProductHidden`), unit:
    - **fails today**: with the chunk pre-check answering "none hidden" and the per-write check
      answering "hidden" for P1, each write kind — item fields (`status`, `visibility`, an attribute
      value), archive, restore, `scopedStatus`, `salesChannels` — reports P1 `skipped`,
      `product_not_found`, P2 `succeeded`; the gate the service passes (`beforeWrite`) is the one
      that throws, before `beforeReactivation` / the governed check;
    - pin: a product the chunk pre-check hides is skipped with no write call at all.
  - `BT/integration/catalog/bulk-update-per-write-visibility.test.ts` (new; patterned on
    `BT/integration/catalog/bulk-operations-visibility.test.ts`), a real `CatalogBulkUpdateService`
    over the test database with a `catalogAdmin` whose `hiddenProductIds` (the chunk read) is
    stubbed to "none hidden" while `isProductHidden` reads the real flags — a product hidden after
    its chunk's read:
    - **fails today**: for the inline and the queued path (`bulk-operation.service.ts:490`), each
      write kind leaves the hidden product's row, scope cells and memberships unchanged, writes no
      `audit_log_entries` row and emits no `product.updated.v1` for it, and reports it as
      `product_not_found`; the visible product is written;
    - **cost (fails today)**: a statement counter on the connection shows exactly one visibility
      statement per product write for a restricted scope beyond the chunk's one, and **none** for
      the system scope and for an unrestricted administrator (SC-003);
    - pins: `withModuleOff('product_visibility_rules', 'deactivated')` ⇒ today's writes and no extra
      statement.
  - *Acceptance*: FR-033 (per product at the write), TM-1, SC-003.
- [ ] T155 [C2] **Implement T154** (`catalog`).
  - `CAT/backend/services/catalog-admin.service.ts`: `ProductUpdateGate` (`:303`) gains
    `beforeWrite?: (em) => Promise<void>` (doc: asked on the write's own em, before anything of the
    row changes, on every write the bulk edit makes); `#applyProductUpdate` (`:849`) asks it right
    after the product read (`:867-870`); `archiveProduct(id, caller?, gate?)` (`:1725`),
    `restoreProductForBulkEdit` (`:1747`), `#setArchived` (`:1754`) and `#archiveCommand` (`:1790`)
    carry `beforeWrite` and ask it right after the locked read (`:1807`), before the no-op check;
    `isProductHidden(scope, productId, em?)` (`:2151`) runs on the given em.
  - `CAT/backend/services/catalog-bulk-update.service.ts`: a `#refuseHidden(scope, productId)` gate
    (`throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.')`) passed as
    `beforeWrite` to the item Command (`:498-511`), the archive and the restore (`:383-389`), first in
    the scope Command's `beforeWrite` (`:588`), and checked immediately before `applySalesChannels`
    (`:521`); `preCheckChunk` (`:300`) unchanged; the `PRE_CHECK_CHUNK` comment (`:122-127`) and the
    `applyToOneProduct` comment (`:368-369`) say the chunk read is the fast path and the per-write
    check is FR-033's. `bulkUpdate` needs the scope in `applyToOneProduct`: pass it through.
  - `.changeset/202-bulk-update-per-write-visibility.md` (new; `@endora-commerce/mod-catalog`:
    patch): a bulk edit re-checks each product's visibility inside its write; no change for an
    unrestricted scope or with the module off.
  - *Acceptance*: T154 passes; `BT/integration/catalog/{bulk-operations-visibility,bulk-update-governed-channel,bulk-operation-consumer}.test.ts`
    and `CAT/backend/services/{catalog-admin-bulk-reactivation,bulk-operation-requester}.test.ts` stay green.

**Verification (C2)**:
- `pnpm --filter @endora-commerce/mod-catalog exec vitest run src/backend/services/catalog-bulk-update.service.test.ts src/backend/services/catalog-admin-bulk-reactivation.test.ts src/backend/services/bulk-operation-requester.test.ts`
- DB, new: `pnpm --filter backend exec vitest run test/integration/catalog/bulk-update-per-write-visibility.test.ts`
- DB, pins: `pnpm --filter backend exec vitest run test/integration/catalog/bulk-operations-visibility.test.ts test/integration/catalog/bulk-update-governed-channel.test.ts test/integration/catalog/bulk-operation-consumer.test.ts test/integration/catalog/visibility-off-state.test.ts test/integration/product_visibility_rules/admission-bulk-undo.test.ts`
- `pnpm --filter @endora-commerce/mod-catalog run typecheck`; `check:release-intent -- --since origin/master`

#### Stream C3 — product visibility rules (FR-108)

- [ ] T156 [P] [C3] **FR-108 pass fence, failing tests first** (US4-14, US4-15).
  - `PVR/backend/workers/website-rule-worker.test.ts` (changed), unit:
    - **fails today**: `exclusive` hands `work` a fence; a `WebsiteRulePassFencedError` from an
      `evaluate` ⇒ `'skipped'`, from an `apply` or a `reconcile` ⇒ `'deferred'` (`DelayedError`, no
      attempt spent), each with one `warn` line naming the job, the pass's epoch and the epoch found;
      any other error still propagates unchanged (pin).
  - `BT/integration/product_visibility_rules/website-rule-pass-fence.test.ts` (new; harness as the
    lock cases in `website-rule-timing.test.ts`):
    - **holder outlives the idle timeout (fails today)**: a test `emFactory` whose fork's `begin`
      also runs `set local idle_in_transaction_session_timeout = '300ms'` (standing for a server or
      role default; transaction-local, so nothing leaks to the pool; **never** `ALTER DATABASE` or
      `ALTER ROLE`, the test server is shared); a pass that idles 1 s: a second lock at 700 ms is
      refused, the first answers `{ ran: true }` and logs no "could not end" warning; inside the
      holder `current_setting('idle_in_transaction_session_timeout')` reads `0`;
    - **a lost holder (fails today; US4-15)**: pass A holds the lock; its holder backend is ended with
      `pg_terminate_backend` (found in `pg_locks` by the advisory key); pass B runs, bumps the epoch
      and writes; A then reaches a membership batch ⇒ `WebsiteRulePassFencedError`, nothing of A's
      batch is written, the channel's membership is B's result, and for an `evaluate` A's marks are
      still in `website_rule_stale_products`;
    - **the bump waits (fails today)**: a transaction holding `for share` on the epoch row (an
      in-flight batch) blocks a second pass's bump until it commits;
    - **US4-14**: a pass longer than the session's idle-transaction timeout and a second worker's
      pass: the second does not write until the first ended, and the membership ends as the newer
      evaluation computes it;
    - pins: the three existing lock cases of `website-rule-timing.test.ts` stay green.
  - *Acceptance*: FR-108 (no concurrent writes, no lost work, older never after newer; the dropped
    connection now covered), US4-14, US4-15.
- [ ] T157 [C3] **Implement T156** (`product_visibility_rules`).
  - Migration: `pnpm --filter backend run migration:new` in `product_visibility_rules` —
    `website_rule_pass_epochs` (`id smallint primary key check ("id" = 1)`, `epoch bigint not null`),
    seeded `(1, 0)`; entity `PVR/backend/entities/website-rule-pass-epoch.entity.ts` beside
    `website-rule-stale-product.entity.ts`; regenerate and commit the registries
    (`composer:generate`, `manifests:generate`, `pnpm install --lockfile-only` as AGENTS.md says)
    per `specs/conventions/module-migrations.md`.
  - `PVR/backend/workers/website-rule-worker.ts`: `WebsiteRulePassFence` and
    `WebsiteRulePassFencedError`; `createWebsiteRulePassLock` (`:104`): the holder's first statement
    sets `idle_in_transaction_session_timeout` and `transaction_timeout` (where it exists) to `0` and
    `application_name` transaction-locally (plan.md, Decision 1); after the try-lock, the epoch bump
    on another connection; `exclusive(work: (fence) => …)`; `runWebsiteRuleJob` (`:218`) passes the
    fence and maps `WebsiteRulePassFencedError` (plan.md, Decision 2); the file's header comment says
    so.
  - `PVR/backend/services/website-rule.service.ts`: `applyPreview(previewId, fence)` (`:417`),
    `evaluateMarked(fence)` (`:585`), `reconcileAll(fence)` (`:617`, which hands it to
    `applyPreview`), `#reconcile(…, fence)` (`:752`); `fence.assertCurrent(tx)` first in each
    membership batch transaction (before `#governedBy`).
  - `PVR/backend/index.ts` (`:255`): unchanged wiring of the lock; the `WebsiteRuleWork` the worker
    gets takes the fence.
  - Test adapters: `BT/integration/product_visibility_rules/website-rule-fixtures.ts` `websiteRules(h)`
    wraps the service so its callers pass no fence (a test-only fence that always passes);
    `BT/integration/product_visibility_rules/off-state.website-rule.test.ts`,
    `BT/integration/search/index-sync-queue.test.ts`,
    `BT/perf/product_visibility_rules/admin-list-visibility.bench.ts` and
    `PVR/backend/workers/website-rule-worker.sc005.test.ts` updated where they call the service or
    the lock directly.
  - `.changeset/202-website-rule-pass-fence.md` (new; `@endora-commerce/mod-product-visibility-rules`:
    patch): one migration; passes keep their exclusivity past idle-transaction timeouts and a lost
    lock connection; the operator sentence of plan.md.
  - *Acceptance*: T156 passes; every `BT/integration/product_visibility_rules/website-rule*.test.ts`,
    `admission*.test.ts`, `off-state.website-rule.test.ts` stays green; `module-removal` and the
    migration-registry checks green.

**Verification (C3)**:
- `pnpm --filter @endora-commerce/mod-product-visibility-rules exec vitest run src/backend/workers/website-rule-worker.test.ts src/backend/workers/website-rule-worker.sc005.test.ts`
- DB, new: `pnpm --filter backend exec vitest run test/integration/product_visibility_rules/website-rule-pass-fence.test.ts`
- DB, changed or pins: `pnpm --filter backend exec vitest run test/integration/product_visibility_rules/website-rule-timing.test.ts test/integration/product_visibility_rules/website-rule.test.ts test/integration/product_visibility_rules/website-rule-audit.test.ts test/integration/product_visibility_rules/admission.test.ts test/integration/product_visibility_rules/admission-bulk-undo.test.ts test/integration/product_visibility_rules/channel-deleted-cleanup.test.ts test/integration/product_visibility_rules/pending-admission-values.test.ts test/integration/product_visibility_rules/off-state.website-rule.test.ts test/integration/search/index-sync-queue.test.ts`
- `test/unit/kernel/module-removal.test.ts`; `pnpm --filter backend run check:naming`; migrations registry regenerated with no diff left
- `pnpm --filter @endora-commerce/mod-product-visibility-rules run typecheck`; `check:release-intent -- --since origin/master`

### Review checkpoint 3g — masked link, narrowed previews and issues, per-write check, pass fence

Independent code, security and QA review in parallel, on a model other than the author's (per
stream if the streams were built in parallel).
- **Security**: no admin answer carries a plaintext token or a working link to a restricted user
  (list, detail, `PATCH`, revoke; `revealTokenFor` not reached); every restriction read is uncaught
  and read first; a hidden product, a hidden variant and an unknown id answer byte-identically on
  the template preview; the selection preview's count and sample and the issues list and CSV hold
  nothing hidden or gone; runs are never narrowed; the bulk check sits inside each write's
  transaction before any change; the fence closes the interleaving of plan.md (FR-108); TM-1, TM-22.
- **QA**: the "fails today" cases were seen failing; pins green before and after; the DB files of
  T150 – T152, T154 and T156 were run (say where: local `dev:infra:test` or `backend-suite.yml`).
- `endora-commerce-product-owner` accepts FR-105 – FR-108, FR-033, US5-29 – US5-38 and US4-14.

### Part D — docs and the spec record (after checkpoint 3g)

- [ ] T158 **Module pages for FR-105 – FR-108** (FR-088, FR-101; the tech writer, in the same pass as
  T145).
  - `packages/modules/product_feeds/docs/product_feeds.md`, in T145's restricted-visibility section:
    a restricted user sees the masked link (no copy button; the screen's copy for early links, which
    tells them to replace it, is inaccurate for them and *Replace* is refused: accepted for this
    round); the two previews show only products they may see (a hidden product previews as "not
    found"); a run's issues and CSV hold only their visible products' rows and feed-level rows,
    while the run's counts and the feed's published item count stay whole-selection numbers
    (accepted: they tell how many products the user cannot see, not which).
  - `packages/modules/product_visibility_rules/docs/product-visibility-rules.md`: the surface table's
    product feed rows gain *Narrowed* for the previews and run issues and *Masked* for the link
    (beside T145's split); the bulk edit row says the visibility is checked at each product's write;
    an **Operations** paragraph with plan.md's FR-108 operator note (the holder in `pg_stat_activity`,
    the two server settings it switches off for itself, the pooler / monitoring exemption, the
    `warn` line of a fenced pass).
  - pl: `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/{product_feeds,product-visibility-rules}.md`;
    re-pin both English sources.
  - *Acceptance*: FR-088 (D28 – D30 rows, the accepted oracle and residual), FR-108 ("the
    documentation for operators MUST name any database setting the guarantee depends on"),
    `check:docs-translations` green.
- [ ] T159 **The 0.115.0 upgrade note, FR-105 – FR-108** (FR-101; same pass as T146), English and
  Polish (`docs/docs/upgrading-an-instance/0.115.0.md` and its pl copy):
  - *For operators*: restricted users see feed links masked and previews / run issues narrowed; the
    website-rule pass holder and the pooler note (FR-108); one migration in
    `product_visibility_rules`.
  - *For API clients and integrators*: `token.url` / `urlIsLive` may be the masked form for a
    restricted user; previews and issues narrowed; no shape change.
  - *For module and overlay authors* → **Breaking** (the bullet T146 writes):
    `ProductFeedActorRestriction` also requires `narrowerFor`.
  - Re-pin; *Acceptance*: as T146.
- [x] T160 [P] **Spec record for D28 – D30, FR-033 and FR-108** (product owner, at analyze; the
  architect's edits stop at plan.md, tasks.md and the maps).
  - `contracts/admin-api.md:185`: replace the *not yet planned* note with the shipped behaviour and
    T150 – T153.
  - `data-model.md`: the `website_rule_pass_epochs` table (plan.md, Decision 2).
  - `spec.md`: the header's "Plan, tasks, the threat model's task map and analyze have not taken
    these up yet" and FR-108's closing sentence ("A pass whose holder loses its database connection
    mid-pass is not covered … open for the architect"): the fence covers it (plan.md § *Review round
    1, addendum 2*).
  - `threat-model.md` TM-22 text: the D28 – D30 *Required* items point at T150 – T153.
  - *Done 2026-12-11* (product owner, `analysis.md` round 9): `contracts/admin-api.md` §4, `data-model.md`
    §3 and §4, the spec header, FR-108 (and new US4-15 for the lost holder), `threat-model.md` TM-22.
  - *Acceptance*: `speckit.analyze` finds no D28 – D30, FR-033 or FR-108 gap between spec, plan,
    tasks, contracts, data model and threat model.

**Verification (Part D)**:
- `pnpm --filter backend run check:docs-translations` (after `docs:translations:pin` of
  `packages/modules/product_feeds/docs/product_feeds.md`,
  `packages/modules/product_visibility_rules/docs/product-visibility-rules.md`,
  `docs/docs/upgrading-an-instance/0.115.0.md`)
- `pnpm changeset:status`; `endora-commerce-product-owner` accepts FR-088 and FR-101 for D28 – D30
  and FR-108's operator note against the diff.

## Review round 1, addendum 3 (2026-12-14) — checkpoint 3g follow-ups

**Input**: spec.md *Session 2026-12-14* (D31, FR-109, US5-38 – US5-41); plan.md § *Review round 1,
addendum 3*; the code, security and QA reviews of the D28 – D30 build on `wip/202-docs`. One builder,
in order: spec → red tests → code → docs.

- [x] T161 **Spec record for D31** (spec.md header, *Session 2026-12-14*, the superseded D30 reading,
  US5-38 – US5-41, FR-088, FR-101, FR-107, FR-109; plan.md addendum 3 and the residual sentence for the
  bulk item Command's unlocked `beforeWrite` read).
- [x] T162 [red first] **Withheld counts — unit** (FR-109): `PF/backend/services/feed-dto.test.ts`
  (`toFeedDto`, `toRunSummary`, `toRunDto` with `'withheld'`: every count `null`, `countsWithheld:
  true`, `failureDetail` withheld only for `skip_threshold_exceeded`; `'shown'` key-for-key today's);
  `PF/backend/product-visibility-refusal.test.ts` (`countsViewFor`, `feedViewFor`: one read, rejects
  uncaught); `PF/backend/routes.restricted-refusal.test.ts` (each of the six routes answers withheld
  counts for a restricted viewer and today's for an unrestricted one; a rejecting viewer is a `5xx`).
- [x] T163 **Withheld counts — code** (FR-109): contracts (nullable counts, `countsWithheld`),
  `feed-dto.ts`, `product-visibility-refusal.ts`, `routes.admin.ts`.
- [x] T164 [red first] **Withheld counts — DB** (FR-109, SC-003, FR-073, TM-22):
  `backend/test/integration/product_feeds/product-visibility-run-counts.test.ts` — restricted
  (mapped and fail-closed) gets `null` and `countsWithheld: true` on the feed list, detail, edit,
  token revoke, runs list and run detail; unrestricted and module off get the counts and no
  `countsWithheld`; a degraded visibility read answers `5xx`.
- [x] T165 [red first] **Withheld counts — Admin UI** (FR-109): `admin/test/modules/product_feeds/withheld-counts.test.tsx`
  ("—" with the explanation, never `0`; the overflow banner not shown); `CountCell`, `api.ts`, the
  three pages; `i18n/{en,pl}.json`.
- [x] T166 [red first] **Issue CSV — a mid-stream failure aborts the transfer** (QA W1, code NIT 1):
  `PF/backend/run-issue-csv.test.ts` (a narrower rejecting on page 2 ⇒ the stream errors, no hidden
  row emitted; the route destroys the response and logs the error); `routes.admin.ts` fix and comment.
- [x] T167 [red first] **Walk and export bounds** (QA): `run-issue-visibility.test.ts` and
  `run-issue-csv.test.ts` — exactly 500 rows, 501 rows, an all-hidden page, the limit applied after
  narrowing; `RUN_ISSUE_WALK_MAX_ROWS` bounds the narrowed walk.
- [x] T168 [red first] **Template preview byte-identity** (QA W2 b): an unrestricted preview compares
  the variant id exactly, as before; the lower-cased compare stays on the narrowed path.
- [x] T169 **FR-108 fence — DB cases per job** (QA): `website-rule-pass-fence.test.ts` — apply,
  evaluate and reconcile whose epoch a newer pass bumped write nothing, keep their work, and log one
  `warn` naming the job and both epochs.
- [x] T170 **Docs and release intent** (FR-088, FR-101): `product_feeds.md`,
  `product-visibility-rules.md`, the 0.116.0 note (en + pl, re-pinned); changesets (contracts and
  `product_feeds` minor for the nullable counts; `202-website-rule-pass-fence.md` → `minor`; the
  "same answers as before" and upper-case `variantId` sentences of
  `202-product-feeds-restricted-refusals.md` corrected).

## Review round 1, addendum 4 (2026-12-14) — generate and selection edits refused (D32)

**Input**: spec.md *Session 2026-12-14 (continued)* (D32, FR-110, US5-40, US5-42 – US5-47); plan.md
§ *Review round 1, addendum 4*. One builder, in order: spec → red tests → code → docs.

- [x] T171 **Spec record for D32** (spec.md header, *Session 2026-12-14 (continued)*, OP-27c, D31's
  open point, FR-087, FR-088, FR-101, FR-110, US5-40, US5-42 – US5-47; plan.md addendum 4;
  threat-model.md TM-22; `contracts/admin-api.md` §4, `contracts/events-and-errors.md`).
- [x] T172 [red first] **Refusals — unit** (FR-110): `PF/backend/product-visibility-refusal.test.ts`
  (seven codes and sentences; `PRODUCT_FEED_SELECTION_FIELDS` pinned against the update schema's
  keys; `changedSelectionFields` per field, normalisation, unparsable values; the selection
  pre-handler: unrestricted reads nothing more, no selection key reads no feed, a missing feed
  passes, a change refuses with `{ reason, code }` and one `warn`, failures not caught);
  `PF/backend/routes.restricted-refusal.test.ts` (generate refused after the write permission and
  before any dependency; `PATCH` asks the refusal second and the viewer after it).
- [x] T173 [red first] **Refusals — contract** (FR-110): extend
  `backend/test/contract/product_feeds/restricted-refusals.contract.test.ts` with generate and a
  selection-changing `PATCH` (the envelope, the code, the sentence) and a rename that passes.
- [x] T174 [red first] **Refusals — DB** (FR-110, SC-003, FR-073): extend
  `backend/test/integration/product_feeds/product-visibility-refusals.test.ts` — mapped and fail-closed
  are refused generate (no run row) and each of the eight selection fields (nothing written, the
  allowed fields of the same body included); a re-sent stored value and a rename pass; a missing
  feed answers `404`; unrestricted and module off are today's; en and pl sentences.
- [x] T175 [red first] **Refusals — Admin UI** (FR-110): `admin/test/modules/product_feeds/`
  — the refusal's sentence is shown on a failed generate (detail and list) and on a failed settings
  save; *Generate now* is not disabled; the settings form sends only changed selection fields.
- [x] T176 **Refusals — code** (FR-110): `product-visibility-refusal.ts`, `routes.admin.ts`,
  `plugin.ts`, `ProductFeedService.findSelection`; `_i18n` en / pl and its `FORBIDDEN` token list;
  `PF/admin` pages and form.
- [x] T177 **Docs and release intent** (FR-088, FR-101): `product_feeds.md`,
  `product-visibility-rules.md` (surface table and refusals table), the 0.116.0 note (seven codes on
  eight routes; en + pl, re-pinned); changesets for `product_feeds` and `_i18n`.
- [x] T178 **Verification**: the targeted unit, contract and integration suites, the admin tests,
  typecheck and lint of the touched packages, every `check:*`, `check:docs-translations`,
  `check:release-intent`, `composer:check`, DCO.

## Review round 1, addendum 5 (2026-12-15) — the selection check inside the write (D32)

**Input**: the maintainer's ruling on PR #2388, 2026-12-15 (spec.md D32 *Maintainer ruling
2026-12-15*, FR-110); plan.md § *Review round 1, addendum 5*.

- [x] T179 **Spec record** — spec.md header, D32 ruling and FR-110; plan.md addendum 5;
  threat-model.md TM-22 (the residual closed); `contracts/admin-api.md` §4.
- [x] T180 [red first] **In-write re-check — unit** (FR-110):
  `PF/backend/commands/product-feed.commands.selection-recheck.test.ts` (with a guard the row is loaded
  under `PESSIMISTIC_WRITE` with `refresh`, in `capture` and `run`; a value unchanged against the
  pre-handler's read but changed against the loaded row is the `403` with `{ reason, code }`, the
  sentence and one `warn`, nothing persisted or flushed; the stored values re-sent and a rename are
  written; a missing feed is `404`; without a guard the reads are today's, unlocked);
  `PF/backend/product-visibility-refusal.test.ts` (`feedViewFor` answers `selectionWrite` from the
  one restriction read; the guard refuses as the acting administrator);
  `PF/backend/routes.restricted-refusal.test.ts` (`PATCH` hands `update` the guard when restricted,
  `null` when not, with one restriction read).
- [x] T181 [red first] **In-write re-check — DB, the interleaving** (FR-110):
  `backend/test/integration/product_feeds/product-visibility-refusals.test.ts` — for a mapped and a
  fail-closed role, the platform administrator's rule edit commits after the pre-handler's read
  (`findSelection` wrapped) and before the write; the restricted role re-sends the old rule with a
  rename ⇒ `403` with the D32 code, the row keeps the other edit and the old name, no audit entry for
  the restricted role.
- [x] T182 **In-write re-check — code**: `makeUpdateFeedCommand`'s `selectionCheck`,
  `ProductFeedService.update(id, body, { selectionWrite })`, `storedSelectionOf`,
  `createProductFeedSelectionWriteGuard`, the viewer's `selectionWrite`, `routes.admin.ts`,
  `plugin.ts`.
- [x] T183 **Docs, release intent, verification**: `product_feeds.md` (en + pl, re-pinned); the D32
  changeset amended; the targeted unit, contract and integration suites, typecheck and lint, every
  `check:*`, `check:docs-translations`, `check:release-intent`, `composer:check`, DCO.
